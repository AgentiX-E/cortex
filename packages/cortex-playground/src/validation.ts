/**
 * SHACL validation readings: one data graph checked against one shapes graph, projected for the
 * portal's report page and its SVG.
 *
 * ## Why the uploads bypass the semantic adapters
 *
 * An upload whose content is a SHACL shapes graph in Turtle is detected as the `shacl` format and
 * decoded into shape chunks, not triples — the format view the `/shapes` page inspects. A
 * validator needs the graph itself: `readShapesGraph` and `validateShapes` in `cortex-core` read
 * quads. The validation page therefore decodes both uploads through the RDF syntax table only
 * (Turtle, TriG, N-Triples, N-Quads, RDF/XML, JSON-LD, RDFa), which produces triple chunks for the
 * transfer layer to fold back into quads, and reports the syntax the upload was decoded as.
 *
 * ## What the reading carries
 *
 * The kernel report verbatim: `conforms`, every `sh:result` sorted by the kernel's own order and
 * projected into a display record (focus node, optional path and value, constraint component,
 * severity, source shape, optional message), and the focus census per shape. `ignored` carries
 * the `sh:` predicates the shapes graph declared that this build does not interpret — a report
 * over the readable part is still a report, and a page that hid the unread list would present it
 * as a complete validation.
 *
 * ## Refusals are named, not guessed
 *
 * An upload the RDF syntax table refuses keeps the ingest reason and names the file; a shapes or
 * data upload that decodes into chunks which are not RDF triples gets `shapes-not-a-graph` or
 * `data-not-a-graph` rather than an empty report. The validation itself cannot refuse: the kernel
 * returns a report for every pair of graphs.
 */

import {
  createRegistry,
  exportKnowledge,
  ingest,
  jsonldAdapter,
  nquadsAdapter,
  ntriplesAdapter,
  rdfaAdapter,
  rdfxmlAdapter,
  trigAdapter,
  turtleAdapter,
} from '@agentix-e/cortex-io';
import type { GraphInput, NormalisedChunk } from '@agentix-e/cortex-io';
import {
  blankFrom,
  codePointCompare,
  iri,
  literal,
  readShapesGraph,
  reportQuads,
  termKey,
  validateShapes,
} from '@agentix-e/cortex-core/ontology';
import type {
  Iri,
  JsPort,
  Quad,
  QueryPort,
  Term,
  ValidationReport,
  ValidationResult,
} from '@agentix-e/cortex-core/ontology';

import { MAX_BATCH_FILES } from './batch.js';
import { zipStore } from './zip.js';
import { portalTenant } from './tenant.js';
import { toExportInput } from './transfer.js';
import type { UploadRefusal } from './upload.js';

const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const SH_NS = 'http://www.w3.org/ns/shacl#';
const XSD_NS = 'http://www.w3.org/2001/XMLSchema#';
const XSD_STRING = `${XSD_NS}string`;

/** The RDF syntaxes a validation report may be downloaded in. Closed. */
export const VALIDATION_REPORT_FORMATS = ['turtle', 'jsonld'] as const;

/** One RDF syntax a validation report may be downloaded in. */
export type ValidationReportFormat = (typeof VALIDATION_REPORT_FORMATS)[number];

/** One downloaded validation report: its bytes and the headers that name them. */
export type ValidationReportExport =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly format: ValidationReportFormat;
      readonly fileName: string;
      readonly mediaType: string;
      readonly text: string;
    }
  | {
      readonly ok: false;
      readonly shapesFileName: string;
      readonly dataFileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

/** The RDF syntaxes a validation upload may use; no semantic view is registered here. */
const RDF_REGISTRY = createRegistry([
  turtleAdapter,
  trigAdapter,
  ntriplesAdapter,
  nquadsAdapter,
  rdfxmlAdapter,
  jsonldAdapter,
  rdfaAdapter,
]);

/** One uploaded validation file: its name and its raw bytes. */
export type ValidationUpload = {
  readonly fileName: string;
  readonly bytes: Uint8Array;
};

/** One decoded validation input: the syntax it was decoded as and the chunks it produced. */
export type ValidationInput = {
  readonly fileName: string;
  readonly formatId: string;
  readonly chunks: readonly NormalisedChunk[];
};

/** One `sh:result` as the reading carries it: every kernel field, in display form. */
export type ValidationResultView = {
  readonly focus: string;
  readonly path?: string;
  readonly value?: string;
  readonly component: string;
  readonly severity: string;
  readonly sourceShape: string;
  readonly message?: string;
  /** `sh:resultAnnotation` rows on this result: the annotation property and its term as text. */
  readonly annotations?: readonly { readonly property: string; readonly value: string }[];
};

/** How many focus nodes one shape was entered for. */
export type ShapeFocusView = {
  readonly shape: string;
  readonly focus: number;
};

/** One validation reading: the report, or the refusals that stopped the validation. */
export type ValidationReading =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly shapesFileName: string;
      readonly dataFileName: string;
      readonly shapesFormat: string;
      readonly dataFormat: string;
      readonly shapeCount: number;
      readonly ignored: readonly string[];
      readonly conforms: boolean;
      readonly results: readonly ValidationResultView[];
      readonly focusCensus: readonly ShapeFocusView[];
      /**
       * Checks the kernel could not run: an unsupported `sh:entailment` regime, a `sh:sparql`
       * query with no bound query engine or refused by it, a failing `sh:rule`. Present only when
       * non-empty; any failure makes `conforms` false.
       */
      readonly failures?: readonly string[];
    }
  | {
      readonly ok: false;
      readonly shapesFileName: string;
      readonly dataFileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

/**
 * Display text for one RDF term: an IRI verbatim, a blank node as `_:label`, a literal quoted
 * with its language tag or datatype (a plain `xsd:string` literal carries no suffix), and a
 * triple term in `<< s p o >>` form. The base direction of a directional language-tagged string
 * is not shown; the term's own fields, not this label, decide identity in the validator.
 */
export function termText(term: Term): string {
  if (term.kind === 'iri') return term.value;
  if (term.kind === 'blank') return `_:${term.label}`;
  if (term.kind === 'literal') {
    const quoted = `"${term.value}"`;
    if (term.language !== undefined) return `${quoted}@${term.language}`;
    if (term.datatype === XSD_STRING) return quoted;
    return `${quoted}^^${term.datatype}`;
  }
  return `<< ${termText(term.subject)} ${termText(term.predicate)} ${termText(term.object)} >>`;
}

function resultViewOf(result: ValidationResult): ValidationResultView {
  return {
    focus: termText(result.focusNode),
    ...(result.resultPath === undefined ? {} : { path: result.resultPath }),
    ...(result.value === undefined ? {} : { value: termText(result.value) }),
    component: result.sourceConstraintComponent,
    severity: result.severity,
    sourceShape: result.sourceShape,
    ...(result.message === undefined ? {} : { message: result.message }),
    ...(result.annotations === undefined
      ? {}
      : {
          annotations: result.annotations.map((annotation) => ({
            property: annotation.property,
            value: termText(annotation.value),
          })),
        }),
  };
}

function refusedReading(
  shapesFileName: string,
  dataFileName: string,
  refusals: readonly UploadRefusal[],
): Extract<ValidationReading, { readonly ok: false }> {
  return { ok: false, shapesFileName, dataFileName, refusals };
}

type FoldedGraph =
  | { readonly ok: true; readonly quads: readonly Quad[] }
  | { readonly ok: false; readonly refusals: readonly UploadRefusal[] };

/**
 * Fold one decoded input into the quads a validator reads, or refuse it by role. A chunk list that
 * maps to a table or to nothing is refused as `shapes-not-a-graph` or `data-not-a-graph` naming
 * the file and the format it decoded as, rather than validated as an empty graph.
 */
export function foldValidationGraph(input: ValidationInput, role: 'shapes' | 'data'): FoldedGraph {
  const folded = toExportInput(input.chunks);
  if (folded === undefined || folded.kind !== 'graph') {
    return {
      ok: false,
      refusals: [
        {
          reason: `${role}-not-a-graph`,
          detail: `${role} (${input.fileName}) decoded as ${input.formatId} chunks that are not RDF triples`,
        },
      ],
    };
  }
  return { ok: true, quads: folded.quads };
}

/**
 * Validate one decoded data graph against one decoded shapes graph.
 *
 * Both inputs are decoded chunk lists and are folded back to graphs with the same mapping the
 * export transfer uses; an input that folds to a table or to nothing is refused by name. The
 * report is the kernel's own: `readShapesGraph` keeps the predicates it could not interpret in
 * `ignored`, and `validateShapes` decides `conforms`.
 */
type ValidationRun =
  | {
      readonly ok: true;
      readonly reading: Extract<ValidationReading, { readonly ok: true }>;
      readonly report: ValidationReport;
    }
  | {
      readonly ok: false;
      readonly reading: Extract<ValidationReading, { readonly ok: false }>;
      readonly refusals: readonly UploadRefusal[];
    };

function validationRun(
  shapes: ValidationInput,
  data: ValidationInput,
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
): ValidationRun {
  const shapesFolded = foldValidationGraph(shapes, 'shapes');
  if (!shapesFolded.ok) {
    return {
      ok: false,
      reading: refusedReading(shapes.fileName, data.fileName, shapesFolded.refusals),
      refusals: shapesFolded.refusals,
    };
  }
  const dataFolded = foldValidationGraph(data, 'data');
  if (!dataFolded.ok) {
    return {
      ok: false,
      reading: refusedReading(shapes.fileName, data.fileName, dataFolded.refusals),
      refusals: dataFolded.refusals,
    };
  }
  const graph = readShapesGraph(shapesFolded.quads);
  const report: ValidationReport = validateShapes(dataFolded.quads, graph, {
    ...(queryPort === undefined ? {} : { queryPort }),
    ...(jsPort === undefined ? {} : { jsPort }),
    shapesQuads: shapesFolded.quads,
  });
  const focusCensus = Object.entries(report.focusCensus)
    .map(([shape, focus]) => ({ shape, focus }))
    .sort((a, b) => codePointCompare(a.shape, b.shape));
  const reading: Extract<ValidationReading, { readonly ok: true }> = {
    ok: true,
    tenant: portalTenant(tenant),
    shapesFileName: shapes.fileName,
    dataFileName: data.fileName,
    shapesFormat: shapes.formatId,
    dataFormat: data.formatId,
    shapeCount: graph.shapes.length,
    ignored: graph.ignored,
    conforms: report.conforms,
    results: report.results.map(resultViewOf),
    focusCensus,
    ...(report.failures === undefined ? {} : { failures: report.failures }),
  };
  return { ok: true, reading, report };
}

export function validationOf(
  shapes: ValidationInput,
  data: ValidationInput,
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
): ValidationReading {
  return validationRun(shapes, data, tenant, queryPort, jsPort).reading;
}

function checkUpload(upload: ValidationUpload): void {
  if (upload.fileName.trim() === '') {
    throw new Error('readValidation needs a non-blank file name');
  }
  if (!(upload.bytes instanceof Uint8Array)) {
    throw new Error('readValidation needs the file bytes as a Uint8Array');
  }
}

type DecodedGraph =
  | { readonly ok: true; readonly input: ValidationInput }
  | { readonly ok: false; readonly refusals: readonly UploadRefusal[] };

async function decodeUpload(upload: ValidationUpload, tenant: string): Promise<DecodedGraph> {
  const outcome = await ingest(
    { uri: upload.fileName, tenant, workspace: 'validate' },
    { readSource: async () => upload.bytes, adapters: RDF_REGISTRY },
  );
  if (!outcome.ok) {
    return {
      ok: false,
      refusals: outcome.refusals.map((refusal) => ({
        reason: refusal.reason,
        detail: `${upload.fileName}: ${refusal.detail}`,
      })),
    };
  }
  const bundle = outcome.bundle;
  return {
    ok: true,
    input: { fileName: upload.fileName, formatId: bundle.formatId, chunks: bundle.chunks },
  };
}

type DecodedPair =
  | { readonly ok: true; readonly shapes: ValidationInput; readonly data: ValidationInput }
  | { readonly ok: false; readonly refusals: readonly UploadRefusal[] };

export async function decodeValidationPair(
  shapes: ValidationUpload,
  data: ValidationUpload,
  tenant: string,
): Promise<DecodedPair> {
  const shapesGraph = await decodeUpload(shapes, tenant);
  if (!shapesGraph.ok) {
    return {
      ok: false,
      refusals: shapesGraph.refusals.map((refusal) => ({
        reason: `shapes: ${refusal.reason}`,
        detail: refusal.detail,
      })),
    };
  }
  const dataGraph = await decodeUpload(data, tenant);
  if (!dataGraph.ok) {
    return {
      ok: false,
      refusals: dataGraph.refusals.map((refusal) => ({
        reason: `data: ${refusal.reason}`,
        detail: refusal.detail,
      })),
    };
  }
  return { ok: true, shapes: shapesGraph.input, data: dataGraph.input };
}

/**
 * Decode two validation uploads through the RDF syntax table and validate the data graph against
 * the shapes graph. A blank name or a non-`Uint8Array` body is a caller mistake and throws.
 */
export async function readValidation(
  shapes: ValidationUpload,
  data: ValidationUpload,
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
): Promise<ValidationReading> {
  checkUpload(shapes);
  checkUpload(data);
  const resolvedTenant = portalTenant(tenant);
  const pair = await decodeValidationPair(shapes, data, resolvedTenant);
  if (!pair.ok) return refusedReading(shapes.fileName, data.fileName, pair.refusals);
  return validationRun(pair.shapes, pair.data, resolvedTenant, queryPort, jsPort).reading;
}

function assertReportFormat(format: string): asserts format is ValidationReportFormat {
  if (!(VALIDATION_REPORT_FORMATS as readonly string[]).includes(format)) {
    throw new Error(`readValidationReport needs format ${VALIDATION_REPORT_FORMATS.join(' or ')}`);
  }
}

/**
 * Validate two decoded inputs and download the kernel's report as the SHACL report graph.
 *
 * The report graph is the one `reportQuads` writes, serialised by the `cortex-io` exporter for the
 * requested RDF syntax. An input that does not fold to a graph is a refusal reading, because there
 * is no report to serialise; an unknown format and a blank name or non-`Uint8Array` body throw.
 */
export function validationReportOf(
  shapes: ValidationInput,
  data: ValidationInput,
  format: ValidationReportFormat,
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
): ValidationReportExport {
  assertReportFormat(format);
  const resolvedTenant = portalTenant(tenant);
  const run = validationRun(shapes, data, resolvedTenant, queryPort, jsPort);
  if (!run.ok) {
    return {
      ok: false,
      shapesFileName: shapes.fileName,
      dataFileName: data.fileName,
      refusals: run.refusals,
    };
  }
  const graph: GraphInput = {
    kind: 'graph',
    quads: reportQuads(run.report),
    prefixes: { sh: SH_NS, rdf: RDF_NS, xsd: XSD_NS },
  };
  const artifact = exportKnowledge(graph, format);
  return {
    ok: true,
    tenant: resolvedTenant,
    format,
    fileName: `validation-report.${artifact.extension}`,
    mediaType: artifact.mediaType,
    text: artifact.text,
  };
}

/**
 * Decode and validate two uploads, then download the report as the requested RDF syntax.
 *
 * A blank name or a non-`Uint8Array` body throws before anything is decoded; an upload that cannot
 * be decoded or does not fold to a graph is a refusal reading.
 */
export async function readValidationReport(
  shapes: ValidationUpload,
  data: ValidationUpload,
  format: ValidationReportFormat,
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
): Promise<ValidationReportExport> {
  assertReportFormat(format);
  checkUpload(shapes);
  checkUpload(data);
  const resolvedTenant = portalTenant(tenant);
  const pair = await decodeValidationPair(shapes, data, resolvedTenant);
  if (!pair.ok) {
    return {
      ok: false,
      shapesFileName: shapes.fileName,
      dataFileName: data.fileName,
      refusals: pair.refusals,
    };
  }
  return validationReportOf(pair.shapes, pair.data, format, resolvedTenant, queryPort, jsPort);
}

/** One data file's outcome in a batch validation: its report summary, or the refusals. */
export type BatchValidationFile =
  | {
      readonly ok: true;
      readonly dataFileName: string;
      readonly dataFormat: string;
      readonly conforms: boolean;
      readonly results: readonly ValidationResultView[];
      readonly focusCensus: readonly ShapeFocusView[];
      /** Checks this file's validation could not run; any failure makes `conforms` false. */
      readonly failures?: readonly string[];
      /**
       * The kernel's report for this data graph, kept whole so the batch can be downloaded as one
       * merged SHACL report graph ({@link mergedValidationReportOf}). The display fields above are
       * the projection; this is the report the projection was taken from and never read by the page.
       */
      readonly report: ValidationReport;
    }
  | {
      readonly ok: false;
      readonly dataFileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

/** One batch validation: one shapes graph against many data graphs under one tenant. */
export type BatchValidationReading =
  | {
      readonly ok: false;
      readonly shapesFileName: string;
      readonly refusals: readonly UploadRefusal[];
    }
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly shapesFileName: string;
      readonly shapesFormat: string;
      readonly shapeCount: number;
      readonly ignored: readonly string[];
      readonly files: readonly BatchValidationFile[];
      readonly conformed: number;
      readonly refused: number;
      readonly results: number;
    };

/** One per-file progress event emitted while a batch is validated. */
type ValidationProgressEvent = {
  readonly index: number;
  readonly total: number;
  readonly fileName: string;
  readonly phase: 'start' | 'done';
  readonly ok?: boolean;
};

/** One data side of a batch: a decoded input, or the refusals that stopped decoding it. */
type BatchDataEntry =
  | { readonly kind: 'input'; readonly input: ValidationInput }
  | {
      readonly kind: 'refused';
      readonly dataFileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

/**
 * Fold and validate the batch: the shapes input is folded and read once, then every entry is either
 * kept as its decode refusals or folded and validated against that shape graph. Counts aggregate
 * over the entries; a shapes input that does not fold fails the whole batch by name.
 */
function runBatchValidation(
  shapes: ValidationInput,
  entries: readonly BatchDataEntry[],
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
  onProgress?: (event: ValidationProgressEvent) => void,
): BatchValidationReading {
  const shapesFolded = foldValidationGraph(shapes, 'shapes');
  if (!shapesFolded.ok) {
    return { ok: false, shapesFileName: shapes.fileName, refusals: shapesFolded.refusals };
  }
  const graph = readShapesGraph(shapesFolded.quads);
  const files: BatchValidationFile[] = [];
  let conformed = 0;
  let refused = 0;
  let results = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] as BatchDataEntry;
    const fileName = entry.kind === 'refused' ? entry.dataFileName : entry.input.fileName;
    const progress = { index: index + 1, total: entries.length, fileName };
    onProgress?.({ ...progress, phase: 'start' });
    if (entry.kind === 'refused') {
      refused += 1;
      files.push(
        Object.freeze({
          ok: false as const,
          dataFileName: entry.dataFileName,
          refusals: entry.refusals,
        }),
      );
      onProgress?.({ ...progress, phase: 'done', ok: false });
      continue;
    }
    const folded = foldValidationGraph(entry.input, 'data');
    if (!folded.ok) {
      refused += 1;
      files.push(
        Object.freeze({
          ok: false as const,
          dataFileName: entry.input.fileName,
          refusals: folded.refusals,
        }),
      );
      onProgress?.({ ...progress, phase: 'done', ok: false });
      continue;
    }
    const report = validateShapes(folded.quads, graph, {
      ...(queryPort === undefined ? {} : { queryPort }),
      ...(jsPort === undefined ? {} : { jsPort }),
      shapesQuads: shapesFolded.quads,
    });
    if (report.conforms) conformed += 1;
    results += report.results.length;
    const focusCensus = Object.entries(report.focusCensus)
      .map(([shape, focus]) => ({ shape, focus }))
      .sort((a, b) => codePointCompare(a.shape, b.shape));
    files.push(
      Object.freeze({
        ok: true as const,
        dataFileName: entry.input.fileName,
        dataFormat: entry.input.formatId,
        conforms: report.conforms,
        results: Object.freeze(report.results.map(resultViewOf)),
        focusCensus: Object.freeze(focusCensus),
        ...(report.failures === undefined ? {} : { failures: report.failures }),
        report,
      }),
    );
    onProgress?.({ ...progress, phase: 'done', ok: true });
  }
  return Object.freeze({
    ok: true,
    tenant: portalTenant(tenant),
    shapesFileName: shapes.fileName,
    shapesFormat: shapes.formatId,
    shapeCount: graph.shapes.length,
    ignored: graph.ignored,
    files: Object.freeze(files),
    conformed,
    refused,
    results,
  });
}

/**
 * Validate many decoded data inputs against one decoded shapes input, without decoding.
 *
 * The pure half of {@link readValidationBatch}: a shapes or data input that does not fold to a
 * graph is refused by name (`shapes-not-a-graph` / `data-not-a-graph`), matching `validationOf`.
 */
export function validationBatchOf(
  shapes: ValidationInput,
  data: readonly ValidationInput[],
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
  onProgress?: (event: ValidationProgressEvent) => void,
): BatchValidationReading {
  return runBatchValidation(
    shapes,
    data.map((input) => ({ kind: 'input' as const, input })),
    tenant,
    queryPort,
    jsPort,
    onProgress,
  );
}

/**
 * Validate many data graphs against one shapes graph through the RDF syntax table.
 *
 * The shapes upload is decoded once; each data upload is decoded on its own and the decoded batch
 * is handed to the pure `runBatchValidation`, so a data file that cannot be decoded or does not
 * fold to a graph is one refused entry rather than a failed batch. A shapes upload that cannot be
 * decoded fails the whole batch with the mapped `shapes:` refusals the single validation reports.
 * An empty data list, one past {@link MAX_BATCH_FILES}, or a blank name or non-`Uint8Array` body
 * throws before anything is decoded.
 */
export async function readValidationBatch(
  shapes: ValidationUpload,
  data: readonly ValidationUpload[],
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
  onProgress?: (event: ValidationProgressEvent) => void,
): Promise<BatchValidationReading> {
  checkUpload(shapes);
  if (data.length === 0) {
    throw new Error('readValidationBatch needs at least one data file');
  }
  if (data.length > MAX_BATCH_FILES) {
    throw new Error(`readValidationBatch accepts at most ${String(MAX_BATCH_FILES)} data files`);
  }
  for (const upload of data) checkUpload(upload);
  const resolvedTenant = portalTenant(tenant);
  const shapesDecoded = await decodeUpload(shapes, resolvedTenant);
  if (!shapesDecoded.ok) {
    return {
      ok: false,
      shapesFileName: shapes.fileName,
      refusals: shapesDecoded.refusals.map((refusal) => ({
        reason: `shapes: ${refusal.reason}`,
        detail: refusal.detail,
      })),
    };
  }
  const entries: BatchDataEntry[] = [];
  for (const upload of data) {
    const decoded = await decodeUpload(upload, resolvedTenant);
    if (!decoded.ok) {
      entries.push({ kind: 'refused', dataFileName: upload.fileName, refusals: decoded.refusals });
      continue;
    }
    entries.push({ kind: 'input', input: decoded.input });
  }
  return runBatchValidation(
    shapesDecoded.input,
    entries,
    resolvedTenant,
    queryPort,
    jsPort,
    onProgress,
  );
}

/** The namespace the merged report's own predicate is minted in; not a SHACL term. */
const CORTEX_NS = 'https://agentix-e.github.io/cortex/ns#';

/** One batch's merged validation report: the SHACL report graph, or why none was written. */
export type MergedValidationReportExport =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly format: ValidationReportFormat;
      readonly fileName: string;
      readonly mediaType: string;
      readonly text: string;
      readonly conforms: boolean;
      readonly files: number;
      readonly results: number;
    }
  | {
      readonly ok: false;
      readonly reason: 'shapes-refused' | 'no-validated-file';
      readonly refusals: readonly UploadRefusal[];
    };

/**
 * The same term with every blank-node label prefixed.
 *
 * Each file's report is written by `reportQuads`, whose blank-node labels are content-derived:
 * two files with the same violation would write the same labels, and merging the graphs without a
 * per-file prefix would silently collapse their result nodes into one. Prefixing keeps the labels
 * unique per file while leaving IRIs and literals untouched; a triple term is relabelled inside.
 */
function relabelTerm(term: Term, prefix: string): Term {
  switch (term.kind) {
    case 'blank':
      return { kind: 'blank', label: `${prefix}${term.label}` };
    case 'triple':
      return {
        kind: 'triple',
        subject: relabelTerm(term.subject, prefix),
        predicate: term.predicate,
        object: relabelTerm(term.object, prefix),
      };
    default:
      return term;
  }
}

/**
 * Merge a batch validation reading into one SHACL report graph.
 *
 * The merged report is one `sh:ValidationReport` whose `sh:conforms` is true only when every
 * validated file conformed and whose `sh:result` carries every file's results. Each result node
 * names the data file it came from as `cortex:dataFile`, so a reader can still tell which upload a
 * finding belongs to; a refused file contributed no result and is not a validated file. A batch
 * whose shapes graph was refused, or where no data file was validated, has no merged report and
 * answers `ok: false` with the reason -- the caller refuses it (422) rather than returning an empty
 * graph that looks like a clean run.
 */
export function mergedValidationReportOf(
  reading: BatchValidationReading,
  format: ValidationReportFormat,
): MergedValidationReportExport {
  if (!(VALIDATION_REPORT_FORMATS as readonly string[]).includes(format)) {
    throw new Error(
      `mergedValidationReportOf needs format ${VALIDATION_REPORT_FORMATS.join(' or ')}`,
    );
  }
  if (!reading.ok) {
    return { ok: false, reason: 'shapes-refused', refusals: reading.refusals };
  }
  const validated = reading.files.filter(
    (file): file is Extract<BatchValidationFile, { ok: true }> => file.ok,
  );
  if (validated.length === 0) {
    return { ok: false, reason: 'no-validated-file', refusals: [] };
  }
  const reportNode = blankFrom('cortex-merged-validation-report');
  const conforms = validated.every((file) => file.conforms);
  const quads: Quad[] = [
    { s: reportNode, p: iri(`${RDF_NS}type`), o: iri(`${SH_NS}ValidationReport`) },
    {
      s: reportNode,
      p: iri(`${SH_NS}conforms`),
      o: literal(conforms ? 'true' : 'false', `${XSD_NS}boolean`),
    },
  ];
  let results = 0;
  validated.forEach((file, index) => {
    const prefix = `f${String(index)}-`;
    const raw = reportQuads(file.report);
    // The file's report node is the subject of `rdf:type sh:ValidationReport`; its own triples
    // (`sh:conforms`, `sh:result`, ...) are replaced by the merged ones, while the result nodes and
    // everything they carry stay as they are, relabelled per file. `reportQuads` returns the quads
    // in its canonical order, so the type quad is found by predicate and object rather than position.
    const typeQuad = raw.find(
      (candidate) =>
        (candidate.p as Iri).value === `${RDF_NS}type` &&
        termKey(candidate.o) === `I<${SH_NS}ValidationReport>`,
    ) as Quad;
    const reportKey = termKey(relabelTerm(typeQuad.s, prefix));
    for (const quad of raw) {
      const s = relabelTerm(quad.s, prefix);
      const o = relabelTerm(quad.o, prefix);
      if (termKey(s) === reportKey) {
        // A quad predicate is always an IRI: `reportQuads` writes every predicate with `iri()`.
        if ((quad.p as Iri).value === `${SH_NS}result`) {
          quads.push({ s: reportNode, p: iri(`${SH_NS}result`), o });
          quads.push({
            s: o,
            p: iri(`${CORTEX_NS}dataFile`),
            o: literal(file.dataFileName),
          });
          results += 1;
        }
        continue;
      }
      quads.push({ s, p: quad.p, o });
    }
  });
  const graph: GraphInput = {
    kind: 'graph',
    quads,
    prefixes: { sh: SH_NS, rdf: RDF_NS, xsd: XSD_NS, cortex: CORTEX_NS },
  };
  const artifact = exportKnowledge(graph, format);
  return {
    ok: true,
    tenant: reading.tenant,
    format,
    fileName: `batch-validation-report.${artifact.extension}`,
    mediaType: artifact.mediaType,
    text: artifact.text,
    conforms,
    files: validated.length,
    results,
  };
}

/** The single archive member names of a batch validation archive, in member order. */
const MERGED_REPORT_ARCHIVE_MEMBERS = [
  'batch-validation-report.ttl',
  'batch-validation-report.jsonld',
  'batch-validation.json',
] as const;

/** One batch's merged reports as a ZIP archive, or the reason no archive was written. */
export type MergedValidationArchive =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly fileName: string;
      readonly bytes: Uint8Array;
      readonly members: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: 'shapes-refused' | 'no-validated-file';
      readonly refusals: readonly UploadRefusal[];
    };

/**
 * Pack the merged SHACL report in both RDF syntaxes and the reading as JSON into one stored ZIP.
 *
 * The archive is store-only through `zipStore`, so the same reading always produces the same
 * bytes; a batch with no validated file or a refused shapes graph has no archive and names why,
 * matching `mergedValidationReportOf` rather than returning an empty ZIP.
 */
export function mergedValidationArchiveOf(
  reading: BatchValidationReading,
): MergedValidationArchive {
  const turtle = mergedValidationReportOf(reading, 'turtle');
  if (!turtle.ok) return turtle;
  const jsonld = mergedValidationReportOf(reading, 'jsonld');
  if (!jsonld.ok) return jsonld;
  const encoder = new TextEncoder();
  const archive = zipStore([
    { name: 'batch-validation-report.ttl', bytes: encoder.encode(turtle.text) },
    { name: 'batch-validation-report.jsonld', bytes: encoder.encode(jsonld.text) },
    {
      name: 'batch-validation.json',
      bytes: encoder.encode(`${JSON.stringify({ batchValidation: reading })}\n`),
    },
  ]);
  return Object.freeze({
    ok: true as const,
    tenant: turtle.tenant,
    fileName: 'batch-validation-report.zip',
    bytes: archive,
    members: MERGED_REPORT_ARCHIVE_MEMBERS,
  });
}
