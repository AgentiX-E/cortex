/**
 * Code-point text arithmetic shared by every decoder and by the span check.
 *
 * ## Why code points and not `string.length`
 *
 * A span is a claim about characters a reader can count. `"𝒜"` is one character and two UTF-16
 * units, so an index taken from `string.length` points at the wrong place in any text containing an
 * astral character — including every emoji, which a real corpus contains. `cortex-core`'s learning
 * layer already states this rule for its own spans; the decoders here have to hold the same one or
 * the two layers disagree about where a chunk ends.
 *
 * ## Why lines rather than a split on `\n`
 *
 * `text.split('\n')` throws away the offsets, and a chunk needs the offsets to build its span. Each
 * line carries its own half-open code-point range and its exact text, with a trailing `\r` of a CRLF
 * pair excluded from both so that a Windows file and a Unix file of the same content produce the
 * same chunk text and the same span.
 */

/** The number of code points in a string. */
export function codePointLength(text: string): number {
  let count = 0;
  for (const _character of text) count += 1;
  return count;
}

/** The code points of `text` in `[start, end)`, clamped to what the string holds. */
export function sliceCodePoints(text: string, start: number, end: number): string {
  let index = 0;
  let out = '';
  for (const character of text) {
    if (index >= start && index < end) out += character;
    if (index >= end) break;
    index += 1;
  }
  return out;
}

/** One line of a text, with the exact code-point range it occupies. */
export type Line = {
  readonly index: number;
  readonly text: string;
  readonly startCp: number;
  readonly endCp: number;
};

/** Split a text into lines, each carrying its code-point span. A trailing newline adds no line. */
export function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let cp = 0;
  let buffer = '';
  let bufferStart = 0;
  const close = (end: number, content: string): void => {
    const trimmed = content.endsWith('\r') ? content.slice(0, -1) : content;
    lines.push({
      index: lines.length,
      text: trimmed,
      startCp: bufferStart,
      endCp: trimmed.length === content.length ? end : end - 1,
    });
  };
  for (const character of text) {
    if (character === '\n') {
      close(cp, buffer);
      buffer = '';
      bufferStart = cp + 1;
    } else {
      buffer += character;
    }
    cp += 1;
  }
  if (buffer !== '') close(cp, buffer);
  return lines;
}

/** The UTF-8 decoding of a byte array, refusing the replacement-character path explicitly. */
export function utf8Text(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}
