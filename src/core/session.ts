/**
 * The review session: a cursor over a change's requirement queue, plus the
 * decisions made against it.
 *
 * Pure and I/O-free on purpose. The review loop is the product
 * (docs/problem-analysis.md §3), so its behaviour — what "next" means, what a
 * decision does to the cursor, where you land when you come back — is defined
 * here and tested without a terminal. The TUI only draws the current item.
 */

import { isRequirement, type ReviewItem } from './requirements.ts';
import { isQuestion, type Question } from './questions.ts';
import {
  reconcile,
  setState,
  summarize,
  type AnswerRecord,
  type ChangeReview,
  type ReviewedItem,
  type ReviewState,
  type ReviewSummary,
} from './review.ts';

export interface ReviewSession {
  change: string;
  items: ReviewedItem[];
  /** Index into `items`. Always valid when `items` is non-empty. */
  cursor: number;
  review: ChangeReview;
  summary: ReviewSummary;
  /**
   * Questions passed over with `s` in this sitting. Open questions are put
   * first after every decision, except these: passing one is a choice to
   * read on.
   */
  passed?: string[];
}

/** A state that means "this requirement still needs you". */
function isOpen(item: ReviewedItem): boolean {
  return item.state === 'pending' || item.state === 'rejected';
}

function build(
  change: string,
  items: ReviewItem[],
  review: ChangeReview,
  cursor: number,
): ReviewSession {
  const reviewed = reconcile(items, review);
  return {
    change,
    items: reviewed,
    cursor: reviewed.length === 0 ? 0 : Math.min(Math.max(cursor, 0), reviewed.length - 1),
    review,
    summary: summarize(reviewed),
  };
}

/** What a rebuilt session keeps from the one it replaces. */
function carry(from: ReviewSession, to: ReviewSession): ReviewSession {
  return from.passed ? { ...to, passed: from.passed } : to;
}

/**
 * Opens a session, resuming where the last one stopped.
 *
 * The stored cursor is a requirement id, not an index: an index would silently
 * point at a different requirement as soon as one is added or removed above it,
 * which is exactly when resuming matters most.
 */
export function openSession(
  change: string,
  items: ReviewItem[],
  review: ChangeReview,
): ReviewSession {
  const reviewed = reconcile(items, review);
  const stored = review.cursor ? reviewed.findIndex((i) => i.item.id === review.cursor) : -1;
  // No stored position (or it points at a requirement that is gone): start at
  // the first thing that needs attention rather than at the top, so reopening
  // a mostly-reviewed change does not make you walk past the accepted ones.
  // Where you left off only while it still needs you: once it is decided,
  // what came after it (new risks, a harness) is where the work is.
  const firstOpen = reviewed.findIndex(isOpen);
  const start = stored !== -1 && (isOpen(reviewed[stored]!) || firstOpen === -1) ? stored : Math.max(firstOpen, 0);
  return build(change, items, review, start);
}

export function currentItem(session: ReviewSession): ReviewedItem | null {
  return session.items[session.cursor] ?? null;
}

/** Moves the cursor by `delta`, clamped. Never wraps — see `moveTo`. */
export function move(session: ReviewSession, delta: number): ReviewSession {
  if (session.items.length === 0) return session;
  // Clamped rather than wrapping: `n` at the end of the queue jumping to the
  // start would lose your place in a list of forty requirements.
  const next = Math.min(Math.max(session.cursor + delta, 0), session.items.length - 1);
  return withCursor(session, next);
}

export function moveTo(session: ReviewSession, index: number): ReviewSession {
  if (session.items.length === 0) return session;
  return withCursor(session, Math.min(Math.max(index, 0), session.items.length - 1));
}

function withCursor(session: ReviewSession, cursor: number): ReviewSession {
  const id = session.items[cursor]?.item.id ?? null;
  return { ...session, cursor, review: { ...session.review, cursor: id } };
}

/**
 * The next requirement still needing attention, searching forward and then
 * wrapping once.
 *
 * Wrapping is right here but wrong for `n`/`p`: this answers "what else needs
 * me?", which has no spatial meaning, whereas `n` is a step through a list.
 * Returns the current index when nothing is open.
 */
export function nextOpenIndex(session: ReviewSession, from: number): number {
  const n = session.items.length;
  for (let step = 1; step <= n; step++) {
    const i = (from + step) % n;
    if (isOpen(session.items[i]!)) return i;
  }
  return from;
}

/**
 * Where a decision moves on to: an open question before anything else.
 *
 * Questions are answered before any requirement is read, so no wording
 * suggests the answer. An evaluation run answered seven, revised a
 * requirement with one of the answers, and from that requirement on was led
 * through the requirements: ten questions came only after their requirements
 * were accepted. A cross-check that finishes mid-review adds questions too.
 */
function nextAfterDecision(session: ReviewSession, from: number): number {
  const n = session.items.length;
  const passed = new Set(session.passed ?? []);
  for (let step = 1; step <= n; step++) {
    const i = (from + step) % n;
    const it = session.items[i]!;
    if (isQuestion(it.item) && isOpen(it) && !passed.has(it.item.id)) return i;
  }
  return nextOpenIndex(session, from);
}

/** `s` — leave the decision for later and move on. */
export function skip(session: ReviewSession): ReviewSession {
  if (session.items.length === 0) return session;
  const current = currentItem(session);
  const passed = current && isQuestion(current.item) ? [...new Set([...(session.passed ?? []), current.item.id])] : session.passed;
  return withCursor({ ...session, ...(passed ? { passed } : {}) }, nextOpenIndex(session, session.cursor));
}

/**
 * Records a decision and advances to the next open requirement.
 *
 * Returns the session unchanged when the queue is empty, so a caller need not
 * special-case it before every keystroke.
 */
export function decide(
  session: ReviewSession,
  state: ReviewState,
  extra: { note?: string; deferReason?: string } = {},
): ReviewSession {
  const item = currentItem(session);
  if (!item) return session;
  if (state === 'accepted' && (questionLeftOpen(session, item.item) || questionUnanswered(session, item.item))) return session;

  const review = setState(session.review, item.item, state, extra);
  const items = session.items.map((i) => i.item);
  // Rebuilt at the old cursor first so `nextOpenIndex` sees the decision that
  // was just made; otherwise accepting the last open item would loop back to it.
  const updated = carry(session, build(session.change, items, review, session.cursor));
  return withCursor(updated, nextAfterDecision(updated, updated.cursor));
}

/** Re-reads the queue from freshly parsed Markdown, keeping your place. */
export function refresh(session: ReviewSession, items: ReviewItem[]): ReviewSession {
  const id = currentItem(session)?.item.id;
  const rebuilt = carry(session, build(session.change, items, session.review, session.cursor));
  const at = id ? rebuilt.items.findIndex((i) => i.item.id === id) : -1;
  return at === -1 ? rebuilt : withCursor(rebuilt, at);
}

/** Position in the queue, 1-based, for display. */
export function position(session: ReviewSession): { index: number; total: number } {
  const current = currentItem(session);
  if (!current) return { index: 0, total: 0 };
  // Counted among its own kind: "requirement 41 of 44" over a queue that
  // holds questions too jumped to "45 of 47" when a cross-check added three.
  const kind = kindOf(current.item);
  const same = session.items.filter((i) => kindOf(i.item) === kind);
  return { index: same.indexOf(current) + 1, total: same.length };
}

function kindOf(item: ReviewItem): string {
  if (isQuestion(item)) return 'question';
  if (isRequirement(item)) return 'requirement';
  return item.capability.split('/')[0]!;
}

/**
 * Records the developer's answer to the current question and moves on.
 *
 * The question counts as answered either way; `agreed` says whether the
 * agent's hidden answer meant the same. Where it did not, the requirement is
 * revised with the developer's answer, and that revision is reviewed like
 * any other edit: it comes back pending.
 */
export function answerQuestion(
  session: ReviewSession,
  given: string,
  comparison: { agreed: boolean; difference?: string; groundRule?: boolean },
): ReviewSession {
  const current = currentItem(session);
  if (!current || !isQuestion(current.item)) return session;
  const q = current.item;
  const record: AnswerRecord = {
    question: q.question,
    requirement: q.parentName,
    agent: q.answer,
    given,
    agreed: comparison.agreed,
    ...(comparison.difference ? { difference: comparison.difference } : {}),
    ...(comparison.groundRule ? { groundRule: true } : {}),
    at: new Date().toISOString(),
  };
  let review: ChangeReview = { ...session.review, answers: { ...session.review.answers, [q.id]: record } };
  // Answered at last: the requirement it held back is open again, to be
  // read with the answer.
  const parent = session.items.find((i) => i.item.id === q.parent);
  if (parent?.state === 'deferred' && parent.review.deferReason === `${OPEN_QUESTION}${q.question}`) {
    review = setState(review, parent.item, 'pending');
  }
  return decide({ ...session, review }, 'accepted', { note: given });
}

const OPEN_QUESTION = 'open question: ';

/**
 * A question of `item` left for later. While there is one, the requirement
 * is not accepted: accepting it would build on an answer nobody gave.
 */
export function questionLeftOpen(session: ReviewSession, item: ReviewItem): Question | null {
  const left = session.items.find((i) => isQuestion(i.item) && i.item.parent === item.id && i.state === 'deferred');
  return left ? (left.item as Question) : null;
}

/** Every question of `item` not answered yet: their answers stay hidden. */
export function questionsUnanswered(session: ReviewSession, item: ReviewItem): Question[] {
  return session.items.filter((i) => isQuestion(i.item) && i.item.parent === item.id && isOpen(i)).map((i) => i.item as Question);
}

/**
 * A question of `item` not answered yet. Accepting the requirement first
 * would read the answer off its text: an evaluation run accepted one while a
 * cross-check question on it was open, and the question was never asked.
 */
export function questionUnanswered(session: ReviewSession, item: ReviewItem): Question | null {
  const open = session.items.find((i) => isQuestion(i.item) && i.item.parent === item.id && isOpen(i));
  return open ? (open.item as Question) : null;
}

/**
 * The cursor on the next open question, after a revision is written: a
 * revision made from an answer would otherwise lead on through the
 * requirements, past the questions still waiting. The revised requirement
 * comes up again after them. Without one, the session is returned as it is.
 */
export function backToQuestions(session: ReviewSession): ReviewSession {
  const passed = new Set(session.passed ?? []);
  const at = session.items.findIndex((i) => isQuestion(i.item) && isOpen(i) && !passed.has(i.item.id));
  return at === -1 ? session : withCursor(session, at);
}

/**
 * `d` on a question: left for later. The question and the requirement that
 * depends on it are deferred, with the open question as the reason, so the
 * register keeps both and nothing is built on an answer nobody gave.
 */
export function decideLater(session: ReviewSession): ReviewSession {
  const current = currentItem(session);
  if (!current || !isQuestion(current.item)) return session;
  const q = current.item;
  let review = setState(session.review, q, 'deferred', { deferReason: 'left for later' });
  const parent = session.items.find((i) => i.item.id === q.parent);
  // Accepted or not: an evaluation run accepted the requirement before its
  // question came up, left the question for later, and the requirement went
  // through design and archive into the baseline as if it were decided.
  // Deferred, it diverts to the pending-validation register at archive.
  if (parent) {
    review = setState(review, parent.item, 'deferred', { deferReason: `${OPEN_QUESTION}${q.question}` });
  }
  review = {
    ...review,
    answers: {
      ...review.answers,
      [q.id]: { question: q.question, requirement: q.parentName, agent: q.answer, later: true, at: new Date().toISOString() },
    },
  };
  const updated = carry(session, build(session.change, session.items.map((i) => i.item), review, session.cursor));
  return withCursor(updated, nextAfterDecision(updated, updated.cursor));
}
