/**
 * Markup scanning shared by the html and xml decoders: the code-point index a span addresses and
 * the scan for the `>` that ends a tag.
 *
 * Both decoders emit a chunk whose `span` is a code-point range into the decoded text, so both need
 * the same mapping from UTF-16 indices to code-point indices (an astral character is one code point
 * and two UTF-16 units), and both need a tag end that does not stop at a `>` inside a quoted
 * attribute value. Keeping one copy means a fix to either rule lands in both formats at once.
 */

/** The code-point index of every UTF-16 index of `text`, plus one past the end. */
export function codePointIndex(text: string): number[] {
  const map: number[] = [];
  let cp = 0;
  for (const character of text) {
    for (let unit = 0; unit < character.length; unit += 1) map.push(cp);
    cp += 1;
  }
  map.push(cp);
  return map;
}

/** The index of the `>` that ends the tag starting at `lt`, honouring quoted attribute values. */
export function findTagEnd(text: string, lt: number): number {
  let quote: string | undefined;
  for (let index = lt + 1; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }
  return -1;
}
