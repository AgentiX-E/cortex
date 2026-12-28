/**
 * R2RML mapping reader: projects positioned Turtle triples into the TriplesMaps an R2RML mapping
 * document declares.
 *
 * ## What a mapping document carries as knowledge
 *
 * R2RML mappings are themselves RDF graphs: each TriplesMap names a logical table (`rr:tableName`
 * or `rr:sqlQuery` with an optional `rr:sqlVersion`), a subject map (a TermMap that may also state
 * `rr:class` values and graph maps) and zero or more predicate-object maps. A TermMap is exactly
 * one of `rr:constant` (an IRI or literal), `rr:column` or `rr:template`, with optional
 * `rr:termType` (`rr:IRI`/`rr:BlankNode`/`rr:Literal`), `rr:language`, `rr:datatype` and
 * `rr:inverseExpression`. A predicate-object map binds predicates (`rr:predicate` or
 * `rr:predicateMap`) to objects (`rr:object`, an `rr:objectMap` TermMap, or a referencing object
 * map with `rr:parentTriplesMap` and `rr:joinCondition` pairs) and optional graph maps
 * (`rr:graph` or `rr:graphMap`).
 *
 * The reader turns each of those into a typed value whose key order is fixed, so the adapter can
 * serialise nested structures as compact JSON labels and an independent projection can compare
 * them exactly. Lists are deduplicated and sorted by their canonical JSON text, because RDF
 * statements carry no order and two equivalent mappings written in different statement orders
 * must project to the same chunk.
 *
 * ## Refusals
 *
 * A statement that contradicts the mapping grammar (a TriplesMap without a logical table or a
 * subject map, a logical table with neither table name nor SQL query, a TermMap with zero or two
 * sources, a blank constant, a non-IRI predicate or graph, an unknown term type, an incomplete
 * join condition) is reported by message and that TriplesMap is skipped; the other maps in the
 * document still decode. The reader projects the mapping, it does not execute it.
 */

import type { ParsedTriple, Term } from './turtle.js';
import { triplesBySubject } from './turtle.js';

const RR = 'http://www.w3.org/ns/r2rml#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const TERM_TYPES: ReadonlySet<string> = new Set(['IRI', 'BlankNode', 'Literal']);
const SQL_VERSIONS: ReadonlySet<string> = new Set([`${RR}SQL2008`]);
/** A well-formed BCP 47 primary subtag plus optional subtags (R2RML §rr:language). */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

/** How a term map derives its value: a constant IRI, a constant literal, a column or a template. */
export type R2rmlTermMapKind = 'constant-iri' | 'constant-literal' | 'column' | 'template';

/** One term map: its source (`kind`/`value`) and the optional R2RML modifiers. */
export type R2rmlTermMap = {
  readonly kind: R2rmlTermMapKind;
  readonly value: string;
  readonly termType?: 'IRI' | 'BlankNode' | 'Literal';
  readonly language?: string;
  readonly datatype?: string;
  readonly inverseExpression?: string;
};

/** One `rr:joinCondition`: the child column and the parent column it equals. */
export type R2rmlJoin = {
  readonly child: string;
  readonly parent: string;
};

/** A referencing object map: the parent TriplesMap and its join conditions. */
export type R2rmlReference = {
  readonly ref: string;
  readonly joins: readonly R2rmlJoin[];
};

/** What a predicate-object map binds as an object: a term map or a referencing object map. */
export type R2rmlBinding = R2rmlTermMap | R2rmlReference;

/** One predicate-object map: its predicates, objects and graph maps (each sorted and deduped). */
export type R2rmlPredicateObjectMap = {
  readonly predicates: readonly R2rmlTermMap[];
  readonly objects: readonly R2rmlBinding[];
  readonly graphs: readonly R2rmlTermMap[];
};

/** The logical table of a TriplesMap: a physical table name or a SQL query with its version. */
export type R2rmlLogicalTable =
  | { readonly kind: 'tableName'; readonly value: string }
  | { readonly kind: 'sqlQuery'; readonly value: string; readonly sqlVersion?: string };

/** One TriplesMap with the span of the statements that described it. */
export type R2rmlTriplesMap = {
  readonly id: string;
  readonly logicalTable: R2rmlLogicalTable;
  readonly subject: R2rmlTermMap;
  readonly classes: readonly string[];
  readonly graphs: readonly R2rmlTermMap[];
  readonly predicateObjectMaps: readonly R2rmlPredicateObjectMap[];
  readonly start: number;
  readonly end: number;
};

/** What `readR2rml` found: the maps in document order, the statements it refused and the base IRI. */
export type R2rmlMapping = {
  readonly triplesMaps: readonly R2rmlTriplesMap[];
  readonly failures: readonly string[];
  readonly base: string | undefined;
};

type Index = ReadonlyMap<string, readonly ParsedTriple[]>;

/** A grammar violation inside one TriplesMap; caught per map by `readR2rml`. */
class R2rmlFailure extends Error {}

function fail(message: string): never {
  throw new R2rmlFailure(message);
}

function compareText(a: string, b: string): number {
  return (a > b ? 1 : 0) - (a < b ? 1 : 0);
}

/** Distinct items ordered by their canonical JSON text. */
function sortedUnique<T>(items: readonly T[]): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) byKey.set(JSON.stringify(item), item);
  return [...byKey.entries()].sort((a, b) => compareText(a[0], b[0])).map((entry) => entry[1]);
}

function statementsOf(index: Index, node: string): readonly ParsedTriple[] {
  return index.get(node) ?? [];
}

function firstObject(statements: readonly ParsedTriple[], predicate: string): Term | undefined {
  return statements.find((triple) => triple.predicate.text === predicate)?.object;
}

/** A constant IRI term map for `term`, refusing anything that is not an IRI. */
function constantIri(term: Term, where: string): R2rmlTermMap {
  if (term.kind !== 'iri') fail(`${where} must be an IRI, found "${term.text}"`);
  return { kind: 'constant-iri', value: term.text };
}

/** A constant term map for an `rr:object` value: an IRI or a literal. */
function constantTerm(term: Term, where: string): R2rmlTermMap {
  if (term.kind === 'iri') return { kind: 'constant-iri', value: term.text };
  if (term.kind === 'literal') {
    return {
      kind: 'constant-literal',
      value: term.text,
      ...(term.language === undefined ? {} : { language: term.language }),
      ...(term.datatype === undefined ? {} : { datatype: term.datatype }),
    };
  }
  return fail(`${where} cannot be a blank node`);
}

/** One term type local name (`IRI`, `BlankNode` or `Literal`) from an `rr:termType` object. */
function termTypeOf(term: Term, node: string): 'IRI' | 'BlankNode' | 'Literal' {
  const local = term.text.startsWith(RR) ? term.text.slice(RR.length) : term.text;
  if (!TERM_TYPES.has(local)) fail(`term map ${node} states an unknown term type "${term.text}"`);
  return local as 'IRI' | 'BlankNode' | 'Literal';
}

/** Read the TermMap stated on `node` (an inline blank node or a named resource). */
function termMapOf(index: Index, node: string): R2rmlTermMap {
  const statements = statementsOf(index, node);
  const constant = firstObject(statements, `${RR}constant`);
  const column = firstObject(statements, `${RR}column`);
  const template = firstObject(statements, `${RR}template`);
  const present = [constant, column, template].filter((term) => term !== undefined).length;
  if (present === 0) fail(`term map ${node} states no constant, column or template`);
  if (present > 1) fail(`term map ${node} states more than one of constant, column and template`);
  let kind: R2rmlTermMapKind;
  let value: string;
  let language: string | undefined;
  let datatype: string | undefined;
  if (constant !== undefined) {
    const built = constantTerm(constant, `term map ${node}`);
    kind = built.kind;
    value = built.value;
    language = built.language;
    datatype = built.datatype;
  } else {
    kind = column !== undefined ? 'column' : 'template';
    value = (column ?? template)?.text as string;
  }
  const termTypeTerm = firstObject(statements, `${RR}termType`);
  const languageTerm = firstObject(statements, `${RR}language`);
  const datatypeTerm = firstObject(statements, `${RR}datatype`);
  const inverseTerm = firstObject(statements, `${RR}inverseExpression`);
  const languageValue = languageTerm !== undefined ? languageTerm.text : language;
  const datatypeValue = datatypeTerm !== undefined ? datatypeTerm.text : datatype;
  if (languageValue !== undefined && !LANGUAGE_TAG.test(languageValue)) {
    fail(`term map ${node} states an invalid language tag "${languageValue}"`);
  }
  return {
    kind,
    value,
    ...(termTypeTerm === undefined ? {} : { termType: termTypeOf(termTypeTerm, node) }),
    ...(languageValue === undefined ? {} : { language: languageValue }),
    ...(datatypeValue === undefined ? {} : { datatype: datatypeValue }),
    ...(inverseTerm === undefined ? {} : { inverseExpression: inverseTerm.text }),
  };
}

/** Read a term map whose position demands an IRI: a predicate map or a graph map. */
function iriTermMapOf(index: Index, node: string, role: 'graph' | 'predicate'): R2rmlTermMap {
  const map = termMapOf(index, node);
  const stated = map.kind === 'constant-literal' ? 'Literal' : map.termType;
  if (stated !== undefined && stated !== 'IRI') {
    const noun = role === 'graph' ? 'a graph name' : 'a predicate';
    fail(`${role} map ${node} states ${stated}, but ${noun} must be an IRI`);
  }
  return map;
}

/** Read the `rr:graph` and `rr:graphMap` statements on `node` as sorted, deduped term maps. */
function graphMapsOf(index: Index, node: string): R2rmlTermMap[] {
  const maps: R2rmlTermMap[] = [];
  for (const statement of statementsOf(index, node)) {
    if (statement.predicate.text === `${RR}graph`) {
      maps.push(constantIri(statement.object, `graph of ${node}`));
    } else if (statement.predicate.text === `${RR}graphMap`) {
      maps.push(iriTermMapOf(index, statement.object.text, 'graph'));
    }
  }
  return sortedUnique(maps);
}

/** Read one `rr:joinCondition` node: its child and parent column names. */
function joinOf(index: Index, node: string): R2rmlJoin {
  const statements = statementsOf(index, node);
  const child = firstObject(statements, `${RR}child`);
  const parent = firstObject(statements, `${RR}parent`);
  if (child === undefined || parent === undefined) {
    fail(`join condition ${node} needs child and parent columns`);
  }
  return { child: child.text, parent: parent.text };
}

/** Read a referencing object map: its parent TriplesMap and join conditions. */
function referenceOf(
  index: Index,
  node: string,
  statements: readonly ParsedTriple[],
): R2rmlReference {
  const parent = firstObject(statements, `${RR}parentTriplesMap`);
  if (parent === undefined) fail(`reference object map ${node} states no parent triples map`);
  const joins = statements
    .filter((statement) => statement.predicate.text === `${RR}joinCondition`)
    .map((statement) => joinOf(index, statement.object.text));
  return { ref: parent.text, joins: sortedUnique(joins) };
}

/** Read one predicate-object map node. */
function predicateObjectMapOf(index: Index, node: string): R2rmlPredicateObjectMap {
  const statements = statementsOf(index, node);
  const predicates: R2rmlTermMap[] = [];
  const objects: R2rmlBinding[] = [];
  const graphs: R2rmlTermMap[] = [];
  for (const statement of statements) {
    if (statement.predicate.text === `${RR}predicate`) {
      predicates.push(constantIri(statement.object, `predicate of ${node}`));
    } else if (statement.predicate.text === `${RR}predicateMap`) {
      predicates.push(iriTermMapOf(index, statement.object.text, 'predicate'));
    } else if (statement.predicate.text === `${RR}object`) {
      objects.push(constantTerm(statement.object, `object of ${node}`));
    } else if (statement.predicate.text === `${RR}objectMap`) {
      const target = statement.object.text;
      const own = statementsOf(index, target);
      const referencing = own.some((triple) => triple.predicate.text === `${RR}parentTriplesMap`);
      objects.push(referencing ? referenceOf(index, target, own) : termMapOf(index, target));
    } else if (statement.predicate.text === `${RR}graph`) {
      graphs.push(constantIri(statement.object, `graph of ${node}`));
    } else if (statement.predicate.text === `${RR}graphMap`) {
      graphs.push(iriTermMapOf(index, statement.object.text, 'graph'));
    }
  }
  if (predicates.length === 0) fail(`predicate-object map ${node} states no predicate`);
  if (objects.length === 0) fail(`predicate-object map ${node} states no object`);
  return {
    predicates: sortedUnique(predicates),
    objects: sortedUnique(objects),
    graphs: sortedUnique(graphs),
  };
}

/** True when the statements make their subject a TriplesMap. */
function isTriplesMap(statements: readonly ParsedTriple[]): boolean {
  return statements.some(
    (triple) =>
      triple.predicate.text === `${RR}logicalTable` ||
      (triple.predicate.text === RDF_TYPE && triple.object.text === `${RR}TriplesMap`),
  );
}

/** Read one TriplesMap from the statements that describe it. */
function readMap(index: Index, id: string, own: readonly ParsedTriple[]): R2rmlTriplesMap {
  const tableStatements = own.filter((triple) => triple.predicate.text === `${RR}logicalTable`);
  if (tableStatements.length === 0) fail(`triples map ${id} has no logical table`);
  if (tableStatements.length > 1) fail(`triples map ${id} states more than one logical table`);
  const tableStatement = tableStatements[0] as ParsedTriple;
  const tableNode = tableStatement.object.text;
  const logicalStatements = statementsOf(index, tableNode);
  const query = firstObject(logicalStatements, `${RR}sqlQuery`);
  const table = firstObject(logicalStatements, `${RR}tableName`);
  let logicalTable: R2rmlLogicalTable;
  if (query !== undefined) {
    const version = firstObject(logicalStatements, `${RR}sqlVersion`);
    if (version !== undefined) {
      if (version.kind !== 'iri') fail(`triples map ${id} states a non-IRI SQL version`);
      if (version.text.startsWith(RR) && !SQL_VERSIONS.has(version.text)) {
        fail(`triples map ${id} states an unknown SQL version "${version.text}"`);
      }
    }
    logicalTable = {
      kind: 'sqlQuery',
      value: query.text,
      ...(version === undefined ? {} : { sqlVersion: version.text }),
    };
  } else if (table !== undefined) {
    logicalTable = { kind: 'tableName', value: table.text };
  } else {
    return fail(`triples map ${id} has no table name or SQL query`);
  }
  const subjectStatementsOwn = own.filter((triple) => triple.predicate.text === `${RR}subjectMap`);
  if (subjectStatementsOwn.length === 0) fail(`triples map ${id} has no subject map`);
  if (subjectStatementsOwn.length > 1) fail(`triples map ${id} states more than one subject map`);
  const subjectNode = (subjectStatementsOwn[0] as ParsedTriple).object.text;
  const subjectStatements = statementsOf(index, subjectNode);
  const subject = termMapOf(index, subjectNode);
  if (subject.kind === 'constant-literal' || subject.termType === 'Literal') {
    fail(`subject map of ${id} cannot be a literal`);
  }
  const classes = [
    ...new Set(
      subjectStatements
        .filter((triple) => triple.predicate.text === `${RR}class`)
        .map((triple) => {
          if (triple.object.kind !== 'iri') {
            fail(`class of ${id} must be an IRI, found "${triple.object.text}"`);
          }
          return triple.object.text;
        }),
    ),
  ].sort(compareText);
  const maps = own
    .filter((triple) => triple.predicate.text === `${RR}predicateObjectMap`)
    .map((triple) => predicateObjectMapOf(index, triple.object.text));
  const start = Math.min(...own.map((statement) => statement.spanStart));
  const end = Math.max(...own.map((statement) => statement.spanEnd));
  return {
    id,
    logicalTable,
    subject,
    classes,
    graphs: graphMapsOf(index, subjectNode),
    predicateObjectMaps: sortedUnique(maps),
    start,
    end,
  };
}

/**
 * Read the triples of an R2RML mapping document into its TriplesMaps, ordered by the span of the
 * statements that describe each map.
 */
export function readR2rml(triples: readonly ParsedTriple[], base?: string): R2rmlMapping {
  const index = triplesBySubject(triples);
  const triplesMaps: R2rmlTriplesMap[] = [];
  const failures: string[] = [];
  for (const [subject, own] of index) {
    if (!isTriplesMap(own)) continue;
    try {
      triplesMaps.push(readMap(index, subject, own));
    } catch (error) {
      failures.push((error as R2rmlFailure).message);
    }
  }
  triplesMaps.sort((a, b) => a.start - b.start || compareText(a.id, b.id));
  return { triplesMaps, failures, base };
}
