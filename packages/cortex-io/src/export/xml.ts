/**
 * The two XML rules every XML exporter in this package needs: escaping text and refusing the C0
 * controls XML 1.0 cannot carry.
 *
 * Kept in one place so RDF/XML and OWL/XML cannot disagree about which character set they accept;
 * a character that one refuses and the other silently drops would be the same document read two
 * ways.
 */

import { ExportError } from './model.js';

/** The three C0 controls XML 1.0 allows as white space; every other C0 control is refused. */
const ALLOWED_CONTROLS = new Set([0x09, 0x0a, 0x0d]);

function firstIllegalControl(value: string): number | undefined {
  for (let at = 0; at < value.length; at += 1) {
    const code = value.charCodeAt(at);
    if (code < 0x20 && !ALLOWED_CONTROLS.has(code)) return code;
  }
  return undefined;
}

export function xmlEscape(value: string): string {
  const code = firstIllegalControl(value);
  if (code !== undefined) {
    throw new ExportError(
      'invalid-input',
      `text contains U+${code.toString(16).toUpperCase().padStart(4, '0')}, which XML 1.0 cannot carry`,
    );
  }
  // A raw carriage return is normalised to LF by every XML 1.0 parser (section 2.11), which would
  // silently change a literal; the character reference keeps the code point intact.
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\r', '&#13;');
}
