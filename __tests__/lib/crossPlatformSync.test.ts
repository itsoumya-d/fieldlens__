import {
  EngagementTransport,
  EngagementTransportError,
  EngagementValidationError,
  MemberFeatureEvent,
  resolveBridgeLayer,
  runEngagementValidationEval,
  shipMemberEngagementEvent,
} from '@/lib/crossPlatformSync';

function baseEvent(overrides: Partial<MemberFeatureEvent> = {}): MemberFeatureEvent {
  return {
    eventId: 'evt-101',
    memberId: 'synthetic-member-01',
    platform: 'ios',
    surface: 'biometric_sync',
    requiresNativeBridge: true,
    frameBudgetMs: 12.4,
    readings: [
      {
        metricId: 'resting_hr',
        value: 58,
        unit: 'bpm',
        capturedAt: '2026-12-08T08:00:00Z',
      },
    ],
    ...overrides,
  };
}

describe('lib/crossPlatformSync', () => {
  it('ships valid cross-platform engagement events across iOS Swift, Android Kotlin, and Web', async () => {
    const dispatch = jest.fn().mockResolvedValue({ syncedAt: '2026-12-08T08:00:01Z' });
    const transport: EngagementTransport = { dispatch };

    const iosReceipt = await shipMemberEngagementEvent(transport, baseEvent({ platform: 'ios' }));
    const androidReceipt = await shipMemberEngagementEvent(transport, baseEvent({ platform: 'android' }));
    const webReceipt = await shipMemberEngagementEvent(
      transport,
      baseEvent({ platform: 'web', surface: 'debrief_card', requiresNativeBridge: false }),
    );

    expect(iosReceipt.bridgeLayer).toBe('swift_native');
    expect(iosReceipt.withinFrameBudget).toBe(true);
    expect(androidReceipt.bridgeLayer).toBe('kotlin_native');
    expect(webReceipt.bridgeLayer).toBe('web_dom');
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it('rejects empty identifiers or empty metric lists with EngagementValidationError', async () => {
    const transport: EngagementTransport = { dispatch: jest.fn() };
    await expect(shipMemberEngagementEvent(transport, baseEvent({ memberId: '   ' }))).rejects.toThrow(
      EngagementValidationError,
    );
    await expect(shipMemberEngagementEvent(transport, baseEvent({ readings: [] }))).rejects.toThrow(
      EngagementValidationError,
    );
  });

  it('refuses unit-less, unrecognized-unit, and physiologically invalid readings without guessing', async () => {
    const transport: EngagementTransport = { dispatch: jest.fn() };
    await expect(
      shipMemberEngagementEvent(
        transport,
        baseEvent({
          readings: [{ metricId: 'resting_hr', value: 64, unit: '' as any, capturedAt: '2026-12-08T08:00:00Z' }],
        }),
      ),
    ).rejects.toThrow(/explicit allowed unit/i);

    await expect(
      shipMemberEngagementEvent(
        transport,
        baseEvent({
          readings: [{ metricId: 'scan_completion', value: 145, unit: 'pct', capturedAt: '2026-12-08T08:00:00Z' }],
        }),
      ),
    ).rejects.toThrow(EngagementValidationError);
  });

  it('enforces exact 16.0 ms frame budget boundary and explicit native bridge routing', async () => {
    const transport: EngagementTransport = {
      dispatch: jest.fn().mockResolvedValue({ syncedAt: '2026-12-08T08:00:02Z' }),
    };

    const atCeiling = await shipMemberEngagementEvent(transport, baseEvent({ frameBudgetMs: 16.0 }));
    const overCeiling = await shipMemberEngagementEvent(transport, baseEvent({ frameBudgetMs: 16.01 }));
    expect(atCeiling.withinFrameBudget).toBe(true);
    expect(overCeiling.withinFrameBudget).toBe(false);
    expect(resolveBridgeLayer('ios', 'debrief_card', false)).toBe('rn_shared');
    expect(resolveBridgeLayer('android', 'biometric_sync', false)).toBe('kotlin_native');
  });

  it('wraps failing or malformed transport dependencies in EngagementTransportError', async () => {
    const timeoutTransport: EngagementTransport = {
      dispatch: jest.fn().mockRejectedValue(new Error('network timeout after 3000ms')),
    };
    await expect(shipMemberEngagementEvent(timeoutTransport, baseEvent())).rejects.toThrow(
      /Engagement transport dispatch failed: network timeout/,
    );

    const badRespTransport: EngagementTransport = {
      dispatch: jest.fn().mockResolvedValue({ syncedAt: '  ' }),
    };
    await expect(shipMemberEngagementEvent(badRespTransport, baseEvent())).rejects.toThrow(
      EngagementTransportError,
    );
  });

  it('measures 10/10 refusal on ambiguous bad inputs vs 0/10 baseline and never mutates input', async () => {
    const input = baseEvent();
    const snapshot = JSON.stringify(input);
    const transport: EngagementTransport = {
      dispatch: jest.fn().mockResolvedValue({ syncedAt: '2026-12-08T08:00:03Z' }),
    };
    await shipMemberEngagementEvent(transport, input);
    expect(JSON.stringify(input)).toBe(snapshot);

    const evalSummary = runEngagementValidationEval();
    expect(evalSummary.totalBadInputs).toBe(10);
    expect(evalSummary.baselineRefused).toBe(0);
    expect(evalSummary.validatorRefused).toBe(10);
  });
});
