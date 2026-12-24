/**
 * The L2 model producer: one bounded summary per session through an injected LLM.
 *
 * ## What this file completes, and what it still does not do
 *
 * `layers.ts` fixed the `SessionSummary` contract and shipped the zero-cost extractive producer; the
 * bounded 50-session sample (`tools/l2-summary-sample.mjs`) measured that a model summary carries
 * more of a session's terms and numbers than the extractive baseline at a known token cost. This
 * module is the product-side producer that sample was measuring a prototype of: it builds the prompt
 * deterministically, calls the injected `LLM` once, applies the declared character ceiling, carries
 * provenance for exactly the turns it printed, and reports the producer prompt's digest.
 *
 * It does not wire itself into a memory's prompt and it does not pick a model. The caller injects
 * the `LLM` and names the model, so a deployment owns its provider and its budget; `createLazySessionSummaries`
 * owns the single-flight memo, the deadline and the trace/quota admission. The default still is the
 * extractive producer in any product path: the model producer is an explicit opt-in.
 *
 * ## Why the model is part of the default memo version
 *
 * `createLazySessionSummaries` keys its memo on `(scope, sessionId, promptVersion)`. Two models
 * sharing a version would share a memo entry, and the second model's reading would silently be the
 * first model's summary. The default version therefore names the model (`llm-summary-v1:<model>`),
 * and a caller who overrides `promptVersion` takes responsibility for the same property, exactly as
 * it does for any other prompt change.
 *
 * ## Refusals are values, and cancellation is terminal
 *
 * A blank reply, a session with no non-blank turn and a provider that throws with `retryable: false`
 * all leave as `LayerFailure` with their own `kind`. The abort signal a caller holds is forwarded to
 * `LLM.complete`, which also stops a transport that honours it; the producer checks it again after
 * the reply so a summary that arrived after its deadline is dropped rather than delivered or cached.
 */
import { createTokenizer, type LLM, type Tokenizer } from '@agentix-e/cortex-core';
import { assertIsolation, type IsolationContext } from '@agentix-e/cortex-core/isolation';
import { digestOfText } from './envelope.js';
import { LayerFailure, type SessionSummary, type SessionTurn } from './layers.js';

/** The producer prompt. The same wording the bounded fidelity sample measured. */
const SYSTEM_PROMPT =
  'You summarise one conversation session for later question answering. Keep every fact, name, ' +
  'number, date, place and stated preference; write it as a compact plain-text note, one item per ' +
  'line, at most 120 words. Do not add facts that are not in the session. Output plain text only.';

const DEFAULT_PROMPT_VERSION = 'llm-summary-v1';
const DEFAULT_TRANSCRIPT_CHARS = 12_000;
const DEFAULT_TURN_CHARS = 1_500;
const DEFAULT_COMPLETION_TOKENS = 240;

/** One session to summarise: its id, the turns in arrival order, and the write scope. */
export type ModelSummaryRequest = {
  readonly sessionId: string;
  readonly turns: readonly SessionTurn[];
  readonly isolation: IsolationContext;
};

/** What the model producer needs: an injected LLM, the model name, and a declared ceiling. */
export type ModelSummaryOptions = {
  /** The injected provider; this package constructs no client and owns no API key. */
  readonly llm: LLM;
  /** The model the injected adapter serves; part of the default memo version and the digest. */
  readonly model: string;
  /** The most characters the produced summary may carry. Required: the product has no default. */
  readonly chars: number;
  /** Overrides the default `llm-summary-v1:<model>`; must be unique per prompt and model. */
  readonly promptVersion?: string;
  /** Characters of transcript handed to the model. Default 12,000. */
  readonly transcriptChars?: number;
  /** Characters one turn contributes before an ellipsis. Default 1,500. */
  readonly turnChars?: number;
  /** The provider's completion cap. Default 240; providers may still exceed it. */
  readonly maxCompletionTokens?: number;
  /** Sampling temperature, default 0 (a summary is a reading, not a sample). */
  readonly temperature?: number;
  /** Defaults to the package tokenizer; injected so an artifact can pin its identity. */
  readonly tokenizer?: Tokenizer;
};

/** The producer a caller composes with `createLazySessionSummaries`. */
export interface ModelSessionSummarizer {
  /** The prompt version every returned record carries; pass it to the lazy memo as well. */
  readonly promptVersion: string;
  /** FNV-1a over the prompt version and template; never the prompt body or the session text. */
  readonly promptDigest: string;
  /** The model the injected adapter serves. */
  readonly model: string;
  /** Summarise one session. The signal cancels the call and discards a late reply. */
  summarize(request: ModelSummaryRequest, signal: AbortSignal): Promise<SessionSummary>;
}

function refused(detail: string): LayerFailure {
  return new LayerFailure({ kind: 'refused', layer: 'l2', retryable: false, detail });
}

function timedOut(detail: string): LayerFailure {
  return new LayerFailure({ kind: 'timeout', layer: 'l2', retryable: true, detail });
}

function requireNonBlank(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`${name} must not be blank`);
  return value;
}

function requirePositiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

/**
 * Collapse whitespace and clip one turn to the per-turn ceiling with an ellipsis.
 *
 * The ellipsis marks a clipped turn rather than silently joining two texts, so a reader (and a
 * later fidelity check) can tell a complete turn from a truncated one.
 */
function turnLine(turn: SessionTurn, turnChars: number): string | undefined {
  const compact = turn.content.replace(/\s+/g, ' ').trim();
  if (compact === '') return undefined;
  const clipped = compact.length > turnChars ? `${compact.slice(0, turnChars)}…` : compact;
  return `- ${clipped}`;
}

/** Build the transcript lines and the provenance they stand for, bounded by `transcriptChars`. */
function transcriptOf(
  turns: readonly SessionTurn[],
  turnChars: number,
  transcriptChars: number,
): { readonly lines: string[]; readonly turnIds: string[] } {
  const lines: string[] = [];
  const turnIds: string[] = [];
  for (const turn of turns) {
    const id = requireNonBlank(turn.id, 'turn id');
    const line = turnLine(turn, turnChars);
    if (line === undefined) continue;
    const next = lines.length === 0 ? line : `${lines.join('\n')}\n${line}`;
    if (next.length > transcriptChars) {
      // Nothing fits at all: keep a clipped piece of the first turn rather than sending an empty
      // transcript. A later turn that does not fit ends the transcript, for the same reason the
      // extractive producer stops there: a summary that skips its middle claims a continuity the
      // session did not have.
      if (lines.length === 0) {
        lines.push(line.slice(0, transcriptChars));
        turnIds.push(id);
      }
      break;
    }
    lines.push(line);
    if (!turnIds.includes(id)) turnIds.push(id);
  }
  return { lines, turnIds };
}

/**
 * Build the model-backed L2 producer.
 *
 * Construction validates the options so a misconfigured producer fails before a session is paid
 * for. `summarize` is bound to the instance, so it can be passed directly to
 * `createLazySessionSummaries({ summarize: producer.summarize, promptVersion: producer.promptVersion })`.
 */
export function createModelSessionSummarizer(options: ModelSummaryOptions): ModelSessionSummarizer {
  const model = requireNonBlank(options.model, 'model');
  const chars = requirePositiveInteger(options.chars, 'chars');
  const transcriptChars =
    options.transcriptChars === undefined
      ? DEFAULT_TRANSCRIPT_CHARS
      : requirePositiveInteger(options.transcriptChars, 'transcriptChars');
  const turnChars =
    options.turnChars === undefined
      ? DEFAULT_TURN_CHARS
      : requirePositiveInteger(options.turnChars, 'turnChars');
  const maxCompletionTokens =
    options.maxCompletionTokens === undefined
      ? DEFAULT_COMPLETION_TOKENS
      : requirePositiveInteger(options.maxCompletionTokens, 'maxCompletionTokens');
  const temperature = options.temperature ?? 0;
  if (
    typeof temperature !== 'number' ||
    !Number.isFinite(temperature) ||
    temperature < 0 ||
    temperature > 2
  ) {
    throw new Error('temperature must be a finite number in [0, 2]');
  }
  const promptVersion =
    options.promptVersion === undefined
      ? `${DEFAULT_PROMPT_VERSION}:${model}`
      : requireNonBlank(options.promptVersion, 'promptVersion');
  const promptDigest = digestOfText(`${promptVersion}:${SYSTEM_PROMPT}`);
  const tokenizer = options.tokenizer ?? createTokenizer();
  const { llm } = options;

  async function summarize(
    request: ModelSummaryRequest,
    signal: AbortSignal,
  ): Promise<SessionSummary> {
    const sessionId = requireNonBlank(request.sessionId, 'sessionId');
    if (signal.aborted) throw timedOut('the model summary call was cancelled before it started');
    const isolation = assertIsolation(request.isolation);
    if (request.turns.length === 0) throw refused('a session summary needs at least one turn');
    const { lines, turnIds } = transcriptOf(request.turns, turnChars, transcriptChars);
    if (lines.length === 0) throw refused('a session summary needs at least one non-blank turn');

    const prompt = `${SYSTEM_PROMPT}\n\nSession transcript:\n${lines.join('\n')}\n\nWrite the session summary.`;
    let raw: string;
    try {
      raw = await llm.complete(prompt, {
        temperature,
        maxTokens: maxCompletionTokens,
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw timedOut('the model summary call was cancelled');
      if (error instanceof LayerFailure) throw error;
      if (error instanceof Error && error.name === 'SpendCapExceededError') {
        throw new LayerFailure({
          kind: 'budget',
          layer: 'l2',
          retryable: false,
          detail: error.message,
        });
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new LayerFailure({ kind: 'provider', layer: 'l2', retryable: true, detail });
    }
    // A reply that arrives after the deadline is dropped, not delivered: the record is a reading
    // with a price, and a caller that stopped waiting has already moved on.
    if (signal.aborted) throw timedOut('the model summary call was cancelled');
    if (typeof raw !== 'string' || raw.trim() === '')
      throw refused('the model returned an empty summary');
    const trimmed = raw.trim();
    const text = trimmed.length > chars ? trimmed.slice(0, chars).trimEnd() : trimmed;
    return Object.freeze({
      layer: 'l2',
      key: sessionId,
      text,
      sourceTurnIds: Object.freeze(turnIds),
      promptVersion,
      promptDigest,
      isolation,
      tokenizerId: tokenizer.id,
      tokenizerVersion: tokenizer.version,
      producer: 'model',
    });
  }

  return {
    promptVersion,
    promptDigest,
    model,
    summarize,
  };
}
