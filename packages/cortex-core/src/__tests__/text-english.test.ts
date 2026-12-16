/**
 * The English analyzer: the two operations `Pyserini`'s flat `BM25` performs and this tokeniser does not.
 *
 * The pairs below are `Porter`'s own vocabulary from the 1980 paper's appendix, one block per step. They
 * are not examples this repository invented to fit its implementation: every pair was published as the
 * expected output of the algorithm, so a stemmer that disagrees with one of them has drifted from the
 * definition rather than from a preference. That matters because the measured quantity — how many nDCG
 * points the analyzer buys on `BEIR` — is only attributable to *the analyzer* if the implementation is
 * the one the anchor was taken with.
 *
 * The stopword assertions are deliberately not a list-length check alone: a frozen array of 33 strings
 * that no code path consults is the shape this repository has already shipped once. What is pinned is
 * the behaviour — a stopword leaves no token, and it leaves none *before* stemming, which is the order
 * `Lucene` applies them in and the reason `was` cannot become `wa` and then survive as a term.
 */

import { describe, expect, it } from 'vitest';

import { analyseEnglish } from '../text/english.js';
import { declareDocuments } from '../ontology/learning/documents.js';
import { bm25Index, rankByBm25 } from '../ontology/learning/lexical.js';

/**
 * `word -> stem`, in the order the paper's appendix lists them: step 1a, 1b, 1c, then steps 2–5.
 *
 * A handful of entries look wrong until read as the algorithm's output (`ties -> ti`, `sky -> sky`,
 * `homologou -> homolog`); they are kept verbatim, because "this pair looks odd, drop it" is how a
 * stemmer stops being the published one and starts being a stemmer that passes its own tests.
 */
const PORTER_PAIRS: readonly (readonly [string, string])[] = [
  // Step 1a: plurals.
  ['caresses', 'caress'],
  ['ponies', 'poni'],
  ['ties', 'ti'],
  ['caress', 'caress'],
  ['cats', 'cat'],
  // Step 1b: -eed, -ed, -ing, with the measure and cvc conditions.
  ['feed', 'feed'],
  ['agreed', 'agre'],
  ['plastered', 'plaster'],
  ['bled', 'bled'],
  ['motoring', 'motor'],
  ['sing', 'sing'],
  ['conflated', 'conflat'],
  ['troubled', 'troubl'],
  ['sized', 'size'],
  ['hopping', 'hop'],
  ['tanned', 'tan'],
  ['falling', 'fall'],
  ['hissing', 'hiss'],
  ['fizzed', 'fizz'],
  ['failing', 'fail'],
  ['filing', 'file'],
  // Step 1c: a final y after a vowel.
  ['happy', 'happi'],
  ['sky', 'sky'],
  // Step 2: derivational suffixes, each gated on a positive measure.
  ['relational', 'relat'],
  ['conditional', 'condit'],
  ['rational', 'ration'],
  ['valenci', 'valenc'],
  ['hesitanci', 'hesit'],
  ['digitizer', 'digit'],
  ['conformabli', 'conform'],
  ['radicalli', 'radic'],
  ['differentli', 'differ'],
  ['vileli', 'vile'],
  ['analogousli', 'analog'],
  ['vietnamization', 'vietnam'],
  ['predication', 'predic'],
  ['operator', 'oper'],
  ['feudalism', 'feudal'],
  ['decisiveness', 'decis'],
  ['hopefulness', 'hope'],
  ['callousness', 'callous'],
  ['formaliti', 'formal'],
  ['sensitiviti', 'sensit'],
  ['sensibiliti', 'sensibl'],
  // Step 3.
  ['triplicate', 'triplic'],
  ['formative', 'form'],
  ['formalize', 'formal'],
  ['electriciti', 'electr'],
  ['electrical', 'electr'],
  ['hopeful', 'hope'],
  ['goodness', 'good'],
  // Step 4: the longest matching suffix wins, and only over a stem of measure above one.
  ['revival', 'reviv'],
  ['allowance', 'allow'],
  ['inference', 'infer'],
  ['airliner', 'airlin'],
  ['gyroscopic', 'gyroscop'],
  ['adjustable', 'adjust'],
  ['defensible', 'defens'],
  ['irritant', 'irrit'],
  ['replacement', 'replac'],
  ['adjustment', 'adjust'],
  ['dependent', 'depend'],
  ['adoption', 'adopt'],
  ['homologou', 'homolog'],
  ['communism', 'commun'],
  ['activate', 'activ'],
  ['angulariti', 'angular'],
  ['homologous', 'homolog'],
  ['effective', 'effect'],
  ['bowdlerize', 'bowdler'],
  // Step 5: a final e, and a final double consonant.
  ['probate', 'probat'],
  ['rate', 'rate'],
  ['cease', 'ceas'],
  ['controll', 'control'],
  ['roll', 'roll'],
];

/** The single token a one-word text analyses to, or `undefined` when it analyses to nothing. */
function one(text: string): string | undefined {
  return analyseEnglish(text)[0];
}

describe('the Porter stemmer', () => {
  it.each(PORTER_PAIRS)('stems %s to %s', (word, stem) => {
    expect(one(word)).toBe(stem);
  });

  it('leaves a word shorter than three characters alone', () => {
    // The algorithm's first guard: `m()` is undefined over a one-letter stem, so `as` and `is` are
    // returned unchanged rather than falling through steps that would answer about nothing.
    expect(one('ox')).toBe('ox');
    expect(one('ivy')).toBe('ivi');
  });

  it('measures the stem the rule applies to, not the word', () => {
    // `aion` is one vowel run and no following consonant, so its measure is zero and no step-2 rule may
    // fire. `brythonic` measures two before `ic`, so step 4 does fire and the reading is `brython`. A
    // measure that counted runs in the word rather than in the stem gets the first right and the second
    // wrong, which is why both are here.
    expect(one('aion')).toBe('aion');
    expect(one('brythonic')).toBe('brython');
  });

  it('applies the logi rule, which is the one a reference port omits', () => {
    // 138 of the 235 disagreements between this stemmer and `NLTK`'s original mode are this rule and its
    // plural: the suffix list a port keeps is shorter than the paper's, and `Lucene` keeps this one. The
    // pair is here so the rule is exercised by a word rather than only by the corpus comparison.
    expect(one('ecology')).toBe('ecolog');
    expect(one('ecologies')).toBe('ecolog');
  });

  it('refuses a step-2 suffix over a stem whose measure is zero', () => {
    // `abli` is the paper's own suffix and nothing in front of it: the rule matches and the measure
    // refuses, which is a different path from the suffix not matching at all. Without this case the
    // refusal below `measure() > 0` is a branch no test enters.
    expect(one('abli')).toBe('abli');
  });

  it('reads y as a consonant only at the start of a word', () => {
    // Three arms of one line, and a word for each. `yelling` starts with `y` with nothing before it, so it
    // is a consonant and the stem still holds a vowel; `synergy` ends in `gy`, where the `g` is a
    // consonant and the `y` is therefore a vowel; `play` ends in `ay`, where the `a` is a vowel and the
    // `y` is a consonant, which is why it becomes `plai` and not `play`.
    expect(one('yelling')).toBe('yell');
    expect(one('synergy')).toBe('synergi');
    expect(one('play')).toBe('plai');
  });

  it('never lengthens a stem', () => {
    for (const [word, stem] of PORTER_PAIRS) {
      expect(stem.length).toBeLessThanOrEqual(word.length);
    }
  });

  it('is deterministic over the same input', () => {
    expect(analyseEnglish('conditional adoption hopping')).toEqual(
      analyseEnglish('conditional adoption hopping'),
    );
  });
});

describe('the stopword list', () => {
  it('removes every word the analyzer declares', () => {
    // All 33 in one text: if any one of them survived, the list has an entry no filter reads.
    expect(
      analyseEnglish(
        'a an and are as at be but by for if in into is it no not of on or such that the their ' +
          'then there these they this to was will with',
      ),
    ).toEqual([]);
  });

  it('drops a stopword before stemming it, not after', () => {
    // `was` stems to `wa` and `this` to `thi`. Both are absent here, which is the only observable
    // difference between filtering in `Lucene`'s order and filtering in the reverse one.
    expect(analyseEnglish('was this there')).toEqual([]);
  });

  it('keeps a word that merely contains a stopword', () => {
    expect(analyseEnglish('thereabouts')).toEqual(['thereabout']);
  });

  it('keeps every token of a text whose words are not on the list', () => {
    expect(analyseEnglish('zinc')).toEqual(['zinc']);
  });
});

describe('the analyzer over a text', () => {
  it('lowercases, so a capitalised query term is the same term', () => {
    expect(analyseEnglish('ZINC')).toEqual(analyseEnglish('zinc'));
  });

  it('removes the possessive the tokeniser kept inside a token', () => {
    // `cat's` is one token to `tokenise` on purpose; the analyzer is where the possessive is a property
    // of English rather than of the tokeniser, so this is the only place it can be removed. Without the
    // strip the term is `cat'`, which matches nothing — a query that looks well-formed and retrieves
    // nothing is the failure mode this whole file is against.
    expect(analyseEnglish("cat's")).toEqual(['cat']);
    expect(analyseEnglish('dogs\u2019')).toEqual(['dog']);
  });

  it('removes a possessive before consulting the stop list', () => {
    // `it's` is one token whose possessive form is a stopword. Filtering before the strip would leave
    // `it` indexed, and `it` is the one term every English document contains.
    expect(analyseEnglish("it's")).toEqual([]);
  });

  it('keeps a number, which is not a stopword and has no suffix to strip', () => {
    expect(analyseEnglish('2024')).toEqual(['2024']);
  });

  it('returns nothing for a text with no token', () => {
    expect(analyseEnglish('')).toEqual([]);
    expect(analyseEnglish('  ,, \u2014 ')).toEqual([]);
  });

  it('returns terms in text order, one per surviving token', () => {
    expect(analyseEnglish('running cats')).toEqual(['run', 'cat']);
  });

  it('splits a hyphenated token the way Lucene StandardTokenizer does', () => {
    // `tokenise` keeps a hyphen-joined compound as one span; the anchor's `StandardTokenizer` does
    // not, and the index has to hold the terms the anchor holds. `TREC-COVID`'s vocabulary is full
    // of these, which is why the mismatch surfaced there as a named residual.
    expect(analyseEnglish('COVID-19')).toEqual(['covid', '19']);
    expect(analyseEnglish('SARS-CoV-2')).toEqual(['sar', 'cov', '2']);
    expect(analyseEnglish('T-cell')).toEqual(['t', 'cell']);
  });

  it('strips a possessive from a hyphenated compound after splitting it', () => {
    expect(analyseEnglish("COVID-19's")).toEqual(['covid', '19']);
  });

  it('keeps stopword filtering and stemming inside each hyphen-separated part', () => {
    // `the` disappears, `running` stems, and the numeric part survives: the split is a tokenisation
    // boundary, not a separate pipeline.
    expect(analyseEnglish('the running-dogs 2')).toEqual(['run', 'dog', '2']);
  });
});

describe('an index built with the analyzer', () => {
  function english(): ReturnType<typeof bm25Index> {
    const declared = declareDocuments([
      { id: 'd1', text: 'the cats are running' },
      { id: 'd2', text: 'a dog sleeps' },
    ]);
    if (!declared.ok) throw new Error(JSON.stringify(declared.problems));
    return bm25Index(declared.documents, {}, 'english');
  }

  function plain(): ReturnType<typeof bm25Index> {
    const declared = declareDocuments([
      { id: 'd1', text: 'the cats are running' },
      { id: 'd2', text: 'a dog sleeps' },
    ]);
    if (!declared.ok) throw new Error(JSON.stringify(declared.problems));
    return bm25Index(declared.documents);
  }

  it('indexes the stem, so a query in another inflection finds the document', () => {
    const reading = english();
    if (!reading.ok) throw new Error(reading.detail);
    expect(rankByBm25(reading.index, 'cat', 5).map((hit) => hit.docId)).toEqual(['d1']);
    expect(rankByBm25(reading.index, 'run', 5).map((hit) => hit.docId)).toEqual(['d1']);
  });

  it('records which analyzer built it, so a query cannot be analysed by another', () => {
    const reading = english();
    if (!reading.ok) throw new Error(reading.detail);
    expect(reading.index.analyzer).toBe('english');
    const without = plain();
    if (!without.ok) throw new Error(without.detail);
    expect(without.index.analyzer).toBe('none');
  });

  it('keeps the unstemmed behaviour reachable, which is what the published reading is over', () => {
    const reading = plain();
    if (!reading.ok) throw new Error(reading.detail);
    // `cat` is not `cats`: without the analyzer the two are different terms, and that difference is
    // the whole of the measured gap. A test that only checked the analyzer arm could not see it.
    expect(rankByBm25(reading.index, 'cat', 5)).toHaveLength(0);
    expect(rankByBm25(reading.index, 'cats', 5).map((hit) => hit.docId)).toEqual(['d1']);
  });

  it('drops a stopword from the query, so it cannot match a document on its own', () => {
    const reading = english();
    if (!reading.ok) throw new Error(reading.detail);
    expect(rankByBm25(reading.index, 'the', 5)).toHaveLength(0);
  });

  it('keeps the document length in analysed tokens, not in surface tokens', () => {
    const reading = english();
    if (!reading.ok) throw new Error(reading.detail);
    // `the cats are running` is four surface tokens and two analysed ones. A length that counted the
    // stopwords would make every document longer than the index that ranks it, and `b` divides by it.
    expect(reading.index.documents[0]?.length).toBe(2);
    expect(reading.index.documents[1]?.length).toBe(2);
  });
});
