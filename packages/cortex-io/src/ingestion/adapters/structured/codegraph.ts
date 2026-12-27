/**
 * CodeGraph adapter (`codegraph`): one `symbol` chunk per node and per edge of the neutral
 * `codegraph` envelope v1, plus a `block` header chunk for the envelope header.
 *
 * ## What a code graph carries as knowledge
 *
 * Nodes are code entities (file, class, function, …) with a stable id, a qualified name, a kind
 * and a source location; edges are code relations (`calls`, `imports`, `contains`, …) with a
 * resolution (`exact` or `heuristic`), a confidence and a call site. Each unit becomes a `symbol`
 * chunk anchored to its JSON object, so the chunk text is the exact JSON that stated the fact and
 * every label can be checked against it. The header (repository, revision, producer) becomes one
 * `block` chunk anchored to the members before `nodes`, and `repo`/`revision` are repeated on each
 * unit so a retrieval hit can be filtered by snapshot without a join.
 *
 * Transitive relations (`callers`, `impact`, `trace`) are deliberately not materialised here:
 * they are traversals over the imported graph, computed on demand.
 *
 * ## What is refused by name
 *
 * Malformed JSON, a non-object root, an unsupported `schemaVersion`, a missing `nodes`/`edges`
 * array and a malformed header field are `decode-failed` with a detail starting `codegraph:`;
 * unit defects are returned beside the units that did read. A document with no units at all is
 * `empty`.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  SourceBlob,
} from '../../spi/contracts.js';
import { utf8Text } from '../../text/codepoints.js';
import { codePointIndex } from '../../text/markup.js';
import { DerivedInputError } from '../../derived/support.js';
import {
  parseCodeGraphDocument,
  type CodeGraphDocument,
  type CodeGraphEdge,
  type CodeGraphNode,
} from '../../derived/codegraph.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'codegraph';
const VERSION = '1';
const EXTENSIONS = ['.codegraph.json', '.cg.json'];

function nodeLabels(node: CodeGraphNode, document: CodeGraphDocument): Record<string, string> {
  const labels: Record<string, string> = {
    graphElement: 'node',
    symbolId: node.id,
    qualifiedName: node.qualifiedName,
    kind: node.kind,
  };
  if (node.language !== undefined) labels.language = node.language;
  if (node.file !== undefined) labels.file = node.file;
  if (node.startLine !== undefined) labels.startLine = String(node.startLine);
  if (node.endLine !== undefined) labels.endLine = String(node.endLine);
  if (node.startColumn !== undefined) labels.startColumn = String(node.startColumn);
  if (node.endColumn !== undefined) labels.endColumn = String(node.endColumn);
  if (node.signature !== undefined) labels.signature = node.signature;
  if (node.doc !== undefined) labels.doc = node.doc;
  if (document.repo !== undefined) labels.repo = document.repo;
  if (document.revision !== undefined) labels.revision = document.revision;
  return labels;
}

function edgeLabels(edge: CodeGraphEdge, document: CodeGraphDocument): Record<string, string> {
  const labels: Record<string, string> = {
    graphElement: 'edge',
    source: edge.source,
    target: edge.target,
    kind: edge.kind,
  };
  if (edge.resolution !== undefined) labels.resolution = edge.resolution;
  if (edge.confidence !== undefined) labels.confidence = String(edge.confidence);
  if (edge.resolvedBy !== undefined) labels.resolvedBy = edge.resolvedBy;
  if (edge.callSite !== undefined) {
    if (edge.callSite.file !== undefined) labels.callSiteFile = edge.callSite.file;
    if (edge.callSite.startLine !== undefined) {
      labels.callSiteStartLine = String(edge.callSite.startLine);
    }
    if (edge.callSite.startColumn !== undefined) {
      labels.callSiteStartColumn = String(edge.callSite.startColumn);
    }
  }
  if (document.repo !== undefined) labels.repo = document.repo;
  if (document.revision !== undefined) labels.revision = document.revision;
  return labels;
}

function headerLabels(document: CodeGraphDocument): Record<string, string> {
  const labels: Record<string, string> = {
    graphElement: 'header',
    schemaVersion: String(document.schemaVersion),
    nodeCount: String(document.nodes.length),
    edgeCount: String(document.edges.length),
  };
  if (document.generatedBy !== undefined) labels.generatedBy = document.generatedBy;
  if (document.language !== undefined) labels.language = document.language;
  if (document.repo !== undefined) labels.repo = document.repo;
  if (document.revision !== undefined) labels.revision = document.revision;
  if (document.generatedAt !== undefined) labels.generatedAt = document.generatedAt;
  return labels;
}

function chunkOf(
  id: string,
  kind: 'block' | 'symbol',
  text: string,
  cpAt: readonly number[],
  range: { readonly start: number; readonly end: number },
  labels: Record<string, string>,
): NormalisedChunk {
  return {
    id,
    kind,
    span: { start: cpAt[range.start] as number, end: cpAt[range.end] as number },
    text: text.slice(range.start, range.end),
    labels,
  };
}

function chunksFrom(text: string, document: CodeGraphDocument): NormalisedChunk[] {
  const cpAt = codePointIndex(text);
  const chunks: NormalisedChunk[] = [
    chunkOf(
      'header',
      'block',
      text,
      cpAt,
      { start: document.headerStart, end: document.headerEnd },
      headerLabels(document),
    ),
  ];
  for (const [index, node] of document.nodes.entries()) {
    chunks.push(
      chunkOf(`node-${index + 1}`, 'symbol', text, cpAt, node, nodeLabels(node, document)),
    );
  }
  for (const [index, edge] of document.edges.entries()) {
    chunks.push(
      chunkOf(`edge-${index + 1}`, 'symbol', text, cpAt, edge, edgeLabels(edge, document)),
    );
  }
  return chunks;
}

function looksLikeCodeGraph(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{')) return false;
  return (
    /"schemaVersion"\s*:/.test(trimmed) &&
    /"nodes"\s*:/.test(trimmed) &&
    /"edges"\s*:/.test(trimmed)
  );
}

const detector: FormatDetector = {
  id: 'codegraph-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeCodeGraph(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.93);
    return mismatch(FORMAT_ID);
  },
};

function decodeCodeGraph(blob: SourceBlob): DecodeOutcome {
  const text = utf8Text(blob.bytes);
  if (text.trim() === '') {
    return { chunks: [], refusals: [refuse('empty', 'codegraph source has no content')] };
  }
  let document: CodeGraphDocument;
  try {
    document = parseCodeGraphDocument(text);
  } catch (error) {
    const detail =
      error instanceof DerivedInputError
        ? error.message
        : `codegraph: invalid JSON: ${(error as Error).message}`;
    return { chunks: [], refusals: [refuse('decode-failed', detail)] };
  }
  if (document.nodes.length === 0 && document.edges.length === 0) {
    if (document.refusals.length === 0) {
      return {
        chunks: [],
        refusals: [refuse('empty', 'codegraph source has no nodes or edges')],
      };
    }
    return { chunks: [], refusals: [...document.refusals] };
  }
  return { chunks: chunksFrom(text, document), refusals: [...document.refusals] };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'qualified-names'],
  decode: decodeCodeGraph,
};

/** The CodeGraph adapter, as registered in the built-in table. */
export const codegraphAdapter: AdapterEntry = { detector, decoder };
