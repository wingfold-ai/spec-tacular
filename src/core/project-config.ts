/**
 * `spec-tacular/config.yaml`: the project's own settings, committed with it,
 * so the whole team works under the same rules. Everything is optional; a
 * missing or unreadable file means the defaults.
 *
 *   review:
 *     accept-reason: decisions   # or: always, never
 *
 * Settings that belong to one developer's machine (the agent, its model) stay
 * in flags and environment variables.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/**
 * When accepting in the review asks for a reason. Rejecting and deferring
 * always do.
 *
 * - `decisions` (default): only a design decision. It is a choice the
 *   project lives with, and the record should say why it was taken; a
 *   requirement is accepted on one key.
 * - `always`: every accepted item, for teams that want the record to show
 *   what was checked for each one.
 * - `never`: no accept asks.
 */
export type AcceptReason = 'decisions' | 'always' | 'never';

export interface ProjectConfig {
  review: { acceptReason: AcceptReason };
}

export const DEFAULT_CONFIG: ProjectConfig = { review: { acceptReason: 'decisions' } };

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
  const value = (raw as { review?: Record<string, unknown> } | null)?.review?.['accept-reason'];
  // An unknown value keeps the default rather than guessing what was meant.
  const acceptReason: AcceptReason = value === 'always' || value === 'never' ? value : 'decisions';
  return { review: { acceptReason } };
}

/**
 * Why accepting harness bindings from a shell cannot be recorded with
 * `reason`, or null when it can: a binding is not a design decision, so it
 * needs a reason only where the project asks for one on every accept.
 */
export function missingAcceptReason(projectRoot: string, reason: string | undefined): string | null {
  if ((reason ?? '').trim() !== '') return null;
  if (loadProjectConfig(projectRoot).review.acceptReason !== 'always') return null;
  return 'Say what you checked: --reason "…". This project asks for a reason with every acceptance (review.accept-reason: always in spec-tacular/config.yaml).';
}
