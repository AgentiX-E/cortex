/**
 * The extraction pipeline: the caller the proposer never had, and the four ways it can fail to help.
 *
 * ## What this file is written against
 *
 * `AUDIT-LEDGER-COMPLETENESS.md` §4: `buildProposerPrompt` was exported, tested and imported by nothing, so
 * the product could print turns and nothing else. The pipeline below is the missing caller, and the thing
 * most likely to be wrong about it is not the happy path — it is what happens when the model is unavailable,
 * because that is the state a run spends most of its life in and the one where a silent failure looks like a
 * mechanism that simply did nothing.
 *
 * So every failure has a test whose assertion is a **count**, not a null: the census has to distinguish "the
 * stage did not fire" from "the stage fired and produced nothing", which is the distinction `rerankDegraded`
 * and `truncatedCalls` established for the stages before this one.
 *
 * ## Why the dateline test exists
 *
 * On the capped routes a turn arrives as `[date] role: text`. An extraction that replaced the whole content
 * would delete the dateline from every turn it touched, and `TR`'s answers *are* dates — the defect
 * `43427857069` recorded for the window, 226 of 10,381 items losing their dateline, 139 of them on `TR`.
 * The head is split off, the body is extracted, and the head goes back on.
 */

import { describe, expect, it } from 'vitest';
import { ExtractionCache, type ProposedFact, type ProposalResult } from '@agentix-e/cortex-core';

import type { AdmittedTurn } from '../admission.js';
import { ExtractionPipeline, prepareExtraction } from '../extraction.js';

const SOURCE = 'I have got 1250 followers on Instagram now, so insights would help.';

function fact(text: string): ProposedFact {
  return { text, redactions: [], droppedRedactions: 0, rule: null };
}

function proposal(...texts: string[]): ProposalResult {
  return {
    ok: true,
    proposal: {
      facts: texts.map(fact),
      withheld: [],
      promptVersion: 'triage-proposer/v4',
      model: null,
      provider: null,
      candidates: texts.length,
    },
  };
}

function turn(content: string, id = 't1'): AdmittedTurn {
  return {
    id,
    content,
    value: 0.5,
    confidence: 0.5,
    source: 'corpus',
    sourceTrust: 0.5,
    type: 'episodic',
    tags: [],
    createdAt: 0,
    lastAccessedAt: 0,
    stability: 1,
    difficulty: 5,
    reads: 0,
    ordinal: 0,
  };
}

describe('one call per wording, not one per question', () => {
  it('answers a repeated sentence from the memo', async () => {
    let calls = 0;
    const pipeline = prepareExtraction({
      propose: async () => {
        calls += 1;
        return proposal('I have 1250 followers on Instagram.');
      },
    });

    await pipeline.atomsFor(SOURCE);
    await pipeline.atomsFor(SOURCE);

    expect(calls).toBe(1);
    expect(pipeline.census()).toMatchObject({ calls: 1, atoms: 1, turns: 2 });
    expect(pipeline.census().cache.hits).toBe(1);
  });

  it('counts a sentence the model answered with nothing, and does not ask again', async () => {
    let calls = 0;
    const pipeline = prepareExtraction({
      propose: async () => {
        calls += 1;
        return { ok: false, failure: { reason: 'all-withheld', detail: '2 invented:new-word' } };
      },
    });

    expect(await pipeline.atomsFor(SOURCE)).toBeUndefined();
    expect(await pipeline.atomsFor(SOURCE)).toBeUndefined();

    expect(calls).toBe(1);
    expect(pipeline.census()).toMatchObject({ withoutAtoms: 1, calls: 1 });
  });
});

describe('the memo is a thing a caller can hold', () => {
  it('shares one memo between two pipelines, so a second arm pays nothing for the same sentence', async () => {
    // The shape a deployment with two readers needs: one memo, read by both. It is also how a caller reads
    // the statistics separately -- `census().cache` is the object it passed in, not a copy.
    const shared = new ExtractionCache({ maxEntries: 8 });
    let calls = 0;
    const make = () =>
      prepareExtraction({
        cache: shared,
        propose: async () => {
          calls += 1;
          return proposal('I have 1250 followers on Instagram.');
        },
      });

    const first = make();
    const second = make();
    await first.atomsFor(SOURCE);
    await second.atomsFor(SOURCE);

    expect(calls).toBe(1);
    // A snapshot rather than the live object, so a caller cannot hold a census and watch it move.
    expect(second.census().cache).toEqual(shared.stats());
    expect(shared.stats().entries).toBe(1);
  });

  it('honours a bound the caller sets', async () => {
    let calls = 0;
    const pipeline = prepareExtraction({
      maxEntries: 1,
      propose: async () => {
        calls += 1;
        return proposal('I have 1250 followers on Instagram.');
      },
    });

    await pipeline.atomsFor(SOURCE);
    await pipeline.atomsFor('My follower count is 1300 as of this week.');
    expect(pipeline.census().cache).toMatchObject({ evicted: 1, entries: 1 });
    expect(calls).toBe(2);
  });
});

describe('every failure falls back to the turn the product already knows how to print', () => {
  it('counts a provider that throws, and does not cache it', async () => {
    let calls = 0;
    const pipeline = prepareExtraction({
      propose: async () => {
        calls += 1;
        throw new Error('socket hang up');
      },
    });

    expect(await pipeline.atomsFor(SOURCE)).toBeUndefined();
    expect(await pipeline.atomsFor(SOURCE)).toBeUndefined();

    // Two calls: a network failure is a fact about the network, not about the sentence.
    expect(calls).toBe(2);
    expect(pipeline.census().failed).toEqual({ provider: 2, malformed: 0 });
  });

  it('counts a malformed reply separately, because the fixes are different', async () => {
    const pipeline = prepareExtraction({
      propose: async () => ({
        ok: false,
        failure: { reason: 'malformed', detail: 'no facts array' },
      }),
    });

    await pipeline.atomsFor(SOURCE);
    expect(pipeline.census().failed).toEqual({ provider: 0, malformed: 1 });
  });

  it('counts an atom the projection refused, so a silent loss stays visible', async () => {
    const pipeline = prepareExtraction({
      // One atom the turn attests and one it does not: the second cannot be placed, and a projection that
      // dropped it quietly would make the reader's evidence shorter for a reason no artifact records.
      propose: async () =>
        proposal('I have 1250 followers on Instagram.', 'My revenue forecast improved.'),
    });

    const atoms = await pipeline.atomsFor(SOURCE);
    expect(atoms).toHaveLength(1);
    expect(pipeline.census().refused).toEqual({ empty: 0, unattested: 1 });
  });

  it('counts a reply whose every atom was refused, and does not ask again', async () => {
    // The model answered and the projection placed nothing. That is a different fact from `all-withheld`
    // (the gates refused) and from a provider error (nothing was asked), and the turn still prints.
    let calls = 0;
    const pipeline = prepareExtraction({
      propose: async () => {
        calls += 1;
        return proposal('The quarterly revenue forecast improved.');
      },
    });

    expect(await pipeline.atomsFor(SOURCE)).toBeUndefined();
    expect(await pipeline.atomsFor(SOURCE)).toBeUndefined();

    expect(calls).toBe(1);
    expect(pipeline.census()).toMatchObject({
      atoms: 0,
      withoutAtoms: 1,
      refused: { empty: 0, unattested: 1 },
    });
  });

  it('never asks about a blank turn', async () => {
    let calls = 0;
    const pipeline = prepareExtraction({
      propose: async () => {
        calls += 1;
        return proposal('anything');
      },
    });

    expect(await pipeline.atomsFor('   ')).toBeUndefined();
    expect(calls).toBe(0);
    expect(pipeline.census().turns).toBe(0);
  });
});

describe('the reader is shown the atoms, and the turn identity is untouched', () => {
  it('joins the atoms and keeps every other field', async () => {
    const pipeline = prepareExtraction({
      propose: async () =>
        proposal('I have 1250 followers on Instagram.', 'Insights would help me.'),
    });

    const [rendered] = await pipeline.render([turn(SOURCE)]);
    expect(rendered?.content).toBe('I have 1250 followers on Instagram. Insights would help me.');
    expect(rendered?.id).toBe('t1');
    expect(rendered?.ordinal).toBe(0);
  });

  it('leaves the turn alone when there are no atoms', async () => {
    const pipeline = prepareExtraction({
      propose: async () => ({ ok: false, failure: { reason: 'empty', detail: 'no statements' } }),
    });

    const [rendered] = await pipeline.render([turn(SOURCE)]);
    expect(rendered?.content).toBe(SOURCE);
  });

  it('keeps the date and the role, and extracts only the sentence under them', async () => {
    const pipeline = prepareExtraction({
      propose: async () => proposal('I have 1250 followers on Instagram.'),
    });

    const [rendered] = await pipeline.render([
      turn(
        '[2023/06/01] user: I have got 1250 followers on Instagram now, so insights would help.',
      ),
    ]);
    expect(rendered?.content).toBe('[2023/06/01] user: I have 1250 followers on Instagram.');
  });
});

describe('the head rule is narrow on purpose', () => {
  it('extracts the sentence under a bracketed date, and leaves a sentence that merely starts with one', async () => {
    const pipeline = prepareExtraction({
      propose: async () => proposal('I moved to Berlin.'),
    });

    // No role word and no colon after `[Note]`, so there is no head to remove: the whole text is the body and
    // the atom replaces all of it. This is the assertion that discriminates -- a greedy splitter would have
    // kept `[Note] ` and printed the bracket as part of the evidence, which is a rendering the turn's author
    // never wrote.
    const [note] = await pipeline.render([turn('[Note] I moved to Berlin.')]);
    expect(note?.content).toBe('I moved to Berlin.');

    // …and the same proposer, on a real head, is answered by the atom alone with the head put back.
    const [dated] = await pipeline.render([turn('[2023/06/01] user: I moved to Berlin.')]);
    expect(dated?.content).toBe('[2023/06/01] user: I moved to Berlin.');
  });
});

describe('erasure reaches the memo by wording', () => {
  it('drops the entry, so a later question re-extracts rather than re-serves', async () => {
    let calls = 0;
    const pipeline = new ExtractionPipeline({
      propose: async () => {
        calls += 1;
        return proposal('I have 1250 followers on Instagram.');
      },
    });
    const dated = `[2023/06/01] user: ${SOURCE}`;

    // Through `render`, which is how the product reaches the memo: the key is the sentence, not the row.
    await pipeline.render([turn(dated)]);
    expect(pipeline.held([SOURCE])).toBe(1);

    // A caller knows the wording either as the product stored it or as the sentence alone, and must not
    // have to know which of the two the memo used.
    expect(pipeline.forget([dated])).toBe(1);
    expect(pipeline.held([SOURCE])).toBe(0);
    expect(pipeline.held([dated])).toBe(0);

    await pipeline.atomsFor(SOURCE);
    expect(calls).toBe(2);
  });
});
