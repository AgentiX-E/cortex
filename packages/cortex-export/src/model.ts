/**
 * The value contract of `cortex-export`.
 *
 * Export is the other half of ingestion: ingestion turns bytes into spans and frames, the ontology
 * layer judges them as `Term`/`Quad` values, and this package turns those values back into text
 * another tool can read. Every input is a plain value and every renderer is a total function from
 * values to strings — no clock, no I/O, no model — so an exporter can be asserted on its exact
 * bytes and a negotiator can be asserted without a server.
 *
 * ## Why one discriminated input instead of one function per syntax
 *
 * The portal and the CLI both need to pick a format at request time (content negotiation) and then
 * hand the chosen format the one input they hold. A discriminated union lets `exportKnowledge`
 * refuse a mismatched pair with a named error instead of a cast, and lets `negotiate` filter the
 * catalog by the input kind the caller actually has — which is also how the two CSV formats
 * (tabular rows versus SPARQL results) stay distinguishable when both claim `text/csv`.
 */

import type { Quad, Term } from '@agentix-e/cortex-core/ontology';

/** Every format this package writes, in catalog (and tie-break) order. */
export const EXPORT_FORMATS = [
  'turtle',
  'ntriples',
  'nquads',
  'trig',
  'rdfxml',
  'jsonld',
  'owl-functional',
  'owl-xml',
  'manchester',
  'skos',
  'shacl',
  'sparql-json',
  'sparql-xml',
  'sparql-csv',
  'sparql-tsv',
  'csv',
  'tsv',
  'okf',
  'obo',
  'obo-graphs-json',
  'obo-graphs-yaml',
] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** The shape of the value an exporter reads; negotiation uses it to separate same-mediatype formats. */
export type InputKind = 'graph' | 'table' | 'select' | 'ask' | 'skos' | 'shacl' | 'okf' | 'obo';

/** Prefix name to namespace IRI. A prefix map is a rendering choice, never part of the graph. */
export type PrefixMap = Readonly<Record<string, string>>;

/** A named graph as exporters that can carry graph names read it. */
export type NamedGraph = {
  readonly name: string;
  readonly quads: readonly Quad[];
};

/** RDF quads plus everything a serialisation may need to agree on prefixes and graph names. */
export type GraphInput = {
  readonly kind: 'graph';
  readonly quads: readonly Quad[];
  readonly graphs?: readonly NamedGraph[];
  readonly prefixes?: PrefixMap;
};

/** A rectangular table for `csv` and `tsv`. Every row must have one cell per column. */
export type TableInput = {
  readonly kind: 'table';
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
};

/** One solution of a SELECT result; a missing key is an unbound variable. */
export type SelectRow = Readonly<Record<string, Term | undefined>>;

export type SelectInput = {
  readonly kind: 'select';
  readonly variables: readonly string[];
  readonly rows: readonly SelectRow[];
};

export type AskInput = {
  readonly kind: 'ask';
  readonly boolean: boolean;
};

export type SkosConcept = {
  readonly iri: string;
  readonly prefLabel: string;
  readonly altLabels?: readonly string[];
  readonly notation?: string;
  readonly definition?: string;
  readonly broader?: readonly string[];
  readonly related?: readonly string[];
};

export type SkosInput = {
  readonly kind: 'skos';
  readonly scheme: {
    readonly iri: string;
    readonly title?: string;
    readonly description?: string;
  };
  readonly concepts: readonly SkosConcept[];
  readonly language?: string;
};

export type ShaclNodeKind =
  'IRI' | 'BlankNode' | 'Literal' | 'BlankNodeOrIRI' | 'BlankNodeOrLiteral' | 'IRIOrLiteral';

export type ShaclProperty = {
  readonly path: string;
  readonly name?: string;
  readonly datatype?: string;
  readonly classIri?: string;
  readonly nodeKind?: ShaclNodeKind;
  readonly minCount?: number;
  readonly maxCount?: number;
  readonly pattern?: string;
};

export type ShaclShape = {
  readonly iri: string;
  readonly targetClass?: string;
  readonly targetNode?: string;
  readonly nodeKind?: ShaclNodeKind;
  readonly properties?: readonly ShaclProperty[];
};

export type ShaclInput = {
  readonly kind: 'shacl';
  readonly shapes: readonly ShaclShape[];
};

/** One OKF v0.3 provenance source; `resource` is the one field a source entry requires. */
export type OkfSource = {
  readonly resource: string;
  readonly id?: string;
  readonly title?: string;
  readonly author?: string;
  readonly usageCount?: number;
  readonly lastModified?: string;
};

/** The `usage_window` companion of `sources`: the interval a usage count describes. */
export type OkfUsageWindow = {
  readonly from?: string;
  readonly to?: string;
};

/** The `generated` trust signal: which actor produced the content, and when. */
export type OkfGenerated = {
  readonly by: string;
  readonly at?: string;
};

/** One `verified` event: which actor checked the content, and when. */
export type OkfVerification = {
  readonly by: string;
  readonly at: string;
};

/** OKF v0.3 lifecycle vocabulary: an unknown value is not `stable`. */
export type OkfStatus = 'draft' | 'stable' | 'deprecated';

/** One dated group of the bundle `log.md`; `date` is `YYYY-MM-DD`, entries are Markdown lines. */
export type OkfLogEntry = {
  readonly date: string;
  readonly entries: readonly string[];
};

/** One OKF concept file. `type` is the one field OKF v0.3 requires. */
export type OkfConcept = {
  readonly slug: string;
  readonly type: string;
  readonly title?: string;
  readonly description?: string;
  readonly resource?: string;
  readonly tags?: readonly string[];
  readonly sources?: readonly OkfSource[];
  readonly usageWindow?: OkfUsageWindow;
  readonly generated?: OkfGenerated;
  readonly verified?: readonly OkfVerification[];
  readonly status?: OkfStatus;
  readonly supersededBy?: string;
  readonly staleAfter?: string;
  readonly body: string;
};

export type OkfInput = {
  readonly kind: 'okf';
  readonly bundle: {
    readonly title?: string;
    readonly description?: string;
    readonly license?: string;
    readonly concepts: readonly OkfConcept[];
    /** Dated entries for a bundle-root `log.md`; omitted when absent. */
    readonly log?: readonly OkfLogEntry[];
  };
};

export type OboTerm = {
  readonly id: string;
  readonly name: string;
  readonly namespace?: string;
  readonly definition?: string;
  readonly synonyms?: readonly string[];
  readonly isA?: readonly string[];
  readonly relationships?: readonly { readonly type: string; readonly target: string }[];
  readonly obsolete?: boolean;
};

export type OboTypedef = {
  readonly id: string;
  readonly name?: string;
  readonly obsolete?: boolean;
};

export type OboInput = {
  readonly kind: 'obo';
  readonly document: {
    readonly ontology: string;
    readonly dataVersion?: string;
    readonly terms: readonly OboTerm[];
    readonly typedefs?: readonly OboTypedef[];
  };
};

export type ExportInput =
  GraphInput | TableInput | SelectInput | AskInput | SkosInput | ShaclInput | OkfInput | OboInput;

/** Options a caller may pass to `exportKnowledge`. */
export type ExportOptions = {
  readonly variant?: string;
  readonly prefixes?: PrefixMap;
};

/** Options after defaults: `variant` is always resolved to one the format lists. */
export type ResolvedOptions = {
  readonly variant: string;
  readonly prefixes?: PrefixMap;
};

export type ExportErrorCode =
  | 'unsupported-format'
  | 'input-mismatch'
  | 'unknown-variant'
  | 'invalid-input'
  | 'unsupported-term';

/**
 * A refusal to produce bytes. Kept as a thrown error with a closed `code` because every branch here
 * ends a request that has no partial output worth returning; the message names the value refused.
 */
export class ExportError extends Error {
  readonly code: ExportErrorCode;

  constructor(code: ExportErrorCode, message: string) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
  }
}

/** What a renderer returns: files keyed by relative path, the entry path, and the entry's text. */
export type RenderedExport = {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  readonly text: string;
};

/** A renderer bound to one format. Metadata lives in the catalog so the two cannot disagree. */
export type Exporter = {
  readonly format: ExportFormat;
  render(input: ExportInput, options: ResolvedOptions): RenderedExport;
};

/** One row of the public format catalog, which is also what `negotiate` reads. */
export type ExportFormatInfo = {
  readonly format: ExportFormat;
  readonly mediaType: string;
  readonly extension: string;
  readonly inputKinds: readonly InputKind[];
  readonly variants: readonly [string, ...string[]];
  readonly description: string;
  /** RFC 6906 profile parameter when one media type carries several profiles (SKOS/SHACL over Turtle). */
  readonly profile?: string;
};

/** One export: the rendered files, the main text, and the metadata that produced them. */
export type ExportArtifact = {
  readonly format: ExportFormat;
  readonly mediaType: string;
  readonly extension: string;
  readonly variant: string;
  readonly entry: string;
  readonly files: Readonly<Record<string, string>>;
  readonly text: string;
};
