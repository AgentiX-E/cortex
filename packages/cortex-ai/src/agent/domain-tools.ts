/**
 * The domain tool runtime: one published domain's tools, in the prompt, with the partition enforced
 * on the way out as well as on the way in.
 *
 * ## What this connects
 *
 * `renderToolList` shipped with `O-80` and had no caller in a prompt-building path: a host could
 * create a tool surface and render a domain, but no loop asked a model to call one of its tools.
 * That gap made a shipped mechanism read as a used one. This module closes it with the smallest
 * runtime the product promised: a caller names a domain, the loop renders exactly that domain's
 * listing into the prompt, parses the model's JSON decision, resolves the call against the same
 * domain (refusing a neighbour's tool with that neighbour named), validates the arguments against
 * the published signature, executes the tool through a caller-supplied function, and feeds the
 * observation back until the model is done or a budget ends the run.
 *
 * ## Why it is not folded into `retrieveStepwise`
 *
 * `retrieveStepwise` has three fixed tools over one retrieval contract and prints no schema into
 * text on purpose, so a weak model can run it. A published domain can enumerate any tools, with
 * any parameters, and the prompt has to carry the signatures or the model is guessing argument
 * names. Folding the two would put a schema block into a measured prompt and turn a domain tool
 * into a search tool. Two loops with one shared reply reader (`reply.ts`) is the split that keeps
 * both contracts honest.
 *
 * ## Why the partition is checked twice
 *
 * The listing in the prompt is the domain's own: the surface's `render(domain)`, which the shipped
 * `createToolSurface` builds from `renderToolList(toolsOf(registry, domain))`, so the model is not
 * offered a neighbour's tool. Resolution still goes through the surface's `resolve(domain, tool)`,
 * because a prompt is not an enforcement boundary: a model can name a tool it was never offered,
 * and the refusal has to be the surface's (`unlisted-tool`, naming the domain that holds it)
 * rather than this module's guess. A refusal is also fed back as an observation so the model can
 * correct itself inside the same run instead of losing the task.
 *
 * ## Why every refusal is data
 *
 * An argument that fails the schema never reaches the executor; a tool the domain does not hold
 * never does either. Both are recorded on the step with the detail a caller can print and with
 * the text the model saw, so "the model tried the wrong domain" and "the executor failed" are
 * distinguishable in a trace without reading a log.
 */
import type { CompleteOptions, JsonSchema } from '@agentix-e/cortex-core';

import {
  planAssetDirectory,
  type AssetDirectory,
  type AssetDirectoryOptions,
  type AssetDirectorySurface,
} from './asset-directory.js';
import { parseToolDecision } from './tool-decision.js';
import type {
  ToolDecision,
  ToolRunOptions,
  ToolSchemaView,
  ToolStep,
  ToolStopReason,
  ToolTrace,
} from './tool-types.js';

/**
 * The schema sent as `response_format: json_object`. Like the retrieval loop's schema it travels in
 * the request body, not in the prompt text, so it costs no prompt tokens; the prompt carries the
 * tool signatures because those are what the model needs to choose and fill a call.
 */
const TOOL_DECISION_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', description: 'one of: call, done' },
    tool: {
      type: 'string',
      description: 'a tool named in the rendered list, required when action is call',
    },
    arguments: {
      type: 'object',
      description: 'arguments matching the tool signature, required when action is call',
    },
  },
  required: ['action'],
};

/**
 * Whether an argument value fits the declared type.
 *
 * Only the four JSON shapes a model commonly gets wrong are judged (`string`, `number`, `boolean`,
 * `array`). A parameter whose `type` is absent or names something this layer does not interpret
 * (`object`, `integer`) is left to the executor: refusing a value over a spelling convention
 * would turn a working tool into a contract failure, and the executor is the authority on its
 * own argument objects.
 */
function matchesType(type: string | undefined, value: unknown): boolean {
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number';
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'array') return Array.isArray(value);
  return true;
}

/**
 * Check arguments against a resolved tool schema, returning the first problem or `null`.
 *
 * Required parameters come first so a missing `query` is reported as missing, not as a type
 * failure on `undefined`. Unknown names are refused because a tool that silently ignores a
 * misspelled parameter runs with a default the model never asked for — and because a model that
 * has learned to append a completion flag (`done`, `status`) must not get it through a tool that
 * merely ignores it.
 */
function argumentProblem(
  tool: ToolSchemaView,
  args: Readonly<Record<string, unknown>>,
): string | null {
  for (const parameter of tool.parameters) {
    if (parameter.required === true && !(parameter.name in args)) {
      return `missing required argument ${JSON.stringify(parameter.name)} for ${tool.name}`;
    }
  }
  const declared = new Map(tool.parameters.map((parameter) => [parameter.name, parameter]));
  for (const [name, value] of Object.entries(args)) {
    const parameter = declared.get(name);
    if (parameter === undefined) {
      return `argument ${JSON.stringify(name)} is not declared by ${tool.name}`;
    }
    if (!matchesType(parameter.type, value)) {
      return `argument ${JSON.stringify(name)} of ${tool.name} expects ${String(parameter.type)}`;
    }
  }
  return null;
}

/** One line for an observation, collapsed and capped so the next prompt stays a known size. */
function observationText(text: string, chars: number): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  if (flat.length <= chars) return flat;
  return `${flat.slice(0, chars).trimEnd()}…`;
}

/**
 * The prompt one domain's runtime sends.
 *
 * The tool block is the surface's rendered list verbatim: one signature per line, sorted, no
 * prose. The observations are numbered so a model can refer to one without repeating it, and the
 * reply contract is spelled once here and parsed by `parseToolDecision`.
 */
function buildToolPrompt(input: {
  readonly domain: string;
  readonly task: string;
  readonly tools: string;
  readonly directory: string;
  readonly observations: readonly string[];
  readonly remaining: number;
}): string {
  const tools = input.tools;
  const observations =
    input.observations.length === 0
      ? 'OBSERVATIONS: none yet.'
      : [
          'OBSERVATIONS:',
          ...input.observations.map((one, at) => `[${String(at + 1)}] ${one}`),
        ].join('\n');
  const directory = input.directory === '' ? [] : ['', 'PUBLISHED DOMAINS:', input.directory];
  return [
    `You are working on one task with the tools published by the domain ${JSON.stringify(input.domain)}.`,
    ...directory,
    '',
    'TASK:',
    input.task,
    '',
    `TOOLS (${JSON.stringify(input.domain)}):`,
    tools,
    '',
    observations,
    '',
    'Reply with exactly one JSON object and nothing else:',
    '  {"action":"call","tool":"<name>","arguments":{...}}  call one tool listed above',
    '  {"action":"done"}                                     no more tools are needed',
    '',
    'Call only a tool named in the list above and use only its declared parameters.',
    `You may take ${String(input.remaining)} more action(s), this one included.`,
  ].join('\n');
}

/** No directory, for the default path that must not add a single byte to the prompt. */
const NO_DIRECTORY: AssetDirectory = Object.freeze({
  text: '',
  entries: Object.freeze([]),
  omittedDomains: 0,
  omittedTools: 0,
});

/**
 * The directory the prompt carries, or none.
 *
 * The ceiling is validated before the projection runs so a bad option fails with the option name,
 * and `domains` is refused rather than guessed: a surface that cannot enumerate its domains cannot
 * produce a truthful directory, and printing an empty one would claim there are none.
 */
function resolveDirectory(
  surface: ToolRunOptions['surface'],
  chars: number | undefined,
): AssetDirectory {
  if (chars === undefined) return NO_DIRECTORY;
  const ceiling = positiveInteger('ToolRunOptions.directoryChars', chars);
  if (surface.domains === undefined) {
    throw new Error('ToolRunOptions.directoryChars requires surface.domains.');
  }
  const declared: AssetDirectorySurface = { domains: surface.domains, list: surface.list };
  const options: AssetDirectoryOptions = { chars: ceiling };
  return planAssetDirectory(declared, options);
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${String(value)}.`);
  }
  return value;
}

/**
 * Run the domain tool loop.
 *
 * The loop validates its own budgets before touching the model (a `maxSteps` of NaN compares false
 * against everything and would never stop), refuses an unknown domain before any provider call,
 * and stops on `done`, a parse failure, a provider error, the step budget or the prompt budget.
 * A refusal or an executor failure is an observation the model can act on, not a crash and not a
 * silent success.
 */
export async function runDomainTools(options: ToolRunOptions): Promise<ToolTrace> {
  const maxSteps = options.maxSteps ?? 4;
  if (!Number.isInteger(maxSteps) || maxSteps < 0) {
    throw new Error(
      `ToolRunOptions.maxSteps must be a non-negative integer, got ${String(maxSteps)}.`,
    );
  }
  const maxTokens = positiveInteger('ToolRunOptions.maxTokens', options.maxTokens ?? 512);
  const observationChars = positiveInteger(
    'ToolRunOptions.observationChars',
    options.observationChars ?? 2000,
  );
  const budgetChars = positiveInteger('ToolRunOptions.budgetChars', options.budgetChars ?? 40_000);

  const domain = options.domain;
  const listing = options.surface.list(domain);
  if (!listing.ok) {
    return {
      domain,
      steps: [],
      calls: 0,
      promptChars: 0,
      observations: [],
      stop: 'unknown-domain',
    };
  }

  const directory = resolveDirectory(options.surface, options.directoryChars);
  const tools = options.surface.render(domain);
  const steps: ToolStep[] = [];
  const observations: string[] = [];
  let promptChars = 0;
  let calls = 0;
  let stop: ToolStopReason | null = maxSteps === 0 ? 'step-limit' : null;

  while (stop === null) {
    const prompt = buildToolPrompt({
      domain,
      task: options.task,
      tools,
      directory: directory.text,
      observations,
      remaining: maxSteps - calls,
    });
    promptChars += prompt.length;

    let decision: ToolDecision;
    try {
      const raw = await options.llm.complete(prompt, {
        temperature: 0,
        maxTokens,
        schema: TOOL_DECISION_SCHEMA,
      } satisfies CompleteOptions);
      decision = parseToolDecision(raw);
    } catch (error) {
      decision = {
        action: 'unparsed',
        reason: `llm: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    calls += 1;

    let step: ToolStep;
    if (decision.action === 'call') {
      const resolved = options.surface.resolve(domain, decision.tool);
      if (!resolved.ok) {
        const detail = resolved.detail;
        observations.push(`refused: ${detail}`);
        step = {
          step: steps.length,
          action: 'call',
          tool: decision.tool,
          arguments: decision.arguments,
          outcome: { kind: 'refused', reason: resolved.reason, detail },
          promptChars: prompt.length,
        };
      } else {
        const problem = argumentProblem(resolved.tool, decision.arguments);
        if (problem !== null) {
          observations.push(`refused: ${problem}`);
          step = {
            step: steps.length,
            action: 'call',
            tool: decision.tool,
            arguments: decision.arguments,
            outcome: { kind: 'refused', reason: 'invalid-arguments', detail: problem },
            promptChars: prompt.length,
          };
        } else {
          try {
            const text = await options.execute({
              domain,
              tool: resolved.tool.name,
              arguments: decision.arguments,
            });
            const delivered = observationText(text, observationChars);
            observations.push(delivered);
            step = {
              step: steps.length,
              action: 'call',
              tool: decision.tool,
              arguments: decision.arguments,
              outcome: { kind: 'result', observation: delivered },
              promptChars: prompt.length,
            };
          } catch (error) {
            const detail = `tool failed: ${error instanceof Error ? error.message : String(error)}`;
            observations.push(`error: ${detail}`);
            step = {
              step: steps.length,
              action: 'call',
              tool: decision.tool,
              arguments: decision.arguments,
              outcome: { kind: 'error', detail },
              promptChars: prompt.length,
            };
          }
        }
      }
    } else if (decision.action === 'done') {
      step = {
        step: steps.length,
        action: 'done',
        tool: null,
        arguments: null,
        outcome: { kind: 'none' },
        promptChars: prompt.length,
      };
    } else {
      step = {
        step: steps.length,
        action: 'unparsed',
        tool: null,
        arguments: null,
        outcome: { kind: 'unparsed', reason: decision.reason },
        promptChars: prompt.length,
      };
    }
    steps.push(step);

    if (decision.action === 'done') stop = 'done';
    else if (decision.action === 'unparsed') {
      stop = decision.reason.startsWith('llm:') ? 'llm-error' : 'unparsed';
    } else if (calls >= maxSteps) stop = 'step-limit';
    else if (promptChars >= budgetChars) stop = 'budget';
  }

  return { domain, steps, calls, promptChars, observations, stop };
}
