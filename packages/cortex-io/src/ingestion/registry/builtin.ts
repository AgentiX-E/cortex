/**
 * The built-in adapter table: the forty-two formats this slice decodes.
 *
 * They are registered through the same `createRegistry` a host would use, with the same validation
 * and the same collision rules — no shortcut for built-ins, so an adapter added here cannot have a
 * privilege a host's own adapter lacks.
 */

import type { AdapterRegistryLike } from '../spi/contracts.js';
import { csvAdapter } from '../adapters/structured/csv.js';
import { nquadsAdapter, ntriplesAdapter } from '../adapters/structured/rdf.js';
import { oboAdapter } from '../adapters/structured/obo.js';
import { oboGraphsAdapter } from '../adapters/structured/obo-graphs.js';
import { owlFunctionalAdapter, owlXmlAdapter } from '../adapters/structured/owl.js';
import { codegraphAdapter } from '../adapters/structured/codegraph.js';
import { agentTraceAdapter } from '../adapters/structured/agent-trace.js';
import { shaclAdapter } from '../adapters/structured/shacl.js';
import { skosAdapter } from '../adapters/structured/skos.js';
import { r2rmlAdapter } from '../adapters/structured/r2rml.js';
import { okfAdapter } from '../adapters/text/okf.js';
import { rifAdapter } from '../adapters/text/rif.js';
import { swrlAdapter } from '../adapters/structured/swrl.js';
import { xtmAdapter } from '../adapters/structured/xtm.js';
import { clifAdapter } from '../adapters/structured/clif.js';
import { biopaxAdapter } from '../adapters/structured/biopax.js';
import { rulemlAdapter } from '../adapters/structured/ruleml.js';
import { wikitextAdapter } from '../adapters/text/wikitext.js';
import { dsnAdapter } from '../adapters/text/dsn.js';
import { docxAdapter } from '../adapters/structured/docx.js';
import { emlAdapter } from '../adapters/structured/eml.js';
import { jsonlAdapter } from '../adapters/structured/jsonl.js';
import { parquetAdapter } from '../adapters/structured/parquet.js';
import { sqlAdapter } from '../adapters/structured/sql.js';
import { trigAdapter, turtleAdapter } from '../adapters/structured/turtle.js';
import { rdfxmlAdapter } from '../adapters/structured/rdfxml.js';
import { jsonldAdapter } from '../adapters/structured/jsonld.js';
import { rdfaAdapter } from '../adapters/structured/rdfa.js';
import { srxAdapter } from '../adapters/structured/srx.js';
import { srjAdapter } from '../adapters/structured/srj.js';
import { sparqlCsvAdapter } from '../adapters/structured/sparql-csv.js';
import { sparqlTsvAdapter } from '../adapters/structured/sparql-tsv.js';
import { pdfAdapter } from '../adapters/structured/pdf.js';
import { tsvAdapter } from '../adapters/structured/tsv.js';
import { xmlAdapter } from '../adapters/structured/xml.js';
import { xlsxAdapter } from '../adapters/structured/xlsx.js';
import { htmlAdapter } from '../adapters/text/html.js';
import { markdownAdapter } from '../adapters/text/markdown.js';
import { transcriptAdapter } from '../adapters/text/transcript.js';
import { createRegistry } from './registry.js';

/** The registry the runtime uses when the host does not inject one. */
export function createBuiltinRegistry(): AdapterRegistryLike {
  return createRegistry([
    csvAdapter,
    jsonlAdapter,
    markdownAdapter,
    transcriptAdapter,
    tsvAdapter,
    htmlAdapter,
    xmlAdapter,
    emlAdapter,
    docxAdapter,
    xlsxAdapter,
    pdfAdapter,
    parquetAdapter,
    sqlAdapter,
    turtleAdapter,
    ntriplesAdapter,
    nquadsAdapter,
    trigAdapter,
    rdfxmlAdapter,
    jsonldAdapter,
    rdfaAdapter,
    srxAdapter,
    srjAdapter,
    sparqlCsvAdapter,
    sparqlTsvAdapter,
    oboAdapter,
    oboGraphsAdapter,
    owlFunctionalAdapter,
    owlXmlAdapter,
    codegraphAdapter,
    agentTraceAdapter,
    shaclAdapter,
    skosAdapter,
    r2rmlAdapter,
    okfAdapter,
    rifAdapter,
    swrlAdapter,
    xtmAdapter,
    clifAdapter,
    biopaxAdapter,
    rulemlAdapter,
    wikitextAdapter,
    dsnAdapter,
  ]);
}
