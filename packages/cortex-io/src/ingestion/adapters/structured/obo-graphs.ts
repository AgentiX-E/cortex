/**
 * OBO Graphs adapter (`obo-graphs`): one `block` chunk per graph, one `symbol` chunk per node and
 * per edge, each anchored to the JSON or YAML object that stated it.
 *
 * ## What an OBO Graphs document carries as knowledge
 *
 * OBO Graphs is the JSON/YAML exchange form of the OBO ontologies (geneontology/obographs): a
 * document holds `graphs`, each with `nodes` (id, label, node type, property type, annotation
 * meta) and `edges` (subject `sub`, predicate `pred`, object `obj`, optional meta). The knowledge
 * unit is the node — one term with its definition, synonyms, xrefs and basic property values — and
 * the edge — one `is_a`/relationship assertion — so each becomes a `symbol` chunk whose `labels`
 * carry the model's own field names (`nodeId`, `lbl`, `nodeType`, `propertyType`, `sub`, `pred`,
 * `obj`, `definition`, `synonyms`, `xrefs`, `comment`, `subset`, `basicPropertyValues`,
 * `deprecated`). The graph itself becomes one `block` chunk whose labels carry the graph id, its
 * meta and the node and edge counts.
 *
 * ## JSON and YAML are one format
 *
 * The two serialisations are the same model. A document whose first non-space character is `{`
 * is read with the positioned JSON reader; anything else with the positioned YAML block reader;
 * both produce the `JsonNode` tree `readOboGraphs` consumes, so the model rules are written once.
 *
 * ## What is told apart
 *
 * A hint (`.obo.json`, `.obo.yaml`, `.graphs.json`, `.graphs.yaml`) accepts at 0.96; content
 * accepts at 0.94 when a JSON object declares `graphs` and `nodes`, or when a top-level `graphs:`
 * YAML mapping opens a sequence item. Plain Turtle, JSON-LD, code graphs and the OBO flat file do
 * not match either shape.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
} from '../../spi/contracts.js';
import { parseJsonDocument, type JsonNode } from '../../text/json.js';
import { parseYamlBlock } from '../../text/yaml.js';
import { codePointIndex } from '../../text/markup.js';
import { utf8Text } from '../../text/codepoints.js';
import {
  readOboGraphs,
  type OboGraphsDocument,
  type OboGraphsMeta,
  type OboGraphsNode,
  type OboGraphsEdge,
  type OboGraphsGraph,
} from '../../derived/obographs.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'obo-graphs';
const VERSION = '1';
const EXTENSIONS = [
  '.obo.json',
  '.obo.yaml',
  '.obo.yml',
  '.graphs.json',
  '.graphs.yaml',
  '.graphs.yml',
];

function looksLikeOboGraphsJson(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{')) return false;
  return /"graphs"\s*:/.test(trimmed) && /"nodes"\s*:/.test(trimmed);
}

function looksLikeOboGraphsYaml(text: string): boolean {
  return /^graphs:\s*$/m.test(text) && /^\s*-\s+(?:id|nodes|edges)\s*:/m.test(text);
}

const detector: FormatDetector = {
  id: 'obo-graphs-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.96);
    const text = utf8Text(bytes);
    if (looksLikeOboGraphsJson(text) || looksLikeOboGraphsYaml(text)) {
      return accept(FORMAT_ID, VERSION, 0.94);
    }
    return mismatch(FORMAT_ID);
  },
};

function addMetaLabels(labels: Record<string, string>, meta: OboGraphsMeta | undefined): void {
  if (meta === undefined) return;
  if (meta.version !== undefined) labels['version'] = meta.version;
  if (meta.deprecated === true) labels['deprecated'] = 'true';
  if (meta.definition !== undefined) labels['definition'] = meta.definition.val;
  if (meta.synonyms.length > 0) {
    labels['synonyms'] = meta.synonyms.map((synonym) => synonym.val).join(' ; ');
  }
  if (meta.xrefs.length > 0) labels['xrefs'] = meta.xrefs.join(', ');
  if (meta.comments.length > 0) labels['comment'] = meta.comments.join(' ; ');
  if (meta.subsets.length > 0) labels['subset'] = meta.subsets.join(', ');
  if (meta.basicPropertyValues.length > 0) {
    labels['basicPropertyValues'] = meta.basicPropertyValues
      .map((entry) => `${entry.pred}=${entry.val}`)
      .join(' ; ');
  }
}

function graphLabels(graph: OboGraphsGraph): Record<string, string> {
  const labels: Record<string, string> = {
    oboGraphsElement: 'graph',
    nodeCount: String(graph.nodes.length),
    edgeCount: String(graph.edges.length),
  };
  if (graph.id !== undefined) labels['graphId'] = graph.id;
  if (graph.lbl !== undefined) labels['lbl'] = graph.lbl;
  addMetaLabels(labels, graph.meta);
  return labels;
}

function nodeLabels(node: OboGraphsNode): Record<string, string> {
  const labels: Record<string, string> = { oboGraphsElement: 'node', nodeId: node.id };
  if (node.lbl !== undefined) labels['lbl'] = node.lbl;
  if (node.type !== undefined) labels['nodeType'] = node.type;
  if (node.propertyType !== undefined) labels['propertyType'] = node.propertyType;
  addMetaLabels(labels, node.meta);
  return labels;
}

function edgeLabels(edge: OboGraphsEdge): Record<string, string> {
  const labels: Record<string, string> = {
    oboGraphsElement: 'edge',
    sub: edge.sub,
    pred: edge.pred,
    obj: edge.obj,
  };
  addMetaLabels(labels, edge.meta);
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

function chunksFrom(text: string, graphs: readonly OboGraphsGraph[]): NormalisedChunk[] {
  const cpAt = codePointIndex(text);
  const chunks: NormalisedChunk[] = [];
  let nodeOrdinal = 0;
  let edgeOrdinal = 0;
  for (const [index, graph] of graphs.entries()) {
    chunks.push(chunkOf(`graph-${index + 1}`, 'block', text, cpAt, graph, graphLabels(graph)));
    for (const node of graph.nodes) {
      nodeOrdinal += 1;
      chunks.push(chunkOf(`node-${nodeOrdinal}`, 'symbol', text, cpAt, node, nodeLabels(node)));
    }
    for (const edge of graph.edges) {
      edgeOrdinal += 1;
      chunks.push(chunkOf(`edge-${edgeOrdinal}`, 'symbol', text, cpAt, edge, edgeLabels(edge)));
    }
  }
  return chunks;
}

function decodeOboGraphs(text: string): DecodeOutcome {
  if (text.trim() === '') {
    return { chunks: [], refusals: [refuse('empty', 'obo-graphs source has no content')] };
  }
  let root: JsonNode;
  try {
    root = text.trimStart().startsWith('{') ? parseJsonDocument(text) : parseYamlBlock(text);
  } catch (error) {
    return {
      chunks: [],
      refusals: [refuse('decode-failed', `obo-graphs: ${(error as Error).message}`)],
    };
  }
  let read: OboGraphsDocument;
  try {
    read = readOboGraphs(root);
  } catch (error) {
    return { chunks: [], refusals: [refuse('decode-failed', (error as Error).message)] };
  }
  if (read.graphs.length === 0) {
    if (read.refusals.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'obo-graphs source has no graphs')] };
    }
    return { chunks: [], refusals: [...read.refusals] };
  }
  return { chunks: chunksFrom(text, read.graphs), refusals: [...read.refusals] };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    return decodeOboGraphs(utf8Text(blob.bytes));
  },
};

/** The OBO Graphs adapter's entry, as registered in the built-in table. */
export const oboGraphsAdapter: AdapterEntry = { detector, decoder };
