/**
 * LLM-based answer-equivalence judge. Exact string matching fails for natural
 * language answers ("May 2023" vs "2023-05"), so LongMemEval-style benchmarks
 * grade with a judge LLM instead. The judge is deterministic (temperature 0) and
 * its verdicts are cached by prompt, since the same (question, predicted,
 * expected) triple recurs across ablation runs and systems.
 

 *
 * ## Module-private exports
 *
 * Some declarations below are deliberately not exported. They are used only inside
 * this file, appear in no package barrel, and are referenced by no test or tool —
 * so `export` would advertise a consumer that does not exist. The `export-census`
 * tool reports them as `referenced-locally`, and
 * `packages/cortex-eval/src/__tests__/export-surface.test.ts` pins the set from both
 * sides. Restoring an `export` is a deliberate act: add it when a real caller
 * appears, not in advance of one.
*/
import type { LLM } from '@agentix-e/cortex-core';

export type AnswerJudge = (
  question: string,
  predicted: string,
  expected: string,
  /**
   * Optional judge template selector. Callers that omit it get the default
   * template, preserving the previous behaviour for any existing caller.
   */
  questionType?: JudgeQuestionType,
) => Promise<boolean>;

/**
 * Verdicts are cached per *judge LLM*, not per prompt alone. A prompt-only cache
 * silently makes the second judge of a re-grade a memoised copy of the first: the
 * model named by `CORTEX_JUDGE_MODEL` never gets called, and a judge-sensitivity
 * reading reports a difference that was never measured. A `WeakMap` keys each
 * verdict table by the LLM instance, so reuse survives within one judge (the
 * repeated (question, prediction, gold) triples across ablation runs) while two
 * judges bound to different LLMs cannot read each other's verdicts. The value is
 * held weakly so a discarded judge does not pin its model in memory.
 */
let judgeCache = new WeakMap<object, Map<string, boolean>>();

/**
 * Clear the shared judge-verdict cache.
 *
 * Only tests call this today. The comment here previously read "used by tests and
 * long-running processes", which named a production consumer that does not exist —
 * the same claim-shape that `docs/AUDIT-UNREFERENCED-CLASSES.md` §3 removes from
 * `temporal.ts`, though the consequence here is smaller: the function is correctly
 * factored (a process that grades many runs in one lifetime genuinely wants it) and
 * the sentence was a prediction rather than a description of a deleted caller. It is
 * corrected because an unverified consumer claim is what made the other two survive.
 */
export function clearJudgeCache(): void {
  // Rebind rather than mutate: every judge closure reads `judgeCache` through the
  // module binding at call time, so a fresh WeakMap clears all LLM-scoped tables
  // without walking (a WeakMap cannot be enumerated).
  judgeCache = new WeakMap<object, Map<string, boolean>>();
}

/**
 * Which official grading template a question is judged under.
 *
 * The published LongMemEval protocol (`evaluate_qa.py`, Wu et al. 2025) does not
 * grade every question with one prompt: it dispatches by question type, and the
 * templates differ in ways that change individual verdicts. Grading everything
 * with a single "is the prediction semantically equivalent to the gold" question
 * is strictly harsher than the published protocol, so accuracy measured that way
 * is not comparable to published LongMemEval numbers.
 */
type JudgeQuestionType = 'default' | 'temporal-reasoning' | 'knowledge-update' | 'abstention';

/**
 * Map a dataset `question_type` onto the grading template the official protocol
 * uses for it.
 *
 * `single-session-assistant` shares the default template; `temporal-reasoning`
 * and `knowledge-update` get their own; everything multi-session or preference
 * falls back to the default. A question whose id marks it as abstention is
 * graded by the abstention template regardless of its nominal type, because the
 * dataset appends `_abs` to questions sampled from any category.
 */
export function toJudgeQuestionType(
  datasetQuestionType: string,
  isAbstention: boolean = false,
): JudgeQuestionType {
  if (isAbstention || datasetQuestionType.endsWith('_abs')) {
    return 'abstention';
  }
  if (datasetQuestionType === 'temporal-reasoning') {
    return 'temporal-reasoning';
  }
  if (datasetQuestionType === 'knowledge-update') {
    return 'knowledge-update';
  }
  return 'default';
}

/**
 * The official default template, used for single-session and multi-session
 * questions. It credits a response that CONTAINS the gold answer and one that
 * carries all the intermediate steps, while still rejecting a strict subset —
 * the tension is deliberate in the published prompt and is preserved here.
 */
function defaultTemplate(question: string, predicted: string, expected: string): string {
  return [
    'I will give you a question, a correct answer, and a response from a model.',
    'Please answer yes if the response contains the correct answer. Otherwise, answer no.',
    'If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes.',
    'If the response only contains a subset of the information required by the answer, answer no.',
    '',
    `Question: ${question}`,
    `Correct Answer: ${expected}`,
    `Model Response: ${predicted}`,
    '',
    'Is the model response correct? Answer yes or no only.',
  ].join('\n');
}

/**
 * The official temporal template: the default criteria plus an explicit
 * off-by-one tolerance for day/week/month counts. LongMemEval contains several
 * questions whose gold admits two adjacent day counts, so grading them for exact
 * equivalence rejects answers the dataset itself sanctions.
 */
function temporalTemplate(question: string, predicted: string, expected: string): string {
  return [
    'I will give you a question, a correct answer, and a response from a model.',
    'Please answer yes if the response contains the correct answer. Otherwise, answer no.',
    'If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes.',
    'If the response only contains a subset of the information required by the answer, answer no.',
    'In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model response is still correct.',
    '',
    `Question: ${question}`,
    `Correct Answer: ${expected}`,
    `Model Response: ${predicted}`,
    '',
    'Is the model response correct? Answer yes or no only.',
  ].join('\n');
}

/**
 * The official knowledge-update template: the default criteria with the subset
 * clause replaced, so a response that states the updated answer alongside
 * superseded information is still correct. Within a long conversation a user
 * revises facts, and the older value is legitimately in the retrieved context.
 */
function knowledgeUpdateTemplate(question: string, predicted: string, expected: string): string {
  return [
    'I will give you a question, a correct answer, and a response from a model.',
    'Please answer yes if the response contains the correct answer. Otherwise, answer no.',
    'If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.',
    '',
    `Question: ${question}`,
    `Correct Answer: ${expected}`,
    `Model Response: ${predicted}`,
    '',
    'Is the model response correct? Answer yes or no only.',
  ].join('\n');
}

/**
 * The official abstention template: grade whether the model recognised that the
 * question cannot be answered, against an explanation of why, rather than
 * against a gold answer. The expected value holds that explanation, so it is
 * presented as one; asking whether a null answer is "semantically equivalent" to
 * a sentence answers a different question and happens to agree only because the
 * parser reads a bare abstention token.
 */
function abstentionTemplate(question: string, predicted: string, expected: string): string {
  return [
    'I will give you an unanswerable question, an explanation, and a response from a model.',
    'Please answer yes if the model correctly identifies the question as unanswerable.',
    'The model could say that the information is incomplete, or some other information is given but the asked information is not.',
    '',
    `Question: ${question}`,
    `Explanation: ${expected}`,
    `Model Response: ${predicted}`,
    '',
    'Does the model correctly identify the question as unanswerable? Answer yes or no only.',
  ].join('\n');
}

/**
 * Build the judge prompt for a single answer-equivalence decision under the
 * official LongMemEval protocol for the given question type.
 */
export function buildJudgePrompt(
  question: string,
  predicted: string,
  expected: string,
  type: JudgeQuestionType = 'default',
): string {
  switch (type) {
    case 'temporal-reasoning':
      return temporalTemplate(question, predicted, expected);
    case 'knowledge-update':
      return knowledgeUpdateTemplate(question, predicted, expected);
    case 'abstention':
      return abstentionTemplate(question, predicted, expected);
    case 'default':
      return defaultTemplate(question, predicted, expected);
  }
}

/**
 * The verdict, and whether the reply was in a form this parser reads at all.
 *
 * ## Why `false` needed a second field beside it
 *
 * `parseJudgeResponse` returns `false` for an unrecognised reply, and for a *verdict* that is the
 * right default: a judge that did not say yes has not established equivalence, and scoring it as a
 * yes would inflate every accuracy in the campaign. For an *instrument reading* it is the wrong
 * default, and the failure is silent. A judge from a vendor whose chat template wraps its answer in
 * markdown -- `**Yes**, the response matches.` -- is rejected by `startsWith('YES')` on every single
 * question, so a re-grade under that judge reports an arm score of zero and a judge gap the size of
 * the whole judge channel. Nothing in the reading would distinguish that from "the judge is very
 * strict", which is a claim about models rather than about a parser.
 *
 * So the recognition is reported rather than folded into the verdict. The verdict is unchanged --
 * every caller of `parseJudgeResponse` sees exactly the boolean it saw before, which is what keeps
 * the archived readings comparable -- and a caller that is about to publish a *difference between
 * judges* can refuse the reading when too many replies were unreadable.
 *
 * ## Why this is not a tolerant parser
 *
 * Substring matching would be the obvious repair and it is wrong here: the abstention template asks
 * "Does the model correctly identify the question as unanswerable?", which contains the word
 * "answerable", and a reply quoting the prompt back would then be read as a verdict. The grammar
 * stays a prefix test; when a real judge writes outside it, the count says so and the grammar is
 * widened deliberately, with the widening measured against replies that were actually recorded.
 */
function parseJudgeVerdict(raw: string): { verdict: boolean; recognised: boolean } {
  const trimmed = raw.trim().toUpperCase();
  if (trimmed.startsWith('YES')) {
    return { verdict: true, recognised: true };
  }
  if (trimmed.startsWith('NO')) {
    return { verdict: false, recognised: true };
  }
  // Tolerate numeric encodings used by some judge models.
  if (trimmed === '1' || trimmed === 'TRUE') {
    return { verdict: true, recognised: true };
  }
  if (trimmed === '0' || trimmed === 'FALSE') {
    return { verdict: false, recognised: true };
  }
  return { verdict: false, recognised: false };
}

/** Parse the judge response into a boolean; defaults to false on ambiguity. */
export function parseJudgeResponse(raw: string): boolean {
  return parseJudgeVerdict(raw).verdict;
}

/**
 * Create a deterministic, cached LLM judge.
 *
 * `onUnrecognised` is called with the raw reply whenever the parser could not read it, and is the
 * only way a caller outside this module can see that distinction -- `AnswerJudge` returns a boolean
 * because that is what a scorer consumes. It fires only on a cache miss: a cached verdict was
 * already counted by the call that produced it, and counting it again on every pass would make the
 * rate a property of how many passes the caller ran.
 */
export function createLlmJudge(
  llm: LLM,
  hooks: { readonly onUnrecognised?: (raw: string) => void } = {},
): AnswerJudge {
  return async (question, predicted, expected, type = 'default') => {
    const prompt = buildJudgePrompt(question, predicted, expected, type);
    const cache = judgeCache.get(llm) ?? new Map<string, boolean>();
    const cached = cache.get(prompt);
    if (cached !== undefined) {
      return cached;
    }
    const raw = await llm.complete(prompt, { temperature: 0 });
    const { verdict, recognised } = parseJudgeVerdict(raw);
    if (!recognised) hooks.onUnrecognised?.(raw);
    cache.set(prompt, verdict);
    judgeCache.set(llm, cache);
    return verdict;
  };
}
