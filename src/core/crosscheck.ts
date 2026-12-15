/**
 * The cross-check: each requirement against what the project already decided
 * (issue #74, and #72's safety net).
 *
 * A requirement is rarely wrong on its own; it is wrong next to a decision
 * made elsewhere: an architecture rule it quietly breaks, an existing spec it
 * contradicts, a scope the proposal never asked for. The drafting agent is
 * told to respect all of it, but nothing puts the two side by side before a
 * person accepts the requirement. Here an agent does, against named sources:
 * the ground rules, the accepted ADRs, the existing specs and the proposal.
 *
 * What it returns is evidence, never a verdict: each finding names its source
 * and quotes both passages, so the reviewer can check it in a glance. None of
 * them blocks a stage. And no finding never means "fine": the card says the
 * check ran, not that the requirement is right.
 *
 * One finding kind is special: an `untraced` rule, one the requirement sets
 * that none of the sources settles. That is a decision the agent took on its
 * own without recording it, and it becomes one more question of the blind
 * round (core/questions.ts), like the ones the agent did record.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { acceptedAdrs } from './decisions.ts';
import { QUESTION_CAPABILITY, questionIds, type Question } from './questions.ts';
import { hashBlock, isRequirement, type Requirement, type ReviewItem } from './requirements.ts';
import type { ChangeReview } from './review.ts';
import { buildScrutinyPrompt, parseScrutiny, type ConsequenceNote, type Scrutiny } from './scrutiny.ts';

export type FindingKind = 'contradicts' | 'overlaps' | 'settles-later' | 'out-of-scope' | 'untraced';

export const FINDING_KINDS: readonly FindingKind[] = ['contradicts', 'overlaps', 'settles-later', 'out-of-scope', 'untraced'];

/** What each kind says on the card. */
export const FINDING_LABEL: Record<FindingKind, string> = {
  contradicts: 'contradicts',
  overlaps: 'overlaps',
  'settles-later': 'settles what was left for later in',
  'out-of-scope': 'reaches beyond',
  untraced: 'decides something no source settles',
};

export interface CrossFinding {
  kind: FindingKind;
  /** Where the related passage is, e.g. `foundation/architecture.md`, `ADR-0003`, `specs/export/spec.md`, `proposal.md`. */
  source: string;
  /** The passage of the source, quoted. Empty for an untraced rule. */
  passage: string;
  /** The requirement's own words the finding is about. */
  quote: string;
  /** One sentence on what to weigh. */
  note: string;
  /** For `untraced`: the open question, phrased to stand on its own, and the answer the requirement assumes. */
  question?: string;
  answer?: string;
}

export interface CrossCheckEntry {
  /** The requirement's hash when it was checked: another text is checked again. */
  hash: string;
  findings: CrossFinding[];
  /**
   * Its untraced rules join the blind round. Only for a requirement still
   * open when the check came back: one already accepted is not reopened, its
   * untraced rules stay findings on its card.
   */
  asks: boolean;
  /**
   * The reviewer agent's questions and risk rating for this text
   * (core/scrutiny.ts). Missing while that agent has not answered for it.
   */
  scrutiny?: Scrutiny;
}

export interface CrossCheck {
  change: string;
  checkedAt: string;
  items: Record<string, CrossCheckEntry>;
}

export function crossCheckPath(projectRoot: string, change: string): string {
  return join(projectRoot, '.spec-tacular', 'crosscheck', `${change}.json`);
}

export function loadCrossCheck(projectRoot: string, change: string): CrossCheck | null {
  try {
    const raw = JSON.parse(readFileSync(crossCheckPath(projectRoot, change), 'utf8')) as CrossCheck;
    return raw && typeof raw.items === 'object' ? raw : null;
  } catch {
    return null;
  }
}

export function saveCrossCheck(projectRoot: string, check: CrossCheck): void {
  const path = crossCheckPath(projectRoot, check.change);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(check, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

/** The requirements whose current text has not been cross-checked yet. */
export function uncheckedRequirements(items: ReviewItem[], check: CrossCheck | null): Requirement[] {
  return items.filter(isRequirement).filter((r) => check?.items[r.id]?.hash !== r.hash);
}

/** A requirement's findings, while its text is the one that was checked. */
export function findingsFor(item: ReviewItem, check: CrossCheck | null): CrossFinding[] | null {
  const entry = check?.items[item.id];
  return entry && entry.hash === item.hash ? entry.findings : null;
}

// --- Sources -----------------------------------------------------------------

export interface Source {
  /** How findings name it. */
  name: string;
  content: string;
}

/** Baseline specs past this many characters are listed by name only. */
const SPEC_BUDGET = 60_000;

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...markdownFiles(path));
    else if (entry.endsWith('.md')) out.push(path);
  }
  return out;
}

const read = (path: string) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

/** What the requirements are checked against, each under the name findings use. */
export function gatherSources(projectRoot: string, proposalPath: string | null): Source[] {
  const sources: Source[] = [];
  const foundation = join(projectRoot, 'spec-tacular', 'foundation');
  for (const file of markdownFiles(foundation)) {
    sources.push({ name: `foundation/${relative(foundation, file)}`, content: read(file) });
  }
  for (const adr of acceptedAdrs(projectRoot)) {
    sources.push({ name: `ADR-${String(adr.number).padStart(4, '0')}`, content: `${adr.title}\n\n${adr.content}` });
  }
  const specs = join(projectRoot, 'openspec', 'specs');
  let budget = SPEC_BUDGET;
  for (const file of markdownFiles(specs)) {
    const content = read(file);
    const name = `specs/${relative(specs, file)}`;
    if (content.length <= budget) {
      sources.push({ name, content });
      budget -= content.length;
    } else {
      sources.push({ name, content: '(too long to include here; its requirement names only)\n' + content.split('\n').filter((l) => l.startsWith('### Requirement:')).join('\n') });
    }
  }
  if (proposalPath) {
    const content = read(proposalPath);
    if (content) sources.push({ name: 'proposal.md', content });
  }
  return sources;
}

// --- The request -------------------------------------------------------------

export const CROSS_CHECK_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          requirement: { type: 'string' },
          kind: { type: 'string', enum: [...FINDING_KINDS] },
          source: { type: 'string' },
          passage: { type: 'string' },
          quote: { type: 'string' },
          note: { type: 'string' },
          question: { type: 'string' },
          answer: { type: 'string' },
        },
        required: ['requirement', 'kind', 'source', 'passage', 'quote', 'note'],
      },
    },
  },
  required: ['findings'],
} as const;

function renderRequirement(r: Requirement): string {
  return [
    `### [${r.id}] ${r.name}`,
    r.text.trim(),
    ...r.scenarios.map((s) => [`#### Scenario: ${s.name}`, ...s.body].join('\n')),
  ].join('\n');
}

export function buildCrossCheckPrompt(requirements: Requirement[], sources: Source[], decided: string[] = []): string {
  return [
    'Cross-check each requirement of a change against what the project already',
    'decided. You are not judging whether a requirement is good. You put it next',
    'to the sources below and report, as evidence a reviewer can check, where it',
    'relates to one of them:',
    '',
    '- contradicts: it conflicts with a ground rule, an ADR or an existing spec.',
    '- overlaps: it duplicates or overlaps an existing spec\'s requirement.',
    '- settles-later: it settles a ground-rule question marked "Decide later".',
    '- out-of-scope: it reaches beyond what the proposal says this change does,',
    '  or touches what its Boundary leaves out.',
    '- untraced: it sets a rule (a limit, a default, an edge-case behaviour) that',
    '  none of the sources settles and that it does not record as an `asked:` or',
    '  `**Asked:**` line. Give `question`, phrased to stand on its own without',
    '  hinting at an answer, and `answer`, what the requirement assumes.',
    '',
    'For every finding: `requirement` is the id in square brackets, exactly;',
    '`source` names the source exactly as its heading below (for untraced, the',
    'requirement\'s own id); `passage` quotes the source\'s words (empty for',
    'untraced); `quote` quotes the requirement\'s words; `note` is one sentence on',
    'what the reviewer should weigh. Quote, never paraphrase. Report only what you',
    'can point to; an empty list is a fine answer. Never report wording, style or',
    'testability: other checks cover those.',
    '',
    '# Sources',
    '',
    ...sources.flatMap((s) => [`## ${s.name}`, '', s.content.trim(), '']),
    ...(decided.length === 0
      ? []
      : [
          '# Decided by the developer in this review',
          '',
          'A rule these settle is traced: never report it as untraced, never ask',
          'it again in other words, and never ask the developer to confirm it.',
          '',
          ...decided,
          '',
        ]),
    '# The requirements to check',
    '',
    ...requirements.flatMap((r) => [renderRequirement(r), '']),
  ].join('\n');
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * The findings of one run, per checked requirement. Each checked requirement
 * gets an entry, findings or not: "checked, nothing found" is recorded too.
 */
export function parseCrossCheck(
  raw: unknown,
  checked: Requirement[],
  review: ChangeReview,
): Record<string, CrossCheckEntry> {
  const list = Array.isArray((raw as { findings?: unknown } | null)?.findings) ? (raw as { findings: unknown[] }).findings : [];
  const out: Record<string, CrossCheckEntry> = {};
  for (const r of checked) {
    const state = review.requirements[r.id]?.state ?? 'pending';
    out[r.id] = { hash: r.hash, findings: [], asks: state === 'pending' || state === 'rejected' };
  }
  for (const f of list) {
    const record = (f ?? {}) as Record<string, unknown>;
    const id = str(record['requirement']).replace(/^\[|\]$/g, '');
    const kind = str(record['kind']) as FindingKind;
    const entry = out[id];
    if (!entry || !FINDING_KINDS.includes(kind)) continue;
    const finding: CrossFinding = {
      kind,
      source: str(record['source']),
      passage: str(record['passage']),
      quote: str(record['quote']),
      note: str(record['note']),
    };
    if (kind === 'untraced') {
      const question = str(record['question']);
      if (!question) continue;
      finding.question = question;
      finding.answer = str(record['answer']);
    }
    entry.findings.push(finding);
  }
  return out;
}

/** Merges one run into what is stored: entries for other texts are replaced. */
export function mergeCrossCheck(change: string, previous: CrossCheck | null, entries: Record<string, CrossCheckEntry>): CrossCheck {
  return { change, checkedAt: new Date().toISOString(), items: { ...(previous?.items ?? {}), ...entries } };
}

// --- Untraced rules as blind questions ---------------------------------------

/**
 * The untraced rules of requirements still open when they were found, as
 * questions of the blind round: answered like the ones the agent recorded,
 * compared with what the requirement assumes, and revised where they differ.
 */
export function crossCheckQuestions(
  requirements: ReviewItem[],
  check: CrossCheck | null,
  /**
   * Questions already in the queue or answered: one asked again in other
   * words is dropped. An evaluation run was asked two questions twice.
   */
  known: { id: string; question: string }[] = [],
): Question[] {
  if (!check) return [];
  const seen = new Map(known.map((k) => [sameQuestion(k.question), k.id]));
  const fresh = (q: Question): boolean => {
    const key = sameQuestion(q.question);
    const at = seen.get(key);
    if (at !== undefined && at !== q.id) return false;
    seen.set(key, q.id);
    return true;
  };
  return requirements.filter(isRequirement).flatMap((r) => {
    const entry = check.items[r.id];
    if (!entry || entry.hash !== r.hash || !entry.asks) return [];
    const ids = questionIds(`${QUESTION_CAPABILITY}#xc--${r.id.replace('#', '--')}--`);
    return entry.findings
      .filter((f) => f.kind === 'untraced' && f.question)
      .map((f): Question => ({
        id: ids(f.question!),
        capability: QUESTION_CAPABILITY,
        name: f.question!,
        text: 'The cross-check found this rule in a requirement, settled by none of the ground rules, ADRs, specs or the proposal. Answer it yourself: what the requirement assumes stays hidden until you have.',
        file: r.file,
        line: r.line,
        hash: hashBlock(`${f.question}\n${f.answer ?? ''}`),
        parent: r.id,
        parentName: r.name,
        question: f.question!,
        answer: f.answer ?? '',
      }))
      .filter(fresh);
  });
}

/** A question's words without case, punctuation or spacing. */
function sameQuestion(question: string): string {
  return question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * What the developer has decided in this review: their answers and what
 * they asked for in each revision. A rule one of them settles is theirs,
 * and asking it back only makes them confirm what they just said.
 */
export function decidedInReview(review: ChangeReview, items: ReviewItem[]): string[] {
  const name = (id: string) => items.find((i) => i.id === id)?.name ?? id;
  const answers = Object.values(review.answers ?? {})
    .filter((a) => a.given)
    .map((a) => `- Asked "${a.question}" (for "${a.requirement}"), the developer answered: ${a.given}`);
  const revisions = Object.entries(review.revisions ?? {}).flatMap(([id, asked]) =>
    asked.map((a) => `- Revising "${name(id)}", the developer asked: ${a}`),
  );
  return [...answers, ...revisions];
}

/**
 * Runs the cross-check for the requirements not yet checked as they read
 * now, stores the result and returns it. Nothing to check returns what is
 * stored without asking the agent.
 */
export async function runCrossCheck(options: {
  projectRoot: string;
  change: string;
  proposalPath: string | null;
  items: ReviewItem[];
  review: ChangeReview;
  ask: (prompt: string) => Promise<unknown>;
  /**
   * The reviewer agent: a separate request with its own prompt and none of
   * the sources, so it doubts the requirement rather than compares it.
   */
  scrutinize?: (prompt: string) => Promise<unknown>;
  consequence?: ConsequenceNote | null;
}): Promise<CrossCheck | null> {
  const previous = loadCrossCheck(options.projectRoot, options.change);
  const todo = uncheckedRequirements(options.items, previous);
  // The reviewer runs for new texts, and again where it failed last time.
  const unscrutinized = options.scrutinize
    ? options.items.filter(isRequirement).filter((r) => {
        const entry = previous?.items[r.id];
        return !entry || entry.hash !== r.hash || !entry.scrutiny;
      })
    : [];
  if (todo.length === 0 && unscrutinized.length === 0) return previous;

  const proposal = options.proposalPath ? read(options.proposalPath) || null : null;
  const sources = gatherSources(options.projectRoot, options.proposalPath);
  const decided = decidedInReview(options.review, options.items);
  const [found, doubted]: [Record<string, CrossCheckEntry>, Record<string, Scrutiny>] = await Promise.all([
    todo.length === 0
      ? Promise.resolve({})
      : options.ask(buildCrossCheckPrompt(todo, sources, decided)).then((raw) =>
          parseCrossCheck(raw, todo, options.review),
        ),
    unscrutinized.length === 0
      ? Promise.resolve({})
      : options.scrutinize!(
          buildScrutinyPrompt(unscrutinized, proposal, options.consequence ?? null, {
            review: decided,
            groundRules: sources.filter((s) => s.name.startsWith('foundation/')),
          }),
        ).then(
          (raw) => parseScrutiny(raw, unscrutinized),
          // Without it the findings still count; it is asked again next time.
          () => ({}) as Record<string, Scrutiny>,
        ),
  ]);

  const entries: Record<string, CrossCheckEntry> = { ...found };
  for (const [id, scrutiny] of Object.entries(doubted)) {
    const entry = entries[id] ?? previous?.items[id];
    if (entry) entries[id] = { ...entry, scrutiny };
  }
  const check = mergeCrossCheck(options.change, previous, entries);
  saveCrossCheck(options.projectRoot, check);
  return check;
}

/** The reviewer's pre-analysis of a requirement, while its text is the one analysed. */
export function scrutinyFor(item: ReviewItem, check: CrossCheck | null): Scrutiny | null {
  const entry = check?.items[item.id];
  return entry && entry.hash === item.hash ? (entry.scrutiny ?? null) : null;
}
