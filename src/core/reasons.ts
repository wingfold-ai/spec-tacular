/**
 * Why a review decision was made.
 *
 * A rejection always says what is wrong (the revising agent works from it)
 * and a deferral what would verify it. An acceptance says what the reviewer
 * relied on where it records a choice the project lives with: a design
 * decision, by default (issue #73). A project can ask it for every accept,
 * or for none, in spec-tacular/config.yaml.
 *
 * Quick picks keep it fast without deciding for the reviewer: they are
 * offered under the prompt, never filled in, and they name something on the
 * card the reviewer can check, never a verdict ("looks good").
 */

import type { AcceptReason } from './project-config.ts';
import type { ChangeReview } from './review.ts';
import { isRequirement, type ReviewItem } from './requirements.ts';
import { isRisk } from './risks.ts';
import { isQuestion } from './questions.ts';

/** A decision from design.md, reviewed on its own. */
export function isDesignDecision(item: ReviewItem): boolean {
  return item.capability === 'design';
}

/** Whether accepting `item` asks for a reason under the project's setting. */
export function needsAcceptReason(item: ReviewItem, setting: AcceptReason): boolean {
  if (setting === 'always') return true;
  if (setting === 'never') return false;
  return isDesignDecision(item);
}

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
  } else if (isDesignDecision(item)) {
    picks.push('fits the ground rules');
    picks.push('serves the accepted requirements');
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
