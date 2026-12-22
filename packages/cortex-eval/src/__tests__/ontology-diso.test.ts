/**
 * The OAEI DISO scorer: partiality-corrected precision, dual references and the two averages.
 *
 * Every count is worked through by hand on small fixtures; the shape follows the official
 * `scripts/score_global.py` line by line so a local report and the organisers' scorer agree.
 */

import { describe, expect, it } from 'vitest';

import {
  aggregateDiso,
  extendDisoCaseVariantPairs,
  extendDisoClassAliasPairs,
  extendDisoHeadNounPairs,
  extendDisoLexicalVariantPairs,
  extendDisoSameNameCompletionPairs,
  extendDisoIndividualCanonicalSameNamePairs,
  extendDisoIndividualCanonicalMatchedNamePairs,
  extendDisoIndividualAliasPairs,
  extendDisoIndividualCanonicalTargetPairs,
  extendDisoIndividualClassPairs,
  extendDisoIndividualPropertyPairs,
  extendDisoPropertyPairs,
  scoreDisoDataset,
  scoreDisoPair,
  type DisoClassOntology,
  type DisoDataset,
  type DisoEntityOntology,
  type DisoIndividualClassOntology,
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

describe('extendDisoClassAliasPairs', () => {
  function ontology(
    classes: readonly { readonly id: string; readonly label?: string }[],
    classAliases?: Readonly<Record<string, readonly string[]>>,
  ): DisoClassOntology {
    return {
      document: { classes },
      ...(classAliases === undefined ? {} : { classAliases }),
    };
  }
  const none = { sources: [], targets: [] };

  it('pairs a source label with a target altLabel after folding', () => {
    const source = ontology([{ id: `${S}Town_hall`, label: 'Town hall' }]);
    const target = ontology([{ id: `${T}ont00000545`, label: 'Seat of Local Government' }], {
      [`${T}ont00000545`]: ['City Hall', 'Town Hall'],
    });
    expect(extendDisoClassAliasPairs(source, target, none)).toEqual([
      { source: `${S}Town_hall`, target: `${T}ont00000545` },
    ]);
  });

  it('pairs a source altLabel with a target label and with a target altLabel', () => {
    const source = ontology(
      [
        { id: `${S}a`, label: 'Alpha' },
        { id: `${S}b`, label: 'Beta' },
      ],
      { [`${S}a`]: ['Gamma'], [`${S}b`]: ['Delta'] },
    );
    const target = ontology(
      [
        { id: `${T}one`, label: 'Gamma' },
        { id: `${T}two`, label: 'Other' },
      ],
      { [`${T}two`]: ['delta'] },
    );
    expect(extendDisoClassAliasPairs(source, target, none)).toEqual([
      { source: `${S}a`, target: `${T}one` },
      { source: `${S}b`, target: `${T}two` },
    ]);
  });

  it('falls back to token keys and IRI local names when folded names differ', () => {
    const source = ontology([{ id: `${S}FooBar` }]);
    const target = ontology([{ id: `${T}named`, label: 'Unrelated' }], {
      [`${T}named`]: ['foo bar'],
    });
    expect(extendDisoClassAliasPairs(source, target, none)).toEqual([
      { source: `${S}FooBar`, target: `${T}named` },
    ]);
    const slash = ontology([{ id: 'http://s.example/onto/FooBar' }]);
    expect(extendDisoClassAliasPairs(slash, target, none)).toEqual([
      { source: 'http://s.example/onto/FooBar', target: `${T}named` },
    ]);
  });

  it('keeps folded matches ahead of token matches for the same source', () => {
    const source = ontology([{ id: `${S}FooBar`, label: 'FooBar' }]);
    const target = ontology(
      [
        { id: `${T}folded`, label: 'x' },
        { id: `${T}spaced`, label: 'y' },
      ],
      { [`${T}folded`]: ['foobar'], [`${T}spaced`]: ['foo bar'] },
    );
    expect(extendDisoClassAliasPairs(source, target, none)).toEqual([
      { source: `${S}FooBar`, target: `${T}folded` },
    ]);
  });

  it('refuses a key shared by more than one class on either side', () => {
    const twoSources = ontology([
      { id: `${S}a`, label: 'Shared' },
      { id: `${S}b`, label: 'Shared' },
    ]);
    const oneTarget = ontology([{ id: `${T}x`, label: 'Other' }], { [`${T}x`]: ['Shared'] });
    expect(extendDisoClassAliasPairs(twoSources, oneTarget, none)).toEqual([]);
    const oneSource = ontology([{ id: `${S}a`, label: 'Shared' }]);
    const twoTargets = ontology(
      [
        { id: `${T}x`, label: 'One' },
        { id: `${T}y`, label: 'Two' },
      ],
      { [`${T}x`]: ['Shared'], [`${T}y`]: ['shared'] },
    );
    expect(extendDisoClassAliasPairs(oneSource, twoTargets, none)).toEqual([]);
  });

  it('refuses a class whose names reach two classes at the same tier', () => {
    const source = ontology([{ id: `${S}a`, label: 'Alpha' }], { [`${S}a`]: ['Beta'] });
    const target = ontology(
      [
        { id: `${T}x`, label: 'Gamma' },
        { id: `${T}y`, label: 'Beta' },
      ],
      { [`${T}x`]: ['Alpha'] },
    );
    expect(extendDisoClassAliasPairs(source, target, none)).toEqual([]);
    const sharedTarget = ontology([{ id: `${T}x`, label: 'Other' }], {
      [`${T}x`]: ['Alpha', 'Beta'],
    });
    const twoSources = ontology([
      { id: `${S}a`, label: 'Alpha' },
      { id: `${S}b`, label: 'Beta' },
    ]);
    expect(extendDisoClassAliasPairs(twoSources, sharedTarget, none)).toEqual([]);
  });

  it('only proposes pairs where at least one name is an alias', () => {
    const source = ontology([{ id: `${S}a`, label: 'Same' }]);
    const target = ontology([{ id: `${T}b`, label: 'Same' }]);
    expect(extendDisoClassAliasPairs(source, target, none)).toEqual([]);
  });

  it('leaves endpoints already matched by the base alignment alone', () => {
    const source = ontology([{ id: `${S}a`, label: 'Town hall' }]);
    const target = ontology([{ id: `${T}b`, label: 'Seat' }], { [`${T}b`]: ['Town Hall'] });
    expect(extendDisoClassAliasPairs(source, target, { sources: [`${S}a`], targets: [] })).toEqual(
      [],
    );
    expect(extendDisoClassAliasPairs(source, target, { sources: [], targets: [`${T}b`] })).toEqual(
      [],
    );
  });

  it('skips self-correspondence, blank names, duplicates and malformed aliases', () => {
    const shared = 'http://shared.example#Thing';
    const selfSource = ontology([{ id: shared, label: 'Town hall' }]);
    const selfTarget = ontology([{ id: shared, label: 'Seat' }], { [shared]: ['Town Hall'] });
    expect(extendDisoClassAliasPairs(selfSource, selfTarget, none)).toEqual([]);
    const blank = ontology([{ id: `${S}` }, { id: `${S}a`, label: '  ' }]);
    const punctuation = ontology([{ id: `${T}---`, label: '---' }], { [`${T}---`]: ['Town hall'] });
    expect(extendDisoClassAliasPairs(blank, punctuation, none)).toEqual([]);
    const source = ontology([{ id: `${S}a`, label: 'Town hall' }]);
    const target = ontology([{ id: `${T}b`, label: 'Seat' }], {
      [`${T}b`]: ['Town Hall', 'Town Hall', '   ', 7 as unknown as string, ''],
    });
    expect(extendDisoClassAliasPairs(source, target, none)).toEqual([
      { source: `${S}a`, target: `${T}b` },
    ]);
    const malformed = {
      document: { classes: [{ id: `${T}b`, label: 'Seat' }] },
      classAliases: { [`${T}b`]: 'Town Hall' as unknown as readonly string[] },
    };
    expect(extendDisoClassAliasPairs(source, malformed, none)).toEqual([]);
  });

  it('sorts multiple pairs canonically and returns nothing for empty inputs', () => {
    const source = ontology([
      { id: `${S}z`, label: 'Zulu' },
      { id: `${S}a`, label: 'Alpha' },
    ]);
    const target = ontology(
      [
        { id: `${T}y`, label: 'One' },
        { id: `${T}a`, label: 'Two' },
      ],
      { [`${T}y`]: ['Zulu'], [`${T}a`]: ['Alpha'] },
    );
    expect(extendDisoClassAliasPairs(source, target, none)).toEqual([
      { source: `${S}a`, target: `${T}a` },
      { source: `${S}z`, target: `${T}y` },
    ]);
    expect(extendDisoClassAliasPairs(ontology([]), target, none)).toEqual([]);
    expect(extendDisoClassAliasPairs(source, ontology([]), none)).toEqual([]);
  });
});

describe('extendDisoIndividualClassPairs', () => {
  function ontology(
    classes: readonly { readonly id: string; readonly label?: string }[],
    individuals: readonly { readonly id: string; readonly label?: string }[],
  ): DisoIndividualClassOntology {
    return { document: { classes }, individuals };
  }
  const none = { sources: [], targets: [] };

  it('pairs a source individual with an unoccupied target class after folding', () => {
    const source = ontology([], [{ id: `${S}COIL`, label: 'COIL' }]);
    const target = ontology(
      [
        { id: `${T}Coil`, label: '  Coil  ' },
        { id: `${T}Other`, label: 'Other' },
        { id: `${T}#`, label: '   ' },
      ],
      [],
    );
    expect(extendDisoIndividualClassPairs(source, target, none)).toEqual([
      { source: `${S}COIL`, target: `${T}Coil` },
    ]);
  });

  it('leaves a target class already matched by the class zone alone', () => {
    const source = ontology([], [{ id: `${S}Action`, label: 'Action' }]);
    const target = ontology([{ id: `${T}Action`, label: 'Action' }], []);
    expect(
      extendDisoIndividualClassPairs(source, target, { sources: [], targets: [`${T}Action`] }),
    ).toEqual([]);
  });

  it('refuses a folded name shared by two source individuals', () => {
    const source = ontology(
      [],
      [
        { id: `${S}a`, label: 'Coil' },
        { id: `${S}b`, label: ' coil ' },
      ],
    );
    const target = ontology([{ id: `${T}Coil`, label: 'Coil' }], []);
    expect(extendDisoIndividualClassPairs(source, target, none)).toEqual([]);
  });

  it('pairs one source individual with every unoccupied same-named target class', () => {
    const source = ontology([], [{ id: `${S}REGION`, label: 'REGION' }]);
    const target = ontology(
      [
        { id: `${T}b`, label: 'Region' },
        { id: `${T}a`, label: 'REGION' },
      ],
      [],
    );
    expect(extendDisoIndividualClassPairs(source, target, none)).toEqual([
      { source: `${S}REGION`, target: `${T}a` },
      { source: `${S}REGION`, target: `${T}b` },
    ]);
  });

  it('allows a source individual that is already matched to a target individual', () => {
    const source = ontology([], [{ id: `${S}COIL`, label: 'COIL' }]);
    const target = ontology([{ id: `${T}Coil`, label: 'Coil' }], []);
    expect(
      extendDisoIndividualClassPairs(source, target, { sources: [`${S}COIL`], targets: [] }),
    ).toEqual([{ source: `${S}COIL`, target: `${T}Coil` }]);
  });

  it('falls back to the local name when a label is missing or blank', () => {
    const source = ontology([], [{ id: `${S}Safe` }, { id: `${S}   ` }]);
    const target = ontology([{ id: `${T}safe`, label: 'Safe' }], []);
    expect(extendDisoIndividualClassPairs(source, target, none)).toEqual([
      { source: `${S}Safe`, target: `${T}safe` },
    ]);
  });

  it('skips self-correspondence and returns nothing for empty inputs', () => {
    const shared = 'http://shared.example#Thing';
    const source = ontology([], [{ id: shared, label: 'Thing' }]);
    const target = ontology([{ id: shared, label: 'Thing' }], []);
    expect(extendDisoIndividualClassPairs(source, target, none)).toEqual([]);
    expect(extendDisoIndividualClassPairs(ontology([], []), target, none)).toEqual([]);
    expect(extendDisoIndividualClassPairs(source, ontology([], []), none)).toEqual([]);
  });
});

describe('extendDisoCaseVariantPairs', () => {
  function ontology(
    classes: readonly { readonly id: string; readonly label?: string }[],
    individuals: readonly { readonly id: string; readonly label?: string }[],
  ): DisoEntityOntology {
    return { document: { classes }, individuals };
  }
  const none = { sources: [], targets: [] };

  it('pairs a unique source with the single unclaimed same-kind target of a different raw spelling', () => {
    const source = ontology([{ id: `${S}PERSON`, label: 'PERSON' }], []);
    const target = ontology(
      [
        { id: `${T}Person`, label: 'Person' },
        { id: `${T}Other`, label: 'Other' },
      ],
      [],
    );
    expect(extendDisoCaseVariantPairs(source, target, none)).toEqual([
      { source: `${S}PERSON`, target: `${T}Person` },
    ]);
  });

  it('leaves raw identical names alone and ignores a claimed target', () => {
    const source = ontology([{ id: `${S}Shop`, label: 'Shop' }], []);
    const target = ontology([{ id: `${T}Shop`, label: 'Shop' }], []);
    expect(extendDisoCaseVariantPairs(source, target, none)).toEqual([]);
    const variant = ontology([], [{ id: `${T}Liquid`, label: 'Liquid' }]);
    const liquid = ontology([], [{ id: `${S}LIQUID`, label: 'LIQUID' }]);
    expect(
      extendDisoCaseVariantPairs(liquid, variant, {
        sources: [`${S}LIQUID`],
        targets: [`${T}Liquid`],
      }),
    ).toEqual([]);
    const classVariant = ontology([{ id: `${S}PERSON`, label: 'PERSON' }], []);
    const classTarget = ontology([{ id: `${T}Person`, label: 'Person' }], []);
    expect(
      extendDisoCaseVariantPairs(classVariant, classTarget, {
        sources: [],
        targets: [`${T}Person`],
      }),
    ).toEqual([]);
  });

  it('refuses a folded name shared by two source entities of either kind', () => {
    const source = ontology([{ id: `${S}a`, label: 'Air' }], [{ id: `${S}b`, label: ' air ' }]);
    const target = ontology([], [{ id: `${T}Air`, label: 'AIR' }]);
    expect(extendDisoCaseVariantPairs(source, target, none)).toEqual([]);
  });

  it('requires the two endpoints to have the same kind', () => {
    const source = ontology([], [{ id: `${S}AIR`, label: 'AIR' }]);
    const target = ontology([{ id: `${T}Air`, label: 'Air' }], []);
    expect(extendDisoCaseVariantPairs(source, target, none)).toEqual([]);
  });

  it('refuses a target key with two unclaimed candidates', () => {
    const source = ontology([], [{ id: `${S}VOLUME`, label: 'VOLUME' }]);
    const target = ontology(
      [],
      [
        { id: `${T}Volume`, label: 'Volume' },
        { id: `${T}volume`, label: 'volume' },
      ],
    );
    expect(extendDisoCaseVariantPairs(source, target, none)).toEqual([]);
  });

  it('falls back to the local name, skips self-pairs and returns nothing for empty inputs', () => {
    const shared = 'http://shared.example#Thing';
    const source = ontology(
      [{ id: shared }, { id: `${S}`, label: '   ' }],
      [{ id: `${S}localonly` }],
    );
    const target = ontology(
      [{ id: shared, label: 'thing' }],
      [{ id: `${T}LocalOnly`, label: 'LocalOnly' }],
    );
    expect(extendDisoCaseVariantPairs(source, target, none)).toEqual([
      { source: `${S}localonly`, target: `${T}LocalOnly` },
    ]);
    expect(extendDisoCaseVariantPairs(ontology([], []), target, none)).toEqual([]);
    expect(extendDisoCaseVariantPairs(source, ontology([], []), none)).toEqual([]);
  });
});

describe('extendDisoHeadNounPairs', () => {
  function ontology(
    classes: readonly { readonly id: string; readonly label?: string }[],
    individuals: readonly { readonly id: string; readonly label?: string }[],
  ): DisoEntityOntology {
    return { document: { classes }, individuals };
  }
  const none = { sources: [], targets: [] };

  it('pairs an unmatched source with the unclaimed same-kind target whose tokens are a proper subset', () => {
    const source = ontology([{ id: `${S}Air_compressor`, label: 'Air compressor' }], []);
    const target = ontology([{ id: `${T}Compressor`, label: 'Compressor' }], []);
    expect(extendDisoHeadNounPairs(source, target, none)).toEqual([
      { source: `${S}Air_compressor`, target: `${T}Compressor` },
    ]);
  });

  it('keeps only the maximum-overlap target of a source', () => {
    const source = ontology(
      [{ id: `${S}NetworkSecurityPolicyCode`, label: 'NetworkSecurityPolicyCode' }],
      [],
    );
    const target = ontology(
      [
        { id: `${T}NetworkSecurityPolicy`, label: 'NetworkSecurityPolicy' },
        { id: `${T}SecurityPolicy`, label: 'Security Policy' },
      ],
      [],
    );
    expect(extendDisoHeadNounPairs(source, target, none)).toEqual([
      { source: `${S}NetworkSecurityPolicyCode`, target: `${T}NetworkSecurityPolicy` },
    ]);
  });

  it('refuses a target that is the best candidate of two sources', () => {
    const source = ontology(
      [
        { id: `${S}Air_compressor`, label: 'Air compressor' },
        { id: `${S}Gas_compressor`, label: 'Gas compressor' },
      ],
      [],
    );
    const target = ontology([{ id: `${T}Compressor`, label: 'Compressor' }], []);
    expect(extendDisoHeadNounPairs(source, target, none)).toEqual([]);
  });

  it('requires the same kind, skips claimed sources and targets, and refuses self-pairs', () => {
    const source = ontology([{ id: `${S}DimmerSwitch`, label: 'DimmerSwitch' }], []);
    const classTarget = ontology([], [{ id: `${T}Dimmer`, label: 'Dimmer' }]);
    expect(extendDisoHeadNounPairs(source, classTarget, none)).toEqual([]);
    const target = ontology([{ id: `${T}Dimmer`, label: 'Dimmer' }], []);
    expect(
      extendDisoHeadNounPairs(source, target, { sources: [`${S}DimmerSwitch`], targets: [] }),
    ).toEqual([]);
    expect(
      extendDisoHeadNounPairs(source, target, { sources: [], targets: [`${T}Dimmer`] }),
    ).toEqual([]);
    const shared = 'http://shared.example#Switch';
    const selfSource = ontology([{ id: shared, label: 'On Off Switch' }], []);
    const selfTarget = ontology([{ id: shared, label: 'Switch' }], []);
    expect(extendDisoHeadNounPairs(selfSource, selfTarget, none)).toEqual([]);
  });

  it('splits camel-case and acronym boundaries and pairs individuals of the same kind', () => {
    const source = ontology(
      [],
      [
        { id: `${S}HTTPServer`, label: 'HTTPServer' },
        { id: `${S}DimmerSwitch`, label: 'DimmerSwitch' },
      ],
    );
    const target = ontology(
      [],
      [
        { id: `${T}Server`, label: 'Server' },
        { id: `${T}Dimmer`, label: 'Dimmer' },
      ],
    );
    expect(extendDisoHeadNounPairs(source, target, none)).toEqual([
      { source: `${S}DimmerSwitch`, target: `${T}Dimmer` },
      { source: `${S}HTTPServer`, target: `${T}Server` },
    ]);
  });

  it('falls back to the local name, skips over-long names and returns nothing for empty inputs', () => {
    const long = 'One Two Three Four Five Six Seven Eight Nine Ten Eleven';
    const source = ontology(
      [
        { id: `${S}Air_compressor` },
        { id: `${S}LongName`, label: long },
        { id: `${S}`, label: '   ' },
      ],
      [],
    );
    const target = ontology(
      [
        { id: `${T}Compressor`, label: 'Compressor' },
        { id: `${T}Eleven`, label: 'Eleven' },
        { id: `${T}`, label: '   ' },
      ],
      [],
    );
    expect(extendDisoHeadNounPairs(source, target, none)).toEqual([
      { source: `${S}Air_compressor`, target: `${T}Compressor` },
    ]);
    expect(extendDisoHeadNounPairs(ontology([], []), target, none)).toEqual([]);
    expect(extendDisoHeadNounPairs(source, ontology([], []), none)).toEqual([]);
  });

  it('drops a lower-overlap subset that appears after the best one', () => {
    const source = ontology([{ id: `${S}Alpha_Beta_Gamma`, label: 'Alpha Beta Gamma' }], []);
    const target = ontology(
      [
        { id: `${T}AlphaBeta`, label: 'Alpha Beta' },
        { id: `${T}Gamma`, label: 'Gamma' },
      ],
      [],
    );
    expect(extendDisoHeadNounPairs(source, target, none)).toEqual([
      { source: `${S}Alpha_Beta_Gamma`, target: `${T}AlphaBeta` },
    ]);
  });

  it('pairs an unmatched source with every unclaimed target sharing its best token set', () => {
    const source = ontology([{ id: `${S}Air_compressor`, label: 'Air compressor' }], []);
    const target = ontology(
      [
        { id: `${T}Compressor`, label: 'Compressor' },
        { id: `${T}compressor`, label: 'compressor' },
      ],
      [],
    );
    expect(extendDisoHeadNounPairs(source, target, none)).toEqual([
      { source: `${S}Air_compressor`, target: `${T}Compressor` },
      { source: `${S}Air_compressor`, target: `${T}compressor` },
    ]);
  });

  it('ignores a target whose token set is not a proper subset of the source', () => {
    const source = ontology([{ id: `${S}Shop`, label: 'Shop' }], []);
    const target = ontology(
      [
        { id: `${T}Shop`, label: 'Shop' },
        { id: `${T}ShopFront`, label: 'Shop Front' },
      ],
      [],
    );
    expect(extendDisoHeadNounPairs(source, target, none)).toEqual([]);
  });
});

describe('extendDisoLexicalVariantPairs', () => {
  function ontology(
    classes: readonly { readonly id: string; readonly label?: string }[],
    individuals: readonly { readonly id: string; readonly label?: string }[] = [],
  ): DisoEntityOntology {
    return { document: { classes }, individuals };
  }
  const none = { sources: [], targets: [] };

  it('pairs a single-token prefix abbreviation with a one-letter extension', () => {
    const source = ontology([{ id: `${S}GUARAN`, label: 'GUARAN' }]);
    const target = ontology([{ id: `${T}Guarani`, label: 'Guarani' }]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([
      { source: `${S}GUARAN`, target: `${T}Guarani` },
    ]);
  });

  it('refuses a prefix shorter than five letters or a wider gap', () => {
    const source = ontology([
      { id: `${S}AIDS`, label: 'AIDS' },
      { id: `${S}MONTEN`, label: 'MONTEN' },
    ]);
    const target = ontology([
      { id: `${T}Aid`, label: 'Aid' },
      { id: `${T}MONTENEGRO`, label: 'MONTENEGRO' },
    ]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([]);
  });

  it('pairs a single-character edit when both names are long enough and start alike', () => {
    const source = ontology([
      { id: `${S}Lightning`, label: 'Lightning' },
      { id: `${S}organise`, label: 'organise' },
    ]);
    const target = ontology([
      { id: `${T}Lighting`, label: 'Lighting' },
      { id: `${T}organize`, label: 'organize' },
    ]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([
      { source: `${S}Lightning`, target: `${T}Lighting` },
      { source: `${S}organise`, target: `${T}organize` },
    ]);
  });

  it('refuses short names, a different first letter and edits beyond one character', () => {
    const source = ontology([
      { id: `${S}Flood`, label: 'Flood' },
      { id: `${S}Heater`, label: 'Heater' },
      { id: `${S}abcdefgh`, label: 'abcdefgh' },
      { id: `${S}bcdefghi`, label: 'bcdefghi' },
      { id: `${S}Lightning`, label: 'Lightning' },
    ]);
    const target = ontology([
      { id: `${T}Floor`, label: 'Floor' },
      { id: `${T}Theater`, label: 'Theater' },
      { id: `${T}abcdxyzw`, label: 'abcdxyzw' },
      { id: `${T}bcdefgxyz`, label: 'bcdefgxyz' },
      { id: `${T}Lightningxy`, label: 'Lightningxy' },
    ]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([]);
  });

  it('pairs a multi-token inflection on one differing token', () => {
    const source = ontology([
      { id: `${S}OccupancyState`, label: 'OccupancyState' },
      { id: `${S}Transport_facility`, label: 'Transport facility' },
    ]);
    const target = ontology([
      { id: `${T}Occupancy_Status`, label: 'Occupancy Status' },
      { id: `${T}Transportation_Facility`, label: 'Transportation Facility' },
    ]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([
      { source: `${S}OccupancyState`, target: `${T}Occupancy_Status` },
      { source: `${S}Transport_facility`, target: `${T}Transportation_Facility` },
    ]);
  });

  it('refuses single-token inflections, weak shared prefixes and multi-token edits', () => {
    const source = ontology([
      { id: `${S}Status`, label: 'Status' },
      { id: `${S}Alpha_Brick`, label: 'Alpha Brick' },
      { id: `${S}Alpha_Beta`, label: 'Alpha Beta' },
      { id: `${S}OccupancyState`, label: 'OccupancyState' },
    ]);
    const target = ontology([
      { id: `${T}state`, label: 'state' },
      { id: `${T}Alpha_Bright`, label: 'Alpha Bright' },
      { id: `${T}Alpha_Bebra`, label: 'Alpha Bebra' },
      { id: `${T}Occupancy_Status_Extra`, label: 'Occupancy Status Extra' },
    ]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([]);
  });

  it('skips entities without an explicit label and punctuation-only labels', () => {
    const source = ontology([
      { id: `${S}Lightning` },
      { id: `${S}Punct`, label: '---' },
      { id: `${S}Blank`, label: '   ' },
    ]);
    const target = ontology([
      { id: `${T}Lighting`, label: 'Lighting' },
      { id: `${T}Punct`, label: '---' },
      { id: `${T}Blank`, label: '   ' },
    ]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([]);
  });

  it('refuses a target claimed by two sources and a source with two targets', () => {
    const source = ontology([
      { id: `${S}GUARAN`, label: 'GUARAN' },
      { id: `${S}GUARANX`, label: 'GUARANX' },
      { id: `${S}VANUAT`, label: 'VANUAT' },
    ]);
    const target = ontology([
      { id: `${T}Guarani`, label: 'Guarani' },
      { id: `${T}VANUATU`, label: 'VANUATU' },
      { id: `${T}VANUATO`, label: 'VANUATO' },
    ]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([]);
  });

  it('skips claimed sources and targets and refuses self-pairs', () => {
    const shared = 'http://shared.example#Lightning';
    const source = ontology(
      [{ id: `${S}GUARAN`, label: 'GUARAN' }],
      [{ id: `${S}Lightning`, label: 'Lightning' }],
    );
    const target = ontology(
      [{ id: `${T}Guarani`, label: 'Guarani' }],
      [{ id: shared, label: 'Lightning' }],
    );
    expect(
      extendDisoLexicalVariantPairs(source, target, {
        sources: [`${S}GUARAN`],
        targets: [],
      }),
    ).toEqual([]);
    expect(
      extendDisoLexicalVariantPairs(source, target, {
        sources: [],
        targets: [`${T}Guarani`],
      }),
    ).toEqual([]);
    const selfSource = ontology([], [{ id: shared, label: 'Lightning' }]);
    const selfTarget = ontology([], [{ id: shared, label: 'Lighting' }]);
    expect(extendDisoLexicalVariantPairs(selfSource, selfTarget, none)).toEqual([]);
  });

  it('proposes a one-letter extension once and returns nothing for empty inputs', () => {
    const source = ontology([{ id: `${S}Guaranix`, label: 'Guaranix' }]);
    const target = ontology([{ id: `${T}Guarani`, label: 'Guarani' }]);
    expect(extendDisoLexicalVariantPairs(source, target, none)).toEqual([
      { source: `${S}Guaranix`, target: `${T}Guarani` },
    ]);
    expect(extendDisoLexicalVariantPairs(ontology([]), target, none)).toEqual([]);
    expect(extendDisoLexicalVariantPairs(source, ontology([]), none)).toEqual([]);
  });
});

describe('extendDisoSameNameCompletionPairs', () => {
  type Entity = {
    readonly id: string;
    readonly label?: string;
    readonly subClassOf?: readonly string[];
  };
  function ontology(
    classes: readonly Entity[],
    individuals: readonly Entity[] = [],
  ): DisoEntityOntology {
    return { document: { classes }, individuals };
  }
  const none = { sources: [], targets: [] };

  it('expands a matched same-name source to another unclaimed same-kind target when the existing target has a named superclass', () => {
    const source = ontology([{ id: `${S}Space`, label: 'Space' }]);
    const target = ontology([
      { id: `${T}BrickSpace`, label: 'Space', subClassOf: [`${T}Location`] },
      { id: `${T}RecSpace`, label: 'Space' },
      { id: `${T}OtherRoom`, label: 'Room' },
    ]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}Space`],
        targets: [`${T}BrickSpace`],
        pairs: pairs([`${S}Space`, `${T}BrickSpace`]),
      }),
    ).toEqual([{ source: `${S}Space`, target: `${T}RecSpace` }]);
  });

  it('expands one anchored source to every unclaimed same-name target of the same kind', () => {
    // The references align a source such as `jc3iedm PERSON` to several same-named target classes,
    // so one matched source may claim every unclaimed same-kind target of its folded name.
    const source = ontology([{ id: `${S}Person`, label: 'PERSON' }]);
    const target = ontology([
      { id: `${T}ContactPerson`, label: 'Person', subClassOf: [`${T}Agent`] },
      { id: `${T}Person`, label: 'Person' },
      { id: `${T}WordnetPerson`, label: 'Person' },
      { id: `${T}Room`, label: 'Room' },
    ]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}Person`],
        targets: [`${T}ContactPerson`],
        pairs: pairs([`${S}Person`, `${T}ContactPerson`]),
      }),
    ).toEqual([
      { source: `${S}Person`, target: `${T}Person` },
      { source: `${S}Person`, target: `${T}WordnetPerson` },
    ]);
  });

  it('refuses to expand a match whose existing target is a hierarchy stub or whose pair data is absent', () => {
    const source = ontology([{ id: `${S}Person`, label: 'Person' }]);
    const target = ontology([
      { id: `${T}Person`, label: 'Person' },
      { id: `${T}RecPerson`, label: 'Person' },
    ]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}Person`],
        targets: [`${T}Person`],
        pairs: pairs([`${S}Person`, `${T}Person`]),
      }),
    ).toEqual([]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}Person`],
        targets: [`${T}Person`],
      }),
    ).toEqual([]);
  });

  it('refuses to expand across kinds and on a differing name', () => {
    const source = ontology([
      { id: `${S}Space`, label: 'Space' },
      { id: `${S}Room`, label: 'Room' },
    ]);
    const target = ontology(
      [
        { id: `${T}Space`, label: 'Space', subClassOf: [`${T}Location`] },
        { id: `${T}RecSpace`, label: 'Space' },
      ],
      [{ id: `${T}IndividualSpace`, label: 'Space' }],
    );
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}Space`],
        targets: [`${T}IndividualSpace`],
        pairs: pairs([`${S}Space`, `${T}IndividualSpace`]),
      }),
    ).toEqual([]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}Room`, `${S}Space`],
        targets: [`${T}Space`, `${T}RecSpace`],
        pairs: pairs([`${S}Room`, `${T}Space`], [`${S}Space`, `${T}RecSpace`]),
      }),
    ).toEqual([]);
  });

  it('refuses to expand onto a claimed target or a self pair', () => {
    const shared = `${S}Space`;
    const source = ontology([
      { id: `${S}Space`, label: 'Space' },
      { id: `${S}Room`, label: 'Room' },
    ]);
    const target = ontology([
      { id: `${T}BrickSpace`, label: 'Space', subClassOf: [`${T}Location`] },
      { id: `${T}RecSpace`, label: 'Space' },
      { id: shared, label: 'Space' },
    ]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}Space`],
        targets: [`${T}BrickSpace`, `${T}RecSpace`],
        pairs: pairs([`${S}Space`, `${T}BrickSpace`]),
      }),
    ).toEqual([]);
    const selfTarget = ontology([
      { id: `${T}BrickSpace`, label: 'Space', subClassOf: [`${T}Location`] },
      { id: `${S}Space`, label: 'Space' },
    ]);
    expect(
      extendDisoSameNameCompletionPairs(source, selfTarget, {
        sources: [`${S}Space`],
        targets: [`${T}BrickSpace`],
        pairs: pairs([`${S}Space`, `${T}BrickSpace`]),
      }),
    ).toEqual([]);
  });

  it('refuses an extra target that two matched same-name sources propose', () => {
    const source = ontology([
      { id: `${S}SpaceOne`, label: 'Space' },
      { id: `${S}SpaceTwo`, label: 'Space' },
    ]);
    const target = ontology([
      { id: `${T}Space`, label: 'Space', subClassOf: [`${T}Location`] },
      { id: `${T}RecSpace`, label: 'Space' },
    ]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}SpaceOne`, `${S}SpaceTwo`],
        targets: [`${T}Space`],
        pairs: pairs([`${S}SpaceOne`, `${T}Space`], [`${S}SpaceTwo`, `${T}Space`]),
      }),
    ).toEqual([]);
  });

  it('fills an unmatched unique source with the unique unclaimed same-kind target of the identical folded name', () => {
    const source = ontology([{ id: `${S}Heat`, label: 'Heat' }], [{ id: `${S}Gas` }]);
    const target = ontology([{ id: `${T}Heat`, label: 'Heat' }], [{ id: `${T}Gas`, label: 'Gas' }]);
    expect(extendDisoSameNameCompletionPairs(source, target, none)).toEqual([
      { source: `${S}Gas`, target: `${T}Gas` },
      { source: `${S}Heat`, target: `${T}Heat` },
    ]);
  });

  it('refuses duplicate source names, duplicate target names, kind mismatches and self-pairs', () => {
    const shared = 'http://shared.example#Thing';
    const source = ontology(
      [
        { id: `${S}SpaceOne`, label: 'Space' },
        { id: `${S}SpaceTwo`, label: 'Space' },
        { id: `${S}Room`, label: 'Room' },
        { id: `${S}Window`, label: 'Window' },
        { id: shared, label: 'Thing' },
      ],
      [{ id: `${S}Door`, label: 'Door' }],
    );
    const target = ontology(
      [
        { id: `${T}Space`, label: 'Space' },
        { id: `${T}RoomOne`, label: 'Room' },
        { id: `${T}RoomTwo`, label: 'Room' },
        { id: shared, label: 'Thing' },
      ],
      [
        { id: `${T}Door`, label: 'Door' },
        { id: `${T}Window`, label: 'Window' },
      ],
    );
    expect(extendDisoSameNameCompletionPairs(source, target, none)).toEqual([
      { source: `${S}Door`, target: `${T}Door` },
    ]);
  });

  it('skips entries whose primary name is empty', () => {
    const source = ontology([{ id: `${S}` }]);
    const target = ontology([{ id: `${T}` }]);
    expect(extendDisoSameNameCompletionPairs(source, target, none)).toEqual([]);
  });

  it('skips matched sources and claimed targets in the exact-name fill and handles empty inputs', () => {
    const source = ontology([{ id: `${S}Heat`, label: 'Heat' }]);
    const target = ontology([{ id: `${T}Heat`, label: 'Heat' }]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [`${S}Heat`],
        targets: [],
      }),
    ).toEqual([]);
    expect(
      extendDisoSameNameCompletionPairs(source, target, {
        sources: [],
        targets: [`${T}Heat`],
      }),
    ).toEqual([]);
    expect(extendDisoSameNameCompletionPairs(ontology([]), target, none)).toEqual([]);
    expect(extendDisoSameNameCompletionPairs(source, ontology([]), none)).toEqual([]);
  });
});

describe('extendDisoIndividualCanonicalSameNamePairs', () => {
  type Entity = { readonly id: string; readonly label?: string };
  function ontology(
    classes: readonly Entity[],
    individuals: readonly Entity[],
  ): DisoEntityOntology {
    return { document: { classes }, individuals };
  }
  const none = { sources: [], targets: [] };

  it('pairs the canonical source of an ambiguous name with every unclaimed same-name target individual', () => {
    // The source bucket holds one canonical record (its IRI local name equals its label) and a
    // duplicate suffix, so the bucket can be resolved; both target individuals stay eligible
    // because the references align same-name individuals many-to-many.
    const source = ontology(
      [],
      [
        { id: `${S}AIR`, label: 'AIR' },
        { id: `${S}AIR-1`, label: 'AIR' },
      ],
    );
    const target = ontology(
      [],
      [
        { id: `${T}Brick#Air`, label: 'Air' },
        { id: `${T}BrickTag#Air`, label: 'Air' },
      ],
    );
    expect(extendDisoIndividualCanonicalSameNamePairs(source, target, none)).toEqual([
      { source: `${S}AIR`, target: `${T}Brick#Air` },
      { source: `${S}AIR`, target: `${T}BrickTag#Air` },
    ]);
  });

  it('folds the shared label, trims the canonical comparison and sorts the result', () => {
    const source = ontology(
      [],
      [
        { id: `${S}Zed`, label: ' Zed ' },
        { id: `${S}Air`, label: ' Air ' },
      ],
    );
    const target = ontology(
      [],
      [
        { id: `${T}ZED`, label: 'ZED' },
        { id: `${T}AIR`, label: 'AIR' },
      ],
    );
    const result = extendDisoIndividualCanonicalSameNamePairs(source, target, none);
    expect(result).toEqual([
      { source: `${S}Air`, target: `${T}AIR` },
      { source: `${S}Zed`, target: `${T}ZED` },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('refuses a bucket without exactly one canonical source', () => {
    const target = ontology([], [{ id: `${T}Air`, label: 'Air' }]);
    const suffixedOnly = ontology(
      [],
      [
        { id: `${S}Air1`, label: 'AIR' },
        { id: `${S}Air-1`, label: 'AIR' },
      ],
    );
    expect(extendDisoIndividualCanonicalSameNamePairs(suffixedOnly, target, none)).toEqual([]);
    const caseMismatch = ontology([], [{ id: `${S}air`, label: 'AIR' }]);
    expect(extendDisoIndividualCanonicalSameNamePairs(caseMismatch, target, none)).toEqual([]);
    const twoCanonicals = ontology(
      [],
      [
        { id: `${S}Air`, label: 'Air' },
        { id: 'http://other.example#Air', label: 'Air' },
      ],
    );
    expect(extendDisoIndividualCanonicalSameNamePairs(twoCanonicals, target, none)).toEqual([]);
  });

  it('skips a matched canonical source, a claimed target and a self pair', () => {
    const source = ontology([], [{ id: `${S}Air`, label: 'Air' }]);
    const target = ontology(
      [],
      [
        { id: `${T}Air`, label: 'Air' },
        { id: `${T}AirTag`, label: 'Air' },
        { id: `${T}Claimed`, label: 'Air' },
        { id: `${S}Air`, label: 'Air' },
      ],
    );
    expect(
      extendDisoIndividualCanonicalSameNamePairs(source, target, {
        sources: [`${S}Air`],
        targets: [],
      }),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalSameNamePairs(source, target, {
        sources: [],
        targets: [`${T}Claimed`],
      }),
    ).toEqual([
      { source: `${S}Air`, target: `${T}Air` },
      { source: `${S}Air`, target: `${T}AirTag` },
    ]);
  });

  it('ignores classes, unlabelled entries and blank labels, and handles empty inputs', () => {
    const target = ontology([{ id: `${T}Air`, label: 'Air' }], [{ id: `${T}Unlabelled` }]);
    const canonical = ontology([], [{ id: `${S}Air`, label: 'Air' }]);
    expect(extendDisoIndividualCanonicalSameNamePairs(canonical, target, none)).toEqual([]);
    const noLabel = ontology([], [{ id: `${S}Air` }, { id: `${S}Air2`, label: '   ' }]);
    expect(extendDisoIndividualCanonicalSameNamePairs(noLabel, target, none)).toEqual([]);
    expect(extendDisoIndividualCanonicalSameNamePairs(ontology([], []), target, none)).toEqual([]);
    expect(extendDisoIndividualCanonicalSameNamePairs(canonical, ontology([], []), none)).toEqual(
      [],
    );
    const labelledTarget = ontology([], [{ id: `${T}Air`, label: 'Air' }]);
    expect(extendDisoIndividualCanonicalSameNamePairs(canonical, labelledTarget, none)).toEqual([
      { source: `${S}Air`, target: `${T}Air` },
    ]);
  });
});

describe('extendDisoIndividualCanonicalTargetPairs', () => {
  type Entity = { readonly id: string; readonly label?: string };
  function ontology(
    classes: readonly Entity[],
    individuals: readonly Entity[],
  ): DisoEntityOntology {
    return { document: { classes }, individuals };
  }
  const none = { sources: [], targets: [] };

  it('pairs a matched canonical source with every unclaimed canonical target of the same folded name', () => {
    // The source already reaches one counterpart; the references align same-name individuals
    // many-to-many, so the remaining canonical targets stay eligible. A target whose local name
    // only carries the name as a compound token is not a canonical target.
    const source = ontology(
      [],
      [
        { id: `${S}VOLUME`, label: 'VOLUME' },
        { id: `${S}VOLUME-1`, label: 'VOLUME' },
      ],
    );
    const target = ontology(
      [{ id: `${T}CartesianVolume`, label: 'volume' }],
      [
        { id: `${T}Volume`, label: 'Volume' },
        { id: `${T}BrickTag#Volume`, label: 'Volume' },
        { id: `${T}CartesianVolume`, label: 'volume' },
      ],
    );
    expect(
      extendDisoIndividualCanonicalTargetPairs(source, target, {
        sources: [`${S}VOLUME`],
        targets: [],
      }),
    ).toEqual([
      { source: `${S}VOLUME`, target: `${T}BrickTag#Volume` },
      { source: `${S}VOLUME`, target: `${T}Volume` },
    ]);
  });

  it('refuses an unmatched canonical source and a bucket without exactly one canonical source', () => {
    const source = ontology([], [{ id: `${S}Air`, label: 'Air' }]);
    const target = ontology([], [{ id: `${T}Air`, label: 'Air' }]);
    expect(extendDisoIndividualCanonicalTargetPairs(source, target, none)).toEqual([]);
    const twoCanonicals = ontology(
      [],
      [
        { id: `${S}Air`, label: 'Air' },
        { id: 'http://other.example#Air', label: 'Air' },
      ],
    );
    expect(
      extendDisoIndividualCanonicalTargetPairs(twoCanonicals, target, {
        sources: [`${S}Air`],
        targets: [],
      }),
    ).toEqual([]);
    const suffixedOnly = ontology([], [{ id: `${S}Air-1`, label: 'Air' }]);
    expect(
      extendDisoIndividualCanonicalTargetPairs(suffixedOnly, target, {
        sources: [`${S}Air-1`],
        targets: [],
      }),
    ).toEqual([]);
  });

  it('skips a claimed target, a self pair and a target whose local name differs from its label', () => {
    const source = ontology([], [{ id: `${S}Air`, label: 'Air' }]);
    const target = ontology(
      [],
      [
        { id: `${T}Air`, label: 'Air' },
        { id: 'http://t2.example/onto#Air', label: 'Air' },
        { id: `${T}AirCompound`, label: 'air' },
        { id: `${S}Air`, label: 'Air' },
      ],
    );
    expect(
      extendDisoIndividualCanonicalTargetPairs(source, target, {
        sources: [`${S}Air`],
        targets: ['http://t2.example/onto#Air'],
      }),
    ).toEqual([{ source: `${S}Air`, target: `${T}Air` }]);
  });

  it('folds case and whitespace, sorts the result and freezes it', () => {
    const source = ontology(
      [],
      [
        { id: `${S}Zed`, label: ' Zed ' },
        { id: `${S}Air`, label: ' Air ' },
      ],
    );
    const target = ontology(
      [],
      [
        { id: `${T}ZED`, label: 'ZED' },
        { id: `${T}AIR`, label: 'AIR' },
      ],
    );
    const result = extendDisoIndividualCanonicalTargetPairs(source, target, {
      sources: [`${S}Zed`, `${S}Air`],
      targets: [],
    });
    expect(result).toEqual([
      { source: `${S}Air`, target: `${T}AIR` },
      { source: `${S}Zed`, target: `${T}ZED` },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('ignores classes, unlabelled entries and blank labels, and handles empty inputs', () => {
    const source = ontology([], [{ id: `${S}Air`, label: 'Air' }]);
    const matched = { sources: [`${S}Air`], targets: [] };
    expect(
      extendDisoIndividualCanonicalTargetPairs(
        source,
        ontology([{ id: `${T}Air`, label: 'Air' }], []),
        matched,
      ),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalTargetPairs(
        source,
        ontology([], [{ id: `${T}Air` }, { id: `${T}Air2`, label: '   ' }]),
        matched,
      ),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalTargetPairs(
        ontology([], [{ id: `${S}Air`, label: '   ' }]),
        ontology([], [{ id: `${T}Air`, label: 'Air' }]),
        { sources: [`${S}Air`], targets: [] },
      ),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalTargetPairs(
        ontology([], [{ id: `${S}Air` }]),
        ontology([], [{ id: `${T}Air`, label: 'Air' }]),
        { sources: [`${S}Air`], targets: [] },
      ),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalTargetPairs(ontology([], []), ontology([], []), none),
    ).toEqual([]);
  });
});

describe('extendDisoIndividualCanonicalMatchedNamePairs', () => {
  type Entity = { readonly id: string; readonly label?: string };
  function ontology(
    classes: readonly Entity[],
    individuals: readonly Entity[],
  ): DisoEntityOntology {
    return { document: { classes }, individuals };
  }
  const none = { sources: [], targets: [] };

  it('pairs an unmatched canonical source with every already matched target of the same local name', () => {
    // A display label may differ from the target IRI local name (`Degree` at `unit/DEG`), or the
    // target may carry no explicit label at all (`minute`); the already matched target is still
    // reachable through the source's canonical local name.
    const source = ontology(
      [],
      [
        { id: `${S}DEG`, label: 'DEG' },
        { id: `${S}MINUTE`, label: 'MINUTE' },
        { id: `${S}MINUTE-1`, label: 'MINUTE' },
      ],
    );
    const target = ontology(
      [],
      [{ id: `${T}DEG`, label: 'Degree' }, { id: `${T}minute` }, { id: `${T}SECOND` }],
    );
    expect(
      extendDisoIndividualCanonicalMatchedNamePairs(source, target, {
        sources: [`${S}MINUTE-1`],
        targets: [`${T}DEG`, `${T}minute`, `${T}SECOND`],
      }),
    ).toEqual([
      { source: `${S}DEG`, target: `${T}DEG` },
      { source: `${S}MINUTE`, target: `${T}minute` },
    ]);
  });

  it('refuses an unclaimed target, a matched source and a non-canonical source', () => {
    const source = ontology(
      [],
      [
        { id: `${S}MINUTE`, label: 'MINUTE' },
        { id: `${S}MINUTE-1`, label: 'MINUTE' },
        { id: `${S}Air`, label: 'Air' },
      ],
    );
    const target = ontology([], [{ id: `${T}minute` }, { id: `${T}MINUTE-1` }, { id: `${T}Air` }]);
    expect(
      extendDisoIndividualCanonicalMatchedNamePairs(source, target, {
        sources: [`${S}MINUTE`, `${S}MINUTE-1`, `${S}Air`],
        targets: [`${T}minute`, `${T}MINUTE-1`, `${T}Air`],
      }),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalMatchedNamePairs(
        ontology([], [{ id: `${S}MINUTE-1`, label: 'MINUTE' }]),
        ontology([], [{ id: `${T}MINUTE`, label: 'MINUTE' }]),
        { sources: [], targets: [`${T}MINUTE`] },
      ),
    ).toEqual([]);
  });

  it('folds case and whitespace, skips self pairs, sorts the result and freezes it', () => {
    const source = ontology(
      [],
      [
        { id: `${S}Zed`, label: ' Zed ' },
        { id: `${S}Air`, label: ' Air ' },
      ],
    );
    const target = ontology([], [{ id: `${T}ZED` }, { id: `${T}AIR` }, { id: `${S}Air` }]);
    const result = extendDisoIndividualCanonicalMatchedNamePairs(source, target, {
      sources: [],
      targets: [`${T}ZED`, `${T}AIR`, `${S}Air`],
    });
    expect(result).toEqual([
      { source: `${S}Air`, target: `${T}AIR` },
      { source: `${S}Zed`, target: `${T}ZED` },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('ignores classes, unlabelled entries and blank labels, and handles empty inputs', () => {
    const target = ontology([], [{ id: `${T}Air` }]);
    const matched = { sources: [], targets: [`${T}Air`] };
    expect(
      extendDisoIndividualCanonicalMatchedNamePairs(
        ontology([{ id: `${S}Air`, label: 'Air' }], []),
        target,
        matched,
      ),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalMatchedNamePairs(
        ontology([], [{ id: `${S}Air` }, { id: `${S}Air2`, label: '   ' }]),
        target,
        matched,
      ),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalMatchedNamePairs(ontology([], []), ontology([], []), none),
    ).toEqual([]);
    expect(
      extendDisoIndividualCanonicalMatchedNamePairs(
        ontology([], [{ id: `${S}Air`, label: 'Air' }]),
        ontology([], []),
        matched,
      ),
    ).toEqual([]);
    // An unclaimed target and a matched target with an empty local name are skipped.
    expect(
      extendDisoIndividualCanonicalMatchedNamePairs(
        ontology([], [{ id: `${S}Air`, label: 'Air' }]),
        ontology([], [{ id: `${T}Air` }, { id: `${T}` }, { id: `${T}ZED` }]),
        { sources: [], targets: [`${T}`, `${T}ZED`] },
      ),
    ).toEqual([]);
  });
});

describe('extendDisoIndividualAliasPairs', () => {
  type AliasEntity = {
    readonly id: string;
    readonly label?: string;
    readonly aliases?: readonly string[];
  };
  function ontology(individuals: readonly AliasEntity[]): {
    readonly individuals: readonly AliasEntity[];
  } {
    return { individuals };
  }
  const none = { sources: [], targets: [] };

  it('pairs an individual whose alias token bag equals the target name', () => {
    const source = ontology([
      { id: `${S}HMD`, label: 'HMD', aliases: ['Heard and Mcdonald Islands'] },
    ]);
    const target = ontology([{ id: `${T}Country_HM`, label: 'HEARD ISLAND AND MCDONALD ISLANDS' }]);
    expect(extendDisoIndividualAliasPairs(source, target, none)).toEqual([
      { source: `${S}HMD`, target: `${T}Country_HM` },
    ]);
  });

  it('pairs an individual whose alias starts with a multi-token target name', () => {
    const source = ontology([
      {
        id: `${S}BETA`,
        label: 'BETA',
        aliases: ['Radioactive decay in which an electron is emitted.'],
      },
      { id: `${S}MID`, label: 'MID', aliases: ['An electron emitted by radioactive decay.'] },
    ]);
    const target = ontology([{ id: `${T}RadioactiveDecay`, label: 'radioactive decay' }]);
    expect(extendDisoIndividualAliasPairs(source, target, none)).toEqual([
      { source: `${S}BETA`, target: `${T}RadioactiveDecay` },
    ]);
  });

  it('refuses ambiguous endpoints, matched endpoints, self pairs and single-token names', () => {
    const twoTargets = ontology([
      { id: `${T}One`, label: 'Radioactive decay' },
      { id: `${T}Two`, label: 'radioactive decay' },
    ]);
    const beta = ontology([
      {
        id: `${S}BETA`,
        label: 'BETA',
        aliases: ['Radioactive decay in which an electron is emitted.'],
      },
    ]);
    expect(extendDisoIndividualAliasPairs(beta, twoTargets, none)).toEqual([]);

    const twoSources = ontology([
      {
        id: `${S}BETA`,
        label: 'BETA',
        aliases: ['Radioactive decay in which an electron is emitted.'],
      },
      { id: `${S}BETA2`, label: 'BETA2', aliases: ['Radioactive decay of a nucleus.'] },
    ]);
    const oneTarget = ontology([{ id: `${T}RadioactiveDecay`, label: 'radioactive decay' }]);
    expect(extendDisoIndividualAliasPairs(twoSources, oneTarget, none)).toEqual([]);

    expect(
      extendDisoIndividualAliasPairs(beta, oneTarget, {
        sources: [`${S}BETA`],
        targets: [],
      }),
    ).toEqual([]);
    expect(
      extendDisoIndividualAliasPairs(beta, oneTarget, {
        sources: [],
        targets: [`${T}RadioactiveDecay`],
      }),
    ).toEqual([]);
    expect(
      extendDisoIndividualAliasPairs(
        ontology([
          {
            id: `${S}Same`,
            label: 'Same',
            aliases: ['Radioactive decay in which an electron is emitted.'],
          },
        ]),
        ontology([{ id: `${S}Same`, label: 'Radioactive decay' }]),
        none,
      ),
    ).toEqual([]);

    const singleToken = ontology([{ id: `${T}Aid`, label: 'Aid' }]);
    const support = ontology([
      {
        id: `${S}SUPPRT`,
        label: 'SUPPRT',
        aliases: ['To aid, protect, complement or sustain any other object.'],
      },
    ]);
    expect(extendDisoIndividualAliasPairs(support, singleToken, none)).toEqual([]);
  });

  it('ignores individuals without aliases and handles empty inputs', () => {
    const target = ontology([{ id: `${T}RadioactiveDecay`, label: 'radioactive decay' }]);
    expect(
      extendDisoIndividualAliasPairs(
        ontology([
          { id: `${S}BETA`, label: 'BETA' },
          { id: `${S}BETA2`, label: 'BETA2', aliases: ['  '] },
        ]),
        target,
        none,
      ),
    ).toEqual([]);
    expect(extendDisoIndividualAliasPairs(ontology([]), ontology([]), none)).toEqual([]);
    expect(extendDisoIndividualAliasPairs(ontology([]), target, none)).toEqual([]);
  });
});

describe('extendDisoIndividualPropertyPairs', () => {
  const none = { sources: [], targets: [] };
  const props = (
    ...entries: readonly (readonly [string, string | undefined])[]
  ): DisoPropertyRecord[] =>
    entries.map(([id, label]) => (label === undefined ? { id } : { id, label }));

  it('pairs an unmatched individual with the single unclaimed target property of the same folded label', () => {
    const source = [{ id: `${S}VOLUME`, label: 'VOLUME' }];
    const target = props([`${T}volume`, 'volume'], [`${T}other`, 'other']);
    expect(
      extendDisoIndividualPropertyPairs(source, target, {
        sources: [],
        targets: [`${T}other`],
      }),
    ).toEqual([{ source: `${S}VOLUME`, target: `${T}volume` }]);
  });

  it('folds case and whitespace and falls back to the local name when the source label is blank', () => {
    const source = [
      { id: `${S}Month`, label: '  month  ' },
      { id: `${S}PLAN`, label: '   ' },
    ];
    const target = props([`${T}MONTH`, 'MONTH'], [`${T}plan`, 'plan']);
    expect(extendDisoIndividualPropertyPairs(source, target, none)).toEqual([
      { source: `${S}Month`, target: `${T}MONTH` },
      { source: `${S}PLAN`, target: `${T}plan` },
    ]);
  });

  it('refuses ambiguous labels, missing target labels, claimed endpoints and self-pairs', () => {
    const source = [
      { id: `${S}A`, label: 'Shared' },
      { id: `${S}B`, label: 'Shared' },
      { id: `${S}C`, label: 'Twice' },
      { id: `${S}D`, label: 'Matched' },
      { id: `${S}E`, label: 'Unlabelled' },
      { id: `${S}Self`, label: 'self' },
      { id: `${S}F`, label: 'Claimed' },
    ];
    const target = props(
      [`${T}Shared`, 'Shared'],
      [`${T}Twice1`, 'Twice'],
      [`${T}Twice2`, 'Twice'],
      [`${T}Matched`, 'Matched'],
      [`${T}Unlabelled`, undefined],
      [`${S}Self`, 'self'],
      [`${T}Claimed`, 'Claimed'],
    );
    expect(
      extendDisoIndividualPropertyPairs(source, target, {
        sources: [`${S}D`],
        targets: [`${T}Claimed`],
      }),
    ).toEqual([]);
    expect(extendDisoIndividualPropertyPairs([], target, none)).toEqual([]);
    expect(extendDisoIndividualPropertyPairs(source, [], none)).toEqual([]);
  });
});
