/**
 * The extraction path, at the seam that still exists: `CortexMemory`'s constructor.
 *
 * ## Why these tests moved off the composition root
 *
 * This file used to construct the mechanism through `assembleMemory({ extraction })`, and it asserted that
 * the option reached the prompt. The registration read the mechanism and refuted it: `48704774588` scored
 * **80.00% against a 95.00% control** on `IE` (−22.5 questions, exact McNemar p = 1.1e-4) while halving the
 * prompt. §4 of `docs/PREREGISTRATION-EXTRACTION.md` says what happens then -- the option is **removed**
 * rather than defaulted off -- and `assemble.ts` no longer has the key.
 *
 * The mechanism itself is not deleted, so neither are the properties it has to have. It is what the
 * instrument dispatches (`bench/run-ablation.ts` builds the pipeline and hands it to `CortexMemory`
 * directly), and the two guards this file holds are about `memory.ts`'s ordering rather than about the
 * root: the reach must be the prompt, and the evidence set must be still. Testing them one layer down is
 * more precise, not less -- the composition root was only ever a convenience for obtaining the pipeline.
 *
 * ## What the assertions read
 *
 * Every one reads the prompt the memory **handed the model**, through a stub reader. A pipeline test can
 * prove atoms exist; only the prompt can prove they reached the reader, and the gap between those two is
 * the defect class this repository has shipped three times (`readerByRoute`, the width options,
 * `readerSearch`).
 */

import { describe, expect, it } from 'vitest';
import type { LLM, ProposedFact, ProposalResult } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import { assembleMemory } from '../assemble.js';
import { prepareExtraction, type ExtractionOptions } from '../extraction.js';
import { CortexMemory } from '../memory.js';
import type { CortexMemoryOptions } from '../types.js';

const NOW = 1_759_470_000_000;

const OPEN_GATE = { threshold: 0, retrievalThreshold: 0, sessionBudget: Number.POSITIVE_INFINITY };

const FIRST = 'I have got 1250 followers on Instagram now, so insights would help.';
const SECOND = 'My follower count on Instagram is 1300 as of this week.';
const QUESTION = 'How many followers do I have on Instagram now?';

function stub(name: string): LLM & { readonly seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    complete: async (prompt: string) => {
      seen.push(prompt);
      return name;
    },
    completeStructured: async () => {
      throw new Error('unused by this package');
    },
  };
}

/** A memory built the way a deployment with a pipeline of its own builds one. */
function memory(llm: LLM, options: Partial<CortexMemoryOptions> = {}): CortexMemory {
  return new CortexMemory({ now: NOW, gate: OPEN_GATE, llm, ...options });
}

function fact(text: string): ProposedFact {
  return { text, redactions: [], droppedRedactions: 0, rule: null };
}

/** A proposer that answers every sentence with these atoms, whatever it was asked. */
function proposer(...texts: string[]): ExtractionOptions['propose'] {
  return async (): Promise<ProposalResult> => ({
    ok: true,
    proposal: {
      facts: texts.map(fact),
      withheld: [],
      promptVersion: 'triage-proposer/v4',
      model: null,
      provider: null,
      candidates: texts.length,
    },
  });
}

describe('the composition root, which no longer offers the mechanism', () => {
  it('reports no census, because it builds no pipeline', async () => {
    const built = assembleMemory({ llm: stub('reader'), now: NOW, storage: new SqliteStorage() });
    expect(built.memory.extractionCensus()).toBeNull();
  });

  it('ignores the key when a stale dispatch still passes it', async () => {
    // The type-level half of this is the `@ts-expect-error` below; this is the runtime half, and it is the
    // one that matters for a run. A dispatcher that still sets `CORTEX_MEMORY_AB=extraction` would otherwise
    // produce a control arm twice while the artifact claimed a pair -- so the root has to be *incapable* of
    // reaching the mechanism, not merely discouraged from it.
    const reader = stub('reader');
    const built = assembleMemory({
      llm: reader,
      now: NOW,
      storage: new SqliteStorage(),
      // @ts-expect-error -- withdrawn by PREREGISTRATION-EXTRACTION.md §4: the key is not on
      // `AssembleOptions`, and an unused expectation fails the typecheck, which is the guard that the
      // option cannot come back without a new registration.
      extraction: { propose: proposer('I have 1250 followers on Instagram.') },
    });
    await built.memory.answer(QUESTION, [FIRST, SECOND]);

    expect(built.memory.extractionCensus()).toBeNull();
    expect(reader.seen[0]).toContain('so insights would help.');
  });
});

describe('the class accepts pipeline options and builds one pipeline itself', () => {
  it('constructs via prepareExtraction from ExtractionOptions and reaches the prompt', async () => {
    const reader = stub('reader');
    const withOptions = memory(reader, {
      extraction: { propose: proposer('1250 followers on Instagram') },
    });
    await withOptions.answer(QUESTION, [FIRST, SECOND]);

    expect(reader.seen).toHaveLength(1);
    expect(reader.seen[0]).toContain('1250 followers on Instagram');
    expect(withOptions.extractionCensus()).toMatchObject({
      turns: 2,
      calls: 2,
      atoms: 2,
    });
  });
});

describe('a stage that cannot answer leaves the memory as it found it', () => {
  it('delivers the same prompt as the run without a pipeline when the proposer fails', async () => {
    const plain = stub('plain');
    const withoutPipeline = memory(plain);
    await withoutPipeline.answer(QUESTION, [FIRST, SECOND]);

    const failing = stub('failing');
    const withFailure = memory(failing, {
      extraction: prepareExtraction({
        propose: async () => {
          throw new Error('socket hang up');
        },
      }),
    });
    await withFailure.answer(QUESTION, [FIRST, SECOND]);

    expect(failing.seen[0]).toBe(plain.seen[0]);
    expect(withFailure.extractionCensus()).toMatchObject({
      calls: 2,
      atoms: 0,
      failed: { provider: 2, malformed: 0 },
    });
  });
});

describe('the reader is shown the atoms', () => {
  it('prints them instead of the turns they were derived from', async () => {
    const reader = stub('atoms');
    const built = memory(reader, {
      extraction: prepareExtraction({
        propose: proposer('I have 1250 followers on Instagram.', 'Insights would help me.'),
      }),
    });

    await built.answer(QUESTION, [FIRST, SECOND]);

    const prompt = reader.seen[0] ?? '';
    expect(prompt).toContain('I have 1250 followers on Instagram.');
    expect(prompt).toContain('Insights would help me.');
    // The turn's own wording is gone from the evidence: that is the mechanism, not a side effect.
    expect(prompt).not.toContain('so insights would help.');
    // And the atoms cost less than the turns they replaced, which is the bill the registration prices.
    expect(prompt.length).toBeLessThan(
      (await measure(QUESTION, [FIRST, SECOND])) ?? Number.POSITIVE_INFINITY,
    );
    // Three, not four: the second turn does not attest "insights", so that atom is refused rather than
    // placed at an invented offset -- and the refusal is counted, which is the difference between a
    // mechanism that dropped it and one that never saw it.
    expect(built.extractionCensus()).toMatchObject({
      atoms: 3,
      verbatim: 0,
      refused: { empty: 0, unattested: 1 },
    });
    expect(built.extractionCensus()?.verbatimShare).toBe(0);
  });

  it('spends one call per wording across two questions', async () => {
    let calls = 0;
    const built = memory(stub('reader'), {
      extraction: prepareExtraction({
        propose: async (text: string) => {
          calls += 1;
          return {
            ok: true,
            proposal: {
              facts: text.includes('follower') ? [fact('I have 1250 followers on Instagram.')] : [],
              withheld: [],
              promptVersion: 'triage-proposer/v4',
              model: null,
              provider: null,
              candidates: 1,
            },
          } satisfies ProposalResult;
        },
      }),
    });

    await built.answer(QUESTION, [FIRST, SECOND]);
    const afterFirst = calls;
    await built.answer(QUESTION, [FIRST, SECOND]);

    expect(calls).toBe(afterFirst);
    expect(built.extractionCensus()?.cache.hits).toBeGreaterThan(0);
  });
});

describe('the reach is the prompt, not the route', () => {
  /**
   * The defect this measures, and why it is the expensive one.
   *
   * `DESIGN-EXTRACTION-PATH.md` §2 moved the call from ingest to render so the bill would be
   * "proportional to what is printed" rather than to the corpus. The implementation asked the proposer
   * about every turn the **route admits**, before the width decides which turns fit -- so on LongMemEval-S,
   * where a haystack is hundreds of turns and the registered arm prints tens of them, the bill was
   * proportional to the haystack after all.
   *
   * `48575420551` priced it: 48,928 calls, 49.97M prompt tokens, and a 94.78 CNY balance emptied at
   * question 100 of 150 in the **first** of eight passes. The registration budgeted 15-22 CNY for all
   * eight. So this is not a slowdown; it is the arm spending the corpus's bill on the prompt's evidence.
   *
   * The assertion is on the delivered prompt rather than on the census, because the census can only be
   * compared to itself: the count that matters is *how many turns the reader was shown*, and the only
   * place that number exists is the text handed to the reader.
   */
  it('asks the proposer about the turns the reader is shown, and about no others', async () => {
    const asked: string[] = [];
    const reader = stub('reach');
    // 120 turns of 600 characters against a 48,000-character room: the builder cannot carry them all, and
    // the difference between "carried" and "admitted" is the whole width of this defect.
    const turns = Array.from(
      { length: 120 },
      (_, index) => `Entry ${index}: ${`detail-${index} `.repeat(60)}`,
    );

    const built = memory(reader, {
      extraction: prepareExtraction({
        propose: async (text: string): Promise<ProposalResult> => {
          asked.push(text);
          // No atoms, so every turn prints as it was written: the reach is measured without the
          // substitution moving which turns fit.
          return {
            ok: true,
            proposal: {
              facts: [],
              withheld: [],
              promptVersion: 'triage-proposer/v4',
              model: null,
              provider: null,
              candidates: 0,
            },
          };
        },
      }),
    });

    await built.answer('What did entry seven say?', turns);

    const prompt = reader.seen[0] ?? '';
    const printed = turns.filter((turn) => prompt.includes(turn));
    // The premise of the test: the room binds, so the two sets differ. Without this the assertion below
    // would pass on a build with no width at all.
    expect(printed.length).toBeGreaterThan(0);
    expect(printed.length).toBeLessThan(turns.length);
    expect(asked).toHaveLength(printed.length);
  });

  it('holds the evidence set still, so the only thing that moves is the text', async () => {
    // The second half of the same defect, and the one that would have made the reading uninterpretable
    // even if it had been affordable: extracting before the width shortens every turn, which lets the
    // budget carry *more* turns, so the treatment changed the evidence **and** its rendering. The
    // registration prices a rendering ("the renderer prints the atoms instead"), so the set has to be the
    // one the control prints.
    const turns = Array.from(
      { length: 120 },
      (_, index) => `Entry ${index}: ${`detail-${index} `.repeat(60)}`,
    );
    const plain = stub('plain');
    const control = memory(plain);
    await control.answer('What did entry seven say?', turns);
    const controlPrompt = plain.seen[0] ?? '';

    const treated = stub('treated');
    const built = memory(treated, {
      extraction: prepareExtraction({
        // One atom per sentence, shorter than the sentence, so every extracted turn shrinks.
        propose: async (text: string): Promise<ProposalResult> => ({
          ok: true,
          proposal: {
            facts: [fact(`${text.slice(0, 12)}.`)],
            withheld: [],
            promptVersion: 'triage-proposer/v4',
            model: null,
            provider: null,
            candidates: 1,
          },
        }),
      }),
    });
    await built.answer('What did entry seven say?', turns);

    const prompt = treated.seen[0] ?? '';
    const carriedByControl = turns.filter((turn) => controlPrompt.includes(turn)).length;
    // The atom's twelve-character prefix is what a carried turn leaves behind, so counting those counts
    // the set the treatment printed.
    const carriedByTreatment = turns.filter((turn) => prompt.includes(turn.slice(0, 12))).length;
    expect(carriedByTreatment).toBe(carriedByControl);
  });
});

describe('erasure reaches the atoms, which is the ninth surface', () => {
  it('answers `held: 0` after forgetting the wording it was derived from', async () => {
    const pipeline = prepareExtraction({
      propose: proposer('I have 1250 followers on Instagram.'),
    });
    const built = memory(stub('reader'), { extraction: pipeline });
    await built.answer(QUESTION, [FIRST, SECOND]);

    expect(pipeline.held([FIRST])).toBe(1);
    expect(pipeline.forget([FIRST])).toBe(1);
    expect(pipeline.held([FIRST])).toBe(0);
  });
});

/** The same question through a memory with no pipeline, for the bill comparison. */
async function measure(question: string, context: string[]): Promise<number | undefined> {
  const reader = stub('plain');
  const built = memory(reader);
  await built.answer(question, context);
  return reader.seen[0]?.length;
}

describe('entity retention: the quantity a verbatim share cannot see', () => {
  /**
   * The exhibit, from the registration's own reading.
   *
   * `51a45a95` asks where a $5 coupon on coffee creamer was redeemed. The evidence says `Target sends
   * exclusive coupons ... to Target's email subscribers`, and the arm answered **"in my email inbox"** --
   * the act survived the rewrite and the store did not. `D1` read 7.1% beside that, because an atom that
   * paraphrases is as far from a slice as it is from the turn. This is the reading that counts the name.
   */
  it('counts a name the atoms dropped, and reads zero rather than one', async () => {
    const built = memory(stub('reader'), {
      extraction: prepareExtraction({
        propose: proposer('Coupons and promotions are sent to email subscribers.'),
      }),
    });

    await built.answer('Where did I redeem a $5 coupon on coffee creamer?', [
      'Target sends exclusive coupons and promotions to Target’s email subscribers.',
    ]);

    expect(built.extractionCensus()?.entityRetention).toEqual({
      tokens: 1,
      retained: 0,
      share: 0,
    });
  });

  it('counts a name the atoms kept', async () => {
    const built = memory(stub('reader'), {
      extraction: prepareExtraction({
        propose: proposer('Target sends exclusive coupons to email subscribers.'),
      }),
    });

    await built.answer('Where did I redeem a $5 coupon on coffee creamer?', [
      'Target sends exclusive coupons and promotions to Target’s email subscribers.',
    ]);

    expect(built.extractionCensus()?.entityRetention).toEqual({ tokens: 1, retained: 1, share: 1 });
  });

  it('does not count a capital that is only grammar', async () => {
    // The conservatism, stated as a test: `Thank` opens the sentence and `My` is a pronoun, so a turn whose
    // only capitals are positional contributes no tokens -- and `share` is `null` rather than `1`, because a
    // pipeline that replaced no name-bearing sentence has no opinion about retention.
    const built = memory(stub('reader'), {
      extraction: prepareExtraction({
        propose: proposer('Thanks for telling me about the new schedule.'),
      }),
    });

    await built.answer('What did I say?', [
      'Thank you for the update. My schedule changed for the better.',
    ]);

    expect(built.extractionCensus()?.entityRetention).toEqual({
      tokens: 0,
      retained: 0,
      share: null,
    });
  });

  it('treats a sentence-opening capital as grammar even when the word could be a name', async () => {
    // This separates the two rules that keep a capital out: the closed function-word list catches `Thank` and
    // `My`, and only the sentence-initial rule catches `Hope` -- a word that is a name and also an ordinary
    // way to open a sentence. Without this case the recogniser could lose the positional rule and every test
    // would still pass, because the word list would be covering for it.
    const built = memory(stub('reader'), {
      extraction: prepareExtraction({ propose: proposer('You feel better soon.') }),
    });

    await built.answer('What did I say?', ['Hope you feel better soon.']);

    expect(built.extractionCensus()?.entityRetention).toEqual({
      tokens: 0,
      retained: 0,
      share: null,
    });
  });

  it('counts a numeral, and notices when a rewrite rounds it', async () => {
    const built = memory(stub('reader'), {
      extraction: prepareExtraction({
        propose: proposer('I paid about 1200 dollars for the tickets.'),
      }),
    });

    await built.answer('How much did the tickets cost?', [
      'I paid 1250 dollars for the tickets last week.',
    ]);

    const retention = built.extractionCensus()?.entityRetention;
    // `1250` is the number the question asks for; the atom's `1200` is not it.
    expect(retention).toMatchObject({ tokens: 1, retained: 0, share: 0 });
  });
});
