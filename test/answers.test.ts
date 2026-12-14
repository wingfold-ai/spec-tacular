import { describe, expect, test } from 'bun:test';
import { answerInstruction, buildComparePrompt, parseComparison } from '../src/core/answers.ts';
import { vagueTerms } from '../src/core/formal/formal.ts';
import { questionsOf, withQuestions } from '../src/core/questions.ts';
import { parseSpecFile } from '../src/core/requirements.ts';
import { emptyReview } from '../src/core/review.ts';
import { renderReviewRecord } from '../src/core/review-record.ts';
import type { ChangeReviewQueue } from '../src/core/change-review.ts';
import { answerQuestion, decideLater, openSession } from '../src/core/session.ts';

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
