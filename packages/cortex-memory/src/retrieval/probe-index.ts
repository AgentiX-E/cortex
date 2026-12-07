/**
 * Which retriever a probe builds, and what its reading is therefore a property of.
 *
 * ## The defect this repairs
 *
 * `bench/probe-multi-step.ts` built `new SearchIndex()` with no embedder. Its comment justified that:
 * *"the vector channel is the reader's tool to choose and adding one here would make the probe's
 * numbers a property of an embedder rather than of the mechanism."* The second half of the sentence is
 * true and it is the problem: **a probe without an embedder is a probe of a lexical retriever**, which
 * is not the arm. The shipped arm ranks on `self-index` -- `relevanceSignal` resolves to a lexical
 * channel **and** a vector channel -- so every probe reading published so far described a weaker
 * retriever than the one the number it was sizing belongs to. `118/121` recall is that retriever's
 * reading.
 *
 * The two channels are not a detail: `AUDIT-READER-AXIS-ATTRIBUTION.md` and `§236.119` both record the
 * vector channel as the thing that moved LoCoMo cat1 from 35.82% to 55.32%. A mechanism sized against a
 * lexer is a mechanism sized against the wrong thing.
 *
 * ## Why a plan rather than a boolean
 *
 * Because the reading has to say what produced it. `basis` is written into the probe's own output, so a
 * reader comparing a probe with an arm can see whether the comparison is between two retrievers or
 * one. A bare `lexicalOnly: boolean` would be forgotten by every consumer but the one that built the
 * index -- which is exactly how the note above survived for a dozen rounds.
 *
 * ## Why the channels are literals and not read from `REGISTERED_ARM`
 *
 * `REGISTERED_ARM` names `relevanceUnits` and the room sizes; the channels are decided by whether the
 * caller injected an embedder, which is a deployment property the arm table deliberately does not hold
 * (`relevanceSignal` is resolved at run time from an environment the artifact cannot see -- the
 * `identity` class in `registered-arm.ts`'s own vocabulary). So the default here states the arm's
 * *shape* -- both channels present -- and the caller supplies the embedder that makes it true. A
 * caller who supplies none gets the lexical plan by the `basis` it is given, not by a fallback that
 * pretends otherwise.
 */

/*
 * The plan's shape is written into the signature rather than named by an exported alias, for the reason
 * `aggregation/ceiling.ts` gives one function over: an alias whose only caller is this signature would add
 * a symbol nothing calls, and the export census is right to report it. The two type names it used to carry
 * were exactly that -- two new orphans on the first `census:check` after they were written.
 */

/**
 * The plan for a probe run.
 *
 * `lexicalOnly` is the caller's explicit opt-out -- the probe's cheap mode, and the mode every reading
 * before this file was taken in. It is kept because a lexical probe costs no embedding calls and is
 * still the right instrument for a question about the *loop*; it is named because a cheap reading must
 * not be mistaken for an expensive one.
 */
export function probeRetrievalPlan(lexicalOnly: boolean): {
  /**
   * The channels the index ranks on. `lexical` is always present; `vector` is what makes a reading the
   * arm's.
   */
  readonly channels: readonly ('lexical' | 'vector')[];
  /**
   * Which retriever the reading is about. `registered-arm` means both channels, the shape the shipped arm
   * ranks on; anything else is named for what it is.
   */
  readonly basis: 'registered-arm' | 'lexical-only-requested';
} {
  return lexicalOnly
    ? { channels: ['lexical'], basis: 'lexical-only-requested' }
    : { channels: ['lexical', 'vector'], basis: 'registered-arm' };
}
