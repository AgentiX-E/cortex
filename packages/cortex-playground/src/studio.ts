/**
 * The studio page: two no-script forms that read an upload and convert an upload.
 *
 * ## Why script is absent on purpose
 *
 * The rest of the portal is also script-free: a page is one static document with a denying Content
 * Security Policy. The studio keeps that contract for the one task that normally needs script — a
 * browser file picker — by posting `multipart/form-data` straight to the portal's own `/upload`
 * and `/convert` routes. A browser navigates to `GET /studio`, picks a file, submits, and lands on
 * the HTML the server rendered; nothing on the page runs.
 *
 * ## Why the policy names `form-action 'self'`
 *
 * The portal's other pages forbid form submissions altogether (`form-action 'none'`); the studio
 * allows exactly a submission back to this origin, which is what the two forms need and nothing
 * more. The format list comes from `exportMetadata()` so the select never drifts from the formats
 * the exporter actually answers.
 */

import { createBuiltinRegistry, exportMetadata } from '@agentix-e/cortex-io';
import { escapeHtml } from './components.js';
import { PORTAL_STYLE } from './portal.js';

/** The studio's own Content Security Policy: no script, no external resource, same-origin form. */
export const STUDIO_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'";

/** What the studio page may customise: the export formats and the input format list. */
export type StudioPageOptions = {
  readonly formats?: readonly string[];
  readonly inputFormats?: readonly string[];
};

function studioDocument(title: string, body: string): string {
  return (
    '<!doctype html>\n' +
    '<html lang="en">\n' +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    `<meta http-equiv="Content-Security-Policy" content="${STUDIO_CSP}">\n` +
    `<title>${escapeHtml(title)}</title>\n` +
    `<style>${PORTAL_STYLE}</style>\n` +
    '</head>\n' +
    '<body>\n' +
    body +
    '\n</body>\n' +
    '</html>\n'
  );
}

/**
 * Render the graph editor's upload form page: one multipart RDF upload that posts to
 * `/graph-edit` and lands on the editor (numbered rows, add textarea, canonical diff).
 */
export function renderGraphEditFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Graph editor</h1>' +
    '<p class="pg-notes">Upload an RDF graph (Turtle, TriG, N-Triples, N-Quads, RDF/XML, ' +
    'JSON-LD or RDFa) to remove numbered triples, add N-Triples lines and see the canonical diff; ' +
    'the result downloads as Turtle; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/graph-edit" enctype="multipart/form-data">' +
    '<p><label>Graph <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Open graph editor</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — graph editor', body);
}

/**
 * Render the studio page: one upload form that prints the extraction reading and one convert form
 * that returns the exported artifact.
 */
export function renderStudioPage(options: StudioPageOptions = {}): string {
  const formats = options.formats ?? exportMetadata().map((row) => row.format);
  const choices = formats
    .map((format) => `<option value="${escapeHtml(format)}">${escapeHtml(format)}</option>`)
    .join('');
  const inputFormats =
    options.inputFormats ??
    createBuiltinRegistry()
      .capabilities()
      .map((row) => row.formatId);
  const uploadForm =
    '<section class="pg-panel">' +
    '<h2>Read an upload</h2>' +
    '<form method="post" action="/upload" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read upload</button></p>' +
    '</form>' +
    '</section>';
  const inputPanel =
    '<section class="pg-panel">' +
    '<h2>Input formats</h2>' +
    '<p class="pg-notes">Built-in formats the portal reads, detected from the upload.</p>' +
    '<ul class="pg-formats">' +
    inputFormats.map((format) => `<li>${escapeHtml(format)}</li>`).join('') +
    '</ul>' +
    '</section>';
  const convertForm =
    '<section class="pg-panel">' +
    '<h2>Convert an upload</h2>' +
    '<form method="post" action="/convert" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><label>Format <select name="format">' +
    '<option value="">auto (first format for the input kind)</option>' +
    choices +
    '</select></label></p>' +
    '<p><label>Variant <input type="text" name="variant" placeholder="default"></label></p>' +
    '<p><button type="submit">Convert</button></p>' +
    '</form>' +
    '</section>';
  const body =
    '<main class="pg-portal">' +
    '<h1>Upload and convert</h1>' +
    '<p class="pg-notes">Both forms post multipart/form-data to this portal; no script runs.</p>' +
    uploadForm +
    inputPanel +
    convertForm +
    '<nav class="pg-export"><p><a href="/">Capability map</a> · ' +
    '<a href="/vocabulary">SKOS vocabulary</a> · <a href="/shapes">SHACL shapes</a> · ' +
    '<a href="/okf">OKF concept</a> · <a href="/r2rml">R2RML mapping</a> · ' +
    '<a href="/rif">RIF rules</a> · <a href="/swrl">SWRL rules</a> · ' +
    '<a href="/xtm">XTM topic map</a> · <a href="/clif">Common Logic</a> · ' +
    '<a href="/biopax">BioPAX</a> · <a href="/ruleml">RuleML</a> · ' +
    '<a href="/wikitext">Wikitext</a> · <a href="/dsn">DSN</a> · ' +
    '<a href="/qa">Knowledge questions</a> · <a href="/reasoning">Ontology reasoning</a> · ' +
    '<a href="/validate">SHACL validation</a> · <a href="/infer">SHACL 1.2 inference rules</a> · ' +
    '<a href="/chunks">Chunks</a> · <a href="/batch">Batch</a> · ' +
    '<a href="/batch-convert">Batch convert</a> · <a href="/batch-validate">Batch validation</a> · ' +
    '<a href="/graph-edit">Graph editor</a> · <a href="/rdf12">RDF 1.2</a> · ' +
    '<a href="/cards">Memory cards</a> · ' +
    '<a href="/consolidate">Memory consolidation</a> · ' +
    '<a href="/sparql">SPARQL workbench</a> · <a href="/proactive">Proactive replay</a> · ' +
    '<a href="/sessions">Sessions</a> · ' +
    '<a href="/openui">OpenUI view</a> · ' +
    '<a href="/proposals">Proposals</a> · <a href="/observability">Observability</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — studio', body);
}

/**
 * Render the SKOS vocabulary form page: one multipart upload that posts to `/vocabulary` and
 * lands on the rendered vocabulary reading.
 */
export function renderVocabularyFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>SKOS vocabulary</h1>' +
    '<p class="pg-notes">Upload a SKOS file (Turtle, RDF/XML, JSON-LD and the other built-in inputs) ' +
    'to inspect its schemes, collections and concepts; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/vocabulary" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read vocabulary</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — SKOS vocabulary', body);
}

/**
 * Render the SHACL shapes form page: one multipart upload that posts to `/shapes` and lands on
 * the rendered shape inspection.
 */
export function renderShapesFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>SHACL shapes</h1>' +
    '<p class="pg-notes">Upload a SHACL shapes graph (Turtle or one of the other built-in ' +
    'inputs) to inspect every shape, its kind and its constraint parameters; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/shapes" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read shapes</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — SHACL shapes', body);
}

/**
 * Render the OKF concept form page: one multipart upload that posts to `/okf` and lands on the
 * rendered concept card.
 */
export function renderOkfFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>OKF concept</h1>' +
    '<p class="pg-notes">Upload an Open Knowledge Format v0.3 concept file to inspect its type, ' +
    'trust tier, provenance sources and body sections; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/okf" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read OKF concept</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — OKF concept', body);
}

/**
 * Render the R2RML mapping form page: one multipart upload of the mapping document and optional
 * CSV table files (each file name names its table) that post to `/r2rml` and land on the rendered
 * mapping inspection and lift.
 */
export function renderR2rmlFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>R2RML mapping</h1>' +
    '<p class="pg-notes">Upload an R2RML mapping document to inspect its triple maps, and ' +
    'optionally CSV tables (file name = table name) to lift rows into triples; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/r2rml" enctype="multipart/form-data">' +
    '<p><label>Mapping file <input type="file" name="file" required></label></p>' +
    '<p><label>Tables (optional CSV) <input type="file" name="tables" multiple></label></p>' +
    '<p><button type="submit">Read R2RML mapping</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — R2RML mapping', body);
}

/**
 * Render the RIF rules form page: one multipart upload that posts to `/rif` and lands on the
 * rendered rule inspection.
 */
export function renderRifFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>RIF rules</h1>' +
    '<p class="pg-notes">Upload a RIF Core rule document (Presentation Syntax or RIF/XML) to ' +
    'inspect its prefixes, imports, rules and facts; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/rif" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read RIF rules</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — RIF rules', body);
}

/**
 * Render the SWRL rules form page: one multipart upload that posts to `/swrl` and lands on the
 * rendered rule inspection.
 */
export function renderSwrlFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>SWRL rules</h1>' +
    '<p class="pg-notes">Upload a SWRL rule document (XML, RDF or the human-readable syntax) to ' +
    'inspect its rules, heads and bodies; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/swrl" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read SWRL rules</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — SWRL rules', body);
}

/**
 * Render the XTM topic map form page: one multipart upload that posts to `/xtm` and lands on the
 * rendered topic and association inspection.
 */
export function renderXtmFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>XTM topic map</h1>' +
    '<p class="pg-notes">Upload a Topic Maps XML (XTM 2.0 or 2.1) document to inspect its topics, ' +
    'names, occurrences and associations; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/xtm" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read topic map</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — XTM topic map', body);
}

/**
 * Render the Common Logic form page: one multipart upload that posts to `/clif` and lands on the
 * rendered text, module and sentence inspection.
 */
export function renderClifFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Common Logic</h1>' +
    '<p class="pg-notes">Upload a Common Logic document (CLIF or KIF syntax) to inspect its text ' +
    'name, imports, modules and sentences with their canonical formulas; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/clif" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read Common Logic</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — Common Logic', body);
}

/**
 * Render the BioPAX pathway form page: one multipart upload that posts to `/biopax` and lands on
 * the rendered entity, class and property inspection.
 */
export function renderBiopaxFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>BioPAX pathway</h1>' +
    '<p class="pg-notes">Upload a BioPAX pathway document (RDF/XML or Turtle) to inspect its ' +
    'entities, classes, levels and property values; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/biopax" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read BioPAX</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — BioPAX pathway', body);
}

/**
 * Render the RuleML form page: one multipart upload that posts to `/ruleml` and lands on the
 * rendered performative, formula and variable inspection.
 */
export function renderRulemlFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>RuleML rules</h1>' +
    '<p class="pg-notes">Upload a RuleML document (Deliberation RuleML XML) to inspect its ' +
    'performatives, formula kinds, variables and canonical formulas; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/ruleml" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read RuleML</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — RuleML rules', body);
}

/**
 * Render the wikitext form page: one multipart upload that posts to `/wikitext` and lands on the
 * rendered section, link, template and table inspection.
 */
export function renderWikitextFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Wikitext page</h1>' +
    '<p class="pg-notes">Upload a MediaWiki wikitext page (.wiki, .wikitext) to inspect its ' +
    'sections, links, templates and tables; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/wikitext" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read Wikitext</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — Wikitext page', body);
}

/**
 * Render the DSN form page: one multipart upload that posts to `/dsn` and lands on the rendered
 * descriptor inspection. Credential values are withheld from both the page and the JSON answer.
 */
export function renderDsnFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>DSN descriptor</h1>' +
    '<p class="pg-notes">Upload a data-source descriptor (connection URI, connection string or ' +
    'ODBC .dsn / odbc.ini) to inspect its sections and parameters; credential values stay ' +
    'withheld; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/dsn" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read DSN</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — DSN descriptor', body);
}

/** Render the 422 page a refused studio conversion lands on; the detail is escaped as text. */
export function renderStudioErrorPage(detail: string): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Conversion refused</h1>' +
    `<p class="pg-warning">${escapeHtml(detail)}</p>` +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — conversion refused', body);
}

/**
 * Render the SHACL validation form page: two multipart file fields (`shapes` and `data`) that post
 * to `/validate` and land on the rendered validation report. Both files are required by the form;
 * the server names whichever one is missing.
 */
export function renderValidationFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>SHACL validation</h1>' +
    '<p class="pg-notes">Upload a SHACL shapes graph and an RDF data graph (Turtle, TriG, ' +
    'N-Triples, N-Quads, RDF/XML, JSON-LD or RDFa) to validate the data against the shapes; the ' +
    'report shows every result and the focus census; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/validate" enctype="multipart/form-data">' +
    '<p><label>Shapes graph <input type="file" name="shapes" required></label></p>' +
    '<p><label>Data graph <input type="file" name="data" required></label></p>' +
    '<p><label>Answer <select name="format">' +
    '<option value="html">Report page</option>' +
    '<option value="json">JSON report download</option>' +
    '<option value="turtle">Turtle report download</option>' +
    '<option value="jsonld">JSON-LD report download</option>' +
    '</select></label></p>' +
    '<p><button type="submit">Validate</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — SHACL validation', body);
}

/**
 * Render the SHACL 1.2 inference-rules form page: one multipart upload that posts to `/infer` and
 * lands on the derivation reading (rules, trace, inferred, derived and temporary triples).
 */
export function renderInferenceFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>SHACL 1.2 inference rules</h1>' +
    '<p class="pg-notes">Upload a SHACL shapes graph declaring inference rules and an RDF data ' +
    'graph (Turtle, TriG, N-Triples, N-Quads, RDF/XML, JSON-LD or RDFa) to run the rules against ' +
    'the data; the page shows the rules, every rule application of the derivation trace, the ' +
    'inferred triples and any failed check; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/infer" enctype="multipart/form-data">' +
    '<p><label>Shapes graph <input type="file" name="shapes" required></label></p>' +
    '<p><label>Data graph <input type="file" name="data" required></label></p>' +
    '<p><label>Answer <select name="format">' +
    '<option value="html">Derivation page</option>' +
    '<option value="json">JSON reading download</option>' +
    '</select></label></p>' +
    '<p><button type="submit">Run rules</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — SHACL 1.2 inference rules', body);
}

/**
 * Render the memory consolidation form page: one multipart JSON upload that posts to
 * `/consolidate` and lands on the outcome reading (per-memory before/after values, forgotten
 * entries and co-activated edge weights), or on the schedule reading (survivor curve, steps and
 * survivors) when the document carries `steps`.
 */
export function renderConsolidateFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Memory consolidation</h1>' +
    '<p class="pg-notes">Upload a JSON snapshot of a memory store (now, memories, optional ' +
    "accesses, forgettingThreshold and decay) to run the kernel's FSRS/Hebbian consolidation " +
    'once and read back what was strengthened, forgotten and decayed; a snapshot that carries ' +
    'steps (an array of { now, accesses } batches at non-decreasing times) runs a schedule and ' +
    'the page draws the survivor curve across its steps; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/consolidate" enctype="multipart/form-data">' +
    '<p><label>Snapshot <input type="file" name="file" required></label></p>' +
    '<p><label>Answer <select name="format">' +
    '<option value="html">Outcome page</option>' +
    '<option value="json">JSON reading download</option>' +
    '</select></label></p>' +
    '<p><button type="submit">Consolidate</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — memory consolidation', body);
}

/**
 * Render the universal chunk inspector form page: one multipart upload that posts to `/chunks` and
 * lands on the chunk list. Any built-in input format may be uploaded; the page reports the format
 * the registry detected and every unit the decoder emitted.
 */
export function renderChunksFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Chunks</h1>' +
    '<p class="pg-notes">Upload any file the built-in decoders read to see every chunk it ' +
    'produced: id, kind, span, text preview, labels and cells; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/chunks" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Inspect chunks</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — chunks', body);
}

/**
 * Render the batch upload form page: one multipart file input that accepts several files and posts
 * to `/batch`. Every file is read with the upload reading and listed with its verdict, format and
 * counts; the page states the batch limit.
 */
export function renderBatchFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Batch</h1>' +
    '<p class="pg-notes">Upload up to 12 files in one request; each is decoded through the ' +
    'built-in registry and listed with its format, chunk count and refusals; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/batch" enctype="multipart/form-data">' +
    '<p><label>Files <input type="file" name="file" multiple required></label></p>' +
    '<p><button type="submit">Read batch</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/batch-convert">Batch convert</a> · ' +
    '<a href="/batch-validate">Batch validation</a> · <a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — batch', body);
}

/**
 * Render the batch convert form page: several files and one export format (plus an optional
 * variant) posting to `/batch-convert`. Every file is converted and exported in the one format the
 * form names; the format choices come from `exportMetadata()` so the select cannot drift.
 */
export function renderBatchConvertFormPage(): string {
  const choices = exportMetadata()
    .map((row) => `<option value="${escapeHtml(row.format)}">${escapeHtml(row.format)}</option>`)
    .join('');
  const body =
    '<main class="pg-portal">' +
    '<h1>Batch convert</h1>' +
    '<p class="pg-notes">Upload up to 12 files and convert each to one export format; each file ' +
    'is decoded, converted and exported, and a file that cannot be converted or whose kind the ' +
    'format does not take is listed with its refusal; ticking the archive box returns the ' +
    'converted files as one ZIP download instead of the page; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/batch-convert" enctype="multipart/form-data">' +
    '<p><label>Files <input type="file" name="file" multiple required></label></p>' +
    `<p><label>Format <select name="format">${choices}</select></label></p>` +
    '<p><label>Variant <input type="text" name="variant" placeholder="default"></label></p>' +
    '<p><label><input type="checkbox" name="archive" value="zip"> Download one ZIP archive</label></p>' +
    '<p><button type="submit">Convert batch</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — batch convert', body);
}

/**
 * Render the batch validation form page: one shapes graph and several data graphs posting to
 * `/batch-validate`. The shapes graph is read once and every data graph is validated against it.
 */
export function renderBatchValidationFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Batch validation</h1>' +
    '<p class="pg-notes">Upload one SHACL shapes graph and up to 12 data graphs (Turtle, TriG, ' +
    'N-Triples, N-Quads, RDF/XML, JSON-LD or RDFa); each data graph is validated against the ' +
    'shapes and listed with its verdict and results; no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/batch-validate" enctype="multipart/form-data">' +
    '<p><label>Shapes graph <input type="file" name="shapes" required></label></p>' +
    '<p><label>Data graphs <input type="file" name="data" multiple required></label></p>' +
    '<p><label>Output <select name="format">' +
    '<option value="">Show every file on the page</option>' +
    '<option value="turtle">Download one merged report (Turtle)</option>' +
    '<option value="jsonld">Download one merged report (JSON-LD)</option>' +
    '<option value="json">Download the reading (JSON)</option>' +
    '<option value="zip">Download the merged reports and reading (ZIP)</option>' +
    '</select></label></p>' +
    '<p><button type="submit">Validate batch</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return studioDocument('Cortex playground — batch validation', body);
}
