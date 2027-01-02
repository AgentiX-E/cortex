/**
 * Turtle 1.1 adapter: one `symbol` chunk per triple, anchored to the raw slice that stated it and
 * labelled with the resolved subject, predicate and object.
 *
 * ## What a Turtle document carries as knowledge
 *
 * A `.ttl` file is a set of RDF statements written in a compact surface syntax: prefix and base
 * directives, then subject blocks with `;`-separated predicates, `,`-separated objects, `a` for
 * `rdf:type`, and literals in short or long form. The knowledge unit is the triple, so each
 * predicate-object pair becomes one chunk: its `labels` carry the full resolved subject, predicate
 * and object (plus `objectDatatype` / `objectLanguage` when the object is a typed or tagged
 * literal), and its `span` covers the exact code points that stated it — the subject through the
 * object for the first triple of a block, the predicate through the object after `;`, the object
 * alone after `,`. Triples expanded from a bracketed property list or collection anchor to the
 * bracketed expression that stated them. The slice is checked against `sliceCodePoints`, so
 * evidence stays re-readable and code-point exact.
 *
 * ## A tokenizer and a hand-written parser, not a parser dependency
 *
 * The package ships zero runtime dependencies and every decoder is held to 100% statement, branch,
 * function and line coverage, which a general Turtle parser's escape and collection matrix cannot
 * satisfy from a subset. The tokenizer works on code points so spans count characters the way a
 * reader does, and a recursive descent parses directives and statements. Supported surface:
 * `@prefix`/`@base` and SPARQL-style `PREFIX`/`BASE`, IRIREF with `\u`/`\U` escapes and RFC 3986
 * reference resolution against the base, full PN_CHARS_BASE/PN_CHARS prefixed names with `%XX`
 * percent escapes and PN_LOCAL_ESC local escapes, Unicode blank node labels, anonymous `[]`,
 * `[ predicateObjectList ]` blank-node property lists (including standalone statements),
 * `( object* )` collections desugared into rdf:first/rdf:rest chains, `a`, `;`, `,`, `.`, short and
 * long strings with escapes (triple-quoted in either quote character), language tags, `^^`
 * datatypes, and integer, decimal, double and boolean literals.
 *
 * ## What is refused by name instead of guessed
 *
 * A literal subject, an unknown prefix, a relative IRI with no base, an invalid escape in a
 * prefixed name, a dash-start local part, an unclosed collection or property list, a stray quote
 * after a long string, and every malformed run are `decode-failed` refusals named `turtle: …`. A
 * statement that fails is refused as a unit and decoding resumes after its terminating `.`, so one
 * bad statement does not discard the triples around it. A tokenizer failure (an unterminated
 * string or IRI, an illegal escape, a stray character) refuses the whole source because no later
 * offset can be trusted. RDF semantics — blank node identity across documents, language-tag
 * normalisation, datatype validity — are deliberately left to `cortex-core`.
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
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';
import { isAbsoluteIri } from '../../text/iri.js';
import {
  type TurtleFailure,
  fail,
  iriTerm,
  parseAnonymous,
  parseDirective,
  parseStatement,
  readTurtle,
  tokenize,
  type Parser,
  type ParsedTriple,
  type Term,
  type Token,
} from '../../rdf/turtle.js';
import { tripleLabelJson } from '../../rdf/term-label.js';

const FORMAT_ID = 'turtle';
const VERSION = '1';
const EXTENSIONS = ['.ttl', '.turtle'];

/** Content sniff: a directive, or a subject followed by a predicate, at the start of the text. */
function looksLikeTurtle(text: string): boolean {
  const trimmed = text.trimStart();
  if (/^@(?:prefix|base)\b/.test(trimmed)) return true;
  if (/^(?:PREFIX|BASE)\s/i.test(trimmed)) return true;
  return /^(?:<[^>\s]+>|_:[A-Za-z0-9_]+)\s+(?:<[^>\s]+>|a\s)/.test(trimmed);
}

const detector: FormatDetector = {
  id: 'turtle-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeTurtle(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.85);
    return mismatch(FORMAT_ID);
  },
};

function labelsOf(triple: ParsedTriple): Record<string, string> {
  return {
    subject: triple.subject.text,
    predicate: triple.predicate.text,
    object: triple.object.text,
    objectKind: triple.object.kind,
    ...(triple.object.datatype === undefined ? {} : { objectDatatype: triple.object.datatype }),
    ...(triple.object.language === undefined ? {} : { objectLanguage: triple.object.language }),
    ...(triple.object.direction === undefined ? {} : { objectDirection: triple.object.direction }),
    ...(triple.object.triple === undefined
      ? {}
      : { objectTriple: tripleLabelJson(triple.object.triple) }),
  };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'turtle source has no content')] };
    }
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const read = readTurtle(text, base);
    if (read.tokenFailure !== undefined) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `turtle: ${read.tokenFailure}`)],
      };
    }
    if (read.empty) {
      return { chunks: [], refusals: [refuse('empty', 'turtle source has no triples')] };
    }
    const chunks: NormalisedChunk[] = read.triples.map((triple, index) => ({
      id: `triple-${index + 1}`,
      kind: 'symbol',
      span: { start: triple.spanStart, end: triple.spanEnd },
      text: sliceCodePoints(text, triple.spanStart, triple.spanEnd),
      labels: labelsOf(triple),
    }));
    const refusals: Refusal[] = read.failures.map((message) =>
      refuse('decode-failed', `turtle: ${message}`),
    );
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'turtle source has no triples'));
    }
    return { chunks, refusals };
  },
};

/** The turtle adapter's entry, as registered in the built-in table. */
export const turtleAdapter: AdapterEntry = { detector, decoder };

/** Content sniff for TriG: a tokenizable document that contains at least one `{` block. */
function looksLikeTrig(text: string): boolean {
  try {
    return tokenize(Array.from(text)).some(
      (token) => token.kind === 'punct' && token.value === '{',
    );
  } catch {
    return false;
  }
}

const trigDetector: FormatDetector = {
  id: 'trig-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, 'trig', ['.trig'])) return accept('trig', VERSION, 0.95);
    if (looksLikeTrig(utf8Text(bytes))) return accept('trig', VERSION, 0.9);
    return mismatch('trig');
  },
};

/** Read the graph label of a TriG wrapper: an IRI, a prefixed name or a blank node label. */
function parseGraphLabel(p: Parser): Term {
  const token = p.tokens[p.at];
  if (token === undefined) fail('expected a graph label at end of source');
  if (token.kind === 'iri' || token.kind === 'pname') {
    p.at += 1;
    return iriTerm(p, token);
  }
  if (token.kind === 'blank') {
    p.at += 1;
    return { kind: 'blank', text: `_:${token.label}` };
  }
  if (token.kind === 'punct' && token.value === '[') {
    p.at += 1;
    return parseAnonymous(p, token).term;
  }
  fail(`expected a graph label at code point ${token.start}`);
}

/** Consume one `{` after a wrapper keyword or label and return its token. */
function expectOpenBrace(p: Parser, after: string): Token {
  const open = p.tokens[p.at];
  if (open?.kind !== 'punct' || open.value !== '{') {
    const where = open === undefined ? 'at end of source' : `at code point ${open.start}`;
    fail(`expected "{" after ${after} ${where}`);
  }
  p.at += 1;
  return open;
}

/** Parse statements inside one wrapped graph until its closing `}`. */
function parseWrappedGraph(p: Parser, open: Token): ParsedTriple[] {
  const triples: ParsedTriple[] = [];
  while (true) {
    const token = p.tokens[p.at];
    if (token === undefined) fail(`unclosed graph block opened at code point ${open.start}`);
    if (token.kind === 'punct' && token.value === '}') {
      p.at += 1;
      return triples;
    }
    triples.push(...parseStatement(p, false));
  }
}

const trigDecoder: Decoder = {
  formatId: 'trig',
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'trig source has no content')] };
    }
    const chars = Array.from(text);
    let tokens: Token[];
    try {
      tokens = tokenize(chars);
    } catch (error) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `trig: ${(error as TurtleFailure).message}`)],
      };
    }
    if (tokens.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'trig source has no triples')] };
    }
    const labels = new Set<string>();
    for (const token of tokens) {
      if (token.kind === 'blank') labels.add(token.label);
    }
    let anonymousCounter = 0;
    const anonymous = (): string => {
      let label: string;
      do {
        anonymousCounter += 1;
        label = `anon${anonymousCounter}`;
      } while (labels.has(label));
      labels.add(label);
      return label;
    };
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const parser: Parser = { tokens, prefixes: new Map(), base, at: 0, anonymous };
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    let ordinal = 0;
    const emit = (triples: readonly ParsedTriple[], graph: Term | undefined): void => {
      for (const triple of triples) {
        ordinal += 1;
        chunks.push({
          id: `triple-${ordinal}`,
          kind: 'symbol',
          span: { start: triple.spanStart, end: triple.spanEnd },
          text: sliceCodePoints(text, triple.spanStart, triple.spanEnd),
          labels:
            graph === undefined
              ? labelsOf(triple)
              : { ...labelsOf(triple), graph: graph.text, graphKind: graph.kind },
        });
      }
    };
    while (parser.at < tokens.length) {
      const token = tokens[parser.at] as Token;
      try {
        if (token.kind === 'keyword' && token.value !== 'a' && token.value !== 'GRAPH') {
          parseDirective(parser, token);
          continue;
        }
        if (token.kind === 'keyword' && token.value === 'GRAPH') {
          parser.at += 1;
          const graph = parseGraphLabel(parser);
          const open = expectOpenBrace(parser, 'GRAPH');
          emit(parseWrappedGraph(parser, open), graph);
          continue;
        }
        if (token.kind === 'punct' && token.value === '{') {
          parser.at += 1;
          emit(parseWrappedGraph(parser, token), undefined);
          continue;
        }
        if (token.kind === 'punct' && token.value === '}') {
          fail(`unexpected "}" at code point ${token.start}`);
        }
        const after = tokens[parser.at + 1];
        const third = tokens[parser.at + 2];
        const labeledBlock =
          (token.kind === 'iri' || token.kind === 'pname' || token.kind === 'blank') &&
          after?.kind === 'punct' &&
          after.value === '{';
        const anonymousBlock =
          token.kind === 'punct' &&
          token.value === '[' &&
          after?.kind === 'punct' &&
          after.value === ']' &&
          third?.kind === 'punct' &&
          third.value === '{';
        if (labeledBlock || anonymousBlock) {
          const graph = parseGraphLabel(parser);
          const open = expectOpenBrace(parser, 'a graph label');
          emit(parseWrappedGraph(parser, open), graph);
          continue;
        }
        emit(parseStatement(parser), undefined);
      } catch (error) {
        refusals.push(refuse('decode-failed', `trig: ${(error as TurtleFailure).message}`));
        while (parser.at < tokens.length) {
          const skipped = tokens[parser.at] as Token;
          parser.at += 1;
          if (skipped.kind === 'punct' && (skipped.value === '.' || skipped.value === '}')) break;
        }
      }
    }
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'trig source has no triples'));
    }
    return { chunks, refusals };
  },
};

/** The TriG adapter's entry, as registered in the built-in table. */
export const trigAdapter: AdapterEntry = { detector: trigDetector, decoder: trigDecoder };
