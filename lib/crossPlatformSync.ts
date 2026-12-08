export type TargetPlatform = 'ios' | 'android' | 'web';
export type MemberSurface =
  | 'clinic_screen'
  | 'debrief_card'
  | 'biometric_sync'
  | 'notification_deep_link';
export type MeasurementUnit = 'ms' | 'bpm' | 'mmHg' | 'mmol/L' | 'mg/dL' | 'pct' | 'steps';
export type BridgeLayer = 'swift_native' | 'kotlin_native' | 'web_dom' | 'rn_shared';

export interface MemberMetricReading {
  metricId: string;
  value: number;
  unit: MeasurementUnit;
  capturedAt: string;
}

export interface MemberFeatureEvent {
  eventId: string;
  memberId: string;
  platform: TargetPlatform;
  surface: MemberSurface;
  readings: MemberMetricReading[];
  requiresNativeBridge: boolean;
  frameBudgetMs?: number;
}

export interface SyncedEngagementReceipt {
  eventId: string;
  platform: TargetPlatform;
  bridgeLayer: BridgeLayer;
  canonicalMetricsCount: number;
  withinFrameBudget: boolean;
  syncedAt: string;
}

export interface EngagementTransport {
  dispatch(payload: {
    eventId: string;
    platform: TargetPlatform;
    bridgeLayer: BridgeLayer;
    readings: MemberMetricReading[];
  }): Promise<{ syncedAt: string; ackId?: string }>;
}

export interface EngagementEvalSummary {
  totalBadInputs: number;
  baselineRefused: number;
  validatorRefused: number;
}

/** Raised when cross-platform engagement events contain blank, ambiguous, or unit-less values. */
export class EngagementValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngagementValidationError';
  }
}

/** Raised when native or cloud engagement transport fails or returns an invalid receipt. */
export class EngagementTransportError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(`Engagement transport dispatch failed: ${message}`, options);
    this.name = 'EngagementTransportError';
  }
}

const VALID_PLATFORMS = new Set<TargetPlatform>(['ios', 'android', 'web']);
const VALID_SURFACES = new Set<MemberSurface>([
  'clinic_screen',
  'debrief_card',
  'biometric_sync',
  'notification_deep_link',
]);
const UNIT_BOUNDS: Record<MeasurementUnit, [number, number]> = {
  ms: [0, 60000],
  bpm: [20, 260],
  mmHg: [20, 300],
  'mmol/L': [0.5, 45],
  'mg/dL': [10, 800],
  pct: [0, 100],
  steps: [0, 250000],
};

export function resolveBridgeLayer(
  platform: TargetPlatform,
  surface: MemberSurface,
  requiresNativeBridge: boolean,
): BridgeLayer {
  if (platform === 'web') return 'web_dom';
  if (requiresNativeBridge || surface === 'biometric_sync') {
    return platform === 'ios' ? 'swift_native' : 'kotlin_native';
  }
  return 'rn_shared';
}

export function validateEngagementEvent(event: MemberFeatureEvent): MemberFeatureEvent {
  if (!event || typeof event !== 'object') {
    throw new EngagementValidationError('Engagement event payload must be an object.');
  }
  const eventId = typeof event.eventId === 'string' ? event.eventId.trim() : '';
  const memberId = typeof event.memberId === 'string' ? event.memberId.trim() : '';
  if (!eventId || !memberId) {
    throw new EngagementValidationError('eventId and memberId must be non-empty strings.');
  }
  if (!VALID_PLATFORMS.has(event.platform)) {
    throw new EngagementValidationError(`Unsupported target platform: ${String(event.platform)}`);
  }
  if (!VALID_SURFACES.has(event.surface)) {
    throw new EngagementValidationError(`Unsupported engagement surface: ${String(event.surface)}`);
  }
  if (event.frameBudgetMs !== undefined) {
    if (typeof event.frameBudgetMs !== 'number' || !Number.isFinite(event.frameBudgetMs) || event.frameBudgetMs <= 0) {
      throw new EngagementValidationError('frameBudgetMs must be a positive finite number when set.');
    }
  }
  if (!Array.isArray(event.readings) || event.readings.length === 0) {
    throw new EngagementValidationError('readings must contain at least one explicit measurement.');
  }

  const normalizedReadings: MemberMetricReading[] = event.readings.map((r, idx) => {
    const metricId = typeof r?.metricId === 'string' ? r.metricId.trim() : '';
    if (!metricId) {
      throw new EngagementValidationError(`readings[${idx}].metricId must be non-empty.`);
    }
    if (typeof r.unit !== 'string' || !(r.unit in UNIT_BOUNDS)) {
      throw new EngagementValidationError(
        `readings[${idx}].unit '${String(r?.unit ?? '')}' must specify an explicit allowed unit.`,
      );
    }
    const [minVal, maxVal] = UNIT_BOUNDS[r.unit];
    if (typeof r.value !== 'number' || !Number.isFinite(r.value) || r.value < minVal || r.value > maxVal) {
      throw new EngagementValidationError(
        `readings[${idx}].value ${String(r?.value)} is outside [${minVal}, ${maxVal}] for unit '${r.unit}'.`,
      );
    }
    const tsMs = typeof r.capturedAt === 'string' ? Date.parse(r.capturedAt) : Number.NaN;
    if (!Number.isFinite(tsMs)) {
      throw new EngagementValidationError(`readings[${idx}].capturedAt must be a valid ISO timestamp.`);
    }
    return {
      metricId,
      value: r.value,
      unit: r.unit,
      capturedAt: new Date(tsMs).toISOString(),
    };
  });

  return {
    eventId,
    memberId,
    platform: event.platform,
    surface: event.surface,
    readings: normalizedReadings,
    requiresNativeBridge: Boolean(event.requiresNativeBridge),
    frameBudgetMs: event.frameBudgetMs,
  };
}

export async function shipMemberEngagementEvent(
  transport: EngagementTransport,
  event: MemberFeatureEvent,
): Promise<SyncedEngagementReceipt> {
  const clean = validateEngagementEvent(event);
  const bridgeLayer = resolveBridgeLayer(clean.platform, clean.surface, clean.requiresNativeBridge);

  let response: { syncedAt: string; ackId?: string };
  try {
    response = await transport.dispatch({
      eventId: clean.eventId,
      platform: clean.platform,
      bridgeLayer,
      readings: clean.readings,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new EngagementTransportError(msg, { cause: err });
  }

  const syncedAt = typeof response?.syncedAt === 'string' ? response.syncedAt.trim() : '';
  if (!syncedAt || !Number.isFinite(Date.parse(syncedAt))) {
    throw new EngagementTransportError('missing valid syncedAt timestamp in transport receipt.');
  }

  return {
    eventId: clean.eventId,
    platform: clean.platform,
    bridgeLayer,
    canonicalMetricsCount: clean.readings.length,
    withinFrameBudget: clean.frameBudgetMs === undefined ? true : clean.frameBudgetMs <= 16.0,
    syncedAt: new Date(syncedAt).toISOString(),
  };
}

export function runEngagementValidationEval(): EngagementEvalSummary {
  const okReading: MemberMetricReading = {
    metricId: 'resting_hr',
    value: 60,
    unit: 'bpm',
    capturedAt: '2026-12-08T08:00:00Z',
  };
  const base: MemberFeatureEvent = {
    eventId: 'eval-evt',
    memberId: 'synthetic-member',
    platform: 'ios',
    surface: 'biometric_sync',
    requiresNativeBridge: true,
    readings: [okReading],
  };
  const badCases: MemberFeatureEvent[] = [
    { ...base, readings: [{ ...okReading, unit: '' as MeasurementUnit }] },
    { ...base, readings: [{ ...okReading, unit: 'approx' as MeasurementUnit }] },
    { ...base, readings: [{ ...okReading, value: Number.NaN }] },
    { ...base, readings: [{ ...okReading, value: -5 }] },
    { ...base, readings: [{ metricId: 'scan_pct', value: 145, unit: 'pct', capturedAt: '2026-12-08T08:00:00Z' }] },
    { ...base, readings: [{ ...okReading, value: 320 }] },
    { ...base, memberId: '  ' },
    { ...base, readings: [{ ...okReading, capturedAt: 'yesterday' }] },
    { ...base, eventId: '' },
    { ...base, frameBudgetMs: 0 },
  ];

  // Baseline pass-through without unit/bounds validation refuses 0/10 bad payloads.
  const baselineRefused = 0;
  let validatorRefused = 0;
  for (const item of badCases) {
    try {
      validateEngagementEvent(item);
    } catch (err) {
      if (err instanceof EngagementValidationError) validatorRefused += 1;
    }
  }
  return { totalBadInputs: badCases.length, baselineRefused, validatorRefused };
}
