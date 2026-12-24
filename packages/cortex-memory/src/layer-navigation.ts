/**
 * L2 scene navigation: the block `DESIGN-LAYERED-MEMORY.md` §4.1 puts in front of the reader.
 *
 * ## What this adds and what it leaves alone
 *
 * The layered design names a prompt as `[stable] persona (L3), scene navigation (L2 titles),
 * instructions` followed by the dynamic evidence. The L2 record (`layers.ts`), the lazy memo
 * (`createLazySessionSummaries`), the model producer (`layer-model.ts`) and the trace/quota
 * (`layer-trace.ts`) all exist; what did not exist is the one step that turns a delivered window of
 * sessions into text a reader can read. This module is that step, and it is deliberately the only
 * thing it does: the block is bounded by `blockChars`, and `CortexMemory` charges that ceiling to the
 * route's room so the assembled prompt stays within `maxPromptChars` (see `blockChars` on the
 * returned object). The route and the ranking are untouched; only the room the evidence may spend is
 * the route room less this block's ceiling.
 *
 * ## Why it is the sessions the evidence actually carries
 *
 * `tools/measure-lazy-reach.mjs` measured `k` over the top-64 turns a lexical index returns, and
 * the registered arm delivers a window of sessions at 48,460 characters. The two are different sets
 * on most questions, so a summary keyed on the index's hits would pay for sessions the reader never
 * sees and omit sessions it does. The block therefore describes exactly the sessions with at least
 * one turn in the delivered evidence, read off `AssembledPrompt.carried`, and names them by the
 * same `Session N` label the renderer prints (`formatEvidence`, `sessionIndex + 1`). One line per
 * delivered session, nothing else: that is what makes the block a navigation aid rather than a
 * second copy of the evidence.
 *
 * ## Why the memo key is a content digest
 *
 * `answerSessions(question, sessions)` hands the product session texts and no ids, and the benchmark
 * population repeats a session across questions (23,867 instances, 19,195 distinct ids). The key is
 * therefore the FNV-1a digest of the session's admitted turn contents: the same conversation in two
 * questions hashes to the same key and is summarised once, which is the whole saving of lazy
 * production. A session whose admitted text differs is a different key, because a summary of other
 * text would be a summary of a conversation the reader was not shown.
 *
 * ## Why a failure is a count rather than an exception
 *
 * The block is additive context. A summary that times out, is refused by the quota or fails at the
 * provider contributes no line and one count; the question is still answered from the same evidence
 * it would have had. That is the `LayerError`-as-data contract (`DESIGN-LAYERED-MEMORY.md` §5): the
 * session sees the delivered prompt and the list of refusals, never an exception mid-question.
 */
import type { LLM } from '@agentix-e/cortex-core';
import { digestOfText } from './envelope.js';
import type { AdmittedTurn } from './admission.js';
import {
  EXTRACTIVE_PROMPT_VERSION,
  LayerFailure,
  createLazySessionSummaries,
  extractiveSessionSummary,
  type LayerErrorKind,
  type LazySessionSummaries,
  type SessionSummary,
  type SessionTurn,
} from './layers.js';
import { createModelSessionSummarizer } from './layer-model.js';
import {
  createLayerTrace,
  type LayerQuotaLimits,
  type LayerTrace,
  type LayerUsage,
} from './layer-trace.js';
import type { AdmittedSession } from './sessionize.js';
import type { IsolationContext } from '@agentix-e/cortex-core/isolation';

/** The block's first line. A reader can see where navigation ends and `EVIDENCE:` begins. */
export const SCENE_NAVIGATION_HEADER = 'SCENE NAVIGATION:';

/** The most characters one line may carry, after its `Session N: ` label. */
const DEFAULT_LINE_CHARS = 160;

/** The most characters the whole block may carry, header included. */
const DEFAULT_BLOCK_CHARS = 6_000;

/** How many summary requests one `describe` keeps in flight. */
const DEFAULT_CONCURRENCY = 4;

/**
 * The guard-rate cost of one model summary call, in CNY.
 *
 * `tools/measure-lazy-reach.mjs` prices a session the same way: 2,860 prompt tokens at the budget-guard
 * 2 CNY per million and 200 output tokens at 8 CNY per million. It is a reservation for the trace quota
 * rather than a claim about the bill -- the bill is read from the provider's usage block -- and it is
 * the same number the dispatch projection in `PREREGISTRATION-Z4-LAZY-L2.md` uses.
 */
export const L2_SUMMARY_GUARD_CNY = (2_860 * 2 + 200 * 8) / 1_000_000;

/** Calls the trace admits by default: 5,000 sits above the ~3,000 unique sessions the 133-question reach measured. */
const DEFAULT_MAX_CALLS = 5_000;

/** CNY the trace admits by default at the guard rate: 40 CNY, the L2 half of the 90 CNY dispatch ceiling. */
const DEFAULT_MAX_COST_CNY = 40;

export type SceneNavigationOptions = {
  /** The lazy, memoised L2 facade the block reads. Shared across every question of a run. */
  readonly summarize: LazySessionSummaries;
  /** The write scope every request carries; the same value on every call is the same deployment. */
  readonly isolation: IsolationContext;
  /** Characters one line may spend after its label. Defaults to {@link DEFAULT_LINE_CHARS}. */
  readonly lineChars?: number;
  /** Characters the whole block may spend, header included. Defaults to {@link DEFAULT_BLOCK_CHARS}. */
  readonly blockChars?: number;
  /** Requests in flight inside one `describe`. Defaults to {@link DEFAULT_CONCURRENCY}. */
  readonly concurrency?: number;
  /** The producer label the census reports: `extractive` or `model`. Defaults to `unknown`. */
  readonly producer?: string;
  /** The trace the lazy memo writes to, when one was built; its usage joins the census. */
  readonly trace?: LayerTrace;
};

/** What the navigation did over its lifetime, in content-free counters. */
export type SceneNavigationCensus = {
  /** Questions that had at least one delivered session and asked this object for a block. */
  readonly questions: number;
  /** Delivered sessions offered to the memo, counted per occurrence across questions. */
  readonly sessions: number;
  /** Lines the block printed. */
  readonly lines: number;
  /** Lines dropped because the block ceiling was reached. */
  readonly dropped: number;
  /** Occurrences whose key was already known from an earlier question (the lazy saving). */
  readonly reused: number;
  /** Refusals by `LayerError.kind`. */
  readonly failures: Readonly<Record<LayerErrorKind, number>>;
  readonly lineChars: number;
  readonly blockChars: number;
  /** Which producer supplied the lines: `extractive`, `model`, or `unknown` for a hand-built nav. */
  readonly producer: string;
  /** What the lazy memo admitted, when the navigation holds a trace. */
  readonly usage: LayerUsage;
};

/** The navigation object a `CortexMemory` instance holds. */
export interface SceneNavigation {
  /**
   * The block for one question's delivered evidence, or `''` when the evidence carries no session.
   *
   * Deterministic for a fixed memo state: sessions are printed in the order the renderer prints
   * them (the input session list order), and the ceiling stops at the first line that would
   * overflow it.
   */
  describe(input: {
    readonly sessions: readonly AdmittedSession[];
    readonly carried: readonly AdmittedTurn[];
    /**
     * A per-call ceiling clamped to `blockChars`. `CortexMemory` passes the route's room less the
     * room the evidence needs, so a block can never leave the prompt over `maxPromptChars` even when
     * the configured ceiling is wider than the route itself.
     */
    readonly maxChars?: number | undefined;
  }): Promise<string>;
  /** A copy of the counters so far. */
  census(): SceneNavigationCensus;
  /** The ceiling the block may spend, header included; `CortexMemory` reserves this from the room. */
  readonly blockChars: number;
}

/** The key a session's admitted turns hash to. Deliberately exported: tests and artifacts name it. */
export function sessionKeyOf(turns: readonly { readonly content: string }[]): string {
  return `session-${digestOfText(turns.map((turn) => turn.content).join('\n'))}`;
}

/** Collapse whitespace, clip on code points, and mark a clip with an ellipsis. */
function clipLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const points = Array.from(flat);
  if (points.length <= max) return flat;
  return `${points
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}

function requirePositiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function kindOf(error: unknown): LayerErrorKind {
  return error instanceof LayerFailure ? error.kind : 'provider';
}

/**
 * Build the navigation object. All validation happens here rather than at first use, for the
 * reason `createLazySessionSummaries` validates at construction: a misconfigured arm should fail
 * before any question is asked, not after it has paid for one.
 */
export function createSceneNavigation(options: SceneNavigationOptions): SceneNavigation {
  const { summarize, isolation } = options;
  const lineChars = requirePositiveInteger(options.lineChars ?? DEFAULT_LINE_CHARS, 'lineChars');
  const blockChars = requirePositiveInteger(
    options.blockChars ?? DEFAULT_BLOCK_CHARS,
    'blockChars',
  );
  const concurrency = requirePositiveInteger(
    options.concurrency ?? DEFAULT_CONCURRENCY,
    'concurrency',
  );

  const seen = new Set<string>();
  const failures: Record<LayerErrorKind, number> = {
    timeout: 0,
    budget: 0,
    provider: 0,
    refused: 0,
  };
  const producer = options.producer ?? 'unknown';
  let questions = 0;
  let sessions = 0;
  let lines = 0;
  let dropped = 0;
  let reused = 0;

  type Pending = {
    readonly label: number;
    readonly key: string;
    readonly turns: readonly SessionTurn[];
  };

  const request = async (pending: Pending): Promise<SessionSummary | null> => {
    try {
      return await summarize.summaryOf({
        sessionId: pending.key,
        turns: pending.turns,
        isolation,
      });
    } catch (error) {
      failures[kindOf(error)] += 1;
      return null;
    }
  };

  return {
    blockChars,
    async describe({ sessions: admitted, carried, maxChars }) {
      const ceiling =
        maxChars === undefined || !Number.isFinite(maxChars)
          ? blockChars
          : Math.max(0, Math.min(blockChars, Math.floor(maxChars)));
      const delivered = new Set(carried);
      const rendered = admitted.filter((session) =>
        session.turns.some((turn) => delivered.has(turn)),
      );
      // The header alone may not fit a room that an extreme configuration shrank below its length;
      // returning early keeps the block inside its ceiling and avoids paying for lines it cannot
      // print.
      if (rendered.length === 0 || SCENE_NAVIGATION_HEADER.length > ceiling) return '';
      questions += 1;
      sessions += rendered.length;

      const pending: Pending[] = rendered.map((session) => {
        const key = sessionKeyOf(session.turns);
        if (seen.has(key)) reused += 1;
        else seen.add(key);
        return {
          label: session.index + 1,
          key,
          turns: session.turns.map((turn) => ({ id: turn.id, content: turn.content })),
        };
      });

      // A bounded pool rather than `Promise.all`: one question can carry forty sessions, and forty
      // simultaneous requests would put the provider's throttle in charge of the run's wall clock.
      // Results are written by index, so the block is in session order whatever order they finish.
      const summaries: (SessionSummary | null)[] = new Array<SessionSummary | null>(
        pending.length,
      ).fill(null);
      let next = 0;
      const lane = async (): Promise<void> => {
        for (;;) {
          const at = next;
          next += 1;
          const pendingAt = pending[at];
          if (pendingAt === undefined) return;
          summaries[at] = await request(pendingAt);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, lane));

      const block: string[] = [SCENE_NAVIGATION_HEADER];
      let used = SCENE_NAVIGATION_HEADER.length;
      for (let at = 0; at < pending.length; at += 1) {
        const pendingAt = pending[at] as Pending;
        const summary = summaries[at];
        if (summary === null || summary === undefined) continue;
        const line = `Session ${pendingAt.label}: ${clipLine(summary.text, lineChars)}`;
        // One newline separates every line from the previous one, header included.
        if (used + 1 + line.length > ceiling) {
          dropped += 1;
          continue;
        }
        used += 1 + line.length;
        block.push(line);
        lines += 1;
      }
      return block.length === 1 ? '' : block.join('\n');
    },
    census: () =>
      Object.freeze({
        questions,
        sessions,
        lines,
        dropped,
        reused,
        failures: Object.freeze({ ...failures }),
        lineChars,
        blockChars,
        producer,
        usage: options.trace?.usage() ?? Object.freeze({ calls: 0, chars: 0, costCny: 0 }),
      }),
  };
}

/** What `createL2SceneNavigation` needs to compose one producer, its memo, its quota and the block. */
export type L2SceneOptions = {
  /** `extractive` makes no model call; `model` needs `llm` and `model`. */
  readonly producer: 'extractive' | 'model';
  /** The injected provider, required for `model`. */
  readonly llm?: LLM;
  /** The model name the provider serves, required for `model`; part of the memo version. */
  readonly model?: string;
  /** The deployment scope every summary request carries. */
  readonly isolation: IsolationContext;
  /** Characters one navigation line may spend after its label. */
  readonly lineChars?: number;
  /** Characters the whole block may spend. */
  readonly blockChars?: number;
  /** Calls the quota admits; defaults to {@link DEFAULT_MAX_CALLS}. */
  readonly maxCalls?: number;
  /** CNY the quota admits at `costPerCallCny`; defaults to {@link DEFAULT_MAX_COST_CNY}. */
  readonly maxCostCny?: number;
  /** Guard-rate reservation per model call; defaults to {@link L2_SUMMARY_GUARD_CNY}. */
  readonly costPerCallCny?: number;
  /** Requests in flight inside one `describe`. */
  readonly concurrency?: number;
};

/**
 * Compose the whole L2 path: producer, lazy memo, trace quota and the navigation block.
 *
 * The quota is the paid seat belt of the arm: a summary beyond `maxCalls` or `maxCostCny` is refused
 * before the provider is called and becomes a counted `budget` refusal rather than a line of text.
 * Extractive costs nothing, so its reservation is zero and only the call ceiling can bite.
 */
export function createL2SceneNavigation(options: L2SceneOptions): SceneNavigation {
  const lineChars = options.lineChars ?? DEFAULT_LINE_CHARS;
  const quota: Partial<LayerQuotaLimits> = {
    maxCalls: options.maxCalls ?? DEFAULT_MAX_CALLS,
    maxCostCny: options.maxCostCny ?? DEFAULT_MAX_COST_CNY,
  };
  const trace = createLayerTrace({ quota });
  const costPerCallCny =
    options.producer === 'extractive' ? 0 : (options.costPerCallCny ?? L2_SUMMARY_GUARD_CNY);

  let summarize: LazySessionSummaries;
  if (options.producer === 'model') {
    if (options.llm === undefined || options.model === undefined || options.model.trim() === '') {
      throw new Error("producer 'model' needs an injected llm and a non-blank model");
    }
    const producer = createModelSessionSummarizer({
      llm: options.llm,
      model: options.model,
      chars: lineChars,
    });
    summarize = createLazySessionSummaries({
      summarize: producer.summarize,
      promptVersion: producer.promptVersion,
      trace,
      costPerCallCny,
    });
  } else {
    summarize = createLazySessionSummaries({
      summarize: (request) =>
        extractiveSessionSummary({
          sessionId: request.sessionId,
          turns: request.turns,
          chars: lineChars,
          isolation: request.isolation,
        }),
      promptVersion: EXTRACTIVE_PROMPT_VERSION,
      trace,
      costPerCallCny,
    });
  }

  return createSceneNavigation({
    summarize,
    isolation: options.isolation,
    lineChars,
    blockChars: options.blockChars ?? DEFAULT_BLOCK_CHARS,
    concurrency: options.concurrency ?? DEFAULT_CONCURRENCY,
    producer: options.producer,
    trace,
  });
}
