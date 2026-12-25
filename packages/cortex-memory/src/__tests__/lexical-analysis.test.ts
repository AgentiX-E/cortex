/**
 * What two words are compared **as**, and why the answer is an option rather than a default.
 *
 * ## The measurement that is not a transfer
 *
 * `cortex-eval`'s BEIR arm priced an English analysis (Porter plus a 33-word stop list) at **+1.1 points of
 * nDCG@10 over six datasets**, and at the anchor's own constants that arm sits 3.41 points below a plain BM25
 * (`docs/MEASURE-LEXICAL-FLOOR.md`). That is a reading about **documents ranked against queries** by a scorer
 * that sums term frequencies.
 *
 * The channel under these tests is a different measurement with the same vocabulary: coverage of the
 * question's distinct terms over one turn, fused by rank with a vector channel. Nothing says a conflation that
 * helps a two-hundred-token argument find another one helps a question find the turn that answers it. It can
 * hurt in a way that is specific to coverage: every matched key earns full credit, so a stem that merges two
 * unrelated words **manufactures** a match, which is the failure mode `S14` documented from the other side
 * (distractors winning on generic words).
 *
 * So the axis exists to be measured, and the default is the value every archived artifact was produced under.
 * The tests below therefore assert three things a reader of the option needs and no more: that the default is
 * the old arithmetic exactly, that the analysis moves the postings as well as the scores, and that its known
 * hazards -- one merge too many, one irregular pair left unfolded -- are facts this option carries rather than
 * bugs it will be blamed for later.
 */
import { describe, expect, it } from 'vitest';

import { analyseEnglish } from '@agentix-e/cortex-core';

import { contentTerms, contentTokens, lexicalRelevance } from '../relevance.js';
import { SearchIndex, assertLexicalAnalysis } from '../retrieval/search-index.js';

/**
 * One question, one gold turn, and one distractor that names nothing it asked about.
 *
 * The question says `bike` and the gold says `bikes`, which is the smallest honest instance of the thing
 * stemming is for: one word, two forms, no synonymy involved. The distractor repeats the question's function
 * words so that a test cannot pass by accident on a corpus where everything matches.
 */
const CORPUS: readonly string[] = [
  'I keep two bikes in the garage and ride them to work on dry days.',
  'It depends how many you own and how many you plan to buy.',
  'The forecast says rain on Saturday, so bring a jacket.',
];
const QUESTION = 'bike maintenance';
const GOLD = 0;

describe('the key the channel matches on', () => {
  it('leaves the surface word alone by default, so no archived reading moves', () => {
    expect(contentTerms('Two bikes and studies')).toEqual(['two', 'bikes', 'studies']);
    // The offsets are the second half of that promise: a window placed by a different tokeniser would cut a
    // turn at a boundary the ranker never chose.
    expect(contentTokens('Two bikes', 'none')).toEqual([
      { term: 'two', at: 0 },
      { term: 'bikes', at: 4 },
    ]);
  });

  it('conflates the regular inflections of one word', () => {
    expect(contentTerms('bikes bike biking', 'english')).toEqual(['bike', 'bike', 'bike']);
  });

  it('keeps the offset of the surface word rather than of the stem', () => {
    // `studies` stems to `studi`, which is a prefix; `bought` stems to `bought` and `bikes` to `bike`, so the
    // pair below has one token whose stem is not the word. The offset has to be the surface one either way,
    // because the excerpt rule slices the original characters at it.
    expect(contentTokens('Studies of bought bikes', 'english')).toEqual([
      { term: 'studi', at: 0 },
      { term: 'bought', at: 11 },
      { term: 'bike', at: 18 },
    ]);
    expect('Studies of bought bikes'.slice(18, 23)).toBe('bikes');
  });

  it('counts one question word once when both of its forms are asked', () => {
    // The coverage denominator is the count of distinct question **keys**. A question naming both forms asks
    // one thing; counting them separately would dilute every match by a distinction the analysis just removed.
    expect(lexicalRelevance('bike bikes', 'a bike', undefined, 'english')).toBe(
      lexicalRelevance('bike', 'a bike', undefined, 'english'),
    );
    // Not "close to": under surface keys the two spellings are two question terms, so asking both is a
    // different question from asking one, and the scores say so at 0.425 against 1.
    expect(lexicalRelevance('bike bikes', 'a bike')).not.toBe(lexicalRelevance('bike', 'a bike'));
  });

  it('merges two unrelated words, which is the hazard the axis is priced against', () => {
    // Porter folds `university` and `universe` onto `univers`. Nothing in a pair of strings can tell that
    // apart, and coverage pays full credit for the false match — which is why the analysis is an option rather
    // than a default.
    expect(lexicalRelevance('university', 'the universe is expanding')).toBe(0);
    expect(lexicalRelevance('university', 'the universe is expanding', undefined, 'english')).toBe(
      1,
    );
  });

  it('drops a word its own stop list removes, even when this module keeps it as a content word', () => {
    // The English analyzer's 33-word list contains `not`, `no` and `such`; this module's surface list
    // does not. Under `none` all three are content terms, under `english` `analyseEnglish` returns an
    // empty stem list, so the token is dropped rather than pushing an empty key. This is the branch a
    // coverage run showed unreached: no corpus word exercised the empty-stem path.
    expect(contentTerms('not no such bike')).toEqual(['not', 'no', 'such', 'bike']);
    expect(contentTerms('not no such bike', 'english')).toEqual(['bike']);
    expect(contentTokens('not no such bike', 'english')).toEqual([{ term: 'bike', at: 12 }]);
    expect(lexicalRelevance('not', 'not there', undefined, 'none')).toBeGreaterThan(0);
    expect(lexicalRelevance('not', 'not there', undefined, 'english')).toBe(0);
  });

  it('applies the analysis exactly once, which is why the match survives the merge above', () => {
    // Stemming is not idempotent: `univers` stems again to `univ`. A second application would therefore break
    // the very match the previous test pins, so `1` here is the assertion that each side is keyed once.
    expect(analyseEnglish('universe')[0]).toBe('univers');
    expect(analyseEnglish('univers')[0]).toBe('univ');
    expect(lexicalRelevance('universe', 'a university degree', undefined, 'english')).toBe(1);
  });

  it('leaves an irregular pair unfolded, which is a limit rather than a defect', () => {
    // `paid` and `pay` are two words to this analysis (`pay` stems to `pai`). Tense is not morphology the
    // rules reach, and a test that expected otherwise would be pinning a promise the mechanism does not make.
    expect(lexicalRelevance('pay', 'I paid for it', undefined, 'english')).toBe(0);
  });

  it('reads the stop list on the surface word, not on its stem', () => {
    // `doing` is not in this module's list and `do` is. Reading the list after stemming would drop a word
    // nobody wrote; reading it before keeps the token and lets it key to `do`.
    expect(contentTerms('doing chores', 'english')).toEqual(['do', 'chore']);
    expect(contentTerms('the bike', 'english')).toEqual(['bike']);
  });
});

describe('the index matches on the key it ranks by', () => {
  it('never sees the gold turn as a candidate under the default analysis', async () => {
    const index = new SearchIndex({ channels: ['lexical'] });
    index.add(CORPUS);

    const hits = await index.search(QUESTION, CORPUS.length);
    // Not "ranked low": the question asks `bike`, the turn says `bikes`, and the postings are keyed by surface
    // word, so the turn is not in the candidate set at all. This is the shape the option changes.
    expect(hits.map((hit) => hit.turn)).not.toContain(GOLD);
  });

  it('finds it and ranks it first when the analysis names the merge', async () => {
    const index = new SearchIndex({
      channels: ['lexical'],
      lexicalWeighting: 'flat',
      lexicalAnalysis: 'english',
    });
    index.add(CORPUS);

    const hits = await index.search(QUESTION, CORPUS.length);
    expect(hits[0]?.turn).toBe(GOLD);
    // The score beside the order is the channel's own, computed through the same analysis: a run that ranked
    // by one key and reported by another would publish a number that does not explain its order.
    expect(hits[0]?.score).toBe(lexicalRelevance(QUESTION, CORPUS[GOLD]!, undefined, 'english'));
  });

  it('shrinks the postings, because the key is also the posting key', () => {
    // One word in three forms. A corpus like the one above cannot show this: it carries no variant twice, so
    // its postings are the same size under either analysis and the assertion would be vacuous.
    const corpus = ['I own a bike.', 'I own two bikes.', 'I am biking.'];
    const surface = new SearchIndex({ channels: ['lexical'] });
    surface.add(corpus);
    const analysed = new SearchIndex({ channels: ['lexical'], lexicalAnalysis: 'english' });
    analysed.add(corpus);

    // `own`/`owned`/`owning` and `buy`/`buying` would be separate postings under surface keys. A census that
    // agreed before the search proves the option reached `add()` and not only the scorer.
    expect(analysed.census().terms).toBeLessThan(surface.census().terms);
  });

  it('produces the same order and the same scores when the option is absent', async () => {
    const implicit = new SearchIndex({ channels: ['lexical'] });
    const explicit = new SearchIndex({ channels: ['lexical'], lexicalAnalysis: 'none' });
    implicit.add(CORPUS);
    explicit.add(CORPUS);

    const a = await implicit.search(QUESTION, CORPUS.length);
    const b = await explicit.search(QUESTION, CORPUS.length);
    expect(a).toEqual(b);
  });
});

describe('a name the channel cannot administer', () => {
  it('refuses one rather than defaulting, so a typo cannot publish the control', () => {
    expect(() => {
      assertLexicalAnalysis('porter');
    }).toThrow(/lexicalAnalysis may only be "none" or "english", got "porter"/);
    expect(() => {
      assertLexicalAnalysis('English');
    }).toThrow(/may only be "none" or "english"/);
  });

  it('accepts the two values and the absence that means the default', () => {
    expect(() => {
      assertLexicalAnalysis(undefined);
    }).not.toThrow();
    expect(() => {
      assertLexicalAnalysis('none');
    }).not.toThrow();
    expect(() => {
      assertLexicalAnalysis('english');
    }).not.toThrow();
  });

  it('refuses at construction, before any turn is added', () => {
    expect(
      () => new SearchIndex({ channels: ['lexical'], lexicalAnalysis: 'porter' as 'none' }),
    ).toThrow(/may only be "none" or "english"/);
  });
});
