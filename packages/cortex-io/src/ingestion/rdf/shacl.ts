/**
 * SHACL shapes reader: projects positioned Turtle triples into the shapes a shapes graph declares.
 *
 * ## What a shapes graph carries as knowledge
 *
 * A SHACL shapes graph is RDF: every subject that states a SHACL predicate (or is typed
 * `sh:NodeShape` / `sh:PropertyShape`) is a shape, and its SHACL statements are the constraints it
 * imposes — targets (`sh:targetClass`, `sh:targetNode`, `sh:targetObjectsOf`,
 * `sh:targetSubjectsOf`), a property shape's `sh:path`, core constraint parameters (`sh:class`,
 * `sh:datatype`, `sh:nodeKind`, `sh:minCount`, `sh:maxCount`, `sh:pattern`, `sh:in`, `sh:node`,
 * `sh:property`, ...) and annotations (`sh:name`, `sh:description`, `sh:message`, `sh:severity`,
 * `sh:deactivated`, `sh:order`, `sh:group`). The reader keeps every SHACL predicate by its local
 * name rather than a fixed list, so an extension constraint (DASH, SHACL-SPARQL, SHACL 1.2) is
 * carried verbatim instead of dropped.
 *
 * ## Values and lists
 *
 * A parameter value is the object's text: an IRI as written, a blank node by its parser label
 * (`_:anon1`, shared with the `turtle` decoder's labels, so cross-references between shapes stay
 * resolvable inside one decode), a literal by its text plus `@language` when tagged. An object
 * that heads an `rdf:first`/`rdf:rest` list — `sh:in ( ex:a ex:b )`, `sh:and ( [ ... ] [ ... ] )`
 * — is written as `( item item )`, so list membership survives the projection.
 *
 * ## Shape kinds
 *
 * `node` when the shape is typed `sh:NodeShape` or neither typed `sh:PropertyShape` nor carrying a
 * `sh:path`; `property` when typed `sh:PropertyShape` or carrying a `sh:path`; `both` when the two
 * readings disagree (a shape typed `sh:NodeShape` that also states a `sh:path`), which is reported
 * rather than silently resolved.
 *
 * The reader does not validate anything: a shapes graph is knowledge on its own, and validation is
 * `cortex-core`'s `validateShapes` over a data graph beside it.
 */

import type { ParsedTriple } from './turtle.js';
import { rdfListItems, triplesBySubject } from './turtle.js';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const SHACL = 'http://www.w3.org/ns/shacl#';
const NODE_SHAPE = `${SHACL}NodeShape`;
const PROPERTY_SHAPE = `${SHACL}PropertyShape`;
const SHAPE_TYPES: ReadonlySet<string> = new Set([NODE_SHAPE, PROPERTY_SHAPE]);

/**
 * SHACL predicates that do not make their subject a shape: the validation-report half
 * (`sh:conforms`, `sh:result`, `sh:focusNode`, `sh:resultPath`, `sh:resultSeverity`,
 * `sh:resultMessage`, `sh:sourceConstraint`, `sh:sourceConstraintComponent`, `sh:sourceShape`,
 * `sh:detail` and `sh:value`) and the SHACL 1.2 `sh:shape` annotation that points a data
 * resource at a shape rather than declaring one. None of them is a shape parameter.
 */
const NON_SHAPE_PREDICATES: ReadonlySet<string> = new Set([
  'conforms',
  'result',
  'detail',
  'focusNode',
  'resultPath',
  'resultSeverity',
  'resultMessage',
  'sourceConstraint',
  'sourceConstraintComponent',
  'sourceShape',
  'value',
  'shape',
]);

/** How a shape reads: a node shape, a property shape, or a shape whose statements say both. */
type ShaclKind = 'node' | 'property' | 'both';

/** One SHACL predicate stated on a shape, by local name, with its formatted values sorted. */
type ShaclParam = {
  readonly name: string;
  readonly values: readonly string[];
};

/** One shape: its identifier (IRI or parser blank-node label), kind, parameters and span. */
export type ShaclShape = {
  readonly id: string;
  readonly kind: ShaclKind;
  readonly params: readonly ShaclParam[];
  readonly start: number;
  readonly end: number;
};

function compareText(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

/**
 * A statement that makes its subject a shape: a shape-level SHACL predicate (anything in the
 * namespace except the non-shape predicates), or the SHACL shape types.
 */
function isShapeStatement(triple: ParsedTriple): boolean {
  const predicate = triple.predicate.text;
  if (predicate === RDF_TYPE) return SHAPE_TYPES.has(triple.object.text);
  return predicate.startsWith(SHACL) && !NON_SHAPE_PREDICATES.has(predicate.slice(SHACL.length));
}

/** Format an object: list expansion for rdf:first heads, `text@language` for tagged literals. */
function formatObject(
  index: ReadonlyMap<string, readonly ParsedTriple[]>,
  triple: ParsedTriple,
): string {
  const object = triple.object;
  if (object.kind === 'literal') {
    return object.language === undefined ? object.text : `${object.text}@${object.language}`;
  }
  if (object.kind === 'blank') {
    const items = rdfListItems(index, object.text);
    if (items !== undefined) {
      return `( ${items.map((cell) => formatObject(index, cell)).join(' ')} )`;
    }
  }
  return object.text;
}

/**
 * Read the triples of a SHACL shapes graph into its shapes, ordered by the span of the first
 * SHACL statement each shape makes. Returns an empty list when the document declares no shape.
 */
export function readShacl(triples: readonly ParsedTriple[]): ShaclShape[] {
  const index = triplesBySubject(triples);
  const shapes: ShaclShape[] = [];
  for (const [subject, own] of index) {
    const statements = own.filter(isShapeStatement);
    if (statements.length === 0) continue;
    const params = new Map<string, Set<string>>();
    const types = new Set<string>();
    let start = (statements[0] as ParsedTriple).spanStart;
    let end = (statements[0] as ParsedTriple).spanEnd;
    for (const statement of statements) {
      if (statement.spanStart < start) start = statement.spanStart;
      if (statement.spanEnd > end) end = statement.spanEnd;
      if (statement.predicate.text === RDF_TYPE) {
        types.add(statement.object.text);
        continue;
      }
      const name = statement.predicate.text.slice(SHACL.length);
      const formatted = formatObject(index, statement);
      const values = params.get(name);
      if (values === undefined) params.set(name, new Set([formatted]));
      else values.add(formatted);
    }
    const explicitNode = types.has(NODE_SHAPE);
    const explicitProperty = types.has(PROPERTY_SHAPE);
    const hasPath = params.has('path');
    const node = explicitNode || (!explicitProperty && !hasPath);
    const property = explicitProperty || hasPath;
    const kind: ShaclKind = node && property ? 'both' : node ? 'node' : 'property';
    const sorted: ShaclParam[] = [...params.entries()]
      .map(([name, values]) => ({ name, values: [...values].sort(compareText) }))
      .sort((a, b) => compareText(a.name, b.name));
    shapes.push({ id: subject, kind, params: sorted, start, end });
  }
  return shapes.sort((a, b) => a.start - b.start);
}
