export type NativePlatform = 'ios_swift' | 'android_kotlin';
export type DeviceTier = 'low_end_android' | 'mid_tier' | 'flagship';

export interface TranslationReviewRecord {
  aiGeneratedTranslation: boolean;
  humanReviewer?: string;
  approved: boolean;
}

export interface SurfaceParityInput {
  surfaceId: string;
  platform: NativePlatform;
  deviceTier: DeviceTier;
  expectedStates: readonly string[];
  implementedStates: readonly string[];
  frameDurationsMs: readonly number[];
  coldStartMs: number;
  scrollStallCount: number;
  review: TranslationReviewRecord;
  frameBudgetMs?: number;
  coldStartBudgetMs?: number;
}

export interface SurfaceParityReport {
  surfaceId: string;
  platform: NativePlatform;
  deviceTier: DeviceTier;
  framesTotal: number;
  framesOver16Ms: number;
  p95FrameMs: number;
  coldStartMs: number;
  scrollStallCount: number;
  missingStates: string[];
  violations: string[];
  readyForRollout: boolean;
}

export interface TraceSourceClient {
  fetchSurfaceTrace(surfaceId: string, platform: NativePlatform): Promise<SurfaceParityInput | null>;
}

/** Raised when caller-supplied parity or telemetry inputs are empty or malformed. */
export class NativeParityValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NativeParityValidationError';
  }
}

/** Raised when an external benchmark or trace loader rejects, times out, or returns missing data. */
export class TraceSourceError extends Error {
  constructor(surfaceId: string, message: string, options?: ErrorOptions) {
    super(`Trace source failed for '${surfaceId}': ${message}`, options);
    this.name = 'TraceSourceError';
  }
}

const VALID_PLATFORMS = new Set<NativePlatform>(['ios_swift', 'android_kotlin']);
const VALID_TIERS = new Set<DeviceTier>(['low_end_android', 'mid_tier', 'flagship']);
const DEFAULT_FRAME_BUDGET_MS = 16.0;
const DEFAULT_COLD_START_BUDGET_BY_TIER: Record<DeviceTier, number> = {
  low_end_android: 1200,
  mid_tier: 950,
  flagship: 700,
};

function computePercentile(sortedValues: readonly number[], percentile: number): number {
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedValues.length) - 1)
  );
  return Math.round(sortedValues[idx] * 100) / 100;
}

function validateInput(input: SurfaceParityInput): { frameBudgetMs: number; coldStartBudgetMs: number } {
  if (!input || typeof input.surfaceId !== 'string' || !input.surfaceId.trim()) {
    throw new NativeParityValidationError('surfaceId must be a non-empty string.');
  }
  if (!VALID_PLATFORMS.has(input.platform)) {
    throw new NativeParityValidationError(`Unsupported native platform '${String(input.platform)}'.`);
  }
  if (!VALID_TIERS.has(input.deviceTier)) {
    throw new NativeParityValidationError(`Unsupported deviceTier '${String(input.deviceTier)}'.`);
  }
  if (!Array.isArray(input.expectedStates) || input.expectedStates.length === 0) {
    throw new NativeParityValidationError('expectedStates must contain at least one React Native flow state.');
  }
  if (!Array.isArray(input.implementedStates)) {
    throw new NativeParityValidationError('implementedStates must be an array.');
  }
  if (!Array.isArray(input.frameDurationsMs) || input.frameDurationsMs.length === 0) {
    throw new NativeParityValidationError('frameDurationsMs must contain at least one frame timing sample.');
  }
  for (const sample of input.frameDurationsMs) {
    if (typeof sample !== 'number' || !Number.isFinite(sample) || sample <= 0) {
      throw new NativeParityValidationError(`Invalid frame duration sample: ${String(sample)}.`);
    }
  }
  if (typeof input.coldStartMs !== 'number' || !Number.isFinite(input.coldStartMs) || input.coldStartMs < 0) {
    throw new NativeParityValidationError('coldStartMs must be a finite non-negative number.');
  }
  if (!Number.isInteger(input.scrollStallCount) || input.scrollStallCount < 0) {
    throw new NativeParityValidationError('scrollStallCount must be a non-negative integer.');
  }
  if (!input.review || typeof input.review.aiGeneratedTranslation !== 'boolean' || typeof input.review.approved !== 'boolean') {
    throw new NativeParityValidationError('review metadata must specify aiGeneratedTranslation and approved booleans.');
  }
  const frameBudgetMs = input.frameBudgetMs ?? DEFAULT_FRAME_BUDGET_MS;
  const coldStartBudgetMs = input.coldStartBudgetMs ?? DEFAULT_COLD_START_BUDGET_BY_TIER[input.deviceTier];
  if (!Number.isFinite(frameBudgetMs) || frameBudgetMs <= 0 || !Number.isFinite(coldStartBudgetMs) || coldStartBudgetMs <= 0) {
    throw new NativeParityValidationError('Budgets must be finite positive numbers.');
  }
  return { frameBudgetMs, coldStartBudgetMs };
}

/**
 * Evaluates a native Swift or Kotlin migration against React Native state parity,
 * 16 ms frame stability, cold-start device-tier budgets, and human-oversight review rules.
 */
export function evaluateNativeSurfaceParity(input: SurfaceParityInput): SurfaceParityReport {
  const { frameBudgetMs, coldStartBudgetMs } = validateInput(input);
  const surfaceId = input.surfaceId.trim();
  const implementedSet = new Set(input.implementedStates.map((s) => s.trim()).filter(Boolean));
  const missingStates = input.expectedStates
    .map((s) => s.trim())
    .filter((state) => state.length > 0 && !implementedSet.has(state));

  const sortedFrames = [...input.frameDurationsMs].sort((a, b) => a - b);
  const framesOver16Ms = sortedFrames.filter((ms) => ms > frameBudgetMs).length;
  const p95FrameMs = computePercentile(sortedFrames, 95);

  const violations: string[] = [];
  if (missingStates.length > 0) {
    violations.push(`PARITY_MISSING_STATES: ${missingStates.join(', ')}`);
  }
  if (framesOver16Ms > 0) {
    violations.push(`FRAME_BUDGET_EXCEEDED: ${framesOver16Ms} frame(s) > ${frameBudgetMs} ms (p95 ${p95FrameMs} ms)`);
  }
  if (input.coldStartMs > coldStartBudgetMs) {
    violations.push(`COLD_START_EXCEEDED: ${input.coldStartMs} ms > ${coldStartBudgetMs} ms (${input.deviceTier})`);
  }
  if (input.scrollStallCount > 0) {
    violations.push(`SCROLL_STALLS_DETECTED: ${input.scrollStallCount} stall event(s)`);
  }
  if (input.review.aiGeneratedTranslation && (!input.review.approved || !input.review.humanReviewer?.trim())) {
    violations.push('AI_REVIEW_REQUIRED: LLM-translated native surface lacks human reviewer approval');
  }

  return {
    surfaceId,
    platform: input.platform,
    deviceTier: input.deviceTier,
    framesTotal: sortedFrames.length,
    framesOver16Ms,
    p95FrameMs,
    coldStartMs: input.coldStartMs,
    scrollStallCount: input.scrollStallCount,
    missingStates,
    violations,
    readyForRollout: violations.length === 0,
  };
}

/** Loads a trace payload from an injected telemetry source and evaluates native parity. */
export async function evaluateNativeSurfaceFromTrace(
  client: TraceSourceClient,
  surfaceId: string,
  platform: NativePlatform
): Promise<SurfaceParityReport> {
  if (!surfaceId || !surfaceId.trim()) {
    throw new NativeParityValidationError('surfaceId must be a non-empty string.');
  }
  let trace: SurfaceParityInput | null;
  try {
    trace = await client.fetchSurfaceTrace(surfaceId.trim(), platform);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new TraceSourceError(surfaceId.trim(), msg, { cause: err });
  }
  if (!trace) {
    throw new TraceSourceError(surfaceId.trim(), `no telemetry trace returned for platform '${platform}'`);
  }
  return evaluateNativeSurfaceParity(trace);
}
