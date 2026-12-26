import {
  DEFAULT_RELEASE_POLICY,
  ReleaseCandidate,
  ReleaseGateError,
  evaluateStoreRelease,
  runReleaseGateEval,
} from "../../lib/releaseReadinessGate";

const goodCandidate = (overrides: Partial<ReleaseCandidate> = {}): ReleaseCandidate => ({
  platform: "android",
  version: "2.4.0",
  buildNumber: 240,
  previousBuildNumber: 239,
  signed: true,
  bundleSizeMb: 42,
  coldStartMs: 1250,
  p95FrameTimeMs: 14.2,
  crashFreeRate: 0.998,
  anrRate: 0.001,
  stagedRolloutPct: 20,
  ...overrides,
});

describe("releaseReadinessGate", () => {
  test("normal case ships healthy signed release and advances rollout", () => {
    const res = evaluateStoreRelease(goodCandidate(), DEFAULT_RELEASE_POLICY);
    expect(res.decision).toBe("ship");
    expect(res.blockers).toEqual([]);
    expect(res.nextRolloutPct).toBe(40);
  });

  test("empty and malformed inputs throw coded ReleaseGateError", () => {
    expect(() => evaluateStoreRelease(null as unknown as ReleaseCandidate)).toThrow(ReleaseGateError);
    try {
      evaluateStoreRelease(null as unknown as ReleaseCandidate);
    } catch (err) {
      expect((err as ReleaseGateError).code).toBe("EMPTY_INPUT");
    }
    try {
      evaluateStoreRelease(goodCandidate({ version: "v2.bad" }));
      throw new Error("expected throw");
    } catch (err) {
      expect((err as ReleaseGateError).code).toBe("MALFORMED_SPEC");
    }
  });

  test("boundary values and out-of-range metrics", () => {
    const edge = goodCandidate({
      coldStartMs: DEFAULT_RELEASE_POLICY.maxColdStartMs,
      p95FrameTimeMs: DEFAULT_RELEASE_POLICY.maxP95FrameTimeMs,
      crashFreeRate: DEFAULT_RELEASE_POLICY.minCrashFreeRate,
      anrRate: DEFAULT_RELEASE_POLICY.maxAnrRate,
      bundleSizeMb: DEFAULT_RELEASE_POLICY.maxBundleSizeMb,
      stagedRolloutPct: 100,
    });
    const edgeRes = evaluateStoreRelease(edge);
    expect(edgeRes.decision).toBe("ship");
    expect(edgeRes.nextRolloutPct).toBe(100);

    try {
      evaluateStoreRelease(goodCandidate({ crashFreeRate: 1.2 }));
      throw new Error("expected throw");
    } catch (err) {
      expect((err as ReleaseGateError).code).toBe("OUT_OF_RANGE");
    }
  });

  test("halts unsigned, regressed build, crash spike, ANR spike, and low-end frame jank", () => {
    const res = evaluateStoreRelease(
      goodCandidate({
        signed: false,
        buildNumber: 239,
        crashFreeRate: 0.98,
        anrRate: 0.01,
        p95FrameTimeMs: 28.4,
      })
    );
    expect(res.decision).toBe("halt");
    expect(res.nextRolloutPct).toBe(0);
    expect(res.blockers).toEqual(
      expect.arrayContaining([
        "unsigned_artifact",
        "build_number_regression",
        "crash_free_breach",
        "anr_rate_breach",
        "frame_budget_exceeded",
      ])
    );
  });

  test("telemetry probe failure surfaces coded PROBE_FAILED error", () => {
    try {
      evaluateStoreRelease(goodCandidate(), DEFAULT_RELEASE_POLICY, {
        telemetryProbe: () => {
          throw new Error("crashlytics timeout");
        },
      });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(ReleaseGateError);
      expect((err as ReleaseGateError).code).toBe("PROBE_FAILED");
      expect((err as Error).message).toContain("crashlytics timeout");
    }
  });

  test("monotonicity invariant: worse metrics never improve decision or rollout", () => {
    const rank = { halt: 0, hold: 1, ship: 2 } as const;
    const base = evaluateStoreRelease(goodCandidate());
    for (const worse of [
      goodCandidate({ coldStartMs: 2200 }),
      goodCandidate({ p95FrameTimeMs: 19.5 }),
      goodCandidate({ crashFreeRate: 0.991 }),
      goodCandidate({ bundleSizeMb: 75 }),
    ]) {
      const got = evaluateStoreRelease(worse);
      expect(rank[got.decision]).toBeLessThanOrEqual(rank[base.decision]);
      expect(got.nextRolloutPct).toBeLessThanOrEqual(base.nextRolloutPct);
    }
  });

  test("fixed 12-case eval beats naive build-number-only baseline", () => {
    const summary = runReleaseGateEval();
    expect(summary.totalCases).toBe(12);
    expect(summary.gateCorrect).toBe(12);
    expect(summary.naiveCorrect).toBeLessThan(summary.gateCorrect);
  });
});
