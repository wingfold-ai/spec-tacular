import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildContext, renderContext } from '../src/core/context.ts';
import { DECIDED_IN_REVIEW, foundationDir, guidedQuestions, isUnanswered, loadFoundation, recordGroundRule } from '../src/core/foundation.ts';
import { withQuestions } from '../src/core/questions.ts';
import { parseSpecFile } from '../src/core/requirements.ts';
import { emptyReview } from '../src/core/review.ts';
import { renderReviewRecord } from '../src/core/review-record.ts';
import type { ChangeReviewQueue } from '../src/core/change-review.ts';
import { answerQuestion, openSession } from '../src/core/session.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const root = () => {
  const d = mkdtempSync(join(tmpdir(), 'spectacular-rule-'));
  dirs.push(d);
  return d;
};

describe('an answer kept as a ground rule', () => {
  test('becomes a section of foundation/decided-in-review.md, answered', () => {
    const r = root();
    recordGroundRule(r, { question: 'Are negative amounts allowed?', answer: 'No; they are refused.', change: 'add-expenses' });
    const text = readFileSync(join(foundationDir(r), DECIDED_IN_REVIEW), 'utf8');
    expect(text).toContain('# Decided in review');
    expect(text).toContain('## Are negative amounts allowed?\n\nNo; they are refused.\n\nDecided in the review of `add-expenses`.');
    const [item] = loadFoundation(r);
    expect(item).toMatchObject({ capability: 'foundation/decided-in-review', name: 'Are negative amounts allowed?' });
    // Answered: it never holds back the first change the way a TBD does.
    expect(isUnanswered(item!)).toBe(false);
    expect(guidedQuestions(r).map((q) => q.title)).toContain('decided-in-review');
  });

  test('the same question answered again replaces its section, others stay', () => {
    const r = root();
    recordGroundRule(r, { question: 'Q1?', answer: 'first', change: 'a' });
    recordGroundRule(r, { question: 'Q2?', answer: 'other', change: 'a' });
    recordGroundRule(r, { question: 'Q1?', answer: 'second', change: 'b' });
    const text = readFileSync(join(foundationDir(r), DECIDED_IN_REVIEW), 'utf8');
    expect(text.match(/## Q1\?/g)).toHaveLength(1);
    expect(text).toContain('## Q1?\n\nsecond\n\nDecided in the review of `b`.');
    expect(text).not.toContain('first');
    expect(text).toContain('## Q2?\n\nother');
  });

  test('every agent reads it as a ground rule', () => {
    const r = root();
    recordGroundRule(r, { question: 'Are negative amounts allowed?', answer: 'No; they are refused.', change: 'c' });
    const context = renderContext(buildContext(r, []));
    expect(context).toContain('# Project ground rules');
    expect(context).toContain('Are negative amounts allowed?');
    expect(context).toContain('No; they are refused.');
  });

  test('review.md says the answer became a ground rule', () => {
    const SPEC = '## ADDED Requirements\n\n### Requirement: Amounts\nThe system SHALL store amounts.\n\n**Asked:** Are negative amounts allowed? — No.\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n';
    const [req] = parseSpecFile(SPEC, 'money', '/p/spec.md').requirements;
    let session = openSession('c', withQuestions([req!]), emptyReview('c'));
    session = answerQuestion(session, 'No, refused', { agreed: true, groundRule: true });
    const queue = { change: 'c', requirements: session.items, summary: session.summary, review: session.review, unreadable: [] } as unknown as ChangeReviewQueue;
    expect(renderReviewRecord(queue)).toMatch(/the same; the requirement stays; now a ground rule/);
  });
});
