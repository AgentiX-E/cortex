/**
 * JSON Lines adapter: one chunk per object line, with scalar fields flattened into cells.
 *
 * ## Why an invalid line is a refusal and not a skipped line
 *
 * A JSONL file with one truncated line — a writer killed mid-append — is the normal failure this
 * format has. Dropping the line yields a bundle that looks complete; refusing it by line number
 * yields a bundle whose caller knows which record is missing and can re-fetch from the cursor. The
 * refusal names the line and nothing is emitted for it.
 *
 * ## Why nested values become JSON text in the cell
 *
 * `cells` is a flat `string → string` map, matching what a CSV row provides so a table profile can
 * read either. A nested object or array keeps its JSON text as the cell value instead of being
 * flattened with invented keys, and null becomes the empty string the same way a missing CSV field
 * does.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { splitLines, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'jsonl';
const VERSION = '1';
const EXTENSIONS = ['.jsonl', '.ndjson'];

type Parsed = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

function parseJson(line: string): Parsed {
  try {
    return { ok: true, value: JSON.parse(line) as unknown };
  } catch {
    return { ok: false };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Content sniff: the first few non-blank lines all parse to JSON objects. */
function sniffJsonl(text: string): boolean {
  const lines = splitLines(text)
    .map((line) => line.text)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) return false;
  return lines.slice(0, 3).every((line) => {
    const parsed = parseJson(line);
    return parsed.ok && isRecord(parsed.value);
  });
}

function cellOf(value: unknown): string {
  if (value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

const detector: FormatDetector = {
  id: 'jsonl-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (sniffJsonl(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.7);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'stable-row-id', 'bitemporal-columns'],
  decode(blob, _ctx): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    const lines = splitLines(text).filter((line) => line.text.trim() !== '');
    if (lines.length === 0) {
      return { chunks, refusals: [refuse('empty', 'jsonl source has no records')] };
    }
    for (const line of lines) {
      const parsed = parseJson(line.text);
      if (!parsed.ok) {
        refusals.push(refuse('decode-failed', `line ${line.index + 1}: not valid JSON`));
        continue;
      }
      if (!isRecord(parsed.value)) {
        refusals.push(refuse('decode-failed', `line ${line.index + 1}: not a JSON object`));
        continue;
      }
      const cells: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed.value)) cells[key] = cellOf(value);
      chunks.push({
        id: `row-${line.index + 1}`,
        kind: 'row',
        span: { start: line.startCp, end: line.endCp },
        text: line.text,
        cells,
      });
    }
    return { chunks, refusals };
  },
};

/** The jsonl adapter's entry, as registered in the built-in table. */
export const jsonlAdapter: AdapterEntry = { detector, decoder };
