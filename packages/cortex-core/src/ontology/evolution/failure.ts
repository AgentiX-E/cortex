/**
 * Typed failure attribution: every refusal this layer can produce belongs to one of three classes.
 *
 * ## Why three, and why not four
 *
 * A failure is repaired in exactly one place. The claim was wrong (content), the tool was wrong
 * (tool), or the shape was wrong (schema). A fourth class would be `other`, and `other` is where
 * attribution goes to die: it is always available, it is never wrong, and it makes the report
 * unactionable at precisely the moment a reader needs it. So this module has three classes and no
 * bucket, and the problem of "what about a code I have never seen" is solved by **naming** it rather
 * than by classifying it: `attributeFailures` reports unattributed codes by name, and the report
 * conserves the total (`byClass` plus `unattributed` equals `total`).
 *
 * ## Why the table is checked against the enums rather than written by hand
 *
 * A hand-written table drifts the moment a refusal is added, and the drift is silent: the new code
 * simply lands in `unattributed`, which is a legitimate outcome, so nothing fails. The test therefore
 * enumerates `TOOL_REFUSAL_MEANING`, `CITE_MEANING`, `HELD_REASON_MEANING`, `GROUND_MEANING` and
 * `ALLOWLIST_REFUSAL_MEANING` and asserts this table classifies all of them and nothing more. Adding a
 * refusal code anywhere in the turn pipeline turns that test red, which is the only version of "no
 * catch-all bucket" that survives being forgotten.
 *
 * ## The three classes, stated as the artefact that has to change
 *
 * | class | the artefact that must change | examples |
 * | --- | --- | --- |
 * | `content` | the claim, or the evidence offered for it | a quote the span does not contain; an identifier the layer does not declare |
 * | `tool` | the tool declaration, or the call into it | a parameter named `done`; a tool the domain does not enumerate |
 * | `schema` | the shape, before anything is believed | a citation with no span; a mention with no surface |
 */

/** The three classes. Declared order is the tie-break order, so a report is reproducible. */
export const FAILURE_CLASSES: readonly FailureClass[] = Object.freeze([
  'content',
  'tool',
  'schema',
]);

/** What each class means, as the thing a repair would have to move. */
export type FailureClass = 'content' | 'tool' | 'schema';

/** One sentence per class. */
export const FAILURE_CLASS_MEANING: Readonly<Record<FailureClass, string>> = Object.freeze({
  content: 'the claim is wrong, or the evidence offered for it does not support it',
  tool: 'the tool declaration is wrong, or the call into it is outside what it declares',
  schema: 'the value has the wrong shape, so nothing downstream can read it',
});

/**
 * Every refusal code the turn pipeline can produce, with its class.
 *
 * The keys are exactly the members of the five published refusal maps: four in `session.ts` and
 * `grounding.ts` (`tool`, `cite`, `held`, `ground`) and the two call refusals in `allowlist.ts`. A code
 * that is not here cannot be classified, and is reported by name instead.
 */
export const FAILURE_CLASS_OF: Readonly<Record<string, FailureClass>> = Object.freeze({
  // Tool declarations and calls. The declaration is the artefact, so a bad one is a tool failure
  // even when what it produced was a schema violation: repairing the output would leave the cause.
  'not-a-tool': 'tool',
  'self-reported-completion': 'tool',
  'unnamed-parameter': 'tool',
  'duplicate-parameter': 'tool',
  'unknown-domain': 'tool',
  'unlisted-tool': 'tool',

  // Shape, decided before any claim is believed.
  'not-a-citation': 'schema',
  'empty-quote': 'schema',
  'not-a-fact': 'schema',
  'not-a-mention': 'schema',
  'empty-surface': 'schema',

  // Claims and the evidence for them.
  'unknown-span': 'content',
  'quote-absent': 'content',
  'ambiguous-quote': 'content',
  'offset-mismatch': 'content',
  'no-citation': 'content',
  'unknown-identifier': 'content',
  'label-mismatch': 'content',
  'unknown-label': 'content',
  'ambiguous-label': 'content',
});

/**
 * Which layer a repair of each class would move.
 *
 * Three distinct layers on purpose: if two classes named one layer, they would be one class, and the
 * report would be telling a reader to do the same thing twice.
 */
export type RepairTarget = {
  readonly layer: 'knowledge' | 'tool' | 'contract';
  readonly action: string;
};

/** One sentence per class, describing what repairing it means. */
export const FAILURE_REPAIR_MEANING: Readonly<Record<FailureClass, string>> = Object.freeze({
  content: 'correct the claim, or cite the span that supports it',
  tool: 'correct the tool declaration, or the call into it',
  schema: 'correct the shape before the value is parsed',
});

const REPAIRS: Readonly<Record<FailureClass, RepairTarget>> = Object.freeze({
  content: Object.freeze({
    layer: 'knowledge',
    action: FAILURE_REPAIR_MEANING.content,
  }),
  tool: Object.freeze({ layer: 'tool', action: FAILURE_REPAIR_MEANING.tool }),
  schema: Object.freeze({ layer: 'contract', action: FAILURE_REPAIR_MEANING.schema }),
});

/** The repair a class implies. Total over the three classes, which is why it needs no refusal. */
export function repairFor(klass: FailureClass): RepairTarget {
  return REPAIRS[klass];
}

/** Why a code has no class. Closed: one member, because there is one way to be unknown here. */
export type AttributionRefusal = 'unknown-code';

/** One sentence per refusal. */
export const ATTRIBUTION_REFUSAL_MEANING: Readonly<Record<AttributionRefusal, string>> =
  Object.freeze({
    'unknown-code':
      'the code is not one of the published refusal vocabularies, so attributing it would be a guess',
  });

/** Either the class, or the reason the code was not classified. */
export type Attribution =
  | { readonly ok: true; readonly class: FailureClass; readonly code: string }
  | { readonly ok: false; readonly reason: AttributionRefusal; readonly detail: string };

/** The codes this table classifies, sorted, so a report can name the vocabulary it works over. */
export const ATTRIBUTED_CODES: readonly string[] = Object.freeze(
  Object.keys(FAILURE_CLASS_OF).sort(),
);

/** Why a value is not a code, for a message that does not print it. */
function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value;
}

/**
 * Attribute one refusal code.
 *
 * A code this table has not been taught is refused **by name**. That is the difference between "no
 * catch-all bucket" and "a bucket with a nicer name": an unattributable failure is still reported, it
 * just is not pretended to have a class.
 */
export function attributeFailure(code: unknown): Attribution {
  if (typeof code !== 'string') {
    return {
      ok: false,
      reason: 'unknown-code',
      detail: `expected a refusal code, found ${describe(code)}. ${ATTRIBUTION_REFUSAL_MEANING['unknown-code']}`,
    };
  }
  const klass = FAILURE_CLASS_OF[code];
  if (klass === undefined) {
    return {
      ok: false,
      reason: 'unknown-code',
      detail: `${JSON.stringify(code)} is not one of the ${ATTRIBUTED_CODES.length} attributed codes. ${ATTRIBUTION_REFUSAL_MEANING['unknown-code']}`,
    };
  }
  return { ok: true, class: klass, code };
}

/** A batch, attributed: counts by class, the codes that had no class, and what to repair first. */
export type FailureReport = {
  readonly total: number;
  readonly byClass: Readonly<Record<FailureClass, number>>;
  /** Codes with no class, in the order they arrived, with duplicates kept: a repeat is a signal. */
  readonly unattributed: readonly string[];
  /** The class with the most failures; ties go to the earlier class in `FAILURE_CLASSES`. */
  readonly dominant: FailureClass | null;
  /** What a repair of the dominant class would move, or `null` when nothing was attributed. */
  readonly repair: RepairTarget | null;
};

/**
 * Attribute a batch.
 *
 * The conservation the report owes its reader: `byClass` summed plus `unattributed` is `total`. A
 * failure that neither counted nor was named would be a failure the instrument lost, and losing one is
 * worse than misclassifying it, because misclassification at least can be argued with.
 */
export function attributeFailures(codes: readonly unknown[]): FailureReport {
  const counts: Record<FailureClass, number> = { content: 0, tool: 0, schema: 0 };
  const unattributed: string[] = [];
  for (const code of codes) {
    const reading = attributeFailure(code);
    if (reading.ok) counts[reading.class] += 1;
    else unattributed.push(typeof code === 'string' ? code : describe(code));
  }
  let dominant: FailureClass | null = null;
  let best = 0;
  for (const klass of FAILURE_CLASSES) {
    if (counts[klass] > best) {
      best = counts[klass];
      dominant = klass;
    }
  }
  return Object.freeze({
    total: codes.length,
    byClass: Object.freeze({ content: counts.content, tool: counts.tool, schema: counts.schema }),
    unattributed: Object.freeze(unattributed),
    dominant,
    repair: dominant === null ? null : repairFor(dominant),
  });
}
