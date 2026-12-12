#!/usr/bin/env node
/**
 * What a dispatch will cost, before it is dispatched.
 *
 * ## The defect this file is written against
 *
 * Every cost instrument in this repository reads an artifact that already exists. `cost-ledger.py`
 * divides `usageBySide.feature.promptTokens`; `efficiency-frontier.mjs` compares the readings to a
 * vendor's published figure. All of them answer "what did that run cost". None of them answers the
 * only question that stops a spend: **what will this one cost**, asked while the inputs are still
 * editable.
 *
 * The cost of that gap is measured rather than argued. One full pass of the cortex-memory A/B --
 * 500 questions, four repetitions, 24 `workflow_dispatch` inputs -- reads 27.2M prompt tokens and
 * 2.3M completion tokens on artifact `42467`, which at the provider's published 2026-11-09 prices is
 * **14.27 CNY**. The screening configuration this file exists to make visible (`limit=200`,
 * `ablation_runs=2`) is the same measurement on 40% of the questions and half the repetitions, and
 * it is **1.71 CNY**. Nothing in the dispatch path said either number, so the cheap dispatch and
 * the expensive one looked identical at the moment of choosing, and the archive is seven full passes
 * deep in one day.
 *
 * ## Why the projection is a scaling of a measured run and not a model of the pipeline
 *
 * A model would need per-turn character counts, the delivery cap, the retry rate, the thinking
 * reach and the judge's own prompt -- five inputs of which two are configuration and three are
 * behaviour. Every one of them would be a number this file invented, and a projection built from
 * invented numbers is a second opinion, not a measurement.
 *
 * So the input is an artifact that was actually billed, and the projection is
 * `observed x (questions / observedQuestions) x (runs / observedRuns)`. That is exact for the
 * question axis -- each question is one prompt of its own, so removing questions removes their
 * prompts and nothing else -- and it is the arm's own claim for the repetition axis, which
 * `40722772896` measured at 2.87x wall clock for 4 repetitions against 1.
 *
 * ## Why the question-axis scaling is only sound under a stated condition, and what happens when
 * that condition fails
 *
 * `sampleInstances` round-robins across capability buckets, so a 40% sample is 40% of **each**
 * capability rather than 40% of the file. That is what makes the scaling linear: the per-question
 * cost is dominated by the capability, because the thinking reach and the delivery cap are both
 * route-scoped (`multi-session+temporal` at 48,460 characters against a flat default), and a
 * sample that dropped multi-session entirely would cost far less per question than the run it is
 * scaled from.
 *
 * The condition is therefore checkable and this file checks it: when the caller passes the sample's
 * capability census, the shares are compared against the observed artifact's and a deviation above
 * `SHARE_TOLERANCE` is reported as `unscaled` rather than projected. Reporting a number there would
 * be the `cost-ledger.py` defect one layer up -- a figure that two readers can disagree about
 * because the thing it assumed is not in the file.
 *
 * ## Why the thinking reach is refused rather than re-priced
 *
 * `DEEPSEEK_THINKING` is the single largest line on the bill: on `42467` the feature arm's 2.22M
 * completion tokens are 6.66 CNY of a 14.27 CNY run, and the completion count is 1,071 tokens per
 * call while the median delivered answer is 18 characters -- the tokens are reasoning, and reasoning
 * is enabled on `multi-session+temporal` and nowhere else. That makes "turn thinking off on MR"
 * look like a 40% saving, and it may be one. It is not a saving this file can price, because the
 * reasoning tokens per thinking question are a property of the questions that were asked, not of
 * the count of them: a sample that replaces the MR questions replaces the reasoning with it.
 *
 * A projection that scaled completion tokens by the thinking reach would therefore be wrong in the
 * direction that matters -- it would understate the cost of a thinking run and overstate the saving
 * from disabling it. `project()` returns `thinkingReachChanged: true` and refuses to move the
 * completion line, so the total it prints is a **lower bound** for a run that keeps the reach and
 * the answer for any run that changes it is "dispatch the screening configuration and read its own
 * artifact".
 *
 * ## Prices are a dated constant, not a lookup
 *
 * `api-docs.deepseek.com/zh-cn/quick_start/pricing` on 2026-11-09 lists `deepseek-chat` as
 * DeepSeek-V3.2 (128K context, 4K default / 8K maximum output) at **0.2 CNY per million cached input
 * tokens, 2 CNY per million uncached input, 3 CNY per million output**. The page carries no
 * machine-readable endpoint and states that prices may change, so the date travels with the numbers
 * and `--prices` exists for the day they do. Reading them at runtime would make the tool's output a
 * function of the network, which is the property that makes a spend figure uncomparable to the
 * ledger it is checked against.
 *
 * `--prices <file>` is the other half of that sentence: a provider this file has no table for can
 * still be budgeted, from a table the caller declares **with its own source and date**, and the
 * projection says so on the price line. The table is validated field by field and must name the
 * model it prices, because a rate labelled with the wrong model is corrupted in exactly the way a
 * bill with the wrong model is. It may not replace a table this file already carries: a dated
 * vendor rate is checkable and an operator's estimate is not, so an attempt to override one is
 * refused rather than obeyed.
 *
 * ## Why cached and uncached input are priced apart
 *
 * Because they differ by 10x and the mix is a property of the prompt, not of the model. `42467`
 * hits the prefix cache on 26.15M of its 27.23M prompt tokens -- 96.3% -- and the difference between
 * pricing that mix and pricing it all uncached is 45.9 CNY against 7.41 CNY. A tool that reported
 * one input price would either hide the cache or hide its absence, and both are the same number
 * printed as if it were the other.
 */

/**
 * Published per-million-token prices, in CNY, for `deepseek-chat` on `asOf`.
 *
 * Kept here as one dated object rather than as seven numbers spread over the arithmetic, so a
 * price change is one edit and the date it applies to cannot drift away from the values.
 */
export const DEEPSEEK_PRICES = Object.freeze({
  asOf: '2026-11-09',
  source: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
  model: 'deepseek-chat',
  cacheHitCnyPerMillion: 0.2,
  cacheMissCnyPerMillion: 2,
  outputCnyPerMillion: 3,
});

/**
 * The same table for `deepseek-v4-pro`, in two bands, because this provider prices by the clock.
 *
 * `D2` is why this object exists. Its registration carried a 30-CNY ceiling, it ran v4-pro, and its
 * own `llmUsage` prices at 35.63 in the peak band against 4.89 for the same tokens at chat's rate --
 * a 7.3x ratio that no projection written against `DEEPSEEK_PRICES` can see. The bands are the
 * provider's: peak is 09:00-12:00 and 14:00-18:00 Beijing time on a weekday, and everything else
 * (12:00-14:00, 18:00-09:00, all weekend, public holidays) is half price.
 *
 * Both bands live here rather than one flat rate, because a tool that averaged them would print a
 * number belonging to neither -- and the difference is the whole budget of a 500-question dispatch.
 */
export const DEEPSEEK_V4_PRO_PRICES = Object.freeze({
  asOf: '2026-12-08',
  source: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
  model: 'deepseek-v4-pro',
  peak: Object.freeze({
    cacheHitCnyPerMillion: 0.3,
    cacheMissCnyPerMillion: 9,
    outputCnyPerMillion: 27,
  }),
  offPeak: Object.freeze({
    cacheHitCnyPerMillion: 0.15,
    cacheMissCnyPerMillion: 4.5,
    outputCnyPerMillion: 13.5,
  }),
});

/**
 * The price list for a model id, or a refusal.
 *
 * Folding the provider prefix is what stops `deepseek:deepseek-v4-pro` and `deepseek-v4-pro` from
 * being two models, which is the same fold `dispatch-cortex-memory-ab.py`'s `bare_model` performs on
 * the other side of this boundary.
 *
 * An unknown model throws rather than falling back to chat. A fallback would print a plausible number
 * at another model's rate -- the exact failure the dispatch gate refuses -- and the caller who passed
 * the model is the only one who can fix it.
 */
export function pricesFor(model, { offPeak = false, declared } = {}) {
  const id = String(model ?? '')
    .split(':')
    .pop()
    .trim()
    .toLowerCase();
  if (declared !== undefined) {
    // A declared table is validated before the built-in lookups so that the refusal it earns for a
    // model this file already prices names the model, rather than the caller discovering after a
    // dispatch that the file they passed was silently ignored.
    const table = declaredTable(declared, model);
    if (id === '' || id === 'deepseek-chat' || id === 'deepseek-v4-pro') {
      throw new Error(
        `a declared price table cannot price ${JSON.stringify(String(model))}: this file already ` +
          'carries a dated vendor rate for it, and replacing a checkable number with an operator ' +
          'estimate would make the projection uncomparable to the ledger it is checked against',
      );
    }
    return table;
  }
  if (id === '' || id === 'deepseek-chat') {
    return DEEPSEEK_PRICES;
  }
  if (id === 'deepseek-v4-pro') {
    const band = offPeak ? DEEPSEEK_V4_PRO_PRICES.offPeak : DEEPSEEK_V4_PRO_PRICES.peak;
    return {
      asOf: DEEPSEEK_V4_PRO_PRICES.asOf,
      source: DEEPSEEK_V4_PRO_PRICES.source,
      model: DEEPSEEK_V4_PRO_PRICES.model,
      ...band,
    };
  }
  throw new Error(
    `no price list for ${JSON.stringify(String(model))}; this tool prices deepseek-chat and ` +
      'deepseek-v4-pro and refuses to price anything else at another model\'s rate. Declare the ' +
      'provider\'s three rates in a JSON file and pass it as `--prices <file>` -- the projection ' +
      'will print the table\'s own source and date beside the total',
  );
}

/**
 * A rate table the caller declares, validated field by field.
 *
 * Five refusals, each of which is a way the projected number could be right in form and wrong in
 * meaning: a table with no `model` (it would price whatever the default is), a table naming another
 * model (a rate wearing this run's label), no `asOf` or no `source` (a number with no provenance, in
 * a file whose entire purpose is that numbers are attributed), a missing rate (defaulted to zero, so
 * the line that was omitted is the line that costs most), and a rate that is not a finite number
 * greater than zero (a string or `null` prices at NaN, and zero is a claim that the model is free,
 * which certifies any budget at once).
 *
 * The provider prefix is folded on both sides for the comparison, so `zhipu:glm-4.6` and `glm-4.6`
 * are one model -- the same fold `dispatch-cortex-memory-ab.py`'s `bare_model` performs on the other
 * side of this boundary.
 */
export function declaredTable(table, model) {
  if (table === null || typeof table !== 'object' || Array.isArray(table)) {
    throw new Error(
      `--prices must be a JSON object carrying a rate table, got ${JSON.stringify(table)}`,
    );
  }
  const fold = (value) =>
    String(value ?? '')
      .split(':')
      .pop()
      .trim()
      .toLowerCase();
  const named = fold(table.model);
  if (named === '') {
    throw new Error(
      'a declared price table must name the model it prices in a "model" field; a table that ' +
        'names nothing would be applied to whatever the dispatch runs',
    );
  }
  const wanted = fold(model);
  if (named !== wanted) {
    throw new Error(
      `the declared price table prices ${JSON.stringify(String(table.model))} and this projection ` +
        `is for ${JSON.stringify(String(model))}; a rate labelled with a model it does not price is ` +
        'the defect the dispatch gate was written for',
    );
  }
  for (const field of ['asOf', 'source']) {
    const value = table[field];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(
        `a declared price table must carry "${field}", the ${field === 'asOf' ? 'date it was read' : 'page it was read from'}; ` +
          'a rate with no provenance is a number, and this file exists so that numbers are attributed',
      );
    }
  }
  const rates = {};
  for (const field of ['cacheHitCnyPerMillion', 'cacheMissCnyPerMillion', 'outputCnyPerMillion']) {
    const value = table[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new Error(
        `${field} must be a finite number greater than 0 in a declared price table, got ` +
          `${JSON.stringify(value ?? null)}; a missing or zero rate prices that line at nothing and ` +
          'certifies the dispatch at once',
      );
    }
    rates[field] = value;
  }
  return {
    asOf: table.asOf.trim(),
    source: table.source.trim(),
    model: named,
    ...rates,
    declared: true,
  };
}

/**
 * The share deviation above which the question-axis scaling is refused.
 *
 * 5 percentage points, because the per-question cost is dominated by two route-scoped settings and
 * the capabilities that carry them are 45% of the file (MR 24.2% + TR 25.4%). A sample that moved
 * either by more than one fifth of its own share would change what a question costs on average by
 * more than the projection's own rounding, so the reading would be a different measurement wearing
 * the same label.
 */
export const SHARE_TOLERANCE = 0.05;

/**
 * Price one usage block, split by cache outcome.
 *
 * The three inputs are counts of tokens and are checked to be non-negative integers: a float or a
 * negative is a corrupted artifact rather than an expensive one, and pricing it would produce a
 * figure that looks like a bill. `cacheHitPromptTokens` larger than `promptTokens` is impossible
 * from a correct provider and is refused here for the reason `parseUsage` refuses it in
 * `cortex-ai` -- a hit counter above its own denominator would credit a discount that was not
 * earned.
 */
export function priceUsage(usage, prices = DEEPSEEK_PRICES) {
  const { promptTokens, completionTokens, cacheHitPromptTokens = 0 } = usage ?? {};
  requireCount('promptTokens', promptTokens);
  requireCount('completionTokens', completionTokens);
  requireCount('cacheHitPromptTokens', cacheHitPromptTokens);
  if (cacheHitPromptTokens > promptTokens) {
    throw new Error(
      `cacheHitPromptTokens (${cacheHitPromptTokens}) exceeds promptTokens (${promptTokens}): ` +
        'a cache hit cannot be larger than the prompt it is a hit on',
    );
  }
  return price(promptTokens, cacheHitPromptTokens, completionTokens, prices);
}

/**
 * The arithmetic, on any non-negative numbers.
 *
 * Split from `priceUsage` because the per-question-per-run reading divides a count by two counts
 * and is therefore not an integer -- and refusing it would either lose the only figure the tool
 * exists to make comparable, or force the caller to round it before pricing it. The division is
 * exact and the product is money, so the guard belongs on the counts and not on the money.
 */
function price(promptTokens, cacheHitPromptTokens, completionTokens, prices) {
  const cached = (cacheHitPromptTokens * prices.cacheHitCnyPerMillion) / 1e6;
  const uncached = ((promptTokens - cacheHitPromptTokens) * prices.cacheMissCnyPerMillion) / 1e6;
  const output = (completionTokens * prices.outputCnyPerMillion) / 1e6;
  return { cached, uncached, output, total: cached + uncached + output };
}

/**
 * The billed shape of one rendering, or a refusal that names the ones that are billed.
 *
 * ## Why the caller must name the rendering rather than be given a default
 *
 * The instrument's unnamed state was `raw` for months, and that is how `48098500569`'s predecessor --
 * a control run -- was priced and published as the arm (§236.149). A default here would restore that
 * defect exactly: the registered rendering is `layered`, the baseline's own bill is `raw`, and the
 * two differ by 20% on the same questions. So the answer to "which one?" is a refusal listing the
 * alternatives, which is a sentence an operator can act on, rather than a number they cannot check.
 *
 * Throws rather than returning `null`: unlike a scoped bill, whose honest fallback is the floor and
 * its `LOWER BOUND` label, a file-scaled projection has no floor -- the scaling *is* the arithmetic,
 * so there is nothing to hedge and the only correct output is the refusal.
 */
function selectRenderingShape(baseline, rendering) {
  const shapes = baseline?.renderings?.shapes ?? {};
  const billed = Object.keys(shapes).sort();
  const name = String(rendering ?? '').trim();
  if (name === '') {
    throw new Error(
      `this baseline bills ${billed.join(', ')} and the projection names none: a figure that does ` +
        'not say which rendering it prices would scale one rendering\'s cache mix onto another, ' +
        'which understated the layered arm by 20.6% (section 236.150)',
    );
  }
  const shape = shapes[name];
  if (shape === undefined || shape === null) {
    throw new Error(
      `no billed shape for rendering ${JSON.stringify(name)}: this baseline bills ${billed.join(', ')}`,
    );
  }
  return shape;
}

/**
 * The measured price of a capability-scoped dispatch, or `null` when no bill covers the selection.
 *
 * ## Why a rate and not a model
 *
 * `capability=MR` at two repetitions was **billed 5.87 CNY**. Divided by its own 242 question-runs
 * that is 0.0243, which is the only figure in this file that was read off a provider's invoice rather
 * than derived from one. Every other route costs about 0.0064 and the difference is not noise: `MR`
 * is one of the two routes that carry the reasoning, so its completion line is a third of the bill
 * where the file's is a sixth.
 *
 * ## What is extrapolated, and why only that
 *
 * Repetitions. Each repetition is its own call with its own prompt, so a bill scales linearly in
 * them -- the same claim the file-scaled branch makes, measured on the axis that carries no
 * cache-order assumption. Questions are **not** extrapolated: the census states how many of each
 * capability the run will ask, and those are the counts multiplied here. There is no share test and
 * no `limit` factor, because a scoped run's population is a named set rather than a sample.
 *
 * ## Why a partially covered selection answers `null` rather than a mixture
 *
 * A total that added one measured row to one floored row would be a floor. The caller's whole
 * decision rests on which of the two it holds -- the dispatch gate refuses a floor without a stated
 * budget and prices a measurement without one -- so the mixed case answers `null` and keeps the
 * floor's label. The alternative, an `approximate: true` flag, is the `cost-ledger.py` defect: one
 * number that two readers can disagree about because what it assumed is not in the file.
 *
 * ## Why the rendering is a second axis and not a footnote
 *
 * §236.151. The `MR` bill is dispatch `42659283427`, which ran before `45543010618` adopted the form
 * list -- so it is a price at `raw`'s cache mix, and `layered` pays for 3.7x the uncached input on
 * the same questions (§236.150). Applying 0.0243 to a layered `MR` dispatch would print 5.87 for a
 * run whose own four-pass bill was 17.97 over 500 questions. That is §236.147's defect one axis
 * over, so the rule is the same one: a bill prices the rendering it was rendered at, and a bill that
 * does not name one is evidence about neither.
 */
export function measuredScopedCost({ capability, census, runs, capabilityRates, model, rendering }) {
  const measured = capabilityRates?.measured;
  if (measured === undefined || measured === null) return null;
  // The model the *projection* is for, named by the caller. Refused rather than defaulted to the
  // bill's: defaulting is the defect below with a friendlier name, and the caller is the only one
  // who knows what it is about to send.
  const priced = String(model ?? '').trim();
  if (priced === '') {
    throw new Error('measuredScopedCost needs the model this projection is for; a bill prices one model');
  }
  // The rendering, on the same rule. Absence of the *request's* rendering answers `null` rather than
  // throwing: the caller may be an artifact path that never had one, and a floor is the honest
  // answer there.
  const asked = String(rendering ?? '').trim();
  if (asked === '') return null;
  const rows = [];
  for (const name of capability) {
    const bill = measured[name];
    if (bill === undefined || bill === null) return null;
    // §236.147. A bill prices the model it was rendered at and no other. `MR`'s rate is `5.87` over
    // `121 x 2` of `deepseek-chat`; applying it to a `v4-pro` dispatch prints a confident figure at
    // 7.3x the wrong price, under the one heading this file reserves for measurements. A bill that
    // does not say which model it covers is not evidence about any model, so absence answers `null`
    // too -- the direction that under-claims, and the one that keeps the caller on the floor with its
    // `LOWER BOUND` label and its stated budget.
    const billed = String(bill.model ?? '').trim();
    if (billed === '' || billed !== priced) return null;
    // §236.151. The second axis, compared the same way. A bill written before the field existed is
    // not "probably `raw`": the rendering changes the price by 20% on the same questions, so a bill
    // that does not say which one it covers is evidence of neither and the floor keeps its label.
    const billedRendering = String(bill.rendering ?? '').trim();
    if (billedRendering === '' || billedRendering !== asked) return null;
    requireCount(`${name}.questions`, census[name]);
    if (census[name] === 0) return null;
    // The rate is **derived from the invoice**, never stored as a rounded copy of it. A file that
    // carried `0.0243` beside `5.87` would be two numbers that disagree in the fourth decimal, and the
    // one a reader checked would not be the one the arithmetic used -- so the block records the bill
    // and its denominator, and the quotient is computed here.
    requireCount(`${name}.billedQuestions`, bill.billedQuestions);
    requireCount(`${name}.billedRuns`, bill.billedRuns);
    if (bill.billedQuestions === 0 || bill.billedRuns === 0) {
      throw new Error(`${name}.billedQuestions and ${name}.billedRuns denominate a rate and cannot be zero`);
    }
    if (typeof bill.billedCny !== 'number' || !(bill.billedCny > 0)) {
      throw new Error(`${name}.billedCny must be a positive number, got ${JSON.stringify(bill.billedCny)}`);
    }
    const cnyPerQuestionRun = bill.billedCny / (bill.billedQuestions * bill.billedRuns);
    const questionRuns = census[name] * runs;
    rows.push({
      capability: name,
      questions: census[name],
      questionRuns,
      cnyPerQuestionRun,
      billedRuns: bill.billedRuns,
      cny: questionRuns * cnyPerQuestionRun,
      // Carried per row rather than once for the total, because a two-capability selection can be
      // covered by two different bills and a single `source` would then name one of them.
      source: bill.source,
    });
  }
  if (rows.length === 0) return null;
  const total = rows.reduce((sum, row) => sum + row.cny, 0);
  const questionRuns = rows.reduce((sum, row) => sum + row.questionRuns, 0);
  return { rows, total, questionRuns, source: capabilityRates.source };
}

/**
 * The projection object for a measured scoped design. Same shape as the scaled one, and `basis`
 * says which of the two arithmetics produced it -- the field the dispatch gate's log needs, so a
 * reader of the bill does not have to infer from the size of the number how it was obtained.
 */
function measuredScopedProjection(measured, { capability, runs, prices, observedThinkingReach, thinkingReach, rendering, renderingSource }) {
  return {
    scaled: true,
    basis: 'measured',
    // Carried so `describe` can print the axis the bill was read on. A measured figure that does not
    // say which rendering it prices is the same defect as one that does not say which model.
    rendering,
    renderingSource,
    factor: undefined,
    questionFactor: undefined,
    runFactor: undefined,
    population: { corpora: measured.rows.reduce((sum, row) => sum + row.questions, 0), windows: 1, questions: measured.rows.reduce((sum, row) => sum + row.questions, 0) },
    selected: [...capability],
    questionRuns: measured.questionRuns,
    cost: { cached: 0, uncached: 0, output: 0, total: measured.total },
    perCapability: measured.rows,
    rateSource: measured.source,
    perQuestionPerRun: {
      cached: 0,
      uncached: 0,
      output: 0,
      total: measured.total / measured.questionRuns,
    },
    thinkingReachChanged:
      observedThinkingReach !== undefined &&
      thinkingReach !== undefined &&
      String(observedThinkingReach) !== String(thinkingReach),
    lowerBound: false,
    lowerBoundBecause: undefined,
    prices,
  };
}

/**
 * Project what a dispatch of `limit` questions at `runs` repetitions will be billed.
 *
 * `observed` is the usage block of a run that already happened, with the population it was taken
 * over. `census` is optional and, when present, is the sample's capability counts -- passing it is
 * how a caller shows the sample keeps the shares the scaling assumes.
 *
 * Returns `scaled: false` with a reason rather than a number whenever one of the assumptions that
 * make the arithmetic mean something is false. `readings` is present only when `scaled` is, because
 * a projection that cannot be trusted is not made more useful by printing its parts.
 */
export function project({
  observed,
  observedQuestions,
  observedRuns,
  limit,
  runs,
  windows = 1,
  census,
  observedCensus,
  capability,
  capabilityRates,
  observedThinkingReach,
  thinkingReach,
  // Which rendering the dispatch will run. Required for a scoped bill (§236.151) and echoed into the
  // result either way, because `describe` prints it: a price that does not say which rendering it is
  // a price of cannot be checked against the bill it came from.
  rendering,
  renderingSource,
  prices = DEEPSEEK_PRICES,
}) {
  requireCount('observedQuestions', observedQuestions);
  requireCount('observedRuns', observedRuns);
  requireCount('limit', limit);
  requireCount('runs', runs);
  const scoped = capability !== undefined && capability.length > 0;
  // `limit: 0` is the workflow's spelling of "the whole file" and this tool's own default is the file's
  // size, so both are the identity and neither is a division by zero. With a capability the question
  // count comes from the census rather than from `limit`, which is why the guard follows it.
  const wholeFile = limit === 0 || limit === observedQuestions;
  const zero = scoped ? observedQuestions === 0 || runs === 0 : observedQuestions === 0 || runs === 0 || limit === 0;
  if (zero) {
    return refuse('a zero question count or repetition count would make the projection a division by zero');
  }

  // §13.345's population selector. Two things it changes and one it refuses.
  //
  // It changes the question axis from "how many of the file" to "how many of this capability", and
  // it makes the capability-share check (§13.339) meaningless in the direction it was written: a run
  // over `MR` alone has a share of 100% by construction, so comparing its census against the observed
  // run's would refuse every capability-scoped dispatch as unbalanced. The filter *is* the balance.
  //
  // It refuses `limit` alongside it, because the sampler round-robins over seven buckets: `limit=200`
  // then `capability=MR` yields however many `MR` questions the first 200 happened to include (29),
  // which is a property of the bucket order rather than of either input. A projection that guessed
  // would be the model-not-a-measurement §22.68 rule two rejects.
  let selectedQuestions;
  if (scoped) {
    if (!wholeFile) {
      return refuse(
        '`limit` and `capability` together are not projectable: the sampler round-robins over seven ' +
          'buckets, so the surviving count is a property of the bucket order rather than of either ' +
          'input. Dispatch `limit=0` with a capability, or the capability alone.',
      );
    }
    if (observedCensus === undefined) {
      return refuse(
        'a capability-scoped projection needs the observed run\'s `questionsByCapability` census, and ' +
          'the baseline carries none',
      );
    }
    const missing = capability.filter((name) => !(name in observedCensus));
    if (missing.length > 0) {
      return refuse(
        `the baseline census carries no ${missing.join(', ')}; it has ${Object.keys(observedCensus).sort().join(', ')}`,
      );
    }
    selectedQuestions = capability.reduce((total, name) => total + observedCensus[name], 0);
    if (selectedQuestions === 0) return refuse('the selected capabilities carry no questions in the baseline');
    // §13.348's floor, closed where a bill exists to close it with.
    //
    // The census says how many questions a scoped run asks and nothing about what they cost, so this
    // branch used to fall through to the file-scaled arithmetic and label the result a lower bound --
    // correctly, because `MR`'s question-run is 0.0243 CNY against the file's 0.0064 and the factor
    // was 3.4. A capability whose rate has been **billed** needs none of that scaling: the bill is the
    // measurement, it is linear in repetitions for the reason every repetition is its own call, and
    // the only remaining arithmetic is a multiplication by a count this baseline states.
    //
    // All or nothing on the selection. A total that mixed one measured row with one floored row would
    // be a floor, and a floor printed under the heading "measured" is the defect in the other
    // direction -- so a partially covered selection keeps the old branch and keeps its label.
    const measured = measuredScopedCost({
      capability,
      census: observedCensus,
      runs,
      capabilityRates,
      // The bill's model, not the caller's spelling: `prices` is what `--model` resolved to, and
      // `pricesFor` folds the provider prefix, so this is the same fold the bill's `model` needs.
      model: prices.model,
      // §236.151. The bill's other axis, resolved by the caller from the artifact or the shape it
      // selected -- never defaulted here, because this file cannot see which run it is pricing.
      rendering,
    });
    if (measured !== null) {
      return measuredScopedProjection(measured, {
        capability,
        runs,
        prices,
        observedThinkingReach,
        thinkingReach,
        rendering,
        renderingSource,
      });
    }
  } else {
    const shareFailure = checkShares({ census, observedCensus });
    if (shareFailure !== null) {
      return refuse(shareFailure);
    }
    selectedQuestions = limit;
  }

  // `CORTEX_WINDOWS`: one corpus asked `windows` times is `windows` more prompts, and the axis is a
  // multiplication of the question count rather than a sample of the file. Expressing two windows as
  // `limit = 2N` would be the same arithmetic under a name that means something else -- `limit` is a
  // sample of the file, so on a 500-question baseline `limit = 1000` reads as a sample larger than
  // its population, and a reader who noticed would be right to distrust every other number here.
  //
  // The guard is `refuse` rather than `requireCount` for zero: zero is a non-negative integer, so the
  // count guard would pass it and the projection would price a run that answers nothing at 0.00 CNY,
  // which reads as the cheapest dispatch on the board rather than as a mistake.
  requireCount('windows', windows);
  if (windows === 0) {
    return refuse(
      'a window count of zero asks no question, so the projection would price a run that answers nothing',
    );
  }
  const corpora = selectedQuestions;
  selectedQuestions *= windows;

  const questionFactor = selectedQuestions / observedQuestions;
  const runFactor = runs / observedRuns;
  const factor = questionFactor * runFactor;
  const scaledUsage = {
    promptTokens: scale(observed.promptTokens, factor),
    cacheHitPromptTokens: scale(observed.cacheHitPromptTokens ?? 0, factor),
    completionTokens: scale(observed.completionTokens, factor),
  };
  const cost = priceUsage(scaledUsage, prices);

  return {
    scaled: true,
    factor,
    questionFactor,
    runFactor,
    // Which rendering's shape this scaled. The factor is exact on questions and repetitions and says
    // nothing about this axis, so a projection that does not name it is a claim about one rendering
    // printed over another (§236.151).
    rendering,
    renderingSource,
    // The population the factor was taken over, named rather than implied: `corpora` questions asked
    // `windows` times. It is what a two-window dispatch is, and the only place the multiplication is
    // visible in a log that otherwise reports a single scale factor.
    population: { corpora, windows, questions: selectedQuestions },
    usage: scaledUsage,
    cost,
    perQuestionPerRun: price(
      observed.promptTokens / (observedQuestions * observedRuns),
      (observed.cacheHitPromptTokens ?? 0) / (observedQuestions * observedRuns),
      observed.completionTokens / (observedQuestions * observedRuns),
      prices,
    ),
    thinkingReachChanged:
      observedThinkingReach !== undefined &&
      thinkingReach !== undefined &&
      String(observedThinkingReach) !== String(thinkingReach),
    // Two different reasons a total can be a lower bound, and they are not the same claim.
    //
    // The first is the reach: completion tokens are a property of the questions asked, so a run that
    // changes which routes think cannot be priced by scaling a run that did not.
    //
    // The second is the population, and it was measured the hard way. §13.348: the first
    // capability-scoped dispatch was projected at **1.73 CNY** and billed **5.87** -- 3.4x -- because
    // scaling by the census assumes a capability's per-question cost is the file's, and `MR` is the
    // route that carries the reasoning: its per-question-run cost is 0.0243 CNY against the file's
    // 0.0064. The census is the right unit for *how many* questions a scoped run asks and the wrong
    // unit for *what they cost*, so the figure is a floor and says so.
    lowerBound:
      (observedThinkingReach !== undefined &&
        thinkingReach !== undefined &&
        String(observedThinkingReach) !== String(thinkingReach)) ||
      scoped,
    lowerBoundBecause: scoped ? 'population' : 'reach',
    prices,
  };
}

/**
 * Whether a sample keeps the capability shares the scaling assumes, or `null` when it does.
 *
 * Absent either census the check does not run -- refusing a caller who did not bring the evidence
 * would make the tool unusable offline -- but the absence is reported by `describe`, so a reading
 * without it is labelled as unchecked rather than as checked.
 */
function checkShares({ census, observedCensus }) {
  if (!census || !observedCensus) {
    return null;
  }
  const keys = new Set([...Object.keys(census), ...Object.keys(observedCensus)]);
  const deviations = [];
  for (const key of keys) {
    const sampleShare = shareOf(census, key);
    const observedShare = shareOf(observedCensus, key);
    const deviation = Math.abs(sampleShare - observedShare);
    if (deviation > SHARE_TOLERANCE) {
      deviations.push(`${key} ${(observedShare * 100).toFixed(1)}% -> ${(sampleShare * 100).toFixed(1)}%`);
    }
  }
  if (deviations.length === 0) {
    return null;
  }
  return (
    'the sample does not keep the observed capability shares, and per-question cost is route-scoped: ' +
    deviations.join('; ')
  );
}

function shareOf(census, key) {
  const total = Object.values(census).reduce((sum, value) => sum + value, 0);
  return total === 0 ? 0 : (census[key] ?? 0) / total;
}

function scale(value, factor) {
  return Math.round(value * factor);
}

function refuse(reason) {
  return { scaled: false, reason };
}

function requireCount(name, value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
}

/**
 * One human-readable block. Kept out of `project` so the arithmetic is testable without the prose,
 * and kept here rather than in the CLI so the dispatch script prints the same lines the tool does.
 */
export function describe(projection, { limit, runs, capability } = {}) {
  if (!projection.scaled) {
    return [
      `REFUSED: ${projection.reason}`,
      'No projection is printed, because a figure whose assumption failed would be read as a measurement.',
    ];
  }
  // One line, both branches, because it is the same claim in both: the tokens below were read from a
  // run rendered this way. §236.151 -- without it a reader cannot tell a `layered` price from the
  // control's, and that is the pair the arm was adopted on.
  const renderingLine =
    `  rendering: ${projection.rendering ?? 'unstated'}` +
    `${projection.renderingSource ? `  (bill ${projection.renderingSource})` : ''}`;
  // A declared table is the caller's estimate, not this file's dated vendor rate, and the price line
  // is where a reader decides whether to trust the total. Printed on both branches so the measured
  // and the scaled projection cannot disagree about where their rates came from.
  const declaredNote =
    projection.prices?.declared === true
      ? ` -- declared by the caller from ${projection.prices.source}, not a table this file carries`
      : '';
  // A measured scoped design has no token split to print and does not pretend to one. What it has
  // instead is the bill it came from, which is the more useful thing to show: a rate a reader can
  // check against the run it was taken from, multiplied by a count the baseline states.
  if (projection.basis === 'measured') {
    const rows = projection.perCapability ?? [];
    const rate = rows.length === 1 ? rows[0].cnyPerQuestionRun : undefined;
    const billedRuns = rows.map((row) => row.billedRuns);
    const extrapolated = billedRuns.length > 0 && billedRuns.every((count) => (runs ?? 0) > count);
    return [
      `Measured spend for capability ${(projection.selected ?? capability ?? []).join('+')} x ${runs ?? '?'} runs ` +
        `(${projection.questionRuns} question-runs)`,
      renderingLine,
      `  MEASURED${rate === undefined ? '' : `  ${rate.toFixed(4)}`} CNY per question-run` +
        ` (bill: ${rows[0]?.source ?? projection.rateSource ?? 'unstated'})`,
      ...rows.map(
        (row) =>
          `  ${row.capability.padEnd(4)}${String(row.questions).padStart(5)} qs x ${String(runs ?? '?').padStart(3)} = ` +
          `${String(row.questionRuns).padStart(5)} question-runs  ${row.cny.toFixed(2)} CNY`,
      ),
      `  TOTAL           ${projection.cost.total.toFixed(2)} CNY   (measured, not scaled: the only axis extrapolated is repetitions)` +
        (extrapolated ? ' *' : ''),
      ...(extrapolated
        ? [
            `  * ${runs} repetitions is above the ${billedRuns[0]} the bill was rendered at: linear in tokens,`,
            '    cache behaviour at that count unmeasured -- the same caveat `scoped-spend.mjs` prints.',
          ]
        : []),
      `  prices: ${projection.prices.model} as of ${projection.prices.asOf}, which is the price the bill was rendered at${declaredNote}`,
    ];
  }
  const { cost, usage, factor } = projection;
  const hitShare = usage.promptTokens === 0 ? 0 : usage.cacheHitPromptTokens / usage.promptTokens;
  return [
    `Projected spend for ${capability === undefined ? `${limit} questions` : `capability ${capability.join('+')}`} x ${runs} runs (scale ${factor.toFixed(3)} of the observed run${projection.lowerBoundBecause === 'population' ? ', LOWER BOUND: per-question cost is route-scoped and the census scales by count' : ''})`,
    renderingLine,
    // Printed only when the multiplication happened. A one-window dispatch is the population every
    // archived artifact was produced over, and a line saying so on every run would be a constant
    // dressed as a reading. Optional-chained because `describe` is also called on hand-built
    // projections in the tests, and a projection without a population is a one-window one.
    ...((projection.population?.windows ?? 1) > 1
      ? [
          `  population: ${projection.population.corpora} corpora x ${projection.population.windows} windows = ${projection.population.questions} questions`,
        ]
      : []),
    `  input cached    ${(usage.cacheHitPromptTokens / 1e6).toFixed(2)}M  ${cost.cached.toFixed(2)} CNY`,
    `  input uncached  ${((usage.promptTokens - usage.cacheHitPromptTokens) / 1e6).toFixed(2)}M  ${cost.uncached.toFixed(2)} CNY`,
    `  output          ${(usage.completionTokens / 1e6).toFixed(2)}M  ${cost.output.toFixed(2)} CNY`,
    `  TOTAL           ${cost.total.toFixed(2)} CNY   (cache hit ${(hitShare * 100).toFixed(1)}% of input)`,
    // The one figure that is comparable to a competitor's published bill without a scale factor: the
    // observed run's own per-question price x 1,000, at the same published rates. It is exact for the
    // run it came from -- no projection is applied -- and it excludes the embedding calls, which the
    // artifact does not carry, so it is a floor for "what a thousand questions cost" and is labelled
    // as one. `LLMSlim`'s BEAM-1M round publishes this unit with the memory build included; the
    // difference between the two is the embedding line, not the reader.
    `  per 1,000 qs    ${(projection.perQuestionPerRun.total * 1000).toFixed(2)} CNY at list price, reader calls only (embeddings not in the artifact: floor)`,
    `  prices: ${projection.prices.model} as of ${projection.prices.asOf} ` +
      `(${projection.prices.cacheHitCnyPerMillion}/${projection.prices.cacheMissCnyPerMillion}/${projection.prices.outputCnyPerMillion} CNY per M cached/miss/output)${declaredNote}`,
    ...(projection.thinkingReachChanged
      ? [
          '  NOTE: the thinking reach differs from the observed run. Reasoning tokens are a property of',
          '  the questions asked, not of the reach, so the completion line is NOT re-priced: this total',
          '  is a lower bound for keeping the reach and is not a projection for changing it.',
        ]
      : []),
  ];
}

// ---------------------------------------------------------------- CLI

async function main(argv) {
  const { readFileSync } = await import('node:fs');
  const options = parseArgs(argv);
  if (options.path === undefined) {
    console.error(usage());
    return 2;
  }
  // A declared table prices one model, so it is meaningless without `--model`: applied to the
  // default it would attribute one provider's rate to another provider's run, which is the exact
  // failure `46652319719` produced when the baseline's rate was reused for a zhipu dispatch.
  if (options.prices !== undefined && options.model === undefined) {
    console.error(
      '--prices declares rates for one model and no --model was named. Pass --model <provider:id>, ' +
        'because a declared table applied to whatever the default is prices one model at another\'s rate.',
    );
    return 1;
  }
  let declared;
  if (options.prices !== undefined) {
    try {
      declared = JSON.parse(readFileSync(options.prices, 'utf8'));
    } catch (error) {
      console.error(`--prices ${options.prices} is not readable JSON: ${error.message}`);
      return 1;
    }
  }
  const report = JSON.parse(readFileSync(options.path, 'utf8'));
  const side = options.side ?? 'llmUsage';
  let observed = side === 'llmUsage' ? report.llmUsage : report.usageBySide?.[side];
  if (!observed) {
    console.error(
      `no ${side} block in ${options.path}: a projection needs a run that was billed. ` +
        'An artifact written before the instrument existed cannot price the next dispatch.',
    );
    return 1;
  }
  // §236.151. Which rendering the numbers below describe, from one of two sources -- and they are
  // different claims, so they are read differently.
  //
  //   * A baseline that carries `renderings.shapes` bills **every** rendering, so the caller has to
  //     say which one it is pricing. Not defaulted: `raw` was the unnamed state while the arm was
  //     `layered`, and the pair differs by 20% on the same questions.
  //   * An artifact carries the rendering **it ran**. Absence is a dated claim rather than a guess:
  //     the writer has spelled `resolution` on every run since `45543010618`, so an artifact without
  //     the field predates it, and every run before it was rendered `raw`.
  let observedQuestions = report.questionCount;
  let observedRuns = report.runs;
  let rendering;
  let renderingSource;
  const shapes = side === 'llmUsage' ? report.renderings?.shapes : undefined;
  if (shapes) {
    try {
      const shape = selectRenderingShape(report, options.rendering);
      observed = {
        promptTokens: shape.promptTokens,
        cacheHitPromptTokens: shape.cacheHitPromptTokens,
        completionTokens: shape.completionTokens,
      };
      observedQuestions = shape.questions;
      observedRuns = shape.runs;
      rendering = String(options.rendering).trim();
      renderingSource = shape.source;
    } catch (error) {
      console.log(describe(refuse(error.message)).join('\n'));
      return 1;
    }
  } else {
    const recorded = report.memoryArmConfig?.resolution ?? 'raw';
    if (options.rendering !== undefined && options.rendering !== recorded) {
      console.log(
        describe(
          refuse(
            `this artifact records rendering ${JSON.stringify(recorded)} and \`--rendering\` says ` +
              `${JSON.stringify(options.rendering)}: a dispatch priced from two claims is priced from ` +
              'neither, and the flag cannot overrule the file it is pricing',
          ),
        ).join('\n'),
      );
      return 1;
    }
    rendering = recorded;
    // Named when the artifact has one, so a reader can check the shape against the run it came from.
    renderingSource = report.runId;
  }
  const observedCensus = report.ablation?.questionsByCapability ?? capabilityCensus(report.questions);
  const projection = project({
    observed,
    observedQuestions,
    observedRuns,
    limit: options.limit,
    runs: options.runs,
    windows: options.windows,
    census: options.census,
    observedCensus,
    capability: options.capability,
    // Read off the same file as the census, so the two halves of a scoped price -- how many questions
    // and what one of them costs -- cannot come from two artifacts a reader has to reconcile.
    capabilityRates: report.capabilityRates,
    observedThinkingReach: report.memoryArmConfig?.reader?.thinkingRoutes?.join('+') ?? report.memoryArmConfig?.reader?.thinking,
    thinkingReach: options.thinking,
    // Resolved here rather than in `parseArgs`, because `--off-peak` may appear on either side of
    // `--model` and a parser that resolved at the first flag would depend on the order.
    prices: options.model === undefined
      ? DEEPSEEK_PRICES
      : pricesFor(options.model, {
          offPeak: options.offPeak === true,
          ...(declared === undefined ? {} : { declared }),
        }),
    rendering,
    renderingSource,
  });
  console.log(
    describe(projection, { limit: options.limit, runs: options.runs, capability: options.capability }).join('\n'),
  );
  if (!projection.scaled) {
    return 1;
  }
  if (options.budget !== undefined && projection.cost.total > options.budget) {
    console.error(
      `\nBUDGET EXCEEDED: ${projection.cost.total.toFixed(2)} CNY projected against a ${options.budget.toFixed(2)} CNY budget.`,
    );
    return 1;
  }
  return 0;
}

function capabilityCensus(questions) {
  if (!Array.isArray(questions)) {
    return undefined;
  }
  const census = {};
  for (const question of questions) {
    const key = question?.capability;
    if (typeof key === 'string') {
      census[key] = (census[key] ?? 0) + 1;
    }
  }
  return census;
}

function parseArgs(argv) {
  const options = { limit: 500, runs: 4, windows: 1 };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) {
        throw new Error(`${argument} needs a value`);
      }
      return argv[index];
    };
    if (argument === '--report') options.path = next();
    else if (argument === '--limit') options.limit = Number(next());
    else if (argument === '--runs') options.runs = Number(next());
    else if (argument === '--windows') options.windows = Number(next());
    else if (argument === '--budget') {
      const raw = next();
      const value = Number(raw);
      // A budget is a finite, strictly positive CNY ceiling. `Number('abc')` is NaN and
      // `total > NaN` is always false, so a malformed ceiling used to disable the gate while
      // the log still printed "BUDGET" as if it had been enforced. Refuse it at parse time and
      // name the value, the same way `mcnemarExact` validates counts and the paired-test CLI
      // validates alpha: a broken gate must never look like a permissive one.
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error(
          `--budget must be a finite number greater than 0, got ${JSON.stringify(String(raw))}`,
        );
      }
      options.budget = value;
    }
    else if (argument === '--model') options.model = next();
    else if (argument === '--prices') options.prices = next();
    else if (argument === '--rendering') options.rendering = next();
    else if (argument === '--off-peak') options.offPeak = true;
    else if (argument === '--thinking') options.thinking = next();
    else if (argument === '--capability') options.capability = next().split(',').map((name) => name.trim().toUpperCase()).filter((name) => name !== '');
    else if (argument === '--side') options.side = next();
    else if (argument === '--help' || argument === '-h') options.help = true;
    else throw new Error(`unrecognised argument ${argument}`);
  }
  return options;
}

function usage() {
  return [
    'usage: node tools/spend-projection.mjs --report <artifact.json> --limit N --runs N',
    '                                      [--rendering raw|layered] [--windows N] [--budget CNY]',
    '                                      [--thinking multi-session+temporal]',
    '                                      [--capability MR|MR,TR]',
    '                                      [--side llmUsage|feature|baseline]',
    '                                      [--model <provider:id> [--prices <rate-table.json>]]',
    '',
    'Projects what a dispatch will be billed, by scaling a run that already was.',
    '`--rendering` is required when the report is `spend-baseline.json`: that file bills one shape',
    'per rendering and they differ by 20% on the same questions (section 236.151). An artifact',
    'records the rendering it ran, so the flag is only checked against it there.',
    '`--windows` is the two-window population: `--limit 500 --windows 2` is 1,000 questions,',
    'which is `semantic-carry.yml` and is NOT the same input as `--limit 1000`.',
    '`--prices` declares the three rates, the source and the date for a model this file has no',
    'table for, and is refused without `--model` because a table that names no model would price',
    'whatever the default is.',
  ].join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    process.exit(0);
  }
  if (argv.length === 0) {
    console.error(usage());
    process.exit(2);
  }
  try {
    process.exit(await main(argv));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
