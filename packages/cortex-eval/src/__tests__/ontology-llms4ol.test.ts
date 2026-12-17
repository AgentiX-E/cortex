/**
 * The LLMs4OL scorer and prompt arithmetic, pinned against hand-worked numbers.
 *
 * The official formulas are implemented from `2026/metrics/graph_similarity.py`; every expected
 * value below was worked out by hand from those definitions so a regression in normalisation,
 * neighbourhood sets or taxonomy ancestor sets fails here rather than in a runner report.
 */

import { describe, expect, it } from 'vitest';

import {
  LLMS4OL_CORE_RELATIONS,
  LLMS4OL_DEEPSEEK_PRO_RATES,
  LLMS4OL_DEEPSEEK_RATES,
  LLMS4OL_FUZZY_THRESHOLD,
  LLMS4OL_SEMANTIC_THRESHOLD,
  alignPredictedTriplesFuzzy,
  alignPredictedTriplesSemantic,
  buildLlms4olCompletionPrompt,
  buildLlms4olPrompt,
  buildLlms4olTermTypingPrompt,
  allowedRelationVocabulary,
  canAffordCall,
  constrainPredictedOntology,
  constrainReusePrediction,
  estimateCallCostCny,
  estimateTokenUpperBound,
  llms4olCosineSimilarity,
  llms4olDeepSeekRates,
  llms4olFuzzyRatio,
  llms4olMaxCompletionTokens,
  llms4olTransportOptions,
  mergeCompletionPredictions,
  mergeTaskATermTypingPredictions,
  mergeTermTypingPredictions,
  parsePredictedTriples,
  scoreLlms4olCase,
  scoreLlms4olCaseFuzzy,
  scoreLlms4olCaseSemantic,
  scoreLlms4olDataset,
  restrictTaskATermTyping,
  selectRetrievedExamples,
  singleTypeAssignments,
  unplacedTaskATerms,
  unplacedVocabularyTerms,
  unplacedVocabularyTypes,
  vocabularySurfaceText,
  type Llms4olEmbeddingTable,
  type Llms4olTriple,
} from '../ontology-llms4ol.js';

function triple(subject: string, relation: string, object: string): Llms4olTriple {
  return [subject, relation, object];
}

describe('the exact graph similarity', () => {
  it('scores an identical taxonomy as 1 on every row', () => {
    const gold = [triple('a', 'is-a', 'b'), triple('b', 'is-a', 'c')];
    const score = scoreLlms4olCase(gold, gold);
    expect(score.graph).toEqual({
      edgeF1: 1,
      neighborhoodSimilarity: 1,
      taxonomySimilarity: 1,
      graphSimilarity: 1,
    });
    expect(score.predicted).toBe(2);
    expect(score.reference).toBe(2);
    expect(score.tp).toBe(2);
  });

  it('computes the three components and their mean on a mixed gold/prediction pair', () => {
    // gold a->b->c, pred a->b->d:
    //   edge F1 = 1 shared of 2+2 -> 1/2
    //   neighbourhood: a 1, b 1/3, c 0, d 0 -> mean 1/3
    //   taxonomy: a 1/3, b 1/3, c 0, d 0 -> mean 1/6
    //   graph = (1/2 + 1/3 + 1/6) / 3 = 1/3
    const gold = [triple('a', 'is-a', 'b'), triple('b', 'is-a', 'c')];
    const predicted = [triple('a', 'is-a', 'b'), triple('b', 'is-a', 'd')];
    const score = scoreLlms4olCase(gold, predicted);
    expect(score.graph.edgeF1).toBeCloseTo(0.5, 12);
    expect(score.graph.neighborhoodSimilarity).toBeCloseTo(1 / 3, 12);
    expect(score.graph.taxonomySimilarity).toBeCloseTo(1 / 6, 12);
    expect(score.graph.graphSimilarity).toBeCloseTo(1 / 3, 12);
  });

  it('follows the official empty-set rules: both empty gives edge F1 1, one empty gives 0', () => {
    const bothEmpty = scoreLlms4olCase([], []);
    expect(bothEmpty.graph.edgeF1).toBe(1);
    expect(bothEmpty.graph.neighborhoodSimilarity).toBe(0);
    expect(bothEmpty.graph.taxonomySimilarity).toBe(0);
    expect(bothEmpty.graph.graphSimilarity).toBeCloseTo(1 / 3, 12);

    const oneEmpty = scoreLlms4olCase([triple('a', 'is-a', 'b')], []);
    expect(oneEmpty.graph).toEqual({
      edgeF1: 0,
      neighborhoodSimilarity: 0,
      taxonomySimilarity: 0,
      graphSimilarity: 0,
    });
  });

  it('normalises case and whitespace and dedupes before counting', () => {
    const gold = [
      triple(' Animal ', ' IS-A ', 'Class'),
      triple('x', 'instance-of', 'T'),
      triple('p', 'disjoint-with', 'q'),
    ];
    const predicted = [
      triple('animal', 'is-a', 'class'),
      triple('ANIMAL', 'is-a', 'CLASS'),
      triple('x', 'instance-of', 'TYPE'),
      triple('p', 'part-of', 'q'),
    ];
    const score = scoreLlms4olCase(gold, predicted);
    expect(score.predicted).toBe(3);
    expect(score.reference).toBe(3);
    expect(score.tp).toBe(1);
    expect(score.groups.taxonomy).toMatchObject({ predicted: 1, reference: 1, tp: 1, f1: 1 });
    expect(score.groups['term-typing']).toMatchObject({ predicted: 1, reference: 1, tp: 0, f1: 0 });
    expect(score.groups['non-taxonomic']).toMatchObject({
      predicted: 1,
      reference: 1,
      tp: 0,
      f1: 0,
    });
    expect(score.graph.edgeF1).toBeCloseTo((2 * 1) / (3 + 3), 12);
  });

  it('keeps a self-loop out of its own ancestor set and tolerates a two-cycle', () => {
    const selfLoop = scoreLlms4olCase([triple('a', 'is-a', 'a')], []);
    expect(selfLoop.graph.taxonomySimilarity).toBe(0);
    expect(selfLoop.graph.neighborhoodSimilarity).toBe(0);

    const cycle = [triple('a', 'is-a', 'b'), triple('b', 'is-a', 'a')];
    const scored = scoreLlms4olCase(cycle, cycle);
    expect(scored.graph.taxonomySimilarity).toBe(1);
    expect(scored.graph.graphSimilarity).toBe(1);
  });

  it('ignores non-taxonomy relations in the taxonomy graph but keeps them in the neighbourhood', () => {
    const gold = [triple('a', 'part-of', 'b')];
    const predicted = [triple('a', 'part-of', 'b')];
    const score = scoreLlms4olCase(gold, predicted);
    expect(score.graph.neighborhoodSimilarity).toBe(1);
    expect(score.graph.taxonomySimilarity).toBe(0);
    expect(score.groups['non-taxonomic'].f1).toBe(1);
  });

  it('counts several edges leaving one node in its neighbourhood set', () => {
    const gold = [triple('a', 'is-a', 'b'), triple('a', 'is-a', 'c')];
    const predicted = [triple('a', 'is-a', 'b'), triple('a', 'is-a', 'c')];
    expect(scoreLlms4olCase(gold, predicted).graph.neighborhoodSimilarity).toBe(1);
    const partial = scoreLlms4olCase(gold, [triple('a', 'is-a', 'b')]);
    // a has gold {b,c} and pred {b} -> 1/2; b has gold {a} pred {a} -> 1; c has gold {a} pred {} -> 0
    expect(partial.graph.neighborhoodSimilarity).toBeCloseTo((1 / 2 + 1 + 0) / 3, 12);
  });
});

describe('the task-group rows', () => {
  it('leaves an empty group at zero on every measure', () => {
    const score = scoreLlms4olCase([triple('a', 'is-a', 'b')], [triple('a', 'is-a', 'b')]);
    expect(score.groups['term-typing']).toEqual({
      predicted: 0,
      reference: 0,
      tp: 0,
      precision: 0,
      recall: 0,
      f1: 0,
    });
    expect(score.groups['non-taxonomic']).toEqual({
      predicted: 0,
      reference: 0,
      tp: 0,
      precision: 0,
      recall: 0,
      f1: 0,
    });
  });
});

describe('the dataset report', () => {
  it('macro-averages graph similarity and micro-averages each relation group', () => {
    // case a: perfect single-edge taxonomy -> graph 1, taxonomy tp/fp/fn = 1/0/0
    // case b: gold c->d, e->f; pred c->d -> edge 2/3, neigh 1/2, tax 1/2, graph 5/9;
    //         taxonomy tp/fp/fn = 1/0/1
    // macro graph: (1 + 5/9)/2 = 7/9; taxonomy micro: pred 2, ref 3, tp 2 -> P 1, R 2/3, F1 4/5
    const cases = [
      { id: 'b', task: 'B' as const, gold: [triple('c', 'is-a', 'd'), triple('e', 'is-a', 'f')] },
      { id: 'a', task: 'B' as const, gold: [triple('a', 'is-a', 'b')] },
    ];
    const predictions = new Map<string, readonly Llms4olTriple[]>([
      ['a', [triple('a', 'is-a', 'b')]],
      ['b', [triple('c', 'is-a', 'd')]],
    ]);
    const report = scoreLlms4olDataset('B', cases, predictions);
    expect(report.cases.map((row) => row.id)).toEqual(['a', 'b']);
    expect(report.cases[0]!).toMatchObject({ missingPrediction: false, tp: 1, reference: 1 });
    expect(report.cases[1]!.graph.graphSimilarity).toBeCloseTo(5 / 9, 12);
    expect(report.totals.cases).toBe(2);
    expect(report.totals.unpredicted).toBe(0);
    expect(report.totals.predictedTriples).toBe(2);
    expect(report.totals.referenceTriples).toBe(3);
    expect(report.totals.matchedTriples).toBe(2);
    expect(report.totals.macroGraph.edgeF1).toBeCloseTo(5 / 6, 12);
    expect(report.totals.macroGraph.neighborhoodSimilarity).toBeCloseTo(3 / 4, 12);
    expect(report.totals.macroGraph.taxonomySimilarity).toBeCloseTo(3 / 4, 12);
    expect(report.totals.macroGraph.graphSimilarity).toBeCloseTo(7 / 9, 12);
    expect(report.totals.microGroups.taxonomy.predicted).toBe(2);
    expect(report.totals.microGroups.taxonomy.reference).toBe(3);
    expect(report.totals.microGroups.taxonomy.tp).toBe(2);
    expect(report.totals.microGroups.taxonomy.precision).toBe(1);
    expect(report.totals.microGroups.taxonomy.recall).toBeCloseTo(2 / 3, 12);
    expect(report.totals.microGroups.taxonomy.f1).toBeCloseTo(4 / 5, 12);
    expect(report.totals.microGroups['term-typing'].f1).toBe(0);
    expect(report.totals.microGroups['non-taxonomic'].f1).toBe(0);
  });

  it('scores a missing prediction as empty and counts it, and sums non-taxonomic micro rows', () => {
    const cases = [
      {
        id: 'only',
        task: 'A' as const,
        gold: [triple('p', 'disjoint-with', 'q')],
      },
      {
        id: 'absent',
        task: 'A' as const,
        gold: [triple('c', 'is-a', 'd')],
      },
    ];
    const predictions = new Map<string, readonly Llms4olTriple[]>([
      ['only', [triple('p', 'disjoint-with', 'q')]],
    ]);
    const report = scoreLlms4olDataset('A', cases, predictions);
    expect(report.totals.cases).toBe(2);
    expect(report.totals.unpredicted).toBe(1);
    // cases are ordered by id: 'absent' precedes 'only'
    expect(report.cases[0]!.missingPrediction).toBe(true);
    expect(report.cases[0]!.predicted).toBe(0);
    expect(report.cases[1]!.missingPrediction).toBe(false);
    expect(report.totals.microGroups['non-taxonomic']).toMatchObject({
      predicted: 1,
      reference: 1,
      tp: 1,
      precision: 1,
      recall: 1,
      f1: 1,
    });
    // 'absent' graph 0; 'only' graph (1 edge + 1 neighbourhood + 0 taxonomy)/3 = 2/3; mean 1/3
    expect(report.totals.macroGraph.graphSimilarity).toBeCloseTo(1 / 3, 12);
  });

  it('returns zeros for an empty dataset instead of NaN', () => {
    const report = scoreLlms4olDataset('B', [], new Map());
    expect(report.cases).toEqual([]);
    expect(report.totals).toMatchObject({
      cases: 0,
      unpredicted: 0,
      predictedTriples: 0,
      referenceTriples: 0,
      matchedTriples: 0,
    });
    expect(report.totals.macroGraph.graphSimilarity).toBe(0);
    expect(report.totals.microGroups.taxonomy.f1).toBe(0);
  });
});

describe('prediction parsing', () => {
  it('parses a direct JSON array, normalises and dedupes entries', () => {
    const reading = parsePredictedTriples(
      ' [[" Animal ", "IS-A", "Class"], ["animal", "is-a", "class"]] ',
    );
    expect(reading).toEqual({
      ok: true,
      triples: [['animal', 'is-a', 'class']],
      rejected: 0,
    });
  });

  it('extracts the first array from prose and a code fence', () => {
    const reading = parsePredictedTriples(
      'Here you go:\n```json\n[["a","is-a","b"],["c","instance-of","D"]]\n```\nDone.',
    );
    expect(reading).toEqual({
      ok: true,
      triples: [
        ['a', 'is-a', 'b'],
        ['c', 'instance-of', 'd'],
      ],
      rejected: 0,
    });
  });

  it('counts malformed entries rather than throwing them', () => {
    const reading = parsePredictedTriples(
      JSON.stringify([
        ['a', 'is-a', 'b'],
        ['a', 'is-a'],
        [1, 2, 3],
        [' ', 'is-a', 'b'],
        'x',
        { a: 1 },
      ]),
    );
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.triples).toEqual([['a', 'is-a', 'b']]);
      expect(reading.rejected).toBe(5);
    }
  });

  it('accepts an empty array as an answer and a {triples: [...]} object wrapper', () => {
    expect(parsePredictedTriples('[]')).toEqual({ ok: true, triples: [], rejected: 0 });
    expect(parsePredictedTriples('{"triples":[["a","is-a","b"]]}')).toEqual({
      ok: true,
      triples: [['a', 'is-a', 'b']],
      rejected: 0,
    });
  });

  it('accepts a single flat triple as one triple and refuses a blank flat triple', () => {
    expect(parsePredictedTriples('["a","is-a","b"]')).toEqual({
      ok: true,
      triples: [['a', 'is-a', 'b']],
      rejected: 0,
    });
    expect(parsePredictedTriples('["a","is-a"," "]')).toEqual({
      ok: true,
      triples: [],
      rejected: 1,
    });
    const embedded = parsePredictedTriples(
      'Answer: ["a","is-a","b"]\nFormat: [[subject, relation, object]]',
    );
    expect(embedded).toEqual({
      ok: true,
      triples: [['a', 'is-a', 'b']],
      rejected: 0,
    });
  });

  it('ignores trailing prose whose own brackets would break a naive first-to-last span', () => {
    const reading = parsePredictedTriples('[["a","is-a","b"]]\nNote: [ignored] and [more]');
    expect(reading).toEqual({ ok: true, triples: [['a', 'is-a', 'b']], rejected: 0 });
  });

  it('prefers the span with the most triple entries over an earlier format example', () => {
    const reading = parsePredictedTriples(
      'Format example: ["subject", "relation", "object"]\nAnswer: [["a","is-a","b"],["c","is-a","d"]]',
    );
    expect(reading).toEqual({
      ok: true,
      triples: [
        ['a', 'is-a', 'b'],
        ['c', 'is-a', 'd'],
      ],
      rejected: 0,
    });
  });

  it('keeps the first span when a later span has the same valid count and length', () => {
    const reading = parsePredictedTriples('[["a","is-a","b"]] and again [["a","is-a","b"]]');
    expect(reading).toEqual({ ok: true, triples: [['a', 'is-a', 'b']], rejected: 0 });
  });

  it('breaks a tie on valid triple count by the longer array', () => {
    const reading = parsePredictedTriples(
      'First [["a","is-a","b"]] then [["a","is-a","b"],["bad"]]',
    );
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.triples).toEqual([['a', 'is-a', 'b']]);
      expect(reading.rejected).toBe(1);
    }
  });

  it('names the two refusals: no parseable JSON and a non-array value', () => {
    expect(parsePredictedTriples('no triples here')).toMatchObject({
      ok: false,
      reason: 'no-json',
    });
    expect(parsePredictedTriples('[not json]')).toMatchObject({ ok: false, reason: 'no-json' });
    expect(parsePredictedTriples('] then [')).toMatchObject({ ok: false, reason: 'no-json' });
    expect(parsePredictedTriples('{"triples":"no"}')).toMatchObject({
      ok: false,
      reason: 'not-an-array',
    });
    expect(parsePredictedTriples('null')).toMatchObject({ ok: false, reason: 'not-an-array' });
  });
});

describe('the closed-vocabulary reuse filter', () => {
  it('keeps only new triples whose endpoints are declared and sorts them', () => {
    const initial = [triple('a', 'is-a', 'b')];
    const kept = constrainReusePrediction(
      [
        triple('a', 'is-a', 'b'),
        triple('a', 'is-a', 'c'),
        triple('a', 'is-a', 'x'),
        triple('A', 'IS-A', 'C'),
        triple('c', 'is-a', 'D'),
      ],
      initial,
      [' A ', 'b', 'c', 'D'],
    );
    expect(kept).toEqual([
      ['a', 'is-a', 'c'],
      ['c', 'is-a', 'd'],
    ]);
  });

  it('drops a triple whose subject is declared but whose object is not', () => {
    expect(constrainReusePrediction([triple('a', 'is-a', 'z')], [], ['a', 'b'])).toEqual([]);
  });
});

describe('the prompt builder', () => {
  it('builds a Task B prompt with the closed vocabulary and existing ontology', () => {
    const prompt = buildLlms4olPrompt('B', {
      context: 'Alpha is a kind of beta.',
      terms: ['t1'],
      types: ['T1', 'T2'],
      initial: [triple('a', 'is-a', 'b')],
    });
    expect(prompt.system).toContain('JSON array');
    expect(prompt.system).toContain('"is-a"');
    expect(prompt.system).toContain('single triple must still be nested');
    expect(prompt.user).toContain('Alpha is a kind of beta.');
    expect(prompt.user).toContain('Types (closed vocabulary): T1 | T2');
    expect(prompt.user).toContain('Terms (closed vocabulary): t1');
    expect(prompt.user).toContain('Existing ontology triples (do not repeat): [["a","is-a","b"]]');
    expect(prompt.user).toContain('Add only the new triples');
  });

  it('adds the closed-vocabulary rules only when that variant is asked for', () => {
    const sample = {
      context: 'Alpha is a kind of beta.',
      terms: ['t1'],
      types: ['T1', 'T2'],
      initial: [triple('a', 'is-a', 'b')],
    };
    const baseline = buildLlms4olPrompt('B', sample);
    expect(baseline.user).not.toContain('Closed-vocabulary rules:');
    const variant = buildLlms4olPrompt('B', sample, { variant: 'closed-vocabulary' });
    expect(variant.user).toContain('Closed-vocabulary rules:');
    expect(variant.user).toContain('not an endpoint of an existing triple');
    expect(variant.user).toContain('Do not omit a vocabulary item');
    expect(variant.user).toContain('Add only the new triples');
  });

  it('writes (none) for empty vocabularies and [] for an absent initial ontology', () => {
    const prompt = buildLlms4olPrompt('B', { context: 'x', terms: [], types: [] });
    expect(prompt.user).toContain('Types (closed vocabulary): (none)');
    expect(prompt.user).toContain('Terms (closed vocabulary): (none)');
    expect(prompt.user).toContain('Existing ontology triples (do not repeat): []');
  });

  it('builds a Task A prompt that asks for the primitive ontology, not an extension', () => {
    const prompt = buildLlms4olPrompt('A', { context: 'A passage.', terms: [], types: ['T'] });
    expect(prompt.user).toContain('Construct the primitive ontology');
    expect(prompt.user).not.toContain('Existing ontology');
  });

  it('caps the context at the declared character bound and at the default 6000', () => {
    const capped = buildLlms4olPrompt(
      'A',
      { context: 'abcdefghij', terms: [], types: [] },
      { maxContextChars: 4 },
    );
    expect(capped.user).toContain('abcd\n');
    expect(capped.user).not.toContain('abcde');

    const long = 'a'.repeat(6000) + 'b';
    const defaulted = buildLlms4olPrompt('A', { context: long, terms: [], types: [] });
    expect(defaulted.user).toContain('a'.repeat(6000));
    expect(defaulted.user).not.toContain(long);
  });
});

describe('the retrieval-augmented prompt', () => {
  it('builds a Task B prompt with retrieved examples before the current case', () => {
    const prompt = buildLlms4olPrompt(
      'B',
      {
        context: 'Current passage.',
        terms: ['t1'],
        types: ['T1'],
        initial: [triple('a', 'is-a', 'b')],
      },
      {
        examples: [
          {
            context: 'Example passage one.',
            terms: ['e1'],
            types: ['E1'],
            initial: [triple('x', 'is-a', 'y')],
            triples: [triple('e1', 'instance-of', 'E1')],
          },
          {
            context: 'Example passage two.',
            triples: [triple('e2', 'instance-of', 'E2')],
          },
        ],
      },
    );
    expect(prompt.user).toContain('Examples (retrieved from the training split');
    expect(prompt.user).toContain('Example 1:');
    expect(prompt.user).toContain('Example passage one.');
    expect(prompt.user).toContain('Types (closed vocabulary): E1');
    expect(prompt.user).toContain('Terms (closed vocabulary): e1');
    expect(prompt.user).toContain('Existing ontology triples (do not repeat): [["x","is-a","y"]]');
    expect(prompt.user).toContain('Extension triples: [["e1","instance-of","E1"]]');
    expect(prompt.user).toContain('Example 2:');
    expect(prompt.user).toContain('Extension triples: [["e2","instance-of","E2"]]');
    expect(prompt.user.indexOf('Example passage two.')).toBeLessThan(
      prompt.user.indexOf('Current passage.'),
    );
    expect(prompt.user).toContain('Now solve the following case.');
    expect(prompt.user).toContain('Add only the new triples');
  });

  it('labels Task A demonstrations as Triples and caps each example context', () => {
    const prompt = buildLlms4olPrompt(
      'A',
      { context: 'Current.', terms: [], types: ['T'] },
      {
        examples: [
          {
            context: 'abcdefghij',
            triples: [triple('a', 'is-a', 'b')],
          },
        ],
        exampleContextChars: 4,
      },
    );
    expect(prompt.user).toContain('Triples: [["a","is-a","b"]]');
    expect(prompt.user).not.toContain('Extension triples');
    expect(prompt.user).toContain('abcd\n');
    expect(prompt.user).not.toContain('abcde');
    expect(prompt.user).toContain('Construct the primitive ontology');
  });

  it('caps the default example context at 1500 characters and omits the block with no examples', () => {
    const long = 'a'.repeat(1500) + 'b';
    const prompt = buildLlms4olPrompt(
      'B',
      { context: 'x', terms: [], types: [] },
      { examples: [{ context: long, triples: [] }] },
    );
    expect(prompt.user).toContain('a'.repeat(1500));
    expect(prompt.user).not.toContain(long);
    const none = buildLlms4olPrompt('B', { context: 'x', terms: [], types: [] }, { examples: [] });
    expect(none.user).not.toContain('Examples (retrieved');
    expect(none.user).not.toContain('Now solve the following case.');
  });

  it('ranks retrieval candidates by cosine with a stable candidate-order tie-break', () => {
    const query = [1, 0];
    const candidates = [
      { embedding: [0, 1], item: 'orthogonal' },
      { embedding: [1, 1], item: 'tie-a' },
      { embedding: [1, 1], item: 'tie-b' },
      { embedding: [1, 0], item: 'best' },
      { embedding: [0, 0], item: 'blank' },
    ];
    expect(selectRetrievedExamples(query, candidates, 3)).toEqual(['best', 'tie-a', 'tie-b']);
    expect(selectRetrievedExamples(query, candidates, 5)).toEqual([
      'best',
      'tie-a',
      'tie-b',
      'orthogonal',
      'blank',
    ]);
    expect(selectRetrievedExamples(query, candidates, 0)).toEqual([]);
    expect(selectRetrievedExamples(query, [], 2)).toEqual([]);
  });

  it('refuses an invalid topK and a dimension mismatch', () => {
    for (const topK of [-1, 1.5, Number.NaN]) {
      expect(() => selectRetrievedExamples([1, 0], [], topK)).toThrow(RangeError);
    }
    expect(() =>
      selectRetrievedExamples([1, 0], [{ embedding: [1, 0, 0], item: 'wrong' }], 1),
    ).toThrow(RangeError);
  });
});

describe('the vocabulary completion pass', () => {
  const sample = {
    context: 'Farm animals include cattle and sheep. Beef is a kind of cattle product.',
    terms: ['beef'],
    types: ['Cattle product', 'Sheep product', 'Beef cut', 'Cattle product', ''],
    initial: [triple('beef', 'is-a', 'cattle product')],
  };

  it('lists only types absent from the passage and unconnected in the initial ontology', () => {
    expect(unplacedVocabularyTypes(sample.context, sample.types, sample.initial)).toEqual([
      'Sheep product',
      'Beef cut',
    ]);
  });

  it('treats a type that appears in the context case-insensitively as placed', () => {
    expect(unplacedVocabularyTypes('Lamb is a SHEEP PRODUCT.', ['sheep product'], [])).toEqual([]);
  });

  it('treats initial endpoints as placed and dedupes normalised spellings', () => {
    const unplaced = unplacedVocabularyTypes(
      'nothing named here',
      ['Alpha', 'alpha', 'Beta'],
      [triple('alpha', 'is-a', 'Gamma')],
    );
    expect(unplaced).toEqual(['Beta']);
  });

  it('returns an empty frozen list when nothing is unplaced', () => {
    const unplaced = unplacedVocabularyTypes('x', [], []);
    expect(unplaced).toEqual([]);
    expect(Object.isFrozen(unplaced)).toBe(true);
  });

  it('builds a completion prompt that names the unplaced types and asks only for their parents', () => {
    const prompt = buildLlms4olCompletionPrompt(sample, ['Sheep product', 'Beef cut']);
    expect(prompt.system).toContain('"is-a"');
    expect(prompt.user).toContain(
      'Unplaced types (not named in the passage and absent from the existing triples): Sheep product | Beef cut',
    );
    expect(prompt.user).toContain('one new triple per unplaced type');
    expect(prompt.user).toContain(
      'The subject of each new triple must be one of the unplaced types',
    );
    expect(prompt.user).not.toContain('Add only the new triples that the passage states');
  });

  it('writes (none) for an empty unplaced list and caps the context', () => {
    const empty = buildLlms4olCompletionPrompt({ context: 'abcdef', terms: [], types: [] }, [], {
      maxContextChars: 3,
    });
    expect(empty.user).toContain(
      'Unplaced types (not named in the passage and absent from the existing triples): (none)',
    );
    expect(empty.user).toContain('abc\n');
    expect(empty.user).not.toContain('abcd');
  });

  it('merges only completion triples whose subject is unplaced, declared and new, sorted', () => {
    const initial = [triple('a', 'is-a', 'b')];
    const vocabulary = ['a', 'b', 'c', 'd', 'x'];
    const prior = [triple('a', 'is-a', 'c'), triple('c', 'is-a', 'x')];
    const completion = [
      triple('a', 'is-a', 'b'),
      triple('b', 'is-a', 'c'),
      triple('c', 'is-a', 'b'),
      triple('c', 'is-a', 'x'),
      triple('d', 'is-a', 'c'),
      triple('b', 'is-a', 'd'),
    ];
    const merged = mergeCompletionPredictions(prior, completion, initial, vocabulary, ['b', 'c']);
    expect(merged).toEqual([
      ['a', 'is-a', 'c'],
      ['b', 'is-a', 'c'],
      ['b', 'is-a', 'd'],
      ['c', 'is-a', 'b'],
      ['c', 'is-a', 'x'],
    ]);
  });

  it('drops a completion triple whose unplaced subject is repeated in another case', () => {
    const merged = mergeCompletionPredictions(
      [],
      [triple('u', 'is-a', 'p'), triple('other', 'is-a', 'p')],
      [],
      ['u', 'p', 'other'],
      ['u'],
    );
    expect(merged).toEqual([['u', 'is-a', 'p']]);
  });
});

describe('the term typing pass', () => {
  const sample = {
    context: 'Currencies include the new peso and the riel. Both are units of currency.',
    terms: ['argentine peso', 'cambodian riel', 'Argentine peso', ''],
    types: ['Measurement unit of currency', 'Document'],
    initial: [
      triple('swiss franc', 'instance-of', 'measurement unit of currency'),
      triple('book', 'instance-of', 'document'),
    ],
  };

  it('lists declared terms with no valid instance-of placement in the initial triples', () => {
    const placed = [
      triple('Swiss franc', 'instance-of', 'measurement unit of currency'),
      triple('argentine peso', 'is-a', 'measurement unit of currency'),
      triple('cambodian riel', 'instance-of', 'document'),
    ];
    expect(unplacedVocabularyTerms(sample, placed)).toEqual(['argentine peso']);
    expect(unplacedVocabularyTerms({ ...sample, initial: [] }, undefined)).toEqual([
      'argentine peso',
      'cambodian riel',
    ]);
  });

  it('counts a placed triple only when both endpoints belong to the declared vocabulary', () => {
    const placed = [
      triple('argentine peso', 'instance-of', 'not a declared type'),
      triple('cambodian riel', 'instance-of', 'document'),
    ];
    expect(unplacedVocabularyTerms(sample, placed)).toEqual(['argentine peso']);
  });

  it('returns a frozen empty list when every term is placed or the list is empty', () => {
    const placed = [
      triple('argentine peso', 'instance-of', 'measurement unit of currency'),
      triple('cambodian riel', 'instance-of', 'measurement unit of currency'),
    ];
    const none = unplacedVocabularyTerms(sample, placed);
    expect(none).toEqual([]);
    expect(Object.isFrozen(none)).toBe(true);
    expect(unplacedVocabularyTerms({ ...sample, terms: [] }, [])).toEqual([]);
  });

  it('assigns every term to the only declared type when the type space has one entry', () => {
    const assigned = singleTypeAssignments(['a', 'b', 'A', ''], [' Document ', 'document']);
    expect(assigned).toEqual([
      ['a', 'instance-of', 'Document'],
      ['b', 'instance-of', 'Document'],
    ]);
    expect(Object.isFrozen(assigned)).toBe(true);
    expect(Object.isFrozen(assigned[0])).toBe(true);
  });

  it('makes no forced assignment when the type space has zero or several types', () => {
    expect(singleTypeAssignments(['a'], [])).toEqual([]);
    expect(singleTypeAssignments(['a'], ['x', 'y'])).toEqual([]);
    expect(singleTypeAssignments([], ['x'])).toEqual([]);
  });

  it('builds a term typing prompt that asks only for instance-of placements of the listed terms', () => {
    const prompt = buildLlms4olTermTypingPrompt(sample, ['argentine peso', 'cambodian riel']);
    expect(prompt.system).toContain('JSON array');
    expect(prompt.user).toContain(
      'Unplaced terms (declared in the Terms vocabulary and not yet placed by an existing triple): argentine peso | cambodian riel',
    );
    expect(prompt.user).toContain('exactly one new triple');
    expect(prompt.user).toContain('whose relation is "instance-of"');
    expect(prompt.user).toContain(
      'Never use "instance-of" with a subject that is not in the Terms vocabulary',
    );
    expect(prompt.user).toContain('Existing ontology triples (do not repeat):');
    expect(prompt.user).toContain(
      'Prefer the declared type that existing "instance-of" examples use for comparable terms',
    );
    expect(prompt.user).toContain(
      'A term in the unplaced list can already be the subject of an existing triple with a different type',
    );
    expect(prompt.user).not.toContain('Add only the new triples that the passage states');
  });

  it('writes (none) for an empty term list and caps the context', () => {
    const prompt = buildLlms4olTermTypingPrompt(
      { context: 'abcdef', terms: [], types: ['T'], initial: [] },
      [],
      { maxContextChars: 3 },
    );
    expect(prompt.user).toContain(
      'Unplaced terms (declared in the Terms vocabulary and not yet placed by an existing triple): (none)',
    );
    expect(prompt.user).toContain('abc\n');
    expect(prompt.user).not.toContain('abcd');
  });

  it('drops prior instance-of triples whose subject is not a declared term or object not a declared type', () => {
    const initial = [triple('seed', 'instance-of', 'currency')];
    const vocabulary = ['seed', 'currency', 'arg', 'riel', 'document', 'other'];
    const prior = [
      triple('seed', 'instance-of', 'currency'),
      triple('arg', 'instance-of', 'arg'),
      triple('document', 'instance-of', 'document'),
      triple('arg', 'is-a', 'document'),
    ];
    const merged = mergeTermTypingPredictions(
      prior,
      [triple('arg', 'instance-of', 'currency')],
      initial,
      vocabulary,
      ['arg'],
      ['currency', 'document'],
    );
    expect(merged).toEqual([
      ['arg', 'instance-of', 'currency'],
      ['arg', 'is-a', 'document'],
    ]);
  });

  it('adds valid typing triples, ignores invalid ones, and keeps at most one type per term', () => {
    const initial = [triple('seed', 'instance-of', 'currency')];
    const vocabulary = ['seed', 'currency', 'document', 'doc', 'x', 'arg', 'riel', 'missing'];
    const typing = [
      triple('arg', 'instance-of', 'document'),
      triple('arg', 'instance-of', 'currency'),
      triple('x', 'instance-of', 'currency'),
      triple('riel', 'is-a', 'currency'),
      triple('riel', 'instance-of', 'missing'),
      triple('seed', 'instance-of', 'currency'),
      triple('arg', 'instance-of', 'currency'),
    ];
    const merged = mergeTermTypingPredictions(
      [],
      typing,
      initial,
      vocabulary,
      ['arg', 'riel', 'x'],
      ['currency', 'document'],
    );
    expect(merged).toEqual([
      ['arg', 'instance-of', 'currency'],
      ['x', 'instance-of', 'currency'],
    ]);
  });

  it('lets a focused typing triple replace a conflicting prior type for the same term', () => {
    const initial: readonly Llms4olTriple[] = [];
    const vocabulary = ['arg', 'currency', 'document'];
    const prior = [triple('arg', 'instance-of', 'document'), triple('arg', 'is-a', 'document')];
    const merged = mergeTermTypingPredictions(
      prior,
      [triple('arg', 'instance-of', 'currency')],
      initial,
      vocabulary,
      ['arg'],
      ['currency', 'document'],
    );
    expect(merged).toEqual([
      ['arg', 'instance-of', 'currency'],
      ['arg', 'is-a', 'document'],
    ]);
  });

  it('removes every prior instance-of triple when the case declares no terms', () => {
    const merged = mergeTermTypingPredictions(
      [triple('intel 4004', 'instance-of', 'intel 4004'), triple('a', 'is-a', 'b')],
      [triple('a', 'instance-of', 'b')],
      [],
      ['intel 4004', 'a', 'b'],
      [],
      ['intel 4004', 'b'],
    );
    expect(merged).toEqual([['a', 'is-a', 'b']]);
  });

  it('returns a frozen sorted list and tolerates empty prior and typing', () => {
    const merged = mergeTermTypingPredictions([], [], [], [], [], []);
    expect(merged).toEqual([]);
    expect(Object.isFrozen(merged)).toBe(true);
    expect(
      mergeTermTypingPredictions(
        [triple('arg', 'instance-of', 'currency')],
        [],
        [],
        ['arg', 'currency'],
        ['arg'],
        ['', 'currency'],
      ),
    ).toEqual([['arg', 'instance-of', 'currency']]);
  });
});

describe('the Task A closed-vocabulary typing pass', () => {
  const terms = ['mm_topic_7252', 'Codelist_MM', 'mm_topic_7252', ''];
  const types = ['codelist_mm_topic', 'mm_topic_computational_co2'];

  it('expands underscore identifiers into the natural-language surface form', () => {
    expect(vocabularySurfaceText('MM_Topic_7252')).toBe('mm topic 7252');
    expect(vocabularySurfaceText('  plain   text ')).toBe('plain text');
    expect(vocabularySurfaceText('   ')).toBe('');
  });

  it('canonicalises endpoints, enforces the closed instance-of vocabulary and keeps other relations', () => {
    const prior: readonly Llms4olTriple[] = [
      triple('mm_topic_7252', 'instance-of', 'mm_topic_computational_co2'),
      triple('mm_topic_7252', 'instance-of', 'mm_topic_7252'),
      triple('mm_topic_7252', 'instance-of', 'not a type'),
      triple('undeclared', 'instance-of', 'codelist_mm_topic'),
      triple('mm topic 7252', 'is-a', 'outside vocabulary'),
      triple('mm_topic_7252', 'instance-of', 'mm_topic_computational_co2'),
    ];
    const kept = restrictTaskATermTyping(prior, terms, [...types, '']);
    expect(kept).toEqual([
      ['mm topic 7252', 'instance-of', 'mm topic computational co2'],
      ['mm topic 7252', 'is-a', 'outside vocabulary'],
    ]);
    expect(Object.isFrozen(kept)).toBe(true);
    expect(Object.isFrozen(kept[0])).toBe(true);
  });

  it('drops every instance-of triple when the case declares no terms', () => {
    const prior: readonly Llms4olTriple[] = [
      triple('some individual', 'instance-of', 'some type'),
      triple('child', 'is-a', 'parent'),
    ];
    expect(restrictTaskATermTyping(prior, [], ['some type'])).toEqual([
      ['child', 'is-a', 'parent'],
    ]);
  });

  it('lists the declared terms that no legal predicted instance-of places yet', () => {
    const predicted: readonly Llms4olTriple[] = [
      triple('mm_topic_7252', 'instance-of', 'codelist_mm_topic'),
      triple('mm topic 7252', 'instance-of', 'codelist mm topic'),
      triple('codelist_mm', 'is-a', 'mm_topic_computational_co2'),
      triple('pool', 'instance-of', 'pool'),
      triple('pool', 'instance-of', 'not a type'),
    ];
    expect(unplacedTaskATerms(predicted, [...terms, 'pool'], types)).toEqual([
      'codelist mm',
      'pool',
    ]);
    expect(Object.isFrozen(unplacedTaskATerms([], [...terms, 'pool'], types))).toBe(true);
    expect(unplacedTaskATerms([], [], types)).toEqual([]);
  });

  it('merges a focused typing pass, replacing a conflicting prior type and ignoring illegal rows', () => {
    const prior: readonly Llms4olTriple[] = [
      triple('mm_topic_7252', 'instance-of', 'codelist_mm_topic'),
      triple('mm_topic_7252', 'is-a', 'context class'),
      triple('mm_topic_7252', 'instance-of', 'mm_topic_computational_co2'),
      triple('codelist_mm', 'is-a', 'codelist mm topic'),
    ];
    const typing: readonly Llms4olTriple[] = [
      triple('mm_topic_7252', 'instance-of', 'mm_topic_computational_co2'),
      triple('mm_topic_7252', 'instance-of', 'codelist_mm_topic'),
      triple('mm_topic_7252', 'is-a', 'ignored'),
      triple('undeclared', 'instance-of', 'codelist_mm_topic'),
      triple('codelist_mm', 'instance-of', 'not a type'),
    ];
    const merged = mergeTaskATermTypingPredictions(prior, typing, terms, types);
    expect(merged).toEqual([
      ['codelist mm', 'is-a', 'codelist mm topic'],
      ['mm topic 7252', 'instance-of', 'codelist mm topic'],
      ['mm topic 7252', 'is-a', 'context class'],
    ]);
    expect(Object.isFrozen(merged)).toBe(true);
    expect(mergeTaskATermTypingPredictions([], [], [], [])).toEqual([]);
  });
});

describe('the cost arithmetic', () => {
  it('guards the Flash line at Flash rates and the Pro line or unknown ids at the Pro ceiling', () => {
    expect(llms4olDeepSeekRates('deepseek-chat')).toEqual(LLMS4OL_DEEPSEEK_RATES);
    expect(llms4olDeepSeekRates('deepseek-flash')).toEqual(LLMS4OL_DEEPSEEK_RATES);
    expect(llms4olDeepSeekRates('DeepSeek-V4-Flash')).toEqual(LLMS4OL_DEEPSEEK_RATES);
    expect(llms4olDeepSeekRates('deepseek-v4-pro')).toEqual(LLMS4OL_DEEPSEEK_PRO_RATES);
    expect(llms4olDeepSeekRates('deepseek-reasoner')).toEqual(LLMS4OL_DEEPSEEK_PRO_RATES);
    expect(llms4olDeepSeekRates('custom-model')).toEqual(LLMS4OL_DEEPSEEK_PRO_RATES);
    expect(LLMS4OL_DEEPSEEK_PRO_RATES).toEqual({
      promptPerMillionCny: 9,
      completionPerMillionCny: 27,
    });
  });

  it('gives the reasoning line a chain-of-thought completion ceiling and keeps Flash at 600/900', () => {
    expect(llms4olMaxCompletionTokens('B', 'deepseek-chat')).toBe(600);
    expect(llms4olMaxCompletionTokens('A', 'deepseek-flash')).toBe(900);
    expect(llms4olMaxCompletionTokens('B', 'deepseek-v4-pro')).toBe(12288);
    expect(llms4olMaxCompletionTokens('A', 'deepseek-reasoner')).toBe(12288);
    expect(llms4olMaxCompletionTokens('A', 'custom-model')).toBe(12288);
  });

  it('widens the transport deadline and retry budget only for a reasoning line', () => {
    // Non-reasoning Flash keeps the adapter defaults so archived readings are unchanged.
    expect(llms4olTransportOptions('deepseek-chat', 'default', 'default')).toEqual({});
    expect(llms4olTransportOptions('deepseek-chat', 'disabled', 'high')).toEqual({});
    // Thinking mode, a Pro line without an explicit toggle, and a named effort all get the
    // thinking pair from reader-transport: 300 s per attempt plus the standard 120 s budget.
    const thinking = { timeoutMs: 300000, retryBudgetMs: 420000 };
    expect(llms4olTransportOptions('deepseek-chat', 'enabled', 'low')).toEqual(thinking);
    expect(llms4olTransportOptions('deepseek-v4-pro', 'default', 'default')).toEqual(thinking);
    expect(llms4olTransportOptions('deepseek-flash', 'default', 'high')).toEqual(thinking);
  });

  it('rounds token estimates up at one token per three characters', () => {
    expect(estimateTokenUpperBound('')).toBe(0);
    expect(estimateTokenUpperBound('abc')).toBe(1);
    expect(estimateTokenUpperBound('abcd')).toBe(2);
  });

  it('prices one million tokens at the declared rates', () => {
    expect(LLMS4OL_DEEPSEEK_RATES).toEqual({
      promptPerMillionCny: 2,
      completionPerMillionCny: 8,
    });
    expect(estimateCallCostCny(1_000_000, 1_000_000, LLMS4OL_DEEPSEEK_RATES)).toBe(10);
    expect(estimateCallCostCny(0, 0, LLMS4OL_DEEPSEEK_RATES)).toBe(0);
  });

  it('admits a call exactly on the budget ceiling and refuses one above it', () => {
    const rates = LLMS4OL_DEEPSEEK_RATES;
    expect(canAffordCall(0, 1, 500_000, 0, rates)).toBe(true);
    expect(canAffordCall(0, 1, 500_001, 0, rates)).toBe(false);
    // 0.1 + 0.2 = 0.30000000000000004 in binary floating point; the epsilon keeps it admitted.
    const fractional = { promptPerMillionCny: 1, completionPerMillionCny: 1 };
    expect(canAffordCall(0.1, 0.3, 200_000, 0, fractional)).toBe(true);
    expect(canAffordCall(0.1, 0.3, 200_001, 0, fractional)).toBe(false);
  });
});

describe('the fuzzy graph similarity', () => {
  it('matches RapidFuzz fuzz.ratio on Indel similarity, including empty and code-point cases', () => {
    expect(llms4olFuzzyRatio('same', 'same')).toBe(1);
    expect(llms4olFuzzyRatio('', '')).toBe(1);
    expect(llms4olFuzzyRatio('', 'x')).toBe(0);
    expect(llms4olFuzzyRatio('x', '')).toBe(0);
    // abc vs abd: LCS is 2, code-point lengths 3 and 3 -> 2 * 2 / 6.
    expect(llms4olFuzzyRatio('abc', 'abd')).toBeCloseTo(2 / 3, 12);
    // One extra character on a 14/15 pair: 1 - 1 / 29.
    expect(llms4olFuzzyRatio('this is a test', 'this is a test!')).toBeCloseTo(28 / 29, 12);
    // Astral symbols are one code point each in Python, so they must count as one here too.
    expect(llms4olFuzzyRatio('😀', '😀a')).toBeCloseTo(2 / 3, 12);
  });

  it('substitutes a gold triple for a near match above the threshold and keeps others', () => {
    const gold = [triple('cherry', 'is-a', 'fruit')];
    const predicted = [triple('cherries', 'is-a', 'fruit')];
    // cherry vs cherries: LCS 6 over lengths 6 and 8 -> 6/7; triple similarity (6/7 + 1 + 1) / 3.
    const aligned = alignPredictedTriplesFuzzy(gold, predicted);
    expect(aligned).toEqual([['cherry', 'is-a', 'fruit']]);
    const fuzzy = scoreLlms4olCaseFuzzy(gold, predicted);
    expect(fuzzy.graph.graphSimilarity).toBe(1);
    // The task-group rows stay on the exact predictions, so the near match is still a miss there.
    expect(fuzzy.groups.taxonomy.f1).toBe(0);
    // Exact scoring of the same pair stays below 1, proving the alignment did the work.
    expect(scoreLlms4olCase(gold, predicted).graph.graphSimilarity).toBeLessThan(1);
  });

  it('respects an explicit threshold and leaves low-similarity predictions unchanged', () => {
    const gold = [triple('cherry', 'is-a', 'fruit')];
    const predicted = [triple('cherries', 'is-a', 'fruit')];
    expect(alignPredictedTriplesFuzzy(gold, predicted, 0.99)).toEqual([
      ['cherries', 'is-a', 'fruit'],
    ]);
    const far = [triple('zzz', 'is-a', 'fruit')];
    expect(alignPredictedTriplesFuzzy(gold, far)).toEqual([['zzz', 'is-a', 'fruit']]);
    expect(LLMS4OL_FUZZY_THRESHOLD).toBe(0.9);
  });

  it('returns normalised predictions when either side is empty', () => {
    expect(alignPredictedTriplesFuzzy([], [triple(' A ', ' is-a ', ' B ')])).toEqual([
      ['a', 'is-a', 'b'],
    ]);
    expect(alignPredictedTriplesFuzzy([triple('a', 'is-a', 'b')], [])).toEqual([]);
  });

  it('covers both rectangular orientations and equal-cost tie paths', () => {
    // One prediction against two gold triples (rows < columns): unassigned gold columns are skipped.
    const goldTwo = [triple('a', 'is-a', 'b'), triple('c', 'is-a', 'd')];
    const predOne = [triple('c', 'is-a', 'd')];
    expect(alignPredictedTriplesFuzzy(goldTwo, predOne)).toEqual([['c', 'is-a', 'd']]);

    // Two predictions against one gold triple (rows > columns): the transposed path picks one row.
    const goldOne = [triple('a', 'is-a', 'b')];
    const predTwo = [triple('a', 'is-a', 'b'), triple('z', 'is-a', 'y')];
    expect(alignPredictedTriplesFuzzy(goldOne, predTwo)).toEqual([
      ['a', 'is-a', 'b'],
      ['z', 'is-a', 'y'],
    ]);

    // Identical rows and columns force equal minimum values and repeated augmenting paths.
    const goldSame = [triple('a', 'is-a', 'b'), triple('a', 'is-a', 'b')];
    const predSame = [triple('a', 'is-a', 'b'), triple('a', 'is-a', 'b')];
    expect(alignPredictedTriplesFuzzy(goldSame, predSame)).toEqual(goldSame);
  });

  it('scores a dataset under the fuzzy family when asked, keeping exact as the default', () => {
    const cases = [
      { id: 'one', task: 'B' as const, gold: [triple('cherry', 'is-a', 'fruit')] },
      { id: 'absent', task: 'B' as const, gold: [triple('c', 'is-a', 'd')] },
    ];
    const predictions = new Map<string, readonly Llms4olTriple[]>([
      ['one', [triple('cherries', 'is-a', 'fruit')]],
    ]);
    // 'absent' has no prediction and scores empty, so the macro mean is (1 + 0) / 2.
    const fuzzy = scoreLlms4olDataset('B', cases, predictions, { family: 'fuzzy' });
    expect(fuzzy.family).toBe('fuzzy');
    expect(fuzzy.cases[0]!.missingPrediction).toBe(true);
    expect(fuzzy.totals.macroGraph.graphSimilarity).toBe(0.5);
    const exact = scoreLlms4olDataset('B', cases, predictions);
    expect(exact.family).toBe('exact');
    expect(exact.totals.macroGraph.graphSimilarity).toBeLessThan(0.5);
    const strict = scoreLlms4olDataset('B', cases, predictions, {
      family: 'fuzzy',
      fuzzyThreshold: 0.99,
    });
    expect(strict.totals.macroGraph.graphSimilarity).toBeLessThan(0.5);
  });
});
describe('the semantic graph similarity', () => {
  const table: Llms4olEmbeddingTable = new Map<string, readonly number[]>([
    ['cherry', [2, 0]],
    ['cherries', [1.98, 0.2]],
    ['is-a', [0, 1]],
    ['fruit', [0, 3]],
    ['zzz', [-2, 0]],
  ]);

  it('computes cosine similarity for unnormalised vectors, zero vectors and dimension mismatches', () => {
    expect(llms4olCosineSimilarity([2, 0], [3, 0])).toBeCloseTo(1, 12);
    expect(llms4olCosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(llms4olCosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(llms4olCosineSimilarity([1, 0], [0, 0])).toBe(0);
    expect(() => llms4olCosineSimilarity([1, 0], [1, 0, 0])).toThrow(
      'embedding dimensions differ: 2 vs 3',
    );
  });

  it('substitutes a gold triple for a cosine near match at the official 0.90 threshold', () => {
    const gold = [triple('cherry', 'is-a', 'fruit')];
    const predicted = [triple('cherries', 'is-a', 'fruit')];
    // cherries vs cherry: 1.98*2 / (2 * sqrt(1.98^2 + 0.2^2)) ~= 0.9949; relation and object 1.
    expect(alignPredictedTriplesSemantic(gold, predicted, table)).toEqual([
      ['cherry', 'is-a', 'fruit'],
    ]);
    const fuzzy = scoreLlms4olCaseSemantic(gold, predicted, table);
    expect(fuzzy.graph.graphSimilarity).toBe(1);
    // Task rows stay on the exact predictions, so the near match is still a miss there.
    expect(fuzzy.groups.taxonomy.f1).toBe(0);
    expect(scoreLlms4olCase(gold, predicted).graph.graphSimilarity).toBeLessThan(1);
    expect(LLMS4OL_SEMANTIC_THRESHOLD).toBe(0.9);
  });

  it('respects a stricter threshold and keeps low-similarity predictions as written', () => {
    const gold = [triple('cherry', 'is-a', 'fruit')];
    const predicted = [triple('cherries', 'is-a', 'fruit')];
    expect(alignPredictedTriplesSemantic(gold, predicted, table, 0.999)).toEqual([
      ['cherries', 'is-a', 'fruit'],
    ]);
    const far = [triple('zzz', 'is-a', 'fruit')];
    expect(alignPredictedTriplesSemantic(gold, far, table)).toEqual([['zzz', 'is-a', 'fruit']]);
    expect(
      scoreLlms4olCaseSemantic(gold, predicted, table, 0.999).graph.graphSimilarity,
    ).toBeLessThan(1);
  });

  it('normalises and returns predictions unchanged when either side is empty', () => {
    expect(alignPredictedTriplesSemantic([], [triple(' A ', ' is-a ', ' B ')], new Map())).toEqual([
      ['a', 'is-a', 'b'],
    ]);
    expect(alignPredictedTriplesSemantic([triple('a', 'is-a', 'b')], [], table)).toEqual([]);
  });

  it('refuses a table that lacks a term on either side of the alignment', () => {
    const gold = [triple('cherry', 'is-a', 'fruit')];
    expect(() =>
      alignPredictedTriplesSemantic(gold, [triple('unknown', 'is-a', 'fruit')], table),
    ).toThrow('embedding table has no vector for term "unknown"');
    expect(() =>
      alignPredictedTriplesSemantic(
        [triple('missing', 'is-a', 'fruit')],
        [triple('cherries', 'is-a', 'fruit')],
        table,
      ),
    ).toThrow('embedding table has no vector for term "missing"');
  });

  it('scores a dataset under the semantic family and refuses to run without a table', () => {
    const cases = [
      { id: 'one', task: 'B' as const, gold: [triple('cherry', 'is-a', 'fruit')] },
      { id: 'absent', task: 'B' as const, gold: [triple('c', 'is-a', 'd')] },
    ];
    const predictions = new Map<string, readonly Llms4olTriple[]>([
      ['one', [triple('cherries', 'is-a', 'fruit')]],
    ]);
    expect(() => scoreLlms4olDataset('B', cases, predictions, { family: 'semantic' })).toThrow(
      'semantic scoring needs an embedding table',
    );
    const semantic = scoreLlms4olDataset('B', cases, predictions, {
      family: 'semantic',
      embeddings: table,
    });
    expect(semantic.family).toBe('semantic');
    expect(semantic.cases[0]!.missingPrediction).toBe(true);
    expect(semantic.totals.macroGraph.graphSimilarity).toBe(0.5);
    const strict = scoreLlms4olDataset('B', cases, predictions, {
      family: 'semantic',
      embeddings: table,
      semanticThreshold: 0.999,
    });
    expect(strict.totals.macroGraph.graphSimilarity).toBeLessThan(0.5);
  });
});

describe('the closed relation and typing-role constraints', () => {
  it('allows the core pair plus any relation the given ontology already uses', () => {
    expect(allowedRelationVocabulary([])).toEqual(['is-a', 'instance-of']);
    expect(
      allowedRelationVocabulary([
        triple('a', 'is-a', 'b'),
        triple('c', 'disjoint-with', 'd'),
        triple('e', 'Part-Of', 'f'),
        triple('g', 'disjoint-with', 'h'),
      ]),
    ).toEqual(['is-a', 'instance-of', 'disjoint-with', 'part-of']);
  });

  it('drops relations outside the closed set and sorts the rest', () => {
    const kept = constrainPredictedOntology(
      [
        triple('a', 'part-of', 'b'),
        triple('A', 'IS-A', 'B'),
        triple('c', 'instance-of', 'D'),
        triple('a', 'is-a', 'b'),
      ],
      { allowedRelations: ['is-a', 'instance-of'] },
    );
    expect(kept).toEqual([
      ['a', 'is-a', 'b'],
      ['c', 'instance-of', 'd'],
    ]);
  });

  it('drops an instance-of whose subject is a declared type but keeps one over a term', () => {
    const kept = constrainPredictedOntology(
      [
        triple('animal', 'instance-of', 'mammal'),
        triple('rex', 'instance-of', 'animal'),
        triple('animal', 'is-a', 'mammal'),
      ],
      { allowedRelations: ['is-a', 'instance-of'], declaredTypes: [' Mammal ', 'animal'] },
    );
    expect(kept).toEqual([
      ['animal', 'is-a', 'mammal'],
      ['rex', 'instance-of', 'animal'],
    ]);
  });

  it('closes both endpoints to the declared vocabulary when one is passed', () => {
    const kept = constrainPredictedOntology(
      [
        triple('alpha', 'is-a', 'Beta'),
        triple('alpha', 'is-a', 'free phrase'),
        triple('free phrase', 'instance-of', 'beta'),
        triple('alpha', 'is-a', 'beta'),
      ],
      { declaredVocabulary: ['Alpha', ' beta '] },
    );
    expect(kept).toEqual([['alpha', 'is-a', 'beta']]);
  });

  it('leaves both constraints off when neither is passed', () => {
    const all = [triple('a', 'part-of', 'b'), triple('c', 'instance-of', 'd')];
    expect(constrainPredictedOntology(all, {})).toEqual([
      ['a', 'part-of', 'b'],
      ['c', 'instance-of', 'd'],
    ]);
  });

  it('keeps the recorded prompt while exporting the core relation pair', () => {
    expect(LLMS4OL_CORE_RELATIONS).toEqual(['is-a', 'instance-of']);
    const a = buildLlms4olPrompt('A', { context: 'x', terms: [], types: ['T'] });
    expect(a.system).toContain('"is-a"');
    expect(a.system).toContain('"instance-of"');
  });
});
