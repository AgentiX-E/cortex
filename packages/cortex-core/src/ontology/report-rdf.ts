/**
 * Serialising a validation report back into RDF.
 *
 * ## Why the kernel owns this direction
 *
 * A `ValidationReport` is a value the kernel produced; its RDF spelling is fixed by the SHACL
 * specification and is what every other SHACL tool reads (`sh:ValidationReport`, `sh:result`,
 * `sh:focusNode`, ...). Writing that spelling next to `validateShapes` keeps one definition of
 * what a report term means: `sh:resultPath` is written from the same `renderPath` string the
 * validator reports, `sh:resultSeverity` from the same `readSeverity` vocabulary, and
 * `sh:sourceShape` from the same term-key string the report carries. A serialiser in another
 * package would be a second interpretation of the report and the two could drift apart.
 *
 * ## Deterministic blank nodes and ordering
 *
 * Every blank node is content-addressed through `blankFrom` over the report index and the result's
 * fields, so the same report serialises to the same graph on every run, and two results that
 * differ only in position still get distinct nodes. Quads leave through `canonicalQuads`, the one
 * total order this layer uses, so a caller comparing two serialisations compares values rather
 * than insertion order.
 *
 * ## What is written and what is not
 *
 * `sh:conforms`, `sh:conformanceDisallows` and one `sh:result` per result with its focus node,
 * optional path and value, severity, constraint component, source shape, optional message and the
 * annotation properties `sh:resultAnnotation` copied onto it (SHACL-AF §4 names exactly this
 * injection as part of the result node). The focus census is not part of the SHACL report
 * vocabulary and is not written: it is a portal reading, not a constraint result.
 */

import type { PropertyPath } from './paths.js';
import { WELL_KNOWN_SEVERITIES, type ShapeSeverity, type ValidationReport } from './shapes.js';
import {
  RDF,
  SH,
  XSD,
  blankFrom,
  blankNode,
  canonicalQuads,
  iri,
  literal,
  termKey,
  type BlankNode,
  type Iri,
  type Quad,
  type Term,
} from './terms.js';

const RDF_TYPE = `${RDF}type`;
const RDF_FIRST = `${RDF}first`;
const RDF_REST = `${RDF}rest`;
const RDF_NIL = `${RDF}nil`;

/** One token of a rendered property path: a parenthesis or a whitespace-delimited word. */
type PathToken =
  | { readonly kind: 'open' }
  | { readonly kind: 'close' }
  | { readonly kind: 'word'; readonly text: string };

type PathState = { readonly tokens: readonly PathToken[]; index: number };

function invalidPath(source: string): never {
  throw new Error(`reportQuads: resultPath "${source}" is not a rendered property path`);
}

/** Split a rendered path into parentheses and words; `renderPath` never emits any other character. */
function tokenizePath(text: string): readonly PathToken[] {
  const tokens: PathToken[] = [];
  let word = '';
  const flush = (): void => {
    if (word !== '') {
      tokens.push({ kind: 'word', text: word });
      word = '';
    }
  };
  for (const char of text) {
    if (char === '(') {
      flush();
      tokens.push({ kind: 'open' });
    } else if (char === ')') {
      flush();
      tokens.push({ kind: 'close' });
    } else if (char.trim() === '') {
      flush();
    } else {
      word += char;
    }
  }
  flush();
  return tokens;
}

function expectClose(state: PathState, source: string): void {
  const token = state.tokens[state.index];
  if (token === undefined || token.kind !== 'close') invalidPath(source);
  state.index += 1;
}

function parsePathAt(state: PathState, source: string): PropertyPath {
  const token = state.tokens[state.index];
  if (token === undefined || token.kind === 'close') invalidPath(source);
  state.index += 1;
  if (token.kind === 'word') return { kind: 'predicate', iri: token.text };
  const opToken = state.tokens[state.index];
  if (opToken === undefined || opToken.kind !== 'word') invalidPath(source);
  state.index += 1;
  const op = opToken.text;
  if (op === 'inverse' || op === 'zeroOrMore' || op === 'oneOrMore' || op === 'zeroOrOne') {
    const inner = parsePathAt(state, source);
    expectClose(state, source);
    return { kind: op, path: inner };
  }
  if (op === 'sequence' || op === 'alternative') {
    const paths: PropertyPath[] = [];
    for (;;) {
      const next = state.tokens[state.index];
      if (next === undefined) invalidPath(source);
      if (next.kind === 'close') {
        state.index += 1;
        break;
      }
      paths.push(parsePathAt(state, source));
    }
    if (paths.length === 0) invalidPath(source);
    return { kind: op, paths };
  }
  return invalidPath(source);
}

/** Parse the string `renderPath` produced back into the value it rendered. */
function parseRenderedPath(text: string): PropertyPath {
  const state: PathState = { tokens: tokenizePath(text), index: 0 };
  const path = parsePathAt(state, text);
  if (state.index !== state.tokens.length) invalidPath(text);
  return path;
}

/** A blank node with the path form's IRI on `predicate`, plus the inner path's own quads. */
function formPath(
  kind: 'inverse' | 'zeroOrMore' | 'oneOrMore' | 'zeroOrOne',
  inner: PropertyPath,
  tag: string,
  out: Quad[],
): Term {
  const node = blankFrom('shacl-path-form', kind, tag);
  const value = pathQuads(inner, `${tag}.in`, out);
  out.push({ s: node, p: iri(`${SH}${kind}Path`), o: value });
  return node;
}

/** An `rdf:List` of paths, one blank cell per member, ending at `rdf:nil`. */
function pathList(paths: readonly PropertyPath[], tag: string, out: Quad[]): Term {
  let rest: Term = iri(RDF_NIL);
  for (let index = paths.length - 1; index >= 0; index -= 1) {
    const cell = blankFrom('shacl-path-list', tag, String(index));
    const member = pathQuads(paths[index] as PropertyPath, `${tag}.${String(index)}`, out);
    out.push({ s: cell, p: iri(RDF_FIRST), o: member });
    out.push({ s: cell, p: iri(RDF_REST), o: rest });
    rest = cell;
  }
  return rest;
}

/** Write one path as RDF, appending its quads and returning the term that names it. */
function pathQuads(path: PropertyPath, tag: string, out: Quad[]): Term {
  switch (path.kind) {
    case 'predicate':
      return iri(path.iri);
    case 'inverse':
      return formPath('inverse', path.path, tag, out);
    case 'zeroOrMore':
      return formPath('zeroOrMore', path.path, tag, out);
    case 'oneOrMore':
      return formPath('oneOrMore', path.path, tag, out);
    case 'zeroOrOne':
      return formPath('zeroOrOne', path.path, tag, out);
    case 'sequence':
      return pathList(path.paths, tag, out);
    case 'alternative': {
      const node = blankFrom('shacl-path-alternative', tag);
      const list = pathList(path.paths, `${tag}.alt`, out);
      out.push({ s: node, p: iri(`${SH}alternativePath`), o: list });
      return node;
    }
  }
}

/** The IRI of a severity: a well-known local name in the SHACL namespace, or the custom IRI. */
function severityTerm(severity: ShapeSeverity): Iri {
  return (WELL_KNOWN_SEVERITIES as readonly string[]).includes(severity)
    ? iri(`${SH}${severity}`)
    : iri(severity);
}

/**
 * The RDF term a `sh:sourceShape` carries, from the term key the report stores.
 *
 * A shape id in this layer is a `termKey`: `I<iri>` for an IRI, `B_:label` for a blank node. Any
 * other string cannot name a shape and is refused by name rather than turned into an IRI.
 */
function sourceShapeTerm(key: string): Term {
  if (key.startsWith('B_:')) return blankNode(key.slice(3));
  if (key.startsWith('I<') && key.endsWith('>')) return iri(key.slice(2, -1));
  throw new Error(`reportQuads needs a shape term key, got "${key}"`);
}

function quad(s: Term, p: string, o: Term): Quad {
  return { s, p: iri(p), o };
}

/**
 * Serialise a validation report as the SHACL report graph.
 *
 * The graph holds one `sh:ValidationReport` node with `sh:conforms`, any `sh:conformanceDisallows`
 * severities and one `sh:result` per result; each result carries every field the report holds and
 * a composite `sh:resultPath` is written as the SHACL path form `readPath` reads back.
 */
export function reportQuads(report: ValidationReport): readonly Quad[] {
  const resultNodes: BlankNode[] = report.results.map((result, index) =>
    blankFrom(
      'shacl-result',
      String(index),
      result.sourceShape,
      result.sourceConstraintComponent,
      result.severity,
      termKey(result.focusNode),
      result.resultPath ?? '',
      result.value === undefined ? '' : termKey(result.value),
      result.message ?? '',
      ...(result.annotations ?? []).map(
        (annotation) => `${annotation.property}=${termKey(annotation.value)}`,
      ),
    ),
  );
  const reportNode = blankFrom(
    'shacl-report',
    report.conforms ? 'conforms' : 'violations',
    String(report.results.length),
    ...resultNodes.map((node) => node.label),
  );
  const quads: Quad[] = [
    quad(reportNode, RDF_TYPE, iri(`${SH}ValidationReport`)),
    quad(reportNode, `${SH}conforms`, literal(report.conforms ? 'true' : 'false', `${XSD}boolean`)),
  ];
  for (const severity of report.conformanceDisallows ?? []) {
    quads.push(quad(reportNode, `${SH}conformanceDisallows`, severityTerm(severity)));
  }
  report.results.forEach((result, index) => {
    const node = resultNodes[index] as BlankNode;
    quads.push(quad(reportNode, `${SH}result`, node));
    quads.push(quad(node, RDF_TYPE, iri(`${SH}ValidationResult`)));
    quads.push(quad(node, `${SH}focusNode`, result.focusNode));
    if (result.resultPath !== undefined) {
      const path = parseRenderedPath(result.resultPath);
      quads.push(quad(node, `${SH}resultPath`, pathQuads(path, String(index), quads)));
    }
    if (result.value !== undefined) quads.push(quad(node, `${SH}value`, result.value));
    quads.push(quad(node, `${SH}resultSeverity`, severityTerm(result.severity)));
    quads.push(
      quad(
        node,
        `${SH}sourceConstraintComponent`,
        iri(`${SH}${result.sourceConstraintComponent.slice(3)}`),
      ),
    );
    quads.push(quad(node, `${SH}sourceShape`, sourceShapeTerm(result.sourceShape)));
    if (result.message !== undefined) {
      quads.push(quad(node, `${SH}resultMessage`, literal(result.message)));
    }
    for (const annotation of result.annotations ?? []) {
      quads.push(quad(node, annotation.property, annotation.value));
    }
  });
  return canonicalQuads(quads);
}
