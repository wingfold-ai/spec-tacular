import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadChangeReview } from '../src/core/change-review.ts';
import { loadCrossCheck, runCrossCheck, scrutinyFor } from '../src/core/crosscheck.ts';
import { parseSpecFile, type Requirement } from '../src/core/requirements.ts';
import { emptyReview } from '../src/core/review.ts';
import { renderReviewRecord } from '../src/core/review-record.ts';
import { buildScrutinyPrompt, byRisk, parseScrutiny } from '../src/core/scrutiny.ts';
import { consequenceNote } from '../src/core/scrutiny-context.ts';
import { openSession } from '../src/core/session.ts';
import type { ChangeReviewQueue } from '../src/core/change-review.ts';
import type { OpenSpecChangeStatus } from '../src/adapter/types.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const root = () => {
  const d = mkdtempSync(join(tmpdir(), 'spectacular-scr-'));
  dirs.push(d);
  return d;
};
const write = (path: string, content: string) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
};

const SPEC = `## ADDED Requirements

### Requirement: Show a title
The system SHALL show the group's title at the top.

#### Scenario: title
- **WHEN** a group is opened
- **THEN** its title is shown

### Requirement: Settle debts
The system SHALL move money between members to settle their debts.

#### Scenario: settle
- **WHEN** a member settles
- **THEN** their balance is zero
`;
const reqs = () => parseSpecFile(SPEC, 'groups', '/p/spec.md').requirements as Requirement[];

const REPLY = {
  requirements: [
    { requirement: '[groups#settle-debts]', questions: ['Whose money moves when a member has no balance?', '', 'What if two members settle at once?'], risk: 'high', why: 'Money moves.' },
    { requirement: 'groups#show-a-title', questions: ['What is shown for a group without a title?'], risk: 'low', why: 'Cosmetic.' },
    { requirement: 'groups#nope', questions: ['x'], risk: 'high', why: '' },
    { requirement: 'groups#show-a-title', questions: [], risk: 'severe', why: 'unknown risk' },
  ],
};

describe('the reviewer agent', () => {
  test('its reply is read per requirement: empty questions dropped, unknown ids and risks ignored', () => {
    const out = parseScrutiny(REPLY, reqs());
    expect(out['groups#settle-debts']).toEqual({
      questions: ['Whose money moves when a member has no balance?', 'What if two members settle at once?'],
      risk: 'high',
      why: 'Money moves.',
    });
    expect(out['groups#show-a-title']!.risk).toBe('low');
    expect(out['groups#nope']).toBeUndefined();
  });

  test('is told what is already decided, so it does not ask it back', () => {
    // An evaluation run: about ten of 32 questions asked the developer to
    // confirm what they had just said, five more re-asked ground rules.
    const prompt = buildScrutinyPrompt(reqs(), null, null, {
      review: ['- Asked "Largest amount?" (for "Record"), the developer answered: 99999999.99'],
      groundRules: [{ name: 'foundation/conventions.md', content: '## Money\n\nDecimal strings.' }],
    });
    expect(prompt).toContain('# Already decided');
    expect(prompt).toContain('Never ask one back, ask them to confirm');
    expect(prompt).toContain('the developer answered: 99999999.99');
    expect(prompt).toContain('## Ground rules: foundation/conventions.md');
    expect(prompt.indexOf('# Already decided')).toBeLessThan(prompt.indexOf('# The requirements'));
    expect(buildScrutinyPrompt(reqs(), null, null)).not.toContain('Already decided');
  });

  test('keeps at most three questions for a high risk, two for a medium and one for a low', () => {
    // An evaluation run got 73 questions for 26 requirements, about six useful.
    const many = ['One?', 'Two?', 'Three?', 'Four?'];
    const raw = (risk: string) => ({ requirements: [{ requirement: 'groups#settle-debts', questions: many, risk, why: '' }] });
    const kept = (risk: string) => parseScrutiny(raw(risk), reqs())['groups#settle-debts']!.questions;
    expect(kept('high')).toEqual(['One?', 'Two?', 'Three?']);
    expect(kept('medium')).toEqual(['One?', 'Two?']);
    expect(kept('low')).toEqual(['One?']);
    expect(buildScrutinyPrompt(reqs(), null, null)).toContain('Ask only what could change the decision');
  });

  test('its prompt holds the requirements, the proposal and what a failure costs, and asks it to doubt', () => {
    const prompt = buildScrutinyPrompt(reqs(), '## Why\nSplit costs.', { class: 'P0', why: 'Money is lost.' });
    expect(prompt).toContain('### [groups#settle-debts] Settle debts');
    expect(prompt).toContain('# The proposal');
    expect(prompt).toContain('consequence class P0');
    expect(prompt).toContain('Money is lost.');
    expect(prompt).toContain('Never write that a requirement looks fine');
  });

  test('byRisk puts high first and keeps the order within a level, unrated last', () => {
    const risk: Record<string, 'high' | 'medium' | 'low' | null> = { a: 'low', b: null, c: 'high', d: 'medium', e: 'high' };
    expect(byRisk(['a', 'b', 'c', 'd', 'e'], (x) => risk[x]!)).toEqual(['c', 'e', 'd', 'a', 'b']);
  });

  test('the change class comes from the proposal Boundary and the class areas', () => {
    const r = root();
    write(join(r, 'spec-tacular/classes.yaml'), 'default: P3\nclasses:\n  P0:\n    paths: ["src/payments/**"]\n    why: A wrong transfer loses money.\n');
    write(join(r, 'proposal.md'), '## Boundary\n- `src/payments/`\n');
    expect(consequenceNote(r, join(r, 'proposal.md'))).toEqual({ class: 'P0', why: 'A wrong transfer loses money.' });
    expect(consequenceNote(root(), null)).toBeNull();
  });
});

describe('alongside the cross-check', () => {
  test('both run, separately, and are stored on the same entries', async () => {
    const r = root();
    const prompts: string[] = [];
    const check = await runCrossCheck({
      projectRoot: r,
      change: 'c',
      proposalPath: null,
      items: reqs(),
      review: emptyReview('c'),
      ask: async (p) => (prompts.push(p), { findings: [] }),
      scrutinize: async (p) => (prompts.push(p), REPLY),
    });
    expect(prompts).toHaveLength(2);
    // Separate contexts: the reviewer is not handed the cross-check's sources.
    expect(prompts[1]).not.toContain('# Sources');
    expect(scrutinyFor(reqs()[1]!, check)!.risk).toBe('high');
    expect(loadCrossCheck(r, 'c')).toEqual(check);
  });

  test('a failed reviewer still stores the findings, and it alone is asked again next time', async () => {
    const r = root();
    const base = { projectRoot: r, change: 'c', proposalPath: null, items: reqs(), review: emptyReview('c') };
    let checks = 0;
    const ask = async () => (checks++, { findings: [] });
    const first = await runCrossCheck({ ...base, ask, scrutinize: async () => Promise.reject(new Error('timeout')) });
    expect(Object.keys(first!.items)).toHaveLength(2);
    expect(scrutinyFor(reqs()[0]!, first)).toBeNull();
    const second = await runCrossCheck({ ...base, ask, scrutinize: async () => REPLY });
    expect(checks).toBe(1);
    expect(scrutinyFor(reqs()[0]!, second)!.risk).toBe('low');
  });
});

describe('the review', () => {
  test('the queue puts the riskiest requirement first once it is rated', async () => {
    const r = root();
    const change = join(r, 'openspec/changes/c');
    const file = join(change, 'specs/groups/spec.md');
    write(file, SPEC);
    const status = {
      changeName: 'c',
      changeRoot: change,
      artifacts: [{ id: 'specs', outputPath: 'specs/**/*.md', status: 'done' }],
      artifactPaths: { specs: { outputPath: 'specs/**/*.md', resolvedOutputPath: join(change, 'specs'), existingOutputPaths: [file] } },
    } as unknown as OpenSpecChangeStatus;
    const names = () => loadChangeReview(r, status).requirements.map((x) => x.item.name);
    expect(names()).toEqual(['Show a title', 'Settle debts']);
    await runCrossCheck({
      projectRoot: r,
      change: 'c',
      proposalPath: null,
      items: reqs().map((x) => ({ ...x, file })),
      review: emptyReview('c'),
      ask: async () => ({ findings: [] }),
      scrutinize: async () => REPLY,
    });
    expect(names()).toEqual(['Settle debts', 'Show a title']);
  });

  test('review.md lists the risk and the reviewer questions next to the decision', () => {
    const items = reqs();
    const check = {
      change: 'c',
      checkedAt: '',
      items: Object.fromEntries(items.map((x) => [x.id, { hash: x.hash, findings: [], asks: true, scrutiny: parseScrutiny(REPLY, items)[x.id]! }])),
    };
    const session = openSession('c', items, emptyReview('c'));
    const queue = { change: 'c', requirements: session.items, summary: session.summary, review: session.review, unreadable: [] } as unknown as ChangeReviewQueue;
    const text = renderReviewRecord(queue, { crossCheck: check });
    expect(text).toContain('## Cross-check and reviewer questions');
    expect(text).toMatch(/Settle debts.* — pending · risk high: Money moves\./);
    expect(text).toContain('  - asked: What if two members settle at once?');
  });
});
