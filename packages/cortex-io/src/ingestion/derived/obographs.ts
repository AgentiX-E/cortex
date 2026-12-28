/**
 * Reader for the OBO Graphs basic model (geneontology/obographs), decoded from a positioned JSON
 * or YAML tree.
 *
 * ## What the model carries
 *
 * An OBO Graphs document is `{ "graphs": [ { id, lbl?, meta?, nodes[], edges[], … } ] }`. A graph
 * holds nodes (each with an `id`, optional `lbl`, a `type` of `CLASS`/`INDIVIDUAL`/`PROPERTY`,
 * an optional `propertyType` of `ANNOTATION`/`OBJECT`/`DATA`, and an optional `meta`) and edges
 * (each with the subject `sub`, the predicate `pred`, the object `obj` and an optional `meta`).
 * A `meta` object carries the annotation facts a reader looks for: `version`, `deprecated`, the
 * `definition`, `synonyms`, `xrefs`, `comments`, `subsets` and `basicPropertyValues`. The
 * advanced axiom sections (`logicalDefinitionAxioms`, `domainRangeAxioms`,
 * `propertyChainAxioms`, `equivalentNodesSets`) stay inside the graph's anchored text and are not
 * interpreted here.
 *
 * ## The edge field is `sub`
 *
 * The published schema (`schema/subschemas/obographs-graph-schema.json`) names an edge's subject
 * `sub` and every official example writes `sub`; `subj` is not a field of the model. An edge
 * without a non-blank `sub` is therefore a named unit refusal — never silently re-read from
 * `subj`.
 *
 * ## What is refused by name
 *
 * Document-level defects (a non-object root, a missing or non-array `graphs`) throw
 * {@link DerivedInputError} with an `obo-graphs:` prefix. A defective graph, node, edge or meta
 * object becomes a `decode-failed` refusal naming its position (`graph 1 node 3: …`) and the
 * remaining units still read. Positions are UTF-16 offsets into the decoded text, the same unit
 * the positioned JSON and YAML readers report.
 */

import type { Refusal } from '../spi/contracts.js';
import type { JsonNode } from '../text/json.js';
import { DerivedInputError, isRecord, plainValue } from './support.js';

/** The node kinds the schema enumerates. */
export type OboNodeKind = 'CLASS' | 'INDIVIDUAL' | 'PROPERTY';

/** The property kinds the schema enumerates. */
export type OboPropertyKind = 'ANNOTATION' | 'OBJECT' | 'DATA';

/** One annotated value: a definition or a synonym, with its optional predicate and xrefs. */
export type OboGraphsValue = {
  readonly val: string;
  readonly pred?: string;
  readonly synonymType?: string;
  readonly xrefs: readonly string[];
};

/** One basic property value: a predicate and its value. */
export type OboGraphsPair = { readonly pred: string; readonly val: string };

/** The annotation facts a graph, node or edge may carry. */
export type OboGraphsMeta = {
  readonly version?: string;
  readonly deprecated?: boolean;
  readonly definition?: OboGraphsValue;
  readonly synonyms: readonly OboGraphsValue[];
  readonly xrefs: readonly string[];
  readonly comments: readonly string[];
  readonly subsets: readonly string[];
  readonly basicPropertyValues: readonly OboGraphsPair[];
};

/** One node of an OBO Graphs document, with the UTF-16 range of its object. */
export type OboGraphsNode = {
  readonly id: string;
  readonly lbl?: string;
  readonly type?: OboNodeKind;
  readonly propertyType?: OboPropertyKind;
  readonly meta?: OboGraphsMeta;
  readonly start: number;
  readonly end: number;
};

/** One edge of an OBO Graphs document, with the UTF-16 range of its object. */
export type OboGraphsEdge = {
  readonly sub: string;
  readonly pred: string;
  readonly obj: string;
  readonly meta?: OboGraphsMeta;
  readonly start: number;
  readonly end: number;
};

/** One graph of an OBO Graphs document, with the UTF-16 range of its object. */
export type OboGraphsGraph = {
  readonly id?: string;
  readonly lbl?: string;
  readonly meta?: OboGraphsMeta;
  readonly nodes: readonly OboGraphsNode[];
  readonly edges: readonly OboGraphsEdge[];
  readonly start: number;
  readonly end: number;
};

/** A decoded OBO Graphs document: the graphs that validated and every unit refusal. */
export type OboGraphsDocument = {
  readonly graphs: readonly OboGraphsGraph[];
  readonly refusals: readonly Refusal[];
};

const NODE_KINDS: readonly string[] = ['CLASS', 'INDIVIDUAL', 'PROPERTY'];
const PROPERTY_KINDS: readonly string[] = ['ANNOTATION', 'OBJECT', 'DATA'];

/** Raise a unit-level defect; the caller turns it into a refusal naming the unit. */
function problem(message: string): never {
  throw new Error(message);
}

function refusalOf(detail: string): Refusal {
  return { reason: 'decode-failed', detail };
}

function optionalText(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    problem(`"${key}" must be a non-empty string`);
  }
  return value;
}

function requiredText(record: Record<string, unknown>, key: string): string {
  const value = optionalText(record, key);
  if (value === undefined) problem(`missing required string "${key}"`);
  return value;
}

function optionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') problem(`"${key}" must be a boolean`);
  return value;
}

function stringList(record: Record<string, unknown>, key: string): readonly string[] {
  const value = record[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    problem(`"${key}" must be an array of strings`);
  }
  return value as readonly string[];
}

function readValue(raw: unknown, field: string, withSynonymType: boolean): OboGraphsValue {
  if (!isRecord(raw)) problem(`"${field}" must be an object`);
  const val = requiredText(raw, 'val');
  const pred = optionalText(raw, 'pred');
  const synonymType = withSynonymType ? optionalText(raw, 'synonymType') : undefined;
  const xrefs = stringList(raw, 'xrefs');
  return {
    val,
    ...(pred === undefined ? {} : { pred }),
    ...(synonymType === undefined ? {} : { synonymType }),
    xrefs,
  };
}

function readValueList(
  raw: unknown,
  field: string,
  withSynonymType: boolean,
): readonly OboGraphsValue[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) problem(`"${field}" must be an array`);
  return raw.map((item, index) => {
    try {
      return readValue(item, field, withSynonymType);
    } catch (error) {
      problem(`"${field}[${index + 1}]": ${(error as Error).message}`);
    }
  });
}

function readXrefs(raw: unknown): readonly string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) problem('"xrefs" must be an array');
  return raw.map((item, index) => {
    if (!isRecord(item)) problem(`"xrefs[${index + 1}]" must be an object`);
    try {
      return requiredText(item, 'val');
    } catch (error) {
      problem(`"xrefs[${index + 1}]": ${(error as Error).message}`);
    }
  });
}

function readBasicPropertyValues(raw: unknown): readonly OboGraphsPair[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) problem('"basicPropertyValues" must be an array');
  return raw.map((item, index) => {
    if (!isRecord(item)) problem(`"basicPropertyValues[${index + 1}]" must be an object`);
    try {
      const pred = requiredText(item, 'pred');
      const value = item['val'];
      if (value !== undefined && value !== null && typeof value !== 'string') {
        problem('"val" must be a string');
      }
      return { pred, val: typeof value === 'string' ? value : '' };
    } catch (error) {
      problem(`"basicPropertyValues[${index + 1}]": ${(error as Error).message}`);
    }
  });
}

function readMeta(raw: unknown): OboGraphsMeta | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) problem('"meta" must be an object');
  const version = optionalText(raw, 'version');
  const deprecated = optionalBoolean(raw, 'deprecated');
  const definitionRaw = raw['definition'];
  const definition =
    definitionRaw === undefined || definitionRaw === null
      ? undefined
      : readValue(definitionRaw, 'definition', false);
  return {
    ...(version === undefined ? {} : { version }),
    ...(deprecated === undefined ? {} : { deprecated }),
    ...(definition === undefined ? {} : { definition }),
    synonyms: readValueList(raw['synonyms'], 'synonyms', true),
    xrefs: readXrefs(raw['xrefs']),
    comments: stringList(raw, 'comments'),
    subsets: stringList(raw, 'subsets'),
    basicPropertyValues: readBasicPropertyValues(raw['basicPropertyValues']),
  };
}

function readNode(raw: unknown, start: number, end: number): OboGraphsNode {
  if (!isRecord(raw)) problem('must be an object');
  const id = requiredText(raw, 'id');
  const lbl = optionalText(raw, 'lbl');
  const typeRaw = raw['type'];
  let type: OboNodeKind | undefined;
  if (typeRaw !== undefined && typeRaw !== null) {
    if (typeof typeRaw !== 'string' || !NODE_KINDS.includes(typeRaw)) {
      problem('"type" must be CLASS, INDIVIDUAL or PROPERTY');
    }
    type = typeRaw as OboNodeKind;
  }
  const propertyRaw = raw['propertyType'];
  let propertyType: OboPropertyKind | undefined;
  if (propertyRaw !== undefined && propertyRaw !== null) {
    if (typeof propertyRaw !== 'string' || !PROPERTY_KINDS.includes(propertyRaw)) {
      problem('"propertyType" must be ANNOTATION, OBJECT or DATA');
    }
    propertyType = propertyRaw as OboPropertyKind;
  }
  const meta = readMeta(raw['meta']);
  return {
    id,
    ...(lbl === undefined ? {} : { lbl }),
    ...(type === undefined ? {} : { type }),
    ...(propertyType === undefined ? {} : { propertyType }),
    ...(meta === undefined ? {} : { meta }),
    start,
    end,
  };
}

function readEdge(raw: unknown, start: number, end: number): OboGraphsEdge {
  if (!isRecord(raw)) problem('must be an object');
  const sub = requiredText(raw, 'sub');
  const pred = requiredText(raw, 'pred');
  const obj = requiredText(raw, 'obj');
  const meta = readMeta(raw['meta']);
  return { sub, pred, obj, ...(meta === undefined ? {} : { meta }), start, end };
}

type MemberList = readonly { readonly key: string; readonly value: JsonNode }[];

function memberOf(members: MemberList, key: string): JsonNode | undefined {
  return members.find((member) => member.key === key)?.value;
}

function unitItems(node: JsonNode | undefined, key: string): readonly JsonNode[] {
  if (node === undefined || node.kind === 'null') return [];
  if (node.kind !== 'array') problem(`"${key}" must be an array`);
  return node.items;
}

function readGraph(
  item: JsonNode,
  ordinal: number,
  refusals: Refusal[],
): OboGraphsGraph | undefined {
  try {
    if (item.kind !== 'object') problem('must be an object');
    const raw = plainValue(item) as Record<string, unknown>;
    const id = optionalText(raw, 'id');
    const lbl = optionalText(raw, 'lbl');
    const meta = readMeta(raw['meta']);
    const members = item.members;
    const nodes: OboGraphsNode[] = [];
    for (const [index, child] of unitItems(memberOf(members, 'nodes'), 'nodes').entries()) {
      try {
        nodes.push(readNode(plainValue(child), child.start, child.end));
      } catch (error) {
        refusals.push(
          refusalOf(`obo-graphs: graph ${ordinal} node ${index + 1}: ${(error as Error).message}`),
        );
      }
    }
    const edges: OboGraphsEdge[] = [];
    for (const [index, child] of unitItems(memberOf(members, 'edges'), 'edges').entries()) {
      try {
        edges.push(readEdge(plainValue(child), child.start, child.end));
      } catch (error) {
        refusals.push(
          refusalOf(`obo-graphs: graph ${ordinal} edge ${index + 1}: ${(error as Error).message}`),
        );
      }
    }
    return {
      ...(id === undefined ? {} : { id }),
      ...(lbl === undefined ? {} : { lbl }),
      ...(meta === undefined ? {} : { meta }),
      nodes,
      edges,
      start: item.start,
      end: item.end,
    };
  } catch (error) {
    refusals.push(refusalOf(`obo-graphs: graph ${ordinal}: ${(error as Error).message}`));
    return undefined;
  }
}

/**
 * Read one OBO Graphs document from a positioned JSON or YAML tree.
 *
 * Throws {@link DerivedInputError} when the document root is not an object or `graphs` is not an
 * array; every other defect is returned as a refusal beside the graphs that did read.
 */
export function readOboGraphs(root: JsonNode): OboGraphsDocument {
  if (root.kind !== 'object')
    throw new DerivedInputError('obo-graphs: the document must be an object');
  const graphsNode = memberOf(root.members, 'graphs');
  if (graphsNode === undefined || graphsNode.kind !== 'array') {
    throw new DerivedInputError('obo-graphs: "graphs" must be an array');
  }
  const refusals: Refusal[] = [];
  const graphs: OboGraphsGraph[] = [];
  for (const [index, item] of graphsNode.items.entries()) {
    const graph = readGraph(item, index + 1, refusals);
    if (graph !== undefined) graphs.push(graph);
  }
  return { graphs, refusals };
}
