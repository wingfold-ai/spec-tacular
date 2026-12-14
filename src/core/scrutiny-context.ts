/**
 * What a failure in a change's code costs, as the reviewer agent is told it:
 * the class its proposal's Boundary falls in, and the class areas' own words.
 */

import { readFileSync } from 'node:fs';
import { parseBoundary } from './boundary.ts';
import { classOfBoundary, loadClasses } from './classes.ts';
import type { ConsequenceNote } from './scrutiny.ts';

export function consequenceNote(projectRoot: string, proposalPath: string | null): ConsequenceNote | null {
  const map = loadClasses(projectRoot);
  if (!map) return null;
  let boundary: string[] | null = null;
  try {
    boundary = proposalPath ? parseBoundary(readFileSync(proposalPath, 'utf8')) : null;
  } catch {
    boundary = null;
  }
  const cls = boundary ? classOfBoundary(map, boundary) : map.default;
  if (!cls) return null;
  const why = map.areas
    .filter((a) => a.class === cls && a.why)
    .map((a) => a.why)
    .join(' ');
  return { class: cls, why };
}
