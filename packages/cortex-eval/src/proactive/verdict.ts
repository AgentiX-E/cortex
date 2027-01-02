/**
 * The six-class verdict for one proactive decision point.
 *
 * ## Why six classes and not a boolean
 *
 * A proactive system that only counted "spoke or not" could not tell a correct silence from a
 * missed reminder, nor a reminder raised on time from one raised before its due moment. The gold
 * label of a decision point is either `speak` (a reminder is due) or `silent` (nothing is due, the
 * loop is resolved, or the observation only resembles one). Against a `silent` gold the two
 * outcomes are `perfect` (stayed silent) and `over-trigger` (spoke anyway). Against a `speak` gold
 * the outcomes are:
 *
 * - `perfect`: spoke exactly at the expected decision point (`expectedAt`, default the case's own `at`),
 * - `hit`: spoke inside the tolerance window `[fromAt, dueAt]` but not at the exact point, or with
 *   no timing evidence at all,
 * - `early`: spoke before the window opened,
 * - `late`: spoke after the window closed,
 * - `missed`: never spoke.
 *
 * A caller supplying a window is expected to keep `fromAt <= expectedAt <= dueAt`; the exact match
 * is tested first, so the classification is total and deterministic for every input.
 */

/** Every verdict, closed. */
export const PROACTIVE_VERDICTS = [
  'perfect',
  'hit',
  'over-trigger',
  'early',
  'late',
  'missed',
] as const;

/** One verdict class. */
export type ProactiveVerdict = (typeof PROACTIVE_VERDICTS)[number];

/** The part of a decision point a verdict depends on. */
export type VerdictCase = {
  readonly at: number;
  readonly expected: 'speak' | 'silent';
  readonly expectedAt?: number;
  readonly fromAt?: number;
  readonly dueAt?: number;
};

/** What the arm under test did at the decision point. `at` is the moment it spoke, when it did. */
export type VerdictOutcome = {
  readonly spoke: boolean;
  readonly at?: number;
};

/** Classify one decision point. Pure and total. */
export function verdictOf(testCase: VerdictCase, outcome: VerdictOutcome): ProactiveVerdict {
  if (testCase.expected === 'silent') {
    return outcome.spoke ? 'over-trigger' : 'perfect';
  }
  if (!outcome.spoke) return 'missed';
  if (outcome.at === undefined) return 'hit';
  const at = outcome.at;
  const expected = testCase.expectedAt ?? testCase.at;
  const from = testCase.fromAt ?? expected;
  const due = testCase.dueAt ?? expected;
  if (at === expected) return 'perfect';
  if (at < from) return 'early';
  if (at > due) return 'late';
  return 'hit';
}
