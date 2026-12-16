import { describe, expect, test } from 'bun:test';
import { answerInstruction, buildComparePrompt, parseComparison } from '../src/core/answers.ts';
import { vagueTerms } from '../src/core/formal/formal.ts';
import { assumedAnswer, concealAnswers, HIDDEN_ANSWER, migrateQuestionIds, questionsOf, withQuestions } from '../src/core/questions.ts';
import { planArchive } from '../src/core/archive.ts';
import { parseSpecFile } from '../src/core/requirements.ts';
import { emptyReview, setState } from '../src/core/review.ts';
import { renderReviewRecord } from '../src/core/review-record.ts';
import type { ChangeReviewQueue } from '../src/core/change-review.ts';
import { renderContext, type ContextBundle } from '../src/core/context.ts';
import { answerQuestion, backToQuestions, currentItem, decide, decideLater, moveTo, openSession, questionLeftOpen, questionUnanswered } from '../src/core/session.ts';

const SPEC = `## ADDED Requirements

### Requirement: Amounts in cents
The system SHALL store amounts as whole cents.

**Asked:** How is a third of a cent rounded? — Half up, to the nearest cent.
**Asked:** Are negative amounts allowed? — No; they are refused.

\`\`\`text
**Asked:** this is an example inside a code block, not a question
\`\`\`

#### Scenario: a third
- **WHEN** 1.00 is split three ways
- **THEN** the shares are 0.33, 0.33 and 0.34
`;
const [req] = parseSpecFile(SPEC, 'money', '/p/spec.md').requirements;

describe('questions in a prose requirement', () => {
  test('**Asked:** lines are questions too, outside code blocks only', () => {
    const qs = questionsOf(req!);
    expect(qs.map((q) => [q.question, q.answer])).toEqual([
      ['How is a third of a cent rounded?', 'Half up, to the nearest cent.'],
      ['Are negative amounts allowed?', 'No; they are refused.'],
    ]);
    expect(qs.every((q) => q.parent === req!.id && q.parentName === 'Amounts in cents')).toBe(true);
  });

  test('the words a question settles are not flagged as vague', () => {
    const [r] = parseSpecFile(
      '## ADDED Requirements\n\n### Requirement: R\nThe system SHALL answer within 2 seconds.\n\n**Asked:** "promptly" means within how long? — 2 seconds.\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n',
      'x',
      'f',
    ).requirements;
    expect(vagueTerms(r!)).toEqual([]);
  });
});

describe('comparing a blind answer', () => {
  const [q] = questionsOf(req!);

  test('the prompt carries both answers and the requirement, and asks about behaviour', () => {
    const prompt = buildComparePrompt(q!, req!.text, 'round to even');
    expect(prompt).toContain("The agent's answer: Half up, to the nearest cent.");
    expect(prompt).toContain("The developer's answer: round to even");
    expect(prompt).toContain('The system SHALL store amounts as whole cents.');
    expect(prompt).toContain('Judge the behaviour, not the wording');
  });

  test('anything but a clear "same" counts as different', () => {
    expect(parseComparison({ same: true, difference: 'ignored' })).toEqual({ same: true, difference: '' });
    expect(parseComparison({ same: false, difference: ' rounds differently ' })).toEqual({ same: false, difference: 'rounds differently' });
    expect(parseComparison({ same: 'yes' })).toEqual({ same: false, difference: '' });
    expect(parseComparison(null)).toEqual({ same: false, difference: '' });
  });

  test('the revision instruction names both answers and settles the question', () => {
    const text = answerInstruction(q!, 'Round half to even.');
    expect(text).toContain('with: Round half to even.');
    expect(text).toContain('Your draft had assumed: Half up, to the nearest cent.');
    expect(text).not.toContain('..');
    expect(text).toContain('remove the asked line');
  });
});

describe('the record of blind answers', () => {
  test('review.md lists each question with both answers and what came of it', () => {
    let session = openSession('c', withQuestions([req!]), emptyReview('c'));
    session = answerQuestion(session, 'round half to even', { agreed: false, difference: 'a half cent rounds down sometimes' });
    session = decideLater(session);
    const queue = { change: 'c', requirements: session.items, summary: session.summary, review: session.review, unreadable: [] } as unknown as ChangeReviewQueue;
    const record = renderReviewRecord(queue);
    expect(record).toContain('## Questions answered blind');
    expect(record).toMatch(/On “Amounts in cents”: How is a third of a cent rounded\? · you: round half to even · agent: Half up, to the nearest cent\. — different \(a half cent rounds down sometimes\); the requirement is revised/);
    expect(record).toMatch(/Are negative amounts allowed\? · agent: No; they are refused\. — left for later; the requirement is deferred/);
  });
});

describe('a question left for later holds its requirement back', () => {
  const at = (s: ReturnType<typeof openSession>, id: string) => s.items.find((i) => i.item.id === id)!;

  test('even one accepted before the question came up', () => {
    // An evaluation run: the requirement was accepted, its question left for
    // later, and the requirement reached the baseline as if it were decided.
    // Accepted as an earlier version allowed, or before a cross-check added the question.
    let session = openSession('c', withQuestions([req!]), setState(emptyReview('c'), req!, 'accepted'));
    expect(at(session, req!.id).state).toBe('accepted');
    session = decideLater(moveTo(session, 1));
    expect(at(session, req!.id).state).toBe('deferred');
    expect(at(session, req!.id).review.deferReason).toBe('open question: Are negative amounts allowed?');
  });

  test('is not accepted while the question is open, and reopens once it is answered', () => {
    let session = openSession('c', withQuestions([req!]), emptyReview('c'));
    session = decideLater(moveTo(session, 1));
    const held = moveTo(session, 2);
    expect(questionLeftOpen(held, req!)?.question).toBe('Are negative amounts allowed?');
    expect(at(decide(held, 'accepted'), req!.id).state).toBe('deferred');

    session = answerQuestion(moveTo(session, 1), 'No, refused', { agreed: true });
    expect(at(session, req!.id).state).toBe('pending');
    expect(questionLeftOpen(session, req!)).toBeNull();
    // Its other question is still unanswered: that holds it too.
    expect(questionUnanswered(session, req!)?.question).toBe('How is a third of a cent rounded?');
    expect(at(decide(moveTo(session, 2), 'accepted'), req!.id).state).toBe('pending');
    session = answerQuestion(moveTo(session, 0), 'Half up', { agreed: true });
    expect(at(decide(moveTo(session, 2), 'accepted'), req!.id).state).toBe('accepted');
  });
});

describe('what the agents are told about a requirement held back by a question', () => {
  test('it is undecided, not accepted in principle', () => {
    let session = openSession('c', withQuestions([req!]), emptyReview('c'));
    session = decideLater(moveTo(session, 1));
    const deferred = session.items.filter((i) => i.state === 'deferred' && i.item.id === req!.id);
    const text = renderContext({ foundation: [], decisions: [], accepted: [], deferred, missing: [] } as unknown as ContextBundle);
    expect(text).toContain('# Requirements waiting on an open question');
    expect(text).toContain('Do not\ndesign, plan or build an answer to it');
    expect(text).toContain('- money: Amounts in cents (open question: Are negative amounts allowed?)');
    expect(text).not.toContain('Accepted in principle');
    // Its text still carries the drafting agent's answer; it is named as a guess.
    expect(text).toContain('Its text assumes "No; they are refused.": the drafting agent\'s guess, not a decision');
  });

  test('the pending register says which answer the text assumes', () => {
    let session = openSession('c', withQuestions([req!]), emptyReview('c'));
    session = decideLater(moveTo(session, 1));
    const [diverted] = planArchive('c', session.items.filter((i) => i.item.id === req!.id)).diverting;
    expect(diverted!.needs).toBe('open question: Are negative amounts allowed? — the text assumes "No; they are refused.", which nobody decided');
    expect(assumedAnswer(req!, 'needs a deployed instance')).toBeNull();
  });
});

describe('ids of questions', () => {
  test('come from their words, so removing one does not hand its answer to the next', () => {
    // An evaluation run: a revision removed question 2's line, and question
    // 3 took its number, its answer and a "changed since you accepted it".
    const [a, b] = questionsOf(req!);
    expect(a!.id).toBe('questions#money--amounts-in-cents--how-is-a-third-of-a-cent-rounded');
    const [r2] = parseSpecFile(SPEC.replace(/\*\*Asked:\*\* How is a third[^\n]*\n/, ''), 'money', '/p/spec.md').requirements;
    expect(questionsOf(r2!).map((q) => q.id)).toEqual([b!.id]);
  });

  test('decisions stored under the old numbered ids move to the new ones', () => {
    const [a, b] = questionsOf(req!);
    const review = {
      ...emptyReview('c'),
      requirements: { 'questions#money--amounts-in-cents--2': { state: 'accepted' as const, hash: b!.hash, reviewedAt: '' } },
      answers: { 'questions#money--amounts-in-cents--2': { question: b!.question, requirement: 'Amounts in cents', agent: 'x', given: 'No', at: '' } },
    };
    const moved = migrateQuestionIds(review, [a!, b!]);
    expect(moved.requirements[b!.id]?.state).toBe('accepted');
    expect(moved.answers?.[b!.id]?.given).toBe('No');
    expect(moved.answers?.['questions#money--amounts-in-cents--2']).toBeUndefined();
    expect(moved.requirements[a!.id]).toBeUndefined();
  });
});

describe('after a revision is written', () => {
  test('the review goes back to the questions still open', () => {
    let session = openSession('c', withQuestions([req!]), emptyReview('c'));
    session = answerQuestion(session, 'Half up', { agreed: true });
    expect(currentItem(backToQuestions(moveTo(session, 2)))!.item.name).toBe('Are negative amounts allowed?');
    session = answerQuestion(moveTo(session, 1), 'No', { agreed: true });
    expect(currentItem(backToQuestions(moveTo(session, 2)))!.item.id).toBe(req!.id);
  });
});

describe('answers kept hidden while revising', () => {
  test("only the unanswered questions' answers, only on their asked lines", () => {
    const [rounding, negative] = questionsOf(req!);
    const text = concealAnswers(req!.text, [negative!]);
    expect(text).not.toContain('No; they are refused.');
    expect(text).toContain(`Are negative amounts allowed? — ${HIDDEN_ANSWER}`);
    expect(text).toContain(rounding!.answer);
    expect(concealAnswers(req!.text, [])).toBe(req!.text);
  });
});
