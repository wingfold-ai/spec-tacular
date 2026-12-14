/**
 * What the time-tracker evaluation found, each pinned by a test: the glossary
 * spellings, constraints that emptied matrices, matrices that test nothing,
 * waived guards called mitigated, decisions asked again, task notes,
 * revising risks, the roadmap's slices, and what implementing is allowed.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeDriver } from '../src/agent/claude.ts';
import { lintRequirement, withoutFormal } from '../src/core/concreteness.ts';
import { compactDeferred } from '../src/core/context.ts';
import { DEFERRED } from '../src/core/foundation.ts';
import { changeEvidence, loadVerification, VERIFICATION_STARTER, type EvidenceRecord } from '../src/core/evidence.ts';
import { formalOf } from '../src/core/formal/formal.ts';
import { applyGlossaryChanges, loadGlossary, readGlossary } from '../src/core/formal/glossary.ts';
import { checksHold, matricesFor, ruledOutBy } from '../src/core/formal/matrix.ts';
import { DEFAULT_MATRIX_CONFIG, matrixVerified } from '../src/core/formal/config.ts';
import { questionsOf, withQuestions } from '../src/core/questions.ts';
import { allowSurvivors, codeUnderTest, parseLcov, spreadMutants } from '../src/core/formal/harness.ts';
import { hazardState, type Hazard } from '../src/core/hazards.ts';
import { hasMarker, markerSpans, NOTE, SHOWN_RED, stripMarkers } from '../src/core/markers.ts';
import { currentItem, openSession } from '../src/core/session.ts';
import { parseRefinement, refineContext } from '../src/core/refine.ts';
import { parseSpecFile } from '../src/core/requirements.ts';
import { emptyReview, loadReview, reconcile, setState, summarize } from '../src/core/review.ts';
import { parseRisks } from '../src/core/risks.ts';
import { acceptDocument, hashDocument } from '../src/core/signoff.ts';
import { claudeSessionUsage } from '../src/core/usage.ts';
import { mergeSlices, moveSlice, type ProposedSlice } from '../src/core/vision.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const root = () => {
  const d = mkdtempSync(join(tmpdir(), 'eval-fixes-'));
  dirs.push(d);
  return d;
};

const req = (formal: string) =>
  parseSpecFile(
    `## ADDED Requirements\n\n### Requirement: R\nThe system SHALL x.\n\n\`\`\`formal\n${formal}\n\`\`\`\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** not b\n`,
    'timer',
    'f',
  ).requirements[0]!;

describe('the glossary', () => {
  test('reads the usual spellings of its types as the types they mean', () => {
    const g = readGlossary({
      variables: {
        running: { role: 'input', type: 'boolean', meaning: 'x' },
        version: { role: 'input', type: 'integer', range: [1, 3], meaning: 'x' },
        hours: { role: 'input', type: 'number', meaning: 'x' },
      },
    });
    expect(g.problems).toEqual([]);
    expect(g.variables.get('running')!.type).toBe('bool');
    expect(g.variables.get('version')!.type).toBe('int');
    expect(g.variables.get('hours')!.type).toBe('float');
  });
});

const G = readGlossary({
  variables: {
    timer_running: { role: 'input', type: 'bool', meaning: 'x' },
    same_project: { role: 'input', type: 'bool', meaning: 'x' },
    clock_behind: { role: 'input', type: 'bool', meaning: 'x' },
    noop: { role: 'output', type: 'bool', meaning: 'x' },
    started: { role: 'output', type: 'bool', meaning: 'x' },
    entry_start: { role: 'input', type: 'int', range: [0, 10], meaning: 'x' },
    now: { role: 'input', type: 'int', range: [0, 10], meaning: 'x' },
    refused: { role: 'output', type: 'bool', meaning: 'x' },
  },
  constraints: ['same_project -> timer_running', 'clock_behind -> timer_running'],
});

describe('constraints', () => {
  test('rule out only the rows that set every variable they name', () => {
    // No same_project here: the constraint says nothing about the row.
    expect(ruledOutBy(G, { timer_running: false })).toBeNull();
    expect(ruledOutBy(G, { timer_running: false, same_project: true })).toBe('same_project -> timer_running');
  });

  test('a matrix without one of its variables keeps the rows where the outcome happens', () => {
    const r = req('decision: noop = timer_running AND NOT clock_behind');
    const m = matricesFor(r, '[req:timer#r]', formalOf(r)!, G)[0]!;
    const runnable = m.rows.filter((row) => !row.infeasible);
    expect(runnable.some((row) => row.expect?.['noop'] === true)).toBe(true);
    expect(m.vacuous).toBeUndefined();
    // same_project is not in it: never read as false.
    expect(m.rows.filter((row) => row.infeasible).map((row) => row.infeasible)).toEqual([
      'ruled out by the constraint clock_behind -> timer_running',
    ]);
  });
});

describe('a matrix that tests nothing', () => {
  test('is flagged when its output is the same in every row that can happen', () => {
    const r = req('decision: started = same_project AND NOT timer_running');
    const m = matricesFor(r, '[req:timer#r]', formalOf(r)!, G)[0]!;
    expect(m.vacuous).toMatch(/started is false in every row/);
    expect(m.notes.some((n) => n.startsWith('tests nothing'))).toBe(true);
  });

  test('and its requirement has no evidence however its rows did', () => {
    const d = root();
    const r = req('decision: started = same_project AND NOT timer_running');
    const records: EvidenceRecord[] = [
      { kind: 'run', at: 'a', item: r.id, hash: r.hash, test: '[req:timer#r] [row:D1]', file: null, fileHash: null, outcome: 'pass' },
    ];
    mkdirSync(join(d, '.spec-tacular', 'evidence'), { recursive: true });
    writeFileSync(join(d, '.spec-tacular', 'evidence', 'c.jsonl'), records.map((x) => JSON.stringify(x)).join('\n') + '\n');
    const reviewed = [{ item: r, state: 'accepted' as const, review: { state: 'accepted' as const, hash: r.hash, reviewedAt: 'a' }, drifted: false }];
    const [e] = changeEvidence(d, 'c', reviewed, new Map(), new Map(), new Map([[r.id, 'its matrix tests nothing: x']]));
    expect(e).toMatchObject({ state: 'missing', note: 'its matrix tests nothing: x' });
  });
});

describe('comparing two variables', () => {
  test('is generated: values for both, either side of each other', () => {
    const r = req('decision: refused = timer_running AND now < entry_start');
    const m = matricesFor(r, '[req:timer#r]', formalOf(r)!, G)[0]!;
    const runnable = m.rows.filter((row) => !row.infeasible);
    expect(runnable).toHaveLength(4);
    for (const row of runnable) {
      const env = row.steps[0]!;
      const holds = env['timer_running'] === true && (env['now'] as number) < (env['entry_start'] as number);
      expect(row.expect!['refused']).toBe(holds);
    }
    expect(runnable.some((row) => row.expect?.['refused'] === true)).toBe(true);
    expect(m.vacuous).toBeUndefined();
  });
});

describe('a waived guard in the register', () => {
  const hazard: Hazard = {
    number: 1, id: 'HAZ-0001', title: 'Leak', file: 'f', stated: 'mitigated', severity: 'high',
    reviewed: '2026-10-28', hazard: '', causes: '', affects: '', controls: [], verification: ['[risk:c#leak]'],
    unmitigated: '', history: [],
  };
  const run = (outcome: 'pass' | 'fail', at: string): EvidenceRecord =>
    ({ kind: 'run', at, item: '[risk:c#leak]', hash: '', test: 't', file: null, fileHash: null, outcome });

  test('is unverified, with the waiver, not mitigated', () => {
    const waiver: EvidenceRecord = { kind: 'waive', at: 'b', item: '[risk:c#leak]', hash: '', reason: 'harness not connected' };
    const s = hazardState(hazard, [run('pass', 'a'), waiver], new Date('2026-10-29'));
    expect(s.status).toBe('unverified');
    expect(s.because).toContain('harness not connected');
  });

  test('until a later run passes', () => {
    const waiver: EvidenceRecord = { kind: 'waive', at: 'b', item: '[risk:c#leak]', hash: '', reason: 'x' };
    expect(hazardState(hazard, [waiver, run('pass', 'c')], new Date('2026-10-29')).status).toBe('mitigated');
  });
});

describe('accepting the design', () => {
  const DESIGN = '# Design\n\n## Decisions\n\n### Decision: Store as JSON\nOne file.\n\n### Decision: One clock reading\nPer command.\n';

  test('accepts each of its decisions, so an unchanged one is not asked again', () => {
    const d = root();
    acceptDocument(d, 'c', 'design', DESIGN);
    const decided = Object.values(loadReview(d, 'c').requirements);
    expect(decided.map((r) => r.state)).toEqual(['accepted', 'accepted']);
    // Accepted with a reason like any other: the design they were read in.
    expect(decided.map((r) => r.note)).toEqual(['accepted with design.md as a whole', 'accepted with design.md as a whole']);
  });
});

describe('a task note', () => {
  test('is implementing, not changing the plan', () => {
    const tasks = '- [ ] 1.1 Write the store\n- [ ] 1.2 Write the CLI\n';
    const noted = '- [x] 1.1 Write the store (note: atomic rename instead of fsync)\n- [ ] 1.2 Write the CLI\n      (note: exit code 2 for usage errors)\n';
    expect(hashDocument(noted)).toBe(hashDocument(tasks));
    expect(hashDocument(tasks.replace('the CLI', 'a GUI'))).not.toBe(hashDocument(tasks));
  });
});

describe('revising a risk with the agent', () => {
  const RISKS = '# Risks\n\n### Risk: Entry ends before it starts\n- **Hazard:** a negative duration\n- **Affects:** timer#stop\n- **Boundary:** clock set back\n- **Severity:** high\n- **Guard:** an entry never ends before it starts\n- **Check:** stop with the clock behind\n';

  test('takes back one risk, in the risks format', () => {
    const d = root();
    const file = join(d, 'risks.md');
    writeFileSync(file, RISKS);
    const [risk] = parseRisks(RISKS, file);
    const context = refineContext(d, risk!);
    const revised = RISKS.split('\n').slice(2).join('\n').replace('Severity:** high', 'Severity:** medium').trim();
    const r = parseRefinement({ requirement: revised, summary: 'lower severity' }, context);
    expect(r.warnings).toEqual([]);
    expect(() => parseRefinement({ requirement: '### Requirement: X\nThe system SHALL x.', summary: '' }, context)).toThrow('### Risk:');
  });
});

describe('the roadmap\'s slices', () => {
  const slices: ProposedSlice[] = [
    { id: 'add-timer', title: 'Start and stop', summary: 'Start and stop a timer.', why: 'first', dependsOn: [] },
    { id: 'add-today', title: 'List today', summary: 'List today\'s entries.', why: '', dependsOn: ['add-timer'] },
    { id: 'add-totals', title: 'Totals', summary: 'Hours per project.', why: '', dependsOn: ['add-today'] },
  ];

  test('merge into one change, and what depended on the merged one follows', () => {
    const merged = mergeSlices(slices, 0);
    expect(merged.map((s) => s.id)).toEqual(['add-timer', 'add-totals']);
    expect(merged[0]!.summary).toBe('Start and stop a timer; List today\'s entries.');
    expect(merged[0]!.title).toBe('Start and stop, and list today');
    expect(merged[1]!.dependsOn).toEqual(['add-timer']);
  });

  test('move, but never before what they build on', () => {
    expect(moveSlice(slices, 1, -1)).toMatchObject({ ok: false });
    const independent = [slices[0]!, { ...slices[2]!, dependsOn: [] }];
    expect(moveSlice(independent, 1, -1)).toMatchObject({ ok: true });
  });
});

describe('verification.yaml', () => {
  test('the starter init writes leaves evidence off', () => {
    const d = root();
    mkdirSync(join(d, 'spec-tacular'));
    writeFileSync(join(d, 'spec-tacular', 'verification.yaml'), VERIFICATION_STARTER);
    expect(loadVerification(d)).toBeNull();
  });
});

describe('the implementing session', () => {
  test('keeps the developer\'s permission mode, adds the project\'s tests, and is named', () => {
    const c = claudeDriver.interactive!('Implement it', ['bun test'], 'abc');
    expect(c.args[0]).toBe('Implement it');
    expect(c.args).not.toContain('--permission-mode');
    expect(c.args).toContain('Bash(grep:*)');
    expect(c.args).toContain('Bash(bun test:*)');
    expect(c.args.slice(c.args.indexOf('--session-id'), c.args.indexOf('--session-id') + 2)).toEqual(['--session-id', 'abc']);
  });

  test('what it used is read from its transcript, each message once', () => {
    const d = root();
    const file = join(d, 't.jsonl');
    const msg = (id: string) =>
      JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 } } });
    writeFileSync(file, [msg('a'), msg('a'), msg('b'), JSON.stringify({ type: 'user' })].join('\n'));
    expect(claudeSessionUsage(file)).toMatchObject({ inputTokens: 20, outputTokens: 10, cacheReadTokens: 200, turns: 2, model: 'claude-opus-5-5' });
    expect(claudeSessionUsage(join(d, 'missing.jsonl'))).toBeNull();
  });
});

describe('the code a harness check mutates', () => {
  const config = { ...DEFAULT_MATRIX_CONFIG, exclude: ['src/generated'] };

  test('is what the matrix ran, test doubles and excluded files aside', () => {
    const d = root();
    for (const f of ['src/app/start.ts', 'src/domain/rules.ts', 'src/test-support/in-memory-store.ts', 'src/generated/x.ts', 'src/fakes/clock.ts']) {
      mkdirSync(join(d, f, '..'), { recursive: true });
      writeFileSync(join(d, f), 'export const x = (a: boolean, b: boolean) => a && b;\n');
    }
    const lcov = parseLcov(
      ['src/app/start.ts', 'src/domain/rules.ts', 'src/test-support/in-memory-store.ts', 'src/generated/x.ts', 'src/fakes/clock.ts', 'test/matrix/a.matrix.test.ts']
        .map((f) => `SF:${f}\nDA:1,3\nLH:1\nend_of_record`)
        .join('\n'),
      d,
    );
    const h = { component: 'timer', kind: 'code' as const, path: 'h.ts', production: ['src/app/start.ts'], problems: [], hash: 'h' };
    expect(codeUnderTest(d, h, lcov, config)).toEqual(['src/app/start.ts', 'src/domain/rules.ts']);
  });

  test('gives every file its share of the budget, on executed lines only', () => {
    const d = root();
    mkdirSync(join(d, 'src'));
    writeFileSync(join(d, 'src/app.ts'), Array.from({ length: 40 }, (_, i) => `export const a${i} = (x: boolean, y: boolean) => x && y;`).join('\n'));
    writeFileSync(join(d, 'src/rules.ts'), 'export const r = (x: number) => x > 1 && x < 9;\nexport const dead = (x: boolean, y: boolean) => x || y;\n');
    const lcov = parseLcov('SF:src/app.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,1\nDA:6,1\nLH:6\nend_of_record\nSF:src/rules.ts\nDA:1,1\nLH:1\nend_of_record', d);
    const mutants = spreadMutants(d, ['src/app.ts', 'src/rules.ts'], lcov, 6);
    expect(mutants).toHaveLength(6);
    expect(mutants.filter((m) => m.file === 'src/rules.ts').length).toBeGreaterThanOrEqual(2);
    expect(mutants.every((m) => m.file !== 'src/rules.ts' || m.line === 1)).toBe(true);
  });

  test('a matrix that caught nothing cannot have its survivors allowed', () => {
    const d = root();
    mkdirSync(join(d, '.spec-tacular', 'harness'), { recursive: true });
    const survivor = { file: 'src/a.ts', line: 1, column: 0, from: '&&', to: '||' };
    writeFileSync(
      join(d, '.spec-tacular', 'harness', 'tick.json'),
      JSON.stringify({ component: 'tick', at: 'a', harnessHash: '', production: {}, green: true, unexecuted: [], mutants: 1, killed: 0, survivors: [survivor], problems: [], passed: false }),
    );
    expect(() => allowSurvivors(d, 'tick', 'free to differ')).toThrow('caught none');
  });
});

describe('reopening a review', () => {
  test('starts where the work is once the stored place is decided', () => {
    const a = req('decision: noop = timer_running');
    const b = { ...a, id: 'harness/timer#harness', capability: 'harness/timer', name: 'harness code for timer', hash: 'h2' };
    const review = { requirements: { [a.id]: { state: 'accepted' as const, hash: a.hash, reviewedAt: 'x' } }, cursor: a.id } as unknown as Parameters<typeof openSession>[2];
    expect(currentItem(openSession('c', [a, b], review))!.item.id).toBe('harness/timer#harness');
  });
});

describe('the specificity lint', () => {
  test('leaves a formula\'s glossary names alone, and keeps every other offset', () => {
    const r = parseSpecFile(
      '## ADDED Requirements\n\n### Requirement: R\nThe system SHALL save to `entries.json`.\n\n```formal\ndecision: saved = `uses_tick_data` AND file_exists\n```\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n',
      'timer',
      'f',
    ).requirements[0]!;
    const findings = lintRequirement(r);
    expect(findings.map((f) => f.value)).toEqual(['entries.json']);
    expect(withoutFormal(r.text)).toHaveLength(r.text.length);
  });
});

describe('revising a formal requirement with the agent', () => {
  const SPEC = '## ADDED Requirements\n\n### Requirement: Start\nThe system SHALL start a timer.\n\n```formal\ndecision: started = NOT timer_running\n```\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n';
  const GLOSSARY = '# what formal forms name\nvariables:\n  timer_running: { role: input, type: bool, meaning: a timer runs }\n  started: { role: output, type: bool, meaning: a timer was started }\nconstraints: []\n';

  const setup = () => {
    const d = root();
    mkdirSync(join(d, 'spec-tacular'));
    writeFileSync(join(d, 'spec-tacular', 'glossary.yaml'), GLOSSARY);
    const file = join(d, 'spec.md');
    writeFileSync(file, SPEC);
    const r = parseSpecFile(SPEC, 'timer', file).requirements[0]!;
    return { d, context: refineContext(d, r, d) };
  };
  const revised = SPEC.split('\n').slice(2).join('\n').replace('NOT timer_running', 'NOT timer_running AND NOT clock_behind').trim();

  test('carries the glossary entries its formula needs, and says which are still missing', () => {
    const { context } = setup();
    expect(context.glossary).toContain('timer_running');
    const without = parseRefinement({ requirement: revised, summary: '' }, context);
    expect(without.warnings).toContain('not in the glossary, and not added: clock_behind');
    const withEntry = parseRefinement(
      { requirement: revised, summary: '', glossary: [{ name: 'clock_behind', role: 'input', type: 'bool', meaning: 'the clock is before the running start' }] },
      context,
    );
    expect(withEntry.warnings).toEqual([]);
    expect(withEntry.glossary).toHaveLength(1);
  });

  test('a glossary-only answer is a change', () => {
    const { context } = setup();
    const same = SPEC.split('\n').slice(2).join('\n').trim();
    const r = parseRefinement({ requirement: same, summary: '', glossary: [{ name: 'timer_running', role: 'input', type: 'int', range: [0, 3], meaning: 'timers running' }] }, context);
    expect(r.warnings).not.toContain('Nothing changed');
  });

  test('the entries are written into glossary.yaml, keeping the rest and its comments', () => {
    const { d } = setup();
    applyGlossaryChanges(d, [
      { name: 'clock_behind', role: 'input', type: 'bool', meaning: 'the clock is behind' },
      { name: 'timer_running', role: 'input', type: 'int', range: [0, 3], meaning: 'timers running' },
    ]);
    const text = readFileSync(join(d, 'spec-tacular', 'glossary.yaml'), 'utf8');
    expect(text).toContain('# what formal forms name');
    const g = loadGlossary(d)!;
    expect(g.problems).toEqual([]);
    expect(g.variables.get('clock_behind')!.role).toBe('input');
    expect(g.variables.get('timer_running')!.range).toEqual([0, 3]);
    expect(g.variables.get('started')!.type).toBe('bool');
  });
});

describe('markers on a task', () => {
  test('are read with their parentheses balanced', () => {
    const text = 'do it (note: the CLI half (stderr, exit 1) is in e2e) then more';
    expect(markerSpans(text, NOTE)).toEqual([[6, 53]]);
    expect(stripMarkers(text, [NOTE])).toBe('do it then more');
  });

  test('a qualified "shown red" counts, a bare mention does not', () => {
    expect(hasMarker('(shown red as uid 1000: reverted it; 2 failures)', SHOWN_RED)).toBe(true);
    expect(hasMarker('(shown red: reverted it)', SHOWN_RED)).toBe(true);
    expect(hasMarker('Show it red: remove the check', SHOWN_RED)).toBe(false);
    expect(hasMarker('(shown red:)', SHOWN_RED)).toBe(false);
  });

  test('a note on lines of its own leaves with them, and the plan keeps its hash', () => {
    const plan = '- [ ] 1.1 Write the store\n- [ ] 1.2 Write the CLI\n';
    const done = '- [x] 1.1 Write the store\n      (note: kept the (old) layout,\n      as agreed)\n- [x] 1.2 Write the CLI (shown red as uid 1000: removed it (1 failure))\n';
    expect(hashDocument(done)).toBe(hashDocument(plan));
  });
});

describe('an invariant\'s matrix', () => {
  test('also runs long, and its self-test checks the whole run', () => {
    const g = readGlossary({ variables: { running_count: { role: 'output', type: 'int', range: [0, 3], meaning: 'x' } } });
    const r = req('fret: Tick shall always satisfy running_count <= 1');
    const m = matricesFor(r, '[req:timer#r]', formalOf(r)!, g)[0]!;
    expect(m.rows.map((row) => row.words.split(':')[0])).toEqual(['from the start', 'over a long run']);
    expect(m.rows[1]!.steps.length).toBeGreaterThan(m.rows[0]!.steps.length * 3);
    for (const t of m.selfTest) expect(checksHold(t.checks, t.response)).toBe(t.passes);
  });
});

describe('the questions a formal form forced', () => {
  const SPEC = '## ADDED Requirements\n\n### Requirement: Participants\nThe system SHALL record who shares an expense.\n\n```formal\ndecision: participants_all_members = NOT participants_given\nasked: Does an empty participants list mean "everyone" or is it invalid? — It means everyone, the same as leaving participants out.\n```\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n';
  const [r] = parseSpecFile(SPEC, 'expenses', '/p/spec.md').requirements;

  test('are each a review item, the agent\'s answer kept but not shown', () => {
    const [q] = questionsOf(r!);
    expect(q).toMatchObject({
      capability: 'questions',
      name: 'Does an empty participants list mean "everyone" or is it invalid?',
      answer: 'It means everyone, the same as leaving participants out.',
      parent: r!.id,
    });
    // Blind: the card's text does not carry the agent's answer.
    expect(q!.text).not.toContain('It means everyone');
  });

  test('come before every requirement, and keep the specs open until answered', () => {
    const items = withQuestions([r!]);
    expect(items.map((i) => i.capability)).toEqual(['questions', 'expenses']);
    const review = setState(emptyReview('c'), r!, 'accepted');
    const summary = summarize(reconcile(items, review));
    expect(summary.complete).toBe(false);
    expect(summarize(reconcile(items, setState(review, items[0]!, 'accepted'))).complete).toBe(true);
  });

  test('a changed answer is asked again', () => {
    const other = parseSpecFile(SPEC.replace('It means everyone, the same as leaving participants out.', 'It is refused.'), 'expenses', '/p/spec.md').requirements[0]!;
    const [a] = questionsOf(r!);
    const [b] = questionsOf(other);
    expect(b!.id).toBe(a!.id);
    expect(b!.hash).not.toBe(a!.hash);
  });
});

describe('verifying formal forms through matrices', () => {
  test('is for the code whose failure costs most, unless the project says otherwise', () => {
    const auto = { ...DEFAULT_MATRIX_CONFIG };
    expect(matrixVerified('P0', auto)).toBe(true);
    expect(matrixVerified('P1', auto)).toBe(true);
    expect(matrixVerified('P2', auto)).toBe(false);
    expect(matrixVerified(null, auto)).toBe(false);
    expect(matrixVerified(null, { ...auto, verify: 'always' })).toBe(true);
    expect(matrixVerified('P0', { ...auto, verify: 'never' })).toBe(false);
  });
});

describe('the ground rules in an agent\'s prompt', () => {
  test('carry the questions left for later as one short list', () => {
    const doc = `# Stack\n\n## Language\n\nTypeScript on Bun.\n\n## CI\n\n${DEFERRED}\n\n## Hooks\n\n${DEFERRED}\n`;
    const out = compactDeferred(doc);
    expect(out).toContain('## Language\n\nTypeScript on Bun.');
    expect(out).toContain('## Left for later');
    expect(out).toContain('- CI\n- Hooks');
    expect(out.split(DEFERRED).length).toBe(1);
  });
});
