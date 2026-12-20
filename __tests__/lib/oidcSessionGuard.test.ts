import {
  encodeTestJwt,
  OidcConfig,
  OidcGuardError,
  OidcRefreshError,
  refreshEnterpriseSession,
  runOidcGuardEval,
  validateIdTokenClaims,
  validatePkceCallback,
} from '@/lib/oidcSessionGuard';

const CONFIG: OidcConfig = {
  issuer: 'https://login.microsoftonline.com/tenant-1/v2.0',
  clientId: 'field-app-client',
  redirectUri: 'fieldlens://auth/callback',
  clockSkewSec: 0,
};
const NOW = 1_700_000_000;
const VERIFIER = 'a'.repeat(43);

describe('oidcSessionGuard', () => {
  it('accepts valid PKCE callback and ID token claims', () => {
    const cb = validatePkceCallback({
      code: 'auth-code-123',
      state: 'xyz-state',
      expectedState: 'xyz-state',
      codeVerifier: VERIFIER,
    });
    expect(cb.valid).toBe(true);

    const token = encodeTestJwt({
      iss: CONFIG.issuer,
      aud: CONFIG.clientId,
      sub: 'user-42',
      tid: 'tenant-1',
      exp: NOW + 300,
      nonce: 'n-abc',
    });
    const claims = validateIdTokenClaims(token, CONFIG, NOW, 'n-abc');
    expect(claims).toEqual({ valid: true, reasons: [], subject: 'user-42', tenantId: 'tenant-1' });
  });

  it('rejects empty, missing, and short PKCE verifier inputs', () => {
    expect(validatePkceCallback({
      code: '',
      state: '',
      expectedState: 's1',
      codeVerifier: 'short',
    }).reasons).toEqual(expect.arrayContaining(['STATE_MISMATCH', 'MISSING_AUTH_CODE', 'INVALID_CODE_VERIFIER']));
  });

  it('rejects malformed JWTs, bad issuer, bad audience, bad nonce, and boundary expiry', () => {
    expect(validateIdTokenClaims('bad', CONFIG, NOW).reasons).toEqual(['MALFORMED_JWT']);
    expect(validateIdTokenClaims('a.!!!.c', CONFIG, NOW).reasons).toEqual(['MALFORMED_CLAIMS']);

    const tok = encodeTestJwt({
      iss: 'https://attacker.example',
      aud: 'wrong-client',
      sub: 'u1',
      exp: NOW,
      nonce: 'bad',
    });
    const res = validateIdTokenClaims(tok, CONFIG, NOW, 'expected');
    expect(res.valid).toBe(false);
    expect(res.reasons).toEqual(
      expect.arrayContaining(['ISSUER_MISMATCH', 'AUDIENCE_MISMATCH', 'TOKEN_EXPIRED', 'NONCE_MISMATCH']),
    );
  });

  it('enforces RFC 7636 PKCE verifier length bounds (43..128)', () => {
    expect(validatePkceCallback({ code: 'c', state: 's', expectedState: 's', codeVerifier: 'x'.repeat(42) }).valid).toBe(false);
    expect(validatePkceCallback({ code: 'c', state: 's', expectedState: 's', codeVerifier: 'x'.repeat(43) }).valid).toBe(true);
    expect(validatePkceCallback({ code: 'c', state: 's', expectedState: 's', codeVerifier: 'x'.repeat(128) }).valid).toBe(true);
    expect(validatePkceCallback({ code: 'c', state: 's', expectedState: 's', codeVerifier: 'x'.repeat(129) }).valid).toBe(false);
  });

  it('wraps refresh transport failures and rejects insecure issuer config', async () => {
    await expect(
      refreshEnterpriseSession('rt-1', { ...CONFIG, issuer: 'http://insecure' }, NOW, async () => {
        throw new Error('should not run');
      }),
    ).rejects.toThrow(OidcGuardError);

    await expect(
      refreshEnterpriseSession('rt-1', CONFIG, NOW, async () => {
        throw new Error('token endpoint timeout');
      }),
    ).rejects.toThrow(OidcRefreshError);
  });

  it('improves 13-case claim evaluation accuracy over format-only JWT check', () => {
    const summary = runOidcGuardEval(NOW);
    expect(summary.total).toBe(13);
    expect(summary.baselineMatched).toBe(5);
    expect(summary.guardMatched).toBe(13);
  });

  it('property: every rejected validation includes at least one machine-readable reason', () => {
    const cases = [
      validatePkceCallback({ code: 'c', state: 'a', expectedState: 'b', codeVerifier: VERIFIER }),
      validatePkceCallback({ error: 'access_denied', expectedState: 'b', codeVerifier: VERIFIER }),
      validateIdTokenClaims('', CONFIG, NOW),
      validateIdTokenClaims(encodeTestJwt({ iss: CONFIG.issuer, aud: CONFIG.clientId, exp: NOW + 60 }), CONFIG, NOW),
    ];
    for (const r of cases) {
      expect(r.valid).toBe(false);
      expect(r.reasons.length).toBeGreaterThanOrEqual(1);
    }
  });
});
