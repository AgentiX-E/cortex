/**
 * The extraction path, through the composition root: what a customer actually assembles.
 *
 * ## Why the assertions are made on the prompt rather than on the pipeline
 *
 * The pipeline's own tests prove it can produce atoms; they cannot prove the atoms reach the reader. The gap
 * between the two is the one this repository has shipped three times (`readerByRoute`, the width options,
 * `readerSearch`): a capability the arm can dispatch and the composition root cannot reach. So every
 * assertion here reads the prompt the memory **handed the model**, through a stub reader, and the two that
 * matter most are opposites:
 *
 *   - with the option absent, the prompt is byte-identical to the one every published number was read
 *     under — the registered configuration is the absence of this key, and an option that moved a byte when
 *     absent would silently redefine the arm those numbers describe;
 *   - with the option present and the proposer **failing**, the prompt is byte-identical to that same
 *     prompt. A stage that cannot answer must leave the product exactly as it found it, and this is the
 *     assertion that would catch a fallback that printed an empty turn instead.
 */

import { describe, expect, it } from 'vitest';
import type { LLM, ProposedFact, ProposalResult } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import { assembleMemory } from '../assemble.js';
import type { ExtractionOptions } from '../extraction.js';

const NOW = 1_759_470_000_000;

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

describe('the registered arm, and the option absent from it', () => {
  it('reports no extraction census when nothing was assembled', async () => {
    const memory = assembleMemory({ llm: stub('reader'), now: NOW, storage: new SqliteStorage() });
    expect(memory.memory.extractionCensus()).toBeNull();
    expect(memory.extraction).toBeUndefined();
  });

  it('delivers the same prompt as the run without the option when the proposer fails', async () => {
    const plain = stub('plain');
    const withoutOption = assembleMemory({ llm: plain, now: NOW, storage: new SqliteStorage() });
    await withoutOption.memory.answer(QUESTION, [FIRST, SECOND]);

    const failing = stub('failing');
    const withFailure = assembleMemory({
      llm: failing,
      now: NOW,
      storage: new SqliteStorage(),
      extraction: {
        propose: async () => {
          throw new Error('socket hang up');
        },
      },
    });
    await withFailure.memory.answer(QUESTION, [FIRST, SECOND]);

    expect(failing.seen[0]).toBe(plain.seen[0]);
    expect(withFailure.memory.extractionCensus()).toMatchObject({
      calls: 2,
      atoms: 0,
      failed: { provider: 2, malformed: 0 },
    });
  });
});

describe('the shipped gates, when the caller names a model rather than a proposal', () => {
  it('asks the proposer with the proposer’s own prompt, and never with the reader’s', async () => {
    // This is the arm that makes the capability real for a deployment: an `LLM` and nothing else. It is also
    // the caller ledger row 37 was `blocked` on -- `buildProposerPrompt` reached from the composition root
    // rather than from a test.
    const reader = stub('reader');
    const prompts: string[] = [];
    const extractor: LLM = {
      complete: async () => 'unused',
      completeStructured: async <T>(prompt: string): Promise<T> => {
        prompts.push(prompt);
        return { facts: [{ text: 'I have 1250 followers on Instagram.' }] } as T;
      },
    };

    const assembled = assembleMemory({
      llm: reader,
      now: NOW,
      storage: new SqliteStorage(),
      extraction: { llm: extractor },
    });
    await assembled.memory.answer(QUESTION, [FIRST, SECOND]);

    expect(prompts).toHaveLength(2);
    // The version marker is the proposer's, and the prompt is fenced the way the proposer fences: a model
    // handed the reader's prompt instead would answer the question rather than split the sentence.
    expect(prompts[0]).toContain('triage-proposer/v4');
    expect(prompts[0]).toContain('<<<CORTEX_SENTENCE');
    expect(reader.seen[0]).not.toContain('triage-proposer/v4');
    // And the atoms reached the reader: the mechanism is not just a call that happened.
    expect(reader.seen[0]).toContain('I have 1250 followers on Instagram.');
  });
});

describe('the reader is shown the atoms', () => {
  it('prints them instead of the turns they were derived from', async () => {
    const reader = stub('atoms');
    const assembled = assembleMemory({
      llm: reader,
      now: NOW,
      storage: new SqliteStorage(),
      extraction: {
        propose: proposer('I have 1250 followers on Instagram.', 'Insights would help me.'),
      },
    });

    await assembled.memory.answer(QUESTION, [FIRST, SECOND]);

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
    expect(assembled.memory.extractionCensus()).toMatchObject({
      atoms: 3,
      verbatim: 0,
      refused: { empty: 0, unattested: 1 },
    });
    expect(assembled.memory.extractionCensus()?.verbatimShare).toBe(0);
  });

  it('spends one call per wording across two questions', async () => {
    let calls = 0;
    const assembled = assembleMemory({
      llm: stub('reader'),
      now: NOW,
      storage: new SqliteStorage(),
      extraction: {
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
      },
    });

    await assembled.memory.answer(QUESTION, [FIRST, SECOND]);
    const afterFirst = calls;
    await assembled.memory.answer(QUESTION, [FIRST, SECOND]);

    expect(calls).toBe(afterFirst);
    expect(assembled.memory.extractionCensus()?.cache.hits).toBeGreaterThan(0);
  });
});

describe('erasure reaches the atoms, which is the ninth surface', () => {
  it('answers `held: 0` after forgetting the wording it was derived from', async () => {
    const assembled = assembleMemory({
      llm: stub('reader'),
      now: NOW,
      storage: new SqliteStorage(),
      extraction: { propose: proposer('I have 1250 followers on Instagram.') },
    });
    await assembled.memory.answer(QUESTION, [FIRST, SECOND]);

    expect(assembled.extraction?.held([FIRST])).toBe(1);
    expect(assembled.extraction?.forget([FIRST])).toBe(1);
    expect(assembled.extraction?.held([FIRST])).toBe(0);
  });
});

/** The same question through a memory with no extraction, for the bill comparison. */
async function measure(question: string, context: string[]): Promise<number | undefined> {
  const reader = stub('plain');
  const memory = assembleMemory({ llm: reader, now: NOW, storage: new SqliteStorage() });
  await memory.memory.answer(question, context);
  return reader.seen[0]?.length;
}
