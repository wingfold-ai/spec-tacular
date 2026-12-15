import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCrossCheckPrompt,
  crossCheckQuestions,
  decidedInReview,
  findingsFor,
  gatherSources,
  loadCrossCheck,
  parseCrossCheck,
  runCrossCheck,
  uncheckedRequirements,
} from '../src/core/crosscheck.ts';
import { withQuestions } from '../src/core/questions.ts';
import { parseSpecFile, type Requirement } from '../src/core/requirements.ts';
import { emptyReview } from '../src/core/review.ts';
import { renderReviewRecord } from '../src/core/review-record.ts';
import type { ChangeReviewQueue } from '../src/core/change-review.ts';
import { openSession, decide } from '../src/core/session.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const root = () => {
  const d = mkdtempSync(join(tmpdir(), 'spectacular-xc-'));
  dirs.push(d);
  return d;
};
const write = (path: string, content: string) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
};

const SPEC = [
  '## ADDED Requirements',
  '',
  '### Requirement: Export',
  'The system SHALL export expenses as CSV, rounded to whole francs.',
  '',
  '#### Scenario: export',
  '- **WHEN** the user exports',
  '- **THEN** a CSV is written',
  '',
  '### Requirement: Login',
  'The system SHALL lock an account after five failed sign-ins.',
  '',
  '#### Scenario: lock',
  '- **WHEN** five sign-ins fail',
  '- **THEN** the account is locked',
  '',
].join('\n');
const reqs = (spec = SPEC) => parseSpecFile(spec, 'money', '/p/spec.md').requirements as Requirement[];

const REPLY = {
  findings: [
    { requirement: '[money#export]', kind: 'contradicts', source: 'foundation/conventions.md', passage: 'Amounts are kept to the cent.', quote: 'rounded to whole francs', note: 'Rounding loses cents the ground rules keep.' },
    { requirement: 'money#login', kind: 'untraced', source: 'money#login', passage: '', quote: 'after five failed sign-ins', note: 'No source sets the limit.', question: 'How many failed sign-ins lock an account?', answer: 'Five' },
    { requirement: 'money#login', kind: 'untraced', source: 'money#login', passage: '', quote: 'x', note: 'no question given' },
    { requirement: 'money#nope', kind: 'contradicts', source: 'x', passage: 'y', quote: 'z', note: 'unknown requirement' },
    { requirement: 'money#export', kind: 'style', source: 'x', passage: 'y', quote: 'z', note: 'unknown kind' },
  ],
};

describe('parsing the cross-check reply', () => {
  test('keeps findings for checked requirements with a known kind, and an entry for each', () => {
    const [exp, login] = reqs();
    const entries = parseCrossCheck(REPLY, [exp!, login!], emptyReview('c'));
    expect(entries['money#export']!.findings).toHaveLength(1);
    expect(entries['money#export']!.findings[0]).toMatchObject({ kind: 'contradicts', source: 'foundation/conventions.md' });
    // An untraced rule without a question is dropped: there is nothing to ask.
    expect(entries['money#login']!.findings).toEqual([
      expect.objectContaining({ kind: 'untraced', question: 'How many failed sign-ins lock an account?', answer: 'Five' }),
    ]);
    expect(entries['money#nope']).toBeUndefined();
    expect(entries['money#export']!.hash).toBe(exp!.hash);
  });

  test('a reply that is not a list leaves every requirement checked with nothing found', () => {
    const [exp] = reqs();
    expect(parseCrossCheck('garbage', [exp!], emptyReview('c'))['money#export']).toEqual({ hash: exp!.hash, findings: [], asks: true });
  });

  test('an accepted requirement is not reopened: its untraced rules do not ask', () => {
    const [, login] = reqs();
    const review = emptyReview('c');
    review.requirements[login!.id] = { state: 'accepted', hash: login!.hash, at: '' } as never;
    expect(parseCrossCheck(REPLY, [login!], review)['money#login']!.asks).toBe(false);
  });
});

describe('untraced rules as blind questions', () => {
  test('come before the requirements, under the requirement they belong to, with the assumption hidden', () => {
    const items = reqs();
    const check = { change: 'c', checkedAt: '', items: parseCrossCheck(REPLY, items, emptyReview('c')) };
    const extra = crossCheckQuestions(items, check);
    expect(extra).toHaveLength(1);
    expect(extra[0]).toMatchObject({ parent: 'money#login', question: 'How many failed sign-ins lock an account?', answer: 'Five' });
    expect(extra[0]!.text).not.toContain('Five');
    const queue = withQuestions(items, extra);
    expect(queue.map((i) => i.id).indexOf(extra[0]!.id)).toBeLessThan(queue.map((i) => i.id).indexOf('money#login'));
  });

  test('a requirement edited since it was checked has no findings and no questions until it is checked again', () => {
    const items = reqs();
    const check = { change: 'c', checkedAt: '', items: parseCrossCheck(REPLY, items, emptyReview('c')) };
    const edited = reqs(SPEC.replace('five failed', 'three failed'));
    expect(crossCheckQuestions(edited, check)).toHaveLength(0);
    expect(findingsFor(edited[1]!, check)).toBeNull();
    expect(findingsFor(edited[0]!, check)).toHaveLength(1);
    expect(uncheckedRequirements(edited, check).map((r) => r.id)).toEqual(['money#login']);
  });
});

describe('questions already asked or decided', () => {
  test('a cross-check question asked before in other words is dropped', () => {
    // An evaluation run was asked two questions twice.
    const items = reqs();
    const check = { change: 'c', checkedAt: '', items: parseCrossCheck(REPLY, items, emptyReview('c')) };
    const known = [{ id: 'questions#money--login--1', question: 'How many failed sign-ins lock an account' }];
    expect(crossCheckQuestions(items, check, known)).toHaveLength(0);
    // Its own earlier answer is the same question, and keeps it.
    const own = crossCheckQuestions(items, check)[0]!;
    expect(crossCheckQuestions(items, check, [{ id: own.id, question: own.question }])).toHaveLength(1);
  });

  test("the developer's answers and revision requests go into the prompt as decided", () => {
    const items = reqs();
    const review = {
      ...emptyReview('c'),
      answers: {
        'questions#money--login--1': { question: 'How many failed sign-ins lock an account?', requirement: 'Login', agent: 'Five', given: 'Three', at: '' },
        'questions#money--login--2': { question: 'Left open?', requirement: 'Login', agent: 'x', later: true, at: '' },
      },
      revisions: { 'money#export': ['amounts as decimal strings like "12.50"'] },
    };
    const decided = decidedInReview(review, items);
    expect(decided).toEqual([
      '- Asked "How many failed sign-ins lock an account?" (for "Login"), the developer answered: Three',
      '- Revising "Export", the developer asked: amounts as decimal strings like "12.50"',
    ]);
    const prompt = buildCrossCheckPrompt(items, [], decided);
    expect(prompt).toContain('# Decided by the developer in this review');
    expect(prompt).toContain('never ask the developer to confirm it');
    expect(prompt.indexOf('Decided by the developer')).toBeLessThan(prompt.indexOf('# The requirements to check'));
    expect(buildCrossCheckPrompt(items, [])).not.toContain('Decided by the developer');
  });
});

describe('the sources and the prompt', () => {
  test('ground rules, accepted ADRs, baseline specs and the proposal, each named the way findings name them', () => {
    const r = root();
    write(join(r, 'spec-tacular/foundation/conventions.md'), '## Money\n\nAmounts are kept to the cent.\n');
    write(join(r, 'openspec/specs/billing/spec.md'), '### Requirement: Invoices\nThe system SHALL invoice.\n');
    write(join(r, 'proposal.md'), '## Why\nExport expenses.\n');
    const names = gatherSources(r, join(r, 'proposal.md')).map((s) => s.name);
    expect(names).toEqual(['foundation/conventions.md', 'specs/billing/spec.md', 'proposal.md']);
    const prompt = buildCrossCheckPrompt(reqs(), gatherSources(r, join(r, 'proposal.md')));
    expect(prompt).toContain('## foundation/conventions.md');
    expect(prompt).toContain('Amounts are kept to the cent.');
    expect(prompt).toContain('### [money#export] Export');
    expect(prompt).toContain('#### Scenario: lock');
  });

  test('runCrossCheck asks only for what is unchecked, and stores the result', async () => {
    const r = root();
    let asked = 0;
    const ask = async (prompt: string) => {
      asked++;
      expect(prompt).toContain('[money#export]');
      return REPLY;
    };
    const items = reqs();
    const first = await runCrossCheck({ projectRoot: r, change: 'c', proposalPath: null, items, review: emptyReview('c'), ask });
    expect(Object.keys(first!.items).sort()).toEqual(['money#export', 'money#login']);
    expect(loadCrossCheck(r, 'c')).toEqual(first);
    await runCrossCheck({ projectRoot: r, change: 'c', proposalPath: null, items, review: emptyReview('c'), ask });
    expect(asked).toBe(1);
  });
});

test('review.md lists the findings next to the decision', () => {
  const items = reqs();
  const check = { change: 'c', checkedAt: '', items: parseCrossCheck(REPLY, items, emptyReview('c')) };
  let session = openSession('c', items, emptyReview('c'));
  session = decide(session, 'accepted');
  const queue = { change: 'c', requirements: session.items, summary: session.summary, review: session.review, unreadable: [] } as unknown as ChangeReviewQueue;
  const text = renderReviewRecord(queue, { crossCheck: check });
  expect(text).toContain('## Cross-check and reviewer questions');
  expect(text).toMatch(/Export.* — accepted/);
  expect(text).toContain('contradicts: foundation/conventions.md: “Amounts are kept to the cent.” — here: “rounded to whole francs”');
  expect(text).toContain('decides something no source settles: How many failed sign-ins lock an account? (assumed: Five)');
});
