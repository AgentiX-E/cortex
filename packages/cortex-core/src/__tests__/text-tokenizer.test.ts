/**
 * The tokenizer contract: one definition of "the words in this text", shared by the lexical channel,
 * the excerpt window, the postings index and the evidence-room planner.
 *
 * The contract has two jobs that pull in opposite directions, and each test below pins one of them:
 *
 * 1. **Latin text must not move.** Every archived reading of `lexicalRelevance`, `SearchIndex` and
 *    `planEvidenceRoom` was produced by maximal `[a-z0-9]` runs after lowercasing. A tokenizer that
 *    changed one British spelling, one apostrophe or one hyphen would change those readings without
 *    saying so. The parity test recomputes the old regex over a corpus and demands the same terms at
 *    the same offsets.
 * 2. **CJK text must stop scoring zero.** `[a-z0-9]+` returns no term for any Chinese sentence, which
 *    is why the lexical channel's R@1 on a Chinese corpus was 1/120 with 120/120 zero-signal queries.
 *    The CJK tests pin word-level segmentation, UTF-16 offsets and the deterministic fallback used
 *    when the runtime has no `Intl.Segmenter`.
 */

import { describe, expect, it } from 'vitest';

import { createTokenizer } from '../text/tokenizer.js';

/** The pre-contract behaviour, transcribed: maximal ASCII runs, lowercased, with their UTF-16 offsets. */
function legacyTerms(text: string): { term: string; at: number }[] {
  const out: { term: string; at: number }[] = [];
  const pattern = /[a-z0-9]+/gi;
  let match = pattern.exec(text);
  while (match !== null) {
    out.push({ term: match[0].toLowerCase(), at: match.index });
    match = pattern.exec(text);
  }
  return out;
}

const ENGLISH_CORPUS: readonly string[] = [
  'I traveled to Japan in May and prefer TypeScript',
  "alice's bike studies are hard, aren't they?",
  'How many bikes do I own? I own 3 bikes since 2024-05-01.',
  'The multi-session test took 48,460 characters and 2,000 tokens.',
  'alice city=new york',
  'Q3 report: the zorblax protocol code 1042.',
  'SARS-CoV-2 and T-cell are hyphenated compounds.',
];

describe('createTokenizer: latin text keeps the legacy terms', () => {
  it('returns the same terms at the same offsets as the [a-z0-9]+ rule', () => {
    const tokenizer = createTokenizer();
    for (const text of ENGLISH_CORPUS) {
      expect(tokenizer.tokens(text)).toEqual(legacyTerms(text));
      expect(tokenizer.terms(text)).toEqual(legacyTerms(text).map((token) => token.term));
    }
  });

  it('reports the ICU tokenizer identity when Intl.Segmenter is present', () => {
    const tokenizer = createTokenizer();
    expect(tokenizer.id).toBe('cjk-icu');
    expect(tokenizer.degraded).toBe(false);
    expect(tokenizer.version).toMatch(/^icu-[0-9a-f]{8}$/);
  });
});

describe('createTokenizer: CJK text is segmented into words', () => {
  it('segments a Chinese sentence into words instead of returning nothing', () => {
    const text = '用户五月去日本旅行，偏好TypeScript';
    const tokens = createTokenizer().tokens(text);
    expect(tokens.map((token) => token.term)).toEqual([
      '用户',
      '五月',
      '去',
      '日本',
      '旅行',
      '偏好',
      'typescript',
    ]);
    // Offsets are UTF-16 code-unit indices into the original string, so a consumer can cut the source.
    for (const token of tokens) {
      const width = token.term.length;
      expect(text.slice(token.at, token.at + width).toLowerCase()).toBe(token.term);
    }
  });

  it('keeps CJK and Latin runs in source order, with Latin runs still under the legacy rule', () => {
    const text = '偏好TypeScript in 2024年5月';
    expect(createTokenizer().tokens(text)).toEqual([
      { term: '偏好', at: 0 },
      { term: 'typescript', at: 2 },
      { term: 'in', at: 13 },
      { term: '2024', at: 16 },
      { term: '年', at: 20 },
      { term: '5', at: 21 },
      { term: '月', at: 22 },
    ]);
  });

  it('drops CJK punctuation between runs without losing offsets', () => {
    const text = '五月，京都';
    expect(createTokenizer().tokens(text)).toEqual([
      { term: '五月', at: 0 },
      { term: '京都', at: 3 },
    ]);
  });

  it('is deterministic across calls and tokenizer instances', () => {
    const text = '请问我什么时候去了京都？';
    const first = createTokenizer().tokens(text);
    const second = createTokenizer().tokens(text);
    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThan(0);
  });

  it('measures offsets in UTF-16 units for supplementary-plane ideographs', () => {
    // U+20000 is two UTF-16 units; an offset counted in code points would point one unit early.
    const text = '好𠀀';
    expect(createTokenizer().tokens(text)).toEqual([
      { term: '好', at: 0 },
      { term: '𠀀', at: 1 },
    ]);
  });
});

describe('createTokenizer: non-CJK non-Latin scripts', () => {
  it('keeps spaced-script words whole, lowercased and offset, in source order with Latin', () => {
    const tokenizer = createTokenizer();
    const text = 'Привет, мир! Hello Ελλάδα 2025';
    expect(tokenizer.tokens(text)).toEqual([
      { term: 'привет', at: 0 },
      { term: 'мир', at: 8 },
      { term: 'hello', at: 13 },
      { term: 'ελλάδα', at: 19 },
      { term: '2025', at: 26 },
    ]);
  });

  it('keeps Arabic and Devanagari runs as words, marks included', () => {
    const text = 'مرحبا بالعالم नमस्ते दुनिया';
    const tokens = createTokenizer().tokens(text);
    expect(tokens.map((token) => token.term)).toEqual(['مرحبا', 'بالعالم', 'नमस्ते', 'दुनिया']);
    for (const token of tokens) {
      expect(text.slice(token.at, token.at + token.term.length).toLowerCase()).toBe(token.term);
    }
  });

  it('uses deterministic code-point bigrams for unspaced scripts in the fallback', () => {
    const tokenizer = createTokenizer({ segmenter: null });
    expect(tokenizer.tokens('ไทย')).toEqual([
      { term: 'ไท', at: 0 },
      { term: 'ทย', at: 1 },
    ]);
    expect(tokenizer.tokens('ภาษาไทย')).toEqual([
      { term: 'ภา', at: 0 },
      { term: 'าษ', at: 1 },
      { term: 'ษา', at: 2 },
      { term: 'าไ', at: 3 },
      { term: 'ไท', at: 4 },
      { term: 'ทย', at: 5 },
    ]);
  });

  it('segments unspaced scripts with the injected segmenter', () => {
    const fake = {
      *segment(input: string) {
        for (let index = 0; index < input.length; index += 2) {
          yield { segment: input.slice(index, index + 2), index, isWordLike: true };
        }
      },
    };
    const tokenizer = createTokenizer({ segmenter: fake });
    expect(tokenizer.tokens('カタカナ')).toEqual([
      { term: 'カタ', at: 0 },
      { term: 'カナ', at: 2 },
    ]);
  });

  it('leaves a CJK sentence byte-identical when a Cyrillic word sits beside it', () => {
    const text = '偏好TypeScript Привет';
    expect(createTokenizer().tokens(text)).toEqual([
      { term: '偏好', at: 0 },
      { term: 'typescript', at: 2 },
      { term: 'привет', at: 13 },
    ]);
  });
});

describe('createTokenizer: the deterministic fallback', () => {
  it('uses overlapping code-point bigrams when no segmenter is injected', () => {
    const tokenizer = createTokenizer({ segmenter: null });
    expect(tokenizer.id).toBe('cjk-bigram');
    expect(tokenizer.version).toBe('v2');
    expect(tokenizer.degraded).toBe(true);
    expect(tokenizer.tokens('五月去日本旅行')).toEqual([
      { term: '五月', at: 0 },
      { term: '月去', at: 1 },
      { term: '去日', at: 2 },
      { term: '日本', at: 3 },
      { term: '本旅', at: 4 },
      { term: '旅行', at: 5 },
    ]);
  });

  it('keeps a single-character CJK run as one unigram', () => {
    expect(createTokenizer({ segmenter: null }).tokens('猫')).toEqual([{ term: '猫', at: 0 }]);
  });

  it('keeps bigram offsets in UTF-16 units around supplementary-plane ideographs', () => {
    expect(createTokenizer({ segmenter: null }).tokens('𠀀好𠀀')).toEqual([
      { term: '𠀀好', at: 0 },
      { term: '好𠀀', at: 2 },
    ]);
  });

  it('degrades explicitly when the runtime has no Intl.Segmenter', () => {
    const original = Intl.Segmenter;
    try {
      // Removing the constructor is what a stripped runtime looks like; the contract must not throw.
      (Intl as { Segmenter: unknown }).Segmenter = undefined;
      const tokenizer = createTokenizer();
      expect(tokenizer.id).toBe('cjk-bigram');
      expect(tokenizer.degraded).toBe(true);
    } finally {
      (Intl as { Segmenter: unknown }).Segmenter = original;
    }
  });

  it('degrades explicitly when Intl.Segmenter throws on construction', () => {
    const original = Intl.Segmenter;
    try {
      (Intl as { Segmenter: unknown }).Segmenter = class {
        constructor() {
          throw new RangeError('segmenter unavailable');
        }
      };
      const tokenizer = createTokenizer();
      expect(tokenizer.id).toBe('cjk-bigram');
      expect(tokenizer.degraded).toBe(true);
    } finally {
      (Intl as { Segmenter: unknown }).Segmenter = original;
    }
  });

  it('accepts an injected segmenter and records its probe fingerprint as the version', () => {
    const fake = {
      *segment(input: string) {
        // A two-way split every two code units, with one non-word segment to prove it is skipped.
        for (let index = 0; index < input.length; index += 2) {
          yield { segment: input.slice(index, index + 2), index, isWordLike: true };
        }
        yield { segment: '，', index: input.length, isWordLike: false };
      },
    };
    const tokenizer = createTokenizer({ segmenter: fake });
    expect(tokenizer.id).toBe('cjk-icu');
    expect(tokenizer.degraded).toBe(false);
    expect(tokenizer.tokens('五月京都')).toEqual([
      { term: '五月', at: 0 },
      { term: '京都', at: 2 },
    ]);
    expect(tokenizer.version).toMatch(/^icu-[0-9a-f]{8}$/);
  });
});
