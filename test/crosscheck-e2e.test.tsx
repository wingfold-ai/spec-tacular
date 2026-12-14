/**
 * The cross-check in the whole app (issues #74 and #72): opening a review
 * starts it in the background; while it runs the card says so, and when it
 * comes back its findings are on the card and a rule no source settles is
 * the first question of the queue.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crossCheckQuestions, loadCrossCheck, parseCrossCheck, saveCrossCheck, type CrossCheck } from '../src/core/crosscheck.ts';
import { answerFoundation, guidedQuestions } from '../src/core/foundation.ts';
import { withQuestions } from '../src/core/questions.ts';
import { capabilityFromPath, parseSpecFile } from '../src/core/requirements.ts';
import { emptyReview } from '../src/core/review.ts';
import { openSession } from '../src/core/session.ts';
import { changeWith, mountApp } from './support/app-harness.tsx';

const mounted: { destroy: () => void }[] = [];
afterEach(() => {
  for (const ui of mounted.splice(0)) ui.destroy();
});

const SPEC = `## ADDED Requirements

### Requirement: Export
The system SHALL export expenses as CSV, rounded to whole francs.

#### Scenario: export
- **WHEN** the user exports
- **THEN** a CSV is written
`;

test('opening a review runs the cross-check; its findings and questions arrive while you read', async () => {
  let file = '';
  let root = '';
  const requirements = () => parseSpecFile(readFileSync(file, 'utf8'), capabilityFromPath(file), file).requirements;
  // What the CLI does: the cross-check's questions ride along in the queue.
  const queue = () => withQuestions(requirements(), crossCheckQuestions(requirements(), loadCrossCheck(root, 'add-export')));
  let finish: (check: CrossCheck) => void = () => {};
  const runs: string[] = [];
  const ui = await mountApp({
    baseline: true,
    changes: [changeWith('add-export', ['proposal', 'specs'])],
    openReview: (change) => openSession(change, queue(), emptyReview(change)),
    reparse: () => queue(),
    crossCheck: {
      unavailable: null,
      load: (change) => loadCrossCheck(root, change),
      run: (change) => {
        runs.push(change);
        return new Promise((resolve) => (finish = resolve));
      },
    },
  });
  mounted.push(ui);
  root = ui.root;
  await ui.press('return');
  for (const q of guidedQuestions(ui.root)) answerFoundation(q.item, 'Decided.');
  await ui.press('c', { ctrl: true });
  const dir = join(ui.root, 'openspec', 'changes', 'add-export', 'specs', 'money');
  mkdirSync(dir, { recursive: true });
  file = join(dir, 'spec.md');
  writeFileSync(file, SPEC);

  await ui.press('v');
  expect(runs).toEqual(['add-export']);
  expect(ui.frame()).toContain('Requirement: Export');
  expect(ui.frame()).toContain('cross-check against the ground rules, ADRs, specs and proposal: running');

  const [req] = requirements();
  const check: CrossCheck = {
    change: 'add-export',
    checkedAt: '',
    items: parseCrossCheck(
      {
        findings: [
          { requirement: req!.id, kind: 'contradicts', source: 'foundation/conventions.md', passage: 'Amounts are kept to the cent.', quote: 'rounded to whole francs', note: 'Rounding loses cents.' },
          { requirement: req!.id, kind: 'untraced', source: req!.id, passage: '', quote: 'whole francs', note: 'Nothing sets it.', question: 'How are amounts rounded in an export?', answer: 'To whole francs' },
        ],
      },
      [req!],
      emptyReview('add-export'),
    ),
  };
  check.items[req!.id]!.scrutiny = { risk: 'high', why: 'Cents are lost.', questions: ['What happens to half a franc?'] };
  saveCrossCheck(ui.root, check);
  finish(check);
  await ui.settle();

  const frame = ui.frame();
  expect(frame).toContain('1 new question from the cross-check, first in the queue (p goes back) · ranked by risk: 1 high first');
  expect(frame).toContain('risk high — Cents are lost.');
  expect(frame).toContain('? What happens to half a franc?');
  // You stay on the requirement you were reading; its findings are on the card.
  expect(frame).toContain('Requirement: Export');
  expect(frame).toContain('! contradicts foundation/conventions.md');
  expect(frame).toContain('decides something no source settles — asked in the questions round');
  // The question is first in the queue, blind.
  await ui.press('p');
  expect(ui.frame()).toContain('How are amounts rounded in an export?');
  expect(ui.frame()).not.toContain('To whole francs');
});
