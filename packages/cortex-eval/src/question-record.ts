/**
 * Per-question artefact: the record an ablation must persist for its own verdict
 * to be auditable.
 *
 * Three readers need this and none can be served by an aggregate:
 *
 *   1. **The B7 criterion** (`tools/read-b7-criterion.mjs`). It recomputes the
 *      target roster from the run's own inputs and then applies the three
 *      clauses. Until this existed it failed with "no per-question array found"
 *      on every archived report, because the artifacts carried counts and
 *      discordant IDS but no per-question roster. A criterion that cannot be
 *      executed is not a criterion.
 *
 *   2. **Noise quantification** (`variance.ts`). `compareQuestionVectors` takes
 *      two `boolean[]` vectors aligned by question id. Nothing produced those
 *      vectors, so the module that exists to answer "how many questions does the
 *      endpoint move on its own?" had no real caller and no real data. That is
 *      the P4 lesson restated: a delta is not a measurement unless the noise it
 *      must clear has been measured, and the noise cannot be measured from
 *      counts.
 *
 *   3. **A reader asking "which questions moved"**. `docs/09-...` §20 records an
 *      A/B whose two arms differed by two questions and whose artifacts could
 *      not name them. A count is not a roster.
 *
 * ## What this module does NOT do
 *
 * It does not score anything and it does not decide correctness. `correct` is
 * passed in, and when a correctness vector is supplied it is authoritative --
 * because the vector is what the scorer returned, while a caller-set `correct`
 * is that caller's summary of it. Two sources for one boolean is how a report
 * and the vector inside it come to disagree.
 *
 * ## Why `turns` is derived here rather than stored pre-split
 *
 * `computeTargetCohort` clusters over `turns`, and a single blob would place
 * every candidate in one turn, so no two clusters could form and every question
 * would classify `unseparable`. The derived split is therefore load-bearing for
 * the criterion, not cosmetic.
 */

import type { TurnLike } from './candidate-context.js';
import type {
  AdmittedEvidence,
  DeliveredRoleCensus,
  DeliveredTurnWindowCensus,
  GoldOverlap,
  RetrievedTurns,
} from './types.js';
import type { FeatureConfig } from './report.js';
import type { SearchCensusRecord } from './search-census-record.js';

/**
 * One graded question, with everything a downstream reader needs to re-derive a
 * verdict about it.
 *
 * Field names follow `CohortQuestion` in `b7-cohort.ts` for the four fields the
 * criterion consumes (`questionId`, `question`, `groundTruth`, `answer`) plus
 * `grounded`, so the criterion reader transcribes rather than translates. A
 * translation layer between two spellings of the same field is a place for them
 * to drift apart silently.
 */
export type QuestionRecord = {
  /** Stable identifier. Ids, not indices — an index is meaningful only relative
   * to a dataset order that is not itself recorded, so ids survive reordering. */
  readonly questionId: string;
  readonly question: string;
  readonly capability: string;
  /**
   * The date the question was asked on, `YYYY/MM/DD`, when the dataset states one.
   *
   * ## Why this is persisted rather than re-derived
   *
   * A time qualifier is resolved **against the question date** -- "two weeks ago" is a
   * different window for a question asked in March and one asked in June -- so an
   * artifact that omits it cannot price an order mechanism that keys on that window, and
   * a reader has to substitute the last delivered turn's date for a value the run knew
   * exactly. §13.152.2 records the size of the substitution on the control run: the
   * delivered span's last turn is within the run's own lifetime of the question date but
   * is not the question date, so every window read from an archived artifact is an
   * approximation that a dispatch does not have to make.
   *
   * Omitted, never defaulted: a producer that does not know the date writes no field, and
   * a reader that meets an absent field must say so rather than substitute silently.
   */
  readonly questionDate?: string;
  /**
   * The dataset's gold answer. `string | number` because LongMemEval stores some
   * golds as JSON numbers, and coercing here would make `85` and `"85"`
   * indistinguishable downstream. `null` is a gold of "no answer", which is a
   * real value and not an absence.
   */
  readonly groundTruth?: string | number | null;
  /**
   * What the system produced. `null` means it abstained; `undefined` means
   * nobody recorded an answer. The criterion has a branch for the first and
   * none for the second, and conflating them reports a recording gap as reader
   * behaviour.
   */
  readonly answer?: string | number | null;
  /**
   * The system's raw model output for this question, before it was parsed.
   *
   * ## Why `answer` above cannot stand in for it
   *
   * `answer` is the parsed value, and `Answer` is `string | null`. `parseAnswer`
   * recognises a decline from the **last non-empty line only**, after stripping
   * a label like `Answer:` and comparing case-insensitively, so the bare token,
   * a labelled token and an explanation followed by the token all arrive as
   * `null`. Dispatch `37792539133` carried the first real roster built from this
   * shape and 115 of its 120 records read `null`; the 29 baseline-correct
   * questions the read exists to explain were three behaviours collapsed into
   * one value.
   *
   * `undefined` means nobody captured raw output for this question, `null` means
   * the model was not consulted (a machine-derived abstention) or the system
   * exposes none. The two are different statements, which is the same
   * distinction `answer` above draws one field earlier.
   */
  readonly rawOutput?: string | null;
  /** The scorer's verdict for this question. */
  readonly correct: boolean;
  /**
   * Whether the upstream classifier called this a grounded failure at all.
   * `false` excludes the question from B7 before clustering, so a change in the
   * classifier cannot silently enlarge the target set.
   */
  readonly grounded: boolean;
  /** The retrieved context the reader was shown, split into admission order. */
  readonly turns: readonly TurnLike[];
  /**
   * How many turns were **admitted** for this question, before any bound.
   *
   * ## Why this is not `turns.length`
   *
   * Run `38003036421` completed all four runs of all five hundred questions and
   * then died writing the JSON with `RangeError: Invalid string length`: the
   * memory arm carries the evidence **unbounded**, and carries it twice -- once
   * in `ablation.featureRetrievedContexts`, once as `turns[].text` here. The
   * report that would have documented the run could not be written, and the
   * artifact could not distinguish a measurement that failed to serialize from a
   * run that never measured.
   *
   * The fix is to bound what is carried without bounding what is measured. This
   * field is the measurement: it is the true count and is **never** reduced.
   * `turns` may be, and when it is, `turns.length !== evidenceTurns` is the
   * signal.
   *
   * `§13.11.3`'s first prediction -- MR/TR records carry a non-empty evidence
   * vector -- is decided by `evidenceTurns > 0`, so it survives any bound. The
   * second, that abstention records are not uniformly empty, is decided by
   * comparing this field against the population, and survives likewise.
   *
   * ## Why "admitted" and not "shown to the reader", which is what this said
   *
   * This field counts the turns of the captured context -- `lastRetrievedContext`,
   * which is what was **passed to** `buildPrompt`. It is not what the prompt
   * carried: `buildPrompt` calls `fitToBudget` when the assembled prompt exceeds
   * `maxChars`, and that truncates the evidence. The arm sets `maxPromptChars`
   * only when the run asks for it, so a run that does not is at
   * `DEFAULT_MAX_PROMPT_CHARS` -- 24,000 when this paragraph was written, 48,000
   * since §13.213 -- on every question, while run
   * `38044858147` averaged 506,338 characters of evidence per question.
   *
   * That run predates the input, and most of the archive does not: sixteen of the
   * seventeen artifacts on disk name 48,000 or 96,000. The field's meaning is
   * unchanged -- it counts what was passed to `buildPrompt` -- but a reader
   * comparing this number against 24,000 on a recent artifact is comparing it
   * against a budget that run did not use.
   *
   * So on that run this field reports 3,016-4,528 while the model received at most
   * 24,000 characters -- roughly 150-160 turns, an overstatement of about twenty
   * times. The number is still the right one for `§13.11.3`, whose two predictions
   * ask whether retrieval *produced* evidence.
   *
   * ## What this field became, twice
   *
   * It counts the **offer**: what admission produced, before the prompt builder's
   * budget. It derived that from the captured context until §13.15 changed what the
   * capture holds, and neither of the two consequences was visible without a run.
   *
   * `§13.11.5`'s ranking question -- was the gold turn inside what the model saw --
   * needs membership, not a size, so `turns` had to become the **delivery**; that is
   * repaired. But `turns` and this field then derived from one string, so this stopped
   * describing the offer: run `38142407062` shows it at a median of **141** where the
   * previous run showed 3,016-4,528. The artifact could no longer say how much evidence
   * existed, which is what `§13.11.3` reads and what makes the budget's effect legible.
   *
   * It now comes from its own capture, `MemorySystem.lastAdmittedEvidence`, and is
   * **absent** when the system cannot report it -- a real state, distinct from zero,
   * and reached by every test double in the arm's own suite.
   *
   * The three states a reader can read from this field and `turns` together:
   *
   *   - absent -- the system cannot report the offer; `turns` still says what was read
   *   - `turns.length < evidenceTurns` -- a budget or a bound removed turns
   *   - `turns.length === evidenceTurns` -- nothing was removed
   */
  readonly evidenceTurns?: number | undefined;
  /**
   * The size in characters of the admitted evidence, un-reduced.
   *
   * Carried beside `evidenceTurns` because the two fail differently: a question
   * can be shown one enormous turn or a thousand small ones, and a bound chosen
   * on turn count alone would be defeated by the first. A reader deciding
   * whether the bound engaged needs both, and a reader auditing the bound's cost
   * needs `evidenceChars`.
   *
   * The offer's size, for the reason `evidenceTurns` states -- and absent for the
   * same reason too. This is the field that makes the gap measurable at all: 506,338
   * characters against a 24,000-character budget is the whole of it.
   */
  readonly evidenceChars?: number | undefined;
  /**
   * The path the product says this question took, when it reports one.
   *
   * ## Why this is beside `capability` rather than derived from it
   *
   * They are two vocabularies. `capability` is the **dataset's** word for a question's shape (`IE`, `MR`,
   * `TR`, `KU`, `ABS`); a route is the **arm's** word for the path it took. They diverge exactly where an
   * audit is most likely to be wrong: a `TR` question on a system that does not declare `answerTemporal`
   * falls through to the flat path, and `ABS` can carry `single-session-assistant`.
   *
   * Screening run `43465626013` is what the divergence cost. Its own audit checked `evidenceRoles` against
   * `['multi-session','temporal']` computed from `capability`, reported four failures, and the artifact held
   * nothing that could say which path those four actually took — so settling it required reconstructing four
   * records by hand, which found that the four were declines carrying the **previous** question's capture.
   *
   * Absent when the system does not report a route. That is a different statement from "it took the flat
   * path", which is why this is omitted rather than defaulted: an audit that read an absent field as `flat`
   * would check a filter against a path nothing was said about.
   */
  readonly route?: string | undefined;
  /**
   * The roles the delivered window carried, counted by the product's own classifier.
   *
   * The filter's **effect**, beside its configuration (`featureConfig.evidenceRoles`). `assistant: 0` under
   * `evidenceRoles: ["user"]` is a filter that ran; `assistant: 3` is a filter that did not reach the route;
   * `unclassified: 3` is neither, because the contract keeps a turn whose role cannot be read.
   *
   * ## Why the census is taken on the delivery and not on the offer
   *
   * Its `total` equals `turns.length`, not `evidenceTurns`, so a reader can check the two against each other
   * rather than infer one from the other. A census taken on the offer would satisfy its own arithmetic and
   * describe a window the model never saw — the split between delivery and coverage that `§13.262` records
   * for the prompt fields, arriving on a new one.
   *
   * Absent when the system was given no classifier, which is different from a window in which every turn was
   * unclassifiable.
   */
  readonly roleCensus?: DeliveredRoleCensus | undefined;
  /**
   * What the product's own search reported for this question, when it reported it.
   *
   * See {@link QuestionRecordInput.searchCensus}. Absent when the system has no accessor or the payload did
   * not validate, which is the same statement -- no retrieval was described -- and the reason the field is
   * omitted rather than written with zeros.
   */
  readonly searchCensus?: SearchCensusRecord | undefined;
  /**
   * What the turn cap did to this question's delivered window, when the product reported it.
   *
   * See {@link QuestionRecordInput.turnWindowCensus} for what the per-question split buys over the arm's
   * run-level sum. Absent when no census was reported, which is also how an uncapped prompt and a
   * head-cut-only prompt are stated -- so a reader that needs "the forms were involved" reads the `forms`
   * key rather than the field's presence.
   */
  readonly turnWindowCensus?: DeliveredTurnWindowCensus | undefined;
  /**
   * The characters of evidence the prompt actually carried, when it is known.
   *
   * ## Why this is beside `evidenceChars` rather than replacing it
   *
   * `evidenceChars` is the **offer**: the admitted context, which is what
   * `§13.11.3`'s two predictions are read from. This is the **delivery**: what
   * survived the prompt builder's character budget, which is what `§13.11.5`'s
   * ranking question needs. They are different questions about the same run, and a
   * single field cannot answer both.
   *
   * Run `38044858147` is why the second one had to exist. Its `evidenceChars`
   * averages 506,338 against a 24,000-character budget, so the artifact described
   * a model that saw twenty times more evidence than it did -- and the field it
   * was read from is documented as "how many turns the reader was shown".
   *
   * Absent when the system under test exposes no such accessor. Absent is not
   * zero: a system that cannot report it has not reported a prompt that carried
   * nothing, and the two must not render the same way.
   */
  readonly promptChars?: number | undefined;
  /**
   * The length of the **whole prompt** this question's reader was sent, when it is known.
   *
   * ## Why `promptChars` is not this, and why that was read backwards
   *
   * `promptChars` is the delivered **evidence** -- `AssembledPrompt.evidenceChars`, which its own
   * docstring defines as excluding the instruction block, the question and the section header. This
   * field is the text handed to the model, of which the evidence is a part. The two are the two terms
   * of the only subtraction that decomposes a prompt, and until this field existed the artifact held
   * one of them and a bound on the other.
   *
   * The cost of the missing term was one wrong conclusion, and it is worth naming because the wrong
   * conclusion was drawn from a correct pair of numbers. §13.230.2 read `evidenceChars` = 83,565
   * against `promptChars` = 46,143 on the same question and concluded that whatever `promptChars`
   * held, it could not be the evidence in the prompt. It is: `evidenceChars` is the **offer** and
   * `promptChars` is the **delivery**, and an offer larger than the budget is the ordinary case --
   * on the 500-question artifact the medians are 504,478 against 46,701. The pair that was actually
   * contradictory-looking and actually missing is this one, and with it
   * `deliveredPromptChars - promptChars` is the per-turn overhead measured rather than bounded.
   *
   * ## Why it is worth a field rather than a subtraction from the budget
   *
   * `maxPromptChars` bounds the whole prompt, so `overhead <= maxPromptChars - promptChars` is a
   * bound the artifact already supports -- and on the registered run that bound is 1,736 characters
   * on the median MR question, 3.6% of a 48,000-character budget. A bound is enough to refute a
   * 19% claim and not enough to price a lever: it cannot say whether the median prompt is 48,000 or
   * 46,900, and it cannot say what the instruction block's share of the overhead is. §13.230.4 asked
   * for this measurement under the name "the length of the evidence as rendered", which is
   * `promptChars` and already existed; the term that was missing is the other one.
   *
   * Absent when the system exposes no prompt, which is not a prompt of length zero -- the same rule,
   * and the same absence, as `promptChars` and `promptDigest`.
   *
   * `deliveredPromptChars >= promptChars` on every record of every legitimate run, and the audit
   * checks it: the evidence is a substring of the prompt it sits in. It is the assertion that would
   * have stopped §13.230.2 at the artifact instead of in prose.
   */
  readonly deliveredPromptChars?: number | undefined;
  /**
   * A 64-bit fingerprint of the prompt this question's reader was sent.
   *
   * ## Why a fingerprint is on the record at all
   *
   * `§13.147.3` registered a prediction that rested on a premise: passes 2-4 of a
   * four-run dispatch send **byte-identical** requests, so a provider serving prefix
   * caches should credit 60-80% of the prompt tokens. Two artifacts read 6.47%
   * (`§13.148`) and 11.16% (`§13.168.1`), and neither could say why, because
   * `promptChars` is a length: a prompt that changed within its budget and a prompt
   * that did not have the same length.
   *
   * Three explanations fit and the artifact separates none of them: the prompts differ
   * between passes, the provider's cache does not survive the interval between them, or
   * the passes are not the shape the cache model assumes. Equal fingerprints across
   * passes rule out the first and leave the provider; unequal ones make it an arm
   * defect, which is the cheaper finding and the one nobody had measured.
   *
   * ## Why it is optional, and why `null` never reaches the record
   *
   * Optional because a system under test need not expose its prompt, and absent is the
   * honest rendering: a digest of the empty string would be a claim about a request that
   * was never sent. `buildQuestionRecords` omits it for `null` and `undefined` alike,
   * which is the rule `promptChars` follows.
   */
  readonly promptDigest?: string | undefined;
  /**
   * How many distinct prompts this question cost across the run's repetitions.
   *
   * The within-run complement of `{@link QuestionRecord.promptDigest}`: a fingerprint compares this
   * artifact with another, this count compares this run's passes with each other. `1` means every pass
   * resent the same bytes, which is the premise the cache prediction of `§13.147.3` rests on; a larger
   * number means the arm sent that many requests and called them repetitions.
   *
   * Absent at one repetition -- where the count is the constant `1` and would read as a measurement --
   * and absent for a question any pass declined to report, which `buildQuestionRecords` renders the same
   * way for the reason `promptChars` gives.
   */
  readonly promptVariants?: number | undefined;
  /**
   * How many times the review mechanisms consulted the reader on **this** question.
   *
   * `ablation.recovery` and `ablation.bareRetry` are counts for the whole run, so an ask registered
   * against the population a review pass reaches could not name that population. §13.141.1 put the size
   * of the gap on record: the pass reaches ten of the 121 MR questions, and a `+4` on those ten is a large
   * effect while the same `+4` spread over 121 is inside the run's own spread (§13.145.3).
   *
   * **A count, not a flag** (§13.262). A dispatching run asks each question `runs` times, so a flag
   * collapses four repetitions into one and the column stops summing to the run-level tally:
   * `42054107910` published `attempted: 469` against `118` flagged rows, and the factor was the
   * repetition count. As a count the identity is exact -- the column sums to the tally, at any `runs`.
   *
   * Two fields and not one: a retry that fired and declined again is consultations without answers, and
   * that half is what says the mechanism ran rather than which way it went.
   *
   * Absent when the system exposes no census to take a delta from. Absent is not zero -- a system that
   * cannot report it has not reported that nothing happened, and a reader must be able to tell the two
   * apart (`--treated` classifies the absent case as `unknown`).
   */
  readonly recoveryConsultations?: number | undefined;
  /** How many of those consultations came back with an answer. See `recoveryConsultations`. */
  readonly recoveryAnswers?: number | undefined;
  /**
   * How many times the membership audit consulted the reader, and how often it moved the answer.
   *
   * A second pair rather than two more values in the pair above, because the two passes act on disjoint
   * populations: the recovery pass only runs on a decline and the audit only runs on a non-decline, so a single
   * pair would have to carry "not applicable" for half the roster and every reader would have to know which half.
   * Absent for the same reason the pair above is: a system that cannot report it has not reported that nothing
   * happened.
   */
  readonly auditConsultations?: number | undefined;
  /** How often the audit's answer differed from the one it was handed. See `auditConsultations`. */
  readonly auditChanges?: number | undefined;
  /**
   * How many times the supersession pass consulted the reader on this question, and how often it replaced
   * the answer.
   *
   * A third pair, for the reason the second one is a pair: the three passes act on disjoint populations
   * (recovery on a decline, audit on a non-decline on any route, supersession on a non-decline on the
   * knowledge-update route only), so one field would carry "not applicable" for most of the roster.
   * `supersessionReplacements` is the only number that can move a score; `supersessionConsultations`
   * beside it is what separates an inert pass from a guard that refused every claim it saw.
   */
  readonly supersessionConsultations?: number | undefined;
  /** How often the supersession pass substituted its own value. See `supersessionConsultations`. */
  readonly supersessionReplacements?: number | undefined;
  /**
   * Why the supersession pass refused on this question, by reason, summed over its repetitions.
   *
   * §13.370's `P3` is a statement about eight named questions — *no gate target may be refused as a
   * restatement* — and the run-level census cannot support it: it counts reasons across the run without
   * saying whose they were. Attribution is therefore the premise of the prediction rather than a nicety,
   * which is why the field is written per question and only when the pass consulted at all.
   */
  readonly supersessionRefusals?: Readonly<Record<string, number>> | undefined;
  /**
   * What the supersession pass substituted on this question, as the `first`/`final` pairs it wrote.
   *
   * ## Why a pair and not a count
   *
   * `supersessionReplacements` says how many answers the pass overrode and cannot say whether either direction
   * was earned. The shipped answer is the record's own `answer`, so a wrong answer beside `replacements: 4`
   * reads the same whether the pass destroyed a correct answer or merely replaced one wrong answer with
   * another. §14.110.1 read `replaced 18` that way and had to pair the arm against an **earlier** run's
   * control arm to recover the direction, which is a dispatch the artifact should have made unnecessary.
   *
   * `first` is the string the route would have returned with the pass switched off on that question -- the only
   * counterfactual the mechanism owes -- so a reader can classify every substitution as a conversion, a
   * damage, or a neutral move without a second run. Four repetitions contribute four entries each, so the
   * instability a question shows across repetitions stays visible rather than being averaged into a rate.
   *
   * Written only when the list is non-empty. `supersessionReplacements` names the population, and an empty
   * array would be a third state a reader has to discount.
   */
  readonly supersessionRewrites?:
    readonly { readonly first: string; readonly final: string }[] | undefined;
  /**
   * What the specification pass's authorization said about this question, as counts over its repetitions.
   *
   * ## Why the arithmetic is recorded before the veto exists
   *
   * §13.365 registers a veto — substitute the plan's value only if the first answer's own token appears among
   * the rows the plan selected — and four numbers decide it. They are recorded on the run **before** the one
   * that depends on them: `support` was computed on every call in this pass and dropped, so the relation the
   * veto is built from could not be measured after the run that needed it, and the arm would have had to be
   * paid for twice to learn whether the predicate had a population at all.
   *
   * `specEvaluations` counts substitutions the pass **offered**, so a refused plan is outside this population
   * and `specEvaluations + refused = auditConsultations` stays true. `specAuthorizations` is the veto's verdict;
   * `specSelected` and `specSupportHits` are its numerator and denominator, and `specSupportHits = 0` with
   * `specEvaluations > 0` is the state a predicate that never fires reports.
   *
   * Four counts and not one boolean, for the reason §13.262 records about the audit's own fields: a question is
   * asked `runs` times, so a boolean would collapse four repetitions into one and the column would stop summing
   * to the run-level tally.
   */
  readonly specEvaluations?: number | undefined;
  /** How often the veto would have authorized the substitution. See `specEvaluations`. */
  readonly specAuthorizations?: number | undefined;
  /** Rows the plans selected, summed over the repetitions. See `specEvaluations`. */
  readonly specSelected?: number | undefined;
  /** Selected rows carrying the first answer's own numeral. See `specEvaluations`. */
  readonly specSupportHits?: number | undefined;
  /**
   * How much of the dataset's gold evidence the reader's context contained.
   *
   * ## Why this field is the point of `§13.18`
   *
   * `§13.11.5` asks whether the gold turn was inside what the model saw, and it is
   * the question that decides whether an abstention is a retrieval failure or a
   * model failure. Run `38250133116` could not answer it: the predicate available to
   * a reader of the artifact alone was a substring match on `groundTruth`, and the
   * artifact refuted that predicate in three lines -- `3` matched `3. **Humidity:**`,
   * `2` matched `2. What are your short-term goals`, `3` matched `3. store reusable
   * produce bags`. A prediction whose metric can be moved by list markers cannot be
   * falsified, and a pre-registration whose outcome cannot be falsified is the §7.3
   * side-channel defect turned on the registration itself.
   *
   * ## Why it is measured against the pre-bound context
   *
   * `carried` is counted in `QuestionRecordInput.retrieved`, the captured context
   * **before** `evidenceBound` reduced it. That is deliberate and it is the same rule
   * `evidenceTurns` follows: `§13.12`'s bound exists to keep the artifact writable,
   * and a measurement that moved when a writability guard was tuned would make two
   * runs incomparable for a reason that is not about the system.
   *
   * ## Absent, never zero, when nothing could be measured
   *
   * `undefined` covers two situations a reader must not read as "the gold turn was
   * missed": the dataset named no gold evidence (every `_abs` question), and no
   * carried context was recorded at all (a caller with no trace). Both are *not
   * measured*, and a zero would render them as a measured miss -- the collapse
   * `§13.11.2` requires an absence never to make.
   */
  readonly goldOverlap?: GoldOverlap | undefined;
  /**
   * What the window was made of: how much of it the ranking had scored, by count and by
   * character.
   *
   * Beside `goldOverlap` and answering the other half of the same question. The gold
   * account is conditioned on the turns the dataset annotated; this one covers every
   * turn the reader read, so it is the only field that can say whether the room was
   * spent on evidence the ranking could order or on leftovers it never saw.
   *
   * Absent rather than zero when no ranking was consulted, by the rule `goldOverlap`
   * follows: `relevanceSignal: none` reports no measurement, not a window that was 100%
   * unscored.
   */
  readonly windowComposition?: WindowComposition | undefined;
  /**
   * The switches this record was produced under, stamped per record.
   *
   * Per record rather than once beside the array: a reader handed one record out
   * of the array — which is what a diff or a filtered subset gives them — must
   * still be able to see which configuration produced it. Absent when no
   * configuration was recorded; omitted rather than defaulted to all-off,
   * because a fabricated "everything off" reads as evidence about a run nobody
   * recorded.
   */
  readonly featureConfig?: FeatureConfig | undefined;
};

/** One question's inputs, before the record is assembled. */
export type QuestionRecordInput = {
  readonly questionId: string;
  readonly question: string;
  readonly capability: string;
  /** The date the question was asked on, when the producer's dataset states one. */
  readonly questionDate?: string;
  readonly groundTruth?: string | number | null;
  readonly answer?: string | number | null;
  /** The system's raw model output, when a caller captured it. */
  readonly rawOutput?: string | null;
  /** The caller's summary of the verdict; overridden by `correctness` if given. */
  readonly correct: boolean;
  readonly grounded: boolean;
  /**
   * The evidence the reader received, as the units its capture reports.
   *
   * ## Why this is a list and not the joined text, since §13.16.6
   *
   * It was `string` -- the captured context, turns joined with newlines -- and
   * `toTurns` split it back on the same newline. The round trip cannot tell a turn
   * whose content spans newlines from several turns, so `QuestionRecord.turns` and
   * every count derived from it measured **lines**: 84.9% of the MR roster's entries
   * on run `38142407062` were continuation lines, about 6.6 lines per turn.
   *
   * A list cannot lose the boundary, which is why the repair is here rather than in a
   * cleverer split. The memory arm passes the turn list its own assembler selected.
   *
   * ## The unit differs by producer, and that is stated rather than hidden
   *
   * `buildRecordsFromDataset` passes the **lines** of `DecisionTrace.retrieved`, which
   * is a rendered string whose upstream contract (`expandContextWindow*`) returns text
   * and not a list. That producer's unit is therefore still lines, and repairing it
   * means changing what `retrieveTurns` hands its two prompt builders -- a separate
   * registered change, because it reaches the reference pipeline's admission rather
   * than this arm's capture.
   *
   * The consequence is that a record's `turns` means turns for the memory arm and lines
   * for a trace product, and the two products are read by different readers. A reader
   * that compared them would be comparing units, which is why the field is documented
   * per producer here instead of being given one uniform gloss.
   */
  readonly retrieved: RetrievedTurns;
  /**
   * How much evidence admission produced, before any budget. `null` if unknown.
   *
   * ## Why this is required and nullable, rather than optional or numeric
   *
   * **Required**, so every producer states it and the compiler enumerates the
   * producers. That is not ceremony: `retrieved` is the **delivery** since §13.15, so a
   * producer that silently omitted the offer would leave the record deriving both from
   * one string -- which is exactly what happened, invisibly, until run `38142407062`
   * showed `evidenceTurns` fall from 3,016-4,528 to a median of 141. It also covers the
   * reducer's own rebuild: `withEvidenceBound` remaps records through this type, so a
   * field it forgets to forward is now a compile error rather than an artifact that
   * quietly reports the wrong number. `featureConfig` and `promptChars` were each
   * dropped that way once.
   *
   * **Nullable**, because a system may legitimately have no accessor for it -- the
   * arm's own test doubles have none -- and the two dishonest alternatives are a
   * fabricated zero, which reads as a system that admitted nothing, and a fallback to
   * `retrieved`, which is the collapse above. `null` reaches the record as an **absent**
   * `evidenceTurns`, the same way a `null` `promptChars` does.
   *
   * `AdmittedEvidence` rather than two numbers, so the pair cannot be transposed on
   * the way through four hops.
   */
  readonly admitted: AdmittedEvidence | null;
  /**
   * The path the product says this question took, or `null` when it does not report one.
   *
   * ## Why required and nullable, which is the same argument `admitted` makes one field up
   *
   * **Required** so every producer states it and the compiler enumerates the producers — including the bound
   * reducer's own rebuild, which remaps records through this type. `featureConfig` and `promptChars` were
   * each dropped by a reducer that forgot to forward them, and a dropped route is worse than a dropped
   * character count: the audit that reads it would then infer the route from `capability`, which is the
   * defect this field exists to end.
   *
   * **Nullable** because a system may legitimately have no accessor for it, and the dishonest alternative is
   * a default of `flat`, which would have an audit check a role filter against a path nothing was said about.
   */
  readonly route: string | null;
  /**
   * The roles the delivered window carried, or `null` when the system was given no classifier.
   *
   * Required and nullable for the reason `route` gives immediately above. `null` reaches the record as an
   * **absent** field, so a reader never sees a placeholder where a census belongs.
   */
  readonly roleCensus: DeliveredRoleCensus | null;
  /**
   * What the product's own search reported for this question, or `null` when it reported nothing.
   *
   * ## Why this reaches the artifact at all
   *
   * `CortexMemory.lastIndexCensus()` has existed as long as the index has, and every reader of it was a test
   * inside `cortex-memory` itself -- so the product could say `pool: 0` and no artifact could hear it. The
   * cost of that silence is a published reading: run `46416614554`'s `46a3abf7` delivered 204 turns and
   * spent 56,883 characters on them in arrival order with `windowComposition.offered: 0`, and the artifact
   * could not distinguish a search that found nothing from a pool the selection discarded. The repairs
   * differ -- a different ranking, or a different selection -- and both were unaffordable to choose between.
   *
   * ## Why required and nullable, and why it is omitted rather than written
   *
   * Required for the reason {@link QuestionRecord.route} gives: the compiler enumerating the producers is
   * what stopped a reducer from dropping it. Nullable because a system with no accessor is an ordinary
   * configuration, and `null` reaches the artifact as an **absent** field -- so a reader never sees a row of
   * zeros standing in for a retrieval nobody described.
   */
  readonly searchCensus: SearchCensusRecord | null;
  /**
   * What the turn cap did to the window this question's reader was shown, or `null` when nothing reported.
   *
   * ## Why the per-question split had to be published, after the run-level sum already existed
   *
   * The arm's report has summed `cut`/`marked`/`whole` over its questions since `S10`, and that sum answers
   * "how often did the cap fire". It cannot answer the question `C8` is registered to ask -- *is the gain
   * concentrated in the questions where the compressing form dominates* -- because that is a **joint** of two
   * per-question readings (the form split, and whether the answer changed), and an aggregate over either one
   * of them destroys the join. `PREREGISTRATION`'s `G4` is that joint stated as a median: the form share
   * among the questions that gained, against the share among all of them.
   *
   * ## What it carries, and the arithmetic a reader can check
   *
   * `cut`, `marked` and `whole` as the product counted them, plus `forms` -- turns and characters per
   * rendering form -- when a form decided the rendering. Under `resolution: 'layered'` the three form counts
   * sum to `cut + whole`, one form per delivered turn, so a split that does not add up is a counter that
   * missed a branch rather than a question with unusual evidence.
   *
   * Absent in two distinct states that render the same way on purpose: an uncapped prompt, and a prompt whose
   * only shortening was the head cut, where the cap decides a length rather than choosing between renderings.
   * `{ raw: 0, excerpt: 0, record: 0 }` beside either would read as "the forms chose nothing", and the
   * absence says "no form was involved", which is what happened.
   *
   * Required and nullable for the reason `roleCensus` gives: `null` is the producer stating that this system
   * reports no such census, and the compiler enumerating the producers is what stops a later rebuild from
   * dropping it. `C7`'s two density vectors were lost that way for one round -- paid for, captured, and
   * absent from the merged artifact -- so the field is not optional here.
   */
  readonly turnWindowCensus: DeliveredTurnWindowCensus | null;
  /**
   * The evidence characters the prompt carried, when the caller can report it.
   *
   * `null` is treated as absent rather than as zero: it means the system exposes
   * no such accessor, which is not the same statement as a prompt that carried
   * nothing. Absent either way, so a reader cannot see a `null` where a number
   * belongs.
   */
  readonly promptChars?: number | null | undefined;
  /**
   * The length of the whole prompt this question's reader was sent, or `null`.
   *
   * See {@link QuestionRecord.deliveredPromptChars} for what it buys over the budget bound. `null`
   * means the system exposes no prompt to measure, which is not a prompt of length zero; both `null`
   * and `undefined` reach the record as **absent**.
   */
  readonly deliveredPromptChars?: number | null | undefined;
  /**
   * A 64-bit fingerprint of the prompt this question's reader was sent, or `null`.
   *
   * See {@link QuestionRecord.promptDigest} for what it is for. `null` means the system
   * exposes no prompt to fingerprint, which is not the digest of an empty prompt; both
   * `null` and `undefined` reach the record as **absent**, so a reader never sees a
   * placeholder where a fingerprint belongs.
   */
  readonly promptDigest?: string | null | undefined;
  /**
   * How many distinct prompts this question cost across the run's repetitions, or `null`.
   *
   * The other half of `{@link QuestionRecord.promptDigest}`'s question, and the half a digest cannot answer:
   * a fingerprint compares two artifacts, this count compares one run's passes with each other. `1` means
   * every pass resent the same bytes -- the premise `§13.147.3`'s cache prediction rests on and the one
   * `§13.148`'s 6.47% and `§13.168`'s 11.16% could not test.
   *
   * Absent at `runs: 1`, where the count is the constant `1` and would read as a measurement; `null` when
   * any pass reported no prompt, which is not the same as reporting the same one.
   */
  readonly promptVariants?: number | null | undefined;
  /**
   * How many consultations the review mechanisms made on this question, when the producer measured it.
   *
   * Measured as the delta of the product's own census around one answer rather than counted a second time
   * here: a fourth counter for a fact the product states three times is a fourth counter to drift.
   */
  readonly recoveryConsultations?: number | undefined;
  /** See {@link QuestionRecordInput.recoveryConsultations}. */
  readonly recoveryAnswers?: number | undefined;
  /** See {@link QuestionRecordInput.auditConsultations}. */
  readonly auditConsultations?: number | undefined;
  /** See {@link QuestionRecordInput.auditChanges}. */
  readonly auditChanges?: number | undefined;
  /** See {@link QuestionRecordInput.supersessionConsultations}. */
  readonly supersessionConsultations?: number | undefined;
  /** See {@link QuestionRecordInput.supersessionReplacements}. */
  readonly supersessionReplacements?: number | undefined;
  /** See {@link QuestionRecordInput.supersessionRefusals}. */
  readonly supersessionRefusals?: Readonly<Record<string, number>> | undefined;
  /** See {@link QuestionRecord.supersessionRewrites}. */
  readonly supersessionRewrites?:
    readonly { readonly first: string; readonly final: string }[] | undefined;
  /** See {@link QuestionRecordInput.specEvaluations}. */
  readonly specEvaluations?: number | undefined;
  /** See {@link QuestionRecordInput.specAuthorizations}. */
  readonly specAuthorizations?: number | undefined;
  /** See {@link QuestionRecordInput.specSelected}. */
  readonly specSelected?: number | undefined;
  /** See {@link QuestionRecordInput.specSupportHits}. */
  readonly specSupportHits?: number | undefined;
  /**
   * How much of the dataset's gold evidence `retrieved` contained, or `null`.
   *
   * ## Why the caller measures it and this type only carries it
   *
   * The measurement needs the **pre-bound** context -- `retrieved` as captured,
   * before `evidenceBound` reduced it -- and `buildQuestionRecords` is not the only
   * producer that knows that string: the reducer re-enters through this same type
   * with a context it has already reduced, so a value computed here would be
   * recomputed there against a shorter context and would fall as the bound tightened.
   * A writability guard must not move a measurement.
   *
   * So the shape is the one `admitted` already uses, for the same reason: the
   * producer measures once, the type carries the result, and the reducer **forwards**
   * it rather than deriving it. `goldOverlapOf` below is the single implementation of
   * the measurement, so the arm and `buildRecordsFromDataset` cannot disagree about
   * what coverage means.
   *
   * Required and nullable, so a producer that forgets it is a compile error rather
   * than an artifact whose coverage is absent for an unstated reason.
   */
  readonly goldOverlap: GoldOverlap | null;
  /**
   * The window composition the producer measured, or `null` when no ranking was consulted.
   *
   * Required and nullable for the reason `goldOverlap` above is: a producer that forgets
   * it is a compile error rather than an artifact whose window is unaccounted for without
   * saying so. The two fields travel together because they are the two halves of one
   * measurement -- where the gold went, and where the room went -- and a record carrying
   * one without the other invites a reader to treat the missing half as zero.
   */
  readonly windowComposition: WindowComposition | null;
};

/**
 * The marker appended as a final turn when a record's evidence was reduced.
 *
 * ## Why a marker rather than a flag
 *
 * A boolean field would say "this was reduced" and leave a reader unable to see
 * *how much* -- and the `turns` array would then read as a complete record whose
 * `turns` happened to be short. The marker travels inside the array it describes,
 * so it cannot be separated from the thing it is a statement about: a reader who
 * filters or diffs `turns` carries the disclosure with them.
 *
 * It is deliberately not a valid turn: `commit` boundaries and the clustering
 * criterion both treat it as text, and a marker that could be mistaken for
 * evidence would let a reduction enlarge the target set.
 *
 * The three states this distinguishes, per `§13.11.2`'s requirement that an
 * absence must never render as a value:
 *
 * | State | `turns` | `evidenceTurns` |
 * | --- | --- | --- |
 * | reader shown nothing | `[]` | `0` |
 * | shown, carried in full | complete | `turns.length` |
 * | shown, reduced | prefix + this marker | the true count |
 */
export const REDUCED_TURNS_MARKER = '[evidence reduced:';

/**
 * The marker for a bound that dropped `dropped` of `total` turns.
 *
 * ## Why writing and reading share this function
 *
 * `evidenceReductionOf` reads the dropped and total counts back out of the marker,
 * because after §13.16 the record no longer holds a pre-bound count of its own --
 * `evidenceTurns` is the offer and `turns` is the delivery. A format written in one
 * place and parsed in another is two owners of one format, and the failure mode is
 * silent: a marker that stopped matching would make a reduced report look complete.
 * `markerCounts` below is the only reader and this is the only writer.
 */
function markerText(dropped: number, total: number): string {
  return `${REDUCED_TURNS_MARKER} ${dropped} of ${total} turns not carried]`;
}

/**
 * The counts a marker names, or `null` when this turn is not a marker.
 *
 * `null` for a turn that is not a marker is the ordinary case and not an error --
 * every unbounded record has one. A marker whose numbers cannot be read would be a
 * defect in `markerText`, which is why the parse is anchored on that template rather
 * than on a loose pattern: the digits between the fixed words are the only part that
 * can vary, so a match is a positive statement about the format.
 */
function markerCounts(turn: TurnLike | undefined): { dropped: number; total: number } | null {
  if (turn === undefined || !turn.text.startsWith(REDUCED_TURNS_MARKER)) return null;
  const match = /^(\d+) of (\d+) turns not carried\]$/.exec(
    turn.text.slice(REDUCED_TURNS_MARKER.length).trim(),
  );
  if (match === null) return null;
  return { dropped: Number(match[1]), total: Number(match[2]) };
}

/**
 * How much of each record's evidence to carry, when a bound is wanted.
 *
 * Absent means carry everything -- the pre-existing behaviour, kept as the
 * default so no existing caller changes meaning. Present bounds `turns` only;
 * `evidenceTurns` and `evidenceChars` are never reduced.
 */
export type EvidenceBoundOptions = {
  /**
   * The maximum number of real turns to carry per record, before the marker.
   *
   * Must be at least 1. A bound of `0` would carry no evidence at all while
   * still reporting `evidenceTurns > 0`, which is the "reduced reads as absent"
   * confusion this type exists to prevent -- so it is rejected rather than
   * silently clamped.
   */
  readonly maxTurnsPerRecord: number;
};

/**
 * The floor below which a bound stops.
 *
 * One turn is the smallest amount of evidence that is still evidence: a record
 * carrying zero turns while reporting `evidenceTurns > 0` is exactly the
 * "reduced reads as absent" confusion `EvidenceBoundOptions` exists to prevent.
 */
const MIN_TURNS_PER_RECORD = 1;

/**
 * Reject a bound that would carry no evidence at all.
 *
 * Shared by both places a bound is applied, so the two cannot drift into
 * disagreeing about which bounds are legal -- a bound the record builder rejects
 * but the context bound silently clamps would put the two copies of the evidence
 * in different states.
 */
function requireValidBound(bound: EvidenceBoundOptions): void {
  if (bound.maxTurnsPerRecord < MIN_TURNS_PER_RECORD) {
    throw new Error(
      `maxTurnsPerRecord must be at least ${MIN_TURNS_PER_RECORD}, got ` +
        `${String(bound.maxTurnsPerRecord)}. A bound of 0 would carry no evidence while ` +
        'still reporting evidenceTurns > 0, which makes a reduced record read as one whose ' +
        'reader was shown nothing.',
    );
  }
}

/**
 * Number the units of a retrieved context, in the order the reader saw them.
 *
 * ## Why this no longer splits anything, since §13.16.6
 *
 * It took the joined text and split it on newlines, which made a turn whose content
 * spans newlines several turns and could not be told apart from several turns. The
 * capture now reports the units it actually holds, so this numbers them and does not
 * re-derive them -- the boundary is not guessed at and therefore cannot be lost.
 *
 * The units are the producing capture's own: turns for the memory arm, lines for a
 * trace that carried a rendered string. `QuestionRecordInput.retrieved` documents why
 * the two differ and what repairing the second would reach.
 *
 * ## Why blanks are still dropped
 *
 * A blank unit carries no content terms, so it can never be clustered, and keeping it
 * only inflates the index space a reader has to walk. `contextRadius`-style neighbours
 * are not reconstructible from the reported units, which is why the record is a faithful
 * transcription of what the reader saw rather than a reconstruction of the hits list.
 */
function toTurns(retrieved: RetrievedTurns, bound?: EvidenceBoundOptions): TurnLike[] {
  const turns: TurnLike[] = [];
  for (const text of retrieved) {
    if (text.trim().length === 0) continue;
    turns.push({ index: turns.length, text });
  }
  if (bound === undefined || turns.length <= bound.maxTurnsPerRecord) {
    return turns;
  }
  const dropped = turns.length - bound.maxTurnsPerRecord;
  const kept = turns.slice(0, bound.maxTurnsPerRecord);
  // The marker is the LAST turn, so a reader who reads `turns` in order sees the
  // disclosure after the evidence it qualifies rather than before it.
  kept.push({
    index: kept.length,
    text: markerText(dropped, turns.length),
  });
  return kept;
}

/**
 * The same bound, applied to the ablation's own copy of the evidence.
 *
 * ## Why this has to exist
 *
 * The arm persists the evidence twice: this vector and `questions[].turns`. §69
 * bounded the first and left this one alone, and run `38044858147` measured the
 * result -- a 258 MB artifact in which the records were down to seventeen turns
 * each while **256 MB** of it was the untruncated ablation vector. A bound that
 * reaches one of two copies is not a bound: the artifact is still one order of
 * magnitude from V8's 537 MB string limit, and a larger dataset or a longer
 * question set puts it back over.
 *
 * ## Why it reuses `toTurns` rather than re-slicing
 *
 * The two copies must describe the same thing. Cutting here with a second
 * implementation -- a `slice` on the raw units, say -- would keep a different prefix
 * whenever an empty unit is present, because `toTurns` drops blanks before counting.
 * The caller-visible invariant is that `boundRetrievedContexts(texts, b)[i]` equals
 * `records[i].turns.map((t) => t.text)`, and going through one function is what makes
 * that true by construction rather than by coincidence.
 *
 * Since §13.16.6 the value is a list of the capture's own units, so the bound cuts the
 * list and never re-encodes a boundary it would have to re-guess.
 *
 * `null` passes through: it is "no reader was consulted", which a bound has nothing to
 * say about, and collapsing it to `[]` would erase the distinction in the one place the
 * vector still expresses it.
 *
 * @returns The input array itself when no bound is given, so an unbounded caller
 * keeps exactly the data it passed rather than a copy of it.
 */
export function boundRetrievedContexts(
  contexts: readonly (RetrievedTurns | null)[],
  bound?: EvidenceBoundOptions,
): readonly (RetrievedTurns | null)[] {
  if (bound === undefined) return contexts;
  requireValidBound(bound);
  return contexts.map((units) =>
    units === null ? null : toTurns(units, bound).map((turn) => turn.text),
  );
}

/**
 * Assemble the per-question records for one arm.
 *
 * `correctness`, when supplied, is the authority for `correct` and must align
 * with `inputs`; a length mismatch throws rather than truncating. A vector and a
 * record list that are off by one align every question after the gap against the
 * wrong one, and `compareQuestionVectors` would then compare two runs on that
 * basis and return a plausible number derived from meaningless data — which is
 * the specific error `variance.ts` throws to prevent one layer down. Catching it
 * here keeps the cause visible at the point of construction.
 *
 * Duplicate ids throw for the same class of reason: ids are the join key for
 * every comparison this artefact feeds, and a map built from a duplicated key
 * silently keeps one record and drops the other, so a moved question would read
 * as stable.
 */
export function buildQuestionRecords(
  inputs: readonly QuestionRecordInput[],
  featureConfig?: FeatureConfig,
  correctness?: readonly boolean[],
  evidenceBound?: EvidenceBoundOptions,
): QuestionRecord[] {
  if (correctness !== undefined && correctness.length !== inputs.length) {
    throw new Error(
      `correctness vector length ${correctness.length} is not ${inputs.length}, the number of question records`,
    );
  }
  if (evidenceBound !== undefined) requireValidBound(evidenceBound);

  const seen = new Set<string>();
  const records: QuestionRecord[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]!;
    if (seen.has(input.questionId)) {
      throw new Error(`duplicate question id in per-question records: ${input.questionId}`);
    }
    seen.add(input.questionId);

    records.push({
      questionId: input.questionId,
      question: input.question,
      capability: input.capability,
      // Written only when the producer knew it: an absent date is a producer that does not
      // report one, and a substituted date would be this layer inventing a term of the
      // window the reader is being asked to price.
      ...(input.questionDate === undefined ? {} : { questionDate: input.questionDate }),
      ...(input.groundTruth === undefined ? {} : { groundTruth: input.groundTruth }),
      ...(input.answer === undefined ? {} : { answer: input.answer }),
      ...(input.rawOutput === undefined ? {} : { rawOutput: input.rawOutput }),
      correct: correctness === undefined ? input.correct : correctness[i]!,
      grounded: input.grounded,
      turns: toTurns(input.retrieved, evidenceBound),
      // The offer, from the input and never from `retrieved` -- see
      // `QuestionRecordInput.admitted` for why the fallback would be invisible. Omitted
      // when unknown, because a reader must be able to tell "not measured" from
      // "measured as nothing", and the two fields are written together or not at all.
      ...(input.admitted === null
        ? {}
        : { evidenceTurns: input.admitted.turns, evidenceChars: input.admitted.chars }),
      // Both new fields follow the omission rule the pair above states: `null` is the producer saying "this
      // system cannot report it", which is not a value and must not reach the artifact as a placeholder. An
      // absent `route` is therefore "nobody said", distinct from `'flat'`; an absent `roleCensus` is "no
      // classifier was injected", distinct from a window in which every turn was unclassifiable.
      ...(input.route === null ? {} : { route: input.route }),
      ...(input.roleCensus === null ? {} : { roleCensus: input.roleCensus }),
      // Same omission rule. `null` is "nothing to say about a retrieval", which must not reach the artifact
      // as a row of zeros: `pool: 0` is a search that ran and found nothing, and writing it for a system that
      // reported no census would turn an absence into that finding.
      ...(input.searchCensus === null ? {} : { searchCensus: input.searchCensus }),
      // Same omission rule, and the absence carries a second meaning the two fields above do not have: a
      // prompt no form decided is a prompt whose only shortening was arithmetic, so `null` here says "no
      // rendering form chose this turn" rather than "nobody looked".
      ...(input.turnWindowCensus === null ? {} : { turnWindowCensus: input.turnWindowCensus }),
      // `null` is the caller saying "this system cannot report it", which is not a
      // prompt that carried nothing -- so it is omitted rather than written.
      ...(input.promptChars === undefined || input.promptChars === null
        ? {}
        : { promptChars: input.promptChars }),
      // The same omission rule as `promptChars`, and the same reason: an absent length is a system
      // that reports no prompt, not a prompt that carried no characters.
      ...(input.deliveredPromptChars === undefined || input.deliveredPromptChars === null
        ? {}
        : { deliveredPromptChars: input.deliveredPromptChars }),
      // One rule for both absences, for the reason `promptChars` gives: a system that
      // cannot report a prompt has not reported an empty one, and a digest of the empty
      // string would be exactly the fabricated value this field exists to avoid.
      ...(input.promptDigest === undefined || input.promptDigest === null
        ? {}
        : { promptDigest: input.promptDigest }),
      // Same rule, same reason: a question whose prompt was never measured across passes is not a
      // question that sent one prompt on every pass.
      ...(input.promptVariants === undefined || input.promptVariants === null
        ? {}
        : { promptVariants: input.promptVariants }),
      ...(input.goldOverlap === null ? {} : { goldOverlap: input.goldOverlap }),
      // Absent when the producer measured nothing, which is the one state that means "no
      // ranking was consulted". An empty window is not it: that is a measured zero-turn
      // window and it round-trips as an object.
      ...(input.windowComposition === null ? {} : { windowComposition: input.windowComposition }),
      // Written together or not at all, and only when the producer traced: a zero here would be a
      // statement about the mechanism rather than about the instrument.
      ...(input.recoveryConsultations === undefined
        ? {}
        : {
            recoveryConsultations: input.recoveryConsultations,
            recoveryAnswers: input.recoveryAnswers ?? 0,
          }),
      // The audit pair, on the same rule: changes without consultations is not a state the product can
      // produce, so a producer that supplies one and not the other is a producer whose delta was taken wrong.
      ...(input.auditConsultations === undefined
        ? {}
        : {
            auditConsultations: input.auditConsultations,
            auditChanges: input.auditChanges ?? 0,
          }),
      // The supersession pair, on the same rule, and with the same refusal about half a pair: the product
      // increments `attempted` on every consultation and `replaced` on every substitution, so a producer
      // that supplies one without the other has taken its delta against the wrong object.
      ...(input.supersessionConsultations === undefined
        ? {}
        : {
            supersessionConsultations: input.supersessionConsultations,
            supersessionReplacements: input.supersessionReplacements ?? 0,
            // Omitted when empty rather than written as `{}`: a question the pass consulted and refused
            // nothing on carries no reasons, and an empty object would be a value a reader has to
            // distinguish from an absent field for no gain.
            ...(input.supersessionRefusals === undefined ||
            Object.keys(input.supersessionRefusals).length === 0
              ? {}
              : { supersessionRefusals: input.supersessionRefusals }),
            // The substitutions themselves, on the same rule as the refusals: absent when there were none,
            // because `supersessionReplacements` already states the count and an empty list would be a value
            // a reader has to tell apart from a producer that predates the field.
            ...(input.supersessionRewrites === undefined || input.supersessionRewrites.length === 0
              ? {}
              : { supersessionRewrites: input.supersessionRewrites }),
          }),
      // The authorization quartet on the same rule as the pairs above: `specEvaluations` is the field that
      // says this mechanism acted on the question, and the other three are given zero defaults rather than
      // demanded, because a producer that incremented no verdict has a zero and not a missing value.
      ...(input.specEvaluations === undefined
        ? {}
        : {
            specEvaluations: input.specEvaluations,
            specAuthorizations: input.specAuthorizations ?? 0,
            specSelected: input.specSelected ?? 0,
            specSupportHits: input.specSupportHits ?? 0,
          }),
      ...(featureConfig === undefined ? {} : { featureConfig }),
    });
  }
  return records;
}

/**
 * The one implementation of the gold-coverage measurement.
 *
 * ## Why it is a function and not two lines in each producer
 *
 * Two producers measure it -- the memory arm from its captured context, and
 * `buildRecordsFromDataset` from a trace -- and a third forwards the result. A
 * measurement written twice is a measurement that can differ between producers, and
 * the difference would be invisible: both would report a coverage figure and a reader
 * comparing runs would be comparing two definitions.
 *
 * ## Why the comparison is membership and not a substring search
 *
 * `goldTurns` and `retrieved` are both produced by `turnText`, so a gold turn is
 * either the whole of one carried unit or it is not present at all. That makes this a
 * membership test between two applications of one renderer rather than a
 * natural-language match, and the distinction is what `§13.18.2` cost: a substring
 * search on the answer text matched `3. **Humidity:**` for a gold of `3`.
 *
 * ## Why the list makes this exact rather than padded, since §13.16.6
 *
 * It searched `'\n' + retrieved + '\n'` for `'\n' + turn + '\n'` until §13.16.6, so
 * that a gold which is a prefix of another turn -- `[d] user: I went` inside
 * `[d] user: I went to Lisbon` -- was not reported as covered. The padding was a
 * workaround for having destroyed the boundary in the first place: it reconstructed
 * the test "this text is one of the carried units" from a joined string. With the
 * units in hand the test is that statement itself, and the workaround -- and the
 * single-separator assumption it rests on -- is gone.
 *
 * ## Why `carried` is now accompanied by the flags it counts
 *
 * `carried` answers "how many" and the strata this campaign built on it needed "which" (§13.253).
 * A gold turn's rank is not its delivery: `rank >= turns` happens for 48 delivered gold turns on
 * `41860773768` because the window is not a prefix of the ranking, and `rank < 0` happens for
 * delivered golds that the room bought past the scored pool. `goldDelivered` is the measurement
 * the class `carried` could only summarise, and `carried` is recomputed from the same predicate
 * rather than beside it, so the two cannot disagree.
 *
 * ## Why `null` rather than a zero object
 *
 * `[]` and an absent annotation both mean "there is nothing to measure", and a
 * `{carried: 0, total: 0}` would render them as a measured miss -- the collapse
 * `§13.11.2` forbids. `null` is what reaches the record as an absent `goldOverlap`.
 */
export function goldOverlapOf(
  retrieved: RetrievedTurns,
  goldTurns: readonly string[] | undefined,
  /**
   * The gold turns the ranking offered, **best first**, or `undefined` when no ranking was
   * consulted.
   *
   * The order is now load-bearing: `pool` counts it and `goldRanks` records each gold turn's
   * position in it. A caller that passes an unordered set produces a `pool` that is right and
   * a `goldRanks` that is arbitrary, which the index's `rankedCandidatesFor` exists to make
   * impossible.
   *
   * A `readonly string[]` rather than a predicate over one, because the caller already
   * holds the index's candidates and a predicate here would invite a second definition of
   * membership beside this one. `GoldOverlap.pool` documents the partition the three
   * counts make and why an absent pool is absent rather than zero.
   */
  poolGold?: readonly string[] | undefined,
): GoldOverlap | null {
  if (goldTurns === undefined || goldTurns.length === 0) return null;
  // Membership on the carried units themselves. The test is "this gold text is one of
  // the units the reader received", which is the question `§13.11.5` asks, and it is
  // asked of the list rather than reconstructed by padding a joined string. The same
  // class of defect as `§13.18.2`'s answer-text search, and it cannot recur here: a
  // bare substring search is not expressible against a list of units.
  const carried = goldTurns.filter((gold) => retrieved.includes(gold)).length;
  const ranks =
    poolGold === undefined ? undefined : goldTurns.map((gold) => poolGold.indexOf(gold));
  return {
    carried,
    total: goldTurns.length,
    // The text of every gold turn, delivered or not. Without it the restore counterfactual of
    // §13.267 has nothing to reinstate: `turns` holds what the reader was shown, and a gold turn
    // the budget cut leaves with the budget.
    goldTurns: [...goldTurns],
    // Per-gold delivery, so "which gold is missing" is readable and not inferred from a rank.
    // `carried` above is this same predicate counted, which is the redundancy the tests assert.
    goldDelivered: goldTurns.map((gold) => retrieved.includes(gold)),
    // Spread rather than assigned `undefined`, so a caller that consulted no ranking
    // gets the two-field object it got before this parameter existed -- byte-identical in
    // JSON, which is what keeps every archived artifact's meaning unchanged.
    ...(ranks === undefined
      ? {}
      : {
          pool: ranks.filter((rank) => rank >= 0).length,
          // `indexOf` returns -1 for a gold turn the ranking did not surface, which is
          // exactly the encoding `goldRanks` documents: the array is the curve.
          goldRanks: ranks,
        }),
  };
}

/**
 * What the window was made of, and why the gold account cannot answer it.
 *
 * `goldOverlap` says where the **gold** went: carried, cut, or never surfaced. That
 * account is conditioned on the handful of turns the dataset annotated, and on a
 * question whose annotation names one turn it says nothing about the other two
 * hundred the reader also read.
 *
 * This says where the **room** went. Two facts follow that the gold account cannot
 * express:
 *
 * 1. **How many characters were spent on turns the ranking never scored.** The index
 *    answers `UNSCORED_RELEVANCE` -- a floor below every cosine -- for a turn it was
 *    never asked about, and `selectByRelevance` sorts descending, so those turns sit
 *    after every scored one and are admitted only by leftover room. That makes "the
 *    room overflowed past the pool" a measured event rather than an inference. The
 *    `--pool` table reports the same overflow for *gold* turns only (`beyond the
 *    pool`: 53 at 48,000), and 53 is not a statement about the other six thousand.
 * 2. **Whether a better order could have changed what the reader read.** A window that
 *    is 80% unscored by characters is not one a re-rank can improve -- the turns a
 *    re-rank would promote are not the turns it is spending on. A window that is
 *    entirely scored is one where a wider pool, not a better order, is the lever.
 *
 * ## Why the characters are the turn texts and not the rendered prompt
 *
 * This is `sum(turn.length)`, not the length of the string the model received. The
 * prompt carries per-turn decoration (an index, a role prefix, a cut marker) and the
 * session note, so the denominator of `maxPromptChars` is larger than this total. The
 * number is for comparing one window against another, which the decoration would add
 * noise to; it is not a share of the budget, and `Chars` rather than `Budget` is the
 * field's whole claim. `evidenceChars` remains the rendered figure.
 */
export type WindowComposition = {
  /** Delivered turns -- every turn the reader was shown. */
  readonly turns: number;
  /** Of those, how many the ranking offered a score for. */
  readonly offered: number;
  /** Characters spent on turns the ranking offered. */
  readonly offeredChars: number;
  /** Characters spent on turns the ranking never scored. */
  readonly unscoredChars: number;
};

/**
 * The one implementation of the window-composition measurement.
 *
 * `null` when no ranking was consulted, for the reason `goldOverlapOf` returns `null`
 * when the dataset named no gold: `relevanceSignal: none` is a run where nothing scored
 * the turns, so a composition object would report `offered: 0` with a full
 * `unscoredChars` -- a measurement of a signal that failed, where the truth is that no
 * signal existed. The two must not render the same.
 *
 * An **empty** array is not that case. A caller holding an index that answered this
 * question with no candidates has a ranking that fired and found nothing, which is a
 * finding; reporting it as `null` would send a reader looking for a missing signal.
 *
 * Membership is `includes` against the pool rather than a `Set` built here: the pool is
 * 256 entries and the delivery a few hundred, so a set would cost more than it saves,
 * and one structure is what keeps the two columns from disagreeing (`§12.7`).
 *
 * `offered + (turns - offered)` is the split by count and
 * `offeredChars + unscoredChars` by characters, and the second is the whole of the
 * first -- a turn is in exactly one column. `window-composition.test.ts` asserts that
 * identity on every fixture, so a third column cannot be added as a silent partition.
 */
export function windowCompositionOf(
  retrieved: RetrievedTurns,
  pool: readonly string[] | undefined,
): WindowComposition | null {
  if (pool === undefined) return null;
  let offered = 0;
  let offeredChars = 0;
  let unscoredChars = 0;
  for (const turn of retrieved) {
    if (pool.includes(turn)) {
      offered += 1;
      offeredChars += turn.length;
    } else {
      unscoredChars += turn.length;
    }
  }
  return { turns: retrieved.length, offered, offeredChars, unscoredChars };
}

/**
 * What a bound did to a record set, or `null` when it did nothing.
 *
 * ## Why this is derived rather than tallied during construction
 *
 * A caller that incremented counters while building would hold a second source
 * for what the records already say, and the two could disagree -- `§12.7`'s
 * shape, where a value is reported one way and stored another. Deriving it from
 * the records means a report's reduction manifest and its records cannot
 * contradict each other, and it lets the manifest be computed after the fact by
 * a reader that was handed only the artifact.
 *
 * `null` rather than a zero-valued object, because "no bound was applied" and "a
 * bound was applied and dropped nothing" are different facts about a run, and a
 * manifest that renders them identically would make a decorative bound look like
 * a working one. `§13.12.5` predicts the reducible set is non-empty; this is what
 * makes that prediction falsifiable.
 */
export function evidenceReductionOf(records: readonly QuestionRecord[]): EvidenceReduction | null {
  // The marker is the signal, and since §13.16 it is the ONLY signal: the comparison
  // this used to make -- `turns.length !== evidenceTurns` -- stopped meaning "the
  // bound bit" the moment `evidenceTurns` became the offer, and would have fired on
  // every record of every run, reporting a bound that never engaged.
  const reduced = records.filter((record) => markerCounts(record.turns.at(-1)) !== null);
  if (reduced.length === 0) return null;

  let turnsCarried = 0;
  let turnsMeasured = 0;
  let charsMeasured = 0;
  let droppedTurns = 0;
  for (const record of records) {
    const marker = markerCounts(record.turns.at(-1));
    // Real turns only, so `turnsCarried` does not count the disclosure as evidence.
    turnsCarried += marker === null ? record.turns.length : record.turns.length - 1;
    if (marker !== null) {
      droppedTurns += marker.dropped;
      // The pre-bound size lives in the marker and nowhere else once `evidenceTurns`
      // is the offer, so it is read from the one writer of that format.
      turnsMeasured += marker.total;
    } else {
      turnsMeasured += record.turns.length;
    }
    // Summed over the records that can report it. A system with no accessor
    // contributes nothing measurable rather than a zero that would be read as an offer
    // of no characters -- and on this arm every record has it, so the sum IS the offer.
    // The bound's own effect is reported by `droppedTurns`, which comes from the markers
    // and therefore does not depend on this field at all.
    charsMeasured += record.evidenceChars ?? 0;
  }
  return {
    reducedQuestionIds: reduced.map((record) => record.questionId),
    turnsCarried,
    turnsMeasured,
    charsMeasured,
    droppedTurns,
    maxTurnsPerRecord: Math.max(...reduced.map((record) => record.turns.length - 1)),
  };
}

/**
 * The per-question correctness vector of a record set, in record order.
 *
 * Derived from the records rather than kept as a second array. Two arrays that
 * must agree are two arrays that can disagree, and the disagreement would be
 * invisible until a comparison reported a flip that never happened.
 */
export function correctnessVector(records: readonly QuestionRecord[]): boolean[] {
  return records.map((record) => record.correct);
}

/**
 * One repetition's correctness vector as text: `'1'` correct, `'0'` not, in input order.
 *
 * The artifact already publishes `featureCorrect` for the **first** repetition and a
 * `{min, avg, max}` per capability over the rest. Those three numbers are a summary of counts: they
 * cannot name a question, cannot be recomputed for a population smaller than a capability, and
 * cannot distinguish one question flapping four times from four questions flapping once each.
 *
 * A character per question rather than a bitmask, because the readers are `tools/*.mjs` scripts and
 * the artifact is already 51 MB: a bitmask makes every reader a bit-twiddler, and an off-by-one in
 * one of them would report a different run from the same file with nothing to compare against. The
 * cost is four characters per question per repetition -- 2 kB for the 500-question roster.
 */
export function correctnessMask(vector: readonly boolean[]): string {
  return vector.map((correct) => (correct ? '1' : '0')).join('');
}

/**
 * The reverse of the record construction: the offer a record holds, or `null`.
 *
 * ## Why this is exported and shared
 *
 * Every reader that round-trips an artifact back through `buildQuestionRecords` --
 * the reducer, and both `tools/*.mjs` readers -- needs it, and each of them would
 * otherwise hand-roll the same two-field reconstruction. Three hand-rolled copies of
 * one mapping is three places for it to drift, and the drift would be invisible: a
 * reader that reconstructed the offer differently from the writer would report a
 * different run from the same file.
 *
 * Typed on the two fields rather than on `QuestionRecord` so a reader holding a parsed
 * artifact -- which is not yet a record -- can call it, which is exactly the situation
 * `tools/read-b7-criterion.mjs` is in.
 *
 * `null` when either field is absent: the two are written together or not at all, and
 * a record that reports only one of them is a record this function refuses to
 * half-read.
 */
export function admittedFromRecord(record: {
  readonly evidenceTurns?: number | undefined;
  readonly evidenceChars?: number | undefined;
}): AdmittedEvidence | null {
  if (record.evidenceTurns === undefined || record.evidenceChars === undefined) return null;
  return { turns: record.evidenceTurns, chars: record.evidenceChars };
}

/**
 * The offer, for a producer whose `retrieved` is the offer.
 *
 * Correct only where no budget sits between admission and the record -- a trace read
 * back from disk, or a fixture. The arm must NOT use this: its `retrieved` is the
 * delivery, and counting the delivery as the offer is precisely the defect run
 * `38142407062` exposed. Naming it for the situation rather than for the arithmetic
 * is what keeps that distinction visible at each call site.
 */
function admittedFrom(units: RetrievedTurns): AdmittedEvidence {
  let chars = 0;
  for (const unit of units) chars += unit.length;
  return {
    // Counted the way `toTurns` counts the delivery, so the offer and the delivery
    // are on one unit -- which, for THIS producer, is the line. See `unitsOfTrace`.
    turns: toTurns(units).length,
    // The size the joined form would have had: the units plus the separators between
    // them. Computed rather than joined, because joining builds the whole string.
    chars: chars + Math.max(0, units.length - 1),
  };
}

/**
 * The units of a trace's rendered context, which are **lines**.
 *
 * ## Why this producer's unit is not the turn, stated where it is needed
 *
 * `DecisionTrace.retrieved` is a **rendered string**: `retrieveTurns` composes it from
 * `expandContextWindowBounded`/`BySession`, whose contract is text, and hands the same
 * text to the answer prompt's builder. `respondWith` already records what follows from
 * that -- "`retrieved` has already been through session completion and truncation, so a
 * newline in it is not a turn boundary" -- and it is the reason that method takes an
 * optional `turns` argument for the one reader that needs real units.
 *
 * So this producer cannot report turns and does not pretend to: its units are the lines
 * of the rendered context, which is the unit the records of this product have always
 * carried. Repairing it means giving the trace its own turn list, which reaches
 * `retrieveTurns`' two prompt consumers rather than this arm's capture -- a separate
 * change, registered rather than folded in here.
 *
 * Split rather than wrapped in a one-element list, because a single unit cannot be
 * clustered and `computeTargetCohort` would then classify every question `unseparable`
 * -- a silent regression in the B7 criterion rather than in a count.
 */
function unitsOfTrace(trace: RecordableTrace | undefined): RetrievedTurns {
  return trace?.retrieved === undefined ? [] : trace.retrieved.split('\n');
}

/** The question ids of a record set, in record order, for vector comparison. */
export function recordIds(records: readonly QuestionRecord[]): string[] {
  return records.map((record) => record.questionId);
}

/**
 * What an evidence bound did to a record set.
 *
 * Present only when something was actually dropped -- see
 * {@link evidenceReductionOf} for why absence is `null` rather than zeros.
 */
export type EvidenceReduction = {
  /** Ids of the records whose `turns` ends with a reduction marker. */
  readonly reducedQuestionIds: readonly string[];
  /** The number of turns actually carried across all records, after the bound. */
  readonly turnsCarried: number;
  /**
   * The number of turns measured across all records, before the bound.
   *
   * The bound's own pre-image, read from the markers. It is **not**
   * `sum(evidenceTurns)`, which is the offer: a record can be bounded without the
   * budget touching it and budgeted without the bound noticing, and the two numbers
   * answer different questions.
   */
  readonly turnsMeasured: number;
  /**
   * The characters of evidence **offered** across all records.
   *
   * The offer and not the bound's pre-image, because the bound does not report
   * characters: a marker names turns. Stated here rather than left to a reader to
   * infer, since the field sits beside a turn count that is on the other axis.
   */
  readonly charsMeasured: number;
  /**
   * The real turns the bound dropped across all records.
   *
   * Reported directly rather than left as `turnsMeasured - turnsCarried`, which is
   * what it used to be and which stopped being true when `turnsMeasured` became the
   * bound's pre-image and `turnsCarried` stopped counting the markers.
   */
  readonly droppedTurns: number;
  /** The largest number of real turns any reduced record carries. */
  readonly maxTurnsPerRecord: number;
};

/**
 * The minimum a question must expose for a record to be built from it.
 *
 * Stated structurally rather than importing `Question`, so this module does not
 * depend on the dataset type: the same builder serves LongMemEval instances and
 * synthetic datasets, and a caller that has only a question id and a gold is not
 * forced to fabricate the rest.
 */
export type RecordableQuestion = {
  readonly id: string;
  readonly question: string;
  readonly capability: string;
  /** `null` is the dataset's "no answer" gold, a real value and not an absence. */
  readonly expected: string | null;
  /**
   * The dataset's gold turns, when it names them. Optional because most datasets do
   * not, and absent then -- which is what makes `goldOverlap` absent rather than
   * zero on those datasets.
   */
  readonly goldTurns?: readonly string[] | undefined;
};

/**
 * What one question's decision trace contributes to its record.
 *
 * A structural subset of `DecisionTrace` on purpose. `question-record.ts` must
 * not import `natural-language-memory.ts`: that module is a system
 * implementation, this one is artefact assembly, and depending on it would make
 * the record shape track the one system that currently produces traces.
 */
export type RecordableTrace = {
  readonly question: string;
  /** Context injected into the LLM; empty or absent when the reader abstained. */
  readonly retrieved?: string | undefined;
  readonly answer?: string | number | null | undefined;
  /** Read by the caller's groundedness classifier, not by this module. */
  readonly llmRaw?: string | undefined;
};

/**
 * Assemble per-question records from a dataset, a trace stream and a scorer.
 *
 * The join is by **question text**, which is what `DecisionTrace` carries. Two
 * questions with identical text therefore share a trace, and that is a real
 * limitation rather than an oversight: the alternative is to reconstruct the
 * trace-to-question mapping from call ORDER, which is invisible to this function
 * and silently wrong if any path short-circuits. Text is at least falsifiable --
 * a dataset with a repeated question produces records that obviously share a
 * trace, where an order-based join produces records that look fine and are not.
 *
 * `grounded` is supplied by the caller as a predicate rather than inferred here.
 * Groundedness is a property of the failure classifier, not of the record, and
 * an inlined guess would become a second implementation of it that a dataset
 * change could not break.
 */
export function buildRecordsFromDataset(
  questions: readonly RecordableQuestion[],
  traces: readonly RecordableTrace[],
  correctness: readonly boolean[],
  isGrounded: (input: {
    question: RecordableQuestion;
    trace: RecordableTrace | undefined;
  }) => boolean,
  featureConfig?: FeatureConfig,
): QuestionRecord[] {
  if (correctness.length !== questions.length) {
    throw new Error(
      `correctness vector length ${correctness.length} is not ${questions.length}, the number of questions`,
    );
  }

  // Last trace wins, matching the consumer in `bench/run.ts`, which scans the
  // trace list in reverse. A system may emit more than one trace for a question
  // -- the abstention retry re-queries -- and the LAST one describes the answer
  // that was actually scored.
  const traceByQuestion = new Map<string, RecordableTrace>();
  for (const trace of traces) {
    traceByQuestion.set(trace.question, trace);
  }

  return buildQuestionRecords(
    questions.map((question, i) => {
      const trace = traceByQuestion.get(question.question);
      const units = unitsOfTrace(trace);
      return {
        questionId: question.id,
        question: question.question,
        capability: question.capability,
        groundTruth: question.expected,
        // `answer` is taken from the trace when a trace exists, and left absent
        // when none does. It is NOT defaulted to `null`: `null` means the reader
        // abstained, which is a finding, and a missing trace means nobody
        // recorded what happened, which is a gap. The criterion has a branch for
        // the first and none for the second.
        ...(trace === undefined ? {} : { answer: trace.answer ?? null }),
        correct: correctness[i]!,
        grounded: isGrounded({ question, trace }),
        retrieved: units,
        // This producer reads a trace, and a trace has no budget: what the reader
        // received IS what admission produced. So the offer is counted from the same
        // units, rather than defaulted to zero -- a zero here would report a system
        // that admitted nothing while the record carried evidence.
        admitted: admittedFrom(units),
        // Absent, and absent by necessity rather than by omission since §13.16.6.
        //
        // The gold measurement asks whether a **gold turn** is one of the units the
        // reader received, and this producer's units are lines of a rendered context --
        // so the question it would answer is not the question being asked. It used to be
        // answerable here, by searching the rendered string for the gold text between two
        // newlines, and that search was correct precisely because the gold turn was
        // compared against the whole rendered context rather than against its lines.
        // With the units in hand there is no such haystack, and a line-unit membership
        // test would report a covered gold as uncovered whenever the turn spans a line.
        //
        // A wrong number is worse than an absent one -- that is `§13.11.2`'s rule -- so
        // this reports nothing rather than a measured-looking zero. Both readers of this
        // product (`read-b7-criterion.mjs`, `quantify-endpoint-noise.mjs`) forward the
        // field and neither decides anything with it; the B7 criterion clusters over
        // `turns`. Restoring it means giving the trace the turn list `respondWith`
        // already receives, which is registered separately.
        goldOverlap: null,
        // `null` for the same reason: this product carries what the reader was shown, and
        // its `retrieved` is rebuilt from units rather than kept as the delivered list, so
        // a membership count against the pool would be a number about the rebuild.
        windowComposition: null,
        // `null` because a `DecisionTrace` carries neither: it records the refusals, the latency and the
        // rendered context, and it is the reference pipeline's product rather than this arm's. Defaulting a
        // route here would invent one -- and an audit reading it would check a per-route option against a
        // path nothing observed, which is the failure this field exists to end.
        route: null,
        roleCensus: null,
        // `null` for the same reason one field up, and with a sharper edge: a `DecisionTrace` records the
        // rendered context and no retrieval, so a census here would describe a search this producer never
        // watched. `pool: 0` would be a claim that a search found nothing.
        searchCensus: null,
        // `null` because a `DecisionTrace` carries no census: the cap is the memory arm's instrument, and a
        // trace records the rendered text after whichever builder produced it. Reporting `{cut: 0, whole: 0}`
        // here would state a window of no turns rather than a producer that did not look.
        turnWindowCensus: null,
      };
    }),
    featureConfig,
  );
}
