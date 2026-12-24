/**
 * The shapes of the domain tool runtime, kept apart from the loop so the parser and the runtime
 * share one vocabulary without importing each other in a cycle.
 */
import type { LLM } from '@agentix-e/cortex-core';

/**
 * One parameter as a host's tool surface reports it.
 *
 * Structural on purpose: the shipped surface lives behind `@agentix-e/cortex-core/ontology`, and the
 * product path is forbidden from importing the ontology layer. Naming the three fields here lets a
 * deployment pass any surface shaped like `createToolSurface` without dragging the layer in.
 */
type ToolParameterView = {
  readonly name: string;
  readonly type?: string;
  readonly required?: boolean;
};

/** One tool's signature, as the surface publishes it. */
export type ToolSchemaView = {
  readonly name: string;
  readonly parameters: readonly ToolParameterView[];
};

/** A domain's published list, or why the surface holds no such domain. */
type ToolListingView =
  | {
      readonly ok: true;
      readonly domain: string;
      readonly description?: string;
      readonly tools: readonly ToolSchemaView[];
    }
  | { readonly ok: false; readonly reason: string; readonly detail: string };

/** The tool a call names, or why this domain does not offer it. */
type ToolCallView =
  | { readonly ok: true; readonly domain: string; readonly tool: ToolSchemaView }
  | { readonly ok: false; readonly reason: string; readonly detail: string };

/** One decision from the model, after parsing. */
export type ToolDecision =
  | {
      readonly action: 'call';
      readonly tool: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    }
  | { readonly action: 'done' }
  | { readonly action: 'unparsed'; readonly reason: string };

/** What one step did. `step` is zero-based and counts model turns. */
export type ToolStep = {
  readonly step: number;
  readonly action: 'call' | 'done' | 'unparsed';
  readonly tool: string | null;
  readonly arguments: Readonly<Record<string, unknown>> | null;
  readonly outcome:
    | { readonly kind: 'result'; readonly observation: string }
    | { readonly kind: 'refused'; readonly reason: string; readonly detail: string }
    | { readonly kind: 'error'; readonly detail: string }
    | { readonly kind: 'none' }
    | { readonly kind: 'unparsed'; readonly reason: string };
  /** Characters of the prompt that produced this decision. Zero for the `maxSteps: 0` control. */
  readonly promptChars: number;
};

/** Why the run stopped. Each member is a distinct operational fact. */
export type ToolStopReason =
  'done' | 'step-limit' | 'unparsed' | 'llm-error' | 'budget' | 'unknown-domain';

/** The whole run, serialisable as-is. */
export type ToolTrace = {
  readonly domain: string;
  readonly steps: readonly ToolStep[];
  /** Model calls, at most `maxSteps`. */
  readonly calls: number;
  /** Total characters of prompt across every call. The bill, before tokenisation. */
  readonly promptChars: number;
  /** Observations delivered to the model, in order: tool results, refusals and executor errors. */
  readonly observations: readonly string[];
  readonly stop: ToolStopReason;
};

/** Everything the runtime is allowed to vary. */
export type ToolRunOptions = {
  readonly domain: string;
  readonly task: string;
  /**
   * A published tool surface, structurally `cortex-memory`'s `createToolSurface` result. `list`
   * detects an unknown domain before any provider call, `render` is the domain's listing text the
   * prompt carries (the shipped surface renders it through `renderToolList`), and `resolve` is the
   * enforcement boundary a call is checked against. All three are projections of one registry.
   */
  readonly surface: {
    /**
     * Every published domain, when the surface knows them. Optional because a structural surface
     * predating discovery can still be passed; `directoryChars` refuses one that omits it.
     */
    readonly domains?: readonly string[];
    readonly list: (domain: string) => ToolListingView;
    readonly resolve: (domain: string, tool: string) => ToolCallView;
    readonly render: (domain: string) => string;
  };
  /**
   * Character ceiling for a domain directory prepended to the prompt, rendered by
   * `planAssetDirectory`. Absent makes the prompt byte-identical to a runtime without discovery;
   * present, the directory block is part of every prompt and is charged to `budgetChars`.
   */
  readonly directoryChars?: number;
  readonly llm: LLM;
  /**
   * Run one resolved tool. The runtime validates the name and arguments before calling this, so
   * the executor never sees a tool outside the domain or an argument the schema refused.
   */
  readonly execute: (call: {
    readonly domain: string;
    readonly tool: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  }) => string | Promise<string>;
  /** Model calls allowed. `0` makes no call and returns `step-limit`. Default `4`. */
  readonly maxSteps?: number;
  /** `max_tokens` for one decision. Default `512`. */
  readonly maxTokens?: number;
  /** Characters kept from one executor result. Default `2000`. */
  readonly observationChars?: number;
  /** Ceiling on prompt characters across all calls. Default `40000`. */
  readonly budgetChars?: number;
};
