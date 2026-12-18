/**
 * Multi-step retrieval in the evaluation arm, behind an explicit flag.
 *
 * ## Why an explicit flag and a parity arm
 *
 * `@agentix-e/cortex-ai/agent` has held the loop for a while (`retrieveStepwise`), and the product has
 * held a way to ask its own index (`CortexMemory.search`). What was missing in the evaluation arm was
 * a switch: zero occurrences of `multiStep` in `cortex-eval` meant the mechanism could be neither
 * admitted, rejected nor priced. This module supplies the switch and the instrument around it.
 *
 * The switch has two states, and the zero state is not "off" but a **parity control**:
 *
 * - `multiStep: 0` delegates every call to the registered arm unchanged. Its answers and prompts are
 *   therefore byte-identical to the control by construction, which is the precondition the
 *   pre-registration placed on any dispatch (`maxSteps: 0` reproduces the registered arm question for
 *   question).
 * - `multiStep: 1` runs the loop on the `multi-session` route only. Every other route delegates, so a
 *   delta cannot be attributed to a route the mechanism never touched.
 *
 * Absence of the option is the registered configuration: the wrapper is not constructed at all and
 * default readings do not change.
 *
 * ## What the evaluator refuses
 *
 * A positive delta is not enough to adopt a mechanism. `evaluateMultiStepArm` pairs the two arms
 * question by question, computes the exact McNemar p-value and the prompt-token cost ratio, and
 * applies the pre-registered bar. Anything short of the bar is a **negative verdict**, and the
 * default stays off. A run whose traces show no reader query or no step that added turns is an
 * **instrumentation failure** rather than a negative: the mechanism never exercised, so the run
 * cannot say anything about it.
 */
import type { LLM } from '@agentix-e/cortex-core';
import {
  composeAgentPrompt,
  retrieveStepwise,
  type AgentTrace,
  type Renderer,
  type Retrieval,
} from '@agentix-e/cortex-ai/agent';

import { mcnemarPValue } from './metrics.js';
import type { Answer, SessionAwareMemorySystem } from './types.js';

/** How many reader decisions the arm may spend after the seed retrieval. */
export type MultiStepDepth = 0 | 1;

/** The pre-registered bar, in one frozen record. */
export type MultiStepBar = {
  readonly minDeltaQuestions: number;
  readonly alpha: number;
  readonly maxCostRatio: number;
};

/**
 * The pre-registered bar, in one frozen record.
 *
 * The numbers are the ones the multi-step pre-registration fixes: on the paired `multi-session`
 * roster a gain of at least three questions, exact two-sided McNemar at `p < 0.05`, and a prompt-token
 * cost ratio no higher than 1.30x the control. They live here rather than in the caller so a dispatch
 * cannot lower its own bar by accident.
 */
export const MULTI_STEP_BAR: MultiStepBar = Object.freeze({
  minDeltaQuestions: 3,
  alpha: 0.05,
  maxCostRatio: 1.3,
});

/** One question's decision trace, plus how many new turns the reader's own steps added. */
export type MultiStepQuestionTrace = {
  readonly question: string;
  readonly trace: AgentTrace;
  /** Sum of `added.length` over steps after the seed: the turns the reader added. */
  readonly newTurns: number;
};

/** The structural surface of the wrapped system: the session-aware contract plus its traces. */
export type MultiStepSessionAwareSystem = SessionAwareMemorySystem & {
  /** Copies of every trace produced by a `multiStep: 1` call, in arrival order. */
  readonly multiStepTraces: () => readonly MultiStepQuestionTrace[];
  /** Forwarded from the base system only when the base exposes it. */
  readonly lastPromptText?: () => string | null;
  /** Forwarded from the base system only when the base exposes it. */
  readonly lastRawOutput?: () => string | null;
  /** Forwarded from the base system only when the base exposes it. */
  readonly lastRetrievedContext?: () => readonly string[] | null;
};

/** Everything the wrapper needs from its caller; no provider and no renderer is built here. */
export type MultiStepSystemOptions<Config> = {
  readonly multiStep: MultiStepDepth;
  readonly llm: LLM;
  /**
   * Builds the retriever for one question's corpus.
   *
   * A factory because every question carries its own sessions; the caller passes the product's own
   * search (`CortexMemory.search` through `indexRetrieval`) so the second look ranks with the same
   * index the registered arm ranks with.
   */
  readonly retrievalFor: (
    turns: readonly string[],
    sessionOf: readonly number[] | undefined,
  ) => Retrieval;
  /** The registered renderer (`renderInOrder`), passed as an instance rather than a package name. */
  readonly renderer: Renderer<Config>;
  /** The registered renderer options: contract, room, ask. */
  readonly config: Config;
  /** Turns the raw reader reply into the arm's `Answer` (`parseAnswer` in the product). */
  readonly parse: (raw: string) => Answer;
  /** Final answer call. Absent means `llm.complete(prompt)`. */
  readonly ask?: (prompt: string) => Promise<string>;
  readonly k?: number;
  readonly digestChars?: number;
  readonly digestTurns?: number;
  readonly budgetChars?: number;
  readonly decisionTokens?: number;
};

/** Turn id to session ordinal, derived from the boundaries rather than guessed from text. */
function boundariesOf(sessions: readonly (readonly string[])[]): number[] {
  const sessionOf: number[] = [];
  for (const [index, session] of sessions.entries()) {
    for (let turn = 0; turn < session.length; turn += 1) sessionOf.push(index);
  }
  return sessionOf;
}

type BaseAccessor<T> = () => T | null;

function accessorOf<T>(base: object, name: string): BaseAccessor<T> | undefined {
  const candidate = (base as Record<string, unknown>)[name];
  if (typeof candidate !== 'function') return undefined;
  return (candidate as BaseAccessor<T>).bind(base);
}

/**
 * Wrap a session-aware system with the multi-step arm.
 *
 * `multiStep: 0` is the parity control and delegates `answerSessions` without touching the loop.
 * `multiStep: 1` runs exactly one reader decision on `multi-session` questions and composes the final
 * prompt through the caller's registered renderer. Every other method — on every depth — delegates to
 * the base system, so the intervention cannot reach a route it did not name.
 */
export function withMultiStep<Config>(
  base: SessionAwareMemorySystem,
  options: MultiStepSystemOptions<Config>,
): MultiStepSessionAwareSystem {
  const traces: MultiStepQuestionTrace[] = [];
  let ownLast = false;
  let lastPrompt: string | null = null;
  let lastRawOutput: string | null = null;
  let lastRetrieved: readonly string[] | null = null;

  const delegated = <T>(call: () => Answer | Promise<Answer> | T): Answer | Promise<Answer> | T => {
    ownLast = false;
    return call();
  };

  const wrapped: MultiStepSessionAwareSystem = {
    name: base.name,
    answer: (question, context, sessions) =>
      delegated(() => base.answer(question, context, sessions)) as Answer | Promise<Answer>,
    answerSessions: async (question, sessions): Promise<Answer> => {
      if (options.multiStep === 0) {
        ownLast = false;
        return base.answerSessions(question, sessions);
      }
      if (sessions.length === 0) {
        ownLast = false;
        return base.answerSessions(question, sessions);
      }
      const turns = sessions.flat();
      const sessionOf = boundariesOf(sessions);
      const retrieval = options.retrievalFor(turns, sessionOf);
      const result = await retrieveStepwise(question, {
        retrieval,
        llm: options.llm,
        maxSteps: 1,
        ...(options.k === undefined ? {} : { k: options.k }),
        ...(options.digestChars === undefined ? {} : { digestChars: options.digestChars }),
        ...(options.digestTurns === undefined ? {} : { digestTurns: options.digestTurns }),
        ...(options.budgetChars === undefined ? {} : { budgetChars: options.budgetChars }),
        ...(options.decisionTokens === undefined ? {} : { decisionTokens: options.decisionTokens }),
      });
      const newTurns = result.trace.steps
        .slice(1)
        .reduce((total, step) => total + step.added.length, 0);
      traces.push({ question, trace: result.trace, newTurns });
      const composed = composeAgentPrompt(question, turns, result.selected, {
        renderer: options.renderer,
        config: options.config,
      });
      lastPrompt = composed.prompt;
      lastRetrieved = composed.carried.map((turn) => turns[turn.ordinal] as string);
      ownLast = true;
      const raw = await (options.ask === undefined
        ? options.llm.complete(composed.prompt)
        : options.ask(composed.prompt));
      lastRawOutput = raw;
      return options.parse(raw);
    },
    ...(base.answerTemporal === undefined
      ? {}
      : {
          answerTemporal: (
            question: string,
            context: string[],
            questionDate?: string,
            sessions?: string[][],
          ) =>
            delegated(() => base.answerTemporal!(question, context, questionDate, sessions)) as
              Answer | Promise<Answer>,
        }),
    ...(base.answerAbstention === undefined
      ? {}
      : {
          answerAbstention: (question: string, context: string[], sessions?: string[][]) =>
            delegated(() => base.answerAbstention!(question, context, sessions)) as
              Answer | Promise<Answer>,
        }),
    ...(base.answerAssistant === undefined
      ? {}
      : {
          answerAssistant: (question: string, context: string[], sessions?: string[][]) =>
            delegated(() => base.answerAssistant!(question, context, sessions)) as
              Answer | Promise<Answer>,
        }),
    ...(base.answerPreference === undefined
      ? {}
      : {
          answerPreference: (question: string, context: string[], sessions?: string[][]) =>
            delegated(() => base.answerPreference!(question, context, sessions)) as
              Answer | Promise<Answer>,
        }),
    ...(base.answerKnowledgeUpdate === undefined
      ? {}
      : {
          answerKnowledgeUpdate: (question: string, context: string[], sessions?: string[][]) =>
            delegated(() => base.answerKnowledgeUpdate!(question, context, sessions)) as
              Answer | Promise<Answer>,
        }),
    multiStepTraces: () => traces.map((entry) => ({ ...entry })),
  };

  const promptAccessor = accessorOf<string>(base, 'lastPromptText');
  if (promptAccessor !== undefined) {
    Object.defineProperty(wrapped, 'lastPromptText', {
      value: (): string | null => (ownLast ? lastPrompt : promptAccessor()),
    });
  }
  const rawAccessor = accessorOf<string>(base, 'lastRawOutput');
  if (rawAccessor !== undefined) {
    Object.defineProperty(wrapped, 'lastRawOutput', {
      value: (): string | null => (ownLast ? lastRawOutput : rawAccessor()),
    });
  }
  const retrievedAccessor = accessorOf<readonly string[]>(base, 'lastRetrievedContext');
  if (retrievedAccessor !== undefined) {
    Object.defineProperty(wrapped, 'lastRetrievedContext', {
      value: (): readonly string[] | null => (ownLast ? lastRetrieved : retrievedAccessor()),
    });
  }
  return wrapped;
}

/** What the run's traces say about whether the mechanism actually executed. */
export type MultiStepTraceSummary = {
  readonly questions: number;
  readonly queries: number;
  /** Reader steps (after the seed) whose `added` list was non-empty. */
  readonly stepsWithNewTurns: number;
  readonly newTurns: number;
  readonly calls: number;
  readonly promptChars: number;
};

/** Sum the loop's own counters over every recorded trace. */
export function summarizeMultiStepTraces(traces: readonly AgentTrace[]): MultiStepTraceSummary {
  let queries = 0;
  let stepsWithNewTurns = 0;
  let newTurns = 0;
  let calls = 0;
  let promptChars = 0;
  for (const trace of traces) {
    queries += trace.queries;
    calls += trace.calls;
    promptChars += trace.promptChars;
    for (const step of trace.steps.slice(1)) {
      if (step.added.length > 0) stepsWithNewTurns += 1;
      newTurns += step.added.length;
    }
  }
  return {
    questions: traces.length,
    queries,
    stepsWithNewTurns,
    newTurns,
    calls,
    promptChars,
  };
}

/**
 * Refuse a run in which the mechanism never produced evidence.
 *
 * Both conditions are required: `queries > 0` says the reader decided to search at least once, and
 * `stepsWithNewTurns > 0` says a search brought back turns the seed retrieval did not already hold.
 * A run with queries but no new turns is a loop that repeated itself; a run with neither is a stage
 * that reached no model or no index. Neither is a measurement of the mechanism.
 */
export function assertMultiStepInstrumented(traces: readonly AgentTrace[]): MultiStepTraceSummary {
  const summary = summarizeMultiStepTraces(traces);
  if (summary.queries <= 0 || summary.stepsWithNewTurns <= 0) {
    throw new Error(
      `multi-step instrumentation failed: trace.queries=${summary.queries} (` +
        `${summary.queries > 0 ? 'ok' : 'expected > 0'}), steps with newTurns > 0=` +
        `${summary.stepsWithNewTurns} (${summary.stepsWithNewTurns > 0 ? 'ok' : 'expected > 0'}). ` +
        'The mechanism did not both query and add evidence, so this run is void rather than negative.',
    );
  }
  return summary;
}

/** One paired question's reading. Correctness is boolean; cost is prompt tokens for that question. */
export type MultiStepPairedReading = {
  readonly id: string;
  readonly baselineCorrect: boolean;
  readonly featureCorrect: boolean;
  readonly baselinePromptTokens: number;
  readonly featurePromptTokens: number;
};

/** Input to the verdict: paired readings plus the traces the instrumentation assertion reads. */
export type MultiStepEvaluationInput = {
  readonly readings: readonly MultiStepPairedReading[];
  readonly traces: readonly AgentTrace[];
  readonly bar?: Partial<MultiStepBar> | undefined;
};

/** The verdict and the numbers it was reached from. */
export type MultiStepEvaluation = {
  readonly verdict: 'adopted' | 'negative' | 'instrumentation-failed';
  readonly questions: number;
  readonly baselineCorrect: number;
  readonly featureCorrect: number;
  readonly deltaQuestions: number;
  readonly mcnemar: {
    readonly improved: number;
    readonly regressed: number;
    readonly pValue: number;
  };
  readonly costRatio: number;
  readonly instrumentation: MultiStepTraceSummary;
  readonly reasons: readonly string[];
};

function nonNegativeFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number, got ${String(value)}`);
  }
  return value;
}

/**
 * Decide whether the multi-step arm clears its pre-registered bar.
 *
 * The negative-verdict rule is the default: adoption requires **all** of the pre-registered bars, and
 * anything else is `negative` (or `instrumentation-failed` when the mechanism did not execute). No
 * downstream code reads an accuracy delta from here without consulting `verdict`.
 */
export function evaluateMultiStepArm(input: MultiStepEvaluationInput): MultiStepEvaluation {
  const { readings, traces } = input;
  const bar = {
    minDeltaQuestions: input.bar?.minDeltaQuestions ?? MULTI_STEP_BAR.minDeltaQuestions,
    alpha: input.bar?.alpha ?? MULTI_STEP_BAR.alpha,
    maxCostRatio: input.bar?.maxCostRatio ?? MULTI_STEP_BAR.maxCostRatio,
  };
  let baselineCorrect = 0;
  let featureCorrect = 0;
  let improved = 0;
  let regressed = 0;
  let baselineTokens = 0;
  let featureTokens = 0;
  for (const reading of readings) {
    if (reading.baselineCorrect) baselineCorrect += 1;
    if (reading.featureCorrect) featureCorrect += 1;
    if (!reading.baselineCorrect && reading.featureCorrect) improved += 1;
    if (reading.baselineCorrect && !reading.featureCorrect) regressed += 1;
    baselineTokens += nonNegativeFinite(
      reading.baselinePromptTokens,
      `readings[${reading.id}].baselinePromptTokens`,
    );
    featureTokens += nonNegativeFinite(
      reading.featurePromptTokens,
      `readings[${reading.id}].featurePromptTokens`,
    );
  }
  const pValue = mcnemarPValue(regressed, improved);
  const costRatio =
    baselineTokens === 0
      ? featureTokens === 0
        ? 1
        : Number.POSITIVE_INFINITY
      : featureTokens / baselineTokens;
  const instrumentation = summarizeMultiStepTraces(traces);
  const reasons: string[] = [];

  let verdict: MultiStepEvaluation['verdict'];
  if (instrumentation.queries <= 0 || instrumentation.stepsWithNewTurns <= 0) {
    verdict = 'instrumentation-failed';
    reasons.push(
      `instrumentation: trace.queries=${instrumentation.queries}, steps with newTurns > 0=` +
        `${instrumentation.stepsWithNewTurns}`,
    );
  } else {
    const delta = featureCorrect - baselineCorrect;
    if (delta < bar.minDeltaQuestions) {
      reasons.push(`delta ${delta} < required +${bar.minDeltaQuestions}`);
    }
    if (pValue >= bar.alpha) {
      reasons.push(`McNemar p=${pValue} >= alpha ${bar.alpha}`);
    }
    if (costRatio > bar.maxCostRatio) {
      reasons.push(`cost ratio ${costRatio} > ceiling ${bar.maxCostRatio}`);
    }
    verdict = reasons.length === 0 ? 'adopted' : 'negative';
  }

  return {
    verdict,
    questions: readings.length,
    baselineCorrect,
    featureCorrect,
    deltaQuestions: featureCorrect - baselineCorrect,
    mcnemar: { improved, regressed, pValue },
    costRatio,
    instrumentation,
    reasons,
  };
}
