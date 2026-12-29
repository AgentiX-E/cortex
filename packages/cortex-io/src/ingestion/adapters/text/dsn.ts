/**
 * DSN adapter: one `block` chunk per INI section header and one `symbol` chunk per descriptor
 * parameter, each anchored to the text that stated it; a credential value is never part of a
 * chunk.
 *
 * ## What a data-source descriptor carries as knowledge
 *
 * A DSN says how a client reaches a data source: a connection URI (`postgresql://…`,
 * `jdbc:postgresql://…`, `redis://…`, `sqlite:///…`), a connection string (`Server=…;Database=…`)
 * or an ODBC `.dsn`/`odbc.ini` section file. The unit a reader looks for is the parameter — one
 * host, one database, one option — so each parameter becomes its own `symbol` chunk whose labels
 * carry `dsnForm`, `dsnKey`, `dsnCategory` and, when it is not a credential, `dsnValue`. INI
 * section headers also become `block` chunks labelled `dsnElement=section` and `dsnSection`.
 *
 * ## What is never read into a chunk
 *
 * A credential parameter carries `dsnSecret=present` and no value, and its span anchors only the
 * key token (or, for a URI userinfo password, the `:` separator), so the secret never appears in
 * a chunk's text, labels, id or refusal detail. Refusals name the construct, never the value.
 *
 * ## How the format is told apart
 *
 * `.dsn`, `.odbc.ini` and `odbc.ini` by hint (0.97), or by content (0.95): a known-scheme
 * connection URI, an INI file carrying an ODBC/DSN section or a recognised data-source key, or
 * a connection string with at least one recognised key. Generic `key=value` config, generic INI
 * sections, web URLs and SQL stay theirs.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { looksLikeDsn, readDsn, type DsnParameter, type DsnSection } from '../../text/dsn.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'dsn';
const VERSION = '1';
const EXTENSIONS = ['.dsn', '.odbc.ini', 'odbc.ini'];

const detector: FormatDetector = {
  id: 'dsn-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    if (looksLikeDsn(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.95);
    return mismatch(FORMAT_ID);
  },
};

function sectionChunk(section: DsnSection, text: string): NormalisedChunk {
  return {
    id: `section-${String(section.ordinal)}`,
    kind: 'block',
    span: section.span,
    text: sliceCodePoints(text, section.span.start, section.span.end),
    labels: { dsnElement: 'section', dsnSection: section.name },
  };
}

function parameterChunk(parameter: DsnParameter, text: string): NormalisedChunk {
  const labels: Record<string, string> = {
    dsnElement: 'parameter',
    dsnForm: parameter.form,
    dsnKey: parameter.key,
    dsnCategory: parameter.category,
  };
  if (parameter.secret) labels['dsnSecret'] = 'present';
  else labels['dsnValue'] = parameter.value as string;
  if (parameter.section !== undefined) labels['dsnSection'] = parameter.section;
  return {
    id: `param-${String(parameter.ordinal)}`,
    kind: 'symbol',
    span: parameter.span,
    text: sliceCodePoints(text, parameter.span.start, parameter.span.end),
    labels,
  };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const read = readDsn(text);
    if (read.status === 'empty') {
      return { chunks: [], refusals: [refuse('empty', 'dsn source has no content')] };
    }
    if (read.status === 'failure') {
      return { chunks: [], refusals: [refuse('decode-failed', `dsn: ${read.failure}`)] };
    }
    const chunks: NormalisedChunk[] = [
      ...read.sections.map((section) => sectionChunk(section, text)),
      ...read.parameters.map((parameter) => parameterChunk(parameter, text)),
    ];
    chunks.sort((left, right) => left.span.start - right.span.start);
    const refusals: Refusal[] = read.failures.map((failure) =>
      refuse('decode-failed', `dsn: ${failure}`),
    );
    return { chunks, refusals };
  },
};

/** The DSN adapter's entry, as registered in the built-in table. */
export const dsnAdapter: AdapterEntry = { detector, decoder };
