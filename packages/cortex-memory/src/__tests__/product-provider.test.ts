/**
 * The second adapter, tested through the entry point a user calls.
 *
 * The first test is the one that matters most: the arm this class assembles has to be the arm
 * `assembleMemory` gives a customer, or the row it prints in a competitor table describes a system nobody
 * ships. Every other test here is about a decision the adapter makes *around* that assembly — what `search`
 * means for a system with no retrieval endpoint, how a refusal reaches a judge, and what `reset` is allowed
 * to throw away.
 */

import type { LLM } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';
import { describe, expect, it } from 'vitest';

import { assembleMemory } from '../assemble.js';
import { ABSTAIN_TOKEN } from '../parse.js';
import { CortexProductProvider } from '../product-provider.js';
import type { ProviderSession } from '../provider.js';
import type { SearchIndexOptions } from '../retrieval/search-index.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 0, 1);

const SESSIONS: readonly ProviderSession[] = [
  {
    id: 's1',
    at: T0,
    turns: [
      { role: 'user', content: '[2023/02/15 (Wed) 03:14] user: I moved to Porto in January.' },
      { role: 'assistant', content: '[2023/02/15 (Wed) 03:15] assistant: Noted, Porto.' },
    ],
  },
  {
    id: 's2',
    at: T0 + 10 * DAY,
    turns: [{ role: 'user', content: '[2023/02/25 (Sat) 09:00] user: I have two cats.' }],
  },
];

/**
 * An LLM that answers every prompt with the same line and counts its calls.
 *
 * The count is load-bearing: `search` must not call it, and the embedding cache test needs to prove the
 * *embedder* was not called, which is a different counter.
 */
function countingLlm(reply = 'Answer: Porto'): LLM & { readonly calls: number } {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    complete: () => {
      calls += 1;
      return Promise.resolve(reply);
    },
    completeStructured: <T>() => {
      calls += 1;
      return Promise.resolve({} as T);
    },
  };
}

/** A deterministic embedder with a call counter, so "cached" is measurable rather than assumed. */
function countingEmbed(dimensions = 8) {
  let calls = 0;
  let texts = 0;
  const embed = (batch: string[]): Promise<readonly Float64Array[]> => {
    calls += 1;
    texts += batch.length;
    return Promise.resolve(
      batch.map((text) => {
        // Content-dependent so two different texts cannot accidentally share a cache entry.
        const vector = new Float64Array(dimensions);
        for (let at = 0; at < dimensions; at += 1) {
          vector[at] = ((text.length + at * 7) % 13) / 13;
        }
        return vector;
      }),
    );
  };
  return {
    embed,
    get calls() {
      return calls;
    },
    get texts() {
      return texts;
    },
  };
}

function providerOf(
  overrides: {
    readonly llm?: LLM;
    readonly embed?: (batch: string[]) => Promise<readonly Float64Array[]>;
    readonly store?: () => SqliteStorage;
    readonly usage?: () => {
      readonly calls: number;
      readonly promptTokens: number;
      readonly completionTokens: number;
    };
    readonly index?: Omit<SearchIndexOptions, 'embed' | 'store'>;
    readonly maxPromptChars?: number;
  } = {},
): CortexProductProvider {
  const embed = overrides.embed ?? countingEmbed().embed;
  return new CortexProductProvider({
    llm: overrides.llm ?? countingLlm(),
    now: T0 + 30 * DAY,
    embed,
    storage: overrides.store ?? (() => new SqliteStorage()),
    ...(overrides.usage === undefined ? {} : { usage: overrides.usage }),
    ...(overrides.index === undefined ? {} : { index: overrides.index }),
    ...(overrides.maxPromptChars === undefined ? {} : { maxPromptChars: overrides.maxPromptChars }),
  });
}

describe('CortexProductProvider: the assembled product as a provider', () => {
  it('assembles the arm a bare `assembleMemory` gives a user, not a second configuration', async () => {
    // Bytes, not fields: a field that never reached the reader is exactly the defect `registered-arm.test.ts`
    // exists for, and this adapter is the independent witness because it reaches the product through the
    // published entry point rather than through `CortexMemory`'s constructor.
    const llm = countingLlm();
    const embed = countingEmbed();
    const provider = new CortexProductProvider({
      llm,
      now: T0 + 30 * DAY,
      embed: embed.embed,
      storage: () => new SqliteStorage(),
    });
    await provider.ingest(SESSIONS);
    // `MR` is the route `askStored` takes, so this is the one capability under which the two assemblies must be
    // byte-identical: the adapter resolving a different route from the same question is a different comparison,
    // and `product-provider-route.test.ts` is where the six routes are asserted.
    await provider.answer('Where did I move?', { limit: 10, capability: 'MR' });
    const throughAdapter = provider.lastPromptText();

    // The role lookup the adapter derives from the sessions it was handed, spelled out here because a direct
    // caller has to derive it too: the provider carries a role as a field and the corpus holds text, so the
    // classifier is the one argument this comparison cannot omit without comparing two different arms.
    const roles = new Map<string, string | undefined>();
    for (const session of SESSIONS) {
      for (const turn of session.turns) roles.set(turn.content, turn.role);
    }
    const direct = assembleMemory({
      llm,
      now: T0 + 30 * DAY,
      storage: new SqliteStorage(),
      embed: embed.embed,
      roleOf: (text: string) => roles.get(text),
    });
    const contents = [
      { sessionId: 's1', ordinal: 0, text: SESSIONS[0]!.turns[0]!.content, at: T0 },
      { sessionId: 's1', ordinal: 1, text: SESSIONS[0]!.turns[1]!.content, at: T0 },
      { sessionId: 's2', ordinal: 0, text: SESSIONS[1]!.turns[0]!.content, at: T0 + 10 * DAY },
    ];
    await direct.memory.remember(contents);
    await direct.memory.askStored('Where did I move?');

    // One text, two assemblies. If the adapter ever grows an argument the manual does not document, this
    // fails at the byte where the two arms diverge rather than at a field nobody compared.
    expect(throughAdapter).not.toBeNull();
    expect(throughAdapter).toBe(direct.memory.lastPromptText());

    // And the counterfactual, which is the finding rather than a second assertion: without the classifier the
    // same call prints the assistant turn the adapter drops, so every comparison row this class published
    // before this round was the **unfiltered** arm while the 91.6% reading was taken filtered. The two arms
    // differ on one argument, and this is the byte where they differ.
    const blind = assembleMemory({
      llm,
      now: T0 + 30 * DAY,
      storage: new SqliteStorage(),
      embed: embed.embed,
    });
    await blind.memory.remember(contents);
    await blind.memory.askStored('Where did I move?');
    expect(blind.memory.lastPromptText()).not.toBe(throughAdapter);
    expect(blind.memory.lastPromptText()).toContain('Noted, Porto.');
    expect(throughAdapter).not.toContain('Noted, Porto.');
  });

  it('carries the filter’s reach through the adapter, so `IE` still sees the assistant turn', async () => {
    // The reach is `multi-session` and `temporal`, and this is the row a comparison table would get wrong: an
    // adapter that filtered every route would delete the evidence a `single-session-assistant` question asks
    // about — the `-30` on `IE` that §13.72 measured when the width spread to six routes, one mechanism over.
    const provider = providerOf();
    await provider.ingest(SESSIONS);
    await provider.answer('What did you note about Porto?', { limit: 10, capability: 'IE' });
    const prompt = provider.lastPromptText() ?? '';
    expect(prompt).toContain('I moved to Porto in January.');
    expect(prompt).toContain('Noted, Porto.');
  });

  it('keeps a turn whose text arrived under two roles, and does not pick one', async () => {
    // Two sessions can carry the same sentence from different speakers — a quote, a repetition, a fixture
    // reused — and then the text does not identify a role. The classifier's answer is `undefined`, which the
    // filter **keeps**: dropping it would let a turn it cannot attribute delete evidence, and the conservative
    // direction is the one that reads as a corpus rather than as a filter defect. First-wins would have dropped
    // it here, which is why the assistant turn is the one that arrives first.
    const AMBIGUOUS = 'I moved to Porto in January.';
    const provider = providerOf();
    await provider.ingest([
      { id: 'a1', at: T0, turns: [{ role: 'assistant', content: AMBIGUOUS }] },
      { id: 'a2', at: T0 + DAY, turns: [{ role: 'user', content: AMBIGUOUS }] },
      {
        id: 'a3',
        at: T0 + 2 * DAY,
        turns: [{ role: 'user', content: 'I have two cats.' }],
      },
    ]);
    await provider.answer('Where did I move?', { limit: 10, capability: 'MR' });
    // Kept, and kept twice: the ambiguity is recorded rather than resolved, so neither session loses the line.
    expect((provider.lastPromptText() ?? '').split(AMBIGUOUS).length - 1).toBe(2);
  });

  it('reports what the store holds, not what the call offered', async () => {
    const provider = providerOf();
    const first = await provider.ingest(SESSIONS);
    expect(first.sessions).toBe(2);
    expect(first.turns).toBe(3);
    expect(first.duplicates).toBe(0);

    // A harness in `global` mode replays an overlapping haystack once per question. The held count must not
    // move, or the corpus column describes the call count; what does move is `duplicates`, which is the
    // report saying this call added nothing. Asserting both keeps a silent double-append from passing as a
    // replay: the first number alone would be satisfied by a store that grew and reported the old size.
    const replay = await provider.ingest(SESSIONS);
    expect(replay.sessions).toBe(first.sessions);
    expect(replay.turns).toBe(first.turns);
    expect(replay.duplicates).toBe(3);
  });

  it('answers through the product, not through a copy of its routing', async () => {
    const llm = countingLlm('Answer: Porto');
    const provider = providerOf({ llm });
    await provider.ingest(SESSIONS);
    expect(await provider.answer('Where did I move?')).toBe('Porto');
    expect(llm.calls).toBeGreaterThan(0);
  });

  it('returns nothing from `search` and does not consult the model to do it', async () => {
    // The product has no retrieval endpoint a shared reader could consume. Returning [] is the claim; the
    // counter is what makes the claim checkable, because a `search` that ran the assembly's selection and
    // then discarded it would also return [].
    const llm = countingLlm();
    const provider = providerOf({ llm });
    await provider.ingest(SESSIONS);
    expect(await provider.search('Where did I move?', { limit: 10 })).toEqual([]);
    expect(llm.calls).toBe(0);
  });

  it('renders a refusal as the product’s own abstention token, not as silence', async () => {
    // No corpus, so the product declines before calling the model — the first line of `memory.ts`'s header.
    // An empty string would be ambiguous to the judge's abstention template between "declined" and "returned
    // nothing", and the product already has a token that means the former.
    const llm = countingLlm();
    const provider = providerOf({ llm });
    expect(await provider.answer('Where did I move?')).toBe(ABSTAIN_TOKEN);
    expect(llm.calls).toBe(0);
  });

  it('renders a refusal on the preference route as the abstention token, not as null', async () => {
    // The sixth route had the same `?? ABSTAIN_TOKEN` as the other five and no test that reached its right
    // side, so the branch read as covered while a preference question over an empty corpus returned `null`
    // to a caller that types the answer as a string. An empty corpus is the reachable case rather than a
    // contrived one: the preference contract declines when it has nothing to recommend from, and this is
    // the route where that arrives as `undefined` rather than as a written token.
    const provider = providerOf();
    expect(
      await provider.answer('Which do you recommend?', {
        limit: 10,
        questionType: 'single-session-preference',
      }),
    ).toBe(ABSTAIN_TOKEN);
  });

  it('forgets the corpus on reset and keeps the embedder', async () => {
    const embed = countingEmbed();
    const provider = providerOf({ embed: embed.embed });
    await provider.ingest(SESSIONS);
    // The index embeds a text when a question needs it, not when the turn is stored, so the first question
    // is what makes the embedding cost visible at all. A test that read the counter after `ingest` would be
    // asserting against zero and would pass for a product that never embedded.
    await provider.answer('Where did I move?');
    const afterFirst = embed.texts;
    expect(afterFirst).toBeGreaterThan(0);

    await provider.reset();
    const second = await provider.ingest(SESSIONS);
    await provider.answer('Where did I move?');
    // The corpus is the question's; the embedding cache is the run's. A fresh cache per question would
    // multiply the embedding bill by the question count and would be a different arm than the registered one.
    expect(second.sessions).toBe(2);
    expect(embed.texts).toBe(afterFirst);
  });

  it('starts a reset question with no evidence, so one question cannot answer from another', async () => {
    const provider = providerOf();
    await provider.ingest(SESSIONS);
    await provider.reset();
    expect(await provider.answer('Where did I move?')).toBe(ABSTAIN_TOKEN);
  });
  /**
   * Four sessions of one turn each, long enough that a 760-character room holds exactly one of them.
   *
   * `travel` appears in three of the four and `albatross` in one, which is the whole of the experiment: a
   * flat count prefers the turn that repeats the common term, and an inverse-document-frequency weight
   * prefers the turn that carries the rare one. Same corpus, same room, one option apart.
   */
  const FILLER =
    'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore';
  const WEIGHTED_SESSIONS: readonly ProviderSession[] = [
    {
      id: 'w1',
      at: T0,
      turns: [
        {
          role: 'user',
          content: `[2023/02/15 (Wed) 03:14] user: travel travel ${FILLER} ${FILLER}`,
        },
      ],
    },
    {
      id: 'w2',
      at: T0,
      turns: [
        {
          role: 'user',
          content: `[2023/02/15 (Wed) 03:15] user: travel travel ${FILLER} ${FILLER}`,
        },
      ],
    },
    {
      id: 'w3',
      at: T0,
      turns: [
        {
          role: 'user',
          content: `[2023/02/15 (Wed) 03:16] user: travel travel ${FILLER} ${FILLER}`,
        },
      ],
    },
    {
      id: 'w4',
      at: T0,
      turns: [
        { role: 'user', content: `[2023/02/15 (Wed) 03:17] user: albatross ${FILLER} ${FILLER}` },
      ],
    },
  ];

  /** The terms the delivered evidence opens with, in delivery order. */
  function deliveredTerms(prompt: string): string {
    const tail = prompt.slice(prompt.indexOf('EVIDENCE:'));
    // The head is `[stamp] user: ` under the unsourced rendering and `[stamp] ` under the compact one
    // (§13.384, the shipped default), which withholds a uniform role label -- so the term is read after
    // either separator rather than after the label the standard renderer prints.
    return [...tail.matchAll(/(?:user: |\] )(travel|albatross)/g)]
      .map((match) => match[1])
      .join(',');
  }

  it('carries the caller’s retrieval knobs, so a term-weighted index reaches an installed arm', async () => {
    // The seam this closes is not a convenience. `SearchIndexOptions` has priced term weighting since
    // `idf` landed, and the only configuration that could reach it was the arm's own bench — a product
    // assembled by `assembleMemory` had no way to ask for it, so an installed deployment ran `flat` while
    // the reading that justified the option was taken on a different assembly. A knob the product cannot
    // reach is a measurement the product does not have.
    const delivered = async (
      index: Omit<SearchIndexOptions, 'embed' | 'store'>,
    ): Promise<string> => {
      const provider = providerOf({ index, maxPromptChars: 760 });
      await provider.ingest(WEIGHTED_SESSIONS);
      await provider.answer('albatross travel', { limit: 10, capability: 'IE' });
      return deliveredTerms(provider.lastPromptText() ?? '');
    };

    // Lexical only, because the embedder in this file encodes text length: with both channels open the
    // vector score is identical for turns of identical length and the term weighting is diluted to
    // invisibility. That is not a limitation of the test — it is the finding, and it is why `idf` is a
    // lever for a deployment without an embedder rather than for the registered arm.
    expect(await delivered({ channels: ['lexical'], lexicalWeighting: 'flat' })).toBe('travel');
    expect(await delivered({ channels: ['lexical'], lexicalWeighting: 'idf' })).toBe('albatross');
    // The shipped default for an index with no vector channel is `bm25`: the same option absent resolves
    // to it, so the two spellings produce the same delivery.
    expect(await delivered({ channels: ['lexical'] })).toBe(
      await delivered({ channels: ['lexical'], lexicalWeighting: 'bm25' }),
    );
  });

  it('delivers the same prompt `assembleMemory` does when it carries those knobs', async () => {
    // The first test in this file holds the adapter to a bare assembly. This one holds it to the assembly
    // it was asked for: two literals would be two chances for one of them to drop a field, which is this
    // package's most repeated defect, so the adapter is compared against the entry point it delegates to
    // rather than against a second copy of its own wiring.
    const index = { channels: ['lexical'], lexicalWeighting: 'idf' } as const;
    const provider = providerOf({
      index: { channels: ['lexical'], lexicalWeighting: 'idf' },
      maxPromptChars: 760,
    });
    await provider.ingest(WEIGHTED_SESSIONS);
    await provider.answer('albatross travel', { limit: 10, capability: 'IE' });
    const throughAdapter = provider.lastPromptText();

    const direct = assembleMemory({
      llm: countingLlm(),
      now: T0 + 30 * DAY,
      storage: new SqliteStorage(),
      embed: countingEmbed().embed,
      index: { ...index },
      maxPromptChars: 760,
    });
    const contents = WEIGHTED_SESSIONS.flatMap((session) =>
      session.turns.map((turn, ordinal) => ({
        sessionId: session.id,
        ordinal,
        text: turn.content,
        at: session.at,
      })),
    );
    await direct.memory.remember(contents);
    await direct.memory.answer(
      'albatross travel',
      contents.map((row) => row.text),
    );

    expect(throughAdapter).not.toBeNull();
    expect(throughAdapter).toBe(direct.memory.lastPromptText());
  });

  it('reports the spend its caller metered, and leaves it unreported when nobody did', async () => {
    // `usage` absent is the artifact's "not measured", which is a different statement from a cost of zero: a
    // row whose bill is unknown and a row that cost nothing must not print the same thing. The product package
    // owns no provider, so the counter can only come from the caller -- here, a test that pretends to be the
    // metering proxy.
    expect(providerOf().usage).toBeUndefined();

    const meter = { calls: 0, promptTokens: 0, completionTokens: 0 };
    const measured = providerOf({ usage: () => ({ ...meter }) });
    meter.calls = 3;
    meter.promptTokens = 1_204;
    meter.completionTokens = 51;
    // Read at the end, not captured at construction: a snapshot would report the corpus build and none of the
    // answers, which is the direction that makes an arm look cheap.
    expect(measured.usage).toEqual({ calls: 3, promptTokens: 1_204, completionTokens: 51 });
  });
});
