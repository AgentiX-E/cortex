/**
 * Gate 2, consistency: a declared frame with its facts and edges, checked fact by fact, edge by
 * edge, and then as one unit.
 *
 * ## Why the gate reports every broken element, not only the first
 *
 * `buildKnowledgeUnit` stops at the first problem because a unit that assembled "the facts that
 * passed" would publish a set whose missing member is exactly what the reviewer complained about.
 * That is the right verdict for a unit and the wrong reading for a reviewer: a twelve-fact card
 * whose seventh fact has a span one past the frame would fail twelve times, one per edit, if the
 * gate only ever named the first. So `assembleConsistency` asks the kernel about every fact
 * (`checkFact`) and every edge (`checkEdge`) first — both are total per-element predicates that
 * name the element they refused — and reports all findings in one pass. The element verdicts are
 * the kernel's verbatim, with the element id attached; nothing here decides which element is
 * broken or why.
 *
 * The whole-unit reading still belongs to `buildKnowledgeUnit`, and it still runs only once every
 * element passed. It is the authority on what no single element can know: two facts under one id,
 * a fact whose words are not grounded in the frame, a borrowing that was not recorded, and a
 * marker the sentence stated that neither a fact scoped nor an edge licensed. Running it only on a
 * clean element set keeps its own ordering intact for the unit path — duplicates before facts
 * before edges — instead of re-deriving a precedence here.
 *
 * ## Why the policy is a required argument
 *
 * The kernel defaults `policy` to `strict`, which is the fail-closed reading, and a seam that
 * repeated that default would hide which reading produced a report. `record` is the migration
 * reading: it accepts a unit whose sentence stated a relation and returns the lost markers in
 * `unresolved`, which is a number a prompt revision is aimed at rather than a pass. A report that
 * does not name its policy cannot be compared against another report, so the gate takes the policy
 * as a required argument and passes it through untouched.
 *
 * ## What about the licence table
 *
 * Gate 2 names `licensedEdgeTypes` among its kernel calls, and this module deliberately does not
 * wrap it. `checkEdge` reads the licence table itself, and the `unlicensed-type` detail it returns
 * already spells the connective and the types that connective may license, so a wrapper would be a
 * second spelling of the same table. A caller that wants to render the table itself reads it from
 * the kernel.
 *
 * ## What this module does not validate
 *
 * A declaration that arrives as JSON owns the shape of what it parsed, as in `compileOntology`: a
 * fact missing its `text` throws inside the kernel rather than producing a refusal, and the host
 * that read the file reports that error. One field needs the host's attention because the kernel
 * reads it permissively: `policy` is tested with `=== 'strict'`, so any other value behaves like
 * `record` — a typo would fail open. The types here stop a TypeScript caller; the CLI refuses a
 * declaration whose `policy` is neither `strict` nor `record`.
 */

import {
  buildKnowledgeUnit,
  checkEdge,
  checkFact,
  type EdgeProblem,
  type FactProblem,
  type KnowledgeEdge,
  type KnowledgeFact,
  type KnowledgeFrame,
  type KnowledgeUnit,
  type MarkerPolicy,
  type UnitProblem,
} from '@agentix-e/cortex-core';

/** A unit as a caller declares it: the frame, its facts, the edges between them, and the reading. */
export type ConsistencyInput = {
  readonly frame: KnowledgeFrame;
  readonly facts: readonly KnowledgeFact[];
  readonly edges: readonly KnowledgeEdge[];
  /** Earlier frames a fact may borrow a word from, oldest first; passed through to the unit check. */
  readonly context?: readonly KnowledgeFrame[];
  /** Which reading the gate ran: `strict` refuses an unrepresented marker, `record` counts it. */
  readonly policy: MarkerPolicy;
};

/** One fact the kernel refused, with the id the reviewer recognises. */
export type FactFinding = {
  readonly id: string;
  readonly problem: FactProblem;
};

/** One edge the kernel refused, with the id the reviewer recognises. */
export type EdgeFinding = {
  readonly id: string;
  readonly problem: EdgeProblem;
};

/**
 * Why a declared unit was refused.
 *
 * The element lists and the unit problem are exclusive by construction: the unit reading runs only
 * when both element lists are empty. `unit` is `null` on an element refusal so a caller cannot
 * mistake "not asked" for "passed".
 */
export type ConsistencyRefusal = {
  readonly facts: readonly FactFinding[];
  readonly edges: readonly EdgeFinding[];
  readonly unit: UnitProblem | null;
};

/** The whole-unit reading, or every finding that stopped it. */
export type ConsistencyOutcome =
  | { readonly ok: true; readonly unit: KnowledgeUnit }
  | { readonly ok: false; readonly refusal: ConsistencyRefusal };

/** Run gate 2 over a declared unit: every fact, every edge, then the unit itself. */
export function assembleConsistency(input: ConsistencyInput): ConsistencyOutcome {
  const facts: FactFinding[] = [];
  for (const fact of input.facts) {
    const problem = checkFact(fact, input.frame);
    if (problem !== null) facts.push({ id: fact.id, problem });
  }

  const byId = new Map(input.facts.map((fact) => [fact.id, fact]));
  const edges: EdgeFinding[] = [];
  for (const edge of input.edges) {
    const problem = checkEdge(edge, { frame: input.frame, facts: byId });
    if (problem !== null) edges.push({ id: edge.id, problem });
  }

  if (facts.length > 0 || edges.length > 0) {
    return { ok: false, refusal: { facts, edges, unit: null } };
  }

  const built = buildKnowledgeUnit(input);
  if (!built.ok) {
    return { ok: false, refusal: { facts: [], edges: [], unit: built.problem } };
  }
  return { ok: true, unit: built.unit };
}
