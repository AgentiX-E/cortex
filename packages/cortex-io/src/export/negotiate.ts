/**
 * Content negotiation over the export catalog (RFC 9110 `Accept`, RFC 6906 `profile`).
 *
 * The negotiator is a pure function from an `Accept` header value and an optional input kind to
 * one catalog row, so a server can decide what to send before it renders anything and a test can
 * assert the decision without starting one.
 *
 * Rules, in the order that makes same-mediatype formats separable:
 *
 * 1. A candidate is eligible when its `inputKinds` contains the caller's kind (when one is given).
 *    That keeps `text/csv` from being ambiguous between a table export and a SPARQL result export.
 * 2. A media range matches a candidate when type and subtype match or are `*`, and when a `profile`
 *    parameter in the range equals the candidate's profile. A range without a profile does not
 *    match a profiled candidate unless it is a wildcard (`* *`), so `text/turtle` chooses Turtle
 *    and not SKOS/SHACL, which share the type.
 * 3. Among matching ranges each candidate takes the highest q, then the highest specificity. A q of
 *    zero excludes a range.
 * 4. Between candidates the same order wins, with catalog order as the final tie-break, so the
 *    result is deterministic.
 */

import { EXPORT_CATALOG_ROWS } from './catalog.js';
import type { ExportFormat, ExportFormatInfo, InputKind } from './model.js';

export type AcceptRange = {
  readonly type: string;
  readonly subtype: string;
  readonly q: number;
  readonly profile?: string;
};

export type NegotiatedExport = {
  readonly format: ExportFormat;
  readonly mediaType: string;
  readonly variant: string;
  readonly q: number;
};

/**
 * Parse an `Accept` value into media ranges. A malformed range (no slash, an empty side) is
 * dropped rather than guessed at; an unparseable q value is treated as zero, which excludes it.
 */
export function parseAccept(header: string | undefined): readonly AcceptRange[] {
  if (header === undefined) return [];
  const ranges: AcceptRange[] = [];
  for (const raw of header.split(',')) {
    const segments = raw.split(';').map((segment) => segment.trim());
    const media = segments[0] as string;
    const slash = media.indexOf('/');
    if (slash <= 0 || slash === media.length - 1) continue;
    const type = media.slice(0, slash).trim().toLowerCase();
    const subtype = media
      .slice(slash + 1)
      .trim()
      .toLowerCase();
    if (subtype.includes('/')) continue;
    let q = 1;
    let profile: string | undefined;
    for (const parameter of segments.slice(1)) {
      const eq = parameter.indexOf('=');
      if (eq === -1) continue;
      const key = parameter.slice(0, eq).trim().toLowerCase();
      let value = parameter.slice(eq + 1).trim();
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"'))
        value = value.slice(1, -1);
      if (key === 'q') {
        const parsed = Number.parseFloat(value);
        q = Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0;
      } else if (key === 'profile') {
        profile = value;
      }
    }
    ranges.push({ type, subtype, q, ...(profile === undefined ? {} : { profile }) });
  }
  return ranges;
}

/** The specificity of one range against a candidate: concrete type > concrete subtype > profile. */
function specificityOf(range: AcceptRange, type: string, subtype: string): number {
  return (
    (range.type !== '*' && range.type === type ? 4 : 0) +
    (range.subtype !== '*' && range.subtype === subtype ? 2 : 0) +
    (range.profile === undefined ? 0 : 1)
  );
}

function matches(
  range: AcceptRange,
  row: ExportFormatInfo,
  type: string,
  subtype: string,
): boolean {
  if (range.type !== '*' && range.type !== type) return false;
  if (range.subtype !== '*' && range.subtype !== subtype) return false;
  if (range.profile !== undefined) return row.profile === range.profile;
  if (row.profile !== undefined && !(range.type === '*' && range.subtype === '*')) return false;
  return true;
}

/**
 * Choose one export for an `Accept` header. Returns `undefined` when nothing matches (the caller
 * may then serve a default or a 406); `options.variant` is returned as given for the caller to
 * validate against the chosen format.
 */
export function negotiate(
  accept: string | undefined,
  options?: { readonly kind?: InputKind; readonly variant?: string },
): NegotiatedExport | undefined {
  const ranges = parseAccept(accept);
  if (ranges.length === 0) return undefined;
  let best: { row: ExportFormatInfo; q: number; specificity: number } | undefined;
  for (const row of EXPORT_CATALOG_ROWS) {
    if (options?.kind !== undefined && !row.inputKinds.includes(options.kind)) continue;
    const slash = row.mediaType.indexOf('/');
    const type = row.mediaType.slice(0, slash);
    const subtype = row.mediaType.slice(slash + 1);
    let candidate: { q: number; specificity: number } | undefined;
    for (const range of ranges) {
      if (range.q === 0) continue;
      if (!matches(range, row, type, subtype)) continue;
      const specificity = specificityOf(range, type, subtype);
      if (
        candidate === undefined ||
        range.q > candidate.q ||
        (range.q === candidate.q && specificity > candidate.specificity)
      ) {
        candidate = { q: range.q, specificity };
      }
    }
    if (candidate === undefined) continue;
    if (
      best === undefined ||
      candidate.q > best.q ||
      (candidate.q === best.q && candidate.specificity > best.specificity)
    ) {
      best = { row, q: candidate.q, specificity: candidate.specificity };
    }
  }
  if (best === undefined) return undefined;
  return {
    format: best.row.format,
    mediaType: best.row.mediaType,
    variant: options?.variant ?? best.row.variants[0],
    q: best.q,
  };
}
