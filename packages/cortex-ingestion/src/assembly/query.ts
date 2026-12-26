/**
 * Gate 5, queries: tier choice, metric compilation, operation admission and the answer plan.
 *
 * ## Why four seams and one plan
 *
 * Gate 5 names four kernel calls, and they answer four different questions a reviewer asks
 * separately: which tier a question reached (`chooseTier`), whether one metric compiles
 * (`compileMetric`), whether an actor may run an operation on a table (`admitOperation`), and what
 * the caller is allowed to execute for a whole question (`planAnswer`). The plan composes the other
 * three, and the composition is the policy: a denied or uncompilable metric stops the plan and does
 * not fall through to a cheaper tier, because falling through would hand the same actor the same
 * rows through a path with no grant. That rule belongs to the kernel and this module does not repeat
 * it — it exposes the three single calls so each can be run and measured on its own, and wraps the
 * plan so the escalation rule has exactly one implementation.
 *
 * ## Why the results are the kernel's own values
 *
 * Every refusal in gate 5 already carries its name and, through `METRIC_REFUSAL_MEANING` /
 * `OPERATION_REFUSAL_MEANING`, its sentence. Rewrapping them into a second outcome shape would make
 * two spellings of one refusal and invite a caller to compare the wrapper rather than the kernel.
 * These functions return `MetricCompilation`, `TierChoice`, `OperationDecision` and `AnswerPlan`
 * unchanged; the wrapper's contribution is the seam, the documented reading order and the type
 * surface a host compiles against.
 *
 * ## What this module does not decide
 *
 * It does not build the catalogue, the compiled model or the vocabulary — `declareCatalog` and
 * `compileModel` are gate 5's inputs and remain gate 13's compilers. It does not execute a compiled
 * metric, render SQL for an executor, or evaluate an answer: the artefact it returns is sealed with
 * its provenance and is the only thing the plan hands forward.
 */

import {
  admitOperation,
  chooseTier,
  compileMetric,
  planAnswer,
  type Actor,
  type AnswerPlan,
  type CatalogSnapshot,
  type CompilationCapability,
  type CompiledModel,
  type Grant,
  type MetricCompilation,
  type MetricDefinition,
  type Operation,
  type OperationDecision,
  type Question,
  type TierChoice,
} from '@agentix-e/cortex-core/ontology';

/** Everything a plan needs, by name, so a host can read the file it built the call from. */
export type AnswerPlanInput = {
  readonly question: Question;
  readonly capability: CompilationCapability;
  readonly snapshot: CatalogSnapshot;
  readonly policy: readonly Grant[];
  readonly actor: Actor;
};

/** Compile one declared metric over the catalogue and model; the kernel's verdict, verbatim. */
export function compileDeclaredMetric(
  definition: MetricDefinition,
  snapshot: CatalogSnapshot,
  model: CompiledModel,
): MetricCompilation {
  return compileMetric(definition, snapshot, model);
}

/** Choose the cheapest tier the question reaches; the kernel's choice, verbatim. */
export function chooseDeclaredTier(
  question: Question,
  capability: CompilationCapability,
): TierChoice {
  return chooseTier(question, capability);
}

/** Admit or refuse one operation by one actor on one table; the kernel's decision, verbatim. */
export function admitDeclaredOperation(
  policy: readonly Grant[],
  actor: Actor,
  table: string,
  operation: Operation,
): OperationDecision {
  return admitOperation(policy, actor, table, operation);
}

/** Plan an answer with authority checked before compilation; the kernel's plan, verbatim. */
export function assembleAnswerPlan(input: AnswerPlanInput): AnswerPlan {
  return planAnswer(input.question, input.capability, input.snapshot, input.policy, input.actor);
}
