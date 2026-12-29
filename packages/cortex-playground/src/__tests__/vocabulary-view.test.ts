/**
 * The SKOS vocabulary views: the closed summary tree, the escaped page and its refuse-to-print
 * rule when a hand-built reading cannot pass the component catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { renderVocabularyPage, vocabularyComponent, vocabularyOf } from '../index.js';
import type { VocabularyReading } from '../index.js';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

type AcceptedReading = Extract<VocabularyReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[]): AcceptedReading {
  const projection = vocabularyOf(chunks);
  return {
    ok: true,
    fileName: 'vocab.ttl',
    formatId: 'skos',
    schemes: projection.schemes,
    collections: projection.collections,
    concepts: projection.concepts,
    otherChunks: projection.otherChunks,
    refusals: [],
  };
}

const FULL = readingOf([
  chunk({
    skosElement: 'scheme',
    schemeIri: 'http://example.org/scheme',
    title: 'Scheme@en',
    description: 'The scheme',
    topConcept: 'http://example.org/c1',
    conceptCount: '2',
  }),
  chunk({
    skosElement: 'scheme',
    schemeIri: 'http://example.org/bare',
    conceptCount: '0',
  }),
  chunk({
    skosElement: 'collection',
    collectionIri: 'http://example.org/col',
    prefLabel: 'Group@en',
    member: 'http://example.org/c1, http://example.org/c2',
    ordered: 'true',
  }),
  chunk({ skosElement: 'collection', collectionIri: 'http://example.org/plain' }),
  chunk({
    skosElement: 'concept',
    conceptIri: 'http://example.org/c2',
    prefLabel: 'Two@en',
    altLabel: 'Second@en',
    hiddenLabel: 'hidden',
    definition: 'A second concept',
    scopeNote: 'scope',
    notation: '002',
    broader: 'http://example.org/c1',
    narrower: 'http://example.org/c3',
    related: 'http://example.org/c5',
    exactMatch: 'http://other.org/e1',
    closeMatch: 'http://other.org/c1',
    broadMatch: 'http://other.org/b1',
    narrowMatch: 'http://other.org/n1',
    relatedMatch: 'http://other.org/r1',
    inScheme: 'http://example.org/scheme',
    topConceptOf: 'http://example.org/scheme',
    memberOf: 'http://example.org/col',
    deprecated: 'true',
  }),
  chunk({ skosElement: 'concept', conceptIri: 'http://example.org/c1' }),
]);

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('vocabularyComponent', () => {
  it('summarises format, counts, deprecated concepts and clean refusals', () => {
    expect(vocabularyComponent(FULL)).toEqual({
      kind: 'panel',
      props: { title: 'SKOS vocabulary' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'skos' } },
        { kind: 'metric', props: { label: 'schemes', value: '2' } },
        { kind: 'metric', props: { label: 'collections', value: '2' } },
        { kind: 'metric', props: { label: 'concepts', value: '2' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: '1 deprecated concept(s)', tone: 'gap' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('reports a clean vocabulary and any decoder refusal', () => {
    const clean = readingOf([
      chunk({ skosElement: 'concept', conceptIri: 'http://example.org/c1' }),
    ]);
    const tree = vocabularyComponent({
      ...clean,
      otherChunks: 3,
      refusals: [{ reason: 'decode-failed', detail: 'skos: bad literal' }],
    });
    expect(tree.children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'skos' },
      { label: 'schemes', value: '0' },
      { label: 'collections', value: '0' },
      { label: 'concepts', value: '1' },
      { label: 'other chunks', value: '3' },
      { text: 'no deprecated concepts', tone: 'product' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);
  });

  it('summarises a refused reading without counts', () => {
    const refused = vocabularyComponent({
      ok: false,
      fileName: 'bad.ttl',
      refusals: [{ reason: 'empty', detail: 'skos source has no content' }],
    });
    expect(refused).toEqual({
      kind: 'panel',
      props: { title: 'SKOS vocabulary' },
      children: [
        { kind: 'badge', props: { text: 'refused', tone: 'gap' } },
        { kind: 'badge', props: { text: 'refused: empty', tone: 'gap' } },
      ],
    });
    const silent = vocabularyComponent({ ok: false, fileName: 'bad.ttl', refusals: [] });
    expect(silent.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);
  });
});

describe('renderVocabularyPage', () => {
  it('renders schemes, collections and concepts with their labels and relations', () => {
    const html = renderVocabularyPage(FULL);
    expect(html).toContain('<h1>SKOS vocabulary</h1>');
    expect(html).toContain('<p class="pg-file">vocab.ttl</p>');
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain('<script');
    expect(html).toContain(
      '<li class="pg-scheme"><code>http://example.org/scheme</code>' +
        ' <span class="pg-title">Scheme@en</span>' +
        ' <span class="pg-definition">The scheme</span>' +
        ' <span class="pg-count">2 concept(s)</span>' +
        ' <span class="pg-top-concepts">top: http://example.org/c1</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-scheme"><code>http://example.org/bare</code> ' +
        '<span class="pg-count">0 concept(s)</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-collection"><code>http://example.org/col</code>' +
        ' <span class="pg-pref-label">Group@en</span>' +
        ' <span class="pg-member">http://example.org/c1, http://example.org/c2</span>' +
        ' <span class="pg-ordered">ordered</span></li>',
    );
    expect(html).toContain('<li class="pg-collection"><code>http://example.org/plain</code></li>');
    expect(html).toContain(
      '<li class="pg-concept"><code>http://example.org/c2</code>' +
        ' <span class="pg-pref-label">Two@en</span>' +
        ' <span class="pg-alt-label">Second@en</span>' +
        ' <span class="pg-hidden-label">hidden</span>' +
        ' <span class="pg-definition">A second concept</span>' +
        ' <span class="pg-scope-note">scope</span>' +
        ' <span class="pg-notation">002</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">broader</span> http://example.org/c1</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">narrower</span> http://example.org/c3</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">related</span> http://example.org/c5</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">exactMatch</span> http://other.org/e1</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">closeMatch</span> http://other.org/c1</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">broadMatch</span> http://other.org/b1</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">narrowMatch</span> http://other.org/n1</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">relatedMatch</span> http://other.org/r1</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">inScheme</span> http://example.org/scheme</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">topConceptOf</span> http://example.org/scheme</span>',
    );
    expect(html).toContain(
      '<span class="pg-relation"><span class="pg-relation-name">memberOf</span> http://example.org/col</span>',
    );
    expect(html).toContain('<span class="pg-warning">deprecated</span>');
    expect(html).toContain('<li class="pg-concept"><code>http://example.org/c1</code></li>');
    expect(html).toContain('<figure class="pg-figure"><svg xmlns="http://www.w3.org/2000/svg"');
    expect(html).toContain(
      '<figcaption>Concept tree: 2 of 2 concept(s) placed in 1 root(s), depth 1.</figcaption></figure>',
    );
  });

  it('prints only the sections a reading carries', () => {
    const onlyConcepts = renderVocabularyPage(
      readingOf([chunk({ skosElement: 'concept', conceptIri: 'http://example.org/c1' })]),
    );
    expect(onlyConcepts).toContain('<ul class="pg-concepts">');
    expect(onlyConcepts).not.toContain('<ul class="pg-schemes">');
    expect(onlyConcepts).not.toContain('<ul class="pg-collections">');

    const onlySchemes = renderVocabularyPage(
      readingOf([
        chunk({ skosElement: 'scheme', schemeIri: 'http://example.org/s', conceptCount: '0' }),
      ]),
    );
    expect(onlySchemes).toContain('<ul class="pg-schemes">');
    expect(onlySchemes).not.toContain('<ul class="pg-collections">');
    expect(onlySchemes).not.toContain('<ul class="pg-concepts">');

    const onlyCollections = renderVocabularyPage(
      readingOf([chunk({ skosElement: 'collection', collectionIri: 'http://example.org/col' })]),
    );
    expect(onlyCollections).toContain('<ul class="pg-collections">');
    expect(onlyCollections).not.toContain('<ul class="pg-schemes">');
    expect(onlyCollections).not.toContain('<ul class="pg-concepts">');

    const empty = renderVocabularyPage({
      ...readingOf([]),
      formatId: 'turtle',
      otherChunks: 2,
    });
    expect(empty).toContain('No SKOS scheme, collection or concept was found.');
    expect(empty).not.toContain('<ul class="pg-schemes">');
    expect(empty).not.toContain('<ul class="pg-refusals">');
    expect(empty).not.toContain('<figure');
  });

  it('prints refusal details for a refused or partially refused reading', () => {
    const refused = renderVocabularyPage({
      ok: false,
      fileName: 'bad.ttl',
      refusals: [{ reason: 'empty', detail: 'skos source has no <content>' }],
    });
    expect(refused).toContain('<h1>SKOS vocabulary</h1>');
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">empty: skos source has no &lt;content&gt;</li>',
    );

    const silent = renderVocabularyPage({ ok: false, fileName: 'bad.ttl', refusals: [] });
    expect(silent).toContain('The file did not decode.');
    expect(silent).not.toContain('<ul class="pg-refusals">');

    const partial = renderVocabularyPage({
      ...readingOf([]),
      refusals: [{ reason: 'decode-failed', detail: 'skos: bad literal' }],
    });
    expect(partial).toContain('No SKOS scheme, collection or concept was found.');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: skos: bad literal</li>');
  });

  it('escapes markup in every IRI, label and relation', () => {
    const html = renderVocabularyPage(
      readingOf([
        chunk({
          skosElement: 'scheme',
          schemeIri: 's<1>',
          title: 't<2>',
          description: 'd<3>',
          topConcept: 'top<4>',
          conceptCount: '1',
        }),
        chunk({
          skosElement: 'collection',
          collectionIri: 'c<5>',
          prefLabel: 'p<6>',
          member: 'm<7>',
        }),
        chunk({
          skosElement: 'concept',
          conceptIri: 'i<8>',
          prefLabel: 'l<9>',
          altLabel: 'a<10>',
          hiddenLabel: 'h<11>',
          definition: 'def<12>',
          scopeNote: 'sc<13>',
          notation: 'n<14>',
          broader: 'b<15>',
          inScheme: 's<16>',
        }),
      ]),
    );
    for (const raw of [
      's<1>',
      't<2>',
      'd<3>',
      'top<4>',
      'c<5>',
      'p<6>',
      'm<7>',
      'i<8>',
      'l<9>',
      'a<10>',
      'h<11>',
      'def<12>',
      'sc<13>',
      'n<14>',
      'b<15>',
      's<16>',
    ]) {
      expect(html).not.toContain(raw);
    }
    expect(html).toContain('s&lt;1&gt;');
    expect(html).toContain('top&lt;4&gt;');
    expect(html).toContain('i&lt;8&gt;');
    expect(html).toContain('b&lt;15&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: VocabularyReading = { ...readingOf([]), formatId: 'bad<x>' };
    expect(errorOf(() => renderVocabularyPage(unsafe))).toBe(
      'portal refused the vocabulary view: root.children[0].props.value',
    );
  });
});
