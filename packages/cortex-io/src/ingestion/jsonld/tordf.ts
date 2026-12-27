/**
 * JSON-LD 1.1 to RDF: node map generation and quad construction.
 *
 * Expansion produced node objects keyed by `@id`; this step flattens them into a node map per
 * graph, allocates deterministic blank node labels (`_:b0`, `_:b1`, …), turns value objects into
 * properly typed literals (XSD boolean, integer, canonical double, language tag, i18n datatype or
 * compound literal for `@direction`, RFC 8785 canonical JSON for `@json`), desugars `@list` into
 * `rdf:first`/`rdf:rest` chains and emits one quad per statement.
 *
 * Each quad carries the source span of the expanded value that stated it, falling back to the
 * span of the subject node and finally the document root, so the adapter can build an anchored
 * chunk for every triple.
 */

import { isKeyword, isAbsoluteJsonLdIri } from './context.js';
import {
  addValue,
  asArray,
  deepEqualJson,
  fail,
  hasOwn,
  isBlankNodeNode,
  isJsonArray,
  isJsonObject,
  isListObject,
  isSubjectNode,
  isSubjectReference,
  isValueObject,
  type JsonArray,
  type JsonObject,
  type JsonValue,
  type SpanRange,
} from './types.js';

const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDF_TYPE = `${RDF_NS}type`;
const RDF_FIRST = `${RDF_NS}first`;
const RDF_REST = `${RDF_NS}rest`;
const RDF_NIL = `${RDF_NS}nil`;
const RDF_VALUE = `${RDF_NS}value`;
const RDF_LANGUAGE = `${RDF_NS}language`;
const RDF_DIRECTION = `${RDF_NS}direction`;
const RDF_JSON_LITERAL = `${RDF_NS}JSON`;
const RDF_LANGSTRING = `${RDF_NS}langString`;
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const XSD_BOOLEAN = `${XSD}boolean`;
const XSD_DOUBLE = `${XSD}double`;
const XSD_INTEGER = `${XSD}integer`;
const XSD_STRING = `${XSD}string`;

/** The RDF term of a quad's object slot: an IRI, a blank node or a literal. */
export type QuadObject =
  | { readonly kind: 'iri'; readonly value: string }
  | { readonly kind: 'blank'; readonly value: string }
  | {
      readonly kind: 'literal';
      readonly value: string;
      readonly datatype: string;
      readonly language: string | undefined;
    };

/** One RDF quad with the source span that stated it. */
export type RdfQuad = {
  readonly subject: string;
  readonly predicate: string;
  readonly object: QuadObject;
  readonly graph: string | undefined;
  readonly span: SpanRange;
};

/** RDF serialisation switches a host may set through the decode options. */
export type RdfOptions = {
  readonly rdfDirection: 'i18n-datatype' | 'compound-literal' | undefined;
  readonly generalizedRdf: boolean;
};

class IdentifierIssuer {
  private readonly existing = new Map<string, string>();
  private counter = 0;

  constructor(private readonly prefix: string) {}

  getId(old?: string): string {
    if (typeof old === 'string') {
      const known = this.existing.get(old);
      if (known !== undefined) return known;
    }
    const id = `${this.prefix}${this.counter}`;
    this.counter += 1;
    if (typeof old === 'string') this.existing.set(old, id);
    return id;
  }
}

const LANGUAGE_TAG = /^[a-zA-Z]{1,8}(-[a-zA-Z0-9]{1,8})*$/;
const IRI_FORBIDDEN = new Set(['<', '>', '"', '{', '}', '|', '\\', '^', '`']);

/** Whether a string is a well-formed IRI: a scheme and only RFC 3987 characters. */
function isWellFormedIri(value: string): boolean {
  if (!isAbsoluteJsonLdIri(value)) return false;
  let fragments = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f || IRI_FORBIDDEN.has(value.charAt(index))) return false;
    if (value.charAt(index) === '#') {
      fragments += 1;
      if (fragments > 1) return false;
    }
  }
  return true;
}

/** Whether a label may appear as an RDF resource: a well-formed IRI or a blank node label. */
function isResourceLabel(value: string): boolean {
  return value.startsWith('_:') || isWellFormedIri(value);
}

type Tracker = {
  readonly spans: WeakMap<object, SpanRange>;
  readonly nodeSpans: Map<string, SpanRange>;
  readonly rootSpan: SpanRange;
};

type NodeGraphs = Record<string, Record<string, JsonObject>>;

function nodeSpanKey(graph: string, id: string): string {
  return `${graph}\u0000${id}`;
}

function createNodeMap(
  input: JsonValue,
  graphs: NodeGraphs,
  graph: string,
  issuer: IdentifierIssuer,
  tracker: Tracker,
  name?: string,
  list?: JsonArray,
): void {
  if (isJsonArray(input)) {
    for (const node of input) createNodeMap(node, graphs, graph, issuer, tracker, undefined, list);
    return;
  }
  if (!isJsonObject(input)) {
    if (list !== undefined) list.push(input);
    return;
  }
  if (isValueObject(input)) {
    if (hasOwn(input, '@type')) {
      const type = input['@type'];
      if (typeof type === 'string' && type.startsWith('_:')) input['@type'] = issuer.getId(type);
    }
    if (list !== undefined) list.push(input);
    return;
  }
  if (list !== undefined && isListObject(input)) {
    const inner: JsonArray = [];
    createNodeMap(input['@list']!, graphs, graph, issuer, tracker, name, inner);
    list.push({ '@list': inner });
    return;
  }

  if (hasOwn(input, '@type')) {
    for (const type of asArray(input['@type']!)) {
      if (typeof type === 'string' && type.startsWith('_:')) issuer.getId(type);
    }
  }
  let subjectId: string;
  if (name !== undefined) {
    subjectId = name;
  } else if (isBlankNodeNode(input)) {
    subjectId = issuer.getId(typeof input['@id'] === 'string' ? input['@id'] : undefined);
  } else {
    subjectId = input['@id'] as string;
  }
  if (list !== undefined) list.push({ '@id': subjectId });

  const subjects = graphs[graph]!;
  let subject = subjects[subjectId];
  if (subject === undefined) {
    subject = { '@id': subjectId };
    subjects[subjectId] = subject;
  }
  const sourceSpan = tracker.spans.get(input);
  const spanKey = nodeSpanKey(graph, subjectId);
  if (!tracker.nodeSpans.has(spanKey)) {
    tracker.nodeSpans.set(spanKey, sourceSpan ?? tracker.rootSpan);
  }

  for (const property of Object.keys(input).sort()) {
    if (property === '@id') continue;
    if (property === '@reverse') {
      const referenced: JsonObject = { '@id': subjectId };
      if (sourceSpan !== undefined && !tracker.spans.has(referenced)) {
        tracker.spans.set(referenced, sourceSpan);
      }
      const reverseMap = input['@reverse'];
      if (!isJsonObject(reverseMap)) continue;
      for (const reverseProperty of Object.keys(reverseMap)) {
        for (const item of asArray(reverseMap[reverseProperty]!)) {
          if (!isJsonObject(item)) continue;
          let itemName = item['@id'] as string;
          if (isBlankNodeNode(item)) itemName = issuer.getId(itemName);
          createNodeMap(item, graphs, graph, issuer, tracker, itemName);
          const target = subjects[itemName];
          if (target !== undefined) {
            addValue(target, reverseProperty, referenced, {
              propertyIsArray: true,
              allowDuplicate: false,
            });
          }
        }
      }
      continue;
    }
    if (property === '@graph') {
      if (!(subjectId in graphs)) graphs[subjectId] = {};
      createNodeMap(input['@graph']!, graphs, subjectId, issuer, tracker);
      continue;
    }
    if (property === '@included') {
      createNodeMap(input['@included']!, graphs, graph, issuer, tracker);
      continue;
    }
    if (property !== '@type' && isKeyword(property)) {
      if (property === '@index' && hasOwn(subject, '@index')) {
        if (!deepEqualJson(subject['@index']!, input['@index']!)) {
          fail('conflicting indexes', 'two nodes with one @id carry different @index values');
        }
      }
      subject[property] = input[property]!;
      continue;
    }

    let predicate = property;
    const objects = asArray(input[property]!);
    if (predicate.startsWith('_:')) predicate = issuer.getId(predicate);
    if (objects.length === 0) {
      addValue(subject, predicate, [], { propertyIsArray: true });
      continue;
    }
    for (let object of objects) {
      if (predicate === '@type' && typeof object === 'string' && object.startsWith('_:')) {
        object = issuer.getId(object);
      }
      if (isSubjectNode(object) || isSubjectReference(object)) {
        if (hasOwn(object, '@id') && !object['@id']) continue;
        const id = isBlankNodeNode(object)
          ? issuer.getId(typeof object['@id'] === 'string' ? object['@id'] : undefined)
          : (object['@id'] as string);
        const reference: JsonObject = { '@id': id };
        const objectSpan = tracker.spans.get(object);
        if (objectSpan !== undefined && !tracker.spans.has(reference)) {
          tracker.spans.set(reference, objectSpan);
        }
        addValue(subject, predicate, reference, { propertyIsArray: true, allowDuplicate: false });
        createNodeMap(object, graphs, graph, issuer, tracker, id);
      } else if (isValueObject(object)) {
        addValue(subject, predicate, object, { propertyIsArray: true, allowDuplicate: false });
      } else if (isListObject(object)) {
        const inner: JsonArray = [];
        createNodeMap(object['@list']!, graphs, graph, issuer, tracker, subjectId, inner);
        const listObject: JsonObject = { '@list': inner };
        const objectSpan = tracker.spans.get(object);
        if (objectSpan !== undefined) tracker.spans.set(listObject, objectSpan);
        addValue(subject, predicate, listObject, {
          propertyIsArray: true,
          allowDuplicate: false,
        });
      } else {
        createNodeMap(object, graphs, graph, issuer, tracker, subjectId);
        addValue(subject, predicate, object, { propertyIsArray: true, allowDuplicate: false });
      }
    }
  }
}

type GraphContext = {
  readonly quads: RdfQuad[];
  readonly issuer: IdentifierIssuer;
  readonly graphName: string | undefined;
  readonly options: RdfOptions;
  readonly tracker: Tracker;
};

/** RFC 8785 canonical JSON: members sorted by UTF-16 code units, minimal escaping, ES numbers. */
function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (isJsonArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key]!)}`).join(',')}}`;
}

function canonicalDouble(value: number): string {
  return value.toExponential(15).replace(/(\d)0*e\+?/, '$1E');
}

function isDoubleValue(value: number): boolean {
  return value % 1 !== 0 || Math.abs(value) >= 1e21;
}

function compoundLiteral(item: JsonObject, gc: GraphContext, anchor: SpanRange): QuadObject {
  const id = gc.issuer.getId();
  const literal = (value: string): QuadObject => ({
    kind: 'literal',
    value,
    datatype: XSD_STRING,
    language: undefined,
  });
  gc.quads.push({
    subject: id,
    predicate: RDF_VALUE,
    object: literal(String(item['@value'])),
    graph: gc.graphName,
    span: anchor,
  });
  if (hasOwn(item, '@language')) {
    gc.quads.push({
      subject: id,
      predicate: RDF_LANGUAGE,
      object: literal(String(item['@language']).toLowerCase()),
      graph: gc.graphName,
      span: anchor,
    });
  }
  gc.quads.push({
    subject: id,
    predicate: RDF_DIRECTION,
    object: literal(String(item['@direction'])),
    graph: gc.graphName,
    span: anchor,
  });
  return { kind: 'blank', value: id };
}

function listToRdf(items: JsonArray, gc: GraphContext, anchor: SpanRange): QuadObject {
  if (items.length === 0) return { kind: 'iri', value: RDF_NIL };
  let head: string | undefined;
  let current: string | undefined;
  for (let index = 0; index < items.length; index += 1) {
    current = current ?? gc.issuer.getId();
    if (head === undefined) head = current;
    const isLast = index === items.length - 1;
    const next = isLast ? undefined : gc.issuer.getId();
    const object = objectToRdf(items[index]!, gc, anchor);
    if (object !== null) {
      gc.quads.push({
        subject: current,
        predicate: RDF_FIRST,
        object,
        graph: gc.graphName,
        span: anchor,
      });
    }
    gc.quads.push({
      subject: current,
      predicate: RDF_REST,
      object: next === undefined ? { kind: 'iri', value: RDF_NIL } : { kind: 'blank', value: next },
      graph: gc.graphName,
      span: anchor,
    });
    current = next;
  }
  return { kind: 'blank', value: head! };
}

function objectToRdf(item: JsonValue, gc: GraphContext, anchor: SpanRange): QuadObject | null {
  let object: QuadObject;
  if (isValueObject(item)) {
    const raw = item['@value'] as JsonValue;
    const datatype = typeof item['@type'] === 'string' ? item['@type'] : undefined;
    let value = '';
    let resolvedDatatype: string;
    let language: string | undefined;
    if (datatype === '@json') {
      value = canonicalJson(raw);
      resolvedDatatype = RDF_JSON_LITERAL;
    } else if (typeof raw === 'boolean') {
      value = String(raw);
      resolvedDatatype = datatype ?? XSD_BOOLEAN;
    } else if (typeof raw === 'number' && (isDoubleValue(raw) || datatype === XSD_DOUBLE)) {
      value = canonicalDouble(raw);
      resolvedDatatype = datatype ?? XSD_DOUBLE;
    } else if (typeof raw === 'number') {
      value = raw.toFixed(0);
      resolvedDatatype = datatype ?? XSD_INTEGER;
    } else if (hasOwn(item, '@direction') && gc.options.rdfDirection === 'i18n-datatype') {
      const tag = typeof item['@language'] === 'string' ? item['@language'].toLowerCase() : '';
      value = String(raw);
      resolvedDatatype = `https://www.w3.org/ns/i18n#${tag}_${String(item['@direction'])}`;
    } else if (hasOwn(item, '@direction') && gc.options.rdfDirection === 'compound-literal') {
      return compoundLiteral(item, gc, anchor);
    } else if (hasOwn(item, '@language')) {
      const tag = String(item['@language']);
      if (!LANGUAGE_TAG.test(tag)) return null;
      value = String(raw);
      resolvedDatatype = datatype ?? RDF_LANGSTRING;
      language = tag;
    } else {
      value = String(raw);
      resolvedDatatype = datatype ?? XSD_STRING;
    }
    object = { kind: 'literal', value, datatype: resolvedDatatype, language };
  } else if (isListObject(item)) {
    object = listToRdf(asArray(item['@list']!), gc, anchor);
  } else {
    const id = isJsonObject(item) ? item['@id'] : item;
    if (typeof id !== 'string') return null;
    object = id.startsWith('_:') ? { kind: 'blank', value: id } : { kind: 'iri', value: id };
  }
  if (object.kind === 'iri' && !isWellFormedIri(object.value)) return null;
  if (object.kind === 'literal' && !isWellFormedIri(object.datatype)) return null;
  return object;
}

function graphToRdf(gc: GraphContext, graphName: string, graph: Record<string, JsonObject>): void {
  for (const id of Object.keys(graph).sort()) {
    const node = graph[id]!;
    for (let property of Object.keys(node).sort()) {
      const items = asArray(node[property]!);
      if (property === '@type') property = RDF_TYPE;
      else if (isKeyword(property)) continue;
      for (const item of items) {
        if (!isResourceLabel(id)) continue;
        if (!isResourceLabel(property)) continue;
        if (property.startsWith('_:') && !gc.options.generalizedRdf) continue;
        const nodeSpan =
          gc.tracker.nodeSpans.get(nodeSpanKey(graphName, id)) ?? gc.tracker.rootSpan;
        const itemSpan = isJsonObject(item) ? (gc.tracker.spans.get(item) ?? nodeSpan) : nodeSpan;
        const object = objectToRdf(item, gc, itemSpan);
        if (object === null) continue;
        gc.quads.push({
          subject: id,
          predicate: property,
          object,
          graph: graphName === '@default' ? undefined : graphName,
          span: itemSpan,
        });
      }
    }
  }
}

/** Convert an expanded JSON-LD value into quads, each anchored to its source span. */
export function toRdfQuads(
  expanded: JsonValue,
  spans: WeakMap<object, SpanRange>,
  rootSpan: SpanRange,
  options: RdfOptions,
): RdfQuad[] {
  const issuer = new IdentifierIssuer('_:b');
  const graphs: NodeGraphs = { '@default': {} };
  const tracker: Tracker = { spans, nodeSpans: new Map(), rootSpan };
  createNodeMap(expanded, graphs, '@default', issuer, tracker);
  const quads: RdfQuad[] = [];
  for (const graphName of Object.keys(graphs).sort()) {
    if (graphName !== '@default' && !isResourceLabel(graphName)) continue;
    const gc: GraphContext = {
      quads,
      issuer,
      graphName: graphName === '@default' ? undefined : graphName,
      options,
      tracker,
    };
    graphToRdf(gc, graphName, graphs[graphName]!);
  }
  return quads;
}
