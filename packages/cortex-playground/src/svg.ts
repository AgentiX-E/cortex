/**
 * Server-side SVG primitives shared by the portal's three diagrams.
 *
 * ## Why the diagrams are plain server-rendered SVG
 *
 * The portal is script-free by contract: every page is one static document under a denying Content
 * Security Policy, and that contract is what makes a page a reading rather than a program. A
 * diagram drawn on the server keeps the contract — no layout engine, no canvas, no client-side
 * graph library — and gains two properties a browser-side renderer does not have: the same reading
 * always produces the same markup, and the picture is present in the page source a reader or a test
 * can inspect.
 *
 * ## What is shared and what is not
 *
 * This module carries only the parts that would otherwise be copied three times: escaping (the
 * same five characters as HTML), deterministic number formatting (coordinates reach the markup as
 * short literals, never as engine-dependent decimals), text fitting against a fixed average glyph
 * advance, and the document frame that gives each drawing its accessible name. Layout belongs to
 * each diagram's own module.
 *
 * ## Accessibility
 *
 * Each `<svg>` carries `role="img"`, a `<title>` and a `<desc>`, wired by `aria-labelledby`. That
 * is the pattern the W3C WAI image tutorial states for inline SVG (a title referenced from
 * `aria-labelledby`, with anything longer than a short phrase going to a description), and it is
 * what makes a diagram a labelled graphic to assistive technology instead of a pile of shapes. The
 * `<title>` element inside each node group serves the sighted reader: a truncated label shows its
 * full source text on hover, the same way the page prints it in the list below.
 *
 * ## Safety
 *
 * Every value interpolated from a source document passes through {@link escapeHtml}; the markup
 * this module emits has no script, no event handler, no external reference and no `href`. A label
 * that reads `<script>` reaches the page as text.
 */

import { escapeHtml } from './components.js';

/**
 * Average advance of one glyph in the portal's 11px system font, in user units.
 *
 * A browser measures real glyphs; this module cannot. Using one conservative advance for fitting
 * means a label is cut at a deterministic character count that leaves room in the widest 11px
 * glyph the page asks for, rather than a layout that depends on which font a reader installed.
 */
const GLYPH_WIDTH = 6.4;

/** The id grammar a drawing may use: it prefixes the title and description element ids. */
const DOCUMENT_ID = /^[a-z][a-z0-9-]*$/;

/**
 * Format a coordinate for SVG markup: finite, non-negative sign kept, at most one decimal place.
 *
 * Throws on a non-finite number instead of writing `NaN` into an attribute, because a `NaN`
 * coordinate is a diagram the browser silently drops parts of, not an error a reader can see.
 */
export function numberText(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`svg coordinates must be finite, received ${String(value)}`);
  }
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Fit source text to a width in user units: text that fits is returned unchanged, and a longer one
 * is cut on a code point boundary with a trailing ellipsis. The result never exceeds the width at
 * the assumed glyph advance, and never splits a surrogate pair.
 */
export function fitText(text: string, width: number): string {
  const limit = Math.max(1, Math.floor(width / GLYPH_WIDTH));
  const points = Array.from(text);
  if (points.length <= limit) return text;
  return `${points.slice(0, limit - 1).join('')}…`;
}

/**
 * The local name of an IRI: the text after its last `#` or `/`. An IRI with nothing after the
 * separator, or with neither separator, is returned whole.
 */
export function localName(iri: string): string {
  const cut = Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/'));
  if (cut === -1) return iri;
  const name = iri.slice(cut + 1);
  return name === '' ? iri : name;
}

/** What one SVG document frame needs: its accessible name, description, size and body. */
export type SvgDocumentOptions = {
  /** Lower-case identifier prefix for the title and description element ids. */
  readonly id: string;
  /** The short accessible name. */
  readonly title: string;
  /** The longer description, including counts and any omission the drawing makes. */
  readonly description: string;
  readonly width: number;
  readonly height: number;
  /** The drawing's own markup; every interpolated value is the caller's escaping duty. */
  readonly body: string;
};

/**
 * Frame one drawing as an inline SVG document.
 *
 * The view box and the declared size are the same box: the stylesheet scales the drawing to the
 * page width and keeps its aspect ratio, while a viewer without CSS still sees the intended size.
 */
export function svgDocument(options: SvgDocumentOptions): string {
  if (!DOCUMENT_ID.test(options.id)) {
    throw new Error(`svg document id "${options.id}" is not a lower-case identifier`);
  }
  if (!(options.width > 0) || !(options.height > 0)) {
    throw new Error('svg document dimensions must be positive');
  }
  const width = numberText(options.width);
  const height = numberText(options.height);
  const titleId = `${options.id}-title`;
  const descriptionId = `${options.id}-desc`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" class="pg-svg" viewBox="0 0 ${width} ${height}" ` +
    `width="${width}" height="${height}" role="img" aria-labelledby="${titleId} ${descriptionId}" ` +
    'focusable="false">\n' +
    `<title id="${titleId}">${escapeHtml(options.title)}</title>\n` +
    `<desc id="${descriptionId}">${escapeHtml(options.description)}</desc>\n` +
    `${options.body}</svg>`
  );
}
