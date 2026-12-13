/**
 * The text a term is claimed to have come from, held as values so a claim can be re-read.
 *
 * ## Why learning starts with the documents and not with the model
 *
 * Every ontology-learning failure this layer can prevent has the same shape: a term arrives with
 * *nothing behind it*. A model asked to "extract the terms" returns a string that is plausible,
 * well-formed, and absent from the corpus — or present, but only after a "cleanup" that turned
 * `Alzheimer's` into `Alzheimer`. To a pipeline that checks the shape of the answer both read as
 * success. `LLMs4OL` scores term extraction with the extraction's own F1, but the failure that
 * destroys a graph is not a missing term: it is a term that joined and cannot be localised later,
 * because the record of where it came from was overwritten by the tidy version.
 *
 * So the corpus is declared first, and it is the only authority on what a document says. Every
 * candidate, type, subsumption edge and relation edge produced by this directory carries a span into
 * one of these documents, and `admitLearning` re-reads that span from the text rather than trusting
 * the caller. The rule is the one `grounding.ts` applies to identifiers, moved one level down: the
 * value that leaves is one the evidence can reproduce.
 *
 * ## Offsets are code points, not UTF-16 units
 *
 * A span is a claim about characters a reader can count. `"𝒜"` is one character and two UTF-16
 * units, so a JavaScript index is not a character index and a span reported in units points at the
 * wrong place in any document containing an astral character — including every emoji, which a real
 * corpus contains. Every offset here is a code-point offset, `sliceText` converts back, and a test
 * pins the two against an astral character so the boundary cannot drift silently.
 *
 * ## What this module refuses to know
 *
 * No stopword list, no stemmer, no part-of-speech model, no language. Those are claims about
 * language, and this layer is not where a claim about language is checked. The caller declares the
 * stopwords it wants applied (`CandidateOptions.stopwords`), declares the cue strings it wants
 * matched (`EdgeRule.cues`), and what this module adds is the part that can be falsified: the
 * offsets, the counts, the arithmetic and the refusal.
 */

import { hexOf, sha256OfBytes, utf8Of } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import { codePointCompare } from '../terms.js';

/** One document, as the caller holds it. `text` is never trimmed or normalised in place. */
export type SourceDocument = {
  readonly id: string;
  readonly text: string;
};

/** The declared documents, with the digest and the two counts every later reading quotes. */
export type DocumentSet = {
  readonly documents: readonly SourceDocument[];
  /** Digest over `(id, text)` pairs in identifier order, so two orders are one corpus. */
  readonly fingerprint: string;
  /** Content tokens across all documents, which is the denominator of every frequency here. */
  readonly tokens: number;
  /** Code points across all documents, which is the unit every span is expressed in. */
  readonly characters: number;
};

/** Why a declaration is not a document set. */
export type DocumentProblemKind =
  'not-a-list' | 'not-a-record' | 'empty-id' | 'duplicate-id' | 'empty-text' | 'not-a-string';

/** One problem with the declaration, at the path where the caller can fix it. */
export type DocumentProblem = {
  readonly path: string;
  readonly problem: DocumentProblemKind;
  readonly detail: string;
};

/** Either the set, or every problem that stopped it. A set missing one document learns from less. */
export type DocumentReading =
  | { readonly ok: true; readonly documents: DocumentSet }
  | { readonly ok: false; readonly problems: readonly DocumentProblem[] };

/** One token: the spelling that appeared, its comparison form, and where it sits. */
export type Token = {
  readonly surface: string;
  readonly key: string;
  /** Code-point offset of the first character. */
  readonly start: number;
  /** Code-point offset one past the last character. */
  readonly end: number;
};

/** A run of tokens a term cannot cross: a sentence, a clause, or a line. */
export type Segment = {
  readonly start: number;
  readonly end: number;
  readonly tokens: readonly Token[];
};

/**
 * A token is a run of letters and digits, optionally joined by an internal hyphen or apostrophe.
 *
 * `T-cell`, `Alzheimer's` and `p53` are one token each, because splitting them produces fragments no
 * reader would call a term. The hyphen is only internal: a trailing one separates.
 */
const TOKEN_RUN = /[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu;

/** Characters a term may not cross. A sentence boundary is not part of any term. */
const SEGMENT_BREAK = /[.!?;\n]/u;

/** A letter, which is what separates a word from a number nobody would call a term. */
const HAS_LETTER = /\p{L}/u;

/** The comparison form: trimmed, inner runs collapsed, lowercased without a locale. */
export function normaliseSurface(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** The number of code points in a text, which is the unit every offset here is expressed in. */
function countCodePoints(text: string): number {
  return Array.from(text).length;
}

/** One match, with the text that preceded it and its code-point offsets. */
type Walked = {
  readonly token: Token;
  /** The characters between the previous match and this one, as UTF-16: nobody's term. */
  readonly gap: string;
};

/**
 * Walk the matches once, measuring the gaps and the matches as it goes.
 *
 * Both `tokenise` and `segment` need the same two things — the token and the characters before it — and
 * the walk is the only place that knows which is which. Measuring rather than indexing also keeps the
 * whole pass linear: an offset table would make each gap a lookup, but building it, and materialising a
 * code-point array per slice, is what turns one pass over a paper into a quadratic one.
 */
function* walk(text: string): Generator<Walked> {
  let consumed = 0;
  let offset = 0;
  for (const match of text.matchAll(TOKEN_RUN)) {
    const at = match.index;
    const gap = text.slice(consumed, at);
    offset += countCodePoints(gap);
    consumed = at + match[0].length;
    const width = countCodePoints(match[0]);
    yield {
      token: Object.freeze({
        surface: match[0],
        key: normaliseSurface(match[0]),
        start: offset,
        end: offset + width,
      }),
      gap,
    };
    offset += width;
  }
}

/**
 * Every token in a text, with code-point offsets.
 *
 * A token with no letter in it is kept rather than dropped: `p53` has letters, `2024` does not, and
 * whether a year is a term is a question for the caller's filters, not for the tokeniser. Dropping it
 * here would make "the tokeniser saw it" unanswerable.
 */
export function tokenise(text: string): readonly Token[] {
  const tokens: Token[] = [];
  for (const step of walk(text)) tokens.push(step.token);
  return Object.freeze(tokens);
}

/** Whether a token can carry a term: it has to contain a letter. */
export function isWord(token: Token): boolean {
  return HAS_LETTER.test(token.surface);
}

/**
 * The text between two code-point offsets, clamped to the document.
 *
 * Total rather than throwing, because every caller is re-reading a span a proposal claimed and the
 * answer to "what is at 40…37" has to be a value: an empty string, which then fails to reproduce a
 * key, which is the refusal the caller needs.
 */
export function sliceText(text: string, start: number, end: number): string {
  if (end <= start) return '';
  const characters = Array.from(text);
  const from = Math.max(0, Math.min(start, characters.length));
  const to = Math.max(from, Math.min(end, characters.length));
  return characters.slice(from, to).join('');
}

/** The code-point length of a text, which is the unit the `characters` count uses. */
export function characterLength(text: string): number {
  return countCodePoints(text);
}

/**
 * Split a text into the runs of tokens a term may not cross.
 *
 * A break is decided by the text *between* two consecutive tokens, which is the only place a
 * terminator can be: a `.` inside `3.14` is between no two tokens and therefore breaks nothing, and a
 * `;` that separates two clauses breaks the run between them. Abbreviations are not special-cased —
 * `e.g.` splits `e` from `g`, which loses one term and invents none.
 */
export function segment(text: string): readonly Segment[] {
  const segments: Segment[] = [];
  let current: Token[] = [];
  let start = 0;
  let previousEnd = 0;
  for (const step of walk(text)) {
    if (current.length > 0 && SEGMENT_BREAK.test(step.gap)) {
      segments.push(Object.freeze({ start, end: previousEnd, tokens: Object.freeze(current) }));
      current = [];
    }
    if (current.length === 0) start = step.token.start;
    current.push(step.token);
    previousEnd = step.token.end;
  }
  // Unconditional: a segment closes only when a *later* token arrives, so with at least one token the
  // run is never empty here. A guard would be a branch no input can enter.
  if (current.length > 0) {
    segments.push(Object.freeze({ start, end: previousEnd, tokens: Object.freeze(current) }));
  }
  return Object.freeze(segments);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What a value is, for a message a caller can act on without printing the value. */
function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value;
}

/**
 * Declare the documents a learning run is allowed to read.
 *
 * A declaration with one problem returns none of its set, for the reason `declareIds` does: a corpus
 * that silently lacks a document does not fail loudly, it holds every term of that document as
 * unlocatable — and "unlocatable" is the reason a caller repairs by rewriting the span, which would
 * rewrite it against the wrong text.
 *
 * An empty corpus is legal and learns nothing; a document with empty text is refused, because a
 * span into it can only ever be a fabrication and the two cases are not the same fact.
 */
export function declareDocuments(input: unknown): DocumentReading {
  if (!Array.isArray(input)) {
    return {
      ok: false,
      problems: Object.freeze([
        {
          path: '$',
          problem: 'not-a-list',
          detail: `$: expected a list of documents, found ${describe(input)}`,
        },
      ]),
    };
  }
  const problems: DocumentProblem[] = [];
  const documents: SourceDocument[] = [];
  const seen = new Map<string, number>();
  for (const [index, entry] of input.entries()) {
    const path = `$[${index}]`;
    if (!isRecord(entry)) {
      problems.push({
        path,
        problem: 'not-a-record',
        detail: `${path}: expected a record with an id and a text, found ${describe(entry)}`,
      });
      continue;
    }
    const rawId = entry['id'];
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      problems.push({
        path: `${path}.id`,
        problem: 'empty-id',
        detail: `${path}.id: expected a non-empty string, found ${describe(rawId)}`,
      });
      continue;
    }
    const id = rawId.trim();
    const earlier = seen.get(id);
    if (earlier !== undefined) {
      problems.push({
        path: `${path}.id`,
        problem: 'duplicate-id',
        detail: `${path}.id: ${id} is already declared at $[${earlier}], and one id cannot name two texts`,
      });
      continue;
    }
    const rawText = entry['text'];
    if (typeof rawText !== 'string') {
      problems.push({
        path: `${path}.text`,
        problem: 'not-a-string',
        detail: `${path}.text: expected a string, found ${describe(rawText)}`,
      });
      continue;
    }
    if (rawText.trim() === '') {
      problems.push({
        path: `${path}.text`,
        problem: 'empty-text',
        detail: `${path}.text: a span into an empty document can only be a fabrication`,
      });
      continue;
    }
    seen.set(id, index);
    documents.push(Object.freeze({ id, text: rawText }));
  }
  if (problems.length > 0) return { ok: false, problems: Object.freeze(problems) };
  return { ok: true, documents: freezeSet(documents) };
}

/**
 * The set, with its digest and its counts.
 *
 * Sorted by identifier before hashing, because a corpus read from two directories in two orders is
 * the same corpus, and a fingerprint over declaration order would make a run from one list fail to
 * match a run from the other for no reason a reader could see.
 */
function freezeSet(documents: readonly SourceDocument[]): DocumentSet {
  const ordered = [...documents].sort((left, right) => codePointCompare(left.id, right.id));
  const fingerprint = hexOf(
    sha256OfBytes(utf8Of(canonicalJson(ordered.map((one) => [one.id, one.text])))),
  );
  let tokens = 0;
  let characters = 0;
  for (const one of ordered) {
    tokens += tokenise(one.text).length;
    characters += characterLength(one.text);
  }
  return Object.freeze({
    documents: Object.freeze(ordered),
    fingerprint,
    tokens,
    characters,
  });
}

/** The document with this identifier, or `undefined` — the lookup every span check begins with. */
export function documentById(set: DocumentSet, id: string): SourceDocument | undefined {
  return set.documents.find((one) => one.id === id);
}
