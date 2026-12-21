import { describe, expect, it } from 'vitest';

import type { OntologyDocument } from '@agentix-e/cortex-core/ontology';

import {
  admitDisoCompletionItems,
  buildDisoCompletionItems,
  buildDisoCompletionPrompt,
  chunkDisoCompletionItems,
  emptyDisoCompletionDropped,
  parseDisoCompletion,
  resolveDisoCompletionItems,
  resolveDisoTokenOverlapTargets,
  type DisoCompletionItem,
} from '../ontology-diso-completion.js';

const S = 'http://s.example/onto#';
const T = 'http://t.example/onto#';

function document(
  id: string,
  classes: readonly {
    readonly id: string;
    readonly label?: string;
    readonly subClassOf?: readonly string[];
    readonly note?: string;
  }[],
): OntologyDocument {
  return { id, classes, properties: [] };
}

describe('buildDisoCompletionItems', () => {
  it('lists an ambiguous shared label with every unmatched target sharing it', () => {
    const source = document('s', [
      { id: `${S}Person`, label: 'Person', subClassOf: [`${S}Agent`] },
    ]);
    const target = document('t', [
      { id: `${T}RecPerson`, label: 'Person', subClassOf: [`${T}Agent`] },
      { id: `${T}SchemaPerson`, label: ' person ' },
    ]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      source: `${S}Person`,
      label: 'Person',
      parents: ['Agent'],
      rule: 'ambiguous-label',
      candidates: [
        { id: `${T}RecPerson`, label: 'Person', parents: ['Agent'] },
        { id: `${T}SchemaPerson`, label: ' person ', parents: [] },
      ],
    });
  });

  it('carries a definition note on the source and each candidate that declares one', () => {
    const source = document('s', [
      { id: `${S}Person`, label: 'Person', note: '  A\nnatural   person.  ' },
    ]);
    const target = document('t', [
      { id: `${T}RecPerson`, label: 'Person', note: 'A person record.' },
      { id: `${T}SchemaPerson`, label: 'Person' },
    ]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items).toEqual([
      {
        source: `${S}Person`,
        label: 'Person',
        parents: [],
        note: 'A natural person.',
        rule: 'ambiguous-label',
        candidates: [
          { id: `${T}RecPerson`, label: 'Person', parents: [], note: 'A person record.' },
          { id: `${T}SchemaPerson`, label: 'Person', parents: [] },
        ],
      },
    ]);
  });

  it('lists both sources of an ambiguous source label against the one target', () => {
    const source = document('s', [
      { id: `${S}A`, label: 'Space' },
      { id: `${S}B`, label: 'Space' },
    ]);
    const target = document('t', [{ id: `${T}C`, label: 'space' }]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items.map((item) => [item.source, item.rule])).toEqual([
      [`${S}A`, 'ambiguous-label'],
      [`${S}B`, 'ambiguous-label'],
    ]);
    expect(items[0]?.candidates).toEqual([{ id: `${T}C`, label: 'space', parents: [] }]);
  });

  it('skips matched sources and excludes matched targets from candidates', () => {
    const source = document('s', [
      { id: `${S}Person`, label: 'Person' },
      { id: `${S}Depot`, label: 'Depot ammunition' },
    ]);
    const target = document('t', [
      { id: `${T}PersonA`, label: 'Person' },
      { id: `${T}PersonB`, label: 'Person' },
      { id: `${T}AmmunitionDepot`, label: 'Ammunition Depot' },
    ]);
    const items = buildDisoCompletionItems(source, target, {
      sources: [`${S}Depot`],
      targets: [`${T}PersonA`],
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.source).toBe(`${S}Person`);
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}PersonB`]);
  });

  it('matches token-overlap after order and separator changes and sorts by score then id', () => {
    const source = document('s', [{ id: `${S}Depot`, label: 'Depot, ammunition' }]);
    const target = document('t', [
      { id: `${T}B`, label: 'Ammunition Depot' },
      { id: `${T}A`, label: 'Ammunition Depot' },
      { id: `${T}C`, label: 'Depot' },
    ]);
    const items = buildDisoCompletionItems(
      source,
      target,
      { sources: [], targets: [] },
      { jaccardThreshold: 0.5 },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.rule).toBe('token-overlap');
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}A`, `${T}B`, `${T}C`]);
  });

  it('matches token-bag after inflection and order changes, and ignores punctuation-only targets', () => {
    const source = document('s', [
      { id: `${S}CoolCommand`, label: 'CoolCommand' },
      { id: `${S}Rail`, label: 'Rail facilities' },
      { id: `${S}Depot`, label: 'Depot, chemicals' },
      { id: `${S}Business`, label: 'Business' },
    ]);
    const target = document('t', [
      { id: `${T}Z`, label: 'Cooling Command' },
      { id: `${T}Z2`, label: 'cooling commands' },
      { id: `${T}Facility`, label: 'Rail facility' },
      { id: `${T}Chemical`, label: 'Chemical Depot' },
      { id: `${T}Businesses`, label: 'Businesses' },
      { id: `${T}Punct`, label: '---' },
      { id: `${T}Other`, label: 'Other' },
    ]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(
      items.map((item) => [item.source, item.rule, item.candidates.map((one) => one.id)]),
    ).toEqual([
      [`${S}Business`, 'token-bag', [`${T}Businesses`]],
      [`${S}CoolCommand`, 'token-bag', [`${T}Z`, `${T}Z2`]],
      [`${S}Depot`, 'token-bag', [`${T}Chemical`]],
      [`${S}Rail`, 'token-bag', [`${T}Facility`]],
    ]);
  });

  it('matches British and American spellings of the same token', () => {
    const source = document('s', [
      { id: `${S}Organisation`, label: 'ORGANISATION' },
      { id: `${S}Realise`, label: 'Realise' },
    ]);
    const target = document('t', [
      { id: `${T}Organization`, label: 'Organization' },
      { id: `${T}Realize`, label: 'Realize' },
    ]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items.map((item) => [item.label, item.rule])).toEqual([
      ['ORGANISATION', 'token-overlap'],
      ['Realise', 'token-overlap'],
    ]);
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}Organization`]);
    expect(items[1]?.candidates.map((one) => one.id)).toEqual([`${T}Realize`]);
  });

  it('drops the same IRI from a token-bag list and leaves unrelated sources out', () => {
    const shared = `${S}Thing`;
    const source = document('s', [
      { id: shared, label: 'Rail facilities' },
      { id: `${S}Unrelated`, label: 'Completely Different' },
    ]);
    const target = document('t', [
      { id: shared, label: 'Rail Facility' },
      { id: `${T}Second`, label: 'rail facility' },
    ]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items.map((item) => [item.source, item.candidates.map((one) => one.id)])).toEqual([
      [`${S}Thing`, [`${T}Second`]],
    ]);
  });

  it('uses the local name for an unlabelled class and drops blank labels', () => {
    const source = document('s', [{ id: `${S}Unlabelled` }, { id: `${S}Blank`, label: '   ' }]);
    const target = document('t', [{ id: `${T}unlabelled` }, { id: `${T}Blank`, label: '' }]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items).toHaveLength(1);
    expect(items[0]?.source).toBe(`${S}Unlabelled`);
    expect(items[0]?.label).toBe('Unlabelled');
    expect(items[0]?.rule).toBe('token-overlap');
    expect(items[0]?.candidates).toEqual([
      { id: `${T}unlabelled`, label: 'unlabelled', parents: [] },
    ]);
  });

  it('skips the same IRI on both sides and honours the threshold and candidate cap', () => {
    const shared = `${S}Self`;
    const source = document('s', [{ id: shared, label: 'Shared Name' }]);
    const target = document('t', [
      { id: shared, label: 'Shared Name' },
      { id: `${T}Near`, label: 'Shared Name Extra' },
      { id: `${T}Other`, label: 'Other' },
    ]);
    const items = buildDisoCompletionItems(
      source,
      target,
      { sources: [], targets: [] },
      {
        jaccardThreshold: 0.5,
        maxCandidates: 1,
      },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.candidates.map((one) => one.id)).toEqual([`${T}Near`]);
    const none = buildDisoCompletionItems(
      source,
      target,
      { sources: [], targets: [] },
      {
        jaccardThreshold: 0.9,
      },
    );
    expect(none).toHaveLength(0);
  });

  it('deduplicates and sorts parents by local name and sorts items by source id', () => {
    const source = document('s', [
      { id: `${S}Zed`, label: 'Zed' },
      {
        id: `${S}Alpha`,
        label: 'Alpha',
        subClassOf: [`${S}ParentB`, `${S}ParentA`, `${S}ParentA`],
      },
      { id: `${S}Blank`, label: '' },
    ]);
    const target = document('t', [{ id: `${T}Alphabet`, label: 'Alpha' }]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items.map((item) => item.source)).toEqual([`${S}Alpha`]);
    expect(items[0]?.parents).toEqual(['ParentA', 'ParentB']);
    expect(items[0]?.candidates[0]?.id).toBe(`${T}Alphabet`);
  });

  it('validates the candidate options', () => {
    const source = document('s', []);
    const target = document('t', []);
    expect(() =>
      buildDisoCompletionItems(source, target, { sources: [], targets: [] }, { maxCandidates: 0 }),
    ).toThrow(/maxCandidates must be an integer between 1 and 26/);
    expect(() =>
      buildDisoCompletionItems(
        source,
        target,
        { sources: [], targets: [] },
        { maxCandidates: 1.5 },
      ),
    ).toThrow(/maxCandidates/);
    expect(() =>
      buildDisoCompletionItems(source, target, { sources: [], targets: [] }, { maxCandidates: 27 }),
    ).toThrow(/maxCandidates/);
    expect(() =>
      buildDisoCompletionItems(
        source,
        target,
        { sources: [], targets: [] },
        { jaccardThreshold: 0 },
      ),
    ).toThrow(/jaccardThreshold must be in/);
    expect(() =>
      buildDisoCompletionItems(
        source,
        target,
        { sources: [], targets: [] },
        {
          jaccardThreshold: 1.5,
        },
      ),
    ).toThrow(/jaccardThreshold/);
    expect(() =>
      buildDisoCompletionItems(
        source,
        target,
        { sources: [], targets: [] },
        {
          jaccardThreshold: Number.NaN,
        },
      ),
    ).toThrow(/jaccardThreshold/);
  });
});

function itemFixture(): Parameters<typeof buildDisoCompletionPrompt>[1] {
  return [
    {
      source: `${S}A`,
      label: 'Alpha Beta',
      parents: ['Parent'],
      rule: 'ambiguous-label',
      candidates: [
        { id: `${T}X`, label: 'Alpha Beta', parents: ['Root', 'Other'] },
        { id: `${T}Y`, label: 'Alpha', parents: [] },
      ],
    },
    {
      source: `${S}B`,
      label: 'Gamma',
      parents: [],
      rule: 'token-overlap',
      candidates: [{ id: `${T}Z`, label: 'Gamma', parents: [] }],
    },
  ];
}

describe('chunkDisoCompletionItems', () => {
  it('splits into ordered batches and preserves an empty list', () => {
    const items = itemFixture();
    expect(chunkDisoCompletionItems(items, 1).map((batch) => batch.length)).toEqual([1, 1]);
    expect(chunkDisoCompletionItems(items, 5).map((batch) => batch.length)).toEqual([2]);
    expect(chunkDisoCompletionItems([], 3)).toEqual([]);
  });

  it('refuses a non-positive or fractional batch size', () => {
    expect(() => chunkDisoCompletionItems(itemFixture(), 0)).toThrow(
      /batchSize must be a positive integer/,
    );
    expect(() => chunkDisoCompletionItems(itemFixture(), 1.5)).toThrow(/batchSize/);
  });
});

describe('buildDisoCompletionPrompt', () => {
  it('renders source and candidate hints and parents and letters candidates in order', () => {
    const prompt = buildDisoCompletionPrompt('s-t', itemFixture());
    expect(prompt.system).toContain('closed list of candidate target classes');
    expect(prompt.system).toContain('Choose every candidate');
    expect(prompt.system).toContain('"choices"');
    expect(prompt.user).toContain('Pair: s-t');
    expect(prompt.user).toContain(
      '1. source: Alpha Beta [onto#A] (subclass of Parent) [ambiguous-label]',
    );
    expect(prompt.user).toContain('   a) Alpha Beta [onto#X] (subclass of Root, Other)');
    expect(prompt.user).toContain('   b) Alpha [onto#Y]');
    expect(prompt.user).toContain('2. source: Gamma [onto#B] [token-overlap]');
    expect(prompt.user).toContain('   a) Gamma [onto#Z]');
    expect(prompt.user).toContain('Return the JSON object now.');
  });

  it('keeps a compact namespace hint for slash, fragment and versioned IRIs', () => {
    const items = [
      {
        source: 'http://xmlns.com/foaf/0.1/Person',
        label: 'Person',
        parents: [],
        rule: 'token-overlap' as const,
        candidates: [
          { id: 'https://brickschema.org/schema/BrickTag#Active', label: 'Active', parents: [] },
          { id: 'http://qudt.org/vocab/unit/SEC', label: 'Sekunde', parents: [] },
          {
            id: 'http://vistology.com/ont/2006/JC3IEDM3.0/JC3IEDM.owl#ACTION',
            label: 'ACTIVE',
            parents: [],
          },
        ],
      },
    ];
    const prompt = buildDisoCompletionPrompt('s-t', items);
    expect(prompt.user).toContain('Person [foaf/Person]');
    expect(prompt.user).toContain('Active [BrickTag#Active]');
    expect(prompt.user).toContain('Sekunde [unit/SEC]');
    expect(prompt.user).toContain('ACTIVE [JC3IEDM#ACTION]');
  });

  it('falls back to the local name when a hint has only a version or no namespace', () => {
    const items = [
      {
        source: 'http://0.1/Person',
        label: 'Person',
        parents: [],
        rule: 'token-overlap' as const,
        candidates: [
          { id: 'http:///Thing', label: 'Thing', parents: [] },
          { id: '#Root', label: 'Root', parents: [] },
        ],
      },
    ];
    const prompt = buildDisoCompletionPrompt('s-t', items);
    expect(prompt.user).toContain('Person [0.1/Person]');
    expect(prompt.user).toContain('Thing [Thing]');
    expect(prompt.user).toContain('Root [Root]');
  });

  it('adds bounded definitions only when the definition context is requested', () => {
    const long = 'word '.repeat(60).trim();
    const items = [
      {
        source: 'http://s.example/onto#Alpha',
        label: 'Alpha',
        parents: [],
        note: '  A   source\nnote. ',
        rule: 'ambiguous-label' as const,
        candidates: [
          {
            id: 'http://t.example/onto#Beta',
            label: 'Beta',
            parents: [],
            note: long,
          },
        ],
      },
    ];
    const plain = buildDisoCompletionPrompt('s-t', items);
    expect(plain.user).not.toContain('definition:');
    const blank = [
      {
        source: 'http://s.example/onto#Blank',
        label: 'Blank',
        parents: [],
        note: '   ',
        rule: 'ambiguous-label' as const,
        candidates: [],
      },
    ];
    expect(buildDisoCompletionPrompt('s-t', blank, 'choices', 'definition').user).not.toContain(
      'definition:',
    );
    const defined = buildDisoCompletionPrompt('s-t', items, 'choices', 'definition');
    expect(defined.system).toBe(plain.system);
    expect(defined.user).toContain('Alpha [onto#Alpha] (definition: A source note.)');
    expect(defined.user).toContain('Beta [onto#Beta] (definition: word word');
    const line = defined.user.split('\n').find((one) => one.includes('Beta [onto#Beta]')) as string;
    const note = line.slice(line.indexOf('(definition: ') + '(definition: '.length, -1);
    expect(Array.from(note)).toHaveLength(200);
    expect(note.endsWith('…')).toBe(true);
  });

  it('switches to the independent-adjudication system prompt when asked for verdicts', () => {
    const choices = buildDisoCompletionPrompt('s-t', itemFixture());
    const verdicts = buildDisoCompletionPrompt('s-t', itemFixture(), 'verdicts');
    expect(verdicts.system).not.toBe(choices.system);
    expect(verdicts.system).toContain('Judge every listed candidate independently');
    expect(verdicts.system).toContain('"verdicts"');
    expect(verdicts.system).toContain('one boolean per listed candidate');
    expect(verdicts.user).toBe(choices.user);
  });
});

describe('parseDisoCompletion', () => {
  it('maps accepted answers to declared candidates and abstains on null or empty choices', () => {
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, choice: 'B' },
          { item: 2, choice: null },
          { item: 2, choice: '' },
          { item: 2, choice: undefined },
        ],
      }),
      itemFixture(),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([{ source: `${S}A`, target: `${T}Y` }]);
    expect(reading.dropped).toEqual(emptyDisoCompletionDropped());
  });

  it('parses an object wrapped in a code fence or prose', () => {
    const content = 'Here is the answer:\n```json\n{"matches":[{"item":2,"choice":"a"}]}\n```';
    const reading = parseDisoCompletion(content, itemFixture());
    expect(reading.ok && reading.selections).toEqual([{ source: `${S}B`, target: `${T}Z` }]);
  });

  it('refuses empty, unparseable and non-object answers by name', () => {
    expect(parseDisoCompletion('', itemFixture())).toEqual({ ok: false, code: 'unparsed' });
    expect(parseDisoCompletion('no json here', itemFixture())).toEqual({
      ok: false,
      code: 'unparsed',
    });
    expect(parseDisoCompletion('{broken', itemFixture())).toEqual({ ok: false, code: 'unparsed' });
    expect(parseDisoCompletion('prose {not json} prose', itemFixture())).toEqual({
      ok: false,
      code: 'unparsed',
    });
    expect(parseDisoCompletion('[1,2]', itemFixture())).toEqual({
      ok: false,
      code: 'not-an-object',
    });
    expect(parseDisoCompletion('{"matches":{}}', itemFixture())).toEqual({
      ok: false,
      code: 'missing-matches',
    });
    expect(parseDisoCompletion('{}', itemFixture())).toEqual({
      ok: false,
      code: 'missing-matches',
    });
  });

  it('counts malformed entries, out-of-range items, bad choices and duplicates by kind', () => {
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          null,
          [1],
          'x',
          { item: '1', choice: 'a' },
          { item: 1.5, choice: 'a' },
          { item: 0, choice: 'a' },
          { item: 9, choice: 'a' },
          { item: 1, choice: 7 },
          { item: 1, choice: 'zz' },
          { item: 1, choice: 'c' },
          { item: 1, choice: 'a' },
          { item: 1, choice: 'b' },
          { item: 2, choice: 'a' },
          { item: 2, choice: 'a' },
        ],
      }),
      itemFixture(),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([
      { source: `${S}A`, target: `${T}X` },
      { source: `${S}B`, target: `${T}Z` },
    ]);
    expect(reading.dropped).toEqual({
      malformed: 3,
      outOfRange: 4,
      badChoice: 3,
      duplicateItem: 2,
      duplicateTarget: 0,
      extraChoice: 0,
    });
  });

  it('accepts many-to-many selections across items and inside one choices list', () => {
    const sharedTarget = itemFixture();
    const items = [
      sharedTarget[0]!,
      {
        source: `${S}C`,
        label: 'Gamma',
        parents: [],
        rule: 'token-overlap' as const,
        candidates: [{ id: `${T}Y`, label: 'Alpha', parents: [] }],
      },
    ];
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, choices: ['a', 'b', 'b'] },
          { item: 2, choice: ['a'] },
        ],
      }),
      items,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([
      { source: `${S}A`, target: `${T}X` },
      { source: `${S}A`, target: `${T}Y` },
      { source: `${S}C`, target: `${T}Y` },
    ]);
    expect(reading.dropped.duplicateTarget).toBe(1);
  });

  it('keeps only the best-ranked candidate on a single-choice lexical-neighbour item', () => {
    const items = [
      {
        source: `${S}Depot`,
        label: 'Depot ammunition',
        parents: [],
        rule: 'token-overlap' as const,
        candidates: [
          { id: `${T}Best`, label: 'Ammunition Depot', parents: [] },
          { id: `${T}Worse`, label: 'Depot', parents: [] },
        ],
      },
      {
        source: `${S}Command`,
        label: 'Cool commands',
        parents: [],
        rule: 'token-bag' as const,
        candidates: [
          { id: `${T}First`, label: 'Cooling command', parents: [] },
          { id: `${T}Second`, label: 'Command cool', parents: [] },
        ],
      },
    ];
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, choices: ['b', 'a'] },
          { item: 2, choices: ['a', 'b'] },
        ],
      }),
      items,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([
      { source: `${S}Command`, target: `${T}First` },
      { source: `${S}Depot`, target: `${T}Best` },
    ]);
    expect(reading.dropped.extraChoice).toBe(2);
  });

  it('still accepts several choices on an ambiguous-label list', () => {
    const reading = parseDisoCompletion(
      JSON.stringify({ matches: [{ item: 1, choices: ['a', 'b'] }] }),
      itemFixture(),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([
      { source: `${S}A`, target: `${T}X` },
      { source: `${S}A`, target: `${T}Y` },
    ]);
    expect(reading.dropped.extraChoice).toBe(0);
  });

  it('counts a non-list choices value as a bad choice and prefers choices over choice', () => {
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, choices: 7 },
          { item: 2, choices: ['a'], choice: 'b' },
          { item: 2, choices: [] },
        ],
      }),
      itemFixture(),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([{ source: `${S}B`, target: `${T}Z` }]);
    expect(reading.dropped.badChoice).toBe(1);
  });

  it('sorts selections by source id', () => {
    const items = [...itemFixture()].reverse();
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, choice: 'a' },
          { item: 2, choice: 'a' },
        ],
      }),
      items,
    );
    expect(reading.ok && reading.selections.map((one) => one.source)).toEqual([`${S}A`, `${S}B`]);
  });

  it('reads one boolean verdict per candidate from the independent-adjudication answer', () => {
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, verdicts: [true, false] },
          { item: 2, verdicts: [true] },
        ],
      }),
      itemFixture(),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([
      { source: `${S}A`, target: `${T}X` },
      { source: `${S}B`, target: `${T}Z` },
    ]);
    expect(reading.dropped).toEqual({
      malformed: 0,
      outOfRange: 0,
      badChoice: 0,
      duplicateItem: 0,
      duplicateTarget: 0,
      extraChoice: 0,
    });
  });

  it('abstains on all-false or null verdicts and refuses malformed verdict arrays', () => {
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, verdicts: [false, false] },
          { item: 2, verdicts: null },
          { item: 1, verdicts: [true] },
          { item: 2, verdicts: 'yes' },
          { item: 1, verdicts: [true, 'yes'] },
        ],
      }),
      itemFixture(),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([{ source: `${S}A`, target: `${T}X` }]);
    expect(reading.dropped.badChoice).toBe(3);
  });

  it('enforces the single-choice contract on verdicts and prefers choices when both appear', () => {
    const items = [
      {
        source: `${S}Depot`,
        label: 'Depot',
        parents: [],
        rule: 'token-overlap' as const,
        candidates: [
          { id: `${T}Best`, label: 'Depot', parents: [] },
          { id: `${T}Worse`, label: 'Depot', parents: [] },
        ],
      },
      {
        source: `${S}Thing`,
        label: 'Thing',
        parents: [],
        rule: 'ambiguous-label' as const,
        candidates: [
          { id: `${T}T1`, label: 'Thing', parents: [] },
          { id: `${T}T2`, label: 'Thing', parents: [] },
        ],
      },
    ];
    const reading = parseDisoCompletion(
      JSON.stringify({
        matches: [
          { item: 1, verdicts: [true, true] },
          { item: 2, verdicts: [false, true], choices: ['a'] },
        ],
      }),
      items,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.selections).toEqual([
      { source: `${S}Depot`, target: `${T}Best` },
      { source: `${S}Thing`, target: `${T}T1` },
    ]);
    expect(reading.dropped.extraChoice).toBe(1);
  });
});

describe('admitDisoCompletionItems', () => {
  it('admits a one-candidate ambiguous-label item whose source has a named superclass', () => {
    const source = document('s', [
      { id: `${S}Region`, label: 'Region', subClassOf: [`${S}Space`] },
      { id: `${S}Region2`, label: 'Region' },
    ]);
    const target = document('t', [{ id: `${T}Region`, label: 'Region' }]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items.map((item) => [item.source, item.rule, item.candidates.length])).toEqual([
      [`${S}Region`, 'ambiguous-label', 1],
      [`${S}Region2`, 'ambiguous-label', 1],
    ]);
    expect(admitDisoCompletionItems(items)).toEqual([
      { source: `${S}Region`, target: `${T}Region` },
    ]);
  });

  it('leaves top-level, multi-candidate and non-label rules to the model', () => {
    const source = document('s', [
      { id: `${S}Top`, label: 'Top' },
      { id: `${S}Top2`, label: 'Top' },
      { id: `${S}Shared`, label: 'Shared', subClassOf: [`${S}Root`] },
      { id: `${S}Shared2`, label: 'Shared' },
      { id: `${S}Depot`, label: 'Depot ammunition', subClassOf: [`${S}Root`] },
      { id: `${S}Shop`, label: 'Shop', subClassOf: [`${S}Root`] },
      { id: `${S}Shop2`, label: 'Shop' },
    ]);
    const target = document('t', [
      { id: `${T}Top`, label: 'Top' },
      { id: `${T}SharedA`, label: 'Shared' },
      { id: `${T}SharedB`, label: 'Shared' },
      { id: `${T}AmmoDepot`, label: 'Ammunition Depot' },
      { id: `${T}Shop`, label: 'Shop' },
    ]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(items.map((item) => [item.source, item.rule, item.candidates.length])).toEqual([
      [`${S}Depot`, 'token-overlap', 1],
      [`${S}Shared`, 'ambiguous-label', 2],
      [`${S}Shared2`, 'ambiguous-label', 2],
      [`${S}Shop`, 'ambiguous-label', 1],
      [`${S}Shop2`, 'ambiguous-label', 1],
      [`${S}Top`, 'ambiguous-label', 1],
      [`${S}Top2`, 'ambiguous-label', 1],
    ]);
    expect(admitDisoCompletionItems(items)).toEqual([{ source: `${S}Shop`, target: `${T}Shop` }]);
  });

  it('admits every anchored one-candidate item, including many-to-one, sorted deterministically', () => {
    const source = document('s', [
      { id: `${S}Zed`, label: 'Zed', subClassOf: [`${S}Root`] },
      { id: `${S}Zed2`, label: 'Zed' },
      { id: `${S}Alpha`, label: 'Alpha', subClassOf: [`${S}Root`] },
      { id: `${S}Alpha2`, label: 'Alpha' },
    ]);
    const target = document('t', [
      { id: `${T}Shared`, label: 'Zed' },
      { id: `${T}Alpha`, label: 'Alpha' },
    ]);
    const items = buildDisoCompletionItems(source, target, { sources: [], targets: [] });
    expect(admitDisoCompletionItems(items)).toEqual([
      { source: `${S}Alpha`, target: `${T}Alpha` },
      { source: `${S}Zed`, target: `${T}Shared` },
    ]);
    expect(admitDisoCompletionItems([])).toEqual([]);
  });

  it('breaks ties between two admitted targets of one source by target IRI', () => {
    const synthetic = [
      { source: `${S}One`, target: `${T}Zeta` },
      { source: `${S}One`, target: `${T}Alpha` },
    ].map((one) => ({
      source: one.source,
      label: 'One',
      parents: ['Root'],
      rule: 'ambiguous-label' as const,
      candidates: [{ id: one.target, label: 'One', parents: [] }],
    }));
    expect(admitDisoCompletionItems(synthetic)).toEqual([
      { source: `${S}One`, target: `${T}Alpha` },
      { source: `${S}One`, target: `${T}Zeta` },
    ]);
  });
});

describe('resolveDisoCompletionItems', () => {
  function item(
    source: string,
    label: string,
    parents: readonly string[],
    candidates: readonly { id: string; label: string; parents?: readonly string[] }[],
  ): DisoCompletionItem {
    return {
      source,
      label,
      parents,
      rule: 'ambiguous-label',
      candidates: candidates.map((candidate) => ({
        id: candidate.id,
        label: candidate.label,
        parents: candidate.parents ?? [],
      })),
    };
  }

  it('selects every candidate when the list holds identical duplicates', () => {
    const items = [
      item(
        `${S}Office`,
        'Office',
        ['Facility'],
        [
          { id: `${T}BrickOffice`, label: 'Office', parents: ['Room'] },
          { id: `${T}RecOffice`, label: 'Office', parents: ['Room'] },
        ],
      ),
    ];
    expect(resolveDisoCompletionItems(items)).toEqual([
      { source: `${S}Office`, target: `${T}BrickOffice` },
      { source: `${S}Office`, target: `${T}RecOffice` },
    ]);
  });

  it('selects the one candidate sharing the source namespace hint', () => {
    const items = [
      item(
        'http://schema.org/Person',
        'Person',
        [],
        [
          {
            id: 'http://www.ontologydesignpatterns.org/ont/dul/DUL.owl#Person',
            label: 'Person',
            parents: ['Agent'],
          },
          { id: 'https://schema.org/Person', label: 'Person' },
        ],
      ),
    ];
    expect(resolveDisoCompletionItems(items)).toEqual([
      { source: 'http://schema.org/Person', target: 'https://schema.org/Person' },
    ]);
  });

  it('selects the one candidate sharing a parent name with the source', () => {
    const items = [
      item(
        `${S}Person`,
        'Person',
        ['Agent'],
        [
          { id: `${T}DulPerson`, label: 'Person', parents: ['Agent'] },
          { id: `${T}SchemaPerson`, label: 'Person' },
        ],
      ),
    ];
    expect(resolveDisoCompletionItems(items)).toEqual([
      { source: `${S}Person`, target: `${T}DulPerson` },
    ]);
  });

  it('leaves single-candidate and structurally unresolved lists to the model', () => {
    const items = [
      item(`${S}Single`, 'Single', ['Root'], [{ id: `${T}Single`, label: 'Single' }]),
      item(
        `${S}Space`,
        'Space',
        ['Physical'],
        [
          { id: `${T}BrickSpace`, label: 'Space', parents: ['Location'] },
          { id: `${T}RecSpace`, label: 'Space', parents: ['Resource'] },
        ],
      ),
      item(
        `${S}Different`,
        'Different',
        [],
        [
          { id: `${T}One`, label: 'Other' },
          { id: `${T}Two`, label: 'Third' },
        ],
      ),
    ];
    expect(resolveDisoCompletionItems(items)).toEqual([]);
  });

  it('does not resolve a namespace hint shared by two candidates, and sorts deterministically', () => {
    const blank = item(
      `${S}Blank`,
      '   ',
      [],
      [
        { id: `${T}BlankA`, label: '   ' },
        { id: `${T}BlankB`, label: '   ' },
      ],
    );
    expect(resolveDisoCompletionItems([blank])).toEqual([]);
    const sharedHint = item(
      'http://a.example/onto#Same',
      'Same',
      [],
      [
        { id: 'http://b.example/onto#Same', label: 'Same' },
        { id: 'http://c.example/onto#Same', label: 'Same' },
      ],
    );
    // Both candidates carry the same hint, but they are also identical, so the identical rule wins.
    expect(resolveDisoCompletionItems([sharedHint])).toEqual([
      { source: 'http://a.example/onto#Same', target: 'http://b.example/onto#Same' },
      { source: 'http://a.example/onto#Same', target: 'http://c.example/onto#Same' },
    ]);
    const hintOnly = item(
      'http://a.example/onto#Same',
      'Same',
      [],
      [
        { id: 'http://b.example/onto#Same', label: 'Same', parents: ['One'] },
        { id: 'http://c.example/onto#Same', label: 'Same', parents: ['Two'] },
      ],
    );
    // Both carry the source hint, so the unique-hint rule refuses and the list stays with the model.
    expect(resolveDisoCompletionItems([hintOnly])).toEqual([]);
    const ordered = [
      item(
        `${S}B`,
        'B',
        [],
        [
          { id: `${T}Y`, label: 'B', parents: ['Root'] },
          { id: `${T}X`, label: 'B', parents: ['Other'] },
        ],
      ),
      item(
        `${S}A`,
        'A',
        [],
        [
          { id: `${T}Z`, label: 'A', parents: ['Root'] },
          { id: `${T}W`, label: 'A', parents: ['Other'] },
        ],
      ),
    ];
    // Both candidates share the source label but differ in parents; no parent or hint rule applies.
    expect(resolveDisoCompletionItems(ordered)).toEqual([]);
  });
});

describe('resolveDisoTokenOverlapTargets', () => {
  function tokenItem(
    source: string,
    label: string,
    candidates: readonly { readonly id: string; readonly label: string }[],
    rule: 'token-overlap' | 'ambiguous-label' = 'token-overlap',
  ): DisoCompletionItem {
    return {
      source,
      label,
      parents: [],
      rule,
      candidates: candidates.map((candidate) => ({
        id: candidate.id,
        label: candidate.label,
        parents: [],
      })),
    };
  }

  it('keeps the closest token-overlap source when two sources reach one target', () => {
    const items = [
      tokenItem(`${S}DepotAmmunition`, 'Depot, ammunition', [
        { id: `${T}AmmunitionDepot`, label: 'Ammunition Depot' },
      ]),
      tokenItem(`${S}DepotMissile`, 'Depot, missile ammunition', [
        { id: `${T}AmmunitionDepot`, label: 'Ammunition Depot' },
      ]),
    ];
    const selections = [
      { source: `${S}DepotAmmunition`, target: `${T}AmmunitionDepot` },
      { source: `${S}DepotMissile`, target: `${T}AmmunitionDepot` },
    ];
    expect(resolveDisoTokenOverlapTargets(items, selections)).toEqual([
      { source: `${S}DepotAmmunition`, target: `${T}AmmunitionDepot` },
    ]);
  });

  it('leaves ties, single selections, mixed rules and unknown candidates untouched', () => {
    const items = [
      tokenItem(`${S}DepotA`, 'Depot, ammunition', [
        { id: `${T}Depot`, label: 'Ammunition Depot' },
      ]),
      tokenItem(`${S}DepotB`, 'Ammunition, depot', [
        { id: `${T}Depot`, label: 'Ammunition Depot' },
      ]),
      tokenItem(`${S}Single`, 'Cool command', [{ id: `${T}Cool`, label: 'Cooling Command' }]),
      tokenItem(`${S}Mixed`, 'Depot, missile ammunition', [
        { id: `${T}Mixed`, label: 'Ammunition Depot' },
      ]),
      tokenItem(
        `${S}Ambiguous`,
        'Depot, ammunition',
        [{ id: `${T}Mixed`, label: 'Ammunition Depot' }],
        'ambiguous-label',
      ),
      tokenItem(`${S}Unknown`, 'Depot, ammunition', [
        { id: `${T}Other`, label: 'Ammunition Depot' },
      ]),
      tokenItem(`${S}Unlisted`, 'Depot, ammunition', [
        { id: `${T}Listed`, label: 'Ammunition Depot' },
      ]),
    ];
    const selections = [
      // Tie at Jaccard 1.0: both sources remain.
      { source: `${S}DepotA`, target: `${T}Depot` },
      { source: `${S}DepotB`, target: `${T}Depot` },
      // A single selection into a target is not a competition.
      { source: `${S}Single`, target: `${T}Cool` },
      // A token-overlap member beside an ambiguous-label member leaves the group alone.
      { source: `${S}Mixed`, target: `${T}Mixed` },
      { source: `${S}Ambiguous`, target: `${T}Mixed` },
      // A selection whose target is not a declared candidate is a non-qualifying member too.
      { source: `${S}Unknown`, target: `${T}NotACandidate` },
      { source: `${S}Unlisted`, target: `${T}Listed` },
      { source: `${S}Unlisted`, target: `${T}NotACandidate` },
    ];
    expect(resolveDisoTokenOverlapTargets(items, selections)).toEqual(selections);
  });

  it('returns the selections unchanged when no item is a token-overlap list', () => {
    const items = [
      tokenItem(`${S}Alpha`, 'Alpha', [{ id: `${T}Alpha`, label: 'Alpha' }], 'ambiguous-label'),
    ];
    const selections = [{ source: `${S}Alpha`, target: `${T}Alpha` }];
    expect(resolveDisoTokenOverlapTargets(items, selections)).toEqual(selections);
  });

  it('treats two blank token sets as similarity zero rather than a unique winner', () => {
    const items = [
      tokenItem(`${S}BlankA`, '   ', [{ id: `${T}Blank`, label: '   ' }]),
      tokenItem(`${S}BlankB`, '   ', [{ id: `${T}Blank`, label: '   ' }]),
    ];
    const selections = [
      { source: `${S}BlankA`, target: `${T}Blank` },
      { source: `${S}BlankB`, target: `${T}Blank` },
    ];
    expect(resolveDisoTokenOverlapTargets(items, selections)).toEqual(selections);
  });

  it('keeps the strictly highest similarity even beside a lower third member', () => {
    const items = [
      tokenItem(`${S}Exact`, 'Ammunition Depot', [{ id: `${T}Depot`, label: 'Ammunition Depot' }]),
      tokenItem(`${S}Partial`, 'Depot, missile ammunition', [
        { id: `${T}Depot`, label: 'Ammunition Depot' },
      ]),
      tokenItem(`${S}Other`, 'Depot, missile ammunition', [
        { id: `${T}Depot`, label: 'Ammunition Depot' },
      ]),
    ];
    const selections = [
      { source: `${S}Partial`, target: `${T}Depot` },
      { source: `${S}Other`, target: `${T}Depot` },
      { source: `${S}Exact`, target: `${T}Depot` },
    ];
    expect(resolveDisoTokenOverlapTargets(items, selections)).toEqual([
      { source: `${S}Exact`, target: `${T}Depot` },
    ]);
  });
});
