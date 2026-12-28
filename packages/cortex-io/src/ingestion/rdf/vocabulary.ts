/**
 * Vocabulary probes shared by the domain projections over Turtle (`skos`, `shacl`).
 *
 * ## What a probe has to answer, and what it must not decide
 *
 * A SKOS vocabulary and a SHACL shapes graph are both Turtle documents that bind a well-known
 * namespace and state terms from it. The detector's question is narrow: does this text bind the
 * namespace with a prefix and use one of the vocabulary's terms through it (or as a full IRI)?
 * The question of whether the document is *valid* Turtle is the decoder's, so the probe refuses to
 * claim a text whose token stream holds a TriG graph block or cannot be tokenized at all — a
 * shapes graph written in TriG is not a Turtle shapes graph, and claiming it would only turn a
 * `signature-mismatch` into a decode refusal from the wrong format.
 *
 * The scan is textual on purpose: a probe runs against every candidate format for every source,
 * and tokenizing a large Turtle file to answer a confidence question would cost the ingest path
 * more than the answer is worth. Decoding the document is where the tokenizer runs. Before a
 * probe reads prefixes or terms, comments and string literals are blanked out, so a shape
 * discussed in a `#` comment (`sh:property` in a validation-report fixture) or named inside a
 * literal does not make the document claim the vocabulary; only a prefix declaration or a term
 * written in syntax does.
 */

import { tokenize } from './turtle.js';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The text with `#` comments and quoted string literals blanked out, keeping line breaks, IRI
 * references, prefixed names, keywords and punctuation. A short or long quote run is matched by
 * its own delimiter, so `"..."`, `'...'`, `"""..."""` and `'''...'''` each close correctly, and
 * backslash escapes stay inside the literal. An unterminated literal blanks through end of text.
 */
function maskedTurtleText(text: string, maskIris = false): string {
  const chars = Array.from(text);
  const out: string[] = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i] as string;
    if (ch === '#') {
      while (i < chars.length && chars[i] !== '\n') {
        out.push(' ');
        i += 1;
      }
      continue;
    }
    if (ch === '<') {
      out.push(ch);
      i += 1;
      while (i < chars.length) {
        const c = chars[i] as string;
        i += 1;
        if (c === '\\') {
          out.push(maskIris ? ' ' : c);
          out.push(maskIris ? ' ' : (chars[i] as string));
          i += 1;
          continue;
        }
        if (c === '>' || c === '\n') {
          out.push(c);
          break;
        }
        out.push(maskIris ? ' ' : c);
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const triple = chars[i + 1] === ch && chars[i + 2] === ch;
      const quote = triple ? ch + ch + ch : ch;
      out.push(' ');
      i += quote.length;
      while (i < chars.length) {
        const c = chars[i] as string;
        if (c === '\\' && i + 1 < chars.length) {
          out.push(' ', ' ');
          i += 2;
          continue;
        }
        if (chars.slice(i, i + quote.length).join('') === quote) {
          out.push(' ');
          i += quote.length;
          break;
        }
        out.push(c === '\n' ? '\n' : ' ');
        i += 1;
      }
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join('');
}

function prefixesIn(text: string, namespace: string): string[] {
  const pattern = new RegExp(
    `(?:@prefix|PREFIX)\\s+([A-Za-z][A-Za-z0-9_-]*)?:\\s*<${escapeRegExp(namespace)}>`,
    'gi',
  );
  const prefixes = new Set<string>();
  for (const match of text.matchAll(pattern)) prefixes.add(match[1] ?? '');
  return [...prefixes];
}

/** Every prefix the text binds to `namespace` through `@prefix` or SPARQL-style `PREFIX`. */
function vocabularyPrefixes(text: string, namespace: string): string[] {
  return prefixesIn(maskedTurtleText(text), namespace);
}

/**
 * True when the text uses one of `terms` under a prefix bound to `namespace`, or writes the term
 * as a full IRI. Term matching respects name boundaries, so `sh:property` never matches
 * `sh:propertyShape`. Comments and string literals are ignored.
 */
export function mentionsVocabularyTerm(
  text: string,
  namespace: string,
  terms: readonly string[],
): boolean {
  const visible = maskedTurtleText(text);
  for (const term of terms) {
    if (visible.includes(`<${namespace}${term}>`)) return true;
  }
  const prefixes = vocabularyPrefixes(text, namespace);
  if (prefixes.length === 0) return false;
  const code = maskedTurtleText(text, true);
  for (const prefix of prefixes) {
    for (const term of terms) {
      const pattern = new RegExp(
        `(?:^|[^A-Za-z0-9_:-])${escapeRegExp(prefix)}:${term}(?![A-Za-z0-9_-])`,
      );
      if (pattern.test(code)) return true;
    }
  }
  return false;
}

/**
 * True when the text holds a `{` graph block (TriG surface) or cannot be tokenized as Turtle; a
 * domain projection over Turtle declines to claim either.
 */
export function outsideTurtleProjection(text: string): boolean {
  try {
    return tokenize(Array.from(text)).some(
      (token) => token.kind === 'punct' && token.value === '{',
    );
  } catch {
    return true;
  }
}
