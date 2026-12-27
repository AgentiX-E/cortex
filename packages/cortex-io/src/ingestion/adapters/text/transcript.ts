/**
 * Transcript adapter: one chunk per `role: text` line, with the role kept as a label.
 *
 * ## Why role is a label and not a field of the chunk
 *
 * The memory kernel already has a notion of who a turn belongs to; duplicating it into a bespoke
 * field here would create a second spelling of "user" that a later stage has to reconcile. A label
 * travels into the anchor's evidence without claiming to be that kernel's field. The closed role
 * vocabulary (`user`, `assistant`, `system`, `tool`) is what the sniff accepts, and a line outside
 * it is refused rather than coerced to the nearest role.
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

const FORMAT_ID = 'transcript';
const VERSION = '1';
const EXTENSIONS = ['.transcript.txt', '.chat.txt'];
const TURN = /^(user|assistant|system|tool)\s*:\s*(.*)$/i;

/** Content sniff: every non-blank line is a turn in the closed role vocabulary. */
function sniffTranscript(text: string): boolean {
  const lines = splitLines(text)
    .map((line) => line.text)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) return false;
  return lines.every((line) => TURN.test(line));
}

const detector: FormatDetector = {
  id: 'transcript-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (sniffTranscript(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.75);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob, _ctx): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    const lines = splitLines(text).filter((line) => line.text.trim() !== '');
    if (lines.length === 0) {
      return { chunks, refusals: [refuse('empty', 'transcript source has no turns')] };
    }
    let turn = 0;
    for (const line of lines) {
      const match = TURN.exec(line.text);
      if (match === null) {
        refusals.push(refuse('decode-failed', `line ${line.index + 1}: not a transcript turn`));
        continue;
      }
      turn += 1;
      chunks.push({
        id: `turn-${turn}`,
        kind: 'turn',
        span: { start: line.startCp, end: line.endCp },
        text: line.text,
        labels: { role: (match[1] as string).toLowerCase() },
      });
    }
    return { chunks, refusals };
  },
};

/** The transcript adapter's entry, as registered in the built-in table. */
export const transcriptAdapter: AdapterEntry = { detector, decoder };
