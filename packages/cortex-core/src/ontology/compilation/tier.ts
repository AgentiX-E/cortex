/**
 * The ladder a question climbs: a governed metric, then a structured read, then the agent.
 *
 * ## Why the ladder is decided by what is compiled, not by a setting
 *
 * A tier chosen by configuration is a tier chosen before the question is known: every question takes the
 * expensive path or none does. The choice made here is derived from the artefacts already in hand — the
 * compiled model and the declared metrics — so it is a property of the *capability*: if a metric names
 * the question's words, the question is a metric question and it costs no model call; if the vocabulary
 * covers every word, it is a structured read and it costs no model call; only a question whose words
 * leave the vocabulary reaches the agent.
 *
 * ## The escalation rule that is not a fallback
 *
 * "Escalate on failure" is the obvious implementation and it is a policy bypass. If a metric is refused
 * because the actor may not aggregate the table, escalating to the agent hands the same actor a path to
 * the same rows with no grant at all. So the ladder only climbs **downward in cost, never upward past a
 * refusal**: a denied metric is a refusal, a metric that will not compile is a refusal, and neither is
 * an invitation to try the next tier. A test asserts exactly that, because it is the kind of rule that
 * survives review and dies in a refactor.
 *
 * ## Why `modelCalls` is the literal `0`
 *
 * `O-71` promises "zero model calls". A field of type `number` set to zero is a claim; a field of type
 * `0` is a type that cannot hold another value. The compiler this module holds is arithmetic over a
 * catalogue, so the promise is structural rather than aspirational — and if a future tier needs a model,
 * it cannot be expressed here without changing this type, which is the review this file wants.
 */

import type { CatalogDialect, CatalogSnapshot } from './catalog.js';
import { tableIndex } from './catalog.js';
import { admitOperation, type Actor, type Aggregate, type Grant } from './firewall.js';
import { matchTerm, type CompiledModel, type CompiledTerm } from './model.js';
import { provenanceOf, sealArtefact, type Artefact } from './provenance.js';

/** The maximum number of rows a metric may return. One constant, so the bound is findable. */
export const METRIC_ROW_LIMIT = 1000;

/** One filter of a metric. The value is a parameter; it is never rendered into the statement. */
export type MetricFilter = {
  readonly column: string;
  readonly operator: '!=' | '<' | '<=' | '=' | '>' | '>=';
  readonly value: boolean | number | string;
};

/** A metric, as declared. */
export type MetricDefinition = {
  readonly id: string;
  readonly iri: string;
  readonly label: string;
  readonly synonyms?: readonly string[];
  readonly aggregation: Aggregate;
  /** The table aggregated. */
  readonly relation: string;
  /** The column aggregated. Required for every aggregation except `count`. */
  readonly column?: string;
  readonly filters?: readonly MetricFilter[];
  readonly groupBy?: readonly string[];
};

/** What a compiled metric is: a statement, its parameters, and the count of model calls it took. */
export type MetricQuery = {
  readonly metric: string;
  readonly label: string;
  readonly sql: string;
  readonly parameters: readonly (boolean | number | string)[];
  readonly modelCalls: 0;
  readonly rowLimit: number;
};

/** Why a metric does not compile. */
export type MetricRefusal =
  | 'empty-id'
  | 'empty-label'
  | 'unknown-relation'
  | 'unknown-column'
  | 'column-required'
  | 'column-forbidden'
  | 'unknown-group-column'
  | 'unknown-operator';

/** One sentence per refusal. */
export const METRIC_REFUSAL_MEANING: Readonly<Record<MetricRefusal, string>> = Object.freeze({
  'empty-id': 'a metric with no identifier cannot be named by the question that selects it',
  'empty-label': 'a metric with no label cannot be matched against a question',
  'unknown-relation': 'the metric aggregates a table this catalogue does not have',
  'unknown-column': 'the metric aggregates or filters a column its table does not have',
  'column-required': 'every aggregation except count needs a column to aggregate',
  'column-forbidden': 'count(*) aggregates rows, so a column beside it would be ignored silently',
  'unknown-group-column': 'the metric groups by a column its table does not have',
  'unknown-operator': 'the filter uses a comparison this compiler does not render',
});

/** The refusals as a list. */
export const METRIC_REFUSALS: readonly MetricRefusal[] = Object.freeze(
  Object.keys(METRIC_REFUSAL_MEANING) as MetricRefusal[],
);

/** Either the compiled metric, or the reason it does not compile. */
export type MetricCompilation =
  | { readonly ok: true; readonly artefact: Artefact<MetricQuery> }
  | { readonly ok: false; readonly refusal: MetricRefusal; readonly detail: string };

/** The operators, as a closed set the compiler renders. */
const OPERATORS: readonly string[] = Object.freeze(['!=', '<', '<=', '=', '>', '>=']);

/**
 * Quote an identifier for a dialect.
 *
 * The quote character is doubled rather than the name validated: a catalogue is a description of
 * somebody else's database, and a name that the database accepts but this file rejected would make the
 * compiler refuse a schema that works. Doubling is what SQL itself does, so it is right for every name
 * the server allowed.
 */
function quote(dialect: CatalogDialect, name: string): string {
  return dialect === 'mysql'
    ? `\`${name.replaceAll('`', '``')}\``
    : `"${name.replaceAll('"', '""')}"`;
}

/** The placeholder for the nth parameter, which is the one thing the dialects disagree about here. */
function placeholder(dialect: CatalogDialect, position: number): string {
  return dialect === 'postgres' ? `$${position}` : '?';
}

function refused(refusal: MetricRefusal, detail: string): MetricCompilation {
  return { ok: false, refusal, detail: `${detail}. ${METRIC_REFUSAL_MEANING[refusal]}` };
}

/**
 * Compile a metric to one statement.
 *
 * Every literal is a parameter, every identifier is quoted, and the statement always carries a limit.
 * The three together are why a metric can be handed to an executor that has no policy of its own: it
 * cannot widen, cannot concatenate, and cannot return the table.
 */
export function compileMetric(
  definition: MetricDefinition,
  snapshot: CatalogSnapshot,
  model: CompiledModel,
): MetricCompilation {
  if (definition.id.trim() === '') return refused('empty-id', 'metric.id is empty');
  if (definition.label.trim() === '') return refused('empty-label', 'metric.label is empty');
  const table = tableIndex(snapshot).get(definition.relation);
  if (table === undefined) {
    return refused('unknown-relation', `${definition.relation} is not a table in this catalogue`);
  }
  const columns = new Set(table.columns.map((column) => column.name));
  const counts = definition.aggregation === 'count';
  const column = definition.column ?? '';
  if (!counts && column === '') {
    return refused('column-required', `${definition.aggregation} needs a column`);
  }
  if (counts && column !== '') {
    return refused('column-forbidden', `count(*) was declared with column ${column}`);
  }
  if (!counts && !columns.has(column)) {
    return refused('unknown-column', `${definition.relation} has no column ${column}`);
  }
  const filters = definition.filters ?? [];
  for (const filter of filters) {
    if (!columns.has(filter.column)) {
      return refused('unknown-column', `${definition.relation} has no column ${filter.column}`);
    }
    if (!OPERATORS.includes(filter.operator)) {
      return refused('unknown-operator', `${String(filter.operator)} is not a rendered comparison`);
    }
  }
  const groupBy = definition.groupBy ?? [];
  for (const group of groupBy) {
    if (!columns.has(group)) {
      return refused('unknown-group-column', `${definition.relation} has no column ${group}`);
    }
  }

  const dialect = snapshot.dialect;
  const selected = [
    ...groupBy.map(
      (group, index) => `${quote(dialect, group)} AS ${quote(dialect, `group_${index}`)}`,
    ),
    counts
      ? `count(*) AS ${quote(dialect, 'value')}`
      : `${definition.aggregation}(${quote(dialect, column)}) AS ${quote(dialect, 'value')}`,
  ];
  const parameters: (boolean | number | string)[] = filters.map((filter) => filter.value);
  const where =
    filters.length === 0
      ? ''
      : ` WHERE ${filters
          .map(
            (filter, index) =>
              `${quote(dialect, filter.column)} ${filter.operator} ${placeholder(dialect, index + 1)}`,
          )
          .join(' AND ')}`;
  const grouping =
    groupBy.length === 0
      ? ''
      : ` GROUP BY ${groupBy.map((group) => quote(dialect, group)).join(', ')}`;
  const sql = `SELECT ${selected.join(', ')} FROM ${quote(dialect, definition.relation)}${where}${grouping} LIMIT ${METRIC_ROW_LIMIT}`;

  return {
    ok: true,
    artefact: sealArtefact(
      Object.freeze({
        metric: definition.iri,
        label: definition.label,
        sql,
        parameters: Object.freeze(parameters),
        modelCalls: 0 as const,
        rowLimit: METRIC_ROW_LIMIT,
      }),
      provenanceOf(snapshot, model.fingerprint, [`metric.${definition.aggregation}`]),
    ),
  };
}

/** Which tier a question climbs to. */
export type Tier = 'agentic' | 'metric' | 'structured';

/** What the question mentions. */
export type Question = {
  /** Metric identifiers, IRIs, labels or synonyms the question used. */
  readonly metrics: readonly string[];
  /** Vocabulary terms, as the question spelled them. */
  readonly terms: readonly string[];
};

/** What the build can answer with. */
export type CompilationCapability = {
  readonly metrics: readonly MetricDefinition[];
  readonly model: CompiledModel;
};

/** Why a question has no tier. */
export type TierRefusal = 'no-tier';

/**
 * The tier, and the thing that decided it.
 *
 * The metric case carries the matched definition rather than its IRI. Re-finding it by IRI after the
 * choice would add a lookup whose miss is unreachable — and an unreachable branch is a branch no test
 * can enter and no reader can trust.
 */
export type TierChoice =
  | {
      readonly ok: true;
      readonly tier: 'metric';
      readonly metric: MetricDefinition;
      readonly basis: string;
    }
  | { readonly ok: true; readonly tier: 'structured'; readonly basis: string }
  | {
      readonly ok: true;
      readonly tier: 'agentic';
      readonly basis: string;
      readonly unresolved: readonly string[];
    }
  | { readonly ok: false; readonly refusal: TierRefusal; readonly detail: string };

function normalise(text: string): string {
  return text.trim().toLowerCase();
}

/** The metric a question named, if one did. */
function matchMetric(
  capability: CompilationCapability,
  mention: string,
): MetricDefinition | undefined {
  const key = normalise(mention);
  return capability.metrics.find(
    (metric) =>
      normalise(metric.id) === key ||
      normalise(metric.iri) === key ||
      normalise(metric.label) === key ||
      (metric.synonyms ?? []).some((alias) => normalise(alias) === key),
  );
}

/**
 * Choose the cheapest tier that can answer the question.
 *
 * A question with no metric and no term is not an agentic question — it is not a question this build was
 * given enough of. Returning `agentic` for it would spend a model call on a sentence that names nothing.
 */
export function chooseTier(question: Question, capability: CompilationCapability): TierChoice {
  for (const mention of question.metrics) {
    const metric = matchMetric(capability, mention);
    if (metric !== undefined) {
      return { ok: true, tier: 'metric', metric, basis: `metric:${metric.iri}` };
    }
  }
  if (question.terms.length === 0) {
    return {
      ok: false,
      refusal: 'no-tier',
      detail: 'the question names no metric and no term, so no tier can be chosen',
    };
  }
  const unresolved = question.terms.filter(
    (mention) => matchTerm(capability.model, mention) === undefined,
  );
  if (unresolved.length > 0) {
    // One unresolved word is enough: a structured read that covered the other three would answer a
    // narrower question than the one asked, and return it as if it were the answer.
    return {
      ok: true,
      tier: 'agentic',
      basis: `unresolved:${unresolved[0] as string}`,
      unresolved,
    };
  }
  return { ok: true, tier: 'structured', basis: 'model:all-terms-resolved' };
}

/** Why a planned answer is refused. */
export type PlanRefusal = 'denied' | 'metric-uncompilable' | 'no-tier';

/** The plan: the tier, and what the caller has to run. */
export type AnswerPlan =
  | { readonly ok: true; readonly tier: 'metric'; readonly artefact: Artefact<MetricQuery> }
  | { readonly ok: true; readonly tier: 'structured'; readonly relations: readonly string[] }
  | { readonly ok: true; readonly tier: 'agentic'; readonly unresolved: string[] }
  | { readonly ok: false; readonly refusal: PlanRefusal; readonly detail: string };

/**
 * Plan an answer, with authority checked before anything is compiled.
 *
 * The refusal paths here are the escalation rule: a denied or uncompilable metric ends the plan and does
 * not fall through to `structured` or `agentic`. Both return `ok: false` for the same reason — the caller
 * must not be able to tell "you may not" apart from "ask again differently" by escalating.
 */
export function planAnswer(
  question: Question,
  capability: CompilationCapability,
  snapshot: CatalogSnapshot,
  policy: readonly Grant[],
  actor: Actor,
): AnswerPlan {
  const choice = chooseTier(question, capability);
  if (!choice.ok) return { ok: false, refusal: choice.refusal, detail: choice.detail };
  if (choice.tier === 'metric') {
    const definition = choice.metric;
    const decision = admitOperation(policy, actor, definition.relation, 'aggregate');
    if (!decision.allowed) {
      return {
        ok: false,
        refusal: 'denied',
        detail: `${actor.id} may not aggregate ${definition.relation} through ${definition.iri}`,
      };
    }
    const compiled = compileMetric(definition, snapshot, capability.model);
    if (!compiled.ok) {
      return { ok: false, refusal: 'metric-uncompilable', detail: compiled.detail };
    }
    return { ok: true, tier: 'metric', artefact: compiled.artefact };
  }
  if (choice.tier === 'structured') {
    // `structured` was chosen because every term resolved, so the cast states a fact the tier already
    // established rather than a hope about the data.
    const relations = [
      ...new Set(
        question.terms.map(
          (mention) => (matchTerm(capability.model, mention) as CompiledTerm).relation,
        ),
      ),
    ].sort();
    for (const relation of relations) {
      const decision = admitOperation(policy, actor, relation, 'read');
      if (!decision.allowed) {
        return { ok: false, refusal: 'denied', detail: `${actor.id} may not read ${relation}` };
      }
    }
    return { ok: true, tier: 'structured', relations };
  }
  return { ok: true, tier: 'agentic', unresolved: [...choice.unresolved] };
}
