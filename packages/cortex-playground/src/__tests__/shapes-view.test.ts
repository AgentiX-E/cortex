/**
 * The SHACL shape views: the closed summary tree, the escaped page and its refuse-to-print rule
 * when a hand-built reading cannot pass the component catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { renderShapesPage, shapesComponent, shapesOf } from '../index.js';
import type { ShapesReading } from '../index.js';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

type AcceptedReading = Extract<ShapesReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[]): AcceptedReading {
  const projection = shapesOf(chunks);
  return {
    ok: true,
    fileName: 'shapes.ttl',
    formatId: 'shacl',
    shapes: projection.shapes,
    otherChunks: projection.otherChunks,
    refusals: [],
  };
}

const FULL = readingOf([
  chunk({
    shaclElement: 'shape',
    shapeId: 'http://example.org/PersonShape',
    shapeKind: 'node',
    targetClass: 'http://example.org/Person',
    deactivated: 'true',
  }),
  chunk({
    shaclElement: 'shape',
    shapeId: 'http://example.org/NameShape',
    shapeKind: 'property',
    path: 'http://example.org/name',
    minCount: '1',
    deactivated: 'false',
  }),
  chunk({
    shaclElement: 'shape',
    shapeId: 'http://example.org/BothShape',
    shapeKind: 'both',
  }),
]);

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('shapesComponent', () => {
  it('summarises format, shape kinds, deactivated shapes, parameters and clean refusals', () => {
    expect(shapesComponent(FULL)).toEqual({
      kind: 'panel',
      props: { title: 'SHACL shapes' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'shacl' } },
        { kind: 'metric', props: { label: 'shapes', value: '3' } },
        { kind: 'metric', props: { label: 'node shapes', value: '2' } },
        { kind: 'metric', props: { label: 'property shapes', value: '2' } },
        { kind: 'metric', props: { label: 'deactivated', value: '1' } },
        { kind: 'metric', props: { label: 'parameters', value: '5' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('reports any decoder refusal', () => {
    const tree = shapesComponent({
      ...readingOf([]),
      otherChunks: 1,
      refusals: [{ reason: 'decode-failed', detail: 'shacl: bad `literal`' }],
    });
    expect(tree.children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'shacl' },
      { label: 'shapes', value: '0' },
      { label: 'node shapes', value: '0' },
      { label: 'property shapes', value: '0' },
      { label: 'deactivated', value: '0' },
      { label: 'parameters', value: '0' },
      { label: 'other chunks', value: '1' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);
  });

  it('summarises a refused reading without counts', () => {
    const refused = shapesComponent({
      ok: false,
      fileName: 'bad.ttl',
      refusals: [{ reason: 'empty', detail: 'shacl source has no content' }],
    });
    expect(refused).toEqual({
      kind: 'panel',
      props: { title: 'SHACL shapes' },
      children: [
        { kind: 'badge', props: { text: 'refused', tone: 'gap' } },
        { kind: 'badge', props: { text: 'refused: empty', tone: 'gap' } },
      ],
    });
    const silent = shapesComponent({ ok: false, fileName: 'bad.ttl', refusals: [] });
    expect(silent.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);
  });
});

describe('renderShapesPage', () => {
  it('renders every shape with its kind and constraint parameters', () => {
    const html = renderShapesPage(FULL);
    expect(html).toContain('<h1>SHACL shapes</h1>');
    expect(html).toContain('<p class="pg-file">shapes.ttl</p>');
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain('<script');
    expect(html).toContain(
      '<li class="pg-shape"><code>http://example.org/BothShape</code> ' +
        '<span class="pg-kind">both</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-shape"><code>http://example.org/NameShape</code> ' +
        '<span class="pg-kind">property</span>' +
        ' <span class="pg-param"><span class="pg-param-name">deactivated</span>: false</span>' +
        ' <span class="pg-param"><span class="pg-param-name">minCount</span>: 1</span>' +
        ' <span class="pg-param"><span class="pg-param-name">path</span>: http://example.org/name</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-shape"><code>http://example.org/PersonShape</code> ' +
        '<span class="pg-kind">node</span>' +
        ' <span class="pg-param"><span class="pg-param-name">deactivated</span>: true</span>' +
        ' <span class="pg-param"><span class="pg-param-name">targetClass</span>: http://example.org/Person</span></li>',
    );
  });

  it('prints the empty and refused states', () => {
    const empty = renderShapesPage({ ...readingOf([]), formatId: 'turtle', otherChunks: 1 });
    expect(empty).toContain('No SHACL shape was found.');
    expect(empty).not.toContain('<ul class="pg-shapes">');
    expect(empty).not.toContain('<ul class="pg-refusals">');

    const refused = renderShapesPage({
      ok: false,
      fileName: 'bad.ttl',
      refusals: [{ reason: 'empty', detail: 'shacl source has no <content>' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">empty: shacl source has no &lt;content&gt;</li>',
    );

    const silent = renderShapesPage({ ok: false, fileName: 'bad.ttl', refusals: [] });
    expect(silent).toContain('The file did not decode.');
    expect(silent).not.toContain('<ul class="pg-refusals">');

    const partial = renderShapesPage({
      ...readingOf([]),
      refusals: [{ reason: 'decode-failed', detail: 'shacl: bad literal' }],
    });
    expect(partial).toContain('No SHACL shape was found.');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: shacl: bad literal</li>');
  });

  it('escapes markup in ids, parameter names and parameter values', () => {
    const html = renderShapesPage(
      readingOf([
        chunk({
          shaclElement: 'shape',
          shapeId: 'id<1>',
          shapeKind: 'node',
          'p<2>': 'v<3>, w<4>',
        }),
      ]),
    );
    expect(html).toContain('<code>id&lt;1&gt;</code>');
    expect(html).toContain('<span class="pg-param-name">p&lt;2&gt;</span>');
    expect(html).toContain('v&lt;3&gt;, w&lt;4&gt;');
    for (const raw of ['id<1>', 'p<2>', 'v<3>', 'w<4>']) expect(html).not.toContain(raw);
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: ShapesReading = { ...readingOf([]), formatId: 'bad<x>' };
    expect(errorOf(() => renderShapesPage(unsafe))).toBe(
      'portal refused the shapes view: root.children[0].props.value',
    );
  });
});
