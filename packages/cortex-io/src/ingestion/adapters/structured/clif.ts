/**
 * Common Logic adapter: one `block` chunk per `cl-text` header and per `cl-module` header, one
 * `symbol` chunk per accepted sentence, each anchored to the S-expression that stated it.
 *
 * ## What a Common Logic document carries as knowledge
 *
 * A Common Logic document (ISO/IEC 24707) is a set of sentences in the CLIF or KIF dialect over
 * names, variables, literals, function applications and the connectives `and`, `or`, `not`,
 * `if`/`=>`, `iff`/`<=>` and the quantifiers `forall`/`exists`. A text may declare its name and
 * imports (`cl-text`, `cl-imports`), group sentences in modules (`cl-module`) and annotate them
 * (`cl-comment`). Each accepted sentence becomes one chunk whose labels carry the dialect, the
 * sentence ordinal, its variables and the canonical formula tree (`ClifFormula` in
 * `clauses/common-logic.ts`) as compact JSON. A sentence the reader refuses is a named refusal
 * and the other sentences still decode.
 *
 * ## How the format is told apart
 *
 * `.clif` and `.kif` by hint (0.97), or by content (0.96): a Common Logic text has the `cl-*`
 * envelope or a quantifier over a parenthesised variable list together with a connective in
 * functional position. Plain Lisp data, XML and the RIF/SWRL syntaxes do not carry both.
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
  looksLikeClif,
  readClif,
  type ClifRead,
  type ClifSentence,
} from '../../clauses/common-logic.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'clif';
const VERSION = '1';
const EXTENSIONS = ['.clif', '.kif'];

const detector: FormatDetector = {
  id: 'clif-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    const declaredKif = hint.formatHint?.toLowerCase() === 'kif';
    if (declaredKif || hintSays(hint, FORMAT_ID, EXTENSIONS)) {
      return accept(FORMAT_ID, VERSION, 0.97);
    }
    if (looksLikeClif(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.96);
    return mismatch(FORMAT_ID);
  },
};

type DocumentRead = Extract<ClifRead, { status: 'document' }>;

function sentenceLabels(sentence: ClifSentence, syntax: string): Record<string, string> {
  const labels: Record<string, string> = {
    clifElement: 'sentence',
    clifIndex: String(sentence.ordinal),
    clifSyntax: syntax,
    clifFormula: JSON.stringify(sentence.formula),
  };
  if (sentence.variables.length > 0) labels['clifVariables'] = sentence.variables.join(' ');
  if (sentence.module !== undefined) labels['clifModule'] = sentence.module;
  return labels;
}

function headerLabels(
  element: 'text' | 'module',
  read: DocumentRead,
  name: string | undefined,
  imports: readonly string[],
): Record<string, string> {
  const labels: Record<string, string> = {
    clifElement: element,
    clifSyntax: read.syntax,
  };
  if (name !== undefined) labels['clifName'] = name;
  if (imports.length > 0) labels['clifImports'] = JSON.stringify(imports);
  return labels;
}

function documentChunks(read: DocumentRead, text: string): NormalisedChunk[] {
  const chunks: NormalisedChunk[] = [];
  const docImports = read.imports
    .filter((entry) => entry.module === undefined)
    .map((entry) => entry.href);
  if (read.textSpan !== undefined) {
    chunks.push({
      id: 'text',
      kind: 'block',
      span: read.textSpan,
      text: sliceCodePoints(text, read.textSpan.start, read.textSpan.end),
      labels: headerLabels('text', read, read.name, docImports),
    });
  }
  read.modules.forEach((module, index) => {
    const imports = read.imports
      .filter((entry) => entry.module === module.name)
      .map((entry) => entry.href);
    chunks.push({
      id: `module-${index + 1}`,
      kind: 'block',
      span: module.span,
      text: sliceCodePoints(text, module.span.start, module.span.end),
      labels: headerLabels('module', read, module.name, imports),
    });
  });
  for (const sentence of read.sentences) {
    chunks.push({
      id: `sentence-${sentence.ordinal}`,
      kind: 'symbol',
      span: sentence.span,
      text: sliceCodePoints(text, sentence.span.start, sentence.span.end),
      labels: sentenceLabels(sentence, read.syntax),
    });
  }
  chunks.sort((left, right) => left.span.start - right.span.start);
  return chunks;
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const read = readClif(text);
    if (read.status === 'failure') {
      return { chunks: [], refusals: [refuse('decode-failed', `clif: ${read.failure}`)] };
    }
    if (read.status === 'empty') {
      return { chunks: [], refusals: [refuse('empty', 'clif source has no content')] };
    }
    const chunks = documentChunks(read, text);
    const refusals: Refusal[] = read.failures.map((message) =>
      refuse('decode-failed', `clif: ${message}`),
    );
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'clif source declares no sentences'));
    }
    return { chunks, refusals };
  },
};

/** The Common Logic adapter's entry, as registered in the built-in table. */
export const clifAdapter: AdapterEntry = { detector, decoder };
