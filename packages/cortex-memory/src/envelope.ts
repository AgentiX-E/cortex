/**
 * The evidence-bound answer envelope: a typed answer, its citations, and the census behind it.
 *
 * ## Why an envelope next to `Answer`
 *
 * `Answer = string | null` is the right value for a benchmark column: one answer, one decline, scored by
 * one function, and every archived reading is comparable on it. It is the wrong value for a host that
 * has to show a reader *why* an answer is what it is, carry it into an audit, or refuse it under a
 * policy. The envelope is additive: the string-returning methods keep their exact semantics, and the
 * envelope wraps one of their calls with the facts that were already produced and discarded.
 *
 * ## The three statuses and the six reasons
 *
 * | status | meaning |
 * | --- | --- |
 * | `answered` | the reader returned a string, including `''` (an empty answer is still an answer) |
 * | `abstained` | the reader was consulted and declined, with reason `no-answer` |
 * | `declined` | the product refused without a reader answer: no-evidence, below-threshold, out-of-scope, policy-denied, provider-error |
 *
 * The reason enum is closed and every member maps to one sentence in {@link ANSWER_REFUSAL_MEANING}, in
 * the same form `CiteRefusal` and `CITE_MEANING` use in `cortex-core`: the enum's meaning is its map.
 *
 * ## Citations
 *
 * A reader that was asked for citations writes them inline as `[[quote]]` or `[[#N|quote]]`, where the
 * quote is copied verbatim from one evidence item and `#N` is that item's position in the delivered
 * evidence list. The parser strips the markers for `answer` and keeps every marker as a citation claim.
 * Each claim is resolved through the declared corpus (`declareCorpus` / `verifyCitation`): a claim that
 * resolves carries the resolved span id and character offset, and a claim that does not resolve stays in
 * `citations` with its refusal in `citationVerdicts` -- never silently removed.
 *
 * `citationsEnabled: false` (the option was not switched on) is a different fact from
 * `citationsEnabled: true` with `citations: []` (the reader cited nothing), and the two are kept apart
 * by that field.
 *
 * ## Corpus movement
 *
 * A caller that recorded the corpus fingerprint earlier can pass it as `expectedCorpusFingerprint`. A
 * mismatch does not hide the citations or renumber them: every claim is refused with `corpus-moved` and
 * the census reports the mismatch, because a quote that no longer occurs in the same corpus may have
 * been faithful when it was written and cannot be reported as either valid or invalid now.
 */
import { answerRouteFor, type AnswerRoute } from '@agentix-e/cortex-core';
import { declareCorpus, verifyCitation, type Citation, type CiteRefusal } from './ontology.js';

import type { TelemetryScope } from '@agentix-e/cortex-core/observability';
import type { AugmentationReading } from './augment.js';
import type { PolicyPort, QaScope, VisibilityOf } from './scope.js';

/** The status of one answer envelope. */
export type AnswerStatus = 'answered' | 'abstained' | 'declined';

/** Why an envelope is not an answered value. Closed, one sentence each. */
export type AnswerRefusalReason =
  | 'no-evidence'
  | 'below-threshold'
  | 'out-of-scope'
  | 'policy-denied'
  | 'no-answer'
  | 'provider-error';

/** The definition of the reason enum. */
export const ANSWER_REFUSAL_MEANING: Readonly<Record<AnswerRefusalReason, string>> = Object.freeze({
  'no-evidence':
    'no evidence passed the scope and admission gates, so there was nothing the reader could answer from',
  'below-threshold':
    'the machine abstention gate placed the best admitted evidence below the answering threshold',
  'out-of-scope':
    'the read named no valid scope or the scope excludes these rows, so no evidence may be used',
  'policy-denied':
    'the host policy port denied every admissible row for this scope, so there was nothing to read',
  'no-answer':
    'the reader was consulted and produced no answer that the envelope is allowed to present',
  'provider-error':
    'the reader failed before it could produce an answer, and the failure is reported as a typed decline',
});

/** The reason enum as a list, derived from the map so the two cannot drift. */
export const ANSWER_REFUSAL_REASONS: readonly AnswerRefusalReason[] = Object.freeze(
  Object.keys(ANSWER_REFUSAL_MEANING) as AnswerRefusalReason[],
);

/** One evidence entry as retrieval and the envelope expose it. */
export type EnvelopeEvidence = {
  /** The span id citations name. For stored turns this is the corpus turn identity. */
  readonly id: string;
  readonly sessionId: string;
  readonly ordinal: number;
  readonly text: string;
  /** The retrieval score this entry was ranked by. */
  readonly score: number;
  /** When the evidence happened, on the corpus clock. */
  readonly asOf: number;
};

/** The three counts a retrieval census carries. */
export type RetrievalCensus = {
  /** Candidate rows read from the corpus before the scope filter. */
  readonly candidates: number;
  /** Rows the scope and policy admitted to ranking. */
  readonly admitted: number;
  /** Ranked rows delivered to the answer path. */
  readonly delivered: number;
};

/** A citation claim as the reader wrote it, before resolution against the evidence. */
export type InlineCitation = {
  /** The `#N` or explicit span id written before `|`, or `null` when the marker named none. */
  readonly spanRef: string | null;
  /** The quoted text, exactly as captured between the marker boundaries. */
  readonly quote: string;
};

/** What extraction returns: the answer without markers, and the claims in order. */
export type ExtractedAnswer = {
  readonly text: string;
  readonly citations: readonly InlineCitation[];
};

/**
 * The citation instruction appended to an answering prompt when citations are enabled.
 *
 * Appended rather than interleaved so the prompt a run already rendered stays a byte prefix when the
 * option is off (off is the default and changes nothing), and so the instruction is one constant that
 * the envelope parser and the docs describe together.
 */
export const CITATION_INSTRUCTION = [
  'CITATIONS:',
  'After each sentence that states a fact taken from the evidence, cite it inline as [[quote]], copying `quote` exactly and verbatim from one evidence item.',
  'You may write [[#N|quote]] when the cited item is numbered #N in the evidence block.',
  'Never cite text that does not occur verbatim in an evidence item, and never cite an item you did not use.',
].join('\n');

/**
 * Citation marker bounds: `[[<spanRef|>quote]]`. Scanned with `indexOf` rather than a lazy
 * quantifier, so a reply with many unclosed `[[` opens stays linear.
 */
function citationSpans(
  raw: string,
): { readonly start: number; readonly end: number; readonly body: string }[] {
  const spans: { readonly start: number; readonly end: number; readonly body: string }[] = [];
  let cursor = 0;
  while (cursor < raw.length) {
    const open = raw.indexOf('[[', cursor);
    if (open < 0) break;
    const close = raw.indexOf(']]', open + 2);
    if (close < 0) break;
    spans.push({ start: open, end: close + 2, body: raw.slice(open + 2, close) });
    cursor = close + 2;
  }
  return spans;
}

/**
 * Parse inline citation markers out of a reader reply.
 *
 * A marker whose body has no `|` names no span: the quote is later resolved against every declared span.
 * A marker with a `|` splits at the first one, so a quote containing a pipe survives. An empty prefix
 * before the pipe is treated as "no span named", which keeps `[[|quote]]` from becoming an empty span id.
 */
export function extractInlineCitations(raw: string): ExtractedAnswer {
  const citations: InlineCitation[] = [];
  let text = '';
  let cursor = 0;
  for (const span of citationSpans(raw)) {
    text += raw.slice(cursor, span.start);
    cursor = span.end;
    const body = span.body;
    const bar = body.indexOf('|');
    if (bar < 0) {
      citations.push(Object.freeze({ spanRef: null, quote: body }));
    } else {
      const head = body.slice(0, bar).trim();
      const quote = body.slice(bar + 1);
      citations.push(Object.freeze({ spanRef: head === '' ? null : head, quote }));
    }
  }
  text += raw.slice(cursor);
  return Object.freeze({
    text: text.trim(),
    citations: Object.freeze(citations),
  });
}

/** Why a citation claim was not accepted. `corpus-moved` joins the verifier's own six refusals. */
export type EnvelopeCitationRefusal = CiteRefusal | 'corpus-moved';

/** The verdict for one citation claim. */
export type CitationVerdict =
  | {
      /** Position in `AnswerEnvelope.citations`, zero-based. */
      readonly index: number;
      /** The citation as recorded in the envelope (resolved id and offset when accepted). */
      readonly citation: Citation;
      readonly ok: true;
    }
  | {
      readonly index: number;
      readonly citation: Citation;
      readonly ok: false;
      readonly refusal: EnvelopeCitationRefusal;
      readonly detail: string;
    };

/** The census over one envelope's citations, shaped like `CitationCensus`. */
export type EnvelopeCitationCensus =
  | { readonly ok: true; readonly checked: number; readonly resolved: number }
  | {
      readonly ok: false;
      readonly refusal: EnvelopeCitationRefusal;
      readonly index: number | null;
      readonly detail: string;
    };

/** Everything citation verification produced for one answer. */
export type CitationVerification = {
  readonly citations: readonly Citation[];
  readonly verdicts: readonly CitationVerdict[];
  readonly census: EnvelopeCitationCensus;
  readonly corpusFingerprint: string;
  readonly corpusMoved: boolean;
};

/** Map a `#N` reference to the Nth evidence item's id; anything else is kept as an explicit span id. */
function resolveSpanRef(spanRef: string, evidence: readonly EnvelopeEvidence[]): string {
  const numbered = /^#(\d+)$/.exec(spanRef);
  if (numbered === null) return spanRef;
  const index = Number(numbered[1]) - 1;
  const item = evidence[index];
  return item === undefined ? spanRef : item.id;
}

/**
 * Verify every citation claim against the declared evidence corpus.
 *
 * The returned `citations` and `verdicts` are index-aligned. A failed claim keeps the citation it named
 * (with whatever span it named, or the empty string when none resolved) so an audit can see the bad claim
 * next to the reason it failed.
 */
export function verifyAnswerCitations(
  rawCitations: readonly InlineCitation[],
  evidence: readonly EnvelopeEvidence[],
  options: { readonly expectedCorpusFingerprint?: string | undefined } = {},
): CitationVerification {
  const declared = declareCorpus(evidence.map((item) => ({ id: item.id, text: item.text })));
  if (!declared.ok) {
    const detail = declared.problems.map((problem) => problem.detail).join('; ');
    const asWritten = rawCitations.map((claim) =>
      Object.freeze({ span: claim.spanRef ?? '', quote: claim.quote }),
    );
    return {
      citations: Object.freeze(asWritten),
      verdicts: Object.freeze(
        asWritten.map((citation, index) =>
          Object.freeze({
            index,
            citation,
            ok: false,
            refusal: 'not-a-citation' as const,
            detail,
          }),
        ),
      ),
      census: Object.freeze({
        ok: false,
        refusal: 'not-a-citation' as const,
        index: null,
        detail,
      }),
      corpusFingerprint: '',
      corpusMoved: false,
    };
  }
  const corpus = declared.corpus;
  const expected = options.expectedCorpusFingerprint;
  if (expected !== undefined && expected !== corpus.fingerprint) {
    const asWritten = rawCitations.map((claim) =>
      Object.freeze({ span: claim.spanRef ?? '', quote: claim.quote }),
    );
    const detail =
      `evidence declares corpus ${corpus.fingerprint}, the caller expected ${expected}: ` +
      'the citations cannot be re-audited against a corpus that moved';
    return {
      citations: Object.freeze(asWritten),
      verdicts: Object.freeze(
        asWritten.map((citation, index) =>
          Object.freeze({
            index,
            citation,
            ok: false,
            refusal: 'corpus-moved' as const,
            detail,
          }),
        ),
      ),
      census: Object.freeze({
        ok: false,
        refusal: 'corpus-moved' as const,
        index: null,
        detail,
      }),
      corpusFingerprint: corpus.fingerprint,
      corpusMoved: true,
    };
  }
  const citations: Citation[] = [];
  const verdicts: CitationVerdict[] = [];
  const occupy = (
    index: number,
    citation: Citation,
    verdict:
      | { readonly ok: true }
      | {
          readonly ok: false;
          readonly refusal: EnvelopeCitationRefusal;
          readonly detail: string;
        },
  ): void => {
    citations.push(Object.freeze(citation));
    verdicts.push(Object.freeze({ index, citation, ...verdict }));
  };
  rawCitations.forEach((claim, index) => {
    if (claim.spanRef !== null) {
      const span = resolveSpanRef(claim.spanRef, evidence);
      const reading = verifyCitation(corpus, { span, quote: claim.quote });
      if (reading.ok) {
        occupy(index, Object.freeze({ span, quote: claim.quote, offset: reading.offset }), {
          ok: true,
        });
      } else {
        occupy(index, Object.freeze({ span, quote: claim.quote }), {
          ok: false,
          refusal: reading.refusal,
          detail: reading.detail,
        });
      }
      return;
    }
    if (claim.quote.trim() === '') {
      occupy(index, Object.freeze({ span: '', quote: claim.quote }), {
        ok: false,
        refusal: 'empty-quote',
        detail: 'a citation marker carried a blank quote, so it locates no text',
      });
      return;
    }
    const holders: { id: string; reading: ReturnType<typeof verifyCitation> }[] = [];
    for (const span of corpus.spans) {
      const reading = verifyCitation(corpus, { span: span.id, quote: claim.quote });
      if (reading.ok || reading.refusal === 'ambiguous-quote')
        holders.push({ id: span.id, reading });
    }
    if (holders.length === 0) {
      occupy(index, Object.freeze({ span: '', quote: claim.quote }), {
        ok: false,
        refusal: 'quote-absent',
        detail: `the quote does not occur in any of the ${String(corpus.spans.length)} declared spans`,
      });
      return;
    }
    if (holders.length > 1) {
      occupy(index, Object.freeze({ span: '', quote: claim.quote }), {
        ok: false,
        refusal: 'ambiguous-quote',
        detail: `the quote occurs in ${String(holders.length)} spans (${holders
          .map((holder) => holder.id)
          .join(', ')}), so it does not name one piece of evidence`,
      });
      return;
    }
    const holder = holders[0] as { id: string; reading: ReturnType<typeof verifyCitation> };
    if (holder.reading.ok) {
      occupy(
        index,
        Object.freeze({ span: holder.id, quote: claim.quote, offset: holder.reading.offset }),
        { ok: true },
      );
    } else {
      occupy(index, Object.freeze({ span: holder.id, quote: claim.quote }), {
        ok: false,
        refusal: 'ambiguous-quote',
        detail: holder.reading.detail,
      });
    }
  });
  const firstFailure = verdicts.find((verdict) => !verdict.ok);
  const census: EnvelopeCitationCensus =
    firstFailure === undefined
      ? Object.freeze({ ok: true, checked: verdicts.length, resolved: verdicts.length })
      : Object.freeze({
          ok: false,
          refusal: firstFailure.refusal,
          index: firstFailure.index,
          detail: firstFailure.detail,
        });
  return {
    citations: Object.freeze(citations),
    verdicts: Object.freeze(verdicts),
    census,
    corpusFingerprint: corpus.fingerprint,
    corpusMoved: false,
  };
}

/**
 * A deterministic digest of a prompt (or any string), 64-bit FNV-1a in lowercase hex.
 *
 * Not a cryptographic hash and deliberately not one: the digest names the prompt bytes for a census, it
 * authenticates nothing, and a browser-safe one-file implementation keeps the memory package free of
 * the node `crypto` module.
 */
export function digestOfText(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * prime);
  }
  return hash.toString(16).padStart(16, '0');
}

/** The prompt digest an envelope reports, or `null` when no prompt was built. */
export function promptDigestOf(text: string | null): string | null {
  return text === null ? null : digestOfText(text);
}

/** Token counts the reader reported for one answer. */
export type EnvelopeUsage = {
  readonly promptTokens?: number | undefined;
  readonly completionTokens?: number | undefined;
};

/** Everything an answered, abstained or declined envelope carries. */
export type AnswerEnvelope = {
  readonly status: AnswerStatus;
  readonly reason?: AnswerRefusalReason | undefined;
  readonly answer?: string | undefined;
  readonly citations: readonly Citation[];
  readonly citationsEnabled: boolean;
  readonly citationVerdicts: readonly CitationVerdict[];
  readonly citationCensus: EnvelopeCitationCensus;
  readonly corpusFingerprint?: string | undefined;
  readonly evidence: readonly EnvelopeEvidence[];
  readonly route: AnswerRoute;
  readonly promptDigest: string | null;
  readonly retrieval: RetrievalCensus;
  readonly usage?: EnvelopeUsage | undefined;
  readonly asOf: number;
  readonly detail?: string | undefined;
  /** Metadata for injected context blocks; absent when no augmenter contributed. */
  readonly augmentations?: readonly AugmentationReading[] | undefined;
};

/** The empty verification carried by envelopes that never reached an answer. */
export function emptyCitationVerification(): CitationVerification {
  return {
    citations: Object.freeze([]),
    verdicts: Object.freeze([]),
    census: Object.freeze({ ok: true, checked: 0, resolved: 0 }),
    corpusFingerprint: '',
    corpusMoved: false,
  };
}

/** Options for read-only retrieval over the stored corpus. */
export type RetrievalOptions = {
  readonly scope?: QaScope | undefined;
  readonly policy?: PolicyPort | undefined;
  readonly visibilityOf?: VisibilityOf | undefined;
  readonly k?: number | undefined;
  readonly capability?: string | undefined;
  readonly questionType?: string | undefined;
  /** Correlation and host dimensions for this call's spans, metrics and logs. */
  readonly telemetry?: TelemetryScope | undefined;
};

/** What one retrieval call produced: ranked evidence or a typed scope refusal. */
export type RetrievalReading =
  | {
      readonly ok: true;
      readonly route: AnswerRoute;
      readonly items: readonly EnvelopeEvidence[];
      readonly census: RetrievalCensus;
    }
  | {
      readonly ok: false;
      readonly refusal: 'out-of-scope' | 'policy-denied';
      readonly detail: string;
      readonly route: AnswerRoute;
      readonly items: readonly [];
      readonly census: RetrievalCensus;
    };

/** Options for {@link AnswerEnvelope} producing calls; declared here so the memory method has one type. */
export type AnswerEnvelopeOptions = {
  /** The neutral reader scope. Absent or malformed fails closed with `out-of-scope`. */
  readonly scope?: QaScope | undefined;
  /** The host's policy port, evaluated per candidate row before ranking. */
  readonly policy?: PolicyPort | undefined;
  /** Marks each candidate row's visibility; absent means every row is private. */
  readonly visibilityOf?: VisibilityOf | undefined;
  /** Capability label used by the dispatch table. */
  readonly capability?: string | undefined;
  /** Question type used by the dispatch table. */
  readonly questionType?: string | undefined;
  /** The question's own date, forwarded to the temporal route when it takes it. */
  readonly questionDate?: string | undefined;
  /** The instant the answer is as of. Defaults to the memory's injected clock. */
  readonly asOf?: number | undefined;
  /** Retrieval depth. Defaults to the whole admissible set. */
  readonly k?: number | undefined;
  /** What to do when a citation fails verification. `report` keeps the status; `decline` refuses it. */
  readonly citationPolicy?: 'report' | 'decline' | undefined;
  /** A corpus fingerprint the caller expects; a mismatch is surfaced as `corpus-moved`. */
  readonly expectedCorpusFingerprint?: string | undefined;
  /** Token counts supplied by the caller's reader metering, when it has them. */
  readonly usage?: (() => EnvelopeUsage | undefined) | undefined;
  /** Correlation and host dimensions for this call's spans, metrics and logs. */
  readonly telemetry?: TelemetryScope | undefined;
};

/** The answer route for an envelope is the shared dispatch table's target. */
export function envelopeRoute(input: {
  readonly capability?: string | undefined;
  readonly questionType?: string | undefined;
}): AnswerRoute {
  return answerRouteFor(input);
}
