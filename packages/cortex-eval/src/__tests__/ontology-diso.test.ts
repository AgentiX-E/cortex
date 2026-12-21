/**
 * The OAEI DISO scorer: partiality-corrected precision, dual references and the two averages.
 *
 * Every count is worked through by hand on small fixtures; the shape follows the official
 * `scripts/score_global.py` line by line so a local report and the organisers' scorer agree.
 */

import { describe, expect, it } from 'vitest';

import {
  aggregateDiso,
  extendDisoPropertyPairs,
  scoreDisoDataset,
  scoreDisoPair,
  type DisoDataset,
  type DisoPair,
  type DisoPropertyRecord,
} from '../ontology-diso.js';

const S = 'http://s.example/onto#';
const T = 'http://t.example/onto#';

function pairs(...entries: readonly (readonly [string, string])[]): DisoPair[] {
  return entries.map(([source, target]) => ({ source, target }));
}

const dataset: DisoDataset = {
  cases: [
    {
      id: 'thinkhome-brick',
      source: 'thinkhome',
      target: 'brick',
      rplus: pairs([`${S}A`, `${T}A`], [`${S}B`, `${T}B`]),
      rapprox: pairs([`${S}A`, `${T}A`], [`${S}B`, `${T}B`], [`${S}C`, `${T}C`]),
    },
    {
      id: 'jc3iedm-mio',
      source: 'jc3iedm',
      target: 'mio',
      rplus: pairs([`${S}D`, `${T}D`]),
      rapprox: pairs([`${S}D`, `${T}D`]),
    },
  ],
};

describe('scoreDisoPair', () => {
  it('scores a reference against itself as P = R = F1 = 1', () => {
    const reference = pairs([`${S}A`, `${T}A`], [`${S}B`, `${T}B`]);
    const score = scoreDisoPair(reference, reference);
    expect(score).toEqual({
      predicted: 2,
      judgeable: 2,
      reference: 2,
      tp: 2,
      precision: 1,
      recall: 1,
      f1: 1,
    });
  });

  it('keeps a covered but wrong prediction in the precision denominator', () => {
    // (A, X) touches covered entity A, so it is judged and counts as a false positive; (U, V)
    // touches nothing the reference mentions and leaves the denominator entirely.
    const predicted = pairs([`${S}A`, `${T}X`], [`${S}U`, `${T}V`]);
    const reference = pairs([`${S}A`, `${T}A`], [`${S}B`, `${T}B`]);
    const score = scoreDisoPair(predicted, reference);
    expect(score).toEqual({
      predicted: 2,
      judgeable: 1,
      reference: 2,
      tp: 0,
      precision: 0,
      recall: 0,
      f1: 0,
    });
  });

  it('judges a prediction when only the target side is covered', () => {
    const predicted = pairs([`${S}U`, `${T}A`], [`${S}V`, `${T}Z`]);
    const reference = pairs([`${S}A`, `${T}A`]);
    const score = scoreDisoPair(predicted, reference);
    expect(score.judgeable).toBe(1);
    expect(score.predicted).toBe(2);
    expect(score.tp).toBe(0);
  });

  it('counts a true positive and a judged false positive into precision and recall', () => {
    const predicted = pairs([`${S}A`, `${T}A`], [`${S}B`, `${T}X`]);
    const reference = pairs([`${S}A`, `${T}A`], [`${S}B`, `${T}B`], [`${S}C`, `${T}C`]);
    const score = scoreDisoPair(predicted, reference);
    expect(score.tp).toBe(1);
    expect(score.judgeable).toBe(2);
    expect(score.precision).toBeCloseTo(0.5, 12);
    expect(score.recall).toBeCloseTo(1 / 3, 12);
    expect(score.f1).toBeCloseTo((2 * 0.5 * (1 / 3)) / (0.5 + 1 / 3), 12);
  });

  it('deduplicates both sides and does not score a reversed pair', () => {
    const predicted = pairs([`${S}A`, `${T}A`], [`${S}A`, `${T}A`], [`${T}A`, `${S}A`]);
    const reference = pairs([`${S}A`, `${T}A`], [`${S}A`, `${T}A`]);
    const score = scoreDisoPair(predicted, reference);
    expect(score.predicted).toBe(2);
    // The reversed pair touches covered entities on both sides, so it is judged and is wrong.
    // The reversed pair touches no covered entity on its own sides, so it leaves the
    // judgeable denominator: coverage is directional, as in the official scorer.
    expect(score.judgeable).toBe(1);
    expect(score.tp).toBe(1);
    expect(score.precision).toBe(1);
    expect(score.recall).toBe(1);
  });

  it('orders two pairs from the same source by their target', () => {
    // Two distinct predictions share a source, so the sort reaches the target comparison; the
    // counts are unaffected by order, but the canonical order is what makes the report stable.
    const score = scoreDisoPair(
      pairs([`${S}A`, `${T}B`], [`${S}A`, `${T}A`]),
      pairs([`${S}A`, `${T}A`]),
    );
    expect(score.predicted).toBe(2);
    expect(score.judgeable).toBe(2);
    expect(score.tp).toBe(1);
    expect(score.precision).toBeCloseTo(0.5, 12);
  });

  it('states zero precision when nothing is judgeable and zero recall when the reference is empty', () => {
    const onlyUnjudgeable = scoreDisoPair(pairs([`${S}U`, `${T}V`]), pairs([`${S}A`, `${T}A`]));
    expect(onlyUnjudgeable).toEqual({
      predicted: 1,
      judgeable: 0,
      reference: 1,
      tp: 0,
      precision: 0,
      recall: 0,
      f1: 0,
    });
    const emptyReference = scoreDisoPair(pairs([`${S}U`, `${T}V`]), []);
    expect(emptyReference).toEqual({
      predicted: 1,
      judgeable: 0,
      reference: 0,
      tp: 0,
      precision: 0,
      recall: 0,
      f1: 0,
    });
    const emptyBoth = scoreDisoPair([], []);
    expect(emptyBoth.predicted).toBe(0);
    expect(emptyBoth.f1).toBe(0);
  });
});

describe('aggregateDiso', () => {
  it('pools counts for the micro average and averages pairs for the macro average', () => {
    const big = scoreDisoPair(
      pairs([`${S}A`, `${T}A`]),
      pairs([`${S}A`, `${T}A`], [`${S}B`, `${T}B`]),
    );
    const small = scoreDisoPair([], pairs([`${S}C`, `${T}C`]));
    const aggregate = aggregateDiso([big, small]);
    expect(aggregate.pairCount).toBe(2);
    // pooled: tp=1, judgeable=1, reference=3
    expect(aggregate.micro.tp).toBe(1);
    expect(aggregate.micro.judgeable).toBe(1);
    expect(aggregate.micro.reference).toBe(3);
    expect(aggregate.micro.predicted).toBe(1);
    expect(aggregate.micro.precision).toBe(1);
    expect(aggregate.micro.recall).toBeCloseTo(1 / 3, 12);
    // macro: mean of pair-level values, so the empty pair weighs as much as the big one
    expect(aggregate.macro.precision).toBeCloseTo(0.5, 12);
    expect(aggregate.macro.recall).toBeCloseTo(0.25, 12);
    expect(aggregate.macro.f1).toBeCloseTo(1 / 3, 12);
  });

  it('refuses an aggregate over no pair', () => {
    expect(() => aggregateDiso([])).toThrow('no pair');
  });
});

describe('scoreDisoDataset', () => {
  it('reports each pair against both references and aggregates each reference separately', () => {
    const report = scoreDisoDataset(dataset, {
      'thinkhome-brick': pairs([`${S}A`, `${T}A`], [`${S}B`, `${T}B`]),
      'jc3iedm-mio': pairs([`${S}D`, `${T}D`]),
    });
    expect(report.pairs.map((pair) => pair.id)).toEqual(['jc3iedm-mio', 'thinkhome-brick']);
    const thinkhome = report.pairs.find((pair) => pair.id === 'thinkhome-brick');
    expect(thinkhome?.rplus.f1).toBe(1);
    expect(thinkhome?.rapprox.tp).toBe(2);
    expect(thinkhome?.rapprox.reference).toBe(3);
    expect(thinkhome?.rapprox.recall).toBeCloseTo(2 / 3, 12);
    expect(report.rplus.micro.f1).toBe(1);
    expect(report.rapprox.micro.reference).toBe(4);
    expect(report.rapprox.micro.tp).toBe(3);
    expect(report.rapprox.micro.recall).toBeCloseTo(0.75, 12);
  });

  it('names the pair whose prediction is missing instead of scoring it as empty', () => {
    expect(() => scoreDisoDataset(dataset, { 'thinkhome-brick': [] })).toThrow(
      'missing prediction for jc3iedm-mio',
    );
  });

  it('refuses a dataset with no case', () => {
    expect(() => scoreDisoDataset({ cases: [] }, {})).toThrow('at least one case');
  });
});

describe('extendDisoPropertyPairs', () => {
  function prop(id: string, label?: string, kind?: string): DisoPropertyRecord {
    return {
      id,
      ...(label === undefined ? {} : { label }),
      ...(kind === undefined ? {} : { kind }),
    };
  }
  const none = { sources: [], targets: [] };

  it('pairs a property that carries an auxiliary prefix with its bare counterpart', () => {
    const pairs = extendDisoPropertyPairs(
      [prop(`${S}member`, 'member', 'object')],
      [prop(`${T}hasMember`, 'hasMember', 'object')],
      none,
    );
    expect(pairs).toEqual([{ source: `${S}member`, target: `${T}hasMember` }]);
  });

  it('pairs two spellings that differ only in a linking particle', () => {
    const pairs = extendDisoPropertyPairs(
      [prop(`${S}locatedIn`, 'locatedIn', 'object')],
      [prop(`${T}locatedAt`, 'located at', 'object')],
      none,
    );
    expect(pairs).toEqual([{ source: `${S}locatedIn`, target: `${T}locatedAt` }]);
  });

  it('refuses a key that names more than one source or more than one target', () => {
    const twoSources = extendDisoPropertyPairs(
      [prop(`${S}a`, 'hasValue', 'datatype'), prop(`${S}b`, 'hasValue', 'datatype')],
      [prop(`${T}value`, 'value', 'datatype')],
      none,
    );
    expect(twoSources).toEqual([]);
    const twoTargets = extendDisoPropertyPairs(
      [prop(`${S}value`, 'value', 'datatype')],
      [prop(`${T}a`, 'value', 'datatype'), prop(`${T}b`, 'Value', 'datatype')],
      none,
    );
    expect(twoTargets).toEqual([]);
  });

  it('refuses a key whose two sides declare different property kinds', () => {
    const pairs = extendDisoPropertyPairs(
      [prop(`${S}locatedIn`, 'locatedIn', 'object')],
      [prop(`${T}locatedAt`, 'locatedAt', 'datatype')],
      none,
    );
    expect(pairs).toEqual([]);
  });

  it('leaves endpoints already matched by the base alignment alone, and requires a kind', () => {
    const alreadyMatched = extendDisoPropertyPairs(
      [prop(`${S}member`, 'member', 'object')],
      [prop(`${T}hasMember`, 'hasMember', 'object')],
      { sources: [`${S}member`], targets: [] },
    );
    expect(alreadyMatched).toEqual([]);
    const untyped = extendDisoPropertyPairs(
      [prop(`${S}member`, 'member')],
      [prop(`${T}hasMember`, 'hasMember', 'object')],
      none,
    );
    expect(untyped).toEqual([]);
  });

  it('falls back to the IRI local name when a property carries no label', () => {
    const hashed = extendDisoPropertyPairs(
      [prop(`${S}locatedIn`, undefined, 'object')],
      [prop(`${T}located at`, undefined, 'object'), prop(`${T}locatedAt`, 'located at', 'object')],
      none,
    );
    expect(hashed).toEqual([]);
    const suffixed = extendDisoPropertyPairs(
      [prop(`${S}member`, undefined, 'object')],
      [prop(`${T}hasMember`, undefined, 'object')],
      none,
    );
    expect(suffixed).toEqual([{ source: `${S}member`, target: `${T}hasMember` }]);
    const slash = extendDisoPropertyPairs(
      [prop('http://s.example/onto/locatedIn', undefined, 'object')],
      [prop('http://t.example/onto/locatedAt', undefined, 'object')],
      none,
    );
    expect(slash).toEqual([
      { source: 'http://s.example/onto/locatedIn', target: 'http://t.example/onto/locatedAt' },
    ]);
  });

  it('skips labels that yield no token and returns pairs in canonical order', () => {
    const noTokens = extendDisoPropertyPairs(
      [prop(`${S}a`, '---', 'object'), prop(`${S}b`, 'in', 'object')],
      [prop(`${T}a`, '---', 'object')],
      none,
    );
    expect(noTokens).toEqual([]);
    const ordered = extendDisoPropertyPairs(
      [prop(`${S}z`, 'member', 'object'), prop(`${S}a`, 'locatedIn', 'object')],
      [prop(`${T}hasMember`, 'hasMember', 'object'), prop(`${T}locatedAt`, 'locatedAt', 'object')],
      none,
    );
    expect(ordered).toEqual([
      { source: `${S}a`, target: `${T}locatedAt` },
      { source: `${S}z`, target: `${T}hasMember` },
    ]);
  });

  it('returns nothing for empty inputs', () => {
    expect(
      extendDisoPropertyPairs([], [prop(`${T}hasMember`, 'hasMember', 'object')], none),
    ).toEqual([]);
    expect(extendDisoPropertyPairs([prop(`${S}member`, 'member', 'object')], [], none)).toEqual([]);
  });
});
