/**
 * The shared RDF 1.2 term spelling: labels for triple terms and directional literals, and the
 * language-tag reader both RDF scanners use.
 *
 * ## Why one module for two readers
 *
 * `turtle.ts` and `adapters/structured/rdf.ts` keep separate scanners on purpose (see each file's
 * header), but they must agree on what a triple term and a directional language tag become in the
 * chunk labels a host reads. Two copies of the JSON shape would drift the first time one of them
 * gained a field, and a label stream that spells the same term two ways cannot be compared.
 *
 * ## The label shape
 *
 * `tripleLabelJson` returns a plain object with only the fields a term carries: `kind` and `text`
 * always, `datatype`, `language` and `direction` when present, and `triple` (subject, predicate,
 * object, each labelled the same way) for a triple term. `text` is the lexical form for a literal,
 * the IRI for an IRI and the `_:label` for a blank node; a triple term's `text` is its canonical
 * `<<( s p o )>>` spelling from `formatTermText`. Hosts receive it as JSON in the
 * `objectTriple` label of a chunk whose object is a triple term.
 */

/** One labelled term, as it crosses the decoder boundary inside `objectTriple`. */
export type RdfTermLabel = {
  readonly kind: 'iri' | 'blank' | 'literal' | 'triple';
  readonly text: string;
  readonly datatype?: string;
  readonly language?: string;
  readonly direction?: 'ltr' | 'rtl';
  readonly triple?: RdfTripleLabel;
};

/** The three positions of a triple term; a predicate is a plain IRI term. */
export type RdfTripleLabel = {
  readonly subject: RdfTermLabel;
  readonly predicate: RdfTermLabel;
  readonly object: RdfTermLabel;
};

/** Copy a term into its JSON-safe label shape, keeping field order stable for comparisons. */
function termLabelOf(term: RdfTermLabel): RdfTermLabel {
  return {
    kind: term.kind,
    text: term.text,
    ...(term.datatype === undefined ? {} : { datatype: term.datatype }),
    ...(term.language === undefined ? {} : { language: term.language }),
    ...(term.direction === undefined ? {} : { direction: term.direction }),
    ...(term.triple === undefined ? {} : { triple: tripleLabelOf(term.triple) }),
  };
}

/** Label the three positions of a triple term. */
function tripleLabelOf(triple: RdfTripleLabel): RdfTripleLabel {
  return {
    subject: termLabelOf(triple.subject),
    predicate: termLabelOf(triple.predicate),
    object: termLabelOf(triple.object),
  };
}

/** The JSON text a chunk's `objectTriple` label carries for a triple-term object. */
export function tripleLabelJson(triple: RdfTripleLabel): string {
  return JSON.stringify(tripleLabelOf(triple));
}

/**
 * The canonical `<<( s p o )>>` spelling of a triple term. Nested triple terms keep the same
 * shape; literals carry their tag, direction or datatype so two different terms never print alike.
 */
export function formatTermText(term: RdfTermLabel): string {
  if (term.kind === 'iri') return `<${term.text}>`;
  if (term.kind === 'blank') return term.text;
  if (term.kind === 'triple') {
    const triple = term.triple as RdfTripleLabel;
    return `<<( ${formatTermText(triple.subject)} ${formatTermText(triple.predicate)} ${formatTermText(triple.object)} )>>`;
  }
  const tagged =
    term.language === undefined
      ? ''
      : `@${term.language}${term.direction === undefined ? '' : `--${term.direction}`}`;
  const typed =
    term.language !== undefined || term.datatype === undefined ? '' : `^^<${term.datatype}>`;
  return `"${term.text}"${tagged}${typed}`;
}

/**
 * Split and validate the part of a language-tagged literal after `@`: `tag` optionally followed
 * by `--ltr` or `--rtl`. Returns `undefined` for anything the RDF 1.2 grammar rejects: an empty
 * tag, a subtag longer than eight characters, a direction other than the two lower-case values,
 * or trailing characters.
 */
export function readLanguageTag(
  raw: string,
): { readonly language: string; readonly direction?: 'ltr' | 'rtl' } | undefined {
  if (raw.length === 0) return undefined;
  let tagPart = raw;
  let direction: 'ltr' | 'rtl' | undefined;
  const separator = raw.indexOf('--');
  if (separator !== -1) {
    tagPart = raw.slice(0, separator);
    const directionPart = raw.slice(separator + 2);
    if (directionPart !== 'ltr' && directionPart !== 'rtl') return undefined;
    direction = directionPart;
  }
  const subtags = tagPart.split('-');
  for (const subtag of subtags) {
    if (subtag.length === 0 || subtag.length > 8) return undefined;
    if (!/^[A-Za-z0-9]+$/.test(subtag)) return undefined;
  }
  if (!/^[A-Za-z]+$/.test(subtags[0] as string)) return undefined;
  return direction === undefined ? { language: tagPart } : { language: tagPart, direction };
}
