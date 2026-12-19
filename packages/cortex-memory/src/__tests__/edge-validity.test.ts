/**
 * The relation's two intervals, and the three ways a render of them could be worse than none.
 *
 * ## What is asserted, and why each assertion has a way to fail
 *
 * The capability (`docs/PRODUCT-CAPABILITY-LEDGER.md` row 40) is the edge's **world-time** interval
 * (when the relation holds) beside its **system-time** interval (when this store recorded it):
 *
 * 1. **It prints an edge whose subject fact the exit withheld.** The filter is the served list, so a
 *    withheld subject renders nothing -- asserted with an empty list and with only the other fact's id.
 * 2. **It invents a bound it was not given.** An absent lower bound renders `unknown`, an open upper bound
 *    renders `now`, and an explicit `Infinity` renders `now` as well rather than a date string.
 * 3. **It changes a prompt when the switch is absent.** `edgeTimeline` is a third switch beside
 *    `semanticCarry` and `factTimeline`; the assertion is byte equality against the same instance with
 *    only this option differing.
 *
 * The producer is `semanticUpdateFrom`, so the product path proves the two axes are actually stamped by
 * `deriveSupersedes` (world from the facts' instants, system from the caller's recording instant): a
 * hand-built edge would test the renderer and skip the one wire that can be wrong.
 */

import { describe, expect, it } from 'vitest';
import type { EdgeType, LLM, MemoryValue } from '@agentix-e/cortex-core';

import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import { assembleMemory } from '../assemble.js';
import { CortexMemory } from '../memory.js';
import { renderEdgeValidity, edgeValidityOf } from '../edge-validity.js';
import { semanticUpdateFrom, type SemanticUpdate } from '../semantic-facts.js';
import type { CortexMemoryOptions } from '../types.js';

const NOW = 1_759_470_000_000;

const EARLY = '[2023/01/15 (Sun) 09:10] user: I am at 20 dozen at the moment.';
const LATE = '[2023/03/12 (Sun) 11:40] user: I am at 30 dozen at the moment.';
const EVIDENCE = `1. ${EARLY}\n2. ${LATE}`;

const EARLY_AT = Date.UTC(2023, 0, 15, 9, 10);
const LATE_AT = Date.UTC(2023, 2, 12, 11, 40);

const UPDATING = 'How many dozen of stock am I at?';
const REVISIT = 'What is my current stock position?';
const SUPERSEDE_ANSWER =
  'CHANGED: yes\nLATER: 30 dozen at the moment\nWHEN: 2023/03/12 (Sun) 11:40';

/** One authorised substitution, through the function that produces them. */
function authorised(): SemanticUpdate {
  const update = semanticUpdateFrom({
    evidence: EVIDENCE,
    frameId: 'edge-fixture',
    question: UPDATING,
    first: '20 dozen',
    verdict: {
      kind: 'replace',
      value: '30 dozen',
      record: 1,
      authorised: {
        later: { text: LATE, date: '2023/03/12 (Sun) 11:40', at: LATE_AT },
        earlier: { text: EARLY, date: '2023/01/15 (Sun) 09:10', at: EARLY_AT },
      },
    },
  });
  if (update === null) throw new Error('the fixture must be an authorisable substitution');
  return update;
}

function spanOf(overrides: Partial<ReturnType<typeof edgeValidityOf>[number]> = {}) {
  return {
    edgeId: 'supersedes:a>b',
    type: 'supersedes' as EdgeType,
    from: 'a',
    validFrom: LATE_AT,
    ...overrides,
  };
}

describe('edgeValidityOf', () => {
  it('reads both intervals off the edge the producer stamped', () => {
    const spans = edgeValidityOf(authorised());
    expect(spans).toEqual([
      {
        edgeId: 'supersedes:edge-fixture:after>edge-fixture:before',
        type: 'supersedes',
        from: 'edge-fixture:after',
        validFrom: LATE_AT,
        recordedFrom: LATE_AT,
      },
    ]);
  });

  it('carries an upper bound and a recording bound when the edge has them', () => {
    const update = authorised();
    const edge = update.unit.edges[0]!;
    const bounded = {
      ...update,
      unit: {
        ...update.unit,
        edges: [{ ...edge, validUntil: LATE_AT + 1, recordedUntil: LATE_AT + 2 }],
      },
    } as SemanticUpdate;
    expect(edgeValidityOf(bounded)[0]).toEqual({
      edgeId: edge.id,
      type: 'supersedes',
      from: edge.from,
      validFrom: LATE_AT,
      validUntil: LATE_AT + 1,
      recordedFrom: LATE_AT,
    });
  });

  it('carries no bound the edge left open', () => {
    const update = authorised();
    const edge = update.unit.edges[0]!;
    const bare = {
      ...update,
      unit: {
        ...update.unit,
        edges: [
          {
            id: edge.id,
            from: edge.from,
            to: edge.to,
            type: edge.type,
            origin: edge.origin,
          },
        ],
      },
    } as SemanticUpdate;
    expect(edgeValidityOf(bare)).toEqual([
      {
        edgeId: edge.id,
        type: 'supersedes',
        from: edge.from,
      },
    ]);
  });

  it('drops an edge that does not hold at the instant the update was learned', () => {
    const update = authorised();
    const edge = update.unit.edges[0]!;
    const future = {
      ...update,
      unit: {
        ...update.unit,
        edges: [{ ...edge, validFrom: LATE_AT + 10 }],
      },
    } as SemanticUpdate;
    expect(edgeValidityOf(future)).toEqual([]);
  });
});

describe('renderEdgeValidity', () => {
  it('writes the world interval and the recording instant on one line', () => {
    const spans = edgeValidityOf(authorised());
    expect(renderEdgeValidity(spans, ['edge-fixture:after', 'edge-fixture:before'])).toEqual([
      'edge: supersedes [2023/03/12 -> now] (recorded 2023/03/12)',
    ]);
  });

  it('renders nothing for an edge whose subject fact the exit withheld', () => {
    const spans = edgeValidityOf(authorised());
    expect(renderEdgeValidity(spans, ['edge-fixture:before'])).toEqual([]);
    expect(renderEdgeValidity(spans, [])).toEqual([]);
  });

  it('marks an absent lower bound unknown and an open or infinite upper bound now', () => {
    const unbounded = { edgeId: 'supersedes:a>b', type: 'supersedes' as EdgeType, from: 'a' };
    expect(renderEdgeValidity([unbounded], ['a'])).toEqual(['edge: supersedes [unknown -> now]']);
    expect(
      renderEdgeValidity(
        [spanOf({ validUntil: Number.POSITIVE_INFINITY, recordedFrom: EARLY_AT })],
        ['a'],
      ),
    ).toEqual(['edge: supersedes [2023/03/12 -> now] (recorded 2023/01/15)']);
  });

  it('closes the world interval when the edge carries an upper bound', () => {
    const closed = spanOf({ validUntil: EARLY_AT });
    expect(renderEdgeValidity([closed], ['a'])).toEqual([
      'edge: supersedes [2023/03/12 -> 2023/01/15]',
    ]);
  });
});

const OPEN_GATE = {
  threshold: 0,
  retrievalThreshold: 0,
  sessionBudget: Number.POSITIVE_INFINITY,
  valueFunction: (_memory: MemoryValue) => 1,
} as const;

function reader(seen: string[]): LLM {
  return {
    complete: async (prompt: string) => {
      seen.push(prompt);
      if (prompt.includes('Do not answer the question again')) return SUPERSEDE_ANSWER;
      if (prompt.includes(UPDATING)) return '20 dozen';
      return '30 dozen';
    },
    completeStructured: async () => {
      throw new Error('unused by this package');
    },
  } as unknown as LLM;
}

function system(llm: LLM, options: Partial<CortexMemoryOptions> = {}): CortexMemory {
  return new CortexMemory({
    now: NOW,
    gate: OPEN_GATE,
    reviewPass: 'supersede',
    ...options,
    llm,
  });
}

/** Answer the question that authorises the substitution, then the one whose prompt would carry it. */
async function promptAfterAuthorisation(
  options: Partial<CortexMemoryOptions>,
): Promise<{ memory: CortexMemory; prompt: string; calls: number }> {
  const seen: string[] = [];
  const memory = system(reader(seen), options);
  expect(await memory.answerKnowledgeUpdate(UPDATING, [EARLY, LATE])).toBe('30 dozen');
  await memory.answer(REVISIT, [EARLY, LATE]);
  const prompt = memory.lastPromptText();
  if (prompt === null) throw new Error('the product must have rendered a prompt');
  return { memory, prompt, calls: seen.length };
}

describe('the product path', () => {
  it('carries the edge interval when the subject fact was served', async () => {
    const { prompt, memory } = await promptAfterAuthorisation({
      semanticCarry: true,
      edgeTimeline: true,
    });
    expect(memory.semanticCarryCensus().withheld).toBe(1);
    expect(prompt).toContain('edge: supersedes [2023/03/12 -> now] (recorded 2023/03/12)');
    // After the facts it relates, and before the question.
    expect(prompt.indexOf('fact:     30 dozen')).toBeLessThan(prompt.indexOf('edge: supersedes'));
    expect(prompt.indexOf('edge: supersedes')).toBeLessThan(prompt.indexOf(`QUESTION: ${REVISIT}`));
  });

  it('changes nothing when the option is absent, and nothing without `semanticCarry`', async () => {
    const off = await promptAfterAuthorisation({ semanticCarry: true });
    const on = await promptAfterAuthorisation({ semanticCarry: true, edgeTimeline: true });
    expect(off.prompt).not.toContain('edge:');
    expect(on.prompt).not.toBe(off.prompt);
    expect(on.prompt.replace(/^edge: .*$\n?/gm, '')).toBe(off.prompt);

    const alone = await promptAfterAuthorisation({ edgeTimeline: true });
    const control = await promptAfterAuthorisation({});
    expect(alone.prompt).not.toContain('edge:');
    expect(alone.prompt).toBe(control.prompt);
  });

  it('spends no model call: the same three calls with the switch on and off', async () => {
    const on = await promptAfterAuthorisation({ semanticCarry: true, edgeTimeline: true });
    const off = await promptAfterAuthorisation({ semanticCarry: true });
    expect(on.calls).toBe(3);
    expect(off.calls).toBe(3);
  });
});

describe('the composition root forwards `edgeTimeline`', () => {
  /** The same substitution, driven through `assembleMemory` -- the one function an installer calls. */
  async function assembled(edgeTimeline?: boolean): Promise<string> {
    const install = assembleMemory({
      llm: reader([]),
      now: NOW,
      storage: new SqliteStorage(),
      gate: OPEN_GATE,
      reviewPass: 'supersede',
      semanticCarry: true,
      ...(edgeTimeline === undefined ? {} : { edgeTimeline }),
    });
    expect(await install.memory.answerKnowledgeUpdate(UPDATING, [EARLY, LATE])).toBe('30 dozen');
    await install.memory.answer(REVISIT, [EARLY, LATE]);
    const prompt = install.memory.lastPromptText();
    if (prompt === null) throw new Error('the product must have rendered a prompt');
    return prompt;
  }

  it('renders the edge line only when the assembled option names it', async () => {
    expect(await assembled(true)).toContain('edge: supersedes [2023/03/12 -> now]');
    expect(await assembled(false)).not.toContain('edge:');
    expect(await assembled()).not.toContain('edge:');
  });
});
