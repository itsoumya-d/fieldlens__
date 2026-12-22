import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repairAssessment, verifyAssessment } from '../../lib/assessmentVerifyRepair';

interface SkillFixture {
  version: string;
  requiredSkillCommands: string[];
  repairable: {
    input: Record<string, unknown>;
    expectedScoreBefore: number;
    expectedScoreAfter: number;
    expectedRounds: number;
  };
  escalated: {
    input: Record<string, unknown>;
    expectedPassed: boolean;
    expectedUnresolved: string[];
  };
}

const ROOT = join(__dirname, '..', '..');
const SKILL_PATH = join(ROOT, 'skills', 'fieldlens-verify', 'SKILL.md');
const FIXTURE_PATH = join(ROOT, 'skills', 'fieldlens-verify', 'fixture.json');

function loadFixture(path: string): SkillFixture {
  const raw = readFileSync(path, 'utf8');
  if (!raw.trim()) throw new Error('Skill fixture file is empty');
  return JSON.parse(raw) as SkillFixture;
}

describe('skills/fieldlens-verify', () => {
  const skillText = readFileSync(SKILL_PATH, 'utf8');
  const fixture = loadFixture(FIXTURE_PATH);
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };

  it('defines frontmatter, one-paragraph trigger, >=5 numbered steps, and human approval gate', () => {
    expect(skillText).toMatch(/^---\nname: fieldlens-verify\ndescription: .+\n---/);
    const whenMatch = skillText.match(/## When to use\n\n([^\n]+)\n\n## Numbered steps/);
    expect(whenMatch).not.toBeNull();
    const steps = skillText.match(/^\d+\. \*\*/gm) ?? [];
    expect(steps.length).toBeGreaterThanOrEqual(5);
    expect(skillText).toMatch(/Approval gate \(mandatory\)/i);
    expect(skillText).toMatch(/wait for explicit human approval/i);
  });

  it('references exact existing npm scripts and required commands verbatim', () => {
    for (const cmd of fixture.requiredSkillCommands) {
      expect(skillText).toContain(cmd);
    }
    expect(pkg.scripts['typecheck']).toBeDefined();
    expect(pkg.scripts['test:offline']).toBeDefined();
    expect(pkg.scripts['test:voice']).toBeDefined();
  });

  it('runs the skill non-recursive verification commands end to end', () => {
    const offlineOut = execSync('npm run test:offline', { cwd: ROOT, encoding: 'utf8' });
    expect(offlineOut).toContain('fail 0');
    const voiceOut = execSync('npm run test:voice', { cwd: ROOT, encoding: 'utf8' });
    expect(voiceOut).toContain('fail 0');
  });

  it('repairs the mechanical assessment fixture from 30 to 100 in 1 round', () => {
    const before = verifyAssessment(fixture.repairable.input);
    expect(before.score).toBe(fixture.repairable.expectedScoreBefore);
    const repaired = repairAssessment(fixture.repairable.input);
    expect(repaired.finalScore).toBe(fixture.repairable.expectedScoreAfter);
    expect(repaired.rounds).toBe(fixture.repairable.expectedRounds);
    expect(repaired.passed).toBe(true);
  });

  it('escalates non-mechanical judgment faults without guessing', () => {
    const result = repairAssessment(fixture.escalated.input);
    expect(result.passed).toBe(fixture.escalated.expectedPassed);
    expect(result.requiresHumanReview).toBe(true);
    expect(result.unresolvedIssues).toEqual(fixture.escalated.expectedUnresolved);
  });

  it('fails clearly on missing or malformed fixture input', () => {
    expect(() => loadFixture(join(ROOT, 'skills', 'fieldlens-verify', 'missing.json'))).toThrow();
    expect(() => JSON.parse('{bad-json')).toThrow();
  });
});
