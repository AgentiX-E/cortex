/**
 * The XTM topic map drawing: ring slots from the fixed unit-circle table, association diamonds at
 * the players' centroid, role labels on the edges, reference resolution by topic id / subject
 * identifier / subject locator, unresolved roles, caps, display-name fallbacks and escaping.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { MAX_MAP_ASSOCIATIONS, MAX_MAP_TOPICS, xtmMapSvg, xtmOf } from '../index.js';
import type { XtmReading } from '../index.js';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

const R = (k: string, v: string) => ({ k, v });

type AcceptedReading = Extract<XtmReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[], fileName = 'map.xtm'): AcceptedReading {
  const projection = xtmOf(chunks);
  return { ok: true, fileName, formatId: 'xtm', ...projection, refusals: [] };
}

const NAME = (value: string) => ({ value, types: [], scope: [], variants: [] });

describe('xtmMapSvg', () => {
  it('draws one topic at the top of the ring and one association at its centroid with its role', () => {
    const reading = readingOf([
      chunk({
        xtmElement: 'topic',
        xtmIndex: '1',
        xtmId: 't',
        xtmSubjectIdentifiers: JSON.stringify(['http://example.org/si']),
        xtmSubjectLocators: JSON.stringify(['http://example.org/sl']),
        xtmNames: JSON.stringify([NAME('Alpha')]),
      }),
      chunk({
        xtmElement: 'association',
        xtmIndex: '1',
        xtmTypes: JSON.stringify([R('topic', 'http://example.org/at')]),
        xtmRoles: JSON.stringify([
          {
            types: [R('topic', 'http://example.org/rt')],
            player: R('sl', 'http://example.org/sl'),
          },
        ]),
      }),
    ]);
    const view = xtmMapSvg(reading);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.width).toBe(640);
    expect(view.height).toBe(420);
    expect(view.placedTopics).toBe(1);
    expect(view.totalTopics).toBe(1);
    expect(view.placedAssociations).toBe(1);
    expect(view.totalAssociations).toBe(1);
    expect(view.unresolvedRoles).toBe(0);
    expect(view.truncated).toBe(0);
    expect(view.caption).toBe('Topic map: 1 of 1 topic(s) and 1 of 1 association(s) drawn.');
    expect(view.svg).toContain('viewBox="0 0 640 420" width="640" height="420"');
    expect(view.svg).toContain('aria-labelledby="xtm-map-title xtm-map-desc"');
    expect(view.svg).toContain('<title id="xtm-map-title">XTM topic map</title>');
    expect(view.svg).toContain(`<desc id="xtm-map-desc">${view.caption}</desc>`);
    expect(view.svg).toContain(
      '<polygon class="pg-svg-association" points="320,37 327,44 320,51 313,44"/>',
    );
    expect(view.svg).toContain('<line class="pg-svg-edge" x1="320" y1="44" x2="320" y2="44"/>');
    expect(view.svg).toContain(
      '<g class="pg-svg-association-label"><title>association 1: at</title>' +
        '<text x="330" y="48">at</text></g>',
    );
    expect(view.svg).toContain(
      '<text class="pg-svg-role" x="320" y="44" text-anchor="middle">rt</text>',
    );
    expect(view.svg).toContain(
      '<g class="pg-svg-topic"><title>Alpha — t, http://example.org/si, http://example.org/sl</title>' +
        '<circle cx="320" cy="44" r="6"/>' +
        '<text x="320" y="64" text-anchor="middle">Alpha</text></g>',
    );
    expect(view.svg).not.toContain('<script');
  });

  it('places two topics on opposite slots and the association diamond at their midpoint', () => {
    const view = xtmMapSvg(
      readingOf([
        chunk({
          xtmElement: 'topic',
          xtmIndex: '1',
          xtmId: 'a',
          xtmNames: JSON.stringify([NAME('A')]),
        }),
        chunk({
          xtmElement: 'topic',
          xtmIndex: '2',
          xtmId: 'b',
          xtmNames: JSON.stringify([NAME('B')]),
        }),
        chunk({
          xtmElement: 'association',
          xtmIndex: '1',
          xtmTypes: JSON.stringify([R('topic', 'http://example.org/rel')]),
          xtmRoles: JSON.stringify([
            {
              types: [R('topic', 'http://example.org/role1')],
              player: R('topic', 'a'),
            },
            {
              types: [R('topic', 'http://example.org/role2')],
              player: R('topic', 'b'),
            },
          ]),
        }),
      ]),
    );
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placedTopics).toBe(2);
    expect(view.placedAssociations).toBe(1);
    expect(view.svg).toContain(
      '<polygon class="pg-svg-association" points="320,193 327,200 320,207 313,200"/>',
    );
    expect(view.svg).toContain('<line class="pg-svg-edge" x1="320" y1="44" x2="320" y2="200"/>');
    expect(view.svg).toContain('<line class="pg-svg-edge" x1="320" y1="356" x2="320" y2="200"/>');
    expect(view.svg).toContain(
      '<g class="pg-svg-association-label"><title>association 1: rel</title>' +
        '<text x="330" y="204">rel</text></g>',
    );
    expect(view.svg).toContain(
      '<text class="pg-svg-role" x="320" y="134.5" text-anchor="middle">role1</text>',
    );
    expect(view.svg).toContain(
      '<text class="pg-svg-role" x="320" y="265.5" text-anchor="middle">role2</text>',
    );
    expect(view.svg).toContain('<circle cx="320" cy="44" r="6"/>');
    expect(view.svg).toContain('<circle cx="320" cy="356" r="6"/>');
  });

  it('falls back through name, id, subject identifier, subject locator and ordinal for the display name', () => {
    const view = xtmMapSvg(
      readingOf([
        chunk({ xtmElement: 'topic', xtmIndex: '1', xtmId: 'id-only' }),
        chunk({
          xtmElement: 'topic',
          xtmIndex: '2',
          xtmSubjectIdentifiers: JSON.stringify(['http://example.org/ns#S']),
        }),
        chunk({
          xtmElement: 'topic',
          xtmIndex: '3',
          xtmSubjectLocators: JSON.stringify(['http://example.org/L']),
        }),
        chunk({ xtmElement: 'topic', xtmIndex: '4' }),
      ]),
    );
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placedTopics).toBe(4);
    expect(view.svg).toContain('<title>id-only — id-only</title>');
    expect(view.svg).toContain('<title>S — http://example.org/ns#S</title>');
    expect(view.svg).toContain('>S</text>');
    expect(view.svg).toContain('<title>L — http://example.org/L</title>');
    expect(view.svg).toContain('<title>topic 4</title>');
    expect(view.svg).toContain('>topic 4</text>');
    expect(view.svg).toContain('<circle cx="552" cy="200" r="6"/>');
    expect(view.svg).toContain('<circle cx="88" cy="200" r="6"/>');
  });

  it('treats an empty-string id as absent for both the display name and the title', () => {
    const reading: AcceptedReading = {
      ok: true,
      fileName: 'map.xtm',
      formatId: 'xtm',
      version: '2.1',
      itemIdentities: [],
      mergeMaps: [],
      topics: [
        {
          ordinal: 1,
          element: 'topic',
          id: '',
          itemIdentities: [],
          subjectIdentifiers: ['urn:si'],
          subjectLocators: [],
          types: [],
          names: [],
          occurrences: [],
        },
      ],
      associations: [],
      otherChunks: 0,
      refusals: [],
    };
    const view = xtmMapSvg(reading);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.svg).toContain('<title>urn:si — urn:si</title>');
    expect(view.svg).toContain('>urn:si</text>');
  });

  it('resolves players by each reference kind and counts unresolved roles and skipped associations', () => {
    const view = xtmMapSvg(
      readingOf([
        chunk({
          xtmElement: 'topic',
          xtmIndex: '1',
          xtmId: 't',
          xtmSubjectIdentifiers: JSON.stringify(['urn:si']),
          xtmSubjectLocators: JSON.stringify(['urn:sl']),
          xtmNames: JSON.stringify([NAME('T')]),
        }),
        chunk({
          xtmElement: 'association',
          xtmIndex: '1',
          xtmRoles: JSON.stringify([
            { types: [], player: R('topic', 't') },
            { types: [], player: R('si', 'urn:si') },
            { types: [], player: R('sl', 'urn:sl') },
          ]),
        }),
        chunk({
          xtmElement: 'association',
          xtmIndex: '2',
          xtmRoles: JSON.stringify([{ types: [], player: R('si', 'urn:none') }]),
        }),
        chunk({
          xtmElement: 'association',
          xtmIndex: '3',
          xtmRoles: JSON.stringify([{ types: [], player: R('sl', 'urn:none') }]),
        }),
        chunk({
          xtmElement: 'association',
          xtmIndex: '4',
          xtmRoles: JSON.stringify([
            { types: [], player: R('topic', 't') },
            { types: [], player: R('si', 'urn:none') },
          ]),
        }),
      ]),
    );
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placedTopics).toBe(1);
    expect(view.totalAssociations).toBe(4);
    expect(view.placedAssociations).toBe(2);
    expect(view.unresolvedRoles).toBe(3);
    expect(view.truncated).toBe(2);
    expect(view.caption).toBe(
      'Topic map: 1 of 1 topic(s) and 2 of 4 association(s) drawn. ' +
        '2 element(s) not drawn (caps: 24 topics, 24 associations). ' +
        '3 role(s) name a topic this drawing does not carry.',
    );
    expect(view.svg.match(/<polygon class="pg-svg-association"/g)).toHaveLength(2);
    expect(view.svg.match(/<line class="pg-svg-edge"/g)).toHaveLength(4);
    expect(view.svg).toContain(
      '<g class="pg-svg-association-label"><title>association 1: association</title>',
    );
    expect(view.svg.match(/<text class="pg-svg-role"/g)).toHaveLength(4);
    expect(view.svg).toContain('>role</text>');
  });

  it('caps topics at the ring size and associations at the association cap', () => {
    const topics = Array.from({ length: MAX_MAP_TOPICS + 1 }, (_, index) =>
      chunk({
        xtmElement: 'topic',
        xtmIndex: String(index + 1),
        xtmNames: JSON.stringify([NAME(`T${String(index + 1)}`)]),
      }),
    );
    const manyTopics = xtmMapSvg(readingOf(topics));
    expect(manyTopics).toBeDefined();
    if (manyTopics === undefined) return;
    expect(manyTopics.placedTopics).toBe(MAX_MAP_TOPICS);
    expect(manyTopics.totalTopics).toBe(MAX_MAP_TOPICS + 1);
    expect(manyTopics.truncated).toBe(1);
    expect(manyTopics.caption).toBe(
      `Topic map: ${String(MAX_MAP_TOPICS)} of ${String(MAX_MAP_TOPICS + 1)} topic(s) and ` +
        `0 of 0 association(s) drawn. 1 element(s) not drawn (caps: 24 topics, 24 associations).`,
    );

    const oneTopic = chunk({
      xtmElement: 'topic',
      xtmIndex: '1',
      xtmId: 't',
      xtmNames: JSON.stringify([NAME('T')]),
    });
    const associations = Array.from({ length: MAX_MAP_ASSOCIATIONS + 1 }, (_, index) =>
      chunk({
        xtmElement: 'association',
        xtmIndex: String(index + 1),
        xtmRoles: JSON.stringify([{ types: [], player: R('topic', 't') }]),
      }),
    );
    const manyAssociations = xtmMapSvg(readingOf([oneTopic, ...associations]));
    expect(manyAssociations).toBeDefined();
    if (manyAssociations === undefined) return;
    expect(manyAssociations.placedAssociations).toBe(MAX_MAP_ASSOCIATIONS);
    expect(manyAssociations.totalAssociations).toBe(MAX_MAP_ASSOCIATIONS + 1);
    expect(manyAssociations.truncated).toBe(1);
  });

  it('escapes markup in names, ids, association types and role types, and truncates long labels', () => {
    const long = 'n'.repeat(30);
    const view = xtmMapSvg(
      readingOf([
        chunk({
          xtmElement: 'topic',
          xtmIndex: '1',
          xtmId: 'a<b',
          xtmNames: JSON.stringify([NAME('<b>&"')]),
        }),
        chunk({
          xtmElement: 'topic',
          xtmIndex: '2',
          xtmId: 'long',
          xtmNames: JSON.stringify([NAME(long)]),
        }),
        chunk({
          xtmElement: 'association',
          xtmIndex: '1',
          xtmTypes: JSON.stringify([R('topic', 'urn:x/at<1')]),
          xtmRoles: JSON.stringify([
            { types: [R('topic', 'urn:x/rt<2')], player: R('topic', 'a<b') },
          ]),
        }),
      ]),
    );
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.svg).not.toContain('<b>');
    expect(view.svg).toContain('&lt;b&gt;&amp;&quot;');
    expect(view.svg).toContain('a&lt;b');
    expect(view.svg).toContain('at&lt;1');
    expect(view.svg).toContain('rt&lt;2');
    expect(view.svg).toContain(`${'n'.repeat(17)}…`);
    expect(view.svg).toContain(long);
  });

  it('returns undefined for a refused reading and for a reading without topics', () => {
    expect(
      xtmMapSvg({
        ok: false,
        fileName: 'bad.xtm',
        refusals: [{ reason: 'decode-failed', detail: 'xtm: bad' }],
      }),
    ).toBeUndefined();
    expect(xtmMapSvg(readingOf([]))).toBeUndefined();
  });
});
