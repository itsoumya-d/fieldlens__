import defaultRubricData from './rubric.json';

export interface RubricCheckSpec {
  id: string;
  description: string;
  weight: number;
  mechanical: boolean;
}

export interface AssessmentRubric {
  version: string;
  threshold: number;
  checks: RubricCheckSpec[];
}

export interface CheckResult {
  id: string;
  weight: number;
  mechanical: boolean;
  passed: boolean;
  reason?: string;
}

export interface VerifyResult {
  score: number;
  threshold: number;
  passed: boolean;
  checks: CheckResult[];
  failedChecks: CheckResult[];
  rubricVersion: string;
}

export interface RepairLedgerEntry {
  round: number;
  timestamp: string;
  scoreBefore: number;
  scoreAfter: number;
  fixedFields: string[];
  unresolvedChecks: string[];
  passed: boolean;
}

export interface RepairResult {
  initialScore: number;
  finalScore: number;
  passed: boolean;
  rounds: number;
  repairedOutput: Record<string, unknown>;
  requiresHumanReview: boolean;
  unresolvedIssues: string[];
  ledgerEntries: RepairLedgerEntry[];
  ledgerLines: string[];
}

export class AssessmentVerifyError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AssessmentVerifyError';
    this.code = code;
  }
}

const VALID_RESULTS = new Set(['correct', 'warning', 'error', 'unclear']);
const RESULT_ALIASES: Record<string, string> = {
  ok: 'correct',
  pass: 'correct',
  passed: 'correct',
  warn: 'warning',
  fail: 'error',
  failed: 'error',
  issue: 'error',
};
const EMPTY_REF_TOKENS = new Set(['', 'none', 'n/a', 'na', 'null', 'nil', '-']);

export function loadAssessmentRubric(rubric?: AssessmentRubric): AssessmentRubric {
  const source = rubric ?? (defaultRubricData as AssessmentRubric);
  if (!source || typeof source !== 'object' || !Array.isArray(source.checks) || source.checks.length === 0) {
    throw new AssessmentVerifyError('INVALID_RUBRIC', 'Rubric must define a non-empty checks array');
  }
  if (typeof source.threshold !== 'number' || !Number.isFinite(source.threshold) || source.threshold <= 0 || source.threshold > 100) {
    throw new AssessmentVerifyError('INVALID_RUBRIC', 'Rubric threshold must be in (0, 100]');
  }
  let totalWeight = 0;
  for (const check of source.checks) {
    if (!check.id?.trim() || typeof check.weight !== 'number' || !Number.isFinite(check.weight) || check.weight <= 0) {
      throw new AssessmentVerifyError('INVALID_RUBRIC', `Invalid weight or id in check '${check?.id}'`);
    }
    totalWeight += check.weight;
  }
  if (totalWeight !== 100) {
    throw new AssessmentVerifyError('INVALID_RUBRIC', `Rubric check weights must sum to 100 (got ${totalWeight})`);
  }
  return source;
}

function evaluateCheck(check: RubricCheckSpec, payload: Record<string, unknown>): CheckResult {
  const base = { id: check.id, weight: check.weight, mechanical: check.mechanical };
  switch (check.id) {
    case 'result_enum_format': {
      const ok = typeof payload.result === 'string' && VALID_RESULTS.has(payload.result);
      return ok ? { ...base, passed: true } : { ...base, passed: false, reason: 'result must be lowercase enum: correct|warning|error|unclear' };
    }
    case 'details_array_trimmed': {
      const arr = payload.details;
      const ok = Array.isArray(arr) && arr.length > 0 && arr.every((d) => typeof d === 'string' && d.length > 0 && d.trim() === d);
      return ok ? { ...base, passed: true } : { ...base, passed: false, reason: 'details must be a non-empty array of trimmed non-empty strings' };
    }
    case 'confidence_bounds': {
      const c = payload.confidence;
      const ok = typeof c === 'number' && Number.isFinite(c) && c >= 0 && c <= 1;
      return ok ? { ...base, passed: true } : { ...base, passed: false, reason: 'confidence must be a finite number in [0, 1]' };
    }
    case 'code_reference_format': {
      const ref = payload.codeReference;
      const ok =
        ref === null ||
        (typeof ref === 'string' && ref.trim() === ref && !EMPTY_REF_TOKENS.has(ref.toLowerCase()) && ref === ref.toUpperCase());
      return ok ? { ...base, passed: true } : { ...base, passed: false, reason: 'codeReference must be null or trimmed uppercase code section' };
    }
    case 'diagnostic_message_present': {
      const msg = typeof payload.message === 'string' ? payload.message.trim() : '';
      const ok = msg.length >= 5;
      return ok ? { ...base, passed: true } : { ...base, passed: false, reason: 'message is missing or too short for human interpretation' };
    }
    case 'actionable_recommendation_present': {
      const rec = typeof payload.recommendation === 'string' ? payload.recommendation.trim() : '';
      const ok = rec.length >= 5;
      return ok ? { ...base, passed: true } : { ...base, passed: false, reason: 'recommendation requires domain judgment and cannot be blank' };
    }
    default:
      return { ...base, passed: false, reason: `Unknown rubric check '${check.id}'` };
  }
}

export function verifyAssessment(payload: unknown, rubric?: AssessmentRubric): VerifyResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AssessmentVerifyError('INVALID_PAYLOAD', 'Assessment payload must be a JSON object');
  }
  const spec = loadAssessmentRubric(rubric);
  const record = payload as Record<string, unknown>;
  const checks = spec.checks.map((c) => evaluateCheck(c, record));
  const score = checks.reduce((sum, c) => (c.passed ? sum + c.weight : sum), 0);
  const failedChecks = checks.filter((c) => !c.passed);
  return {
    score,
    threshold: spec.threshold,
    passed: score >= spec.threshold,
    checks,
    failedChecks,
    rubricVersion: spec.version,
  };
}

function applyMechanicalRepairs(current: Record<string, unknown>, failed: CheckResult[]): string[] {
  const fixed: string[] = [];
  for (const check of failed) {
    if (!check.mechanical) continue;
    if (check.id === 'result_enum_format' && typeof current.result === 'string') {
      const norm = current.result.trim().toLowerCase();
      const mapped = VALID_RESULTS.has(norm) ? norm : RESULT_ALIASES[norm];
      if (mapped && mapped !== current.result) {
        current.result = mapped;
        fixed.push('result');
      }
    } else if (check.id === 'details_array_trimmed') {
      const raw = current.details;
      let items: string[] = [];
      if (typeof raw === 'string') {
        items = raw.split(/[;\n]/).map((s) => s.trim()).filter(Boolean);
      } else if (Array.isArray(raw)) {
        items = raw.map((x) => (typeof x === 'string' ? x.trim() : String(x ?? '').trim())).filter(Boolean);
      }
      if (items.length > 0) {
        current.details = items;
        fixed.push('details');
      }
    } else if (check.id === 'confidence_bounds') {
      const raw = current.confidence;
      let num: number | null = null;
      if (raw === undefined || raw === null || raw === '') num = 0.5;
      else if (typeof raw === 'string' && raw.trim() !== '') num = Number(raw.trim());
      else if (typeof raw === 'number') num = raw;
      if (num !== null && Number.isFinite(num)) {
        const clamped = num >= 2 && num <= 100 ? Number((num / 100).toFixed(4)) : Math.min(1, Math.max(0, num));
        current.confidence = clamped;
        fixed.push('confidence');
      }
    } else if (check.id === 'code_reference_format') {
      const raw = current.codeReference;
      if (raw === undefined) {
        current.codeReference = null;
        fixed.push('codeReference');
      } else if (typeof raw === 'string') {
        const trimmed = raw.trim();
        current.codeReference = EMPTY_REF_TOKENS.has(trimmed.toLowerCase()) ? null : trimmed.toUpperCase();
        fixed.push('codeReference');
      }
    }
  }
  return fixed;
}

export function repairAssessment(
  payload: unknown,
  options?: {
    rubric?: AssessmentRubric;
    maxRounds?: number;
    onLedgerLine?: (jsonlLine: string) => void;
  },
): RepairResult {
  const maxRounds = options?.maxRounds ?? 3;
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 3) {
    throw new AssessmentVerifyError('INVALID_ROUNDS', 'maxRounds must be an integer between 1 and 3');
  }

  const spec = loadAssessmentRubric(options?.rubric);
  let verdict = verifyAssessment(payload, spec);
  const initialScore = verdict.score;
  const working: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  const ledgerEntries: RepairLedgerEntry[] = [];
  const ledgerLines: string[] = [];

  for (let round = 1; round <= maxRounds; round++) {
    const fixedFields = applyMechanicalRepairs(working, verdict.failedChecks);
    if (fixedFields.length === 0) break;

    const scoreBefore = verdict.score;
    verdict = verifyAssessment(working, spec);
    const unresolved = verdict.failedChecks.map((f) => f.id);
    const entry: RepairLedgerEntry = {
      round,
      timestamp: new Date().toISOString(),
      scoreBefore,
      scoreAfter: verdict.score,
      fixedFields,
      unresolvedChecks: unresolved,
      passed: verdict.passed,
    };
    const jsonl = JSON.stringify(entry);
    ledgerEntries.push(entry);
    ledgerLines.push(jsonl);
    options?.onLedgerLine?.(jsonl);

    if (verdict.passed && unresolved.length === 0) break;
  }

  const unresolvedIssues = verdict.failedChecks.map((f) => f.id);
  return {
    initialScore,
    finalScore: verdict.score,
    passed: verdict.passed,
    rounds: ledgerEntries.length,
    repairedOutput: working,
    requiresHumanReview: unresolvedIssues.length > 0,
    unresolvedIssues,
    ledgerEntries,
    ledgerLines,
  };
}
