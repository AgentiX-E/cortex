/**
 * Citation-quality evaluation for answer envelopes.
 *
 * ## What it measures, and why each number is deterministic
 *
 * The product already reports whether a citation resolves; a resolving citation can still be
 * irrelevant to the sentence it accompanies, and an answer can be fluent and uncited. This module
 * supplies the three readings the citation-quality protocol names -- ALCE-style sentence-level
 * citation recall/precision, an AIS-style attribution score, and unsupported-claim detection -- and
 * every one is a pure function of the envelope: tokenisation, sentence splitting, the declared
 * evidence and the core citation verifier. No model is called here, so two runs over the same
 * envelope produce the same bytes and a regression is a code change rather than a judge's mood.
 *
 * The lexical support measure is a deterministic surrogate for the human entailment label: the
 * fraction of a sentence's content words that occur in the cited span's text. It is stated as
 * `supportThreshold` on the options so a protocol can pre-register the cut rather than inherit an
 * implicit one.
 *
 * ## What is deliberately left to dual judges
 *
 * Free-text entailment cannot be decided by token overlap at the quality bar a SOTA claim needs, so
 * the module also carries the audit half: `judgeAgreement` reports per-sentence agreement and
 * Cohen's kappa between two judges, and `dualJudgeAudit` applies an explicit acceptance bar to
 * that agreement. The deterministic score is the offline instrument; the dual-judge audit is what
 * states how far a judge-based reading can be trusted.
 */
import { declareCorpus, verifyCitation, type CiteRefusal } from '@agentix-e/cortex-core/ontology';

/** A citation as the envelope carries it. */
export type ScorableCitation = {
  readonly span: string;
  readonly quote: string;
  readonly offset?: number | undefined;
};

/** One evidence span the citation may name. Extra envelope fields are ignored. */
export type ScorableEvidence = {
  readonly id: string;
  readonly text: string;
};

/** The envelope subset this module scores. `answer` is absent or null on a non-answered envelope. */
export type CitationQualityEnvelope = {
  readonly answer?: string | null | undefined;
  readonly citations: readonly ScorableCitation[];
  readonly evidence: readonly ScorableEvidence[];
};

/** Options: the pre-registered support cut and an optional explicit sentence -> citation map. */
export type CitationQualityOptions = {
  /**
   * Fraction of a sentence's content tokens a cited span must contain to support it. Default `0.5`.
   * Must be in `(0, 1]`; a threshold outside the interval is refused rather than clamped.
   */
  readonly supportThreshold?: number;
  /**
   * Explicit citation indices per sentence, when a caller keeps sentence-level attachment.
   *
   * Absent means the envelope's flat citation list is considered against every sentence, which is
   * what `AnswerEnvelope` carries today. When provided it must have one entry per sentence and every
   * index must name a citation in the envelope.
   */
  readonly sentenceCitations?: readonly (readonly number[])[];
};

/** One answer sentence, its support reading and the citations that back it. */
export type SentenceAssessment = {
  readonly index: number;
  readonly sentence: string;
  /** Maximum lexical support over its attached verified citations, in `[0, 1]`. */
  readonly support: number;
  readonly status: 'supported' | 'unsupported' | 'uncited';
  /** Indices of the citations that support this sentence. Empty unless `status === 'supported'`. */
  readonly citations: readonly number[];
};

/** One citation's verification outcome, from the core verifier. */
export type CitationCheck = {
  readonly index: number;
  readonly verified: boolean;
  readonly refusal?: CiteRefusal | 'corpus-invalid' | undefined;
  readonly offset?: number | undefined;
};

/** The complete deterministic reading of one envelope. */
export type CitationQualityScore = {
  readonly sentences: number;
  readonly citations: number;
  /** Verified citations that support at least one sentence, over all citations. `0` when none. */
  readonly citationPrecision: number;
  /** Sentences with at least one supporting citation, over all sentences. `0` when none. */
  readonly citationRecall: number;
  readonly supportedSentences: number;
  readonly supportedCitations: number;
  /** Mean of each sentence's best support, in `[0, 1]`: the deterministic AIS-style attribution. */
  readonly aisAttribution: number;
  /** Every sentence not supported, including uncited ones. */
  readonly unsupportedClaims: readonly string[];
  /** The subset of unsupported claims with no verified citation attached. */
  readonly uncitedClaims: readonly string[];
  readonly claims: readonly SentenceAssessment[];
  readonly checks: readonly CitationCheck[];
};

/** Words ignored when measuring content-token overlap. Small and fixed so a score is reproducible. */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'by',
  'for',
  'from',
  'in',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'were',
  'with',
]);

/** Lower-cased content tokens, in order of appearance. Digits are kept: they carry facts. */
function contentTokens(text: string): string[] {
  const raw = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return raw.filter((token) => !STOP_WORDS.has(token));
}

/**
 * Split an answer into sentences deterministically.
 *
 * Sentence terminators followed by whitespace and newlines both end a sentence. Empty fragments
 * are dropped, so trailing whitespace or a blank line never becomes a sentence with zero tokens.
 */
export function splitAnswerSentences(answer: string): readonly string[] {
  const trimmed = answer.trim();
  if (trimmed === '') return [];
  return trimmed
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/**
 * Fraction of the claim's content tokens present in the source, in `[0, 1]`.
 *
 * A claim with no content tokens has no evidence to support it and scores `0`; returning `1` for an
 * empty claim would let a punctuation-only sentence clear every threshold.
 */
export function lexicalSupport(claim: string, source: string): number {
  const claimTokens = contentTokens(claim);
  if (claimTokens.length === 0) return 0;
  const sourceTokens = new Set(contentTokens(source));
  let matched = 0;
  for (const token of claimTokens) {
    if (sourceTokens.has(token)) matched += 1;
  }
  return matched / claimTokens.length;
}

/** Build the core citation value, omitting an absent offset under exact optional properties. */
function citationValue(citation: ScorableCitation): {
  span: string;
  quote: string;
  offset?: number;
} {
  return citation.offset === undefined
    ? { span: citation.span, quote: citation.quote }
    : { span: citation.span, quote: citation.quote, offset: citation.offset };
}

/**
 * Score one answered envelope.
 *
 * Recall is the share of sentences with at least one supporting citation; precision is the share of
 * citations that support at least one sentence; attribution is the mean best-support score. A
 * citation supports a sentence only when it resolves through the core verifier **and** the cited
 * span's content covers at least `supportThreshold` of the sentence's content tokens.
 */
export function scoreCitationQuality(
  envelope: CitationQualityEnvelope,
  options: CitationQualityOptions = {},
): CitationQualityScore {
  const threshold = options.supportThreshold ?? 0.5;
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
    throw new Error(
      `supportThreshold must be in (0, 1], got ${String(options.supportThreshold)}. ` +
        'A threshold outside the interval would make every claim supported or none, so it is refused.',
    );
  }
  const answer = envelope.answer ?? '';
  const sentences = splitAnswerSentences(answer);
  const citations = envelope.citations;
  if (options.sentenceCitations !== undefined) {
    if (options.sentenceCitations.length !== sentences.length) {
      throw new Error(
        `sentenceCitations has ${String(options.sentenceCitations.length)} entries for ` +
          `${String(sentences.length)} sentences; the map is indexed by sentence.`,
      );
    }
    for (const [index, row] of options.sentenceCitations.entries()) {
      for (const citationIndex of row) {
        if (
          !Number.isInteger(citationIndex) ||
          citationIndex < 0 ||
          citationIndex >= citations.length
        ) {
          throw new Error(
            `sentenceCitations[${String(index)}] names citation ${String(citationIndex)}, ` +
              `but the envelope has ${String(citations.length)} citations.`,
          );
        }
      }
    }
  }

  const declared = declareCorpus(
    envelope.evidence.map((item) => ({ id: item.id, text: item.text })),
  );
  const spanText = new Map<string, string>();
  if (declared.ok) {
    for (const span of declared.corpus.spans) spanText.set(span.id, span.text);
  }
  const checks: CitationCheck[] = citations.map((citation, index) => {
    if (!declared.ok) {
      return { index, verified: false, refusal: 'corpus-invalid' as const };
    }
    const reading = verifyCitation(declared.corpus, citationValue(citation));
    if (!reading.ok) {
      return { index, verified: false, refusal: reading.refusal };
    }
    return { index, verified: true, offset: reading.offset };
  });

  const supportFor = (sentence: string, citationIndex: number): number => {
    const check = checks[citationIndex]!;
    if (!check.verified) return 0;
    const source = spanText.get(citations[citationIndex]!.span) as string;
    return lexicalSupport(sentence, source);
  };

  const claims: SentenceAssessment[] = sentences.map((sentence, index) => {
    // Every citation is attached when no explicit map is given, including an unverified one: a
    // sentence citing an unresolvable span is unsupported, not uncited. Uncited means the sentence
    // was offered no citation at all.
    const attached =
      options.sentenceCitations === undefined
        ? citations.map((_citation, citationIndex) => citationIndex)
        : options.sentenceCitations[index]!;
    if (attached.length === 0) {
      return { index, sentence, support: 0, status: 'uncited', citations: [] };
    }
    let best = 0;
    const supporting: number[] = [];
    for (const citationIndex of attached) {
      const support = supportFor(sentence, citationIndex);
      if (support > best) best = support;
      if (support >= threshold) supporting.push(citationIndex);
    }
    return {
      index,
      sentence,
      support: best,
      status: supporting.length > 0 ? 'supported' : 'unsupported',
      citations: supporting,
    };
  });

  const supportingCitations = new Set<number>();
  for (const claim of claims) {
    for (const citationIndex of claim.citations) supportingCitations.add(citationIndex);
  }
  const supportedSentences = claims.filter((claim) => claim.status === 'supported').length;
  const unsupportedClaims = claims
    .filter((claim) => claim.status !== 'supported')
    .map((claim) => claim.sentence);
  const uncitedClaims = claims
    .filter((claim) => claim.status === 'uncited')
    .map((claim) => claim.sentence);
  const totalSupport = claims.reduce((total, claim) => total + claim.support, 0);

  return {
    sentences: sentences.length,
    citations: citations.length,
    citationPrecision: citations.length === 0 ? 0 : supportingCitations.size / citations.length,
    citationRecall: sentences.length === 0 ? 0 : supportedSentences / sentences.length,
    supportedSentences,
    supportedCitations: supportingCitations.size,
    aisAttribution: sentences.length === 0 ? 0 : totalSupport / sentences.length,
    unsupportedClaims,
    uncitedClaims,
    claims,
    checks,
  };
}

/** Cohen's kappa over two judges' per-sentence labels, with the disagreements named by index. */
export type JudgeAgreement = {
  readonly n: number;
  readonly agreed: number;
  readonly agreement: number;
  readonly kappa: number;
  readonly disagreements: readonly {
    readonly index: number;
    readonly first: string;
    readonly second: string;
  }[];
};

/** Agreement between two judges' verdict lists, one verdict per sentence. */
export function judgeAgreement(
  first: readonly string[],
  second: readonly string[],
): JudgeAgreement {
  if (first.length !== second.length) {
    throw new Error(
      `judges returned ${String(first.length)} and ${String(second.length)} verdicts; ` +
        'they must label the same sentences.',
    );
  }
  const n = first.length;
  if (n === 0) {
    return { n: 0, agreed: 0, agreement: 1, kappa: 1, disagreements: [] };
  }
  const countsFirst = new Map<string, number>();
  const countsSecond = new Map<string, number>();
  const disagreements: { index: number; first: string; second: string }[] = [];
  let agreed = 0;
  for (let index = 0; index < n; index += 1) {
    const a = first[index]!;
    const b = second[index]!;
    countsFirst.set(a, (countsFirst.get(a) ?? 0) + 1);
    countsSecond.set(b, (countsSecond.get(b) ?? 0) + 1);
    if (a === b) {
      agreed += 1;
    } else {
      disagreements.push({ index, first: a, second: b });
    }
  }
  const labels = new Set<string>([...countsFirst.keys(), ...countsSecond.keys()]);
  let expected = 0;
  for (const label of labels) {
    expected += ((countsFirst.get(label) ?? 0) / n) * ((countsSecond.get(label) ?? 0) / n);
  }
  const agreement = agreed / n;
  const kappa = expected === 1 ? 1 : (agreement - expected) / (1 - expected);
  return { n, agreed, agreement, kappa, disagreements };
}

/** The dual-judge audit bar: agreement and kappa a code-fidelity claim needs before it is read. */
export type JudgeAuditBar = {
  readonly minAgreement: number;
  readonly minKappa: number;
};

/** Default bar: 90% agreement and kappa 0.60 (substantial agreement). */
export const JUDGE_AUDIT_BAR: JudgeAuditBar = Object.freeze({
  minAgreement: 0.9,
  minKappa: 0.6,
});

/** The agreement report with an explicit pass/fail verdict against the bar. */
export type JudgeAudit = JudgeAgreement & {
  readonly passed: boolean;
  readonly reasons: readonly string[];
};

/** Apply the dual-judge acceptance bar to two verdict lists. */
export function dualJudgeAudit(
  first: readonly string[],
  second: readonly string[],
  bar: Partial<JudgeAuditBar> = {},
): JudgeAudit {
  const report = judgeAgreement(first, second);
  const minAgreement = bar.minAgreement ?? JUDGE_AUDIT_BAR.minAgreement;
  const minKappa = bar.minKappa ?? JUDGE_AUDIT_BAR.minKappa;
  const reasons: string[] = [];
  if (report.agreement < minAgreement) {
    reasons.push(`agreement ${report.agreement} < required ${minAgreement}`);
  }
  if (report.kappa < minKappa) {
    reasons.push(`kappa ${report.kappa} < required ${minKappa}`);
  }
  return { ...report, passed: reasons.length === 0, reasons };
}
