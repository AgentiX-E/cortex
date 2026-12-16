/**
 * Terms, quads, and the one ordering every other module inherits.
 *
 * ## Why this file exists at all
 *
 * An ontology layer can be built on two things: a triple store, or a value. This repository
 * chooses the value, and the reason is not purity for its own sake. A store is a *service*: it owns
 * the clock, the transaction boundary, the iteration order and the failure mode, and every one of
 * those leaks into the answer. `docs/ONTOLOGY-KERNEL.md` records the measurement that made this
 * concrete — the same 5-event projection rebuilt twice through a store produced two signatures
 * because one of them had been written through a second connection. A value cannot do that.
 *
 * So a `Quad` here is a plain structural object, and every function in `src/ontology/` is a total
 * function from values to values. There is no `put`, no `close`, no cursor, and therefore no
 * ontology database to be coupled to, to be absent, or to be mocked in a test.
 *
 * ## The ordering is a contract, not a convenience
 *
 * Every projection, report and closure in this layer is *compared*: against a second run, against a
 * recorded artifact, against a W3C expected report. Comparison is set equality only if the
 * serialisation is canonical, and canonical only if there is one total order. Two traps sit under
 * that requirement and both have already been paid for once in this repository:
 *
 * 1. **`Array.prototype.sort()` compares UTF-16 code units, not code points.** The two orders
 *    disagree above the BMP: `U+FF5E` sorts before `U+1F600` by code unit and after it by code
 *    point. A key set that contains an emoji is ordinary in this product — memory turns are prose —
 *    so the order that a reader sees must be the one the standard defines, not the one the engine
 *    happens to implement. `codePointCompare` is that order, and `codePointCompare` is the only
 *    comparator in the layer.
 * 2. **A tie-break that is not total is a non-determinism.** Two quads can share a subject and a
 *    predicate and differ only in object; two results can share every field. Every comparator here
 *    ends in a comparison that cannot return `0` for distinct values, and `distinct` values are
 *    defined by `quadKey`.
 *
 * ## Blank nodes are content-addressed
 *
 * A blank node whose label is a counter is a blank node whose label depends on insertion order, and
 * the moment two projection paths insert in a different order the two outputs stop being equal
 * while being the same graph. `blankFrom` derives the label from the content that identifies it, so
 * a re-projection of the same value produces the same label and the same bytes. This is the same
 * decision `ingestion`'s content addressing makes, applied one layer down, and it is what lets the
 * W3C "full compliance" comparison treat two reports as equal without a graph-isomorphism engine.
 */

import { sha256Hex } from '../cache/sha256.js';

/** The four namespaces this layer emits. Absolute IRIs, because a prefix map is a rendering. */
export const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
export const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
export const OWL = 'http://www.w3.org/2002/07/owl#';
export const SH = 'http://www.w3.org/ns/shacl#';
export const XSD = 'http://www.w3.org/2001/XMLSchema#';

/** An absolute IRI. `value` is never a prefixed name: a prefix map belongs to a serialisation. */
export type Iri = { readonly kind: 'iri'; readonly value: string };

/**
 * A literal, with its datatype spelled out.
 *
 * The default is `xsd:string` rather than "untyped", because untyped is exactly the state in which
 * two systems disagree about whether `"1"` equals `"1"` — one reads a string, the other reads an
 * integer, and neither is wrong about its own reading. The datatype is carried so that a comparison
 * can be decided rather than argued.
 */
export type Literal = {
  readonly kind: 'literal';
  readonly value: string;
  readonly datatype: string;
  /**
   * The language tag of a `rdf:langString` literal, lower-cased, or absent.
   *
   * Absent rather than `''` for a plain literal, because that is what decides identity: a literal
   * with no tag and one tagged with the empty string are not the same term, and a field that
   * defaults to `''` makes them indistinguishable. It is a separate field rather than part of
   * `value` because two systems that disagree about whether the tag belongs inside the quotes
   * would otherwise produce different `value`s for the same term.
   */
  readonly language?: string;
  /**
   * The base direction of an `rdf:dirLangString` literal (`ltr` or `rtl`), or absent.
   *
   * RDF 1.2 adds directional language-tagged strings; the direction participates in term identity
   * and in `sh:uniqueLang`, where `"A"@ar--ltr` and `"A"@ar--rtl` are different language tags.
   */
  readonly direction?: 'ltr' | 'rtl';
};

/** A blank node. `label` is content-derived for projections; see `blankFrom`. */
export type BlankNode = { readonly kind: 'blank'; readonly label: string };

/**
 * A triple term (RDF 1.2): a subject, an IRI predicate and an object treated as one term.
 *
 * It is a value like any other term, so `termKey` gives it a canonical spelling and it can appear
 * as the object of `rdf:reifies` or as a value node checked against `sh:nodeKind sh:TripleTerm`.
 */
export type TripleTerm = {
  readonly kind: 'triple';
  readonly subject: Term;
  readonly predicate: Iri;
  readonly object: Term;
};

export type Term = Iri | Literal | BlankNode | TripleTerm;

/**
 * A triple in the default graph.
 *
 * Named `Quad` because that is the RDF/JS name a consumer will recognise, and because the graph
 * component is absent by construction: a named-graph store is a store, and this layer has none.
 */
export type Quad = {
  readonly s: Term;
  readonly p: Term;
  readonly o: Term;
};

export function iri(value: string): Iri {
  return { kind: 'iri', value };
}

export function literal(value: string, datatype: string = `${XSD}string`): Literal {
  return { kind: 'literal', value, datatype };
}

/**
 * A language-tagged literal.
 *
 * The tag is lower-cased because `RDF 1.1 Concepts` says language tags are compared
 * case-insensitively; storing the spelling a document happened to use would make `EN` and `en` two
 * terms, and then `sh:uniqueLang` would find two languages where there is one.
 */
export function langLiteral(value: string, language: string): Literal {
  return { kind: 'literal', value, datatype: `${RDF}langString`, language: language.toLowerCase() };
}

/** A directional language-tagged literal (`rdf:dirLangString`, RDF 1.2). */
export function dirLangLiteral(value: string, language: string, direction: 'ltr' | 'rtl'): Literal {
  return {
    kind: 'literal',
    value,
    datatype: `${RDF}dirLangString`,
    language: language.toLowerCase(),
    direction,
  };
}

/** A triple term: three terms as one value. */
export function tripleTerm(subject: Term, predicate: Iri, object: Term): TripleTerm {
  return { kind: 'triple', subject, predicate, object };
}

export function blankNode(label: string): BlankNode {
  return blank(label);
}

function blank(label: string): BlankNode {
  return { kind: 'blank', label };
}

/**
 * The one comparator.
 *
 * Compares by Unicode code point, which is what `[...text]` yields: the iterator walks code points,
 * so a surrogate pair is one element rather than two. `codePointAt(0)` on such an element is the
 * full code point; `charCodeAt` would be the high surrogate and would reintroduce the defect.
 */
export function codePointCompare(a: string, b: string): number {
  const left = Array.from(a, (ch) => ch.codePointAt(0) as number);
  const right = Array.from(b, (ch) => ch.codePointAt(0) as number);
  const shared = Math.min(left.length, right.length);
  for (let at = 0; at < shared; at += 1) {
    const l = left[at] as number;
    const r = right[at] as number;
    if (l !== r) return l < r ? -1 : 1;
  }
  if (left.length === right.length) return 0;
  return left.length < right.length ? -1 : 1;
}

/**
 * The canonical spelling of a term.
 *
 * The leading tag is what makes a term's kind part of its identity: `iri('_:b1')` and `blank('b1')`
 * are different terms, and a key that omitted the tag would make them collide in a `Set` and in a
 * fingerprint.
 */
export function termKey(term: Term): string {
  if (term.kind === 'iri') return `I<${term.value}>`;
  if (term.kind === 'literal') {
    // The tag sits between the text and the datatype rather than replacing it: `rdf:langString` is
    // the datatype of a tagged literal, so dropping it would make `"a"@en` and `"a"` differ only by
    // a field a consumer might not look at. Keeping both makes every difference visible in one key.
    const suffix = term.direction === undefined ? '' : `--${term.direction}`;
    const tag = term.language === undefined ? '' : `@${term.language}${suffix}`;
    return `L"${term.value}"${tag}^^<${term.datatype}>`;
  }
  if (term.kind === 'triple') {
    return `T(<<${termKey(term.subject)} ${termKey(term.predicate)} ${termKey(term.object)}>>)`;
  }
  return `B_:${term.label}`;
}

/** The canonical spelling of a quad: three terms joined by a space, which no term key contains. */
export function quadKey(quad: Quad): string {
  return `${termKey(quad.s)} ${termKey(quad.p)} ${termKey(quad.o)}`;
}

/** A total order over quads. The comparison is on the canonical spelling, so it cannot tie. */
function compareQuads(a: Quad, b: Quad): number {
  return codePointCompare(quadKey(a), quadKey(b));
}

/**
 * Sorted, with duplicates removed.
 *
 * Sorting first and filtering equal neighbours second is deliberate: a `Map` keyed by `quadKey`
 * would also dedupe, but it would return the *first* quad seen for a key, which makes the output a
 * function of input order. Neighbour filtering returns the minimum under `compareQuads`, which is a
 * function of the set.
 */
export function canonicalQuads(quads: readonly Quad[]): readonly Quad[] {
  const sorted = [...quads].sort(compareQuads);
  const out: Quad[] = [];
  let previous: string | null = null;
  for (const quad of sorted) {
    const key = quadKey(quad);
    if (key !== previous) {
      out.push(quad);
      previous = key;
    }
  }
  return out;
}

/**
 * A content-derived blank node label.
 *
 * Eight hex characters of SHA-256 over the joined parts. The truncation is a collision *risk* and
 * is stated rather than hidden: 32 bits over the number of blank nodes an ontology projection emits
 * (tens, not billions) is a birthday collision probability far below the probability that the two
 * runs differ for another reason, and a longer label makes every report unreadable. What matters
 * for correctness is that the label is a function of content, not of a counter.
 */
export function blankFrom(...parts: readonly string[]): BlankNode {
  return blank(sha256Hex(parts.join('\u0000')).slice(0, 8));
}

/** The fingerprint of a quad set: SHA-256 over the canonical lines, newline-joined. */
export function fingerprintQuads(quads: readonly Quad[]): string {
  return sha256Hex(canonicalQuads(quads).map(quadKey).join('\n'));
}
