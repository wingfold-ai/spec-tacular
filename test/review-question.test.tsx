/**
 * The agent's open questions on the review screen, asked blind (issue #72):
 * every question comes before the requirements, the agent's answer and the
 * requirement stay hidden until the developer has answered, an agent then
 * compares both answers, and where they differ the requirement is revised
 * with the developer's. `d` leaves a question for later and defers its
 * requirement with it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { testRender } from '@opentui/solid';
import { createSignal } from 'solid-js';
import type { Comparison } from '../src/core/answers.ts';
import { type Question, withQuestions } from '../src/core/questions.ts';
import { parseSpecFile } from '../src/core/requirements.ts';
import { emptyReview } from '../src/core/review.ts';
import { answerQuestion, decide, decideLater, move, openSession, skip, type ReviewSession } from '../src/core/session.ts';
import { ReviewScreen } from '../src/tui/review.tsx';

const SPEC = `## ADDED Requirements

### Requirement: Participants default to every member
The system SHALL make every member a participant when none are given.

\`\`\`formal
decision: participants_all_members = NOT participants_given
asked: Does an empty participants list mean "everyone" or is it invalid? — It means everyone.
\`\`\`

#### Scenario: none given
- **WHEN** an expense is recorded without participants
- **THEN** every member shares it

### Requirement: Amounts in cents
The system SHALL store amounts as whole cents.

**Asked:** How is a third of a cent rounded? — Half up, to the nearest cent.

#### Scenario: a third
- **WHEN** 1.00 is split three ways
- **THEN** the shares are 0.33, 0.33 and 0.34
`;

const open: { destroy: () => void }[] = [];
afterEach(() => {
  for (const r of open.splice(0)) r.destroy();
});

async function mount(options: { compare?: (q: Question, text: string, given: string) => Promise<Comparison> } = {}) {
  const items = withQuestions(parseSpecFile(SPEC, 'expenses', '/p/spec.md').requirements);
  const [session, setSession] = createSignal<ReviewSession>(openSession('c', items, emptyReview('c')));
  const revising: { name: string }[] = [];
  const compared: { question: string; given: string }[] = [];
  const setup = await testRender(
    () => (
      <ReviewScreen
        session={session()}
        onAccept={(note) => setSession((s) => decide(s, 'accepted', { note }))}
        onReject={(note) => setSession((s) => decide(s, 'rejected', { note }))}
        onDefer={(reason) => setSession((s) => decide(s, 'deferred', { deferReason: reason }))}
        onAnswer={(given, comparison) => setSession((s) => answerQuestion(s, given, comparison))}
        onDecideLater={() => setSession((s) => decideLater(s))}
        compareAnswer={
          options.compare
            ? async (q, text, given) => {
                compared.push({ question: q.question, given });
                return options.compare!(q, text, given);
              }
            : undefined
        }
        onSkip={() => setSession((s) => skip(s))}
        onEdit={() => {}}
        onMove={(d) => setSession((s) => move(s, d))}
        onBack={() => {}}
        refine={{
          unavailable: null,
          current: (item) => {
            revising.push({ name: item.name });
            return { ok: true, block: `### Requirement: ${item.name}` };
          },
          propose: async () => ({ block: '', summary: '', warnings: [] }),
          accept: () => ({ ok: true }),
        }}
      />
    ),
    { width: 140, height: 40 },
  );
  open.push({ destroy: () => setup.renderer.destroy() });
  await setup.flush();
  const press = async (...keys: string[]) => {
    for (const k of keys) await setup.mockInput.pressKey(k);
    await setup.flush();
  };
  const type = async (text: string) => {
    for (const ch of text) await setup.mockInput.pressKey(ch);
    await setup.flush();
  };
  // The comparison is asynchronous: let it settle, then redraw.
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await Bun.sleep(5);
      await setup.flush();
    }
  };
  const ctrl = async (k: string) => {
    await setup.mockInput.pressKey(k, { ctrl: true });
    await setup.flush();
  };
  return { frame: () => setup.captureCharFrame(), press, ctrl, type, settle, session, revising, compared };
}

const same = async (): Promise<Comparison> => ({ same: true, difference: '' });
const differs = async (): Promise<Comparison> => ({ same: false, difference: 'refusing records nothing; everyone splits it' });

describe("the agent's questions, asked blind", () => {
  test('come first, every one of them, before any requirement', async () => {
    const ui = await mount();
    const kinds = ui.session().items.map((i) => i.item.capability);
    expect(kinds).toEqual(['questions', 'questions', 'expenses', 'expenses']);
    expect(ui.frame()).toContain('question · 2 still open');
  });

  test('show the question alone: no agent answer, no requirement', async () => {
    const ui = await mount();
    const frame = ui.frame();
    expect(frame).toContain('Does an empty participants list mean "everyone" or is it invalid?');
    expect(frame).not.toContain('It means everyone');
    expect(frame).not.toContain('Participants default to every member');
    expect(frame).toContain('a answer it');
  });

  test('a asks for the answer, and an empty one is refused', async () => {
    const ui = await mount({ compare: same });
    await ui.press('a');
    expect(ui.frame()).toContain('Your answer?');
    await ui.press('RETURN');
    expect(ui.session().items[0]!.state).toBe('pending');
    expect(ui.compared).toEqual([]);
  });

  test('the same answer: the question is answered, the requirement stays', async () => {
    const ui = await mount({ compare: same });
    await ui.press('a');
    await ui.type('everyone shares it');
    await ui.press('RETURN');
    await ui.settle();

    expect(ui.compared).toEqual([
      { question: 'Does an empty participants list mean "everyone" or is it invalid?', given: 'everyone shares it' },
    ]);
    const q = ui.session().items[0]!;
    expect(q.state).toBe('accepted');
    expect(ui.session().review.answers?.[q.item.id]).toMatchObject({
      given: 'everyone shares it',
      agent: 'It means everyone.',
      agreed: true,
    });
    expect(ui.revising).toEqual([]);
    expect(ui.frame()).toContain('stays as written');
  });

  test('a different answer: the requirement is revised with it, the instruction started', async () => {
    const ui = await mount({ compare: differs });
    await ui.press('a');
    await ui.type('it is refused');
    await ui.press('RETURN');
    await ui.settle();

    const q = ui.session().items[0]!;
    expect(ui.session().review.answers?.[q.item.id]).toMatchObject({ given: 'it is refused', agreed: false });
    expect(ui.revising.map((r) => r.name)).toEqual(['Participants default to every member']);
    // The revise panel opens with the developer's answer as the instruction,
    // and what the agent had assumed.
    const flat = ui.frame().replace(/[│\s]+/g, ' ');
    expect(flat).toContain('with: it is refused.');
    expect(flat).toContain('Your draft had assumed: It means everyone.');
    expect(flat).toContain('remove the asked line');
  });

  test('without an agent to compare, both answers are shown for the developer to judge', async () => {
    const ui = await mount();
    await ui.press('a');
    await ui.type('it is refused');
    await ui.press('RETURN');
    await ui.settle();
    const frame = ui.frame();
    expect(frame).toContain('Your answer: it is refused');
    expect(frame).toContain('The agent had assumed: It means everyone.');

    await ui.press('r');
    expect(ui.session().review.answers?.[ui.session().items[0]!.item.id]).toMatchObject({ agreed: false });
    expect(ui.revising.map((r) => r.name)).toEqual(['Participants default to every member']);
  });

  test('d leaves it for later and defers its requirement with the open question', async () => {
    const ui = await mount();
    await ui.press('d');
    const [q, , req] = ui.session().items;
    expect(q!.state).toBe('deferred');
    expect(req!.state).toBe('deferred');
    expect(req!.review.deferReason).toBe(
      'open question: Does an empty participants list mean "everyone" or is it invalid?',
    );
    expect(ui.session().review.answers?.[q!.item.id]).toMatchObject({ later: true });
  });

  test('ctrl+g keeps the answer as a ground rule for the whole project', async () => {
    const ui = await mount({ compare: same });
    await ui.press('a');
    expect(ui.frame()).toContain('[ ] ctrl+g it holds for the whole project');
    await ui.type('everyone shares it');
    await ui.ctrl('g');
    expect(ui.frame()).toContain('[x] ctrl+g it holds for the whole project');
    await ui.press('RETURN');
    await ui.settle();
    const q = ui.session().items[0]!;
    expect(ui.session().review.answers?.[q.item.id]).toMatchObject({ given: 'everyone shares it', groundRule: true });
  });

  test('r on a question does not reveal the requirement', async () => {
    const ui = await mount();
    await ui.press('r');
    expect(ui.revising).toEqual([]);
    expect(ui.frame()).toContain('Answer it first');
  });
});
