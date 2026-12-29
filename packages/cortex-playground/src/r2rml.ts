/**
 * R2RML mapping readings and table-to-graph lifting: the TriplesMaps projected from the `r2rml`
 * decoder's chunk labels, and a materialiser that turns CSV rows into RDF triples through them.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s R2RML adapter writes one `symbol` chunk per TriplesMap whose scalar labels carry
 * `r2rmlElement=triplesMap`, `triplesMapId` and `subjectClass`, and whose nested structures
 * (`logicalTable`, `subject`, `subjectGraphs`, `predicateObjectMaps`) travel as compact JSON with
 * a fixed key order. `r2rmlOf` parses those labels into a typed, deterministic view: the logical
 * table, the subject TermMap, its classes and graph maps, and each predicate-object map's
 * predicates, objects (TermMaps or referencing object maps with join conditions) and graph maps.
 * A chunk without `r2rmlElement` belongs to another format sharing the upload and is counted in
 * `otherChunks`. A malformed or contradictory label throws a named `r2rmlOf` error rather than
 * being dropped silently.
 *
 * ## What the materialiser supports
 *
 * `materializeR2rml` reads rows from in-memory tables (a table name and row objects), resolves
 * each TriplesMap's logical table by name (SQL double quotes stripped), evaluates TermMaps
 * (`constant-iri`, `constant-literal`, `column`, `template`) with the R2RML default term types
 * (IRI for subject/predicate/graph, literal for column/template objects, a constant's own kind),
 * percent-encodes values substituted into IRIs while keeping RFC 3986 unreserved characters,
 * adds `rr:class` triples, renders language-tagged and typed literals, expands the Cartesian
 * product of predicates and objects, skips a row whenever a column it needs is absent, and
 * deduplicates the resulting N-Triples lines. A TriplesMap that needs features this lift does
 * not execute (`rr:sqlQuery`, blank-node term maps, referencing object maps, graph maps) is
 * reported in `skipped` with its reason instead of producing partial output, and a table that was
 * not supplied is reported the same way. The lift does not judge the mapping.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { isAbsoluteIri } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** How a term map derives its value. */
export type R2rmlTermMapKind = 'constant-iri' | 'constant-literal' | 'column' | 'template';

/** One TermMap as the view keeps it. */
export type R2rmlTermMap = {
  readonly kind: R2rmlTermMapKind;
  readonly value: string;
  readonly termType?: 'IRI' | 'BlankNode' | 'Literal';
  readonly language?: string;
  readonly datatype?: string;
  readonly inverseExpression?: string;
};

/** One join condition: the child column equals the parent column. */
export type R2rmlJoin = {
  readonly child: string;
  readonly parent: string;
};

/** A referencing object map: a parent TriplesMap and its join conditions. */
export type R2rmlReference = {
  readonly ref: string;
  readonly joins: readonly R2rmlJoin[];
};

/** What a predicate-object map binds as an object. */
export type R2rmlBinding = R2rmlTermMap | R2rmlReference;

/** One predicate-object map with its predicates, objects and graph maps. */
export type R2rmlPredicateObjectMap = {
  readonly predicates: readonly R2rmlTermMap[];
  readonly objects: readonly R2rmlBinding[];
  readonly graphs: readonly R2rmlTermMap[];
};

/** The logical table a TriplesMap reads. */
export type R2rmlLogicalTable =
  | { readonly kind: 'tableName'; readonly value: string }
  | { readonly kind: 'sqlQuery'; readonly value: string; readonly sqlVersion?: string };

/** One TriplesMap as the portal view keeps it. */
export type R2rmlTriplesMapView = {
  readonly id: string;
  readonly logicalTable: R2rmlLogicalTable;
  readonly subject: R2rmlTermMap;
  readonly classes: readonly string[];
  readonly graphs: readonly R2rmlTermMap[];
  readonly predicateObjectMaps: readonly R2rmlPredicateObjectMap[];
};

/**
 * The projection of one decoded upload: the maps in document order, any foreign chunks and the
 * mapping document's base IRI when the chunks carry one (`r2rmlBase`).
 */
export type R2rmlProjection = {
  readonly triplesMaps: readonly R2rmlTriplesMapView[];
  readonly otherChunks: number;
  readonly base?: string;
};

/** One R2RML upload: the decoder's chunk view, or the refusals that stopped it. */
export type R2rmlReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & R2rmlProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

/** One row table for lifting: the table name and its rows keyed by column name. */
export type R2rmlTable = {
  readonly name: string;
  readonly rows: readonly Readonly<Record<string, string>>[];
};

/** Why one TriplesMap produced no triples in a lift. */
export type R2rmlSkip = {
  readonly triplesMap: string;
  readonly reason: string;
};

/** What a lift produced: N-Triples lines, or the reason the reading could not be lifted. */
export type R2rmlLift =
  | {
      readonly ok: true;
      readonly triples: readonly string[];
      readonly skipped: readonly R2rmlSkip[];
    }
  | { readonly ok: false; readonly reason: string };

const TERM_MAP_KINDS: ReadonlySet<string> = new Set([
  'constant-iri',
  'constant-literal',
  'column',
  'template',
]);
const TERM_TYPES: ReadonlySet<string> = new Set(['IRI', 'BlankNode', 'Literal']);
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const UNRESERVED_IRI = /^[A-Za-z0-9\-._~]$/;

function fail(message: string): never {
  throw new Error(message);
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`r2rmlOf received a malformed ${field}`);
  }
  return value as Record<string, unknown>;
}

function stringOf(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(`r2rmlOf received a malformed ${field}`);
  return value;
}

function optionalStringOf(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return stringOf(value, field);
}

function arrayOf(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(`r2rmlOf received a malformed ${field}`);
  return value;
}

function parseJson(text: string | undefined, field: string): unknown {
  if (text === undefined) fail(`r2rmlOf needs every triples map to carry a ${field}`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail(`r2rmlOf received a malformed ${field}`);
  }
}

function termMapOf(value: unknown, field: string): R2rmlTermMap {
  const record = recordOf(value, field);
  const kind = stringOf(record['kind'], field);
  if (!TERM_MAP_KINDS.has(kind)) fail(`r2rmlOf received an unknown term map kind "${kind}"`);
  const termValue = stringOf(record['value'], field);
  const termType = optionalStringOf(record['termType'], field);
  if (termType !== undefined && !TERM_TYPES.has(termType)) {
    fail(`r2rmlOf received an unknown term type "${termType}"`);
  }
  const language = optionalStringOf(record['language'], field);
  const datatype = optionalStringOf(record['datatype'], field);
  const inverseExpression = optionalStringOf(record['inverseExpression'], field);
  return {
    kind: kind as R2rmlTermMapKind,
    value: termValue,
    ...(termType === undefined ? {} : { termType: termType as 'IRI' | 'BlankNode' | 'Literal' }),
    ...(language === undefined ? {} : { language }),
    ...(datatype === undefined ? {} : { datatype }),
    ...(inverseExpression === undefined ? {} : { inverseExpression }),
  };
}

function logicalTableOf(value: unknown): R2rmlLogicalTable {
  const record = recordOf(value, 'logicalTable');
  const kind = stringOf(record['kind'], 'logicalTable');
  const tableValue = stringOf(record['value'], 'logicalTable');
  if (kind === 'tableName') return { kind: 'tableName', value: tableValue };
  if (kind === 'sqlQuery') {
    const sqlVersion = optionalStringOf(record['sqlVersion'], 'logicalTable');
    return {
      kind: 'sqlQuery',
      value: tableValue,
      ...(sqlVersion === undefined ? {} : { sqlVersion }),
    };
  }
  return fail(`r2rmlOf received an unknown logical table kind "${kind}"`);
}

function referenceOf(value: Record<string, unknown>): R2rmlReference {
  const ref = stringOf(value['ref'], 'predicateObjectMaps');
  const joins = arrayOf(value['joins'], 'predicateObjectMaps').map((entry) => {
    const join = recordOf(entry, 'predicateObjectMaps');
    return {
      child: stringOf(join['child'], 'predicateObjectMaps'),
      parent: stringOf(join['parent'], 'predicateObjectMaps'),
    };
  });
  return { ref, joins };
}

function bindingOf(value: unknown): R2rmlBinding {
  const record = recordOf(value, 'predicateObjectMaps');
  if ('ref' in record) return referenceOf(record);
  return termMapOf(record, 'predicateObjectMaps');
}

function pomOf(value: unknown): R2rmlPredicateObjectMap {
  const record = recordOf(value, 'predicateObjectMaps');
  const predicates = arrayOf(record['predicates'], 'predicateObjectMaps').map((entry) =>
    termMapOf(entry, 'predicateObjectMaps'),
  );
  const objects = arrayOf(record['objects'], 'predicateObjectMaps').map((entry) =>
    bindingOf(entry),
  );
  const graphs = arrayOf(record['graphs'], 'predicateObjectMaps').map((entry) =>
    termMapOf(entry, 'predicateObjectMaps'),
  );
  return { predicates, objects, graphs };
}

/**
 * Project the `r2rml` decoder's chunk labels into the TriplesMaps they describe.
 *
 * A chunk without `r2rmlElement` is counted in `otherChunks`; every TriplesMap chunk must carry
 * a blank-free `triplesMapId` and well-formed JSON for its nested structures, and duplicate ids
 * are refused by name.
 */
export function r2rmlOf(chunks: readonly NormalisedChunk[]): R2rmlProjection {
  const triplesMaps: R2rmlTriplesMapView[] = [];
  const seen = new Set<string>();
  let otherChunks = 0;
  let base: string | undefined;
  let hasBase = false;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['r2rmlElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element !== 'triplesMap') fail(`r2rmlOf received an unknown r2rmlElement "${element}"`);
    const chunkBase = labels['r2rmlBase'];
    if (chunkBase !== undefined) {
      if (hasBase && chunkBase !== base) {
        fail('r2rmlOf received conflicting r2rmlBase labels');
      }
      base = chunkBase;
      hasBase = true;
    }
    const id = labels['triplesMapId'];
    if (id === undefined || id.trim() === '') {
      fail('r2rmlOf needs every triples map to carry a triplesMapId');
    }
    if (seen.has(id)) fail(`r2rmlOf received a duplicate triples map "${id}"`);
    seen.add(id);
    const logicalTable = logicalTableOf(parseJson(labels['logicalTable'], 'logicalTable'));
    const subject = termMapOf(parseJson(labels['subject'], 'subject'), 'subject');
    const classes = (labels['subjectClass'] ?? '').split(', ').filter((entry) => entry !== '');
    const graphsText = labels['subjectGraphs'];
    const graphs =
      graphsText === undefined
        ? []
        : arrayOf(parseJson(graphsText, 'subjectGraphs'), 'subjectGraphs').map((entry) =>
            termMapOf(entry, 'subjectGraphs'),
          );
    const predicateObjectMaps = arrayOf(
      parseJson(labels['predicateObjectMaps'], 'predicateObjectMaps'),
      'predicateObjectMaps',
    ).map((entry) => pomOf(entry));
    triplesMaps.push({
      id,
      logicalTable,
      subject,
      classes,
      graphs,
      predicateObjectMaps,
    });
  }
  return Object.freeze({
    triplesMaps: Object.freeze(triplesMaps),
    otherChunks,
    ...(base === undefined ? {} : { base }),
  });
}

/**
 * Read one R2RML mapping upload through the built-in registry and project its TriplesMaps.
 *
 * A blank file name or a non-byte body is a caller error and throws; a source the registry does
 * not decode as `r2rml` returns `{ok: false, refusals}`.
 */
export async function readR2rml(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<R2rmlReading> {
  const reading = await readStructured('readR2rml', fileName, bytes, 'r2rml', tenant);
  if (!reading.ok) {
    return Object.freeze({ ok: false, fileName, refusals: reading.refusals });
  }
  const projection = r2rmlOf(reading.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: reading.formatId,
    ...projection,
    refusals: reading.refusals,
  });
}

/** One CSV table upload for lifting: the file name without `.csv` names the table. */
export type R2rmlTableUpload = {
  readonly fileName: string;
  readonly bytes: Uint8Array;
};

/** The row tables read from CSV uploads, or the refusals that stopped them. */
export type R2rmlTablesReading =
  | { readonly ok: true; readonly tables: readonly R2rmlTable[] }
  | { readonly ok: false; readonly refusals: readonly UploadRefusal[] };

function tableNameOf(fileName: string): string {
  const base = fileName.slice(fileName.lastIndexOf('/') + 1);
  return base.toLowerCase().endsWith('.csv') ? base.slice(0, -4) : base;
}

/**
 * Read CSV table uploads into row tables for `materializeR2rml`.
 *
 * Each upload decodes through the built-in `csv` decoder; a refused CSV or a file that decodes as
 * another format returns its refusals instead of tables. The file name without its directory and
 * `.csv` suffix names the table the logical tables refer to.
 */
export async function readR2rmlTables(
  uploads: readonly R2rmlTableUpload[],
  tenant?: string,
): Promise<R2rmlTablesReading> {
  const tables: R2rmlTable[] = [];
  for (const upload of uploads) {
    const reading = await readStructured(
      'readR2rmlTables',
      upload.fileName,
      upload.bytes,
      'r2rml',
      tenant,
    );
    if (!reading.ok) return Object.freeze({ ok: false, refusals: reading.refusals });
    if (reading.formatId !== 'csv') {
      return Object.freeze({
        ok: false,
        refusals: Object.freeze([
          {
            reason: 'unsupported-format',
            detail: `table "${upload.fileName}" decoded as ${reading.formatId}, not csv`,
          },
        ]),
      });
    }
    const rows: Readonly<Record<string, string>>[] = [];
    for (const chunk of reading.chunks) {
      if (chunk.kind === 'row') {
        rows.push({ ...(chunk.cells as Readonly<Record<string, string>>) });
      }
    }
    tables.push({ name: tableNameOf(upload.fileName), rows });
  }
  return Object.freeze({ ok: true, tables: Object.freeze(tables) });
}

function unquoteSqlName(name: string): string {
  const trimmed = name.trim();
  return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
    ? trimmed.slice(1, -1)
    : trimmed;
}

function iriSafe(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let out = '';
  for (const byte of bytes) {
    const character = String.fromCharCode(byte);
    if (byte < 0x80 && UNRESERVED_IRI.test(character)) out += character;
    else out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

function escapeLiteral(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

function literalLine(
  value: string,
  language: string | undefined,
  datatype: string | undefined,
): string {
  const escaped = `"${escapeLiteral(value)}"`;
  if (language !== undefined) return `${escaped}@${language}`;
  if (datatype !== undefined) return `${escaped}^^<${datatype}>`;
  return escaped;
}

function termTypeOf(
  termMap: R2rmlTermMap,
  position: 'subject' | 'predicate' | 'object' | 'graph',
): 'IRI' | 'BlankNode' | 'Literal' {
  if (termMap.termType !== undefined) return termMap.termType;
  if (termMap.kind === 'constant-iri') return 'IRI';
  if (termMap.kind === 'constant-literal') return 'Literal';
  return position === 'object' ? 'Literal' : 'IRI';
}

function templateValue(
  template: string,
  row: Readonly<Record<string, string>>,
  asIri: boolean,
): string | undefined {
  let out = '';
  let last = 0;
  for (const match of template.matchAll(/\{([^{}]*)\}/g)) {
    const index = match.index;
    out += template.slice(last, index);
    const cell = row[unquoteSqlName(match[1] as string)];
    if (cell === undefined) return undefined;
    out += asIri ? iriSafe(cell) : cell;
    last = index + match[0].length;
  }
  return out + template.slice(last);
}

function evaluateTerm(
  termMap: R2rmlTermMap,
  row: Readonly<Record<string, string>>,
  position: 'subject' | 'predicate' | 'object' | 'graph',
  base: string | undefined,
): string | undefined {
  const termType = termTypeOf(termMap, position);
  if (termMap.kind === 'constant-iri') return `<${termMap.value}>`;
  if (termMap.kind === 'constant-literal') {
    return literalLine(termMap.value, termMap.language, termMap.datatype);
  }
  const value =
    termMap.kind === 'column'
      ? row[unquoteSqlName(termMap.value)]
      : templateValue(termMap.value, row, termType === 'IRI');
  if (value === undefined) return undefined;
  if (termType === 'IRI') {
    const iri = isAbsoluteIri(value) ? value : base === undefined ? undefined : base + value;
    return iri === undefined ? undefined : `<${iri}>`;
  }
  return literalLine(value, termMap.language, termMap.datatype);
}

function allTermMaps(map: R2rmlTriplesMapView): readonly R2rmlTermMap[] {
  const maps: R2rmlTermMap[] = [map.subject, ...map.graphs];
  for (const pom of map.predicateObjectMaps) {
    maps.push(...pom.predicates, ...pom.graphs);
    for (const binding of pom.objects) {
      if (!('ref' in binding)) maps.push(binding);
    }
  }
  return maps;
}

function allTermEntries(
  map: R2rmlTriplesMapView,
): readonly { term: R2rmlTermMap; position: 'subject' | 'predicate' | 'object' | 'graph' }[] {
  const entries: { term: R2rmlTermMap; position: 'subject' | 'predicate' | 'object' | 'graph' }[] =
    [{ term: map.subject, position: 'subject' }];
  for (const graph of map.graphs) entries.push({ term: graph, position: 'graph' });
  for (const pom of map.predicateObjectMaps) {
    for (const predicate of pom.predicates)
      entries.push({ term: predicate, position: 'predicate' });
    for (const graph of pom.graphs) entries.push({ term: graph, position: 'graph' });
    for (const binding of pom.objects) {
      if (!('ref' in binding)) entries.push({ term: binding, position: 'object' });
    }
  }
  return entries;
}

function needsRelativeBase(map: R2rmlTriplesMapView): boolean {
  return allTermEntries(map).some(
    ({ term, position }) =>
      termTypeOf(term, position) === 'IRI' &&
      (term.kind === 'template' || term.kind === 'column') &&
      !isAbsoluteIri(term.value),
  );
}

function liftBlockerOf(map: R2rmlTriplesMapView, base: string | undefined): string | undefined {
  if (map.graphs.length > 0 || map.predicateObjectMaps.some((pom) => pom.graphs.length > 0)) {
    return 'graph maps are not lifted';
  }
  if (map.predicateObjectMaps.some((pom) => pom.objects.some((entry) => 'ref' in entry))) {
    return 'referencing object maps are not lifted';
  }
  if (allTermMaps(map).some((term) => term.termType === 'BlankNode')) {
    return 'blank-node term maps are not lifted';
  }
  if (base === undefined && needsRelativeBase(map)) {
    return 'a relative IRI term map needs a base IRI';
  }
  return undefined;
}

/**
 * Materialise one decoded R2RML reading over in-memory row tables.
 *
 * Every TriplesMap reads the table its logical table names (SQL double quotes stripped); maps
 * that use features the lift does not execute, or whose table was not supplied, are skipped with
 * a reason. The result is a sorted, deduplicated list of N-Triples lines.
 */
export function materializeR2rml(reading: R2rmlReading, tables: readonly R2rmlTable[]): R2rmlLift {
  if (!reading.ok) return { ok: false, reason: 'the reading did not decode' };
  const triples = new Set<string>();
  const skipped: R2rmlSkip[] = [];
  for (const map of reading.triplesMaps) {
    if (map.logicalTable.kind === 'sqlQuery') {
      skipped.push({ triplesMap: map.id, reason: 'sqlQuery is not lifted' });
      continue;
    }
    const blocker = liftBlockerOf(map, reading.base);
    if (blocker !== undefined) {
      skipped.push({ triplesMap: map.id, reason: blocker });
      continue;
    }
    const tableName = unquoteSqlName(map.logicalTable.value);
    const table = tables.find((entry) => unquoteSqlName(entry.name) === tableName);
    if (table === undefined) {
      skipped.push({
        triplesMap: map.id,
        reason: `no table named "${tableName}" was supplied`,
      });
      continue;
    }
    for (const row of table.rows) {
      const subject = evaluateTerm(map.subject, row, 'subject', reading.base);
      if (subject === undefined) continue;
      for (const className of map.classes) {
        triples.add(`${subject} <${RDF_TYPE}> <${className}> .`);
      }
      for (const pom of map.predicateObjectMaps) {
        const objects = pom.objects.filter((entry): entry is R2rmlTermMap => !('ref' in entry));
        for (const predicateMap of pom.predicates) {
          const predicate = evaluateTerm(predicateMap, row, 'predicate', reading.base);
          if (predicate === undefined) continue;
          for (const objectMap of objects) {
            const object = evaluateTerm(objectMap, row, 'object', reading.base);
            if (object === undefined) continue;
            triples.add(`${subject} ${predicate} ${object} .`);
          }
        }
      }
    }
  }
  return { ok: true, triples: [...triples].sort(), skipped };
}
