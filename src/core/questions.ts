/**
 * The questions the drafting agent answered itself, put to the developer
 * blind (issue #72).
 *
 * Writing a requirement makes conditions explicit, and each one the brief,
 * the ground rules and the proposal leave open has to be answered to write
 * it: does an empty participant list mean everyone? The agent records each
 * as an `asked:` line in a formal form, or as `**Asked:** …` in a prose
 * requirement. Left there, the agent has decided a product question and the
 * text only shows that it did: an evaluation run shipped exactly that, an
 * empty list splitting among everyone, accepted because the reviewer saw a
 * plausible answer and nodded.
 *
 * So the review opens with every question of the change, before any
 * requirement, and shows the question alone: the agent's answer and the
 * requirement that raised it stay hidden until the developer has answered.
 * Their answer is then compared with the agent's (core/answers.ts); where
 * they differ, the requirement is revised with the developer's.
 */

import { formalOf } from './formal/formal.ts';
import { hashBlock, isRequirement, slugify, type ReviewItem } from './requirements.ts';
import type { ChangeReview } from './review.ts';

export const QUESTION_CAPABILITY = 'questions';

export interface Question extends ReviewItem {
  /** The requirement whose formal form asked it. */
  parent: string;
  /** Its name, as the card shows it. */
  parentName: string;
  question: string;
  /** What the agent answered, proposed for the developer to accept. */
  answer: string;
}

export function isQuestion(item: ReviewItem): item is Question {
  return item.capability === QUESTION_CAPABILITY;
}

/** `Question? — Answer.`: the dash the instruction asks for, or a plain one. */
function split(line: string): { question: string; answer: string } {
  const m = /^(.*?\?)\s*(?:—|–|-{1,2})\s*(.*)$/.exec(line.trim()) ?? /^(.*?)\s+(?:—|–)\s+(.*)$/.exec(line.trim());
  return m ? { question: m[1]!.trim(), answer: m[2]!.trim() } : { question: line.trim(), answer: '' };
}

/** `**Asked:** <question> — <answer>`, the prose form of an `asked:` line. */
const PROSE_ASKED = /^\s*\*\*Asked:\*\*\s*(.+?)\s*$/;

/** The asked lines of a prose requirement, outside any formal block. */
function proseAsked(text: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    else if (!fenced) {
      const m = PROSE_ASKED.exec(line);
      if (m) out.push(m[1]!);
    }
  }
  return out;
}

/** The questions a requirement records, in a formal form or in its prose, each a review item. */
export function questionsOf(item: ReviewItem): Question[] {
  if (!isRequirement(item)) return [];
  const asked = [...(formalOf(item)?.asked ?? []), ...proseAsked(item.text)];
  if (asked.length === 0) return [];
  const lines = item.text.split('\n');
  const ids = questionIds(`${QUESTION_CAPABILITY}#${item.id.replace('#', '--')}--`);
  return asked.map((line) => {
    const { question, answer } = split(line);
    const at = lines.findIndex((l) => l.includes(line.slice(0, 40)));
    return {
      id: ids(question),
      capability: QUESTION_CAPABILITY,
      name: question,
      // Blind: the card shows the question alone. The agent's answer and the
      // requirement are kept here for comparing, and for the record.
      text: 'The agent answered this itself while drafting the specs. Answer it yourself: its answer stays hidden until you have.',
      file: item.file,
      // The header, plus the lines before the asked line within its text.
      line: item.line + 1 + (at >= 0 ? at : 0),
      // Its own words: a changed answer, or question, is asked again.
      hash: hashBlock(`${question}\n${answer}`),
      parent: item.id,
      parentName: item.name,
      question,
      answer,
    };
  });
}

/**
 * The answer the drafting agent wrote into a requirement held back by a
 * question left for later (`deferReason` `open question: <q>`), or null.
 * The text still carries it: an evaluation run's implementing agent read
 * "oldest first" in a requirement whose order nobody had decided.
 */
export function assumedAnswer(item: ReviewItem, deferReason: string | undefined): { question: string; answer: string } | null {
  const prefix = 'open question: ';
  if (!deferReason?.startsWith(prefix)) return null;
  const asked = deferReason.slice(prefix.length);
  const q = questionsOf(item).find((x) => x.question === asked);
  return q && q.answer !== '' ? { question: q.question, answer: q.answer } : null;
}

/** What a concealed answer reads as. */
export const HIDDEN_ANSWER = '(the agent\'s answer, hidden until you answer it)';

/**
 * The text with the agent's answers to `hidden` taken out of their asked
 * lines. Revising a requirement after answering one of its questions showed
 * its whole text, and with it the agent's answer to another question the
 * developer had not answered yet.
 */
export function concealAnswers(text: string, hidden: Question[]): string {
  const answered = hidden.filter((q) => q.answer !== '');
  if (answered.length === 0) return text;
  return text
    .split('\n')
    .map((line) => {
      for (const q of answered) {
        if (line.includes(q.question) && line.includes(q.answer)) {
          return line.slice(0, line.indexOf(q.question) + q.question.length) +
            line.slice(line.indexOf(q.question) + q.question.length).replace(q.answer, HIDDEN_ANSWER);
        }
      }
      return line;
    })
    .join('\n');
}

/**
 * Ids for the questions of one requirement, from their words.
 *
 * Not from their position: when a revision removes an answered question's
 * line, the next question would take its number, and with it the answer and
 * the "changed since you accepted it" of a question it is not. An
 * evaluation run saw both.
 */
export function questionIds(prefix: string): (question: string) => string {
  const seen = new Map<string, number>();
  return (question) => {
    const base = slugify(question);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${prefix}${n === 1 ? base : `${base}~${n}`}`;
  };
}

/**
 * Carries what was decided on a question from its positional id, as earlier
 * versions numbered them, to its id from its words.
 */
export function migrateQuestionIds(review: ChangeReview, questions: Question[]): ChangeReview {
  const answers = { ...review.answers };
  const requirements = { ...review.requirements };
  let moved = false;
  for (const q of questions) {
    if (requirements[q.id] || answers[q.id]) continue;
    const prefix = q.id.slice(0, q.id.lastIndexOf('--') + 2);
    const old = Object.keys(answers).find(
      (k) => k.startsWith(prefix) && /^\d+$/.test(k.slice(prefix.length)) && answers[k]!.question === q.question,
    );
    if (!old) continue;
    answers[q.id] = answers[old]!;
    delete answers[old];
    if (requirements[old]) {
      requirements[q.id] = requirements[old]!;
      delete requirements[old];
    }
    moved = true;
  }
  return moved ? { ...review, answers, requirements } : review;
}

/**
 * The queue with every question first, then the requirements: answered
 * before any requirement is read, so no requirement's wording suggests the
 * answer.
 */
export function withQuestions(items: ReviewItem[], more: Question[] = []): ReviewItem[] {
  return [...items.flatMap(questionsOf), ...more, ...items];
}
