/**
 * The SPI contracts `cortex-io` is built on.
 *
 * ## Where the boundary is drawn
 *
 * `cortex-core` judges; this package only *reaches* the judge. Nothing here decides whether a term
 * is licensed, whether a fact is current, or whether a shape is satisfied — those are pure functions
 * in `@agentix-e/cortex-core` and `@agentix-e/cortex-core/ontology`. What sits between a source and
 * those functions is the part every failed pipeline otherwise improvises: decoding a format into
 * frames, rows and spans, binding each one to a physical anchor, and saying why something was
 * refused rather than dropping it.
 *
 * Every type in this file is a value-shaped contract: no clock, no connection, no model. The host
 * injects all three through {@link IngestionPorts}, which is why a decoder can be tested on bytes
 * alone and a registry can be exercised with no I/O at all.
 *
 * ## Why refusals are a first-class type
 *
 * A silently skipped row and a row refused with a reason are different facts. In a corpus where one
 * column went missing, "94 rows" and "96 rows, 2 refused: unclosed-quote at line 37" lead to
 * different repairs — and only the second is a statement a caller can act on. Every exit in this
 * package that does not produce a value produces a {@link Refusal} naming the reason from a closed
 * vocabulary, never `throw` for a data problem.
 */

/** A format's identifier. Built-ins are `csv`, `jsonl`, `markdown`, `transcript`, `tsv`, `html`, `xml`, `eml`, `docx`, `xlsx`, `pdf`, `parquet`, `sql`, `turtle`, `ntriples`, `nquads`, `trig`, `obo`, `obo-graphs`, `rdfxml`, `jsonld`, `rdfa`, `owl-functional`, `owl-xml`, `codegraph`, `agent-trace`, `shacl`, `skos`, `srx`, `srj`, `sparql-csv`, `sparql-tsv`, `r2rml`, `okf`, `rif`, `swrl`, `xtm`, `clif`, `biopax`, `ruleml`, `wikitext` and `dsn`; hosts may add any. */
export type FormatId = string;

/** What an adapter declares it can do, so the orchestrator can choose a path without sniffing it. */
export type Capability =
  | 'streaming'
  | 'span-addressable'
  | 'stable-row-id'
  | 'incremental-cursor'
  | 'bitemporal-columns'
  | 'qualified-names';

/** Where a source lives. The three scope fields are carried through to the anchor, not interpreted here. */
export type SourceRef = {
  readonly uri: string;
  readonly kind?: string;
  readonly tenant: string;
  readonly workspace: string;
  readonly corpus?: string;
  readonly collection?: string;
  readonly cursor?: string;
};

/** What the caller already knows about a source before its bytes are read. */
export type SourceHint = {
  readonly uri?: string;
  readonly formatHint?: string;
  readonly fileName?: string;
};

/** One read of a source: its reference, the bytes, and the connector cursor they came from. */
export type SourceBlob = {
  readonly ref: SourceRef;
  readonly bytes: Uint8Array;
  readonly cursor?: string;
};

/** A half-open range of code points into the decoded text of a source. */
export type Span = {
  readonly start: number;
  readonly end: number;
};

/**
 * The closed vocabulary of reasons a step may decline to produce a value.
 *
 * It is closed on purpose: `refusalReason` is matched exhaustively in tests, and a free-form string
 * would let the same defect arrive under two names and be counted as two.
 */
export type RefusalReason =
  | 'empty'
  | 'no-detector'
  | 'signature-mismatch'
  | 'invalid-entry'
  | 'duplicate-format'
  | 'ambiguous-format'
  | 'unknown-format'
  | 'decode-failed'
  | 'duplicate-chunk-id'
  | 'span-text-mismatch'
  | 'read-failed';

/** A named refusal: which reason, and a detail a caller can print without re-reading the source. */
export type Refusal = {
  readonly reason: RefusalReason;
  readonly detail: string;
};

/** A format probe that either names a format or refuses with a reason. */
export type ProbeResult =
  | {
      readonly ok: true;
      readonly formatId: FormatId;
      readonly version: string;
      readonly encoding: 'utf-8';
      readonly confidence: number;
    }
  | { readonly ok: false; readonly refusal: Refusal };

/** The kinds of physical unit a decoder may emit. Semantic judgement is not one of them. */
export type NormalisedChunkKind = 'block' | 'turn' | 'row' | 'symbol';

/**
 * One decoded unit: a span into the decoded text, the text itself, and optional cells.
 *
 * `text` is always the exact substring the span names, so `span.end - span.start` equals the code
 * point length of `text`. That invariant is what lets a later stage re-read a candidate's evidence
 * and get the bytes it was shown, and `checkSpanText` enforces it at every boundary.
 */
export type NormalisedChunk = {
  readonly id: string;
  readonly kind: NormalisedChunkKind;
  readonly span: Span;
  readonly text: string;
  readonly cells?: Readonly<Record<string, string>>;
  readonly labels?: Readonly<Record<string, string>>;
};

/** What a decoder returns: the units it could read, and a refusal for each unit it could not. */
export type DecodeOutcome = {
  readonly chunks: readonly NormalisedChunk[];
  readonly refusals: readonly Refusal[];
};

/** What the decoder is told about the blob it is reading: the content hash and the graph it lands in. */
export type DecodeContext = {
  readonly sourceHash: string;
  readonly graph: string;
  readonly fileName?: string;
};

/**
 * The physical anchor a chunk is bound to before it is allowed into a bundle.
 *
 * `span` is serialised as `start:end` so an anchor is a plain JSON value that survives a round trip
 * through a ledger, a certificate or a download, which a `Span` object in a nested field does not
 * promise once a store re-orders object keys.
 */
export type PhysicalAnchor = {
  readonly sourceHash: string;
  readonly graph: string;
  readonly file?: string;
  readonly table?: string;
  readonly column?: string;
  readonly span?: string;
};

/** Which cortex-core kernel a category is judged by. */
export type KnowledgeCategory = 'ontology' | 'episodic' | 'semantic' | 'procedural';

/**
 * A declaration of where an adapter's output is judged: which kernel, and which exported functions
 * of that kernel's subpath. The names are checked against nothing here — the binding is a manifest,
 * and the caller that runs the kernel is what makes it true.
 */
export type KernelBinding = {
  readonly category: KnowledgeCategory;
  readonly assembly: 'ontology' | 'knowledge-memory';
  readonly functions: readonly string[];
};

/** Probes a blob and names the format it believes it is, or refuses by name. Pure. */
export interface FormatDetector {
  readonly id: string;
  readonly version: string;
  probe(bytes: Uint8Array, hint: SourceHint): ProbeResult;
}

/** Turns a blob into anchored-able chunks. Never decides semantics; never performs I/O. */
export interface Decoder {
  readonly formatId: FormatId;
  readonly version: string;
  readonly capabilities: readonly Capability[];
  decode(blob: SourceBlob, ctx: DecodeContext): DecodeOutcome;
}

/**
 * The one I/O shape a host may hand the runtime.
 *
 * Built-in adapters never hold a connector: `readSource` on {@link IngestionPorts} is the single
 * read boundary, and a connector is an optional way for a host to page a source rather than a
 * second read path inside this package.
 */
export interface SourceConnector {
  readonly id: string;
  open(ref: SourceRef, cursor?: string): AsyncIterable<SourceBlob>;
}

/** One adapter registration: any subset of the four roles, keyed by the decoder or detector format. */
export type AdapterEntry = {
  readonly detector?: FormatDetector;
  readonly decoder?: Decoder;
  readonly connector?: SourceConnector;
  readonly binding?: KernelBinding;
};

/** A registration the registry accepted, with its parts present in the shape the caller asked for. */
export type ResolvedAdapter = {
  readonly formatId: FormatId;
  readonly version: string;
  readonly detector?: FormatDetector;
  readonly decoder: Decoder;
  readonly connector?: SourceConnector;
  readonly binding?: KernelBinding;
};

/** One row of the registry's capability table. */
export type AdapterCapabilityRow = {
  readonly formatId: FormatId;
  readonly version: string;
  readonly capabilities: readonly Capability[];
  readonly hasDetector: boolean;
  readonly hasConnector: boolean;
  readonly hasBinding: boolean;
};

/** One telemetry event: what happened, to which format, and how many units came out. */
export type TelemetryEvent = {
  readonly kind: 'probe' | 'decode' | 'refusal';
  readonly formatId?: FormatId;
  readonly chunks?: number;
  readonly refusals?: number;
  readonly detail?: string;
};

/** Where a host observes the runtime. Called once per event; failures are the host's to handle. */
export interface TelemetrySink {
  record(event: TelemetryEvent): void;
}

import type { CortexTelemetry } from '@agentix-e/cortex-core/observability';

/** Everything the host injects. `readSource` is the only required I/O; the rest is optional. */
export type IngestionPorts = {
  readonly readSource: (ref: SourceRef) => Promise<Uint8Array>;
  readonly now?: () => string;
  readonly adapters?: AdapterRegistryLike;
  readonly telemetry?: TelemetrySink;
  /**
   * Structured observer (spans, metrics, logs) using the shared `@agentix-e/cortex-core`
   * observability contract. Coexists with the legacy `telemetry` sink: the sink keeps receiving the
   * same three events, the observer additionally receives named spans and refusal counters.
   */
  readonly observer?: CortexTelemetry;
};

/**
 * The registry face the runtime uses.
 *
 * Declared structurally rather than importing the concrete registry type so a host can supply its
 * own implementation (a proxy, a mock, a registry over a remote manifest) and still satisfy
 * `IngestionPorts` — the runtime only ever calls these four methods.
 */
export interface AdapterRegistryLike {
  register(entry: AdapterEntry): RegistryOutcome<AdapterEntry>;
  override(entry: AdapterEntry): RegistryOutcome<AdapterEntry>;
  resolve(formatId: FormatId, version?: string): RegistryOutcome<ResolvedAdapter>;
  detectors(): readonly FormatDetector[];
  capabilities(): readonly AdapterCapabilityRow[];
}

/** The result shape every registry call returns: a value, or the refusal that stopped it. */
export type RegistryOutcome<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal };
