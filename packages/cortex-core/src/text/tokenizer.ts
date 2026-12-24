/**
 * The tokenizer contract: one definition of "the words in this text" for every pure consumer.
 *
 * ## Why this module exists
 *
 * The lexical channel, the excerpt window, the postings index and the evidence-room planner all ask the
 * same question — which words does this text contain — through `contentTerms`/`contentTokens`. That
 * function used to be a single regex, `/[a-z0-9]+/gi`, and on Chinese it returned **no terms at all**:
 * `contentTerms('用户五月去日本旅行，偏好TypeScript')` returned `['typescript']`. The measured consequence
 * was not a small loss of recall but a dead channel: `SearchIndex`'s lexical arm scored R@1 0.0083 with
 * 120/120 queries at zero signal, and `planEvidenceRoom` answered `unsignalled` on 120/120 Chinese
 * questions — the adaptive budget could not see a question it could not tokenize.
 *
 * ## The two halves and why they are allowed to differ
 *
 * - **Latin runs (`[a-z0-9]+`) keep the legacy rule, exactly.** Every archived reading of the relevance
 *   signal, the index and the planner was produced under that rule. A tokenizer change that reached
 *   English would move published numbers without a new artifact; the parity test recomputes the legacy
 *   regex and demands the same terms at the same offsets.
 * - **CJK ideograph runs are segmented into words.** The default uses `Intl.Segmenter('zh', {granularity:
 *   'word'})`, which is pure JavaScript available in Node 22 and every current browser, has no native
 *   dependency, and matched `jieba.cut_for_search` on the development corpus (Chinese R@1 1.000 for both).
 *   Segmentation is run inside a maximal CJK run only, so it never merges a Latin word into a Chinese one.
 *
 * ## Why `degraded` is part of the return value
 *
 * `Intl.Segmenter` depends on the runtime's ICU data, so two machines can segment differently under the
 * same source. Rather than pretend the tokenizer is a constant, every instance reports an identity:
 *
 * - `id: 'cjk-icu'`, `version: 'icu-<fingerprint>'`, where the fingerprint hashes a fixed probe sentence's
 *   segmentation — an artifact that records the identity can tell whether two runs tokenized alike;
 * - `id: 'cjk-bigram'`, `version: 'v1'`, `degraded: true` when no segmenter is available. The fallback is
 *   deterministic overlapping code-point bigrams, never a silent return to zero terms.
 *
 * ## What it refuses to know
 *
 * No stopword list and no stemmer. Those are language-specific judgements that belong to the consumer
 * that can explain them (`cortex-memory/src/relevance.ts` owns both lists); a tokenizer that applied
 * them would decide what a term is where the caller can no longer see the decision.
 */

/** One token: a lowercased surface term and where it starts. */
export type TokenizerToken = {
  readonly term: string;
  /** UTF-16 code-unit index of the first character in the source text. */
  readonly at: number;
};

/** The contract every consumer reads text through. */
export type Tokenizer = {
  /** `cjk-icu` when word segmentation is active, `cjk-bigram` for the deterministic fallback. */
  readonly id: string;
  /** A fingerprint of the segmentation behaviour, so an artifact can say whether two runs matched. */
  readonly version: string;
  /** True when the runtime could not provide a segmenter and the bigram fallback is in use. */
  readonly degraded: boolean;
  /** Every token in source order, with UTF-16 offsets. */
  tokens(text: string): readonly TokenizerToken[];
  /** The tokens' terms, in source order. */
  terms(text: string): readonly string[];
};

/** A CJK ideograph run: the three BMP blocks plus the supplementary-plane extension blocks. */
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}]+/gu;

/** The legacy Latin rule, kept byte-for-byte: ASCII letters and digits, case-insensitive, no `u` flag. */
const LATIN_RUN = /[a-z0-9]+/gi;

/** Fixed sentence whose segmentation fingerprints the runtime's ICU data. */
const PROBE = '用户五月去日本旅行，偏好TypeScript';

/**
 * A 32-bit FNV-1a hash, written out rather than imported because `text/` is below the hash module in
 * the dependency order and this is the only use. Hex, zero-padded to a stable width.
 */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** The runtime's word segmenter, or `null` when unavailable. Never throws. */
function runtimeSegmenter(): WordSegmenter | null {
  if (typeof Intl.Segmenter !== 'function') return null;
  try {
    return new Intl.Segmenter('zh', { granularity: 'word' });
  } catch {
    // A runtime can expose the constructor and still fail to build one (no ICU data). That is the same
    // situation as no constructor: use the deterministic fallback and say so.
    return null;
  }
}

/** Emit tokens for one Latin gap, keeping the legacy `[a-z0-9]+` rule and its offsets. */
function pushLatin(text: string, offset: number, out: TokenizerToken[]): void {
  LATIN_RUN.lastIndex = 0;
  let match = LATIN_RUN.exec(text);
  while (match !== null) {
    out.push({ term: match[0].toLowerCase(), at: offset + match.index });
    match = LATIN_RUN.exec(text);
  }
}

/**
 * Emit the tokens of one CJK run.
 *
 * In the segmented path a word-like segment becomes a term at `offset + segment.index`; non-word
 * segments (punctuation a custom segmenter might hand back) are skipped. In the fallback path a run of
 * two or more code points becomes overlapping bigrams — a unigram would make every shared character a
 * match, and bigrams keep a phrase's adjacency information — and a single code point stays one term.
 */
function pushCjk(
  run: string,
  offset: number,
  segmenter: WordSegmenter | null,
  out: TokenizerToken[],
): void {
  if (segmenter === null) {
    const points = Array.from(run);
    if (points.length === 1) {
      out.push({ term: points[0] as string, at: offset });
      return;
    }
    let at = offset;
    for (let index = 0; index + 1 < points.length; index += 1) {
      const head = points[index] as string;
      out.push({ term: head + (points[index + 1] as string), at });
      at += head.length;
    }
    return;
  }
  for (const segment of segmenter.segment(run)) {
    if (segment.isWordLike === false) continue;
    out.push({ term: segment.segment.toLowerCase(), at: offset + segment.index });
  }
}

/** The slice of `Intl.Segmenter` this module needs, shaped structurally so a test can inject one. */
type WordSegment = {
  readonly segment: string;
  /** UTF-16 code-unit index of the segment in the input passed to `segment()`. */
  readonly index: number;
  readonly isWordLike?: boolean;
};

type WordSegmenter = {
  segment(input: string): Iterable<WordSegment>;
};

/**
 * Build a tokenizer.
 *
 * `options.segmenter` replaces `Intl.Segmenter` (or `null` forces the deterministic fallback);
 * absent means "use `Intl.Segmenter` when this runtime has a working one". The constructor resolves
 * the segmenter once, so a text is never split one way for the first token and another way for the
 * next, and the identity it reports is the identity every later call used.
 */
export function createTokenizer(
  options: { readonly segmenter?: WordSegmenter | null } = {},
): Tokenizer {
  const segmenter = options.segmenter === undefined ? runtimeSegmenter() : options.segmenter;

  let version = 'v1';
  if (segmenter !== null) {
    const probe: TokenizerToken[] = [];
    pushCjk(PROBE, 0, segmenter, probe);
    version = `icu-${fingerprint(probe.map((token) => token.term).join('\u0001'))}`;
  }

  const tokens = (text: string): TokenizerToken[] => {
    const out: TokenizerToken[] = [];
    let consumed = 0;
    CJK_RUN.lastIndex = 0;
    let match = CJK_RUN.exec(text);
    while (match !== null) {
      if (match.index > consumed) {
        pushLatin(text.slice(consumed, match.index), consumed, out);
      }
      pushCjk(match[0], match.index, segmenter, out);
      consumed = match.index + match[0].length;
      match = CJK_RUN.exec(text);
    }
    if (consumed < text.length) {
      pushLatin(text.slice(consumed), consumed, out);
    }
    return out;
  };

  return {
    id: segmenter === null ? 'cjk-bigram' : 'cjk-icu',
    version,
    degraded: segmenter === null,
    tokens,
    terms: (text: string) => tokens(text).map((token) => token.term),
  };
}
