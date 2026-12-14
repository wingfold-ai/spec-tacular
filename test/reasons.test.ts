import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProjectConfig, missingAcceptReason } from '../src/core/project-config.ts';
import { quickReasons, recentReasons } from '../src/core/reasons.ts';
import { parseSpecFile, type ReviewItem } from '../src/core/requirements.ts';
import { emptyReview, setState } from '../src/core/review.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const root = () => {
  const d = mkdtempSync(join(tmpdir(), 'spectacular-reasons-'));
  dirs.push(d);
  return d;
};

const SPEC = `## ADDED Requirements

### Requirement: Export own data
The system SHALL let a user download their own expenses.

#### Scenario: Own data
- **WHEN** the user exports
- **THEN** the file holds their expenses

#### Scenario: Someone else's data
- **WHEN** another user's expense exists
- **THEN** it is not in the file

### Requirement: Export is CSV
The system SHALL write the export as CSV.
`;
const items = () => parseSpecFile(SPEC, 'export', '/p/specs/export/spec.md').requirements;

describe('quick picks for a reason', () => {
  test('name what the card shows the reviewer can check, never a verdict', () => {
    const [own] = items();
    expect(quickReasons(own!)).toEqual([
      'scenario “Own data” shows it',
      'scenario “Someone else\'s data” shows it',
      'matches the proposal',
    ]);
    for (const pick of quickReasons(own!)) expect(pick).not.toMatch(/looks good|lgtm|fine/i);
  });

  test('a design decision or ground rule gets one of its own', () => {
    const decision = { id: 'design#x', capability: 'design', name: 'X', text: 'x', hash: 'h', file: 'design.md', line: 1 } as ReviewItem;
    expect(quickReasons(decision)).toEqual(['fits the ground rules']);
  });
});

describe('earlier reasons', () => {
  test('newest first, each once, from accepts, rejects and defers alike', async () => {
    const [own, csv] = items();
    let review = setState(emptyReview('c'), own!, 'accepted', { note: 'scenario 2 covers it' });
    await Bun.sleep(5);
    review = setState(review, csv!, 'rejected', { note: 'CSV is a premature detail' });
    expect(recentReasons(review)).toEqual(['CSV is a premature detail', 'scenario 2 covers it']);
    await Bun.sleep(5);
    review = setState(review, csv!, 'accepted', { note: 'scenario 2 covers it' });
    expect(recentReasons(review)).toEqual(['scenario 2 covers it']);
  });
});

describe('spec-tacular/config.yaml', () => {
  const write = (r: string, text: string) => {
    mkdirSync(join(r, 'spec-tacular'), { recursive: true });
    writeFileSync(join(r, 'spec-tacular', 'config.yaml'), text);
  };

  test('accept reasons are required unless the project opts out', () => {
    expect(loadProjectConfig(root()).review.acceptReason).toBe('required');
    const r = root();
    write(r, 'review:\n  accept-reason: optional\n');
    expect(loadProjectConfig(r).review.acceptReason).toBe('optional');
  });

  test('a typo or an unreadable file keeps reasons required', () => {
    const r = root();
    write(r, 'review:\n  accept-reason: optinal\n');
    expect(loadProjectConfig(r).review.acceptReason).toBe('required');
    write(r, ': not yaml [');
    expect(loadProjectConfig(r).review.acceptReason).toBe('required');
  });
});

describe('accepting outside the review screen', () => {
  test('needs a reason, as the review does, unless the project opted out', () => {
    const r = root();
    expect(missingAcceptReason(r, undefined)).toContain('--reason');
    expect(missingAcceptReason(r, '  ')).toContain('--reason');
    expect(missingAcceptReason(r, 'read each binding against the glossary')).toBeNull();
    mkdirSync(join(r, 'spec-tacular'), { recursive: true });
    writeFileSync(join(r, 'spec-tacular', 'config.yaml'), 'review:\n  accept-reason: optional\n');
    expect(missingAcceptReason(r, undefined)).toBeNull();
  });
});
