/**
 * Comparing the developer's blind answer with the one the agent assumed.
 *
 * The developer answers each of the agent's open questions without seeing
 * the agent's answer (core/questions.ts). Then an agent compares the two:
 * not their wording but what the system would do under each. Where they
 * mean the same, the requirement stands as written. Where they differ, it is
 * revised with the developer's answer (`answerInstruction`), and the
 * revision comes back to the review as any edit does.
 */

import type { Question } from './questions.ts';

export interface Comparison {
  /** Both answers lead the system to behave the same way. */
  same: boolean;
  /** How the behaviour differs, in one sentence; empty when it does not. */
  difference: string;
}

export const COMPARE_SCHEMA = {
  type: 'object',
  properties: {
    same: { type: 'boolean' },
    difference: { type: 'string' },
  },
  required: ['same', 'difference'],
} as const;

export function buildComparePrompt(q: Question, requirementText: string, given: string): string {
  return [
    'A coding agent drafted a requirement and, while writing it, answered an open',
    'question itself. The developer has now answered the same question without',
    "seeing the agent's answer. Decide whether both answers make the system behave",
    'the same way.',
    '',
    'Judge the behaviour, not the wording: "refused" and "rejected with an error"',
    'are the same; "split among every member" and "refused" are not. An answer that',
    'is narrower or broader than the other is different. When unsure, they differ:',
    'a needless revision costs a minute, a silent difference ships the wrong thing.',
    '',
    `Question: ${q.question}`,
    `The agent's answer: ${q.answer || '(none)'}`,
    `The developer's answer: ${given}`,
    '',
    `The requirement ("${q.parentName}"), for context:`,
    requirementText.trim(),
    '',
    'Reply with `same` (true or false) and `difference`: one sentence saying how the',
    "behaviour under the developer's answer differs from the agent's, or an empty",
    'string when it does not.',
  ].join('\n');
}

export function parseComparison(raw: unknown): Comparison {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const same = record['same'] === true;
  const difference = typeof record['difference'] === 'string' ? record['difference'].trim() : '';
  // Anything but a clear "same" counts as different: revising is the safe side.
  return { same, difference: same ? '' : difference };
}

/** An answer as the end of a sentence: its own full stop, not a second one. */
const sentence = (text: string) => text.trim().replace(/[.!]+$/, '');

/** The instruction that revises a requirement with the developer's answer. */
export function answerInstruction(q: Question, given: string): string {
  return (
    `The developer answered the open question “${q.question}” with: ${sentence(given)}. ` +
    `Your draft had assumed: ${q.answer ? sentence(q.answer) : '(no answer)'}. ` +
    "Revise the requirement so its text, its scenarios and any formal form follow the developer's answer, " +
    'and remove the asked line for this question: it is settled.'
  );
}
