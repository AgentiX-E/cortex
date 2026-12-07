/**
 * Raw model text to `Answer`.
 *
 * `Answer = string | null`, where `null` is an abstention. The distinction that
 * carries every metric: an empty string is an *answer* — a blank, wrong one —
 * and not an abstention. `computeMetrics` scores abstentions separately, so
 * collapsing the two moves accuracy, abstention rate and abstention-aware
 * accuracy at once, in the same direction, without any test failing.
 */
import type { Answer } from '@agentix-e/cortex-core';

/**
 * The single literal naming an abstention.
 *
 * `prompt.ts` injects it and this module reads it. One literal, imported by
 * both, because two literals that must agree is the exact shape of the
 * consolidation-clock defect recorded in `AUDIT-CONSOLIDATION-CLOCK.md`.
 */
export const ABSTAIN_TOKEN = 'INSUFFICIENT_EVIDENCE';

/**
 * The reader of the two-step contract's headings.
 *
 * ## Why the parser owns it rather than the prompt
 *
 * `prompt.ts` imports `ABSTAIN_TOKEN` from here, so a reader imported from
 * `prompt.ts` would close a cycle. The heading is a **reader** rule in any case --
 * the prompt writes "Step 1" because that is how a two-step instruction is written,
 * and this is the pattern that recognises one. That the two agree is pinned by
 * `parse-stepped.test.ts`, which builds a real `enumerated` multi-session prompt,
 * reads its headings out of the prompt text, and drives this parser with a response
 * that echoes them. The guard is the coupling, which is §13.36's rule applied to a
 * pair that cannot share a literal.
 *
 * ## Why a heading and not a length
 *
 * A length rule would rewrite prose answers, and the numbers of every archived run
 * were produced with prose answers intact. A heading rule fires only on a response
 * that writes the contract out: measured at **0 of the 1,000** questions in runs
 * `38595325261` and `38828538851`, and 118 of run `38953157688`'s 121 multi-session
 * questions. So this cannot change a number that has been published, and it repairs
 * the ask that produced the shape it recognises.
 *
 * A **line that opens** with the heading, not a mention anywhere: "I followed Step 1
 * of the method and the answer is 7" is an answer, and splitting on the mention would
 * delete it.
 */
const ENUMERATION_STEP_HEADING = /^\s*step\s*\d+\s*[\u2014:-]/i;

/** `Answer: X` or `Answer - X`, the label shapes models emit unprompted. */
const LABEL_PREFIX = /^[A-Za-z ]{0,20}[:-]\s*/;

/**
 * The terminator a contract names, and the shapes a model writes instead.
 *
 * `Answer:` and `Final answer:`, with a colon or a **spaced** dash. Two narrowings, each forced by a
 * false positive rather than chosen:
 *
 * 1. **Not** `The answer: …`. That is how a prose sentence begins, and since the rule reads the
 *    closing line, accepting it would cut a sentence's subject off its own answer.
 * 2. **Not** an unspaced `-`. The conformance suite's fake reader returns `answer-0`, and a separator
 *    class of `[:\-]` matched the hyphen inside that identifier and answered `0` — a *legitimate*
 *    answer shortened by three characters. `answer-42` is a plausible model output; `Answer - 42` is a
 *    label. The space is the difference, so the pattern requires it.
 *
 * What is left is the label `ask=verbatim`'s migrated contract names, plus the one variant
 * (`Final answer:`) that contract's own `Answer: <final answer>` schema invites.
 */
const CLOSING_ANSWER_LABEL = /^\s*(?:final\s+)?answer(?:\s*:|\s+[-\u2013\u2014])\s*/i;

/**
 * Turn raw output into an `Answer`.
 *
 * Abstention is recognised only where it constitutes a *decision*: the whole
 * response, or the last non-empty line of a chatty response. A token appearing
 * mid-sentence is evidence about wording, not a decision, so
 * `"the user worded it insufficiently"` stays an answer.
 */
export function parseAnswer(raw: string): Answer {
  const trimmed = afterThinkingTrace(raw).trim();

  // An empty completion is an empty answer, not a refusal. Emitting `null` here
  // would let a provider that returned nothing be scored as a correct
  // abstention on every ABS question.
  if (trimmed.length === 0) return '';

  if (isAbstention(trimmed)) return null;

  // The abstention rule is read first and deliberately: 29 of run `38953157688`'s
  // responses write the Step 1 list and then the sentinel, and if the heading rule
  // ran first those 29 would be scored as answers. The decline is a decision about
  // the whole response, so it outranks any reading of the response's parts.
  //
  // §13.248. The heading is applied first and the closing label to its **result**, not to the raw
  // response: a reply that writes the label beside the last step (`Step 2 — Answer: 2`) slices to
  // the literal `Answer: 2`, and `abstention-recovery.ts` records that exact string as the artefact
  // a previous repair had to work around. Composing the two in this order is what makes that
  // string impossible to return.
  const tail = afterLastStepHeading(trimmed) ?? trimmed;
  return stripWrappingQuotes(collapseWhitespaceEdges(afterClosingLabel(tail) ?? tail));
}

/**
 * The marker a reasoning model's transport puts between its trace and its answer.
 *
 * ## Why the parser unwraps this, and why the defect it prevents was invisible until it
 * happened
 *
 * Some OpenAI-compatible providers and proxies deliver a reasoning model's trace **inside**
 * `choices[0].message.content`, closed by this marker, rather than in a separate
 * `reasoning_content` field. `openai-compatible.ts` reads `content` and nothing else -- deliberately,
 * because a field no provider guarantees cannot be the one the parse depends on -- so the marker
 * arrives here as part of the text.
 *
 * Run `46416614554`, question `c18a7dc8`, is the measured case. The model answered by copying its
 * prompt back: the instruction line, 48,440 characters of evidence transcript, the closing
 * `QUESTION:` line, the marker, and then `INSUFFICIENT_EVIDENCE`. Two readers then agreed on the
 * wrong thing:
 *
 *   - `afterLastStepHeading` found `Step 1 —` on the first line and returned everything below it,
 *     which is the whole prompt, as the answer: the artifact records `answer` at 47,808 characters
 *     against a package median of 2;
 *   - `isAbstention` read the last line, which carried the marker glued to the token, did not equal
 *     the token, and so did not report a decline -- the retry it should have armed never armed.
 *
 * The two failures share one cause: the marker is **transport**, and both readers treated it as
 * content. Unwrapping it here, before either rule runs, is what makes the text they read the text the
 * model addressed to the reader.
 *
 * ## Why the last marker, and why nothing else is touched
 *
 * A trace may quote the tag while explaining the protocol, so the answer follows the **final** one.
 * When no marker is present the input is returned unchanged, which is what keeps this inert on the
 * 120 other multi-session records of that run and on every artifact published before it: a rule that
 * only fires on a shape a provider has to opt into cannot move a number that shape never produced.
 *
 * A trace with nothing after it yields the empty string. That is an **answer** -- a blank one -- and
 * not a decline, because a model that stopped after reasoning made no decision about the question,
 * and this package's metrics rest on that difference.
 *
 * ## Why this is exported, and the second reader that made it necessary
 *
 * `parseAnswer` was the only caller for one release, and `isBareDecline` -- the predicate that arms
 * the bare-decline retry -- read the same reply without it. So on a provider that inlines its trace,
 * one reader called the reply a decline and the other called it an answer, and the retry the first
 * reader's verdict exists for never armed. `abstention-recovery.ts` already states the doctrine this
 * broke (*"two implementations of that question is how the two layers came to disagree"*); exporting
 * the function is what lets it be applied rather than restated. It is idempotent -- a second call
 * finds no marker -- so a caller that unwraps before passing the text on costs nothing.
 */
const THINKING_TRACE_END = '</think>';

export function afterThinkingTrace(raw: string): string {
  const end = raw.lastIndexOf(THINKING_TRACE_END);
  return end === -1 ? raw : raw.slice(end + THINKING_TRACE_END.length);
}

/**
 * The text after the last non-empty line's closing label, or `undefined` when that line has none.
 *
 * The **last non-empty line**, which is the same rule `isAbstention` applies and for the same
 * reason: a decision lives on the closing line, and a label on an earlier line is a statement the
 * reply went on to qualify. A closing label with nothing after it returns the empty string — an
 * answer, a blank one — rather than falling back to the transcript, which is the defect
 * `afterLastStepHeading` was built to remove.
 *
 * ## Why this exists, with the run that found it
 *
 * `ask=verbatim` (§13.246) migrated the reference pipeline's aggregation contract, which ends on a
 * named terminator instead of asking for the number alone. Run `41860773768` administered it: **94**
 * of its 121 multi-session records answered in that shape and the arm returned the whole transcript,
 * `Answer: 2` line included, because no rule in this file had ever read a label on the answer path.
 * `parse-closing-label.test.ts` pins both halves — the reading, and the fact that the terminator it
 * reads is the one the contract's rendered prompt actually ends with.
 *
 * ## Why it cannot move a published number
 *
 * It fires only when the last non-empty line opens with the label. None of this package's other asks
 * request one — `enumerated` ends with *"Reply with the Step 2 number alone"* — and
 * `parse-stepped.test.ts` measured a step heading in 0 of the 1,000 questions of runs `38595325261`
 * and `38828538851`. A rule keyed on a shape the shipped contract never asks for is inert on the
 * runs that shipped it.
 */
function afterClosingLabel(text: string): string | undefined {
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (line.trim().length === 0) continue;
    const label = CLOSING_ANSWER_LABEL.exec(line);
    return label === null ? undefined : line.slice(label[0].length);
  }
  return undefined;
}

/**
 * The text after the LAST step heading, or `undefined` when there is none.
 *
 * The last one, because the contract's headings are a sequence and the answer is
 * what follows the final step. `undefined` rather than the input, so the caller
 * decides what "no heading" means and a reader of the call site can see that the
 * unchanged path is explicit.
 *
 * A heading with nothing after it (the model stopped after writing it) returns the
 * empty string, which is an *answer* in this package -- a blank, wrong one -- and not
 * an abstention. Falling back to the whole transcript there would score the
 * transcript, which is the defect this exists to remove.
 *
 * ## §13.60: an answer may share the heading's line, and the `+ 1` assumed it never did
 *
 * The slice used to start after the heading **line**, so that a model that copies the
 * instruction and answers below it is scored on the answer. The `+ 1` is the newline that
 * ends the heading line -- and when the heading line is the last line there is no such
 * newline, so the slice began past the end of the text and every answer written *beside*
 * the heading was read as blank.
 *
 * That shape was called unobserved when the rule was written ("118 put the answer on its
 * own line after the last heading, and 0 put it on the heading line itself"), so the blank
 * reading was a conservative choice rather than an error. It has now been observed: **8**
 * records of run `39035438120` and **18** of run `39076055833`. The second run's closing
 * line asks the model to "reply with the Step 2 number alone", and ten of those eighteen
 * wrote it exactly there. The reader then discarded it.
 *
 * So the rule is: if anything follows the heading line, the answer begins after that line
 * (the echo case, unchanged); otherwise it begins after the heading marker, where the only
 * content left is what the model wrote. Neither branch can see the transcript.
 */
function afterLastStepHeading(text: string): string | undefined {
  const lines = text.split('\n');
  let start: number | undefined;
  let offset = 0;
  for (const line of lines) {
    const heading = ENUMERATION_STEP_HEADING.exec(line);
    if (heading) {
      const afterLine = offset + line.length + 1;
      start = text.slice(afterLine).trim().length > 0 ? afterLine : offset + heading[0].length;
    }
    offset += line.length + 1;
  }
  // The leading whitespace of the slice is the newline that ended the heading line, or the
  // space that separated the marker from the answer, and `collapseWhitespaceEdges`
  // deliberately trims only spaces and tabs at the front (a leading newline cannot occur on
  // any other path, because `parseAnswer` trims the whole response first). Removed here so
  // the answer does not begin with a line break.
  return start === undefined ? undefined : text.slice(start).replace(/^[ \t\n]+/, '');
}

/**
 * True when the text is a decision to abstain rather than text containing the
 * token.
 *
 * The decision is read from the **last non-empty line**, and only from there.
 * That single rule covers every shape without a special case: a bare token, a
 * chatty preamble followed by the token, and a label-prefixed token all end
 * with it, while a token mentioned mid-sentence does not.
 *
 * An earlier version had two separate rules — a trailing-label check and a
 * "leading label on a single-line response" check — and both reduced to this
 * one: for a single-line response the last line *is* the whole text, so the
 * second rule could never decide anything the first had not. Two rules that
 * always agree are one rule with a redundant copy, which is why there is one.
 *
 * The caller guarantees `text` is non-empty, so `find` always returns a line
 * here and the `?? text` fallback is unreachable. It is written as a fallback
 * rather than a branch because manufacturing an unreachable arm to satisfy a
 * type is how a real branch gets a test that asserts nothing.
 */
export function isAbstention(text: string): boolean {
  const lines = text.split('\n').reverse();

  // Only the first non-blank line encountered from the end can decide. A token
  // on an earlier line is a mention, not a decision, so the scan stops at the
  // first line that carries anything at all.
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    return equalsToken(stripDecoration(line));
  }

  // No line carries anything, so there is no decision to read. `parseAnswer`
  // returns before reaching here for blank input, which is why this is exported
  // as a predicate in its own right: called directly it answers the question
  // "does this text decide to abstain?" for every input, blank included, and
  // the blank case is asserted in `parse.test.ts` instead of being an
  // unreachable arm inside a private helper.
  return false;
}

function equalsToken(text: string): boolean {
  return text.trim().toUpperCase() === ABSTAIN_TOKEN;
}

function stripLabel(text: string): string {
  return text.replace(LABEL_PREFIX, '');
}

/**
 * Wrappers a model puts *around* its answer rather than *in* it.
 *
 * Each entry is a symmetric pair, and only a pair counts: `*Paris*` is emphasis on
 * one word, while `*` alone is a bullet or a footnote marker and stripping it would
 * turn a list item into an answer. That is the same distinction `stripWrappingQuotes`
 * makes for the answer path, and it is why the pair list is data rather than a
 * character class.
 */
const MIRROR_WRAPPERS: readonly (readonly [string, string])[] = [
  ['**', '**'],
  ['__', '__'],
  ['*', '*'],
  ['_', '_'],
  ['`', '`'],
  ['"', '"'],
  ["'", "'"],
  ['\u201c', '\u201d'],
  ['\u2018', '\u2019'],
];

/**
 * Strip one symmetric wrapper, if the text carries one.
 *
 * The two-character wrappers are tried before the one-character ones, and the order
 * matters for exactly one input shape: `**X**` also starts and ends with `*`, so a
 * single-character pass first would leave `*X*`, which the next round would then
 * strip. Composing to the same result either way is fine; what is not fine is a
 * wrapper list whose longest-first order is an accident, so it is stated here.
 */
function stripWrapper(text: string): string {
  for (const [open, close] of MIRROR_WRAPPERS) {
    if (
      text.length >= open.length + close.length &&
      text.startsWith(open) &&
      text.endsWith(close)
    ) {
      return text.slice(open.length, text.length - close.length);
    }
  }
  return text;
}

/**
 * A deciding line reduced to its content: labels and wrappers are presentation.
 *
 * ## Why this is a fixpoint rather than the one `stripLabel` it replaced
 *
 * `isAbstention`'s contract is that the **last non-blank line** decides. A model that
 * writes a reasoning trace and then emphasises its conclusion produces a deciding line
 * of `**INSUFFICIENT_EVIDENCE**`, which is a decision by that contract and was read as
 * an answer by the implementation -- so a decline was scored as a wrong answer. Run
 * `38487229554` records five such lines, all on the temporal route, and the temporal
 * block is the one that asks the model to *show its work*, which is why the shape
 * appears there first: markdown emphasis on the final line is a consequence of being
 * asked for a trace.
 *
 * Labels and wrappers also nest both ways round -- `Answer: **TOKEN**` and
 * `**Answer: TOKEN**` are the same decision -- so one ordered pass cannot cover both.
 * Peeling to a fixpoint covers every nesting without enumerating the orders, and the
 * loop terminates by construction because each round either shortens the text or ends
 * it.
 *
 * ## What it deliberately does not do
 *
 * It does not look inside the line for the token. `INSUFFICIENT_EVIDENCE was the wrong
 * call here` stays an answer, because a token inside prose is a mention and the whole
 * predicate rests on that distinction. Only decoration **around the whole line** is
 * removed, which is what separates presentation from content.
 */
export function stripDecoration(text: string): string {
  let out = text.trim();
  for (;;) {
    const next = stripWrapper(stripLabel(stripWrapper(out))).trim();
    if (next.length >= out.length) return out;
    out = next;
  }
}

/** Trim only the outer edges; interior newlines are part of a multi-line answer. */
function collapseWhitespaceEdges(text: string): string {
  return text.replace(/^[ \t]+/, '').replace(/[ \t\n]+$/, '');
}

/** A symmetric pair of quotes around the whole answer is delivery, not content. */
function stripWrappingQuotes(text: string): string {
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    const paired =
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === '\u201c' && last === '\u201d');
    if (paired) return text.slice(1, -1);
  }
  return text;
}

/**
 * One question's repeated consultations, reduced to the answer a majority holds.
 *
 * ## What this is for, and the measurement that made it worth building
 *
 * §13.100.2 measured the answer layer across two runs of one configuration: 24 of 121
 * multi-session answers change with no treatment at all, and 59 of 500 states move
 * dataset-wide. §13.101's registered experiment spends that movement instead of fighting
 * it -- three consultations of the same prompt, majority answer.
 *
 * ## Why `null` counts as a candidate
 *
 * An abstention is a decision, and a majority of decisions is a decision. Excluding it
 * would let two wrong answers outvote one decline on a question the evidence cannot
 * answer, which is exactly the failure §13.34's conditional closing line was written to
 * prevent: a reader holding evidence that does not contain the answer should still be
 * able to say so.
 *
 * ## Why three distinct answers fall back to the first
 *
 * There is no majority to take, and every tie-break available (longest, most numeric,
 * most confident-looking) is a heuristic nothing measured. Returning the first pass keeps
 * the mechanism's behaviour equal to the shipped one on exactly the questions where it
 * failed to reach agreement.
 *
 * ## The precondition
 *
 * `answers` is non-empty. The caller owns the sample count and passes what it collected;
 * a guard here would be an arm no test could enter, which is the dead-branch shape this
 * package removes rather than documents.
 */
export type Vote = {
  /** The answer a strict majority holds, or the first pass when there is none. */
  readonly chosen: Answer;
  /** The largest share of the samples that agreed, in `(0, 1]`. */
  readonly agreement: number;
  /** True when every sample agreed. */
  readonly unanimous: boolean;
  /** True when no answer held a strict majority. */
  readonly split: boolean;
};

export function voteAnswers(answers: readonly Answer[]): Vote {
  const counts = new Map<Answer, number>();
  for (const answer of answers) {
    counts.set(answer, (counts.get(answer) ?? 0) + 1);
  }
  let winner: Answer = answers[0] as Answer;
  let best = 0;
  let maxCount = 0;
  for (const [answer, count] of counts) {
    // The largest share is tracked independently of the majority: `best` is only set
    // when a strict majority exists, but `agreement` is defined as the largest share
    // that agreed even on a split. Collapsing that to 1/n on a split understated a
    // 2-of-5 plurality as 1/5 and made the self-consistency reading a constant.
    if (count > maxCount) {
      maxCount = count;
    }
    // Strict majority rather than a plurality: with three samples the two are the same
    // thing, and with any larger odd count the difference is whether a 2-of-5 answer wins.
    // A mechanism whose rule changes shape with the sample count is one whose readings
    // cannot be compared across sample counts, so the rule is fixed here.
    if (count > best && count * 2 > answers.length) {
      winner = answer;
      best = count;
    }
  }
  const split = best === 0;
  const chosen = split ? (answers[0] as Answer) : winner;
  // On a strict majority `agreement` is that majority's share; on a split it is the
  // largest share that agreed, which need not be the fallback `chosen` (the first pass).
  const agreed = best > 0 ? best : maxCount;
  return {
    chosen,
    agreement: agreed / answers.length,
    unanimous: !split && agreed === answers.length,
    split,
  };
}
