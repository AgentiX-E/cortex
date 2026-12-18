/**
 * The one capability-to-answer-target table.
 *
 * ## Why this is a contract in `cortex-core` and not a local `if` chain
 *
 * The ordering of the conditions is load-bearing and it was written twice: once in the shipped product
 * adapter and once in the evaluation harness, because the harness depends on the product and not the
 * other way round. `ABS` has to win over `single-session-assistant` (an abstention question may carry an
 * assistant question type), `MR` and `TR` outrank a question type, and the preference path is last
 * because it is the narrowest condition on a different axis. Two copies of that ordering is one edit away
 * from a harness measuring a different arm than the product ships, and no type check can see the drift:
 * both copies compile and both answer questions.
 *
 * So the table lives in the package both sides already depend on, it is ordered data rather than a
 * sequence of branches, and both consumers dispatch through {@link answerRouteFor}. A parity test in the
 * evaluation package asserts that the harness's behaviour for every combination of capability and
 * question type equals this function's output, so a future restatement is a red test rather than a quiet
 * difference in a published row.
 *
 * ## The rows, in the order they are evaluated
 *
 * | when | target |
 * | --- | --- |
 * | capability `MR` | `multi-session` |
 * | capability `TR` | `temporal` |
 * | capability `ABS` | `abstention` |
 * | question type `single-session-assistant` | `assistant` |
 * | question type `knowledge-update` | `knowledge-update` |
 * | question type `single-session-preference` | `preference` |
 * | anything else | `flat` |
 *
 * The rows are data so the precedence is observable: {@link ANSWER_DISPATCH} is exported alongside the
 * function, and a test can assert the order rather than only the outcome. The function is total over
 * strings, because capability and question type are caller-supplied labels rather than closed enums --
 * a dataset with a new label must fall through to `flat`, not throw.
 */
export type AnswerRoute =
  | 'multi-session'
  | 'temporal'
  | 'abstention'
  | 'assistant'
  | 'knowledge-update'
  | 'preference'
  | 'flat';

/** What the caller knows about a question when it chooses a route. */
export type AnswerRouteInput = {
  /** The capability label as the harness spells it: `MR`, `TR`, `ABS`, `IE`, `KU`, or anything else. */
  readonly capability?: string | undefined;
  /** The question type as the dataset spells it: `single-session-assistant`, `knowledge-update`, ... */
  readonly questionType?: string | undefined;
};

/** One row of the dispatch table: a condition on one field and the target it selects. */
export type AnswerDispatchRow =
  | { readonly field: 'capability'; readonly value: string; readonly route: AnswerRoute }
  | { readonly field: 'questionType'; readonly value: string; readonly route: AnswerRoute };

/**
 * The dispatch table, in evaluation order. The last row is the fallback, which matches nothing.
 *
 * Frozen so a consumer cannot reorder the array in place and silently change precedence for the other
 * consumer holding the same module instance.
 */
export const ANSWER_DISPATCH: readonly AnswerDispatchRow[] = Object.freeze([
  Object.freeze({ field: 'capability' as const, value: 'MR', route: 'multi-session' as const }),
  Object.freeze({ field: 'capability' as const, value: 'TR', route: 'temporal' as const }),
  Object.freeze({ field: 'capability' as const, value: 'ABS', route: 'abstention' as const }),
  Object.freeze({
    field: 'questionType' as const,
    value: 'single-session-assistant',
    route: 'assistant' as const,
  }),
  Object.freeze({
    field: 'questionType' as const,
    value: 'knowledge-update',
    route: 'knowledge-update' as const,
  }),
  Object.freeze({
    field: 'questionType' as const,
    value: 'single-session-preference',
    route: 'preference' as const,
  }),
]);

/** The target a question with no matching row takes. */
export const FLAT_ANSWER_ROUTE: AnswerRoute = 'flat';

/**
 * Resolve a question's answer target by the first matching row.
 *
 * Total over strings: a capability or type the table does not name falls through to `flat`, which is
 * what every caller did before the table was shared.
 */
export function answerRouteFor(input: AnswerRouteInput): AnswerRoute {
  for (const row of ANSWER_DISPATCH) {
    const value = row.field === 'capability' ? input.capability : input.questionType;
    if (value === row.value) return row.route;
  }
  return FLAT_ANSWER_ROUTE;
}
