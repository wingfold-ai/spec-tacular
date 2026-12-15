/**
 * The reviewer's pre-analysis (issue #74, part two): for each requirement,
 * the questions a careful reviewer should ask of it, and how much a mistake
 * in it would cost.
 *
 * It is a second agent, not the one that drafted the requirement and not the
 * cross-check: it sees the requirement, the proposal, what a failure in the
 * change's code costs and what is already decided (the ground rules, the
 * developer's answers), nothing of the drafting conversation. Its job is
 * to doubt. It never says a requirement looks fine; it says where to look:
 * an assumption nothing proves, an edge case no scenario covers, behaviour
 * that does more than the proposal asked.
 *
 * Its risk rating orders the review: the requirements where a mistake costs
 * most come first, so the attention a reviewer has goes where it matters.
 * Like the cross-check, none of it blocks a stage.
 */

import type { ConsequenceClass } from './classes.ts';
import type { Requirement } from './requirements.ts';

export type Risk = 'high' | 'medium' | 'low';
export const RISKS: readonly Risk[] = ['high', 'medium', 'low'];

export interface Scrutiny {
  /** What a careful reviewer should ask of this requirement, as questions. */
  questions: string[];
  risk: Risk;
  /** One sentence: what a mistake in it would cost. */
  why: string;
}

/** What the change's consequence class says a failure costs, when the project keeps classes. */
export interface ConsequenceNote {
  class: ConsequenceClass;
  /** The class areas' own words on what a failure there costs. */
  why: string;
}

export const SCRUTINY_SCHEMA = {
  type: 'object',
  properties: {
    requirements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          requirement: { type: 'string' },
          questions: { type: 'array', items: { type: 'string' } },
          risk: { type: 'string', enum: [...RISKS] },
          why: { type: 'string' },
        },
        required: ['requirement', 'questions', 'risk', 'why'],
      },
    },
  },
  required: ['requirements'],
} as const;

function renderRequirement(r: Requirement): string {
  return [
    `### [${r.id}] ${r.name}`,
    r.text.trim(),
    ...r.scenarios.map((s) => [`#### Scenario: ${s.name}`, ...s.body].join('\n')),
  ].join('\n');
}

/**
 * What is already decided, so the reviewer does not ask it back. An
 * evaluation run got about ten questions of 32 that asked the developer to
 * confirm what they had just said ("is 99999999.99 the maximum you actually
 * want?"), and five more that re-asked ground rules.
 */
export interface Decided {
  /** The developer's answers and revision requests in this review, one line each. */
  review: string[];
  /** The ground rules, by file. */
  groundRules: { name: string; content: string }[];
}

export function buildScrutinyPrompt(
  requirements: Requirement[],
  proposal: string | null,
  consequence: ConsequenceNote | null,
  decided: Decided = { review: [], groundRules: [] },
): string {
  return [
    'You review requirements another agent drafted, before a developer accepts',
    'them. You did not write them and you do not defend them. For each one,',
    'write the questions a careful reviewer should ask before accepting it:',
    '',
    '- an assumption it makes that nothing in it proves;',
    '- an edge case or failure no scenario covers (empty, zero, duplicate,',
    '  concurrent, too large, missing, not allowed);',
    '- behaviour that does more than the proposal asked, or less;',
    '- a word two people would read differently.',
    '',
    'Ask only what could change the decision: a question whose answer could',
    'make the developer reject or revise the requirement. Leave out what its',
    'scenarios or `Asked:` lines already answer, and what any developer would',
    'answer the same way. At most three for a high risk, two for a medium and',
    'one for a low, the one that matters most first. Each is a question the',
    'developer can answer from what they know, phrased to stand on its own, at',
    'most 25 words. Never write that a requirement looks fine or is clear.',
    '',
    'Then rate the risk: what a mistake in this requirement would cost once',
    'built. high: money, data, security, privacy or something hard to undo;',
    'medium: wrong behaviour users would notice and that can be fixed;',
    'low: cosmetic, or easy to see and change. `why` is one sentence on what',
    'a mistake would cost. Rate the requirement, not how well it is written.',
    '',
    '`requirement` is the id in square brackets, exactly.',
    '',
    ...(decided.review.length > 0 || decided.groundRules.length > 0
      ? [
          '# Already decided',
          '',
          'The developer decided these. Never ask one back, ask them to confirm',
          'it, or question whether they meant it: doubt what is still open.',
          '',
          ...(decided.review.length > 0 ? ['## In this review', '', ...decided.review, ''] : []),
          ...decided.groundRules.flatMap((g) => [`## Ground rules: ${g.name}`, '', g.content.trim(), '']),
        ]
      : []),
    ...(consequence
      ? [
          `# What a failure costs in this change's code (consequence class ${consequence.class})`,
          '',
          consequence.why || '(no reason given)',
          '',
        ]
      : []),
    ...(proposal ? ['# The proposal', '', proposal.trim(), ''] : []),
    '# The requirements',
    '',
    ...requirements.flatMap((r) => [renderRequirement(r), '']),
  ].join('\n');
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * How many questions a card shows, by risk. An evaluation run got 73 for 26
 * requirements, about six of them useful: read on every card, the rest cost
 * the attention the six needed.
 */
export const MAX_QUESTIONS: Record<Risk, number> = { high: 3, medium: 2, low: 1 };

/** The pre-analysis per requirement id, for the requirements asked about. */
export function parseScrutiny(raw: unknown, asked: Requirement[]): Record<string, Scrutiny> {
  const list = Array.isArray((raw as { requirements?: unknown } | null)?.requirements)
    ? (raw as { requirements: unknown[] }).requirements
    : [];
  const ids = new Set(asked.map((r) => r.id));
  const out: Record<string, Scrutiny> = {};
  for (const entry of list) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const id = str(record['requirement']).replace(/^\[|\]$/g, '');
    const risk = str(record['risk']) as Risk;
    if (!ids.has(id) || !RISKS.includes(risk)) continue;
    const questions = (Array.isArray(record['questions']) ? record['questions'] : []).map(str).filter((q) => q !== '');
    out[id] = { questions: questions.slice(0, MAX_QUESTIONS[risk]), risk, why: str(record['why']) };
  }
  return out;
}

/** Sorts high before medium before low before unrated, keeping the order within each. */
export function byRisk<T>(items: T[], riskOf: (item: T) => Risk | null): T[] {
  const rank = (item: T) => {
    const risk = riskOf(item);
    return risk === null ? RISKS.length : RISKS.indexOf(risk);
  };
  return items
    .map((item, i) => ({ item, i, r: rank(item) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}
