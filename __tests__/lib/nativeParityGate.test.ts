import {
  evaluateNativeSurfaceFromTrace,
  evaluateNativeSurfaceParity,
  NativeParityValidationError,
  SurfaceParityInput,
  TraceSourceClient,
  TraceSourceError,
} from '@/lib/nativeParityGate';

function validInput(overrides: Partial<SurfaceParityInput> = {}): SurfaceParityInput {
  return {
    surfaceId: 'portfolio-overview',
    platform: 'android_kotlin',
    deviceTier: 'low_end_android',
    expectedStates: ['loading', 'ready', 'empty', 'error'],
    implementedStates: ['loading', 'ready', 'empty', 'error'],
    frameDurationsMs: [8.4, 11.2, 12.8, 14.5, 15.9, 10.1],
    coldStartMs: 1100,
    scrollStallCount: 0,
    review: { aiGeneratedTranslation: true, humanReviewer: 'mobile-lead', approved: true },
    ...overrides,
  };
}

describe('lib/nativeParityGate', () => {
  it('approves performant Swift and Kotlin migrations with complete parity and human review', () => {
    const swiftReport = evaluateNativeSurfaceParity(
      validInput({ platform: 'ios_swift', deviceTier: 'flagship', coldStartMs: 620 })
    );
    const kotlinReport = evaluateNativeSurfaceParity(validInput());

    expect(swiftReport.readyForRollout).toBe(true);
    expect(swiftReport.framesOver16Ms).toBe(0);
    expect(kotlinReport.readyForRollout).toBe(true);
    expect(kotlinReport.p95FrameMs).toBeLessThanOrEqual(16.0);
    expect(kotlinReport.missingStates).toEqual([]);
  });

  it('rejects empty surface ids, state lists, and empty frame duration samples', () => {
    expect(() => evaluateNativeSurfaceParity(validInput({ surfaceId: '   ' }))).toThrow(
      NativeParityValidationError
    );
    expect(() => evaluateNativeSurfaceParity(validInput({ expectedStates: [] }))).toThrow(
      NativeParityValidationError
    );
    expect(() => evaluateNativeSurfaceParity(validInput({ frameDurationsMs: [] }))).toThrow(
      NativeParityValidationError
    );
  });

  it('rejects malformed negative timings, NaN samples, and unsupported platform values', () => {
    expect(() =>
      evaluateNativeSurfaceParity(validInput({ frameDurationsMs: [12.0, Number.NaN] }))
    ).toThrow(NativeParityValidationError);
    expect(() => evaluateNativeSurfaceParity(validInput({ coldStartMs: -5 }))).toThrow(
      NativeParityValidationError
    );
    expect(() =>
      evaluateNativeSurfaceParity(validInput({ platform: 'flutter' as never }))
    ).toThrow(NativeParityValidationError);
  });

  it('enforces exact 16.0 ms frame, device-tier cold-start, parity, and AI human-review boundaries', () => {
    const exactBoundary = evaluateNativeSurfaceParity(
      validInput({ frameDurationsMs: [16.0, 16.0, 15.5], coldStartMs: 1200 })
    );
    expect(exactBoundary.readyForRollout).toBe(true);
    expect(exactBoundary.framesOver16Ms).toBe(0);

    const overBoundary = evaluateNativeSurfaceParity(
      validInput({
        frameDurationsMs: [14.0, 16.01, 22.5],
        coldStartMs: 1201,
        implementedStates: ['loading', 'ready'],
        scrollStallCount: 2,
        review: { aiGeneratedTranslation: true, humanReviewer: '', approved: false },
      })
    );
    expect(overBoundary.readyForRollout).toBe(false);
    expect(overBoundary.framesOver16Ms).toBe(2);
    expect(overBoundary.missingStates).toEqual(['empty', 'error']);
    expect(overBoundary.violations).toHaveLength(5);
  });

  it('raises TraceSourceError cleanly when telemetry loader times out or returns null', async () => {
    const failingClient: TraceSourceClient = {
      fetchSurfaceTrace: async () => {
        throw new Error('ETIMEDOUT fetching device profiler trace');
      },
    };
    await expect(
      evaluateNativeSurfaceFromTrace(failingClient, 'transfer-confirm', 'ios_swift')
    ).rejects.toThrow(TraceSourceError);

    const missingClient: TraceSourceClient = {
      fetchSurfaceTrace: async () => null,
    };
    await expect(
      evaluateNativeSurfaceFromTrace(missingClient, 'transfer-confirm', 'android_kotlin')
    ).rejects.toThrow("no telemetry trace returned for platform 'android_kotlin'");
  });

  it('holds invariants across 20 deterministic traces and measures RN baseline vs native drop', () => {
    const rnBaseline = evaluateNativeSurfaceParity(
      validInput({
        frameDurationsMs: [12.0, 18.4, 24.1, 19.2, 29.8, 14.0],
        coldStartMs: 1850,
        scrollStallCount: 3,
      })
    );
    const nativeTarget = evaluateNativeSurfaceParity(validInput());
    expect(rnBaseline.framesOver16Ms).toBe(4);
    expect(nativeTarget.framesOver16Ms).toBe(0);

    for (let i = 1; i <= 20; i++) {
      const baseFrames = Array.from({ length: i }, (_, k) => 10 + (k % 6));
      const clean = evaluateNativeSurfaceParity(validInput({ frameDurationsMs: baseFrames }));
      const janky = evaluateNativeSurfaceParity(
        validInput({ frameDurationsMs: [...baseFrames, 17.5, 21.0] })
      );
      expect(clean.readyForRollout).toBe(clean.violations.length === 0);
      expect(janky.framesOver16Ms).toBeGreaterThan(clean.framesOver16Ms);
      expect(janky.readyForRollout).toBe(false);
    }
  });
});
