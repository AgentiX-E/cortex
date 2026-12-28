/**
 * RIF adapter: one `symbol` chunk for the directive block and one per accepted RIF sentence,
 * anchored to the statement that wrote it.
 *
 * ## What a RIF document carries as knowledge
 *
 * A RIF Core document is a group of sentences — facts and rules (`head :- body`) with an optional
 * `Forall`/`Exists` quantifier — read against `Prefix`/`Base` abbreviations and `Import`
 * directives. Each sentence becomes one chunk whose labels carry the element kind, the quantifier,
 * the quantified variables and the canonical formula tree as compact JSON with a fixed key order
 * (`RifFormula` in `rules/rif.ts`), so a rule's conclusion and condition or a fact's formula can
 * be rebuilt without re-reading the source text. The directives, when present, become one chunk
 * ahead of the sentences with the prefixes, base IRI and imports as labels.
 *
 * ## How the format is told apart
 *
 * `.rifps`, `.rifxml` and `.rif` by hint (0.97), or by content (0.96): the Presentation Syntax
 * opens with `Document( … )` after comments, and the XML Syntax has a RIF root element
 * (`Document`, `And`, `Atom`, `Frame`, …) bound to the RIF namespace, either literally or through
 * the `&rif;` DTD entity the official files declare. The W3C RIF test-case metadata documents bind
 * the test vocabulary (`http://www.w3.org/2009/10/rif-test#`) and stay XML, and ordinary XML, RDF
 * and Turtle documents never open with a RIF root element.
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
import {
  RIF_NS,
  readRif,
  startsRifPresentation,
  startsRifXml,
  type RifRead,
  type RifSentence,
} from '../../rules/rif.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'rif';
const VERSION = '1';
const EXTENSIONS = ['.rifps', '.rifxml', '.rif'];
const RIF_ROOTS = new Set([
  'Document',
  'And',
  'Or',
  'Implies',
  'Forall',
  'Exists',
  'Atom',
  'Frame',
  'Equal',
  'Member',
  'External',
  'Expr',
  'List',
]);

/** The root element opening tag of an XML text, skipping the declaration, comments and DOCTYPE. */
function rootOpenTag(text: string): string | undefined {
  let at = 0;
  for (;;) {
    while (at < text.length && /\s|\uFEFF/.test(text[at] as string)) at += 1;
    if (text.startsWith('<?', at)) {
      const close = text.indexOf('?>', at + 2);
      if (close === -1) return undefined;
      at = close + 2;
      continue;
    }
    if (text.startsWith('<!--', at)) {
      const close = text.indexOf('-->', at + 4);
      if (close === -1) return undefined;
      at = close + 3;
      continue;
    }
    if (text.startsWith('<!DOCTYPE', at)) {
      let depth = 0;
      let probe = at + 9;
      for (; probe < text.length; probe += 1) {
        const ch = text[probe];
        if (ch === '[') depth += 1;
        else if (ch === ']') depth -= 1;
        else if (ch === '>' && depth <= 0) break;
      }
      if (probe >= text.length) return undefined;
      at = probe + 1;
      continue;
    }
    break;
  }
  if (text[at] !== '<') return undefined;
  const close = text.indexOf('>', at + 1);
  return close === -1 ? undefined : text.slice(at, close + 1);
}

/** True when the XML text's root element is a RIF element bound to the RIF namespace. */
function looksLikeRifXml(text: string): boolean {
  if (!startsRifXml(text)) return false;
  const tag = rootOpenTag(text);
  if (tag === undefined) return false;
  const match = /^<([A-Za-z_][A-Za-z0-9_.-]*)\s([\s\S]*)>$/.exec(tag);
  if (match === null) return false;
  const name = match[1] as string;
  if (!RIF_ROOTS.has(name)) return false;
  const attrs = match[2] as string;
  return (
    attrs.includes(`xmlns="${RIF_NS}"`) ||
    attrs.includes(`xmlns='${RIF_NS}'`) ||
    attrs.includes('xmlns="&rif;"') ||
    attrs.includes("xmlns='&rif;'")
  );
}

const detector: FormatDetector = {
  id: 'rif-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    const text = utf8Text(bytes);
    if (looksLikeRifXml(text) || startsRifPresentation(text)) {
      return accept(FORMAT_ID, VERSION, 0.96);
    }
    return mismatch(FORMAT_ID);
  },
};

function sentenceLabels(sentence: RifSentence, syntax: RifRead['syntax']): Record<string, string> {
  const labels: Record<string, string> = {
    rifElement: sentence.element,
    rifIndex: String(sentence.ordinal),
    rifQuantifier: sentence.quantifier,
    rifSyntax: syntax,
  };
  if (sentence.variables.length > 0) labels['rifVariables'] = sentence.variables.join(' ');
  if (sentence.element === 'rule') {
    labels['rifHead'] = JSON.stringify(sentence.head);
    labels['rifBody'] = JSON.stringify(sentence.body);
  } else {
    labels['rifFormula'] = JSON.stringify(sentence.formula);
  }
  return labels;
}

function directiveLabels(read: RifRead): Record<string, string> {
  const labels: Record<string, string> = {
    rifElement: 'directives',
    rifSyntax: read.syntax,
  };
  if (read.prefixes.length > 0) labels['rifPrefixes'] = JSON.stringify(read.prefixes);
  if (read.base !== undefined) labels['rifBase'] = read.base;
  if (read.imports.length > 0) labels['rifImports'] = JSON.stringify(read.imports);
  return labels;
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'rif source has no content')] };
    }
    const read = readRif(text);
    if (read.failure !== undefined) {
      return { chunks: [], refusals: [refuse('decode-failed', `rif: ${read.failure}`)] };
    }
    const chunks: NormalisedChunk[] = [];
    if (read.directiveSpan !== undefined) {
      const span = read.directiveSpan;
      chunks.push({
        id: 'directives',
        kind: 'symbol',
        span,
        text: sliceCodePoints(text, span.start, span.end),
        labels: directiveLabels(read),
      });
    }
    for (const sentence of read.sentences) {
      chunks.push({
        id: `sentence-${sentence.ordinal}`,
        kind: 'symbol',
        span: sentence.span,
        text: sliceCodePoints(text, sentence.span.start, sentence.span.end),
        labels: sentenceLabels(sentence, read.syntax),
      });
    }
    const refusals: Refusal[] = read.failures.map((message) =>
      refuse('decode-failed', `rif: ${message}`),
    );
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'rif source declares no sentences'));
    }
    return { chunks, refusals };
  },
};

/** The RIF adapter's entry, as registered in the built-in table. */
export const rifAdapter: AdapterEntry = { detector, decoder };
