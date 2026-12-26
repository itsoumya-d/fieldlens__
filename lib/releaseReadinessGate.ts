export type StorePlatform = "ios" | "android";
export type ReleaseDecision = "ship" | "hold" | "halt";
export type ReleaseErrorCode = "EMPTY_INPUT" | "MALFORMED_SPEC" | "OUT_OF_RANGE" | "PROBE_FAILED";

export class ReleaseGateError extends Error {
  readonly code: ReleaseErrorCode;
  constructor(code: ReleaseErrorCode, message: string) {
    super(message);
    this.name = "ReleaseGateError";
    this.code = code;
  }
}

export interface ReleaseCandidate {
  platform: StorePlatform;
  version: string;
  buildNumber: number;
  previousBuildNumber: number;
  signed: boolean;
  bundleSizeMb: number;
  coldStartMs: number;
  p95FrameTimeMs: number;
  crashFreeRate: number;
  anrRate: number;
  stagedRolloutPct: number;
}

export interface ReleasePolicy {
  maxBundleSizeMb: number;
  maxColdStartMs: number;
  maxP95FrameTimeMs: number;
  minCrashFreeRate: number;
  maxAnrRate: number;
  maxInitialRolloutPct: number;
}

export interface ReleaseGateResult {
  decision: ReleaseDecision;
  nextRolloutPct: number;
  blockers: string[];
  warnings: string[];
}

export const DEFAULT_RELEASE_POLICY: ReleasePolicy = {
  maxBundleSizeMb: 60,
  maxColdStartMs: 1800,
  maxP95FrameTimeMs: 16.67,
  minCrashFreeRate: 0.995,
  maxAnrRate: 0.004,
  maxInitialRolloutPct: 20,
};

const SEMVER_RE = /^\d+\.\d+\.\d+$/;

function assertFinite(value: number, name: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ReleaseGateError("OUT_OF_RANGE", `${name} must be a finite number`);
  }
}

function validateCandidate(c: ReleaseCandidate): void {
  if (!c || typeof c !== "object") {
    throw new ReleaseGateError("EMPTY_INPUT", "release candidate is required");
  }
  if (c.platform !== "ios" && c.platform !== "android") {
    throw new ReleaseGateError("MALFORMED_SPEC", `unsupported platform: ${String(c.platform)}`);
  }
  if (typeof c.version !== "string" || !SEMVER_RE.test(c.version)) {
    throw new ReleaseGateError("MALFORMED_SPEC", `invalid semver version: ${String(c.version)}`);
  }
  assertFinite(c.buildNumber, "buildNumber");
  assertFinite(c.previousBuildNumber, "previousBuildNumber");
  assertFinite(c.bundleSizeMb, "bundleSizeMb");
  assertFinite(c.coldStartMs, "coldStartMs");
  assertFinite(c.p95FrameTimeMs, "p95FrameTimeMs");
  assertFinite(c.crashFreeRate, "crashFreeRate");
  assertFinite(c.anrRate, "anrRate");
  assertFinite(c.stagedRolloutPct, "stagedRolloutPct");
  if (
    c.bundleSizeMb <= 0 ||
    c.coldStartMs <= 0 ||
    c.p95FrameTimeMs <= 0 ||
    c.crashFreeRate < 0 ||
    c.crashFreeRate > 1 ||
    c.anrRate < 0 ||
    c.anrRate > 1 ||
    c.stagedRolloutPct < 0 ||
    c.stagedRolloutPct > 100
  ) {
    throw new ReleaseGateError("OUT_OF_RANGE", "release candidate metrics are out of valid bounds");
  }
}

export function evaluateStoreRelease(
  candidate: ReleaseCandidate,
  policy: ReleasePolicy = DEFAULT_RELEASE_POLICY,
  deps?: { telemetryProbe?: () => Partial<ReleaseCandidate> }
): ReleaseGateResult {
  if (!candidate) {
    throw new ReleaseGateError("EMPTY_INPUT", "release candidate is required");
  }
  let merged = candidate;
  if (deps?.telemetryProbe) {
    let probed: Partial<ReleaseCandidate>;
    try {
      probed = deps.telemetryProbe();
    } catch (err) {
      throw new ReleaseGateError("PROBE_FAILED", `telemetry probe failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!probed || typeof probed !== "object") {
      throw new ReleaseGateError("PROBE_FAILED", "telemetry probe returned malformed payload");
    }
    merged = { ...candidate, ...probed };
  }
  validateCandidate(merged);

  const blockers: string[] = [];
  const warnings: string[] = [];
  if (!merged.signed) blockers.push("unsigned_artifact");
  if (merged.buildNumber <= merged.previousBuildNumber) blockers.push("build_number_regression");
  if (merged.crashFreeRate < policy.minCrashFreeRate) blockers.push("crash_free_breach");
  if (merged.anrRate > policy.maxAnrRate) blockers.push("anr_rate_breach");
  if (merged.p95FrameTimeMs > policy.maxP95FrameTimeMs) blockers.push("frame_budget_exceeded");

  if (merged.bundleSizeMb > policy.maxBundleSizeMb) warnings.push("bundle_size_warning");
  if (merged.coldStartMs > policy.maxColdStartMs) warnings.push("cold_start_slow");

  if (blockers.length > 0) {
    return { decision: "halt", nextRolloutPct: 0, blockers, warnings };
  }
  if (warnings.length > 0) {
    return { decision: "hold", nextRolloutPct: Math.min(merged.stagedRolloutPct, policy.maxInitialRolloutPct), blockers, warnings };
  }
  const nextRolloutPct = merged.stagedRolloutPct === 0 ? policy.maxInitialRolloutPct : Math.min(100, merged.stagedRolloutPct * 2);
  return { decision: "ship", nextRolloutPct, blockers, warnings };
}

export function runReleaseGateEval(): { totalCases: number; naiveCorrect: number; gateCorrect: number } {
  const base: ReleaseCandidate = {
    platform: "android", version: "2.4.0", buildNumber: 240, previousBuildNumber: 239,
    signed: true, bundleSizeMb: 44, coldStartMs: 1300, p95FrameTimeMs: 14.5,
    crashFreeRate: 0.998, anrRate: 0.001, stagedRolloutPct: 20,
  };
  const cases: Array<[ReleaseCandidate, ReleaseDecision]> = [
    [base, "ship"],
    [{ ...base, platform: "ios", stagedRolloutPct: 50 }, "ship"],
    [{ ...base, stagedRolloutPct: 100 }, "ship"],
    [{ ...base, signed: false }, "halt"],
    [{ ...base, buildNumber: 239 }, "halt"],
    [{ ...base, crashFreeRate: 0.99 }, "halt"],
    [{ ...base, anrRate: 0.009 }, "halt"],
    [{ ...base, p95FrameTimeMs: 24.0 }, "halt"],
    [{ ...base, bundleSizeMb: 72 }, "hold"],
    [{ ...base, coldStartMs: 2400 }, "hold"],
    [{ ...base, platform: "ios", crashFreeRate: 0.992, p95FrameTimeMs: 19.2 }, "halt"],
    [{ ...base, stagedRolloutPct: 0 }, "ship"],
  ];
  let naiveCorrect = 0;
  let gateCorrect = 0;
  for (const [cand, expected] of cases) {
    const naive: ReleaseDecision = cand.buildNumber > cand.previousBuildNumber ? "ship" : "halt";
    if (naive === expected) naiveCorrect += 1;
    if (evaluateStoreRelease(cand).decision === expected) gateCorrect += 1;
  }
  return { totalCases: cases.length, naiveCorrect, gateCorrect };
}
