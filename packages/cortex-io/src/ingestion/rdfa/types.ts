/**
 * Shared value types for the RDFa 1.1 reader.
 *
 * RDFa is a set of attributes embedded in a host markup language whose processing model (§7.5 of
 * RDFa Core 1.1) walks the element tree depth-first with an evaluation context, emitting RDF
 * triples as it goes. The pieces that pass between the context, the CURIE resolver and the
 * evaluator are plain values: a term (IRI, blank node or literal), an emitted triple with the
 * source range that stated it, an incomplete triple waiting for its object, and the evaluation
 * context itself.
 */

/** The host languages whose RDFa processing rules this reader applies. */
export type HostLanguage = 'html4' | 'html5' | 'xhtml1' | 'xhtml5' | 'xml' | 'svg';

/** An RDF term as RDFa produces it: an IRI, a labelled blank node, or a literal. */
export type RdfaTerm = {
  readonly kind: 'iri' | 'blank' | 'literal';
  readonly value: string;
  readonly datatype?: string;
  readonly language?: string;
};

/** One emitted triple and the UTF-16 source range of the element that stated it. */
export type RdfaTriple = {
  readonly start: number;
  readonly end: number;
  readonly subject: RdfaTerm;
  readonly predicate: string;
  readonly object: RdfaTerm;
};

/**
 * A predicate whose object is still unknown (`@rel`/`@rev` with no resource on the same element).
 *
 * `forward` completes as `parentSubject predicate newSubject`, `reverse` as
 * `newSubject predicate parentSubject`, and `none` appends the new subject to `list`.
 */
export type IncompleteTriple =
  | { readonly direction: 'none'; readonly list: RdfaTerm[] }
  | { readonly direction: 'forward'; readonly predicate: string }
  | { readonly direction: 'reverse'; readonly predicate: string };

/** The evaluation context §7.2 passes down the element tree. */
export type EvaluationContext = {
  readonly base: string | undefined;
  readonly parentSubject: RdfaTerm;
  readonly parentObject: RdfaTerm | undefined;
  readonly prefixes: ReadonlyMap<string, string>;
  readonly incomplete: readonly IncompleteTriple[];
  readonly listMapping: Map<string, RdfaTerm[]>;
  readonly language: string | undefined;
  readonly terms: ReadonlyMap<string, string>;
  readonly vocab: string | undefined;
  /** Prefix mappings declared in the document (for XML literal namespace preservation). */
  readonly declared: ReadonlyMap<string, string>;
  /** XML namespace declarations in scope (`''` is the default namespace). */
  readonly xmlns: ReadonlyMap<string, string>;
};

/** Construction helpers so evaluator code reads as terms rather than object literals. */
export function iriTerm(value: string): RdfaTerm {
  return { kind: 'iri', value };
}

export function blankTerm(value: string): RdfaTerm {
  return { kind: 'blank', value };
}

export function literalTerm(value: string, datatype?: string, language?: string): RdfaTerm {
  return {
    kind: 'literal',
    value,
    ...(datatype === undefined ? {} : { datatype }),
    ...(language === undefined ? {} : { language }),
  };
}

/** Two terms are the same resource when kind and value agree (datatype/language only on literals). */
export function sameTerm(left: RdfaTerm | undefined, right: RdfaTerm | undefined): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.kind === right.kind &&
    left.value === right.value
  );
}
