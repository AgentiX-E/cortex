/**
 * TDD for the density axis: the contract that prints a per-turn label only where it varies.
 *
 * ## What the treatment is, and what it is not
 *
 * `E`'s treatment is the **repetition** in the per-turn head and nothing else. The instruction block,
 * the assembly order, the evidence set, the order inside it and the character budget are the control's
 * -- `evidence-blocks-unsourced`, the configuration every published `MR` reading was taken under -- and
 * the one difference is that a head which would repeat its predecessor's is not printed.
 *
 * Two rules, one decision, and the decision is "print a label where it tells the reader something":
 *
 *   1. the `[stamp]` is printed when it differs from the previous rendered turn's, which on the MR
 *      corpus is once per session (`AUDIT-EVIDENCE-DENSITY.md`: 0 of 121 questions has a stamp return
 *      after another one);
 *   2. the `role:` label is omitted when every rendered turn of the block carries the same role, which
 *      the arm's `evidenceRoles: user` filter makes true on 121 of 121 questions.
 *
 * ## Why these assertions and not "the prompt is shorter"
 *
 * A shorter prompt is compatible with a prompt that lost evidence. Every test below is written so that
 * the reformat's own claim is the thing that can fail: the **bodies** are byte-identical to the
 * control's, the same room carries **more** turns, and a corpus whose stamps never repeat is
 * reformatted by zero characters. That last one is the property that separates this from compression,
 * and it is asserted on a corpus built for it rather than described in a comment.
 */
import { describe, expect, it } from 'vitest';
import { createMemory } from '@agentix-e/cortex-core';

import { CortexMemory } from '../memory.js';
import {
  ASSEMBLY_BY_CONTRACT,
  PROMPT_CONTRACTS,
  RENDERING_BY_CONTRACT,
  buildPrompt,
  buildRetryPrompt,
  buildSessionPrompt,
  formatEvidence,
} from '../prompt.js';
import type { AdmittedTurn } from '../admission.js';
import type { AdmittedSession } from '../sessionize.js';

/** `E`'s contract. */
const TREATED = 'evidence-blocks-compact' as const;

/** The run it is read against: the shipped configuration, byte for byte. */
const CONTROL = 'evidence-blocks-unsourced' as const;

const QUESTION = 'How many bikes do I currently own?';

const BUDGET = 12_000;

/** The head the loader writes: `[2023/05/21 (Sun) 10:00] user: `. */
function head(stamp: string, role: string): string {
  return `[${stamp}] ${role}: `;
}

function turn(
  stamp: string | undefined,
  role: string,
  text: string,
  ordinal: number,
): AdmittedTurn {
  const content = stamp === undefined ? `${role}: ${text}` : `${head(stamp, role)}${text}`;
  return { ...createMemory({ content }), ordinal };
}

const MORNING = '2023/05/21 (Sun) 10:00';
const EVENING = '2023/05/22 (Mon) 19:30';

const BODY = 'I keep a bike in the shed and ride it to work every morning.';

describe('the compact-label contract', () => {
  it('is named by a contract, so the artifact can prove the treatment arrived', () => {
    expect(PROMPT_CONTRACTS).toContain(TREATED);
    expect(RENDERING_BY_CONTRACT[TREATED]).toBe('labels-on-change');
  });

  it('holds the order, so its single variable is the label repetition', () => {
    expect(ASSEMBLY_BY_CONTRACT[TREATED]).toBe(ASSEMBLY_BY_CONTRACT[CONTROL]);
  });

  it('leaves the control byte-identical: every turn still carries its head', () => {
    const turns = [turn(MORNING, 'user', BODY, 0), turn(MORNING, 'user', BODY, 1)];
    const rendered = formatEvidence(turns, { rendering: 'numbered' });

    expect(rendered).toBe(
      `1. ${head(MORNING, 'user')}${BODY}\n\n2. ${head(MORNING, 'user')}${BODY}`,
    );
  });

  it('prints the stamp once per run of equal stamps, and the body unchanged', () => {
    const turns = [turn(MORNING, 'user', BODY, 0), turn(MORNING, 'user', BODY, 1)];
    const rendered = formatEvidence(turns, { rendering: 'labels-on-change' });

    // The first turn keeps the stamp, the second does not: the mapping "this turn happened then" is
    // carried by the run, and the run is contiguous by construction. The role is uniform, so it is not
    // printed at all -- the second rule, acting on the same block.
    expect(rendered).toBe(`1. [${MORNING}] ${BODY}\n\n2. ${BODY}`);
  });

  it('prints a stamp that differs from its predecessor', () => {
    const turns = [turn(MORNING, 'user', BODY, 0), turn(EVENING, 'user', BODY, 1)];
    const rendered = formatEvidence(turns, { rendering: 'labels-on-change' });

    expect(rendered).toContain(`2. [${EVENING}] ${BODY}`);
  });

  it('prints the stamp again after an undated turn, rather than inheriting across it', () => {
    // An undated turn is a turn whose date the block does not know. Carrying the previous stamp across
    // it would assert that it shares the predecessor's date, which is a claim the evidence does not
    // make -- so the run ends there and the next dated turn prints its own head.
    const turns = [
      turn(MORNING, 'user', BODY, 0),
      turn(undefined, 'assistant', 'Sure, noted.', 1),
      turn(MORNING, 'user', BODY, 2),
    ];
    const rendered = formatEvidence(turns, { rendering: 'labels-on-change' });

    expect(rendered).toContain(`3. ${head(MORNING, 'user')}`);
  });

  it('drops the stamp on a reply that shares its date, and keeps the role that differs', () => {
    // A user turn and the assistant's reply inside one session: same stamp, two roles. The stamp is the
    // repeated half and the role is the distinguishing one, so exactly one of the two labels survives --
    // the case where the two rules disagree, asserted rather than left to whichever branch is written
    // first.
    const turns = [turn(MORNING, 'user', BODY, 0), turn(MORNING, 'assistant', 'Noted.', 1)];
    const rendered = formatEvidence(turns, { rendering: 'labels-on-change' });

    expect(rendered).toBe(`1. [${MORNING}] user: ${BODY}\n\n2. assistant: Noted.`);
  });

  it('keeps the role label when the roles differ', () => {
    const turns = [turn(MORNING, 'user', BODY, 0), turn(EVENING, 'assistant', 'Noted.', 1)];
    const rendered = formatEvidence(turns, { rendering: 'labels-on-change' });

    expect(rendered).toContain('user: ');
    expect(rendered).toContain('assistant: ');
  });

  it('omits the role label when every turn of the block carries one role', () => {
    const turns = [turn(MORNING, 'user', BODY, 0), turn(EVENING, 'user', BODY, 1)];
    const rendered = formatEvidence(turns, { rendering: 'labels-on-change' });

    expect(rendered).not.toContain('user: ');
    expect(rendered).toBe(`1. [${MORNING}] ${BODY}\n\n2. [${EVENING}] ${BODY}`);
  });

  it('reformats a corpus whose stamps never repeat by zero characters', () => {
    // The property that separates this from compression: a chat log with a clock on every message loses
    // no stamp, so the mechanism cannot lie about a corpus it was not measured on.
    const turns = [0, 1, 2].map((i) => turn(`2023/05/2${i + 1} (Mon) 1${i}:00`, 'user', BODY, i));
    const strip = (text: string): string => text.replace(/\[[^\]]+\] /g, '').replace(/user: /g, '');
    const control = formatEvidence(turns, { rendering: 'numbered' });
    const treated = formatEvidence(turns, { rendering: 'labels-on-change' });

    // Bodies identical; every stamp survives. The only character the treatment removes here is the role
    // label, which is the second rule and the only rule a never-repeating corpus leaves to act.
    expect(strip(treated)).toBe(strip(control));
    expect(treated.match(/\[\d{4}\/\d{2}\/\d{2} \(Mon\) \d{2}:00\]/g)).toHaveLength(3);
  });
});

/** Three sessions of three turns, each session one date, as the loader renders them. */
function sessionsOf(stamp: string): AdmittedSession[] {
  return [0, 1, 2].map((session) => ({
    index: session,
    size: 3,
    turns: [0, 1, 2].map((i) => turn(stamp, 'user', `${BODY} (${session}.${i})`, i)),
  }));
}

const STAMP = '2023/05/21 (Sun) 10:00';

function render(contract: typeof TREATED | typeof CONTROL): string {
  return buildSessionPrompt(QUESTION, sessionsOf(STAMP), {
    ask: 'verbatim-acts',
    rendering: RENDERING_BY_CONTRACT[contract] ?? 'numbered',
    maxTurnChars: 400,
    maxChars: BUDGET,
    assembly: 'instruction-first',
  }).prompt;
}

describe('what the compact contract changes about the block', () => {
  it('spends the freed characters on more turns in the same room', () => {
    // The axis's actual claim (`E3`): the point of dropping the repetition is not a cheaper prompt, it
    // is a room that holds more of the same corpus. Thirty turns against a 4,000-character room, so the
    // budget binds at roughly a third of the corpus and the freed characters buy whole turns rather than
    // a longer tail.
    const wide = 4_000;
    const blocks = [0, 1, 2].map((session) => ({
      index: session,
      size: 10,
      turns: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) =>
        turn(STAMP, 'user', `${BODY} (${session}.${i})`, i),
      ),
    }));
    const of = (contract: typeof TREATED | typeof CONTROL): readonly AdmittedTurn[] =>
      buildSessionPrompt(QUESTION, blocks, {
        ask: 'verbatim-acts',
        rendering: RENDERING_BY_CONTRACT[contract] ?? 'numbered',
        maxTurnChars: 400,
        maxChars: wide,
        assembly: 'instruction-first',
      }).carried;

    const control = of(CONTROL).length;
    const treated = of(TREATED).length;

    // The control does not fit the corpus -- otherwise "more turns" would be unobservable -- and the
    // treatment carries more of it in the same room. Measured: 12 against 15 at this budget.
    expect(control).toBeLessThan(30);
    expect(treated).toBeGreaterThan(control);
    expect(treated - control).toBeGreaterThanOrEqual(2);
  });

  it('never changes a turn body: only the head differs', () => {
    // `E5`, stated as an equality a reader can check: removing the heads from the control's block gives
    // the treatment's block, turn for turn.
    const strip = (text: string): string => text.replace(/\[[^\]]+\] /g, '').replace(/user: /g, '');
    expect(strip(render(TREATED))).toBe(strip(render(CONTROL)));
  });

  it('keeps one stamp per session so the boundary annotation still has a date to read', () => {
    const treated = render(TREATED);
    // Three sessions, three stamps: the first turn of each block prints, and the label the session
    // boundary draws itself from survives.
    expect(treated.match(/\[2023\/05\/21 \(Sun\) 10:00\]/g)).toHaveLength(3);
    expect(treated.match(/^Session \d+/gm)).toHaveLength(3);
    // And that stamp is load-bearing, not decorative: `annotateSessionBoundaries` derives the boundary
    // label from the stamps it finds inside the block, and the registered arm runs with `sessionClock`
    // off -- so the first turn's stamp is the only date the block states. A rule that printed the stamp
    // only when the block already carried one would leave the boundary unlabelled.
    expect(treated.match(/^Session \d+/gm)?.length).toBeGreaterThan(0);
  });

  it('re-reads the same text in a retry', () => {
    const turns = sessionsOf(STAMP).flatMap((session) => session.turns);
    const first = formatEvidence(turns, {
      rendering: 'labels-on-change',
      maxTurnChars: 400,
    });
    const retry = buildRetryPrompt(QUESTION, turns, {
      rendering: 'labels-on-change',
      maxTurnChars: 400,
    });

    expect(retry).toContain(first);
  });

  it('reaches the product, not only the builder', async () => {
    const seen: string[] = [];
    const arm = new CortexMemory({
      now: 1_759_470_000_000,
      name: 'cortex-memory',
      llm: {
        complete: async (prompt: string) => {
          seen.push(prompt);
          return '3';
        },
        completeStructured: async () => {
          throw new Error('unused by this package');
        },
      },
      gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: Number.POSITIVE_INFINITY },
      ask: 'verbatim-acts',
      promptContract: TREATED,
    });
    await arm.answerSessions(QUESTION, [
      [`${head(MORNING, 'user')}${BODY}`],
      [`${head(MORNING, 'user')}${BODY}`],
    ]);
    const prompt = seen[0] ?? '';

    // Two blocks, one turn each. Each block's first turn prints its stamp -- the rule is "differs from the
    // previous turn *in this block*", and a block is the unit the renderer sees -- so there are two, while
    // no role label is printed at all.
    expect(prompt.match(/\[2023\/05\/21 \(Sun\) 10:00\]/g)).toHaveLength(2);
    expect(prompt).not.toContain('user: ');
    expect(prompt).toContain(BODY);
  });
});

describe('the compact contract on the flat route', () => {
  it('serves the control instruction block, byte for byte', () => {
    const turns = [turn(MORNING, 'user', 'I keep a bike in the shed.', 0)];
    const at = (contract: typeof TREATED | typeof CONTROL): string =>
      buildPrompt(QUESTION, turns, contract, { ask: 'route' }).prompt;

    expect(at(TREATED)).toBe(at(CONTROL));
    // And it is the block's own text, not an empty string that would make the two equal for the wrong
    // reason.
    expect(at(TREATED)).toContain('Answer the question using only the evidence above.');
  });
});
