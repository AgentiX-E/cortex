/**
 * The `codegraph` reader and adapter: envelope validation, unit refusals, anchored chunk layout,
 * hint/content probes and built-in selection.
 */
import { describe, expect, it } from 'vitest';
import { codegraphAdapter } from '../adapters/structured/codegraph.js';
import { parseCodeGraphDocument } from '../derived/codegraph.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';
import { sliceCodePoints } from '../text/codepoints.js';
import type { DecodeOutcome, IngestionPorts, SourceBlob } from '../spi/contracts.js';

const utf8 = new TextEncoder();
const detector = codegraphAdapter.detector!;
const decoder = codegraphAdapter.decoder!;

function blobOf(text: string, uri = 'http://ex/graph.codegraph.json'): SourceBlob {
  return { ref: { uri, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) };
}

function decode(text: string, uri?: string): DecodeOutcome {
  return decoder.decode(blobOf(text, uri), { sourceHash: 'h', graph: 'g' });
}

function expectSpansMatchText(outcome: DecodeOutcome, text: string): void {
  for (const chunk of outcome.chunks) {
    expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
  }
}

const FULL_DOC = JSON.stringify(
  {
    schemaVersion: 1,
    generatedBy: 'tool@1',
    language: 'typescript',
    repo: 'org/repo',
    revision: 'abc123',
    generatedAt: '2026-12-27T00:00:00Z',
    nodes: [
      {
        id: 'fn:run',
        qualifiedName: 'src/app.ts#run',
        kind: 'function',
        language: 'typescript',
        file: 'src/app.ts',
        startLine: 10,
        endLine: 20,
        startColumn: 1,
        endColumn: 2,
        signature: '(x: number): number',
        doc: 'Runs the thing',
      },
      { id: 'fn:helper', qualifiedName: 'helper', kind: 'function' },
    ],
    edges: [
      {
        source: 'fn:run',
        target: 'fn:helper',
        kind: 'calls',
        resolution: 'exact',
        confidence: 0.9,
        resolvedBy: 'exact-match',
        callSite: { file: 'src/app.ts', startLine: 12, startColumn: 4 },
      },
      { source: 'fn:run', target: 'fn:helper', kind: 'custom-edge' },
      {
        source: 'fn:run',
        target: 'fn:helper',
        kind: 'imports',
        resolution: 'heuristic',
        callSite: {},
      },
    ],
  },
  null,
  2,
);

const MINIMAL_DOC =
  '{"schemaVersion":1,"nodes":[{"id":"n1","qualifiedName":"n1","kind":"file"}],"edges":[{"source":"n1","target":"n1","kind":"calls"}]}';

describe('codegraph document reader', () => {
  it('reads the header, full nodes and full edges with exact ranges', () => {
    const document = parseCodeGraphDocument(FULL_DOC);
    expect(document.refusals).toEqual([]);
    expect(document.schemaVersion).toBe(1);
    expect(document.generatedBy).toBe('tool@1');
    expect(document.language).toBe('typescript');
    expect(document.repo).toBe('org/repo');
    expect(document.revision).toBe('abc123');
    expect(document.generatedAt).toBe('2026-12-27T00:00:00Z');
    expect(document.headerStart).toBe(0);
    expect(document.headerEnd).toBe(FULL_DOC.indexOf('"nodes"'));
    expect(document.nodes).toHaveLength(2);
    expect(document.edges).toHaveLength(3);
    const first = document.nodes[0]!;
    expect(first).toMatchObject({
      id: 'fn:run',
      qualifiedName: 'src/app.ts#run',
      kind: 'function',
      language: 'typescript',
      file: 'src/app.ts',
      startLine: 10,
      endLine: 20,
      startColumn: 1,
      endColumn: 2,
      signature: '(x: number): number',
      doc: 'Runs the thing',
    });
    expect(FULL_DOC.slice(first.start, first.end)).toContain('"id": "fn:run"');
    expect(FULL_DOC.slice(first.start, first.end).startsWith('{')).toBe(true);
    const second = document.nodes[1]!;
    expect(second.language).toBeUndefined();
    expect(second.file).toBeUndefined();
    expect(second.startLine).toBeUndefined();
    expect(second.endLine).toBeUndefined();
    expect(second.startColumn).toBeUndefined();
    expect(second.endColumn).toBeUndefined();
    expect(second.signature).toBeUndefined();
    expect(second.doc).toBeUndefined();
    const exact = document.edges[0]!;
    expect(exact).toMatchObject({
      source: 'fn:run',
      target: 'fn:helper',
      kind: 'calls',
      resolution: 'exact',
      confidence: 0.9,
      resolvedBy: 'exact-match',
      callSite: { file: 'src/app.ts', startLine: 12, startColumn: 4 },
    });
    expect(FULL_DOC.slice(exact.start, exact.end).startsWith('{')).toBe(true);
    const bare = document.edges[1]!;
    expect(bare.kind).toBe('custom-edge');
    expect(bare.resolution).toBeUndefined();
    expect(bare.confidence).toBeUndefined();
    expect(bare.resolvedBy).toBeUndefined();
    expect(bare.callSite).toBeUndefined();
    const heuristic = document.edges[2]!;
    expect(heuristic.resolution).toBe('heuristic');
    expect(heuristic.callSite).toEqual({});
  });

  it('reads a minimal document without header optionals', () => {
    const document = parseCodeGraphDocument(MINIMAL_DOC);
    expect(document.generatedBy).toBeUndefined();
    expect(document.language).toBeUndefined();
    expect(document.repo).toBeUndefined();
    expect(document.revision).toBeUndefined();
    expect(document.generatedAt).toBeUndefined();
    expect(document.headerEnd).toBe(MINIMAL_DOC.indexOf('"nodes"'));
    expect(document.nodes[0]!.qualifiedName).toBe('n1');
    expect(document.edges[0]!.kind).toBe('calls');
  });

  it('finds the header boundary before edges when edges come first', () => {
    const text = '{"schemaVersion":1,"edges":[],"nodes":[]}';
    const document = parseCodeGraphDocument(text);
    expect(document.headerEnd).toBe(text.indexOf('"edges"'));
  });

  it('treats null optional fields as absent', () => {
    const text = JSON.stringify({
      schemaVersion: 1,
      nodes: [
        {
          id: 'n1',
          qualifiedName: 'n1',
          kind: 'file',
          language: null,
          file: null,
          startLine: null,
          endLine: null,
          startColumn: null,
          endColumn: null,
          signature: null,
          doc: null,
        },
      ],
      edges: [
        {
          source: 'n1',
          target: 'n1',
          kind: 'calls',
          resolution: null,
          confidence: null,
          resolvedBy: null,
          callSite: null,
        },
      ],
    });
    const document = parseCodeGraphDocument(text);
    expect(document.refusals).toEqual([]);
    expect(document.nodes[0]!.language).toBeUndefined();
    expect(document.nodes[0]!.file).toBeUndefined();
    expect(document.nodes[0]!.startLine).toBeUndefined();
    expect(document.nodes[0]!.endLine).toBeUndefined();
    expect(document.nodes[0]!.startColumn).toBeUndefined();
    expect(document.nodes[0]!.endColumn).toBeUndefined();
    expect(document.nodes[0]!.signature).toBeUndefined();
    expect(document.nodes[0]!.doc).toBeUndefined();
    expect(document.edges[0]!.resolution).toBeUndefined();
    expect(document.edges[0]!.confidence).toBeUndefined();
    expect(document.edges[0]!.resolvedBy).toBeUndefined();
    expect(document.edges[0]!.callSite).toBeUndefined();
  });

  it('refuses document-level defects with a codegraph: message', () => {
    expect(() => parseCodeGraphDocument('[]')).toThrow(
      'codegraph: the document must be a JSON object',
    );
    expect(() => parseCodeGraphDocument('{"nodes":[],"edges":[]}')).toThrow(
      'codegraph: unsupported schemaVersion (missing) (expected 1)',
    );
    expect(() => parseCodeGraphDocument('{"schemaVersion":2,"nodes":[],"edges":[]}')).toThrow(
      'codegraph: unsupported schemaVersion 2 (expected 1)',
    );
    expect(() => parseCodeGraphDocument('{"schemaVersion":"1","nodes":[],"edges":[]}')).toThrow(
      'codegraph: unsupported schemaVersion "1" (expected 1)',
    );
    expect(() => parseCodeGraphDocument('{"schemaVersion":true,"nodes":[],"edges":[]}')).toThrow(
      'codegraph: unsupported schemaVersion true (expected 1)',
    );
    expect(() =>
      parseCodeGraphDocument('{"schemaVersion":1,"repo":5,"nodes":[],"edges":[]}'),
    ).toThrow('codegraph: "repo" must be a string');
    expect(() => parseCodeGraphDocument('{"schemaVersion":1}')).toThrow(
      'codegraph: "nodes" must be an array',
    );
    expect(() => parseCodeGraphDocument('{"schemaVersion":1,"nodes":{},"edges":[]}')).toThrow(
      'codegraph: "nodes" must be an array',
    );
    expect(() => parseCodeGraphDocument('{"schemaVersion":1,"nodes":[]}')).toThrow(
      'codegraph: "edges" must be an array',
    );
    expect(() => parseCodeGraphDocument('{"schemaVersion":1,"nodes":[],"edges":{}}')).toThrow(
      'codegraph: "edges" must be an array',
    );
    expect(() => parseCodeGraphDocument('{"schemaVersion":1,')).toThrow(/at offset/);
  });

  it('refuses individual invalid nodes and edges while keeping the valid units', () => {
    const text = JSON.stringify({
      schemaVersion: 1,
      nodes: [
        { id: 'ok', qualifiedName: 'ok', kind: 'file' },
        5,
        { qualifiedName: 'x', kind: 'file' },
        { id: 5, qualifiedName: 'x', kind: 'file' },
        { id: '   ', qualifiedName: 'x', kind: 'file' },
        { id: 'ok', qualifiedName: 'dup', kind: 'file' },
        { id: 'a', qualifiedName: 'a', kind: 'file', language: 5 },
        { id: 'b', qualifiedName: 'b', kind: 'file', startLine: 1.5 },
        { id: 'c', qualifiedName: 'c', kind: 'file', startLine: 0 },
        { id: 'd', qualifiedName: 'd', kind: 'file', startLine: 5, endLine: 4 },
        { id: 'e', qualifiedName: 'e', kind: 'file', startColumn: -1 },
      ],
      edges: [
        { source: 'ok', target: 'ok', kind: 'calls' },
        5,
        { target: 'ok', kind: 'calls' },
        { source: 'ok', kind: 'calls' },
        { source: 'ok', target: 'ok' },
        { source: 'ok', target: 'ok', kind: 'calls', resolution: 'fuzzy' },
        { source: 'ok', target: 'ok', kind: 'calls', confidence: 1.5 },
        { source: 'ok', target: 'ok', kind: 'calls', confidence: 'high' },
        { source: 'ok', target: 'ok', kind: 'calls', resolvedBy: 5 },
        { source: 'ok', target: 'ok', kind: 'calls', callSite: 'here' },
        { source: 'ok', target: 'ok', kind: 'calls', callSite: { file: 5 } },
        { source: 'ok', target: 'ok', kind: 'calls', callSite: { startLine: 0 } },
      ],
    });
    const document = parseCodeGraphDocument(text);
    expect(document.nodes.map((node) => node.id)).toEqual(['ok']);
    expect(document.edges).toHaveLength(1);
    const details = document.refusals.map((refusal) => refusal.detail);
    expect(details).toHaveLength(21);
    expect(details.every((detail) => detail.startsWith('codegraph: '))).toBe(true);
    expect(details).toContain('codegraph: node 2: must be an object');
    expect(details).toContain('codegraph: node 3: missing required string "id"');
    expect(details).toContain('codegraph: node 4: "id" must be a non-empty string');
    expect(details).toContain('codegraph: node 5: "id" must be a non-empty string');
    expect(details).toContain('codegraph: node 6: duplicate id "ok"');
    expect(details).toContain('codegraph: node 7: "language" must be a string');
    expect(details).toContain('codegraph: node 8: "startLine" must be an integer >= 1');
    expect(details).toContain('codegraph: node 9: "startLine" must be an integer >= 1');
    expect(details).toContain('codegraph: node 10: "endLine" precedes "startLine"');
    expect(details).toContain('codegraph: node 11: "startColumn" must be an integer >= 0');
    expect(details).toContain('codegraph: edge 2: must be an object');
    expect(details).toContain('codegraph: edge 3: missing required string "source"');
    expect(details).toContain('codegraph: edge 4: missing required string "target"');
    expect(details).toContain('codegraph: edge 5: missing required string "kind"');
    expect(details).toContain('codegraph: edge 6: "resolution" must be "exact" or "heuristic"');
    expect(details).toContain('codegraph: edge 7: "confidence" must be a number between 0 and 1');
    expect(details).toContain('codegraph: edge 8: "confidence" must be a number between 0 and 1');
    expect(details).toContain('codegraph: edge 9: "resolvedBy" must be a string');
    expect(details).toContain('codegraph: edge 10: "callSite" must be an object');
    expect(details).toContain('codegraph: edge 11: "file" must be a string');
    expect(details).toContain('codegraph: edge 12: "startLine" must be an integer >= 1');
    expect(document.refusals.every((refusal) => refusal.reason === 'decode-failed')).toBe(true);
  });
});

describe('codegraph adapter', () => {
  it('anchors one header block and one symbol chunk per node and edge', () => {
    const outcome = decode(FULL_DOC);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'header',
      'node-1',
      'node-2',
      'edge-1',
      'edge-2',
      'edge-3',
    ]);
    const [header, node1, node2, edge1, edge2, edge3] = outcome.chunks;
    expect(header!.kind).toBe('block');
    expect(header!.labels).toEqual({
      graphElement: 'header',
      schemaVersion: '1',
      nodeCount: '2',
      edgeCount: '3',
      generatedBy: 'tool@1',
      language: 'typescript',
      repo: 'org/repo',
      revision: 'abc123',
      generatedAt: '2026-12-27T00:00:00Z',
    });
    expect(node1!.kind).toBe('symbol');
    expect(node1!.labels).toEqual({
      graphElement: 'node',
      symbolId: 'fn:run',
      qualifiedName: 'src/app.ts#run',
      kind: 'function',
      language: 'typescript',
      file: 'src/app.ts',
      startLine: '10',
      endLine: '20',
      startColumn: '1',
      endColumn: '2',
      signature: '(x: number): number',
      doc: 'Runs the thing',
      repo: 'org/repo',
      revision: 'abc123',
    });
    expect(node2!.labels).toEqual({
      graphElement: 'node',
      symbolId: 'fn:helper',
      qualifiedName: 'helper',
      kind: 'function',
      repo: 'org/repo',
      revision: 'abc123',
    });
    expect(edge1!.kind).toBe('symbol');
    expect(edge1!.labels).toEqual({
      graphElement: 'edge',
      source: 'fn:run',
      target: 'fn:helper',
      kind: 'calls',
      resolution: 'exact',
      confidence: '0.9',
      resolvedBy: 'exact-match',
      callSiteFile: 'src/app.ts',
      callSiteStartLine: '12',
      callSiteStartColumn: '4',
      repo: 'org/repo',
      revision: 'abc123',
    });
    expect(edge2!.labels).toEqual({
      graphElement: 'edge',
      source: 'fn:run',
      target: 'fn:helper',
      kind: 'custom-edge',
      repo: 'org/repo',
      revision: 'abc123',
    });
    expect(edge3!.labels).toEqual({
      graphElement: 'edge',
      source: 'fn:run',
      target: 'fn:helper',
      kind: 'imports',
      resolution: 'heuristic',
      repo: 'org/repo',
      revision: 'abc123',
    });
    expect(node1!.text).toContain('"id": "fn:run"');
    expectSpansMatchText(outcome, FULL_DOC);
  });

  it('omits header and snapshot labels that the document does not carry', () => {
    const outcome = decode(MINIMAL_DOC);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['header', 'node-1', 'edge-1']);
    expect(outcome.chunks[0]!.labels).toEqual({
      graphElement: 'header',
      schemaVersion: '1',
      nodeCount: '1',
      edgeCount: '1',
    });
    expect(outcome.chunks[1]!.labels).toEqual({
      graphElement: 'node',
      symbolId: 'n1',
      qualifiedName: 'n1',
      kind: 'file',
    });
    expect(outcome.chunks[2]!.labels).toEqual({
      graphElement: 'edge',
      source: 'n1',
      target: 'n1',
      kind: 'calls',
    });
    expectSpansMatchText(outcome, MINIMAL_DOC);
  });

  it('keeps code-point spans exact around astral characters', () => {
    const text = JSON.stringify({
      schemaVersion: 1,
      nodes: [{ id: 'n1', qualifiedName: 'n1', kind: 'function', doc: '𝒜 🚀 doc' }],
      edges: [],
    });
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    const node = outcome.chunks[1]!;
    expect(node.text).toContain('𝒜 🚀 doc');
    expect(node.span.end - node.span.start).toBe([...node.text].length);
    expectSpansMatchText(outcome, text);
  });

  it('returns refusals beside the units that read', () => {
    const text = JSON.stringify({
      schemaVersion: 1,
      nodes: [{ id: 'ok', qualifiedName: 'ok', kind: 'file' }, 5],
      edges: [{ source: 'ok', target: 'ok', kind: 'calls' }],
    });
    const outcome = decode(text);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['header', 'node-1', 'edge-1']);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'codegraph: node 2: must be an object' },
    ]);
    expectSpansMatchText(outcome, text);
  });

  it('refuses empty, malformed and unit-free documents', () => {
    expect(decode('   ')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'codegraph source has no content' }],
    });
    const malformed = decode('{"schemaVersion":1,');
    expect(malformed.chunks).toEqual([]);
    expect(malformed.refusals[0]!.reason).toBe('decode-failed');
    expect(malformed.refusals[0]!.detail).toMatch(/^codegraph: invalid JSON: /);
    const wrongVersion = decode('{"schemaVersion":2,"nodes":[],"edges":[]}');
    expect(wrongVersion.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'codegraph: unsupported schemaVersion 2 (expected 1)',
      },
    ]);
    expect(decode('{"schemaVersion":1,"nodes":[],"edges":[]}')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'codegraph source has no nodes or edges' }],
    });
    expect(decode(JSON.stringify({ schemaVersion: 1, nodes: [5], edges: [] }))).toEqual({
      chunks: [],
      refusals: [{ reason: 'decode-failed', detail: 'codegraph: node 1: must be an object' }],
    });
  });

  it('declares its capabilities', () => {
    expect(decoder.capabilities).toEqual(['span-addressable', 'qualified-names']);
  });
});

describe('codegraph probes', () => {
  it('accepts format hints, extensions and shaped content', () => {
    const bytes = utf8.encode('{}');
    expect(detector.probe(bytes, { formatHint: 'codegraph' })).toMatchObject({
      ok: true,
      formatId: 'codegraph',
      confidence: 0.95,
    });
    expect(detector.probe(bytes, { fileName: 'repo.codegraph.json' })).toMatchObject({
      ok: true,
      confidence: 0.95,
    });
    expect(detector.probe(bytes, { uri: 'graphs/REPO.CG.JSON' })).toMatchObject({
      ok: true,
      confidence: 0.95,
    });
    expect(detector.probe(utf8.encode(MINIMAL_DOC), {})).toMatchObject({
      ok: true,
      confidence: 0.93,
    });
  });

  it('refuses empty bytes, unrelated hints and unrelated content', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(utf8.encode('hello'), { fileName: 'a.txt' })).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(utf8.encode('{"nodes":[],"edges":[]}'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(utf8.encode('[1,2]'), {})).toMatchObject({ ok: false });
  });
});

describe('codegraph registry and ingest', () => {
  it('registers the format, its capabilities and its detector', () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('codegraph', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'codegraph')).toEqual({
      formatId: 'codegraph',
      version: '1',
      capabilities: ['span-addressable', 'qualified-names'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.detectors().map((entry) => entry.id)).toContain('codegraph-detector');
  });

  it('selects codegraph from an opaque .json source by content confidence', async () => {
    const ports: IngestionPorts = { readSource: async () => utf8.encode(MINIMAL_DOC) };
    const outcome = await ingest(
      { uri: 'http://ex/repo/graph.json', tenant: 'T', workspace: 'W' },
      ports,
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.bundle.formatId).toBe('codegraph');
      expect(outcome.bundle.chunks.map((chunk) => chunk.id)).toEqual([
        'header',
        'node-1',
        'edge-1',
      ]);
      expect(outcome.bundle.anchors).toHaveLength(3);
    }
  });
});
