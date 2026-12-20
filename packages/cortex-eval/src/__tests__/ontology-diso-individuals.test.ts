import { describe, expect, it } from 'vitest';

import {
  buildDisoIndividualClassCompletionItems,
  buildDisoIndividualClassCompletionPrompt,
  buildDisoIndividualCompletionItems,
  buildDisoIndividualCompletionPrompt,
  chunkDisoCompletionItems,
  parseDisoCompletion,
  proposeIndividuals,
  type DisoClassEntry,
  type DisoIndividualEntry,
} from '../ontology-diso-completion.js';

const S = 'http://s.example/onto#';
const T = 'http://t.example/onto#';

function entry(
  id: string,
  label?: string | undefined,
  rest: { readonly aliases?: readonly unknown[]; readonly types?: readonly unknown[] } = {},
): DisoIndividualEntry {
  return {
    id,
    ...(label === undefined ? {} : { label }),
    ...(rest.aliases === undefined ? {} : { aliases: rest.aliases as readonly string[] }),
    ...(rest.types === undefined ? {} : { types: rest.types as readonly string[] }),
  };
}

describe('proposeIndividuals', () => {
  it('matches a label unique on both sides and refuses a label shared on either side', () => {
    const source = [
      entry(`${S}alpha`, 'Alpha'),
      entry(`${S}shared`, 'Shared'),
      entry(`${S}dup`, 'Dup'),
      entry(`${S}dup2`, 'Dup'),
      entry(`${S}local`),
      entry(`${S}collide`, 'Local'),
    ];
    const target = [
      entry(`${T}alpha`, 'alpha'),
      entry(`${T}shared`, 'Shared'),
      entry(`${T}dup`, 'Dup'),
      entry(`${T}local`, 'Local'),
    ];
    expect(proposeIndividuals(source, target)).toEqual([
      { source: `${S}alpha`, target: `${T}alpha` },
      { source: `${S}shared`, target: `${T}shared` },
    ]);
  });

  it('uses the local name when the label is missing or empty', () => {
    const source = [entry(`${S}unlabelled`), entry(`${S}blank`, '')];
    const target = [entry(`${T}a`, 'unlabelled'), entry(`${T}b`, 'blank')];
    expect(proposeIndividuals(source, target)).toEqual([
      { source: `${S}unlabelled`, target: `${T}a` },
      { source: `${S}blank`, target: `${T}b` },
    ]);
  });

  it('matches through a qualifier-stripped label and a qualifier-stripped alias', () => {
    const source = [
      entry(`${S}hour`, 'Hour (unit of temporal duration)'),
      entry(`${S}hrv`, 'HRV', { aliases: ['Croatia (local name: Hrvatska)'] }),
    ];
    const target = [entry(`${T}hour`, 'Hour'), entry(`${T}croatia`, 'CROATIA')];
    expect(proposeIndividuals(source, target)).toEqual([
      { source: `${S}hour`, target: `${T}hour` },
      { source: `${S}hrv`, target: `${T}croatia` },
    ]);
  });

  it('keeps two stripped qualifiers of the same side ambiguous', () => {
    const source = [entry(`${S}u1`, 'Unit (one)'), entry(`${S}u2`, 'Unit (two)')];
    const target = [entry(`${T}unit`, 'Unit')];
    expect(proposeIndividuals(source, target)).toEqual([]);
  });

  it('emits an exact repeated pair once when two keys reach the same target', () => {
    const source = [entry(`${S}a`, 'Alpha', { aliases: ['Beta'] })];
    const target = [entry(`${T}a`, 'Alpha', { aliases: ['Beta'] })];
    expect(proposeIndividuals(source, target)).toEqual([{ source: `${S}a`, target: `${T}a` }]);
  });

  it('skips malformed entries and non-string aliases without inventing keys', () => {
    const source: unknown[] = [
      null,
      undefined,
      7,
      {},
      { id: '' },
      { id: `${S}x`, label: '!!!', aliases: [7, ''] },
      { id: `${S}paren`, label: '(unit)', aliases: ['(note)'] },
      { id: `${S}ok`, label: 'Ok', aliases: 7 },
    ];
    const target: unknown[] = [null, { id: `${T}ok`, label: 'Ok' }, { id: `${T}bang`, label: 'b' }];
    expect(
      proposeIndividuals(
        source as unknown as readonly DisoIndividualEntry[],
        target as unknown as readonly DisoIndividualEntry[],
      ),
    ).toEqual([{ source: `${S}ok`, target: `${T}ok` }]);
  });

  it('treats a non-array side as empty', () => {
    const source = [entry(`${S}a`, 'Alpha')];
    expect(
      proposeIndividuals(
        undefined as unknown as readonly DisoIndividualEntry[],
        source as unknown as readonly DisoIndividualEntry[],
      ),
    ).toEqual([]);
    expect(proposeIndividuals(source, null as unknown as readonly DisoIndividualEntry[])).toEqual(
      [],
    );
  });
});

describe('buildDisoIndividualCompletionItems', () => {
  it('lists an unmatched source sharing its ambiguous key with the unmatched targets', () => {
    const source = [entry(`${S}a`, 'ACTIVE', { aliases: ['A state.'], types: [`${S}State`] })];
    const target = [
      entry(`${T}a`, 'Active', { types: [`${T}State`, `${T}Status`] }),
      entry(`${T}b`, 'Active', { aliases: ['Second active.'] }),
      entry(`${T}done`, 'Active', { aliases: ['Matched target.'] }),
    ];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [],
      targets: [`${T}done`],
    });
    expect(items).toEqual([
      {
        kind: 'individual',
        source: `${S}a`,
        label: 'ACTIVE',
        types: ['State'],
        aliases: ['A state.'],
        rule: 'shared-key',
        candidates: [
          { id: `${T}a`, label: 'Active', types: ['State', 'Status'], aliases: [] },
          { id: `${T}b`, label: 'Active', types: [], aliases: ['Second active.'] },
        ],
      },
    ]);
  });

  it('skips matched sources, unique-both-sides keys and sources without candidates', () => {
    const source = [
      entry(`${S}done`, 'Active'),
      entry(`${S}unique`, 'Only'),
      entry(`${S}lonely`, 'Nobody'),
    ];
    const target = [entry(`${T}only`, 'Only'), entry(`${T}x`, 'Other')];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [`${S}done`],
      targets: [],
    });
    // `Only` is unique on both sides (already proposed lexically), `Nobody` shares no key.
    expect(items).toEqual([]);
  });

  it('deduplicates candidates reached by several keys, sorts by id and caps the list', () => {
    const source = [entry(`${S}a`, 'Code', { aliases: ['Payload'] }), entry(`${S}b`, 'Payload')];
    const target = [
      entry(`${T}3`, 'Payload'),
      entry(`${T}1`, 'Code', { aliases: ['Payload'] }),
      entry(`${T}2`, 'Code'),
    ];
    const items = buildDisoIndividualCompletionItems(
      source,
      target,
      { sources: [], targets: [] },
      { maxCandidates: 2 },
    );
    const first = items.find((item) => item.source === `${S}a`);
    expect(first?.candidates.map((one) => one.id)).toEqual([`${T}1`, `${T}2`]);
    const second = items.find((item) => item.source === `${S}b`);
    expect(second?.candidates.map((one) => one.id)).toEqual([`${T}1`, `${T}3`]);
  });

  it('falls back to the local name for an unlabelled source and keeps non-string fields out', () => {
    const source = [
      { id: `${S}thing`, aliases: [7, 'Alias', 'Alias'], types: [7, '', `${S}Kind`, `${S}Kind`] },
      { id: `${S}thing2` },
    ];
    const target: unknown[] = [
      { id: `${T}t1`, label: 'Thing' },
      { id: `${T}t2`, label: 'Thing' },
      null,
      7,
      { id: '' },
      { id: `${T}bad`, label: 7, aliases: 9, types: 9 },
    ];
    const items = buildDisoIndividualCompletionItems(
      source as unknown as readonly DisoIndividualEntry[],
      target as unknown as readonly DisoIndividualEntry[],
      { sources: [], targets: [] },
    );
    expect(items.map((item) => item.source)).toEqual([`${S}thing`]);
    expect(items[0]?.types).toEqual(['Kind']);
    expect(items[0]?.aliases).toEqual(['Alias']);
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}t1`, `${T}t2`]);
    expect(items[0]?.candidates[0]?.aliases).toEqual([]);
  });

  it('validates maxCandidates and tolerates non-array sides', () => {
    for (const bad of [0, 27, 1.5]) {
      expect(() =>
        buildDisoIndividualCompletionItems(
          [],
          [],
          { sources: [], targets: [] },
          { maxCandidates: bad },
        ),
      ).toThrow(/maxCandidates must be an integer between 1 and 26/);
    }
    expect(
      buildDisoIndividualCompletionItems(
        null as unknown as readonly DisoIndividualEntry[],
        undefined as unknown as readonly DisoIndividualEntry[],
        { sources: [], targets: [] },
      ),
    ).toEqual([]);
  });

  it('ignores malformed source entries and uses the local name when the label is empty', () => {
    const source: unknown[] = [null, 7, {}, { id: '' }, { id: `${S}x`, label: '' }];
    const target = [entry(`${T}x1`, 'x'), entry(`${T}x2`, 'x')];
    const items = buildDisoIndividualCompletionItems(
      source as unknown as readonly DisoIndividualEntry[],
      target,
      { sources: [], targets: [] },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.label).toBe('x');
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}x1`, `${T}x2`]);
  });
});

describe('single-candidate individual admission', () => {
  it('refuses an alias-only single candidate and keeps its label-anchored sibling', () => {
    const source = [
      entry(`${S}AGO`, 'AGO', { aliases: ['Angola'] }),
      entry(`${S}ANGOLA`, 'ANGOLA', { aliases: ['The ethnic group of Angolares people.'] }),
    ];
    const target = [entry(`${T}Country_AO_ANGOLA`, 'ANGOLA', { types: [`${T}Country`] })];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [],
      targets: [],
    });
    expect(items.map((item) => item.source)).toEqual([`${S}ANGOLA`]);
  });

  it('keeps the unsuffixed local-name tie and drops a numeric-suffixed sibling', () => {
    const source = [
      entry(`${S}N`, 'N', { aliases: ['Darkness.'] }),
      entry(`${S}N-1`, 'N', { aliases: ['Cardinal point.'] }),
    ];
    const target = [entry(`${T}N`, 'N', { types: [`${T}Direction`] })];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [],
      targets: [],
    });
    expect(items.map((item) => item.source)).toEqual([`${S}N`]);
  });

  it('keeps a numeric-suffixed source when the unsuffixed local name is absent', () => {
    const source = [entry(`${S}N-1`, 'N'), entry(`${S}N-2`, 'N')];
    const target = [entry(`${T}N`, 'N')];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [],
      targets: [],
    });
    expect(items.map((item) => item.source)).toEqual([`${S}N-1`, `${S}N-2`]);
  });

  it('compares local names case-sensitively, so unit variants survive', () => {
    const source = [entry(`${S}METRE`, 'METRE'), entry(`${S}METRE-1`, 'METRE')];
    const target = [entry(`${T}metre`, 'metre')];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [],
      targets: [],
    });
    expect(items.map((item) => item.source)).toEqual([`${S}METRE`, `${S}METRE-1`]);
  });

  it('applies the admission only to single-candidate lists', () => {
    const source = [
      entry(`${S}AGO`, 'AGO', { aliases: ['Angola'] }),
      entry(`${S}ANGOLA`, 'ANGOLA'),
    ];
    const target = [entry(`${T}a`, 'ANGOLA'), entry(`${T}b`, 'ANGOLA', { aliases: ['Other'] })];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [],
      targets: [],
    });
    const ago = items.find((item) => item.source === `${S}AGO`);
    expect(ago?.candidates.map((one) => one.id)).toEqual([`${T}a`, `${T}b`]);
  });

  it('keeps a qualifier-stripped label match', () => {
    const source = [entry(`${S}Month`, 'Month'), entry(`${S}Month2`, 'Month')];
    const target = [entry(`${T}Month`, 'Month (unit of temporal duration)')];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [],
      targets: [],
    });
    expect(items.map((item) => item.source)).toEqual([`${S}Month`, `${S}Month2`]);
  });

  it('refuses a single candidate whose label base is empty after stripping', () => {
    const source = [
      entry(`${S}paren`, '(unit)'),
      entry(`${S}unit`, 'unit'),
      entry(`${S}bang`, '!!!', { aliases: ['Alias'] }),
      entry(`${S}alias`, 'Alias'),
    ];
    const target = [entry(`${T}unit`, 'unit'), entry(`${T}alias`, 'Alias')];
    const items = buildDisoIndividualCompletionItems(source, target, {
      sources: [],
      targets: [],
    });
    expect(items.map((item) => item.source)).toEqual([`${S}alias`, `${S}unit`]);
  });
});

describe('buildDisoIndividualCompletionPrompt', () => {
  it('renders type and alias context for sources and candidates with the rule tag', () => {
    const items = buildDisoIndividualCompletionItems(
      [entry(`${S}e`, 'E', { aliases: ['East.'], types: [`${S}Direction`] })],
      [entry(`${T}e1`, 'E', { types: [`${T}Direction`] }), entry(`${T}e2`, 'E')],
      { sources: [], targets: [] },
    );
    const prompt = buildDisoIndividualCompletionPrompt('s-t', items);
    expect(prompt.system).toContain('closed list of candidate target individuals');
    expect(prompt.system).toContain('abstention');
    expect(prompt.system).toContain('Never choose a candidate that is not listed.');
    expect(prompt.system).toContain('"matches"');
    expect(prompt.user).toContain('Pair: s-t');
    expect(prompt.user).toContain(
      '1. source: E [onto#e] (type: Direction; alias: East.) [shared-key]',
    );
    expect(prompt.user).toContain('   a) E [onto#e1] (type: Direction)');
    expect(prompt.user).toContain('   b) E [onto#e2]');
    expect(prompt.user).toContain('Return the JSON object now.');
  });

  it('omits the context parentheses when an individual has neither types nor aliases', () => {
    const items = buildDisoIndividualCompletionItems(
      [entry(`${S}p`, 'Person'), entry(`${S}q`, 'Person')],
      [entry(`${T}p`, 'Person'), entry(`${T}q`, 'Person')],
      { sources: [], targets: [] },
    );
    const prompt = buildDisoIndividualCompletionPrompt('s-t', items);
    expect(prompt.user).toContain('1. source: Person [onto#p] [shared-key]');
    expect(prompt.user).not.toContain('()');
  });
});

describe('individual items share the chunker and the parser', () => {
  it('chunks individual items and maps letters back to individual candidate ids', () => {
    const items = buildDisoIndividualCompletionItems(
      [entry(`${S}a`, 'Name'), entry(`${S}b`, 'Other')],
      [
        entry(`${T}x`, 'Name'),
        entry(`${T}y`, 'Name'),
        entry(`${T}z`, 'Other'),
        entry(`${T}z2`, 'Other'),
      ],
      { sources: [], targets: [] },
    );
    expect(chunkDisoCompletionItems(items, 1).map((batch) => batch.length)).toEqual([1, 1]);
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, choices: ['a', 'b'] },
          { item: 2, choice: 'a' },
        ],
      }),
      items,
    );
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.selections).toEqual([
        { source: `${S}a`, target: `${T}x` },
        { source: `${S}a`, target: `${T}y` },
        { source: `${S}b`, target: `${T}z` },
      ]);
      expect(reading.dropped.badChoice).toBe(0);
    }
  });
});

function targetClass(
  id: string,
  label?: string | undefined,
  parents: readonly string[] = [],
): DisoClassEntry {
  return {
    id,
    ...(label === undefined ? {} : { label }),
    ...(parents.length === 0 ? {} : { subClassOf: parents }),
  };
}

describe('buildDisoIndividualClassCompletionItems', () => {
  it('offers an untyped individual to a case-folded target class and skips typed individuals', () => {
    const source = [
      entry(`${S}COIL`, 'COIL', { aliases: ['A series of connected spirals.'] }),
      entry(`${S}TAG`, 'Tag', { types: ['http://s.example/onto#Tag'] }),
      entry(`${S}NONE`, 'Nothing'),
    ];
    const target = [
      targetClass(`${T}Coil`, 'Coil', [`${T}HeatExchanger`]),
      targetClass(`${T}Tag`, 'Tag'),
    ];
    const items = buildDisoIndividualClassCompletionItems(source, target, []);
    expect(items).toEqual([
      {
        kind: 'individual-class',
        source: `${S}COIL`,
        label: 'COIL',
        aliases: ['A series of connected spirals.'],
        rule: 'exact-label',
        candidates: [{ id: `${T}Coil`, label: 'Coil', parents: ['HeatExchanger'] }],
      },
    ]);
  });

  it('keeps every same-named target class sorted by id and deduplicated', () => {
    const source = [entry(`${S}REGION`, 'REGION')];
    const target = [
      targetClass(`${T}RegionB`, 'Region', [`${T}Space`]),
      targetClass(`${T}RegionA`, ' region '),
      targetClass(`${T}RegionA`, 'Region'),
    ];
    const items = buildDisoIndividualClassCompletionItems(source, target, []);
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}RegionA`, `${T}RegionB`]);
    expect(items[0]?.candidates[1]?.parents).toEqual(['Space']);
  });

  it('excludes target classes already matched by the class zone and the source id itself', () => {
    const source = [entry(`${T}Same`, 'Same'), entry(`${S}Safe`, 'SAFE')];
    const target = [
      targetClass(`${T}Same`, 'Same'),
      targetClass(`${T}Matched`, 'Safe'),
      targetClass(`${T}Safe`, 'Safe'),
    ];
    const items = buildDisoIndividualClassCompletionItems(source, target, [`${T}Matched`]);
    expect(items.map((item) => item.source)).toEqual([`${S}Safe`]);
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}Safe`]);
  });

  it('falls back to local names on both sides and skips empty folded names', () => {
    const source = [entry(`${S}Slab`), entry(`${S}blank`, '   '), entry(`${S}bad`, '(note)')];
    const target = [
      targetClass(`${T}Slab`),
      targetClass(`${T}unlabelled`),
      targetClass('http://t.example/onto/'),
    ];
    const items = buildDisoIndividualClassCompletionItems(source, target, []);
    expect(items.map((item) => item.label)).toEqual(['Slab']);
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}Slab`]);
  });

  it('skips malformed entries, tolerates non-array sides and enforces the candidate cap', () => {
    const source = [
      null as unknown as DisoIndividualEntry,
      { id: 7, label: 'Coil' } as unknown as DisoIndividualEntry,
      entry('', 'Coil'),
      entry(`${S}Coil`, 'Coil'),
    ];
    const target = [
      null as unknown as DisoClassEntry,
      { id: 5, label: 'Coil' } as unknown as DisoClassEntry,
      targetClass('', 'Coil'),
      targetClass(`${T}A`, 'Coil'),
      targetClass(`${T}B`, 'Coil'),
      targetClass(`${T}C`, 'Coil'),
    ];
    expect(buildDisoIndividualClassCompletionItems(source, [], [])).toEqual([]);
    const items = buildDisoIndividualClassCompletionItems(source, target, [], { maxCandidates: 2 });
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}A`, `${T}B`]);
    expect(
      buildDisoIndividualClassCompletionItems(
        'not-an-array' as unknown as readonly DisoIndividualEntry[],
        'not-an-array' as unknown as readonly DisoClassEntry[],
        [],
      ),
    ).toEqual([]);
    for (const bad of [0, 27, 1.5, Number.NaN]) {
      expect(() =>
        buildDisoIndividualClassCompletionItems([], [], [], { maxCandidates: bad }),
      ).toThrow(RangeError);
    }
  });

  it('orders several offered individuals by source id', () => {
    const source = [entry(`${S}SAFE`, 'Safe'), entry(`${S}COIL`, 'Coil')];
    const target = [targetClass(`${T}Safe`, 'Safe'), targetClass(`${T}Coil`, 'Coil')];
    const items = buildDisoIndividualClassCompletionItems(source, target, []);
    expect(items.map((item) => item.source)).toEqual([`${S}COIL`, `${S}SAFE`]);
    expect(items.map((item) => item.candidates[0]?.label)).toEqual(['Coil', 'Safe']);
  });

  it('renders aliases and target class parents in its own prompt', () => {
    const items = buildDisoIndividualClassCompletionItems(
      [entry(`${S}SAFE`, 'SAFE', { aliases: ['Secure storage.'] })],
      [targetClass(`${T}Safe`, 'Safe', [`${T}Furniture`])],
      [],
    );
    const prompt = buildDisoIndividualClassCompletionPrompt('s-t', items);
    expect(prompt.system).toContain('map source individuals to target classes');
    expect(prompt.user).toContain(
      'source individual: SAFE [onto#SAFE] (alias: Secure storage.) [exact-label]',
    );
    expect(prompt.user).toContain('a) target class: Safe [onto#Safe] (subclass of Furniture)');
    expect(prompt.user).toContain('Pair: s-t');
    const parsed = parseDisoCompletion('{"matches":[{"item":1,"choices":["a"]}]}', items);
    expect(parsed.ok && parsed.selections).toEqual([{ source: `${S}SAFE`, target: `${T}Safe` }]);
  });
});
