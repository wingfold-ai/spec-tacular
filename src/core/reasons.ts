/**
 * Why a review decision was made.
 *
 * Every decision in the review carries a reason (issue #73): a rejection says
 * what is wrong, a deferral what would verify it, and an acceptance what the
 * reviewer checked or relied on. Without one, `review.md` cannot tell a
 * requirement that was judged from one that was waved through, and pressing
 * `a` a dozen times is the fastest path through a review.
 *
 * Quick picks keep it fast without deciding for the reviewer: they are
 * offered under the prompt, never filled in, and they name something on the
 * card the reviewer can check, never a verdict ("looks good").
 */

import type { ChangeReview } from './review.ts';
import { isRequirement, type ReviewItem } from './requirements.ts';
import { isRisk } from './risks.ts';
import { isQuestion } from './questions.ts';

/** At most this many picks: more is a list to read, not a shortcut. */
const MAX_PICKS = 4;

/** Reasons offered for accepting `item`, from what its card shows. */
export function quickReasons(item: ReviewItem): string[] {
  const picks: string[] = [];
  if (isQuestion(item)) {
    picks.push('my answer is the same');
  } else if (isRequirement(item)) {
    for (const s of item.scenarios.slice(0, 3)) picks.push(`scenario “${s.name}” shows it`);
    picks.push('matches the proposal');
  } else if (isRisk(item)) {
    picks.push('the guard rules it out');
    picks.push('the check would catch it');
  } else {
    picks.push('fits the ground rules');
  }
  return picks.slice(0, MAX_PICKS);
}

/**
 * The reasons given most recently in this change's review, newest first and
 * each once: what `↑` recalls under the prompt.
 */
export function recentReasons(review: ChangeReview, limit = 5): string[] {
  const given = Object.values(review.requirements)
    .filter((r) => r.state !== 'pending' && r.reviewedAt)
    .map((r) => ({ at: r.reviewedAt!, text: (r.note ?? r.deferReason ?? '').trim() }))
    .filter((r) => r.text !== '')
    .sort((a, b) => b.at.localeCompare(a.at));
  const out: string[] = [];
  for (const r of given) {
    if (!out.includes(r.text)) out.push(r.text);
    if (out.length === limit) break;
  }
  return out;
}

/** The reason recorded for an item decided together with its document. */
export function wholeDocumentReason(file: string): string {
  return `accepted with ${file} as a whole`;
}
