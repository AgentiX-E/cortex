/**
 * Small shared pieces every built-in detector needs: how a hint names a format, and how a probe
 * reports acceptance or refusal.
 *
 * The hint rule is deliberately narrow. A `formatHint` is a declaration by the caller and wins; a
 * file extension is a weaker declaration and is only trusted after the hint was silent. Content
 * sniffing lives in each adapter, because what a csv looks like and what a transcript looks like
 * have nothing in common.
 */

import type { ProbeResult, Refusal, RefusalReason, SourceHint } from '../spi/contracts.js';

/** A refusal value with the reason spelled from the closed vocabulary. */
export function refuse(reason: RefusalReason, detail: string): Refusal {
  return { reason, detail };
}

/** The probe every detector returns for a source with no bytes. */
export function emptyProbe(): ProbeResult {
  return { ok: false, refusal: refuse('empty', 'the source has no bytes to probe') };
}

/** The probe a detector returns when neither the hint nor the content matched its format. */
export function mismatch(formatId: string): ProbeResult {
  return { ok: false, refusal: refuse('signature-mismatch', `content does not match ${formatId}`) };
}

/** The probe a detector returns when it recognised the format. */
export function accept(formatId: string, version: string, confidence: number): ProbeResult {
  return { ok: true, formatId, version, encoding: 'utf-8', confidence };
}

/** Whether the caller's hint declares this format, by explicit format name or by file extension. */
export function hintSays(
  hint: SourceHint,
  formatHint: string,
  extensions: readonly string[],
): boolean {
  if (hint.formatHint !== undefined && hint.formatHint.toLowerCase() === formatHint) return true;
  const name = (hint.fileName ?? hint.uri ?? '').toLowerCase();
  return extensions.some((extension) => name.endsWith(extension));
}
