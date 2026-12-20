/**
 * OAuth 2.0 / OIDC PKCE callback and session token guard for mobile & web clients.
 * Pure TypeScript with zero runtime dependencies (Hermes, Web, and Node compatible).
 */

export interface OidcConfig {
  issuer: string;
  clientId: string;
  redirectUri: string;
  clockSkewSec?: number;
}

export interface PkceCallbackInput {
  code?: string;
  state?: string;
  expectedState: string;
  codeVerifier: string;
  expectedNonce?: string;
  error?: string;
  errorDescription?: string;
}

export interface IdTokenClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nbf?: unknown;
  nonce?: unknown;
  tid?: unknown;
}

export interface OidcValidationResult {
  valid: boolean;
  reasons: string[];
  subject: string | null;
  tenantId: string | null;
}

export interface SessionRefreshResult {
  accessToken: string;
  idToken: string;
  expiresAtSec: number;
}

export type SessionRefreshTransport = (
  refreshToken: string,
  config: OidcConfig,
) => Promise<SessionRefreshResult>;

export class OidcGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OidcGuardError';
  }
}

export class OidcRefreshError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OidcRefreshError';
  }
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*=*$/.test(normalized)) {
    throw new OidcGuardError('Malformed base64url segment');
  }
  const clean = normalized.replace(/=+$/, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = B64_CHARS.indexOf(clean[i]);
    const c2 = B64_CHARS.indexOf(clean[i + 1]);
    const c3 = i + 2 < clean.length ? B64_CHARS.indexOf(clean[i + 2]) : -1;
    const c4 = i + 3 < clean.length ? B64_CHARS.indexOf(clean[i + 3]) : -1;
    if (c1 < 0 || c2 < 0) throw new OidcGuardError('Truncated base64url segment');
    bytes.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) bytes.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c4 >= 0) bytes.push(((c3 & 3) << 6) | c4);
  }
  return bytes.map((b) => String.fromCharCode(b)).join('');
}

function assertConfig(config: OidcConfig): void {
  if (!config || !config.issuer.trim().startsWith('https://')) {
    throw new OidcGuardError('OIDC issuer must use https://');
  }
  if (!config.clientId.trim()) {
    throw new OidcGuardError('OIDC clientId must be non-empty');
  }
  if (!config.redirectUri.trim()) {
    throw new OidcGuardError('OIDC redirectUri must be non-empty');
  }
}

export function validatePkceCallback(input: PkceCallbackInput): OidcValidationResult {
  const reasons: string[] = [];
  if (input.error && input.error.trim()) {
    reasons.push(`OAUTH_ERROR:${input.error.trim()}`);
  }
  if (!input.expectedState || !input.state || !constantTimeEquals(input.state, input.expectedState)) {
    reasons.push('STATE_MISMATCH');
  }
  if (!input.code || !input.code.trim()) {
    reasons.push('MISSING_AUTH_CODE');
  }
  if (!input.codeVerifier || !VERIFIER_RE.test(input.codeVerifier)) {
    reasons.push('INVALID_CODE_VERIFIER');
  }
  return { valid: reasons.length === 0, reasons, subject: null, tenantId: null };
}

export function validateIdTokenClaims(
  idToken: string,
  config: OidcConfig,
  nowSec: number,
  expectedNonce?: string,
): OidcValidationResult {
  assertConfig(config);
  if (typeof nowSec !== 'number' || !Number.isFinite(nowSec)) {
    throw new OidcGuardError('nowSec must be a finite unix timestamp');
  }
  const parts = (idToken || '').trim().split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { valid: false, reasons: ['MALFORMED_JWT'], subject: null, tenantId: null };
  }

  let claims: IdTokenClaims;
  try {
    const parsed: unknown = JSON.parse(decodeBase64Url(parts[1]));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, reasons: ['MALFORMED_CLAIMS'], subject: null, tenantId: null };
    }
    claims = parsed as IdTokenClaims;
  } catch {
    return { valid: false, reasons: ['MALFORMED_CLAIMS'], subject: null, tenantId: null };
  }

  const reasons: string[] = [];
  const skew = config.clockSkewSec ?? 60;
  if (claims.iss !== config.issuer) reasons.push('ISSUER_MISMATCH');

  const audMatch = claims.aud === config.clientId
    || (Array.isArray(claims.aud) && claims.aud.includes(config.clientId));
  if (!audMatch) reasons.push('AUDIENCE_MISMATCH');

  const subject = typeof claims.sub === 'string' && claims.sub.trim() ? claims.sub.trim() : null;
  if (!subject) reasons.push('MISSING_SUBJECT');

  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= nowSec - skew) {
    reasons.push('TOKEN_EXPIRED');
  }
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > nowSec + skew) {
      reasons.push('TOKEN_NOT_YET_VALID');
    }
  }
  if (expectedNonce !== undefined) {
    if (typeof claims.nonce !== 'string' || !constantTimeEquals(claims.nonce, expectedNonce)) {
      reasons.push('NONCE_MISMATCH');
    }
  }
  const tenantId = typeof claims.tid === 'string' && claims.tid.trim() ? claims.tid.trim() : null;
  return { valid: reasons.length === 0, reasons, subject, tenantId };
}

export async function refreshEnterpriseSession(
  refreshToken: string,
  config: OidcConfig,
  nowSec: number,
  transport: SessionRefreshTransport,
): Promise<SessionRefreshResult> {
  assertConfig(config);
  if (!refreshToken || !refreshToken.trim()) {
    throw new OidcGuardError('refreshToken must be non-empty');
  }
  let res: SessionRefreshResult;
  try {
    res = await transport(refreshToken, config);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new OidcRefreshError(`Session refresh failed: ${msg}`);
  }
  const check = validateIdTokenClaims(res.idToken, config, nowSec);
  if (!check.valid) {
    throw new OidcRefreshError(`Refreshed ID token rejected: ${check.reasons.join(',')}`);
  }
  return res;
}

export function encodeTestJwt(claims: Record<string, unknown>): string {
  const toB64Url = (obj: Record<string, unknown>) => {
    const s = JSON.stringify(obj);
    let out = '';
    for (let i = 0; i < s.length; i += 3) {
      const a = s.charCodeAt(i);
      const b = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      const c = i + 2 < s.length ? s.charCodeAt(i + 2) : 0;
      const triple = (a << 16) | (b << 8) | c;
      out += B64_CHARS[(triple >> 18) & 63];
      out += B64_CHARS[(triple >> 12) & 63];
      out += i + 1 < s.length ? B64_CHARS[(triple >> 6) & 63] : '';
      out += i + 2 < s.length ? B64_CHARS[triple & 63] : '';
    }
    return out.replace(/\+/g, '-').replace(/\//g, '_');
  };
  return `${toB64Url({ alg: 'RS256', typ: 'JWT' })}.${toB64Url(claims)}.sig`;
}

export function runOidcGuardEval(nowSec = 1_700_000_000): {
  total: number;
  baselineMatched: number;
  guardMatched: number;
} {
  const cfg: OidcConfig = {
    issuer: 'https://login.microsoftonline.com/tenant-1/v2.0',
    clientId: 'field-app-client',
    redirectUri: 'fieldlens://auth/callback',
    clockSkewSec: 0,
  };
  const goodTok = encodeTestJwt({ iss: cfg.issuer, aud: cfg.clientId, sub: 'u-1', tid: 'tenant-1', exp: nowSec + 300, nonce: 'n-1' });
  const badIss = encodeTestJwt({ iss: 'https://evil.example', aud: cfg.clientId, sub: 'u-1', exp: nowSec + 300, nonce: 'n-1' });
  const badAud = encodeTestJwt({ iss: cfg.issuer, aud: 'other-app', sub: 'u-1', exp: nowSec + 300, nonce: 'n-1' });
  const expired = encodeTestJwt({ iss: cfg.issuer, aud: cfg.clientId, sub: 'u-1', exp: nowSec - 1, nonce: 'n-1' });
  const boundary = encodeTestJwt({ iss: cfg.issuer, aud: cfg.clientId, sub: 'u-1', exp: nowSec, nonce: 'n-1' });
  const badNonce = encodeTestJwt({ iss: cfg.issuer, aud: cfg.clientId, sub: 'u-1', exp: nowSec + 300, nonce: 'wrong' });
  const missingSub = encodeTestJwt({ iss: cfg.issuer, aud: cfg.clientId, exp: nowSec + 300, nonce: 'n-1' });
  const futureNbf = encodeTestJwt({ iss: cfg.issuer, aud: cfg.clientId, sub: 'u-1', exp: nowSec + 300, nbf: nowSec + 120, nonce: 'n-1' });

  const cases: Array<{ token: string; expected: boolean; nonce?: string }> = [
    { token: goodTok, expected: true, nonce: 'n-1' },
    { token: encodeTestJwt({ iss: cfg.issuer, aud: ['x', cfg.clientId], sub: 'u-2', exp: nowSec + 60 }), expected: true },
    { token: encodeTestJwt({ iss: cfg.issuer, aud: cfg.clientId, sub: 'u-3', exp: nowSec + 1 }), expected: true },
    { token: encodeTestJwt({ iss: cfg.issuer, aud: cfg.clientId, sub: 'u-4', exp: nowSec + 60, nbf: nowSec }), expected: true },
    { token: '', expected: false },
    { token: 'not.a.jwt', expected: false },
    { token: badIss, expected: false, nonce: 'n-1' },
    { token: badAud, expected: false, nonce: 'n-1' },
    { token: expired, expected: false, nonce: 'n-1' },
    { token: boundary, expected: false, nonce: 'n-1' },
    { token: badNonce, expected: false, nonce: 'n-1' },
    { token: missingSub, expected: false, nonce: 'n-1' },
    { token: futureNbf, expected: false, nonce: 'n-1' },
  ];

  let baselineMatched = 0;
  let guardMatched = 0;
  for (const c of cases) {
    const naiveOk = c.token.split('.').length === 3;
    const guardOk = validateIdTokenClaims(c.token, cfg, nowSec, c.nonce).valid;
    if (naiveOk === c.expected) baselineMatched += 1;
    if (guardOk === c.expected) guardMatched += 1;
  }
  return { total: cases.length, baselineMatched, guardMatched };
}
