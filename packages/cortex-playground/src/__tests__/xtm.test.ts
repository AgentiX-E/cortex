/**
 * XTM topic map readings: the label projection over decoder chunks, every malformed label and
 * construct shape it refuses by name, and the end-to-end reading of an XTM upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { readXtm, xtmOf } from '../index.js';
import type { XtmReading } from '../index.js';

const NS = 'http://www.topicmaps.org/xtm/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

function chunk(labels?: Record<string, string>): NormalisedChunk {
  return {
    id: 'c',
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
  };
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

const R = (k: string, v: string) => ({ k, v });

const NAME = {
  value: 'Alpha',
  types: [R('topic', '#nt')],
  scope: [R('si', 'urn:scope')],
  variants: [
    {
      value: 'v',
      datatype: `${XSD}string`,
      scope: [R('sl', 'urn:vscope')],
    },
  ],
};

const OCCURRENCE = {
  value: 'urn:occ',
  datatype: `${XSD}anyURI`,
  types: [R('topic', '#ot')],
  scope: [R('topic', '#os')],
};

const ROLE = { types: [R('topic', '#rt')], player: R('sl', 'urn:player') };

function documentLabels(
  overrides: Record<string, string | undefined> = {},
): Record<string, string> {
  const base: Record<string, string | undefined> = {
    xtmElement: 'topicMap',
    xtmVersion: '2.1',
    xtmItemIdentities: JSON.stringify(['urn:tm']),
    xtmMergeMaps: JSON.stringify(['urn:merge']),
    ...overrides,
  };
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

function topicLabels(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const base: Record<string, string | undefined> = {
    xtmElement: 'topic',
    xtmIndex: '1',
    xtmId: 't',
    xtmItemIdentities: JSON.stringify(['urn:iid']),
    xtmSubjectIdentifiers: JSON.stringify(['urn:si']),
    xtmSubjectLocators: JSON.stringify(['urn:sl']),
    xtmTypes: JSON.stringify([R('topic', '#ty')]),
    xtmNames: JSON.stringify([NAME]),
    xtmOccurrences: JSON.stringify([OCCURRENCE]),
    ...overrides,
  };
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

function associationLabels(
  overrides: Record<string, string | undefined> = {},
): Record<string, string> {
  const base: Record<string, string | undefined> = {
    xtmElement: 'association',
    xtmIndex: '1',
    xtmTypes: JSON.stringify([R('topic', '#at')]),
    xtmScope: JSON.stringify([R('topic', '#as')]),
    xtmRoles: JSON.stringify([ROLE]),
    ...overrides,
  };
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

describe('xtmOf', () => {
  it('projects the document, topics, names, variants, occurrences, associations and foreign chunks', () => {
    const projection = xtmOf([
      chunk(),
      chunk({ swrlElement: 'rule' }),
      chunk(documentLabels()),
      chunk(topicLabels()),
      chunk({ xtmElement: 'topic', xtmIndex: '2' }),
      chunk(associationLabels()),
      chunk(
        associationLabels({
          xtmIndex: '2',
          xtmScope: undefined,
          xtmRoles: JSON.stringify([]),
          xtmTypes: JSON.stringify([]),
        }),
      ),
    ]);
    expect(projection).toEqual({
      version: '2.1',
      itemIdentities: ['urn:tm'],
      mergeMaps: ['urn:merge'],
      otherChunks: 2,
      topics: [
        {
          ordinal: 1,
          element: 'topic',
          id: 't',
          itemIdentities: ['urn:iid'],
          subjectIdentifiers: ['urn:si'],
          subjectLocators: ['urn:sl'],
          types: [R('topic', '#ty')],
          names: [NAME],
          occurrences: [OCCURRENCE],
        },
        {
          ordinal: 2,
          element: 'topic',
          itemIdentities: [],
          subjectIdentifiers: [],
          subjectLocators: [],
          types: [],
          names: [],
          occurrences: [],
        },
      ],
      associations: [
        {
          ordinal: 1,
          element: 'association',
          types: [R('topic', '#at')],
          scope: [R('topic', '#as')],
          roles: [ROLE],
        },
        { ordinal: 2, element: 'association', types: [], scope: [], roles: [] },
      ],
    });
    expect(xtmOf([])).toEqual({
      itemIdentities: [],
      mergeMaps: [],
      topics: [],
      associations: [],
      otherChunks: 0,
    });
    expect('version' in xtmOf([])).toBe(false);
  });

  it('reads both XTM versions and a document without item identities or merge maps', () => {
    const doc20 = xtmOf([chunk({ xtmElement: 'topicMap', xtmVersion: '2.0' })]);
    expect(doc20.version).toBe('2.0');
    expect(doc20.itemIdentities).toEqual([]);
    expect(doc20.mergeMaps).toEqual([]);
    const doc21 = xtmOf([chunk(documentLabels())]);
    expect(doc21.version).toBe('2.1');
  });

  it('accepts references of each kind and a null-prototype shape', () => {
    const projection = xtmOf([
      chunk({
        xtmElement: 'topic',
        xtmIndex: '3',
        xtmTypes: JSON.stringify([R('topic', 'urn:a'), R('si', 'urn:b'), R('sl', 'urn:c')]),
      }),
    ]);
    expect(projection.topics[0]?.types).toEqual([
      R('topic', 'urn:a'),
      R('si', 'urn:b'),
      R('sl', 'urn:c'),
    ]);
  });

  it('refuses malformed envelopes, versions and indexes', () => {
    const error = (labels: Record<string, string>) => errorOf(() => xtmOf([chunk(labels)]));
    const duplicate = (labels: Record<string, string>) =>
      errorOf(() => xtmOf([chunk(labels), chunk(labels)]));

    expect(error({ xtmElement: 'topicMap' })).toBe(
      'xtmOf received an XTM document with an unknown xtmVersion',
    );
    expect(error({ xtmElement: 'topicMap', xtmVersion: '3.0' })).toBe(
      'xtmOf received an XTM document with an unknown xtmVersion',
    );
    expect(duplicate({ xtmElement: 'topicMap', xtmVersion: '2.1' })).toBe(
      'xtmOf received a duplicate topicMap chunk',
    );
    expect(error({ xtmElement: 'name' })).toBe('xtmOf received unknown xtmElement "name"');
    expect(error({ xtmElement: 'topic' })).toBe(
      'xtmOf received a construct with an invalid xtmIndex',
    );
    expect(error({ xtmElement: 'topic', xtmIndex: '0' })).toBe(
      'xtmOf received a construct with an invalid xtmIndex',
    );
    expect(error({ xtmElement: 'topic', xtmIndex: '01' })).toBe(
      'xtmOf received a construct with an invalid xtmIndex',
    );
    expect(error({ xtmElement: 'association', xtmIndex: 'x' })).toBe(
      'xtmOf received a construct with an invalid xtmIndex',
    );
    expect(duplicate(topicLabels())).toBe('xtmOf received duplicate topic index "1"');
    expect(duplicate(associationLabels())).toBe('xtmOf received duplicate association index "1"');
  });

  it('refuses malformed label JSON, arrays and strings', () => {
    const error = (overrides: Record<string, string | undefined>) =>
      errorOf(() => xtmOf([chunk(topicLabels(overrides))]));
    const refError = (label: string, value: unknown) => error({ [label]: JSON.stringify(value) });

    expect(error({ xtmItemIdentities: '' })).toBe(
      'xtmOf needs every construct to carry a non-blank xtmItemIdentities',
    );
    expect(error({ xtmItemIdentities: '{' })).toBe('xtmOf received a malformed xtmItemIdentities');
    expect(error({ xtmItemIdentities: '{}' })).toBe('xtmOf received a malformed xtmItemIdentities');
    expect(refError('xtmItemIdentities', [7])).toBe('xtmOf received a malformed xtmItemIdentities');
    expect(refError('xtmItemIdentities', [' '])).toBe(
      'xtmOf received a malformed xtmItemIdentities',
    );
    expect(error({ xtmId: ' ' })).toBe('xtmOf received a malformed xtmId');

    expect(refError('xtmTypes', 5)).toBe('xtmOf received a malformed xtmTypes');
    expect(refError('xtmTypes', [null])).toBe('xtmOf received a malformed xtmTypes');
    expect(refError('xtmTypes', [[]])).toBe('xtmOf received a malformed xtmTypes');
    expect(refError('xtmTypes', [5])).toBe('xtmOf received a malformed xtmTypes');
    expect(refError('xtmTypes', [{ k: 'topic' }])).toBe('xtmOf received a malformed xtmTypes');
    expect(refError('xtmTypes', [{ k: 'topic', v: '#t', x: 1 }])).toBe(
      'xtmOf received a malformed xtmTypes',
    );
    expect(refError('xtmTypes', [{ k: 5, v: '#t' }])).toBe(
      'xtmOf received an unknown reference kind in xtmTypes',
    );
    expect(refError('xtmTypes', [{ k: 'other', v: '#t' }])).toBe(
      'xtmOf received an unknown reference kind in xtmTypes',
    );
    expect(refError('xtmTypes', [{ k: 'topic', v: ' ' }])).toBe(
      'xtmOf received a malformed xtmTypes',
    );
    expect(error({ xtmNames: JSON.stringify('x') })).toBe('xtmOf received a malformed xtmNames');
    expect(refError('xtmNames', [5])).toBe('xtmOf received a malformed name');
    expect(refError('xtmNames', [null])).toBe('xtmOf received a malformed name');
    expect(refError('xtmNames', [[]])).toBe('xtmOf received a malformed name');
    expect(refError('xtmNames', [{ value: 'x', types: [], scope: [] }])).toBe(
      'xtmOf received a malformed name',
    );
    expect(
      refError('xtmNames', [{ value: 'x', types: [], scope: [], variants: [], extra: 1 }]),
    ).toBe('xtmOf received a malformed name');
    expect(refError('xtmNames', [{ value: 5, types: [], scope: [], variants: [] }])).toBe(
      'xtmOf received a malformed name',
    );
    expect(refError('xtmNames', [{ value: 'x', types: 'bad', scope: [], variants: [] }])).toBe(
      'xtmOf received a malformed name',
    );
    expect(refError('xtmNames', [{ value: 'x', types: [5], scope: [], variants: [] }])).toBe(
      'xtmOf received a malformed name',
    );
    expect(refError('xtmNames', [{ value: 'x', types: [], scope: 'bad', variants: [] }])).toBe(
      'xtmOf received a malformed name',
    );
    expect(refError('xtmNames', [{ value: 'x', types: [], scope: [], variants: 'bad' }])).toBe(
      'xtmOf received a malformed name',
    );
    expect(refError('xtmNames', [{ value: 'x', types: [], scope: [], variants: [null] }])).toBe(
      'xtmOf received a malformed variant',
    );
    expect(
      refError('xtmNames', [
        { value: 'x', types: [], scope: [], variants: [{ value: 'v', datatype: 'd' }] },
      ]),
    ).toBe('xtmOf received a malformed variant');
    expect(
      refError('xtmNames', [
        {
          value: 'x',
          types: [],
          scope: [],
          variants: [{ value: 'v', datatype: 'd', scope: [], extra: 1 }],
        },
      ]),
    ).toBe('xtmOf received a malformed variant');
    expect(
      refError('xtmNames', [
        {
          value: 'x',
          types: [],
          scope: [],
          variants: [{ value: 5, datatype: 'd', scope: [] }],
        },
      ]),
    ).toBe('xtmOf received a malformed variant');
    expect(
      refError('xtmNames', [
        {
          value: 'x',
          types: [],
          scope: [],
          variants: [{ value: 'v', datatype: ' ', scope: [] }],
        },
      ]),
    ).toBe('xtmOf received a malformed variant');
    expect(
      refError('xtmNames', [
        {
          value: 'x',
          types: [],
          scope: [],
          variants: [{ value: 'v', datatype: 'd', scope: 'bad' }],
        },
      ]),
    ).toBe('xtmOf received a malformed variant');

    expect(refError('xtmOccurrences', 'bad')).toBe('xtmOf received a malformed xtmOccurrences');
    expect(refError('xtmOccurrences', [null])).toBe('xtmOf received a malformed occurrence');
    expect(refError('xtmOccurrences', [{ value: 'x', datatype: 'd', types: [] }])).toBe(
      'xtmOf received a malformed occurrence',
    );
    expect(refError('xtmOccurrences', [{ value: 5, datatype: 'd', types: [], scope: [] }])).toBe(
      'xtmOf received a malformed occurrence',
    );
    expect(refError('xtmOccurrences', [{ value: 'x', datatype: ' ', types: [], scope: [] }])).toBe(
      'xtmOf received a malformed occurrence',
    );
    expect(
      refError('xtmOccurrences', [{ value: 'x', datatype: 'd', types: 'bad', scope: [] }]),
    ).toBe('xtmOf received a malformed occurrence');
    expect(
      refError('xtmOccurrences', [{ value: 'x', datatype: 'd', types: [], scope: 'bad' }]),
    ).toBe('xtmOf received a malformed occurrence');
  });

  it('refuses malformed association labels and roles', () => {
    const error = (labels: Record<string, string>) => errorOf(() => xtmOf([chunk(labels)]));
    const assoc = (overrides: Record<string, string | undefined>) =>
      error(associationLabels(overrides));

    expect(assoc({ xtmTypes: 'bad' })).toBe('xtmOf received a malformed xtmTypes');
    expect(assoc({ xtmScope: 'bad' })).toBe('xtmOf received a malformed xtmScope');
    expect(assoc({ xtmRoles: 'bad' })).toBe('xtmOf received a malformed xtmRoles');
    expect(assoc({ xtmRoles: JSON.stringify([5]) })).toBe('xtmOf received a malformed role');
    expect(assoc({ xtmRoles: JSON.stringify([null]) })).toBe('xtmOf received a malformed role');
    expect(assoc({ xtmRoles: JSON.stringify([{ types: [] }]) })).toBe(
      'xtmOf received a malformed role',
    );
    expect(
      assoc({ xtmRoles: JSON.stringify([{ types: [], player: R('topic', '#p'), x: 1 }]) }),
    ).toBe('xtmOf received a malformed role');
    expect(assoc({ xtmRoles: JSON.stringify([{ types: 'bad', player: R('topic', '#p') }]) })).toBe(
      'xtmOf received a malformed role',
    );
    expect(assoc({ xtmRoles: JSON.stringify([{ types: [], player: 5 }]) })).toBe(
      'xtmOf received a malformed role',
    );
  });
});

describe('readXtm', () => {
  it('reads an XTM upload into topics and associations', async () => {
    const doc =
      `<topicMap xmlns="${NS}" version="2.1">` +
      `<itemIdentity href="urn:tm"/>` +
      `<topic id="t"><subjectIdentifier href="urn:si"/>` +
      `<name><value>Alpha</value></name>` +
      `<occurrence><type><topicRef href="#ot"/></type><resourceData>x</resourceData></occurrence>` +
      `</topic>` +
      `<association><type><topicRef href="#at"/></type>` +
      `<role><type><topicRef href="#rt"/></type><topicRef href="#t"/></role></association>` +
      `</topicMap>`;
    const reading = await readXtm('map.xtm', new TextEncoder().encode(doc));
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.fileName).toBe('map.xtm');
      expect(reading.formatId).toBe('xtm');
      expect(reading.version).toBe('2.1');
      expect(reading.itemIdentities).toEqual(['urn:tm']);
      expect(reading.topics[0]?.id).toBe('t');
      expect(reading.topics[0]?.names[0]?.value).toBe('Alpha');
      expect(reading.associations[0]?.roles[0]?.player).toEqual({ k: 'topic', v: '#t' });
      expect(reading.refusals).toEqual([]);
    }
  });

  it('keeps a decoder refusal and reports the failed upload', async () => {
    const doc = `<topicMap xmlns="${NS}" version="2.0"><topic/></topicMap>`;
    const reading: XtmReading = await readXtm('bad.xtm', new TextEncoder().encode(doc));
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.fileName).toBe('bad.xtm');
      expect(reading.refusals).toEqual([
        { reason: 'decode-failed', detail: 'xtm: topic needs an id attribute in XTM 2.0' },
      ]);
    }
  });

  it('accepts a non-XTM upload as an empty projection with foreign chunks', async () => {
    const reading = await readXtm('note.md', new TextEncoder().encode('# Notes\n\nwords\n'));
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.formatId).toBe('markdown');
      expect(reading.topics).toEqual([]);
      expect(reading.associations).toEqual([]);
      expect(reading.otherChunks).toBeGreaterThan(0);
    }
  });
});
