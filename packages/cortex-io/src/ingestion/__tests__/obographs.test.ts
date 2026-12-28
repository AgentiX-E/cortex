/**
 * The `obo-graphs` reader and adapter: model validation, unit refusals, JSON/YAML equivalence,
 * anchored chunk layout, hint/content probes and built-in selection.
 */
import { describe, expect, it } from 'vitest';
import { oboGraphsAdapter } from '../adapters/structured/obo-graphs.js';
import { readOboGraphs } from '../derived/obographs.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { parseJsonDocument } from '../text/json.js';
import { DerivedInputError } from '../derived/support.js';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';

const utf8 = new TextEncoder();
const detector = oboGraphsAdapter.detector!;
const decoder = oboGraphsAdapter.decoder!;

function blobOf(text: string, uri = 'http://ex/graph.obo.json'): SourceBlob {
  return { ref: { uri, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) };
}

function decode(text: string, uri?: string): DecodeOutcome {
  return decoder.decode(blobOf(text, uri), { sourceHash: 'h', graph: 'g' });
}

function read(value: unknown): ReturnType<typeof readOboGraphs> {
  return readOboGraphs(parseJsonDocument(JSON.stringify(value)));
}

function readFailure(value: unknown): string {
  try {
    read(value);
  } catch (error) {
    expect(error).toBeInstanceOf(DerivedInputError);
    return (error as Error).message;
  }
  throw new Error('expected a DerivedInputError');
}

function expectSpansMatchText(outcome: DecodeOutcome, text: string): void {
  for (const chunk of outcome.chunks) {
    expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
  }
}

const FULL_DOC = {
  graphs: [
    {
      id: 'http://purl.obolibrary.org/obo/test.owl',
      lbl: 'test graph',
      meta: {
        version: '2026-12-28',
        deprecated: false,
        definition: { val: 'graph definition', pred: 'dct:description', xrefs: ['A:1'] },
        synonyms: [
          { val: 'syn one', pred: 'hasExactSynonym', synonymType: 'exact', xrefs: ['B:2'] },
        ],
        xrefs: [{ val: 'X:1' }, { val: 'X:2' }],
        comments: ['first comment', 'second comment'],
        subsets: ['cell', 'goslim'],
        basicPropertyValues: [
          { pred: 'rdfs:comment', val: 'a comment' },
          { pred: 'oboInOwl:hasOBOFormatVersion', val: '' },
        ],
      },
      logicalDefinitionAxioms: [{ definedClassId: 'X:1' }],
      nodes: [
        {
          id: 'X:1',
          lbl: 'alpha',
          type: 'CLASS',
          meta: {
            definition: { val: 'the alpha term' },
            synonyms: [{ val: 'alpha syn', pred: 'hasRelatedSynonym' }],
            xrefs: [{ val: 'Y:9' }],
            comments: ['note'],
            subsets: ['goslim'],
            basicPropertyValues: [{ pred: 'rdfs:comment', val: 'beta comment' }],
            deprecated: true,
          },
        },
        { id: 'X:2', lbl: 'beta', type: 'INDIVIDUAL' },
        { id: 'part_of', type: 'PROPERTY', propertyType: 'OBJECT' },
      ],
      edges: [
        { sub: 'X:1', pred: 'is_a', obj: 'X:2', meta: { comments: ['edge comment'] } },
        { sub: 'X:2', pred: 'part_of', obj: 'X:1' },
      ],
    },
  ],
};

const YAML_DOC = [
  '---',
  'graphs:',
  '- id: "http://purl.obolibrary.org/obo/test.owl"',
  '  nodes:',
  '  - id: "X:1"',
  '    lbl: "alpha"',
  '    type: "CLASS"',
  '  - id: "X:2"',
  '  edges:',
  '  - sub: "X:1"',
  '    pred: "is_a"',
  '    obj: "X:2"',
].join('\n');

describe('readOboGraphs', () => {
  it('reads graphs, nodes and edges with their meta and UTF-16 spans', () => {
    const document = read(FULL_DOC);
    expect(document.refusals).toEqual([]);
    expect(document.graphs).toHaveLength(1);
    const graph = document.graphs[0]!;
    expect(graph.id).toBe('http://purl.obolibrary.org/obo/test.owl');
    expect(graph.lbl).toBe('test graph');
    expect(graph.meta).toEqual({
      version: '2026-12-28',
      deprecated: false,
      definition: { val: 'graph definition', pred: 'dct:description', xrefs: ['A:1'] },
      synonyms: [{ val: 'syn one', pred: 'hasExactSynonym', synonymType: 'exact', xrefs: ['B:2'] }],
      xrefs: ['X:1', 'X:2'],
      comments: ['first comment', 'second comment'],
      subsets: ['cell', 'goslim'],
      basicPropertyValues: [
        { pred: 'rdfs:comment', val: 'a comment' },
        { pred: 'oboInOwl:hasOBOFormatVersion', val: '' },
      ],
    });
    expect(graph.nodes).toHaveLength(3);
    expect(graph.nodes[0]).toMatchObject({
      id: 'X:1',
      lbl: 'alpha',
      type: 'CLASS',
      meta: {
        deprecated: true,
        definition: { val: 'the alpha term' },
        synonyms: [{ val: 'alpha syn', pred: 'hasRelatedSynonym' }],
        xrefs: ['Y:9'],
        comments: ['note'],
        subsets: ['goslim'],
        basicPropertyValues: [{ pred: 'rdfs:comment', val: 'beta comment' }],
      },
    });
    expect(graph.nodes[1]).toMatchObject({ id: 'X:2', lbl: 'beta', type: 'INDIVIDUAL' });
    expect(graph.nodes[2]).toEqual({
      id: 'part_of',
      type: 'PROPERTY',
      propertyType: 'OBJECT',
      start: expect.any(Number),
      end: expect.any(Number),
    });
    expect(graph.edges).toEqual([
      {
        sub: 'X:1',
        pred: 'is_a',
        obj: 'X:2',
        meta: {
          synonyms: [],
          xrefs: [],
          comments: ['edge comment'],
          subsets: [],
          basicPropertyValues: [],
        },
        start: expect.any(Number),
        end: expect.any(Number),
      },
      {
        sub: 'X:2',
        pred: 'part_of',
        obj: 'X:1',
        start: expect.any(Number),
        end: expect.any(Number),
      },
    ]);
  });

  it('accepts a minimal graph without id, label, edges or meta and ignores unknown sections', () => {
    const document = read({ graphs: [{ nodes: [{ id: 'X:1' }] }], extra: 1 });
    expect(document.graphs[0]).toMatchObject({
      nodes: [{ id: 'X:1' }],
      edges: [],
    });
    expect(document.graphs[0]?.meta).toBeUndefined();
  });

  it('reads null arrays as absent and reports non-array nodes or edges as a graph refusal', () => {
    expect(read({ graphs: [{ nodes: null, edges: null }] }).graphs[0]).toMatchObject({
      nodes: [],
      edges: [],
    });
    expect(read({ graphs: [{ nodes: 3 }] }).refusals).toEqual([
      { reason: 'decode-failed', detail: 'obo-graphs: graph 1: "nodes" must be an array' },
    ]);
    expect(read({ graphs: [{ edges: 'x' }] }).refusals).toEqual([
      { reason: 'decode-failed', detail: 'obo-graphs: graph 1: "edges" must be an array' },
    ]);
  });

  it('refuses a non-object root and a missing or non-array graphs member', () => {
    expect(readFailure([1])).toBe('obo-graphs: the document must be an object');
    expect(readFailure({})).toBe('obo-graphs: "graphs" must be an array');
    expect(readFailure({ graphs: {} })).toBe('obo-graphs: "graphs" must be an array');
  });

  it('turns a defective graph into a refusal and keeps reading later graphs', () => {
    const document = read({
      graphs: [
        7,
        { id: '  ' },
        { id: 3, nodes: [] },
        { lbl: 4 },
        { meta: 5 },
        { id: 'ok', nodes: [] },
      ],
    });
    expect(document.graphs).toHaveLength(1);
    expect(document.graphs[0]?.id).toBe('ok');
    expect(document.refusals.map((refusal) => refusal.detail)).toEqual([
      'obo-graphs: graph 1: must be an object',
      'obo-graphs: graph 2: "id" must be a non-empty string',
      'obo-graphs: graph 3: "id" must be a non-empty string',
      'obo-graphs: graph 4: "lbl" must be a non-empty string',
      'obo-graphs: graph 5: "meta" must be an object',
    ]);
  });

  it('names every node defect as a unit refusal with its ordinal', () => {
    const detailOf = (node: unknown): string => {
      const document = read({ graphs: [{ nodes: [node, { id: 'ok' }] }] });
      expect(document.refusals).toHaveLength(1);
      return document.refusals[0]?.detail as string;
    };
    expect(detailOf('x')).toBe('obo-graphs: graph 1 node 1: must be an object');
    expect(detailOf({})).toBe('obo-graphs: graph 1 node 1: missing required string "id"');
    expect(detailOf({ id: '' })).toBe(
      'obo-graphs: graph 1 node 1: "id" must be a non-empty string',
    );
    expect(detailOf({ id: 'X:1', lbl: 2 })).toBe(
      'obo-graphs: graph 1 node 1: "lbl" must be a non-empty string',
    );
    expect(detailOf({ id: 'X:1', type: 'OTHER' })).toBe(
      'obo-graphs: graph 1 node 1: "type" must be CLASS, INDIVIDUAL or PROPERTY',
    );
    expect(detailOf({ id: 'X:1', type: 7 })).toBe(
      'obo-graphs: graph 1 node 1: "type" must be CLASS, INDIVIDUAL or PROPERTY',
    );
    expect(detailOf({ id: 'X:1', propertyType: 'X' })).toBe(
      'obo-graphs: graph 1 node 1: "propertyType" must be ANNOTATION, OBJECT or DATA',
    );
    expect(detailOf({ id: 'X:1', propertyType: 7 })).toBe(
      'obo-graphs: graph 1 node 1: "propertyType" must be ANNOTATION, OBJECT or DATA',
    );
    const nullable = read({ graphs: [{ nodes: [{ id: 'X:1', type: null, propertyType: null }] }] });
    expect(nullable.refusals).toEqual([]);
    expect(nullable.graphs[0]?.nodes[0]).toMatchObject({ id: 'X:1' });
    expect(nullable.graphs[0]?.nodes[0]?.type).toBeUndefined();
  });

  it('names every edge defect, including a legacy subj key instead of sub', () => {
    const detailOf = (edge: unknown): string => {
      const document = read({ graphs: [{ edges: [edge, { sub: 'a', pred: 'p', obj: 'b' }] }] });
      expect(document.graphs[0]?.edges).toHaveLength(1);
      return document.refusals[0]?.detail as string;
    };
    expect(detailOf('x')).toBe('obo-graphs: graph 1 edge 1: must be an object');
    expect(detailOf({ subj: 'X:1', pred: 'is_a', obj: 'X:2' })).toBe(
      'obo-graphs: graph 1 edge 1: missing required string "sub"',
    );
    expect(detailOf({ sub: 'X:1', pred: 'is_a' })).toBe(
      'obo-graphs: graph 1 edge 1: missing required string "obj"',
    );
    expect(detailOf({ sub: 'X:1', obj: 'X:2' })).toBe(
      'obo-graphs: graph 1 edge 1: missing required string "pred"',
    );
    expect(detailOf({ sub: ' ', pred: 'is_a', obj: 'X:2' })).toBe(
      'obo-graphs: graph 1 edge 1: "sub" must be a non-empty string',
    );
  });

  it('validates each meta member and names the offending entry', () => {
    const metaFailure = (meta: unknown): string => {
      const document = read({ graphs: [{ nodes: [{ id: 'X:1', meta }] }] });
      expect(document.graphs[0]?.nodes).toHaveLength(0);
      return document.refusals[0]?.detail as string;
    };
    expect(metaFailure(5)).toBe('obo-graphs: graph 1 node 1: "meta" must be an object');
    expect(metaFailure({ version: 1 })).toBe(
      'obo-graphs: graph 1 node 1: "version" must be a non-empty string',
    );
    expect(metaFailure({ deprecated: 'yes' })).toBe(
      'obo-graphs: graph 1 node 1: "deprecated" must be a boolean',
    );
    expect(metaFailure({ definition: 'x' })).toBe(
      'obo-graphs: graph 1 node 1: "definition" must be an object',
    );
    expect(metaFailure({ definition: {} })).toBe(
      'obo-graphs: graph 1 node 1: missing required string "val"',
    );
    expect(metaFailure({ definition: { val: 'ok', xrefs: 'x' } })).toBe(
      'obo-graphs: graph 1 node 1: "xrefs" must be an array of strings',
    );
    expect(metaFailure({ synonyms: 'x' })).toBe(
      'obo-graphs: graph 1 node 1: "synonyms" must be an array',
    );
    expect(metaFailure({ synonyms: [7] })).toBe(
      'obo-graphs: graph 1 node 1: "synonyms[1]": "synonyms" must be an object',
    );
    expect(metaFailure({ synonyms: [{ pred: 'p' }] })).toBe(
      'obo-graphs: graph 1 node 1: "synonyms[1]": missing required string "val"',
    );
    expect(metaFailure({ xrefs: 'x' })).toBe(
      'obo-graphs: graph 1 node 1: "xrefs" must be an array',
    );
    expect(metaFailure({ xrefs: [7] })).toBe(
      'obo-graphs: graph 1 node 1: "xrefs[1]" must be an object',
    );
    expect(metaFailure({ xrefs: [{}] })).toBe(
      'obo-graphs: graph 1 node 1: "xrefs[1]": missing required string "val"',
    );
    expect(metaFailure({ comments: 'x' })).toBe(
      'obo-graphs: graph 1 node 1: "comments" must be an array of strings',
    );
    expect(metaFailure({ comments: [1] })).toBe(
      'obo-graphs: graph 1 node 1: "comments" must be an array of strings',
    );
    expect(metaFailure({ subsets: [1] })).toBe(
      'obo-graphs: graph 1 node 1: "subsets" must be an array of strings',
    );
    expect(metaFailure({ basicPropertyValues: 'x' })).toBe(
      'obo-graphs: graph 1 node 1: "basicPropertyValues" must be an array',
    );
    expect(metaFailure({ basicPropertyValues: [7] })).toBe(
      'obo-graphs: graph 1 node 1: "basicPropertyValues[1]" must be an object',
    );
    expect(metaFailure({ basicPropertyValues: [{ val: 'x' }] })).toBe(
      'obo-graphs: graph 1 node 1: "basicPropertyValues[1]": missing required string "pred"',
    );
    expect(metaFailure({ basicPropertyValues: [{ pred: 'p', val: 7 }] })).toBe(
      'obo-graphs: graph 1 node 1: "basicPropertyValues[1]": "val" must be a string',
    );
    const missingValue = read({
      graphs: [
        {
          nodes: [
            { id: 'X:1', meta: { basicPropertyValues: [{ pred: 'p' }, { pred: 'q', val: null }] } },
          ],
        },
      ],
    });
    expect(missingValue.graphs[0]?.nodes[0]?.meta?.basicPropertyValues).toEqual([
      { pred: 'p', val: '' },
      { pred: 'q', val: '' },
    ]);
  });

  it('omits comment and subset labels when a meta carries other members only', () => {
    const outcome = decode(
      JSON.stringify({ graphs: [{ nodes: [{ id: 'a', meta: { subsets: ['s'] } }] }] }),
    );
    expect(outcome.chunks[1]?.labels).toEqual({
      oboGraphsElement: 'node',
      nodeId: 'a',
      subset: 's',
    });
  });

  it('treats null meta members as absent', () => {
    const document = read({
      graphs: [
        {
          meta: {
            version: null,
            deprecated: null,
            definition: null,
            synonyms: null,
            xrefs: null,
            comments: null,
            subsets: null,
            basicPropertyValues: null,
          },
        },
      ],
    });
    expect(document.graphs[0]?.meta).toEqual({
      synonyms: [],
      xrefs: [],
      comments: [],
      subsets: [],
      basicPropertyValues: [],
    });
  });
});

describe('obo-graphs adapter', () => {
  it('declares span anchoring and streaming', () => {
    expect(decoder.capabilities).toEqual(['span-addressable', 'streaming']);
    expect(decoder.formatId).toBe('obo-graphs');
  });

  it('probes by hint, by JSON content and by YAML content, and refuses everything else', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('x'), { formatHint: 'obo-graphs' })).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    for (const name of [
      'a.obo.json',
      'a.obo.yaml',
      'a.obo.yml',
      'a.graphs.json',
      'a.graphs.yaml',
      'a.graphs.yml',
    ]) {
      expect(detector.probe(utf8.encode('x'), { fileName: name })).toMatchObject({ ok: true });
    }
    expect(detector.probe(utf8.encode('{"graphs":[{"nodes":[]}]}'), {})).toMatchObject({
      ok: true,
      formatId: 'obo-graphs',
      confidence: 0.94,
    });
    expect(detector.probe(utf8.encode(YAML_DOC), {})).toMatchObject({
      ok: true,
      confidence: 0.94,
    });
    expect(detector.probe(utf8.encode('{"graphs":[]}'), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('{"nodes":[]}'), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('graphs:\nother: 1'), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('<a> <b> <c> .'), {})).toMatchObject({ ok: false });
  });

  it('decodes JSON and YAML to identical labels over anchored chunk spans', () => {
    const jsonOutcome = decode(JSON.stringify(FULL_DOC));
    expect(jsonOutcome.refusals).toEqual([]);
    expect(jsonOutcome.chunks.map((chunk) => chunk.id)).toEqual([
      'graph-1',
      'node-1',
      'node-2',
      'node-3',
      'edge-1',
      'edge-2',
    ]);
    expect(jsonOutcome.chunks[0]).toMatchObject({ kind: 'block' });
    expect(jsonOutcome.chunks[0]?.labels).toEqual({
      oboGraphsElement: 'graph',
      graphId: 'http://purl.obolibrary.org/obo/test.owl',
      lbl: 'test graph',
      nodeCount: '3',
      edgeCount: '2',
      version: '2026-12-28',
      definition: 'graph definition',
      synonyms: 'syn one',
      xrefs: 'X:1, X:2',
      comment: 'first comment ; second comment',
      subset: 'cell, goslim',
      basicPropertyValues: 'rdfs:comment=a comment ; oboInOwl:hasOBOFormatVersion=',
    });
    expect(jsonOutcome.chunks[1]?.labels).toEqual({
      oboGraphsElement: 'node',
      nodeId: 'X:1',
      lbl: 'alpha',
      nodeType: 'CLASS',
      deprecated: 'true',
      definition: 'the alpha term',
      synonyms: 'alpha syn',
      xrefs: 'Y:9',
      comment: 'note',
      subset: 'goslim',
      basicPropertyValues: 'rdfs:comment=beta comment',
    });
    expect(jsonOutcome.chunks[2]?.labels).toEqual({
      oboGraphsElement: 'node',
      nodeId: 'X:2',
      lbl: 'beta',
      nodeType: 'INDIVIDUAL',
    });
    expect(jsonOutcome.chunks[3]?.labels).toEqual({
      oboGraphsElement: 'node',
      nodeId: 'part_of',
      nodeType: 'PROPERTY',
      propertyType: 'OBJECT',
    });
    expect(jsonOutcome.chunks[4]?.labels).toEqual({
      oboGraphsElement: 'edge',
      sub: 'X:1',
      pred: 'is_a',
      obj: 'X:2',
      comment: 'edge comment',
    });
    expect(jsonOutcome.chunks[5]?.labels).toEqual({
      oboGraphsElement: 'edge',
      sub: 'X:2',
      pred: 'part_of',
      obj: 'X:1',
    });

    const yamlOutcome = decode(YAML_DOC, 'http://ex/graph.obo.yaml');
    expect(yamlOutcome.refusals).toEqual([]);
    expect(yamlOutcome.chunks.map((chunk) => chunk.labels)).toEqual([
      {
        oboGraphsElement: 'graph',
        graphId: 'http://purl.obolibrary.org/obo/test.owl',
        nodeCount: '2',
        edgeCount: '1',
      },
      { oboGraphsElement: 'node', nodeId: 'X:1', lbl: 'alpha', nodeType: 'CLASS' },
      { oboGraphsElement: 'node', nodeId: 'X:2' },
      { oboGraphsElement: 'edge', sub: 'X:1', pred: 'is_a', obj: 'X:2' },
    ]);
  });

  it('anchors every chunk to the exact slice of the source text', () => {
    const jsonText = JSON.stringify(FULL_DOC, null, 2);
    const jsonOutcome = decode(jsonText);
    expectSpansMatchText(jsonOutcome, jsonText);
    for (const chunk of jsonOutcome.chunks) {
      const parsed = JSON.parse(chunk.text) as unknown;
      expect(parsed).toBeTypeOf('object');
    }
    expect(JSON.parse(jsonOutcome.chunks[1]!.text)).toEqual(FULL_DOC.graphs[0]?.nodes[0]);
    expect(JSON.parse(jsonOutcome.chunks[0]!.text)).toEqual(FULL_DOC.graphs[0]);
    expectSpansMatchText(decode(YAML_DOC), YAML_DOC);
  });

  it('counts spans in code points after an astral character', () => {
    const text = `{"graphs":[{"id":"😀","nodes":[{"id":"X:1"}],"edges":[]}]}`;
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(
      outcome.chunks.map((chunk) => chunk.labels?.['graphId'] ?? chunk.labels?.['nodeId']),
    ).toEqual(['😀', 'X:1']);
    expectSpansMatchText(outcome, text);
  });

  it('numbers nodes and edges across graphs and emits one graph chunk per graph', () => {
    const outcome = decode(
      JSON.stringify({
        graphs: [
          { id: 'g1', nodes: [{ id: 'a' }], edges: [{ sub: 'a', pred: 'p', obj: 'b' }] },
          { id: 'g2', nodes: [{ id: 'b' }] },
        ],
      }),
    );
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'graph-1',
      'node-1',
      'edge-1',
      'graph-2',
      'node-2',
    ]);
    expect(outcome.chunks[0]?.labels).toEqual({
      oboGraphsElement: 'graph',
      graphId: 'g1',
      nodeCount: '1',
      edgeCount: '1',
    });
  });

  it('refuses an empty source, malformed JSON and YAML, and a non-object document', () => {
    expect(decode('   \n')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'obo-graphs source has no content' }],
    });
    const badJson = decode('{"graphs":');
    expect(badJson.chunks).toEqual([]);
    expect(badJson.refusals[0]?.reason).toBe('decode-failed');
    expect(badJson.refusals[0]?.detail).toContain('obo-graphs: ');
    const badYaml = decode('graphs:\n\t- id: "x"');
    expect(badYaml.refusals[0]?.detail).toBe('obo-graphs: indentation uses a tab at line 2');
    const scalar = decode('- a\n- b\n');
    expect(scalar.refusals[0]?.detail).toBe('obo-graphs: the document must be an object');
    const noGraphs = decode('{"graphs": 4}');
    expect(noGraphs.refusals[0]?.detail).toBe('obo-graphs: "graphs" must be an array');
  });

  it('reports an empty graphs array as empty and keeps unit refusals when no graph survives', () => {
    expect(decode('{"graphs": []}')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'obo-graphs source has no graphs' }],
    });
    const refused = decode('{"graphs": [7]}');
    expect(refused.chunks).toEqual([]);
    expect(refused.refusals).toEqual([
      { reason: 'decode-failed', detail: 'obo-graphs: graph 1: must be an object' },
    ]);
  });

  it('keeps good units beside a refused unit and returns the unit refusal with the chunks', () => {
    const outcome = decode(
      JSON.stringify({
        graphs: [{ nodes: [{ id: 'a' }, { id: '' }], edges: [{ sub: 'a', pred: 'p', obj: 'b' }] }],
      }),
    );
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['graph-1', 'node-1', 'edge-1']);
    expect(outcome.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'obo-graphs: graph 1 node 2: "id" must be a non-empty string',
      },
    ]);
  });

  it('is selected by ingest over the competing TriG probe and keeps plain JSON formats untouched', async () => {
    const text = JSON.stringify({ graphs: [{ id: 'g', nodes: [{ id: 'a' }] }] });
    const outcome = await ingest(
      { uri: 'http://ex/x.obo.json', tenant: 'T', workspace: 'W' },
      { readSource: async () => utf8.encode(text) },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.bundle.formatId).toBe('obo-graphs');
    expect(outcome.bundle.chunks).toHaveLength(2);
    const registry = createBuiltinRegistry();
    expect(registry.capabilities().some((row) => row.formatId === 'obo-graphs')).toBe(true);
    expect(registry.capabilities().find((row) => row.formatId === 'obo-graphs')).toMatchObject({
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
  });
});
