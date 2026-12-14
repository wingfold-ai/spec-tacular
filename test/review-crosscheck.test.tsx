/**
 * The cross-check on the review card (issue #74): its state while it runs,
 * its findings as evidence with both passages quoted, and an honest line when
 * it found nothing or could not run.
 */
import { afterEach, expect, test } from 'bun:test';
import { testRender } from '@opentui/solid';
import type { CrossFinding } from '../src/core/crosscheck.ts';
import { parseSpecFile } from '../src/core/requirements.ts';
import { emptyReview } from '../src/core/review.ts';
import { openSession } from '../src/core/session.ts';
import { ReviewScreen, type ReviewScreenProps } from '../src/tui/review.tsx';

const SPEC = `## ADDED Requirements

### Requirement: Export
The system SHALL export expenses as CSV, rounded to whole francs.

#### Scenario: export
- **WHEN** the user exports
- **THEN** a CSV is written
`;

const open: { destroy: () => void }[] = [];
afterEach(() => {
  for (const r of open.splice(0)) r.destroy();
});

async function frame(crossCheck: ReviewScreenProps['crossCheck']) {
  const items = parseSpecFile(SPEC, 'money', '/p/spec.md').requirements;
  const setup = await testRender(
    () => (
      <ReviewScreen
        session={openSession('c', items, emptyReview('c'))}
        crossCheck={crossCheck}
        onAccept={() => {}}
        onReject={() => {}}
        onDefer={() => {}}
        onSkip={() => {}}
        onEdit={() => {}}
        onMove={() => {}}
        onBack={() => {}}
      />
    ),
    { width: 130, height: 50 },
  );
  open.push(setup.renderer);
  await setup.renderOnce();
  return setup.captureCharFrame().replace(/[│\s]+/g, ' ');
}

const CONTRADICTS: CrossFinding = {
  kind: 'contradicts',
  source: 'foundation/conventions.md',
  passage: 'Amounts are kept to the cent.',
  quote: 'rounded to whole francs',
  note: 'Rounding loses the cents the ground rules keep.',
};

test('while it runs, the card says so', async () => {
  expect(await frame({ state: 'running', findings: null, asks: false })).toContain('cross-check against the ground rules, ADRs, specs and proposal: running');
});

test('a finding names its source and quotes both passages', async () => {
  const text = await frame({ state: 'done', findings: [CONTRADICTS], asks: true });
  expect(text).toContain('! contradicts foundation/conventions.md');
  expect(text).toContain('here: “rounded to whole francs”');
  expect(text).toContain('foundation/conventions.md: “Amounts are kept to the cent.”');
  expect(text).toContain('Rounding loses the cents the ground rules keep.');
});

test('an untraced rule says it is asked in the questions round, or shows the assumption when it is not', async () => {
  const untraced: CrossFinding = { kind: 'untraced', source: 'money#export', passage: '', quote: 'whole francs', note: 'No source sets the rounding.', question: 'How are amounts rounded in an export?', answer: 'To whole francs' };
  expect(await frame({ state: 'done', findings: [untraced], asks: true })).toContain('decides something no source settles — asked in the questions round');
  const accepted = await frame({ state: 'done', findings: [untraced], asks: false });
  expect(accepted).toContain('How are amounts rounded in an export? — assumed: To whole francs');
});

test('nothing found is not a verdict, and a check that could not run says why', async () => {
  expect(await frame({ state: 'done', findings: [], asks: true })).toContain('cross-check: nothing found against the ground rules, ADRs, specs and proposal (not a verdict)');
  expect(await frame({ state: 'off', findings: null, asks: false, reason: 'claude not found' })).toContain('cross-check: not run (claude not found)');
});

test("the reviewer agent's risk and questions come first on the card", async () => {
  const text = await frame({
    state: 'done',
    findings: [],
    asks: true,
    scrutiny: { risk: 'high', why: 'A wrong export loses the cents of every expense.', questions: ['What happens to half a franc?', 'Who reads the CSV, and do they expect cents?'] },
  });
  expect(text).toContain('risk high — A wrong export loses the cents of every expense.');
  expect(text).toContain('a reviewer would ask:');
  expect(text).toContain('? What happens to half a franc?');
  expect(text).toContain('? Who reads the CSV, and do they expect cents?');
  expect(text.indexOf('risk high')).toBeLessThan(text.indexOf('cross-check: nothing found'));
});
