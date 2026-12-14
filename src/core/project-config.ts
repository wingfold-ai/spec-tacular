/**
 * `spec-tacular/config.yaml`: the project's own settings, committed with it,
 * so the whole team works under the same rules. Everything is optional; a
 * missing or unreadable file means the defaults.
 *
 *   review:
 *     accept-reason: required   # or optional
 *
 * Settings that belong to one developer's machine (the agent, its model) stay
 * in flags and environment variables.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export interface ProjectConfig {
  review: {
    /**
     * Whether accepting in the review asks for a reason. Required by default:
     * every human decision carries one (issue #73). `optional` accepts on `a`
     * alone, for teams that decided against it.
     */
    acceptReason: 'required' | 'optional';
  };
}

export const DEFAULT_CONFIG: ProjectConfig = { review: { acceptReason: 'required' } };

export function projectConfigPath(projectRoot: string): string {
  return join(projectRoot, 'spec-tacular', 'config.yaml');
}

export function loadProjectConfig(projectRoot: string): ProjectConfig {
  let raw: unknown;
  try {
    raw = parse(readFileSync(projectConfigPath(projectRoot), 'utf8'));
  } catch {
    return DEFAULT_CONFIG;
  }
  const review = (raw as { review?: Record<string, unknown> } | null)?.review;
  // Anything but an explicit `optional` keeps the default: a typo must not
  // quietly switch reasons off.
  const acceptReason = review?.['accept-reason'] === 'optional' ? 'optional' : 'required';
  return { review: { acceptReason } };
}

/**
 * Why an acceptance outside the review screen (a CLI batch, say) cannot be
 * recorded with `reason`, or null when it can: a reason is given, or the
 * project made accept reasons optional.
 */
export function missingAcceptReason(projectRoot: string, reason: string | undefined): string | null {
  if ((reason ?? '').trim() !== '') return null;
  if (loadProjectConfig(projectRoot).review.acceptReason === 'optional') return null;
  return 'Say what you checked: --reason "…". Every acceptance carries its reason (spec-tacular/config.yaml can make it optional).';
}
