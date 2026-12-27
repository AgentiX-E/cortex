/**
 * Reader for the neutral `codegraph` envelope v1: the static structural memory of a codebase.
 *
 * ## What the envelope carries
 *
 * A directed attributed graph of code entities and code relations. The header names the producer
 * (`generatedBy`), the language, the repository, the revision and the generation time; `nodes`
 * name code entities with a stable `id`, a `qualifiedName`, a `kind`, and optional location and
 * documentation fields; `edges` assert a relation (`kind`) between two node ids with an optional
 * resolution (`exact` or `heuristic`), a confidence, a producer-specific `resolvedBy` note and a
 * call-site location.
 *
 * The envelope is deliberately vendor-neutral: it is the exchange shape that third-party tools
 * (tree-sitter or language-server based CodeGraph builders) are exported into, not any one tool's
 * schema. Unknown node and edge fields are ignored here but remain inside the chunk's anchored
 * text, so nothing is lost from the evidence.
 *
 * ## What is refused by name
 *
 * Document-level defects (not a JSON object, a `schemaVersion` other than `1`, a missing `nodes`
 * or `edges` array, malformed JSON) throw {@link DerivedInputError} with a `codegraph:` prefix.
 * Unit-level defects (a node or edge that is not an object, misses a required string, repeats a
 * node id, carries a non-integer line, an out-of-range confidence or an unknown resolution enum)
 * become `decode-failed` refusals naming the unit, and the remaining units are still emitted —
 * one bad node does not discard a whole graph.
 *
 * ## Positions
 *
 * Every returned offset is a UTF-16 index into the decoded text, exactly as the positioned JSON
 * reader reports it. A decoder converts them to code-point spans with `codePointIndex`, the same
 * way the JSON-LD adapter does, and slices the source with the UTF-16 pair directly.
 */

import type { Refusal } from '../spi/contracts.js';
import { parseJsonDocument, type JsonNode } from '../text/json.js';
import { DerivedInputError, describeValue, isRecord, plainValue } from './support.js';

/** One node of the imported code graph, with the UTF-16 range of its JSON object. */
export type CodeGraphNode = {
  readonly id: string;
  readonly qualifiedName: string;
  readonly kind: string;
  readonly language?: string;
  readonly file?: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly startColumn?: number;
  readonly endColumn?: number;
  readonly signature?: string;
  readonly doc?: string;
  readonly start: number;
  readonly end: number;
};

/** One edge of the imported code graph, with the UTF-16 range of its JSON object. */
export type CodeGraphEdge = {
  readonly source: string;
  readonly target: string;
  readonly kind: string;
  readonly resolution?: 'exact' | 'heuristic';
  readonly confidence?: number;
  readonly resolvedBy?: string;
  readonly callSite?: {
    readonly file?: string;
    readonly startLine?: number;
    readonly startColumn?: number;
  };
  readonly start: number;
  readonly end: number;
};

/** A decoded `codegraph` envelope: the header, the units that validated and the unit refusals. */
export type CodeGraphDocument = {
  readonly schemaVersion: 1;
  readonly generatedBy?: string;
  readonly language?: string;
  readonly repo?: string;
  readonly revision?: string;
  readonly generatedAt?: string;
  readonly headerStart: number;
  readonly headerEnd: number;
  readonly nodes: readonly CodeGraphNode[];
  readonly edges: readonly CodeGraphEdge[];
  readonly refusals: readonly Refusal[];
};

/** Raise a unit-level defect caught while reading one node or edge. */
function problem(message: string): never {
  throw new Error(message);
}

const HEADER_FIELDS = ['generatedBy', 'language', 'repo', 'revision', 'generatedAt'] as const;

function memberMap(node: Extract<JsonNode, { kind: 'object' }>): Map<string, JsonNode> {
  const out = new Map<string, JsonNode>();
  for (const member of node.members) out.set(member.key, member.value);
  return out;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') problem(`"${key}" must be a string`);
  return value;
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (value === undefined || value === null) {
    problem(`missing required string "${key}"`);
  }
  if (typeof value !== 'string' || value.trim() === '') {
    problem(`"${key}" must be a non-empty string`);
  }
  return value;
}

function optionalInteger(
  record: Record<string, unknown>,
  key: string,
  min: number,
): number | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    problem(`"${key}" must be an integer >= ${min}`);
  }
  return value;
}

function optionalResolution(record: Record<string, unknown>): 'exact' | 'heuristic' | undefined {
  const value = record.resolution;
  if (value === undefined || value === null) return undefined;
  if (value === 'exact' || value === 'heuristic') return value;
  problem(`"resolution" must be "exact" or "heuristic"`);
}

function optionalConfidence(record: Record<string, unknown>): number | undefined {
  const value = record.confidence;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || value < 0 || value > 1) {
    problem(`"confidence" must be a number between 0 and 1`);
  }
  return value;
}

function optionalCallSite(record: Record<string, unknown>): CodeGraphEdge['callSite'] | undefined {
  const value = record.callSite;
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) problem(`"callSite" must be an object`);
  const file = optionalString(value, 'file');
  const startLine = optionalInteger(value, 'startLine', 1);
  const startColumn = optionalInteger(value, 'startColumn', 0);
  return {
    ...(file === undefined ? {} : { file }),
    ...(startLine === undefined ? {} : { startLine }),
    ...(startColumn === undefined ? {} : { startColumn }),
  };
}

function readNode(
  value: unknown,
  location: { readonly start: number; readonly end: number },
): CodeGraphNode {
  if (!isRecord(value)) problem('must be an object');
  const id = requiredString(value, 'id');
  const qualifiedName = requiredString(value, 'qualifiedName');
  const kind = requiredString(value, 'kind');
  const language = optionalString(value, 'language');
  const file = optionalString(value, 'file');
  const startLine = optionalInteger(value, 'startLine', 1);
  const endLine = optionalInteger(value, 'endLine', 1);
  if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
    problem('"endLine" precedes "startLine"');
  }
  const startColumn = optionalInteger(value, 'startColumn', 0);
  const endColumn = optionalInteger(value, 'endColumn', 0);
  const signature = optionalString(value, 'signature');
  const doc = optionalString(value, 'doc');
  return {
    id,
    qualifiedName,
    kind,
    ...(language === undefined ? {} : { language }),
    ...(file === undefined ? {} : { file }),
    ...(startLine === undefined ? {} : { startLine }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(startColumn === undefined ? {} : { startColumn }),
    ...(endColumn === undefined ? {} : { endColumn }),
    ...(signature === undefined ? {} : { signature }),
    ...(doc === undefined ? {} : { doc }),
    ...location,
  };
}

function readEdge(
  value: unknown,
  location: { readonly start: number; readonly end: number },
): CodeGraphEdge {
  if (!isRecord(value)) problem('must be an object');
  const source = requiredString(value, 'source');
  const target = requiredString(value, 'target');
  const kind = requiredString(value, 'kind');
  const resolution = optionalResolution(value);
  const confidence = optionalConfidence(value);
  const resolvedBy = optionalString(value, 'resolvedBy');
  const callSite = optionalCallSite(value);
  return {
    source,
    target,
    kind,
    ...(resolution === undefined ? {} : { resolution }),
    ...(confidence === undefined ? {} : { confidence }),
    ...(resolvedBy === undefined ? {} : { resolvedBy }),
    ...(callSite === undefined ? {} : { callSite }),
    ...location,
  };
}

function refusalOf(detail: string): Refusal {
  return { reason: 'decode-failed', detail };
}

/**
 * Read a `codegraph` envelope from decoded JSON text.
 *
 * Throws `JsonSyntaxError` for malformed JSON and {@link DerivedInputError} (`codegraph:` prefix)
 * for a document-level defect; unit defects are returned as refusals beside the units that read.
 */
export function parseCodeGraphDocument(text: string): CodeGraphDocument {
  const root = parseJsonDocument(text);
  if (root.kind !== 'object') {
    throw new DerivedInputError('codegraph: the document must be a JSON object');
  }
  const members = memberMap(root);
  const versionNode = members.get('schemaVersion');
  if (versionNode === undefined || versionNode.kind !== 'number' || versionNode.value !== 1) {
    const found = versionNode === undefined ? '(missing)' : describeValue(plainValue(versionNode));
    throw new DerivedInputError(`codegraph: unsupported schemaVersion ${found} (expected 1)`);
  }
  const header: {
    generatedBy?: string;
    language?: string;
    repo?: string;
    revision?: string;
    generatedAt?: string;
  } = {};
  for (const key of HEADER_FIELDS) {
    const node = members.get(key);
    if (node === undefined) continue;
    if (node.kind !== 'string') {
      throw new DerivedInputError(`codegraph: "${key}" must be a string`);
    }
    header[key] = node.value;
  }
  const nodesNode = members.get('nodes');
  if (nodesNode === undefined || nodesNode.kind !== 'array') {
    throw new DerivedInputError('codegraph: "nodes" must be an array');
  }
  const edgesNode = members.get('edges');
  if (edgesNode === undefined || edgesNode.kind !== 'array') {
    throw new DerivedInputError('codegraph: "edges" must be an array');
  }
  let headerEnd = root.end;
  for (const member of root.members) {
    if (member.key === 'nodes' || member.key === 'edges') {
      headerEnd = member.keyStart;
      break;
    }
  }
  const refusals: Refusal[] = [];
  const nodes: CodeGraphNode[] = [];
  const seenIds = new Set<string>();
  for (const [index, item] of nodesNode.items.entries()) {
    const ordinal = index + 1;
    try {
      const node = readNode(plainValue(item), { start: item.start, end: item.end });
      if (seenIds.has(node.id)) {
        problem(`duplicate id ${JSON.stringify(node.id)}`);
      }
      seenIds.add(node.id);
      nodes.push(node);
    } catch (error) {
      refusals.push(refusalOf(`codegraph: node ${ordinal}: ${(error as Error).message}`));
    }
  }
  const edges: CodeGraphEdge[] = [];
  for (const [index, item] of edgesNode.items.entries()) {
    const ordinal = index + 1;
    try {
      edges.push(readEdge(plainValue(item), { start: item.start, end: item.end }));
    } catch (error) {
      refusals.push(refusalOf(`codegraph: edge ${ordinal}: ${(error as Error).message}`));
    }
  }
  return {
    schemaVersion: 1,
    ...header,
    headerStart: root.start,
    headerEnd,
    nodes,
    edges,
    refusals,
  };
}
