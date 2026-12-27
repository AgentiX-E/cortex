/**
 * The export registry and the one entry point a caller needs: `exportKnowledge`.
 *
 * Every format in `EXPORT_FORMATS` has exactly one exporter; the catalog row supplies media type,
 * extension, accepted input kinds and variants, and `exportKnowledge` checks the format name and
 * variant before dispatching. An exporter's own guard rejects a mismatched input kind, naming both
 * the exporter and the kind it got, so the refusal is the same whether the call came through
 * `exportKnowledge` or through a renderer invoked directly in a test.
 *
 * `exportMetadata()` exposes the catalog rows as values so a server's `OPTIONS` handler, a CLI
 * `--list` and the README cannot disagree about what is supported.
 */

import { EXPORT_CATALOG, EXPORT_CATALOG_ROWS } from './catalog.js';
import {
  ExportError,
  type ExportArtifact,
  type ExportFormat,
  type ExportFormatInfo,
  type ExportInput,
  type ExportOptions,
  type Exporter,
  type ResolvedOptions,
} from './model.js';
import { oboExporter, oboGraphsExporter, oboGraphsYamlExporter } from './formats/obo.js';
import { jsonldExporter } from './formats/jsonld.js';
import { nquadsExporter, ntriplesExporter } from './formats/ntriples.js';
import { manchesterExporter, owlFunctionalExporter, owlXmlExporter } from './formats/owl.js';
import { shaclExporter } from './formats/shacl.js';
import { skosExporter } from './formats/skos.js';
import {
  sparqlCsvExporter,
  sparqlJsonExporter,
  sparqlTsvExporter,
  sparqlXmlExporter,
} from './formats/sparql.js';
import { csvExporter, tsvExporter } from './formats/tabular.js';
import { trigExporter, turtleExporter } from './formats/turtle.js';
import { rdfxmlExporter } from './formats/rdfxml.js';
import { okfExporter } from './formats/okf.js';

/** The renderer for each format. Typed as a complete record so a missing format fails the build. */
export const EXPORTERS: Readonly<Record<ExportFormat, Exporter>> = {
  turtle: turtleExporter,
  ntriples: ntriplesExporter,
  nquads: nquadsExporter,
  trig: trigExporter,
  rdfxml: rdfxmlExporter,
  jsonld: jsonldExporter,
  'owl-functional': owlFunctionalExporter,
  'owl-xml': owlXmlExporter,
  manchester: manchesterExporter,
  skos: skosExporter,
  shacl: shaclExporter,
  'sparql-json': sparqlJsonExporter,
  'sparql-xml': sparqlXmlExporter,
  'sparql-csv': sparqlCsvExporter,
  'sparql-tsv': sparqlTsvExporter,
  csv: csvExporter,
  tsv: tsvExporter,
  okf: okfExporter,
  obo: oboExporter,
  'obo-graphs-json': oboGraphsExporter,
  'obo-graphs-yaml': oboGraphsYamlExporter,
};

/** The catalog as a plain list, in `EXPORT_FORMATS` order. */
export function exportMetadata(): readonly ExportFormatInfo[] {
  return EXPORT_CATALOG_ROWS;
}

/**
 * Serialise one input in one format.
 *
 * @throws ExportError with code `unsupported-format`, `unknown-variant`, `input-mismatch`,
 * `invalid-input` or `unsupported-term`.
 */
export function exportKnowledge(
  input: ExportInput,
  format: ExportFormat,
  options: ExportOptions = {},
): ExportArtifact {
  if (!Object.hasOwn(EXPORT_CATALOG, format)) {
    throw new ExportError(
      'unsupported-format',
      `format "${format}" is not exported by cortex-export`,
    );
  }
  const info = EXPORT_CATALOG[format];
  const variant = options.variant ?? info.variants[0];
  if (!info.variants.includes(variant)) {
    throw new ExportError(
      'unknown-variant',
      `format "${format}" has no variant "${variant}" (known: ${info.variants.join(', ')})`,
    );
  }
  const resolved: ResolvedOptions = {
    variant,
    ...(options.prefixes === undefined ? {} : { prefixes: options.prefixes }),
  };
  const rendered = EXPORTERS[format].render(input, resolved);
  return {
    format,
    mediaType: info.mediaType,
    extension: info.extension,
    variant,
    entry: rendered.entry,
    files: rendered.files,
    text: rendered.text,
  };
}
