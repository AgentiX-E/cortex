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
  codePointCompare,
  readShapesGraph,
  reportQuads,
  validateShapes,
} from '@agentix-e/cortex-core/ontology';
import type { Term, ValidationReport, ValidationResult } from '@agentix-e/cortex-core/ontology';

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
  };
}

function refusedReading(
  shapesFileName: string,
  dataFileName: string,
  refusals: readonly UploadRefusal[],
): ValidationReading {
  return { ok: false, shapesFileName, dataFileName, refusals };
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
      readonly reading: ValidationReading;
      readonly report: ValidationReport;
    }
  | {
      readonly ok: false;
      readonly reading: ValidationReading;
      readonly refusals: readonly UploadRefusal[];
    };

function validationRun(
  shapes: ValidationInput,
  data: ValidationInput,
  tenant?: string,
): ValidationRun {
  const shapesGraph = toExportInput(shapes.chunks);
  if (shapesGraph === undefined || shapesGraph.kind !== 'graph') {
    const refusals: readonly UploadRefusal[] = [
      {
        reason: 'shapes-not-a-graph',
        detail: `shapes (${shapes.fileName}) decoded as ${shapes.formatId} chunks that are not RDF triples`,
      },
    ];
    return {
      ok: false,
      reading: refusedReading(shapes.fileName, data.fileName, refusals),
      refusals,
    };
  }
  const dataGraph = toExportInput(data.chunks);
  if (dataGraph === undefined || dataGraph.kind !== 'graph') {
    const refusals: readonly UploadRefusal[] = [
      {
        reason: 'data-not-a-graph',
        detail: `data (${data.fileName}) decoded as ${data.formatId} chunks that are not RDF triples`,
      },
    ];
    return {
      ok: false,
      reading: refusedReading(shapes.fileName, data.fileName, refusals),
      refusals,
    };
  }
  const graph = readShapesGraph(shapesGraph.quads);
  const report: ValidationReport = validateShapes(dataGraph.quads, graph);
  const focusCensus = Object.entries(report.focusCensus)
    .map(([shape, focus]) => ({ shape, focus }))
    .sort((a, b) => codePointCompare(a.shape, b.shape));
  const reading: ValidationReading = {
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
  };
  return { ok: true, reading, report };
}

export function validationOf(
  shapes: ValidationInput,
  data: ValidationInput,
  tenant?: string,
): ValidationReading {
  return validationRun(shapes, data, tenant).reading;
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

async function decodePair(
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
): Promise<ValidationReading> {
  checkUpload(shapes);
  checkUpload(data);
  const resolvedTenant = portalTenant(tenant);
  const pair = await decodePair(shapes, data, resolvedTenant);
  if (!pair.ok) return refusedReading(shapes.fileName, data.fileName, pair.refusals);
  return validationRun(pair.shapes, pair.data, resolvedTenant).reading;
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
): ValidationReportExport {
  assertReportFormat(format);
  const resolvedTenant = portalTenant(tenant);
  const run = validationRun(shapes, data, resolvedTenant);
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
): Promise<ValidationReportExport> {
  assertReportFormat(format);
  checkUpload(shapes);
  checkUpload(data);
  const resolvedTenant = portalTenant(tenant);
  const pair = await decodePair(shapes, data, resolvedTenant);
  if (!pair.ok) {
    return {
      ok: false,
      shapesFileName: shapes.fileName,
      dataFileName: data.fileName,
      refusals: pair.refusals,
    };
  }
  return validationReportOf(pair.shapes, pair.data, format, resolvedTenant);
}
