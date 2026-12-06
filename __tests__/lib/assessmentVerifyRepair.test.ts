import {
  AssessmentVerifyError,
  loadAssessmentRubric,
  repairAssessment,
  verifyAssessment,
} from '@/lib/assessmentVerifyRepair';
import defaultRubric from '@/lib/rubric.json';

describe('lib/assessmentVerifyRepair', () => {
  it('normal case: clean inspection assessment scores 100 and passes without repairs', () => {
    const clean = {
      result: 'warning',
      message: 'Unsecured NM cable near junction box knockout',
      details: ['Clamp missing at top knockout entry', 'Sheathing jacket undamaged'],
      codeReference: 'NEC 314.17(B)',
      recommendation: 'Install a listed two-screw NM cable clamp before energizing.',
      confidence: 0.91,
    };
    const verified = verifyAssessment(clean);
    expect(verified.score).toBe(100);
    expect(verified.passed).toBe(true);
    expect(verified.failedChecks).toHaveLength(0);

    const repaired = repairAssessment(clean);
    expect(repaired.rounds).toBe(0);
    expect(repaired.finalScore).toBe(100);
    expect(repaired.passed).toBe(true);
    expect(repaired.requiresHumanReview).toBe(false);
  });

  it('broken mechanical fixture: rises from under threshold (30) to 100 and logs JSONL rounds', () => {
    const broken = {
      result: ' WARN ',
      message: 'PVC trap primer line slope insufficient',
      details: 'Measure at least 1/4 inch per foot drop ;  ',
      codeReference: ' none ',
      recommendation: 'Adjust hanger spacing to restore 2% drainage grade.',
      confidence: 1.4,
    };

    const before = verifyAssessment(broken);
    expect(before.score).toBe(30);
    expect(before.passed).toBe(false);

    const emitted: string[] = [];
    const repaired = repairAssessment(broken, {
      maxRounds: 3,
      onLedgerLine: (line) => emitted.push(line),
    });

    expect(repaired.initialScore).toBe(30);
    expect(repaired.finalScore).toBe(100);
    expect(repaired.passed).toBe(true);
    expect(repaired.rounds).toBeGreaterThanOrEqual(1);
    expect(repaired.rounds).toBeLessThanOrEqual(3);
    expect(repaired.requiresHumanReview).toBe(false);
    expect(repaired.repairedOutput.result).toBe('warning');
    expect(repaired.repairedOutput.details).toEqual(['Measure at least 1/4 inch per foot drop']);
    expect(repaired.repairedOutput.codeReference).toBeNull();
    expect(repaired.repairedOutput.confidence).toBe(1);

    expect(emitted).toHaveLength(repaired.rounds);
    const parsed = JSON.parse(emitted[emitted.length - 1]);
    expect(parsed.scoreAfter).toBe(100);
    expect(parsed.passed).toBe(true);
    expect(Array.isArray(parsed.fixedFields)).toBe(true);
  });

  it('non-mechanical fault: leaves missing message/recommendation and unknown result untouched for human review', () => {
    const nonMechanical = {
      result: 'unknown_hazard_code',
      message: '   ',
      details: ['Rust visible on shutoff valve stem'],
      codeReference: 'IPC 606.2',
      recommendation: '',
      confidence: 85, // mechanical pct -> 0.85
    };

    const repaired = repairAssessment(nonMechanical, { maxRounds: 3 });
    expect(repaired.requiresHumanReview).toBe(true);
    expect(repaired.passed).toBe(false);
    // Mechanical field was fixed, non-mechanical fields were NOT guessed
    expect(repaired.repairedOutput.confidence).toBe(0.85);
    expect(repaired.repairedOutput.result).toBe('unknown_hazard_code');
    expect(repaired.repairedOutput.message).toBe('   ');
    expect(repaired.repairedOutput.recommendation).toBe('');
    expect(repaired.unresolvedIssues).toEqual(
      expect.arrayContaining(['diagnostic_message_present', 'actionable_recommendation_present', 'result_enum_format']),
    );
  });

  it('malformed and empty input: rejects non-object payloads and invalid maxRounds with AssessmentVerifyError', () => {
    expect(() => verifyAssessment(null)).toThrow(AssessmentVerifyError);
    expect(() => verifyAssessment('not-an-object')).toThrow(AssessmentVerifyError);
    expect(() => repairAssessment({}, { maxRounds: 0 })).toThrow(AssessmentVerifyError);
    expect(() => repairAssessment({}, { maxRounds: 4 })).toThrow(AssessmentVerifyError);
  });

  it('boundary values: enforces threshold=80 exact pass vs 70 fail, confidence [0,1], and max 3 rounds', () => {
    const score80 = {
      result: 'error',
      message: 'Open splice inside stud cavity',
      details: ['Conductor exposed without listed junction box'],
      codeReference: 'NEC 300.15',
      recommendation: 'Install accessible metal junction box with cover plate.',
      confidence: 0,
    };
    const v80 = verifyAssessment(score80);
    expect(v80.score).toBe(100);
    expect(v80.passed).toBe(true);

    const score70 = {
      ...score80,
      message: '', // loses 15 -> 85
      recommendation: '', // loses another 15 -> 70
    };
    const v70 = verifyAssessment(score70);
    expect(v70.score).toBe(70);
    expect(v70.passed).toBe(false);

    const clampedNeg = repairAssessment({ ...score80, confidence: -0.5 }, { maxRounds: 3 });
    expect(clampedNeg.repairedOutput.confidence).toBe(0);
    expect(clampedNeg.ledgerLines.length).toBeLessThanOrEqual(3);
  });

  it('rubric validation & idempotency: rejects invalid rubric weight sums and keeps score monotonic', () => {
    expect(() =>
      loadAssessmentRubric({
        ...defaultRubric,
        checks: defaultRubric.checks.slice(0, 2),
      }),
    ).toThrow(AssessmentVerifyError);

    const sample = {
      result: 'OK',
      message: 'Clean solder joints across copper manifold',
      details: ['Uniform fillet on all 3/4 inch tees'],
      codeReference: '  ipc 605.14  ',
      recommendation: 'Pressure test at 60 psi for 15 minutes.',
    };
    const r1 = repairAssessment(sample);
    const r2 = repairAssessment(r1.repairedOutput);
    expect(r1.finalScore).toBeGreaterThanOrEqual(r1.initialScore);
    expect(r1.finalScore).toBe(100);
    expect(r2.rounds).toBe(0);
    expect(r2.repairedOutput).toEqual(r1.repairedOutput);
  });
});
