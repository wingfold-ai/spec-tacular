/**
 * The review screen — one requirement at a time.
 *
 * This is the screen the product exists for. Everything else is navigation to
 * get here. Design rules it follows (docs/tui-design.md):
 *   - one decision on screen at a time;
 *   - queue progress never leaves the frame;
 *   - anything that drifted since you accepted it says so, loudly.
 */

import { useKeyboard } from '@opentui/solid';
import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import type { ScrollBoxRenderable } from '@opentui/core';
import type { ReviewSession } from '../core/session.ts';
import { currentItem, position, questionLeftOpen, questionsUnanswered, questionUnanswered } from '../core/session.ts';
import { renderCounts, renderProgressBar, wrap } from '../render/requirement.ts';
import type { Finding } from '../core/concreteness.ts';
import { exampleValues, renderExamples } from '../core/examples.ts';
import { isRequirement, type ReviewItem } from '../core/requirements.ts';
import type { Revisable } from '../core/refine.ts';
import { isRisk, missingFields } from '../core/risks.ts';
import { concealAnswers, isQuestion, type Question } from '../core/questions.ts';
import { answerInstruction, type Comparison } from '../core/answers.ts';
import { FINDING_LABEL, type CrossFinding } from '../core/crosscheck.ts';
import type { Scrutiny } from '../core/scrutiny.ts';
import { needsAcceptReason, quickReasons, recentReasons } from '../core/reasons.ts';
import type { AcceptReason } from '../core/project-config.ts';
import { lacksNegativeScenario, NO_NEGATIVE } from '../core/evidence.ts';
import { formalLines, type FormalView } from '../core/formal/formal.ts';
import type { RefineTurn, Refinement } from '../core/refine.ts';
import { THEME } from './theme.ts';
import { useContentWidth } from './layout.ts';
import { createLine, isCancel, isEditor, isRevise, withCursor } from './input.ts';
import { useCopy, usePasteInto } from './copy-paste.ts';
import { RevisePanel } from './revise.tsx';
import { ScrollArea } from './widgets.tsx';

/** A decision that needs a typed reason before it is recorded. */
export type PromptKind = 'accept' | 'reject' | 'defer' | 'answer';

/** Revising a requirement with the agent: what the screen needs for it. */
export interface RefinePort {
  /** Why there is no agent to revise with, or null when there is one. */
  unavailable: string | null;
  /** The requirement's Markdown as it is in its file. */
  current: (item: Revisable) => { ok: true; block: string } | { ok: false; reason: string };
  propose: (item: Revisable, turns: RefineTurn[], instruction: string) => Promise<Refinement>;
  /** Writes an accepted revision; the session then shows it pending again. */
  accept: (item: Revisable, block: string, refinement?: Refinement, instructions?: string[]) => { ok: true } | { ok: false; reason: string };
  /** How the revision's glossary changes read. */
  describeGlossary?: (refinement: Refinement) => string[];
}

/** An item as Markdown, for copying when its file cannot be read. */
function asMarkdown(item: ReviewItem): string {
  if (!isRequirement(item)) return `### ${item.name}\n\n${item.text}`;
  return [
    `### Requirement: ${item.name}`,
    '',
    item.text,
    ...item.scenarios.flatMap((s) => ['', `#### Scenario: ${s.name}`, ...s.body]),
  ].join('\n');
}

export interface ReviewScreenProps {
  session: ReviewSession;
  /** Concreteness findings for the current requirement. Advisory, never blocking. */
  findings?: Finding[];
  /** A message from outside the screen (a background check that finished), shown like a flash. */
  notice?: { text: string; at: number } | null;
  /**
   * The cross-check of the current requirement against the ground rules,
   * ADRs, existing specs and proposal: whether it ran, and what it found.
   * Evidence, never blocking.
   */
  crossCheck?: {
    state: 'running' | 'done' | 'failed' | 'off';
    /** Null while this text has not been checked. */
    findings: CrossFinding[] | null;
    /** Its untraced rules are questions of the blind round. */
    asks: boolean;
    /** The reviewer agent's questions and risk rating, once it answered. */
    scrutiny?: Scrutiny;
    reason?: string;
  };
  /** Its formal form read back and checked, or the words it leaves vague. */
  formal?: FormalView | null;
  /** Marks a flagged value as an illustration rather than a contract. */
  onMarkExample?: (finding: Finding) => void;
  /** Lifts the current design decision to a project-wide ADR. */
  onPromote?: () => void;
  /** Whether the current item is a promotable design decision. */
  promotable?: boolean;
  /** Records an acceptance, with why where one was asked for, else ''. */
  onAccept: (reason: string) => void;
  /**
   * When `a` asks why (spec-tacular/config.yaml): on a design decision only
   * (the default), on every item, or never.
   */
  acceptReason?: AcceptReason;
  onReject: (note: string) => void;
  onDefer: (reason: string) => void;
  onSkip: () => void;
  /** Opens the item in `$EDITOR` — `E`, now that `e` revises it with the agent. */
  onEdit: () => void;
  /** Revising with the agent; without it, `e` opens the editor as `E` does. */
  refine?: RefinePort;
  /** Opens the glossary — what a formal form names — in $EDITOR. */
  onGlossary?: () => void;
  /**
   * Compares the developer's blind answer to a question with the agent's.
   * Absent, or failing, the card shows both answers and the developer judges.
   */
  compareAnswer?: (q: Question, requirementText: string, given: string) => Promise<Comparison>;
  /**
   * Records the developer's answer to the current question, whether it
   * matched, and whether it holds for the whole project (a ground rule).
   */
  onAnswer?: (given: string, comparison: { agreed: boolean; difference?: string; groundRule?: boolean }) => void;
  /** `d` on a question: left for later, its requirement deferred with it. */
  onDecideLater?: () => void;
  /**
   * Moves to an item by id: the question an accept is waiting on. Without it
   * the developer looks for it with n and p.
   */
  onShow?: (id: string) => void;
  onMove: (delta: number) => void;
  onBack: () => void;
}

const STATE_COLOR: Record<string, string> = {
  accepted: THEME.ok,
  rejected: THEME.err,
  deferred: THEME.warn,
  pending: THEME.dim,
};

export function ReviewScreen(props: ReviewScreenProps) {
  const contentWidth = useContentWidth();
  const [prompt, setPrompt] = createSignal<PromptKind | null>(null);
  const line = createLine();
  const draft = line.text;
  const setDraft = line.set;
  const [help, setHelp] = createSignal(false);
  const [marking, setMarking] = createSignal(false);
  /** The requirement being revised with the agent, and its text when opened. */
  const [revising, setRevising] = createSignal<{ item: Revisable; current: string; seed?: string } | null>(null);
  /** One line about what just happened, until the next key. */
  const [flash, setFlash] = createSignal<string | null>(null);
  createEffect(on(() => props.notice, (n) => n && setFlash(n.text), { defer: true }));
  /** The agent is comparing the developer's answer with its own. */
  const [comparing, setComparing] = createSignal(false);
  /**
   * The developer's answer and the agent's side by side, for the developer to
   * judge: when no agent can compare them.
   */
  const [reveal, setReveal] = createSignal<{ q: Question; given: string; groundRule: boolean } | null>(null);
  /** ctrl+g in the answer prompt: the answer holds for the whole project. */
  const [groundRule, setGroundRule] = createSignal(false);
  /**
   * A card is taller than the screen once a formula brings its reading,
   * matrices and flags: it scrolls, and the long parts fold to a line each
   * until asked for.
   */
  const [showMatrices, setShowMatrices] = createSignal(false);
  const [showFlags, setShowFlags] = createSignal(false);
  let card: ScrollBoxRenderable | undefined;
  createEffect(on(() => item()?.item.id, () => {
    setShowMatrices(false);
    setShowFlags(false);
    card?.scrollTo(0);
  }, { defer: true }));
  /** More flags than this fold to one line. */
  const FLAGS_SHOWN = 3;
  const hasMatrix = createMemo(() => (props.formal?.matrix?.length ?? 0) > 0);
  const copy = useCopy();

  const item = createMemo(() => currentItem(props.session));
  const pos = createMemo(() => position(props.session));
  // Questions are not numbered: an answered one leaves the queue when its
  // line is revised away, and the cross-check adds some mid-review, so "3 of
  // 14" became "2 of 13" in an evaluation run. What is left is what counts.
  const openQuestions = createMemo(
    () => props.session.items.filter((i) => isQuestion(i.item) && (i.state === 'pending' || i.state === 'rejected')).length,
  );
  const findings = createMemo(() => props.findings ?? []);
  // Examples are shown by value rather than inline braces: the braces are
  // noise on screen, but which values are illustrative is the point.
  const examples = createMemo(() => {
    const current = item();
    return current ? exampleValues(current.item.text) : [];
  });
  // A design decision has neither scenarios nor a delta operation; the review
  // screen renders both kinds of item.
  const scenarios = createMemo(() => {
    const current = item();
    return current && isRequirement(current.item) ? current.item.scenarios : [];
  });
  const missing = createMemo(() => {
    const current = item();
    return current && isRisk(current.item) ? missingFields(current.item) : [];
  });
  // Advisory, like the concreteness findings: the words are a heuristic.
  const noNegative = createMemo(() => {
    const current = item();
    return current ? lacksNegativeScenario(current.item) : false;
  });
  const operation = createMemo(() => {
    const current = item();
    return current && isRequirement(current.item) ? `   [${current.item.operation}]` : '';
  });
  // Named for what it is. "item 3 of 12" tells a reviewer nothing about what
  // they are being asked to judge.
  const noun = createMemo(() => {
    const current = item();
    if (!current) return 'item';
    if (isRequirement(current.item)) return 'requirement';
    if (isRisk(current.item)) return 'risk';
    if (isQuestion(current.item)) return 'question';
    if (current.item.capability.startsWith('harness/')) return 'binding';
    return current.item.capability.startsWith('foundation/') ? 'ground rule' : 'decision';
  });
  const label = createMemo(() => {
    const word = noun();
    return word.charAt(0).toUpperCase() + word.slice(1);
  });

  /** Where Tab and ↑/↓ are in the quick picks and the earlier reasons. */
  const [pick, setPick] = createSignal(-1);
  const [recall, setRecall] = createSignal(-1);
  const picks = createMemo(() => {
    const current = item();
    return current && prompt() === 'accept' ? quickReasons(current.item) : [];
  });
  const recent = createMemo(() => (prompt() ? recentReasons(props.session.review) : []));

  const closePrompt = () => {
    setPrompt(null);
    setDraft('');
    setPick(-1);
    setRecall(-1);
    setGroundRule(false);
  };

  const accept = () => {
    const current = item();
    if (!current) return;
    // Taken to the question rather than told where it is: an evaluation run
    // pressed p thirteen times to find two that a cross-check had added.
    const open = questionLeftOpen(props.session, current.item);
    if (open) {
      props.onShow?.(open.id);
      return setFlash(`“${current.item.name}” waits on this question, left for later — a answers it, then the requirement can be accepted`);
    }
    const unanswered = questionUnanswered(props.session, current.item);
    if (unanswered) {
      props.onShow?.(unanswered.id);
      return setFlash(`Answer this question first — “${current.item.name}” can be accepted after it`);
    }
    if (!needsAcceptReason(current.item, props.acceptReason ?? 'decisions')) return props.onAccept('');
    setPrompt('accept');
  };

  const submitPrompt = () => {
    const kind = prompt();
    const text = draft().trim();
    if (!kind) return;
    // Every decision carries its reason: what was checked for an acceptance,
    // what is wrong for a rejection (the revising agent gets it), what would
    // verify it for a deferral (problem-analysis §8). An empty line is not one.
    if (text === '') return;
    const projectWide = groundRule();
    closePrompt();
    if (kind === 'answer') return void submitAnswer(text, projectWide);
    if (kind === 'accept') props.onAccept(text);
    else if (kind === 'reject') props.onReject(text);
    else props.onDefer(text);
  };

  /** The requirement a question came from, as the session has it now. */
  const parentOf = (q: Question) => props.session.items.find((i) => i.item.id === q.parent)?.item;

  /**
   * Opens revising the question's requirement with the developer's answer
   * as the instruction: the agent proposes, the developer reads the diff.
   */
  const reviseWith = (q: Question, given: string) => {
    const parent = parentOf(q);
    if (!parent || !isRequirement(parent)) return setFlash(`“${q.parentName}” is not in this review any more`);
    if (!props.refine) {
      setFlash(`Your answer differs from the agent's: edit “${q.parentName}” to follow it (E opens your editor)`);
      return;
    }
    const block = props.refine.current(parent);
    if (!block.ok) return setFlash(block.reason);
    setRevising({ item: parent, current: block.block, seed: answerInstruction(q, given) });
  };

  /** After a blind answer: compare it with the agent's, then act on the result. */
  const submitAnswer = async (given: string, projectWide: boolean) => {
    const current = item();
    if (!current || !isQuestion(current.item)) return;
    const q = current.item;
    const parent = parentOf(q);
    if (!props.compareAnswer || !parent) return setReveal({ q, given, groundRule: projectWide });
    setComparing(true);
    let result: Comparison;
    try {
      result = await props.compareAnswer(q, parent.text, given);
    } catch {
      setComparing(false);
      return setReveal({ q, given, groundRule: projectWide });
    } finally {
      setComparing(false);
    }
    props.onAnswer?.(given, {
      agreed: result.same,
      ...(result.difference ? { difference: result.difference } : {}),
      ...(projectWide ? { groundRule: true } : {}),
    });
    if (result.same) {
      setFlash(`Same as the agent's answer (“${q.answer}”): “${q.parentName}” stays as written`);
      return;
    }
    reviseWith(q, given);
    setFlash(`The agent had assumed “${q.answer}”${result.difference ? ` — ${result.difference}` : ''}. enter has it revise “${q.parentName}” with your answer`);
  };

  /** Without an agent to compare: the developer judges both answers. */
  const judge = (agreed: boolean) => {
    const shown = reveal();
    if (!shown) return;
    setReveal(null);
    props.onAnswer?.(shown.given, { agreed, ...(shown.groundRule ? { groundRule: true } : {}) });
    if (agreed) setFlash(`“${shown.q.parentName}” stays as written`);
    else reviseWith(shown.q, shown.given);
  };

  /** Tab: the next quick pick, into the line, to send or to edit. */
  const nextPick = () => {
    if (picks().length === 0) return;
    const i = (pick() + 1) % picks().length;
    setPick(i);
    setRecall(-1);
    setDraft(picks()[i]!);
  };

  /** ↑/↓: through the reasons given earlier in this review. */
  const stepRecall = (delta: number) => {
    if (recent().length === 0) return;
    const i = Math.max(-1, Math.min(recent().length - 1, recall() + delta));
    setRecall(i);
    setPick(-1);
    setDraft(i === -1 ? '' : recent()[i]!);
  };

  const openRevise = () => {
    const current = item();
    if (!current) return;
    if (!props.refine) return props.onEdit();
    // Answered blind first: revising it now would show the requirement,
    // and with it the agent's answer.
    if (isQuestion(current.item)) {
      setFlash('Answer it first (a): if your answer differs from the agent\'s, its requirement is revised with yours');
      return;
    }
    if (!isRequirement(current.item) && !isRisk(current.item)) {
      setFlash(`A ${noun()} is not revised with the AI — E opens it in your editor`);
      return;
    }
    const text = props.refine.current(current.item);
    if (!text.ok) {
      setFlash(text.reason);
      return;
    }
    setRevising({ item: current.item, current: text.block });
  };

  const copyCurrent = () => {
    const current = item();
    if (!current) return;
    const fromFile = isRequirement(current.item) || isRisk(current.item) ? props.refine?.current(current.item) : undefined;
    copy(fromFile?.ok ? fromFile.block : asMarkdown(current.item), `the ${noun()}`);
  };

  usePasteInto(() => (prompt() ? (text: string) => line.insert(text) : null));

  useKeyboard((key) => {
    // The revise panel has the keyboard while it is open.
    if (revising()) return;
    // Nothing to decide while the agent compares: the next card waits for it.
    if (comparing()) return;
    if (reveal()) {
      if (key.name === 'a') judge(true);
      else if (key.name === 'r') judge(false);
      else if (isCancel(key)) setReveal(null);
      return;
    }
    setFlash(null);

    if (marking()) {
      // Numbered rather than cycling: with several findings on one
      // requirement, picking the wrong one rewrites the spec.
      const pick = Number(key.sequence);
      if (Number.isInteger(pick) && pick >= 1 && pick <= findings().length) {
        props.onMarkExample?.(findings()[pick - 1]!);
      }
      setMarking(false);
      return;
    }

    if (prompt()) {
      if (isCancel(key)) closePrompt();
      else if (key.name === 'return' || key.name === 'enter') submitPrompt();
      else if (key.name === 'tab') nextPick();
      else if (prompt() === 'answer' && key.ctrl && key.name === 'g') setGroundRule((v) => !v);
      else if (key.name === 'up') stepRecall(1);
      else if (key.name === 'down') stepRecall(-1);
      else line.edit(key);
      return;
    }

    // Help is a transient overlay: any key dismisses it rather than acting,
    // so you cannot accept a requirement you are not currently looking at.
    if (help()) {
      setHelp(false);
      return;
    }

    if (isCancel(key)) return props.onBack();

    // The same keys as on every screen (input.ts: KEYS).
    if (isEditor(key)) return props.onEdit();
    if (isRevise(key)) return openRevise();
    if (key.ctrl) return;

    switch (key.name) {
      case 'a':
        if (item() && isQuestion(item()!.item)) return setPrompt('answer');
        return accept();
      case 'x':
        if (item() && isQuestion(item()!.item)) return setFlash('A question is answered (a) or left for later (d)');
        return setPrompt('reject');
      case 'd':
        if (item() && isQuestion(item()!.item)) return props.onDecideLater?.();
        return setPrompt('defer');
      case 's': return props.onSkip();
      // What revising was, before `r` meant it everywhere.
      case 'e': return openRevise();
      case 'y': return copyCurrent();
      case 'm':
        if (findings().length > 0) {
          setShowFlags(true);
          setMarking(true);
        }
        return;
      case 't':
        if (hasMatrix()) setShowMatrices((v) => !v);
        return;
      case 'g':
        if (props.formal && props.onGlossary) props.onGlossary();
        return;
      case 'f':
        if (findings().length > FLAGS_SHOWN) setShowFlags((v) => !v);
        return;
      case 'pagedown': case 'space':
        card?.scrollBy(Math.max((card?.height ?? 10) - 2, 1));
        return;
      case 'pageup':
        card?.scrollBy(-Math.max((card?.height ?? 10) - 2, 1));
        return;
      case 'p':
        // `p` only promotes on a design decision; on a requirement it is
        // "previous", which is why the two can share a key.
        if (props.promotable) return props.onPromote?.();
        return props.onMove(-1);
      case 'n': case 'down': case 'j': return props.onMove(1);
      case 'up': case 'k': return props.onMove(-1);
      case 'q': return props.onBack();
      case '?': return setHelp(true);
      default: return;
    }
  });

  return (
    <box style={{ flexDirection: 'column', width: '100%', height: '100%' }}>
      <Show
        when={item()}
        fallback={
          <box style={{ padding: 1 }}>
            <text style={{ fg: THEME.dim }}>
              No requirements in this change. Nothing to review.
            </text>
          </box>
        }
      >
        <Show when={revising()}>
          <box style={{ flexDirection: 'column', flexGrow: 1, padding: 1 }}>
            <RevisePanel
              name={revising()!.item.name}
              current={revising()!.current}
              conceal={(text) => concealAnswers(text, questionsUnanswered(props.session, revising()!.item))}
              seed={revising()!.seed ?? (item()?.state === 'rejected' && !item()?.drifted ? item()?.review.note : undefined)}
              unavailable={props.refine?.unavailable ?? null}
              propose={(turns, instruction) => props.refine!.propose(revising()!.item, turns, instruction)}
              describeGlossary={props.refine?.describeGlossary}
              onAccept={(block, refinement, instructions) => {
                // Held by a question left for later, it stays deferred: saying it
                // is pending again sent an evaluation run to accept it, refused.
                const held = questionLeftOpen(props.session, revising()!.item);
                const result = props.refine!.accept(revising()!.item, block, refinement, instructions);
                if (result.ok) {
                  const now = currentItem(props.session);
                  setFlash(
                    held
                      ? `Revised and written — it stays deferred while its question is left for later: “${held.question}”`
                      : now && isQuestion(now.item)
                        ? 'Revised and written — it comes up again after the open questions'
                        : 'Revised and written — it is pending again: a accepts the new text',
                  );
                }
                return result;
              }}
              onClose={(message) => {
                setRevising(null);
                if (message) setFlash(message);
              }}
            />
          </box>
        </Show>
        <Show when={!revising()}>
        <box style={{ flexDirection: 'column', flexGrow: 1, padding: 1 }}>
          {/* Where am I */}
          <text style={{ fg: THEME.dim }}>
            {`${item()!.item.capability}   ${noun() === 'question' ? `question · ${openQuestions()} still open` : `${noun()} ${pos().index} of ${pos().total}`}${operation()}`}
          </text>
          <text>{' '}</text>

          <ScrollArea onReady={(box) => (card = box)}>
          {/* The requirement */}
          <text style={{ fg: THEME.accent }}>
            {`${label()}: ${item()!.item.name}`}
          </text>
          <text>{' '}</text>
          <For each={wrap(renderExamples(item()!.item.text), Math.max(Math.min(76, contentWidth() - 6), 30))}>
            {(line) => <text style={{ fg: THEME.text }}>{line || ' '}</text>}
          </For>
          <text>{' '}</text>

          <Show when={isQuestion(item()!.item)}>
            <text style={{ fg: THEME.accent2 }}>
              {'  a answer it · d leave it for later: its requirement is deferred with it'}
            </text>
            <text>{' '}</text>
          </Show>

          <Show when={examples().length > 0}>
            <text style={{ fg: THEME.dim }}>
              {`  examples, not contracts: ${examples().join(', ')}`}
            </text>
            <text>{' '}</text>
          </Show>

          {/* Its scenarios */}
          <For each={scenarios()}>
            {(scenario) => (
              <box style={{ flexDirection: 'column' }}>
                <text style={{ fg: THEME.accent2 }}>{`  Scenario: ${scenario.name}`}</text>
                <For each={scenario.body}>
                  {(line) => <text style={{ fg: THEME.text }}>{`    ${line}`}</text>}
                </For>
                <text>{' '}</text>
              </box>
            )}
          </For>

          {/* A risk without its guard cannot be followed through */}
          <Show when={missing().length > 0}>
            <text style={{ fg: THEME.warn }}>
              {`  ! missing ${missing().join(', ')} — without them this risk cannot be guarded`}
            </text>
            <text>{' '}</text>
          </Show>
          <Show when={noNegative()}>
            <text style={{ fg: THEME.warn }}>{`  ! ${NO_NEGATIVE}`}</text>
            <text>{' '}</text>
          </Show>

          <Show when={props.formal}>
            <For each={formalLines(props.formal!, { foldMatrices: !showMatrices() })}>
              {(line) => (
                <text style={{ fg: line.tone === 'warn' ? THEME.warn : line.tone === 'dim' ? THEME.dim : THEME.text }}>
                  {line.text}
                </text>
              )}
            </For>
            <text>{' '}</text>
          </Show>

          <Show when={props.promotable}>
            <text style={{ fg: THEME.accent2 }}>
              {'  this decision is marked global — p promotes it to a project-wide ADR'}
            </text>
            <text>{' '}</text>
          </Show>

          {/* Advisory only — a finding can never block a stage */}
          <Show when={findings().length > 0}>
            <For each={showFlags() ? findings() : findings().slice(0, FLAGS_SHOWN)}>
              {(finding, i) => (
                <text style={{ fg: THEME.warn }}>
                  {`  ${i() + 1}. ${finding.question}: ${finding.value}`}
                </text>
              )}
            </For>
            <Show when={!showFlags() && findings().length > FLAGS_SHOWN}>
              <text style={{ fg: THEME.dim }}>
                {`  … ${findings().length - FLAGS_SHOWN} more specificity flags · f shows them`}
              </text>
            </Show>
            <text>{' '}</text>
          </Show>

          {/* The reviewer agent: where to doubt this requirement, and what a mistake costs */}
          <Show when={props.crossCheck?.scrutiny}>
            {(sc: () => Scrutiny) => (
              <box style={{ flexDirection: 'column' }}>
                <text style={{ fg: sc().risk === 'high' ? THEME.warn : sc().risk === 'medium' ? THEME.accent2 : THEME.dim }}>
                  {`  risk ${sc().risk}${sc().why ? ` — ${sc().why}` : ''}`}
                </text>
                <Show when={sc().questions.length > 0}>
                  <text style={{ fg: THEME.accent2 }}>{'  a reviewer would ask:'}</text>
                  <For each={sc().questions}>{(q) => <text style={{ fg: THEME.text }}>{`    ? ${q}`}</text>}</For>
                </Show>
                <text>{' '}</text>
              </box>
            )}
          </Show>

          {/* The cross-check: evidence from the project's own documents */}
          <Show when={props.crossCheck}>
            <Show
              when={props.crossCheck!.findings}
              fallback={
                <text style={{ fg: THEME.dim }}>
                  {props.crossCheck!.state === 'running'
                    ? '  cross-check against the ground rules, ADRs, specs and proposal: running…'
                    : props.crossCheck!.state === 'off'
                      ? `  cross-check: not run (${props.crossCheck!.reason ?? 'no agent'})`
                      : props.crossCheck!.state === 'failed'
                        ? `  cross-check: failed (${props.crossCheck!.reason ?? 'unknown'})`
                        : '  cross-check: not run for this text yet'}
                </text>
              }
            >
              <Show
                when={props.crossCheck!.findings!.length > 0}
                fallback={
                  <text style={{ fg: THEME.dim }}>
                    {'  cross-check: nothing found against the ground rules, ADRs, specs and proposal (not a verdict)'}
                  </text>
                }
              >
                <text style={{ fg: THEME.accent2 }}>{'  cross-check:'}</text>
                <For each={props.crossCheck!.findings!}>
                  {(f) => (
                    <box style={{ flexDirection: 'column' }}>
                      <text style={{ fg: THEME.warn }}>
                        {f.kind === 'untraced'
                          ? `  ! ${FINDING_LABEL[f.kind]}${props.crossCheck!.asks ? ' — asked in the questions round' : ''}`
                          : `  ! ${FINDING_LABEL[f.kind]} ${f.source}`}
                      </text>
                      <Show when={f.quote}>
                        <text style={{ fg: THEME.text }}>{`      here:   “${f.quote}”`}</text>
                      </Show>
                      <Show when={f.passage}>
                        <text style={{ fg: THEME.text }}>{`      ${f.source}: “${f.passage}”`}</text>
                      </Show>
                      <Show when={f.kind === 'untraced' && f.question && !props.crossCheck!.asks}>
                        <text style={{ fg: THEME.text }}>{`      ${f.question} — assumed: ${f.answer || '(not said)'}`}</text>
                      </Show>
                      <Show when={f.note}>
                        <text style={{ fg: THEME.dim }}>{`      ${f.note}`}</text>
                      </Show>
                    </box>
                  )}
                </For>
              </Show>
            </Show>
            <text>{' '}</text>
          </Show>

          {/* Honest state: drift is never silent */}
          <Show when={item()!.drifted}>
            <text style={{ fg: THEME.warn }}>
              {`  ! changed since you marked it ${item()!.review.state} — review it again`}
            </text>
          </Show>
          <Show when={!item()!.drifted && item()!.state !== 'pending'}>
            <text style={{ fg: STATE_COLOR[item()!.state] ?? THEME.dim }}>
              {`  ${item()!.state}${item()!.review.note ? ` — ${item()!.review.note}` : ''}`}
            </text>
          </Show>
          </ScrollArea>
        </box>
        </Show>
      </Show>

      {/* Constant region: progress never leaves the frame */}
      <box style={{ flexDirection: 'column', paddingLeft: 1, paddingRight: 1 }}>
        <Show when={flash() && !revising()}>
          <text style={{ fg: THEME.warn }}>{flash()}</text>
        </Show>
        <text style={{ fg: THEME.dim }}>
          {`${renderProgressBar(props.session.summary)}  ${renderCounts(props.session.summary)}`}
        </text>
      </box>

      <Show when={comparing() && !revising()}>
        <box style={{ paddingLeft: 1, paddingRight: 1 }}>
          <text style={{ fg: THEME.accent2 }}>Comparing your answer with the agent's…</text>
        </box>
      </Show>

      <Show when={reveal() && !revising()}>
        <box style={{ flexDirection: 'column', paddingLeft: 1, paddingRight: 1 }}>
          <text style={{ fg: THEME.text }}>{`Your answer: ${reveal()!.given}`}</text>
          <text style={{ fg: THEME.text }}>{`The agent had assumed: ${reveal()!.q.answer || '(no answer)'}`}</text>
          <text style={{ fg: THEME.dim }}>
            {`a the same — “${reveal()!.q.parentName}” stays · r different — revise it with your answer · esc back`}
          </text>
        </box>
      </Show>

      {/* Prompt, help, or the key hints — one at a time */}
      <Show when={prompt() && !revising()}>
        <box style={{ flexDirection: 'column', paddingLeft: 1, paddingRight: 1 }}>
          <text style={{ fg: prompt() === 'accept' || prompt() === 'answer' ? THEME.ok : THEME.warn }}>
            {prompt() === 'answer' ? 'Your answer?' : prompt() === 'accept' ? (noun() === 'decision' ? 'Why take this decision?' : 'What did you check?') : prompt() === 'reject' ? 'Why reject?' : 'What would verify it?'}
          </text>
          <text style={{ fg: THEME.text }}>{withCursor(draft(), line.cursor(), '_')}</text>
          <Show when={prompt() === 'answer'}>
            <text style={{ fg: groundRule() ? THEME.ok : THEME.dim }}>
              {`  ${groundRule() ? '[x]' : '[ ]'} ctrl+g it holds for the whole project: keep it as a ground rule`}
            </text>
          </Show>
          <Show when={picks().length > 0}>
            <text style={{ fg: THEME.dim }}>
              {`  tab: ${picks().map((p, i) => (i === pick() ? `[${p}]` : p)).join(' · ')}`}
            </text>
          </Show>
          <text style={{ fg: THEME.dim }}>
            {`${draft().trim() === '' ? '  a reason is required · ' : '  enter confirm · '}${recent().length > 0 ? '↑ an earlier reason · ' : ''}esc cancel`}
          </text>
        </box>
      </Show>

      <Show when={!revising() && !prompt() && marking()}>
        <box style={{ paddingLeft: 1, paddingRight: 1 }}>
          <text style={{ fg: THEME.warn }}>
            {`Mark which as an example? 1-${findings().length} · any other key cancels`}
          </text>
        </box>
      </Show>

      <Show when={!revising() && !prompt() && !marking() && help()}>
        <box style={{ flexDirection: 'column', paddingLeft: 1, paddingRight: 1 }}>
          <text style={{ fg: THEME.text }}>{`a accept${{ always: ' (asks what you checked)', decisions: ' (a design decision asks why)', never: '' }[props.acceptReason ?? 'decisions']} · x reject (asks why) · d defer (asks what would verify it)`}</text>
          <text style={{ fg: THEME.text }}>in a reason: tab a quick pick from the card · ↑/↓ a reason given earlier · enter records it</text>
          <text style={{ fg: THEME.text }}>a question: a answer it blind; the agent compares, and revises its requirement where you differ · d leave it for later</text>
          <text style={{ fg: THEME.text }}>r revise with AI: say what should change, see the diff, accept or ask again</text>
          <text style={{ fg: THEME.text }}>E or ctrl+e edit in $EDITOR · y copy it · s skip · n/p move · q back</text>
          <text style={{ fg: THEME.text }}>pgdn/pgup or the wheel scroll a long card · t shows its matrices · f all specificity flags · g the glossary</text>
          <text style={{ fg: THEME.text }}>drag to select text, ctrl+c copies it · ctrl+v pastes into a prompt · any key closes</text>
        </box>
      </Show>

      <Show when={!revising() && !prompt() && !marking() && !help() && !comparing() && !reveal()}>
        <box style={{ paddingLeft: 1, paddingRight: 1 }}>
          <text style={{ fg: THEME.dim }}>
            {noun() === 'question'
              ? 'a answer it · d leave it for later · s skip · n/p move · ? help · q back'
              : props.promotable
              ? 'a accept · r revise with AI · x reject · ctrl+e editor · p promote to ADR · s skip · ? help · q back'
              : findings().length > 0
                ? 'a accept · r revise with AI · x reject · d defer · ctrl+e editor · m mark example · s skip · ? help · q back'
                : `a accept · r revise with AI · x reject · d defer · ctrl+e editor${hasMatrix() ? ` · t ${showMatrices() ? 'fold' : 'show'} matrices` : ''}${props.formal && props.onGlossary ? ' · g glossary' : ''} · s skip · n/p move · pgdn scroll · ? help · q back`}
          </text>
        </box>
      </Show>
    </box>
  );
}
