#!/usr/bin/env node
/**
 * Retrieval-only comparison of memory providers, on the synthetic set or on LongMemEval-S.
 *
 *     node tools/competitor-harness.mjs [--limit 10] [--people 8] [--json]
 *     node tools/competitor-harness.mjs --data data/longmemeval_s_cleaned.json [--questions 100] [--json]
 *     node tools/competitor-harness.mjs --data … --read --sut mem0 --product cortex-product
 *
 * By default nothing here calls a model: the providers are the lexical reference implementation, Cortex's own
 * session adapter, and a provider that returns nothing. The last exists so the table has a floor; a comparison
 * whose bottom row is not zero is measuring arithmetic.
 *
 * Three flags add systems that do call one, and each is deliberate rather than default:
 *
 *   `--read`     grades answers with a shared reader and a judge (the accuracy column);
 *   `--sut`      runs a competitor's own code in its own process, through the metering proxy;
 *   `--product`  runs the assembled product (`CortexProductProvider`) in this process, answering its own
 *                questions — so its row's reader is its own and the artifact says `answerer: self`.
 *
 * The product flag exists because a table of competitors against a *bare session adapter* answers the wrong
 * question. `trim-2.8k` is not the shipped arm; the shipped arm is `assembleMemory` with every registered
 * default, and it costs the same harness one more provider to say so.
 *
 * ## Two datasets, two kinds of gold, and the difference is the point
 *
 * `Question.goldTurns` is produced by the LongMemEval loader from `answer_session_ids` — an annotation in the
 * dataset. That is the only gold this tool will subtract on.
 *
 * The synthetic generator emits no `goldTurns`, so on that path this tool derives the gold as "the context turns
 * that state the expected answer", which is true by construction for a generated corpus and false for a real one.
 * That derivation also makes the synthetic set unable to separate lexical systems: the generator writes each
 * fact as `name attribute=value`, so the question's terms appear verbatim in its own gold and any overlap signal
 * scores it `1.0`. The tool says so in its output rather than leaving a reader to over-read a 100%.
 *
 * ## Why `--questions` stratifies
 *
 * Taking the first 100 rows of the file would take whatever capability the file happens to start with. The
 * sampler rounds across capabilities in a fixed order with a fixed intra-group sort, so the subset is
 * reproducible from `(path, count)` alone and every capability that exists is represented.
 */

import { readFileSync, writeFileSync } from 'node:fs';

import {
  LexicalProvider,
  NullProvider,
  comparability,
  createLlmFromEnv,
  createLlmJudge,
  createProviderReader,
  measureRetrieval,
  readTemperature,
  toJudgeQuestionType,
} from '../packages/cortex-eval/dist/index.js';
import { loadLongMemEval } from '../packages/cortex-eval/dist/datasets/longmemeval-loader.js';
import { generateSyntheticBenchmark } from '../packages/cortex-eval/dist/datasets/synthetic-benchmark.js';
import { llmUsage, usageDelta } from '../packages/cortex-ai/dist/index.js';
import { CortexSessionProvider } from '../packages/cortex-memory/dist/index.js';
import { createSutProvider } from './competitor-sut.mjs';
import { createProgressWrapper } from './progress-wrap.mjs';
import { createProductProvider } from './competitor-product.mjs';
import { capabilityCell, configurationLine, contextTokensCell } from './report-render.mjs';
import { NO_READER, describeJudgeIdentity, describeReaderIdentity } from './reader-identity.mjs';

/**
 * A reader who pipes this into `head` closes the pipe, and an unhandled `EPIPE` on stdout is a stack trace instead
 * of a table. The file already carries the argument for the other half of this problem (`process.exit` racing a
 * pipe buffer); this is the same pipe seen from the writing end.
 */
process.stdout.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
});

const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};

/**
 * A numeric CLI option is a promise about the size of a reading. A bare Number() parses 'abc' and
 * 'NaN' into NaN, and every comparison and arithmetic against NaN is false: a budget that bounds
 * nothing, a sample that silently changes size. Validate at parse time, naming the offending flag.
 * `min` is 0 for offsets (which may select the first block) and 1 for counts and budgets.
 */
function requireCount(name, raw, fallback, min = 1) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new TypeError(`${name} must be an integer >= ${min}, got ${JSON.stringify(raw)}`);
  }
  return value;
}

const asJson = argv.includes('--json');
/**
 * Also write the machine-readable payload to this path, while still printing the table.
 *
 * ## Why this is not `--json > file`
 *
 * A pipeline ran each reading stage twice: once with `--json > file` for the paired test and once piped to
 * `tee` for the human table. Both invocations call the model, so the artifact and the printed table came from
 * **two different samples** — and they disagreed: 344 vs 339 correct for the same arm, on the same questions,
 * with the same prompt.
 *
 * That is worse than waste. A reader comparing the table with `competitor-paired.txt` finds a 17-question
 * movement in one and 10 in the other, and has no way to know which is the run. The paired test was right and
 * the table described a different run, which is the defect class this project keeps finding: two artifacts that
 * claim to describe one experiment.
 *
 * One invocation, two outputs, and the file is what was printed.
 */
const jsonOut = flag('--json-out');
const limit = requireCount('--limit', flag('--limit'), 10);
const people = requireCount('--people', flag('--people'), 8);
const wanted = requireCount('--questions', flag('--questions'), 100);
/**
 * Skip this many questions of the stratified order before measuring.
 *
 * Added because one competitor's ingest does not fit in a job. Run 45002769709 spent thirty-six minutes inside
 * `memcog/build` and returned no row at all; the arm needs either fewer questions or two dispatches over one
 * sample. Fewer questions changes what the number is *about*, so the cheaper option is this: `--questions 50`
 * twice, the second with `--offset 50`, measures the same hundred questions as one call.
 *
 * It is a **block**, not a stride: `stratify` fills round-robin and stops at `count`, so the pick sequence does
 * not depend on `count` and `stratify(all, n).slice(offset)` is the same list however the sample is cut up. A
 * shard taken this way is disjoint from its neighbours and reproducible from `(path, count, offset)` alone.
 */
const offset = requireCount('--offset', flag('--offset'), 0, 0);
// Overrides the token budget of the priced row, so a test (or a reader) can force the budget below one session
// and watch the trim happen. 2,800 is the default because that is Contextier's mean context on this benchmark.
const budgetTokens = requireCount('--budget-tokens', flag('--budget-tokens'), 2800);
/**
 * Run the reading stage as well as the retrieval stage.
 *
 * Off by default because it needs a model and a key, and H0's whole point was that the harness runs without
 * either. On, every question is read once per named provider and graded once, so the cost is
 * `questions x providers x 2` model calls.
 */
const readAnswers = argv.includes('--read');
/**
 * Which reader prompt the reading stage sends.
 *
 * `con` is the control — the plain Chain-of-Note prompt the first accuracy reading was taken with. `dispatch`
 * adds a per-capability clause: dates and arithmetic for temporal questions, value enumeration for
 * knowledge-update, cross-conversation collection for multi-session, and a statement of the block order.
 * `dispatch2` is `dispatch` with the multi-session clause replaced by a procedure that demands an artefact — the
 * blocks as dated fact rows, then an enumerated candidate list, then an operation shown. The arms are identical on
 * every other capability, so `con -> dispatch -> dispatch2` is two steps of one variable each.
 */
const readerMode = flag('--reader') ?? 'con';
if (readerMode !== 'con' && readerMode !== 'dispatch' && readerMode !== 'dispatch2') {
  throw new Error(`--reader must be 'con', 'dispatch' or 'dispatch2', got '${readerMode}'`);
}

/**
 * Which providers get read.
 *
 * Not every arm: a provider that returns nothing, and an arm that differs only in budget, would each cost a
 * reader call per question to say something already visible in the recall column. These four are the ones whose
 * accuracy answers a question the recall column cannot: the reference, the unbounded product, and two priced
 * budgets.
 */
const DEFAULT_READ_ARMS = [
  'lexical-reference',
  'cortex-session',
  'cortex/trim-2.8k',
  'cortex/trim-6.8k',
];

/**
 * Which arms to read, overridable because the cost is linear in both questions and arms.
 *
 * The four-arm setting is right for a hundred questions. On the full five hundred it is four thousand model calls,
 * and the two arms that answer the question are the reference and the unbounded product — the budget arms repeat
 * an answer the recall column already gives.
 */
const READ_ARMS =
  flag('--read-arms') === undefined
    ? [...DEFAULT_READ_ARMS]
    : flag('--read-arms')
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name.length > 0);
const dataPath = flag('--data') ?? process.env['LONGMEMEVAL_PATH'];

/**
 * Take `count` questions, round-robin across capabilities in a fixed order.
 *
 * Within a capability the rows are sorted by `id`, so the subset depends on `(instances, count)` and nothing
 * else — no clock, no hash seed, no file order. A subset that cannot be reproduced makes every number taken on
 * it unusable for a later comparison.
 */
function stratify(questions, count) {
  const groups = new Map();
  for (const question of questions) {
    const bucket = groups.get(question.capability);
    if (bucket === undefined) groups.set(question.capability, [question]);
    else bucket.push(question);
  }
  for (const bucket of groups.values())
    bucket.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const order = [...groups.keys()].sort();
  const picked = [];
  let round = 0;
  while (picked.length < count) {
    let added = 0;
    for (const capability of order) {
      const bucket = groups.get(capability);
      if (bucket === undefined || round >= bucket.length) continue;
      picked.push(bucket[round]);
      added += 1;
      if (picked.length === count) break;
    }
    if (added === 0) break;
    round += 1;
  }
  return picked;
}

let dataset;
let goldOf;
let provenance;

if (dataPath === undefined) {
  dataset = generateSyntheticBenchmark({ numPeople: people, seed: 7 });
  // The gold as the generator guarantees it: the turns that state the answer.
  goldOf = (question) => {
    const expected = question.expected;
    if (expected === null) return [];
    const needle = expected.toLowerCase();
    return question.context.filter((turn) => turn.toLowerCase().includes(needle));
  };
  provenance =
    'gold: derived from the expected answer, which is exact for a generated dataset and not for a real one';
} else {
  const parsed = JSON.parse(readFileSync(dataPath, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error(`${dataPath} must contain a JSON array of LongMemEval instances`);
  }
  const loaded = loadLongMemEval(parsed);
  const subset = stratify(
    loaded.questions,
    Math.min(wanted + offset, loaded.questions.length),
  ).slice(offset);
  dataset = { name: `${loaded.name}/s`, questions: subset };
  // The only gold this tool subtracts on: an annotation in the file, not an inference.
  goldOf = (question) => question.goldTurns ?? [];
  provenance =
    `gold: Question.goldTurns from answer_session_ids (${parsed.length} instances in file, ` +
    `${subset.length} sampled round-robin across capabilities` +
    (offset === 0
      ? ''
      : `, block [${offset}, ${offset + subset.length}) of the ${wanted + offset}-question sample`) +
    ')';
}

/**
 * Character budget for the token-denominated rows.
 *
 * The published systems report their context cost in tokens: Mem0 6,787 mean, Zep 4,408 median, Contextier
 * 2,807 mean. `cortex-eval` counts no tokeniser, so the conversion is `tokens * 4` characters and it is stated
 * here rather than buried in the output -- an English token is about four characters, and a reader comparing
 * this column with a vendor's should know which side is exact.
 */
const charsForTokens = (tokens) => tokens * 4;

// Cortex's own selection, in four arms. The first is the recall ceiling of what the store holds; the rest are
// what a reader is actually offered at a bounded budget, and they differ only in *how* the budget is spent:
//
//   - whole   : `selectSessionBudget`, all-or-nothing per session (the shipped rule);
//   - turn    : `selectTurnsWithinBudget`, trim inside a session (LongMemEval's `GRANULARITY: turn`);
//   - tokens  : the same trim, priced in characters at a budget the published systems also report.
//
// Printing all four is the ablation: a granularity claim that is not measured against the whole-session rule
// on one corpus is a preference, not a result.
const now = Date.now();
const providers = [
  new LexicalProvider(),
  new CortexSessionProvider({ now }),
  new CortexSessionProvider({ now, sessionBudget: 8, label: 'cortex/whole-8t' }),
  new CortexSessionProvider({ now, sessionBudget: 8, trim: true, label: 'cortex/trim-8t' }),
  new CortexSessionProvider({
    now,
    sessionBudget: charsForTokens(budgetTokens),
    budgetUnit: 'chars',
    trim: true,
    label: `cortex/trim-${(budgetTokens / 1000).toFixed(1)}k`,
  }),
  new NullProvider(),
];

/**
 * Where the metering proxy answers, or `null` when this run has no proxy.
 *
 * Only for the progress line below: a run without a proxy measures a local provider and has no token ledger to
 * read. It is derived from `SUT_LLM_BASE_URL` rather than configured separately, so a run whose model calls went
 * somewhere else cannot report another proxy's numbers.
 */
function proxyStatsEndpoint() {
  const base = process.env['SUT_LLM_BASE_URL'];
  if (base === undefined || base === '') return null;
  try {
    return `${new URL(base).origin}/stats`;
  } catch {
    return null;
  }
}

const statsEndpoint = proxyStatsEndpoint();
// Delegation rather than inheritance: `progress-wrap.mjs` records the private-field failure that made the
// difference matter, on run 45089801550.
const withProgress = createProgressWrapper(statsEndpoint);

/**
 * A competitor's own code, as one more arm.
 *
 * `--sut mem0` launches `tools/competitor-sut/mem0_driver.py` and treats it like any other provider, which is the
 * whole point: the reader, the judge, the data, the top-k and the budget are ours, and the only thing that differs
 * is whose memory system is answering. That is what makes the resulting number quotable rather than a vendor's
 * claim about their own configuration.
 *
 * The manifest is printed before any score, because a competitor's number without its commit and settings is the
 * same failure as one of ours without its arm name.
 */
const sutDriver = flag('--sut');
const sut = sutDriver === undefined ? null : await createSutProvider({ driver: sutDriver }); /**
 * A self-answering system has no retrieval-only column to fill, and building its store to prove that is not free.
 *
 * Mastra and MemCog both return `hits: []` from `search` by construction: their context is assembled while they
 * answer, and a hit list would be a context they never assembled, so the only recall they can report is 0.0% -- a
 * statement about the instrument rather than about them. Meanwhile the protocol runs `mode: isolated`, which resets
 * the store before every question, so each reading stage builds its own copy from scratch and the store this stage
 * builds is gone before anything reads it.
 *
 * Run 45011905117 paid for that twice: the retrieval-only stage spent ¥6.71 and 39 minutes on two questions, and
 * the reading stage immediately built the same two stores again. The skip is keyed on `answers` in the manifest
 * rather than on a workflow input, because it is a property of the system -- a flag would be one more thing a
 * dispatch can get wrong, and the manifest is already the driver's own declaration of its architecture.
 */
const unmeasuredSelfAnswerer = sut !== null && !readAnswers && sut.manifest.answers === true;
if (sut !== null && !unmeasuredSelfAnswerer)
  providers.push(withProgress(sut, dataset.questions.length));
/**
 * A system under test is read by default.
 *
 * `--sut` is a request to measure that system, and a run that ingested it, retrieved with it and then printed `—`
 * in its accuracy column has measured nothing -- which is what run 43170314351 did: its table carried `mem0` at
 * 100.0% recall and no `mem0` row in the reading table at all, because the default arm list predates the flag.
 * An explicit `--read-arms` still wins, so a caller can run the ingest for the recall column alone and say so.
 */
if (sut !== null && !unmeasuredSelfAnswerer && !READ_ARMS.includes(sut.name))
  READ_ARMS.push(sut.name);

/**
 * The shipped product, on the same loop as the competitors.
 *
 * `--sut` is the process-boundary path, and the product cannot take it: its memory is a library, and a driver
 * would have to re-implement `assembleMemory`, which is the defect this whole comparator exists to avoid. So it
 * arrives as one more in-process provider, built by the same module a workflow calls.
 *
 * Named by the caller (`--product cortex-product`) rather than switched on by a bare flag, because the row's
 * name is what appears in every later table and in `docs/MEASURE-COMPETITOR-MATCHED-MODEL.md`; a default would
 * make a typo'd dispatch silently publish under the registered arm's name.
 */
const productLabel = flag('--product');
const product =
  productLabel === undefined ? null : createProductProvider(process.env, { name: productLabel });
if (product !== null) {
  // Read by construction: a product arm that ingested and answered and then printed `—` in the accuracy column
  // would have paid for the most expensive row in the table and reported nothing about it.
  if (!READ_ARMS.includes(product.name)) READ_ARMS.push(product.name);
  providers.push(withProgress(product, dataset.questions.length));
  process.stderr.write(
    `[product] ${product.name}: build=${product.build}, reader=${process.env['SUT_LLM_MODEL'] ?? 'deepseek-chat'}` +
      `, embed=${process.env['ZHIPU_EMBED_MODEL'] ?? 'embedding-3'}` +
      `, proxy=${process.env['SUT_LLM_BASE_URL'] ?? '(none)'}\n`,
  );
}

let reader = null;
let judge = null;
if (readAnswers) {
  // A missing key has to fail loudly: a run that silently skipped the reading stage would print a table with no
  // accuracy column and be read as a run that measured accuracy.
  const llm = createLlmFromEnv(process.env);
  const grade = createLlmJudge(llm);
  reader = createProviderReader(llm, readerMode);
  judge = (question, answer) =>
    grade(
      question.question,
      answer,
      question.expected ?? '',
      toJudgeQuestionType(question.questionType ?? '', question.capability === 'ABS'),
    );
}

// Named once and printed from this binding: the footer used to repeat the string, so the two could drift.
const MODE = 'isolated';

// The reading stage's own bill, as the provider reported it. `@agentix-e/cortex-ai` already records every
// OpenAI-compatible response's `usage` block in a process-wide ledger; the delta across `measureRetrieval` is
// what the shared reader and the judge spent in this process. Without this snapshot a reading run's artifact
// had only the system-under-test meter (zero for a pure-embedding driver), so a pilot's reader+judge cost could
// only be projected, never quoted from the file. An in-process product arm's own calls land in the same ledger
// and are included here while the metering proxy also counts them; a system-under-test driver runs in its own
// process and is counted only by the proxy. Retrieval-only runs make no model calls and write no `llmUsage`.
const usageBefore = llmUsage();
const scores = await measureRetrieval(dataset, providers, {
  limit,
  mode: MODE,
  goldOf,
  ...(reader === null || judge === null ? {} : { answer: reader, judge, accuracyFor: READ_ARMS }),
});
const runLlmUsage = readAnswers ? usageDelta(usageBefore, llmUsage()) : null;

// The embedder cache reports its counters on the driver's `shutdown` response, so the arm is closed before the
// payload is assembled: that response is the only place the reuse rate and the billed embedding tokens exist.
// The provider keeps its counters after close, so the refusals/ingest getters printed below still answer.
if (sut !== null) {
  await sut.close();
  if (sut.embedCache !== null) {
    const sutScore = scores.find((entry) => entry.provider === sut.name);
    if (sutScore !== undefined) sutScore.embedCache = sut.embedCache;
  }
}

// The reader and judge are named by the model that actually ran, not by "deepseek": `comparability()` compares
// these strings, so a run whose configuration says `deepseek-chat` and whose calls went to `deepseek-v4-pro`
// would be graded A against a run it does not match.
// The temperature belongs in the name for the same reason the model does: `comparability()` compares these
// strings, and two runs whose requests differed by a sampling field are not the same reading. Before this line
// the workflow passed no temperature at all, so every row was served at the provider default while the artifact
// said nothing about it -- and the same control arm read twice moved two questions in twenty (run 43178388235).
// The mapping lives in `reader-identity.mjs` so it is testable without a dataset, a key or a model.
const model = process.env['DEEPSEEK_MODEL'] ?? 'deepseek-chat';
const temperature = readAnswers ? readTemperature(process.env) : null;
const readerName = readAnswers
  ? describeReaderIdentity({ model, mode: readerMode, temperature })
  : NO_READER;
const judgeName = readAnswers ? describeJudgeIdentity({ model, temperature }) : NO_READER;

const config = {
  dataset: `${dataset.name}/${dataset.questions.length}`,
  questions: dataset.questions.length,
  reader: readerName,
  judge: judgeName,
  judgePolicy: readAnswers ? 'longmemeval-official-per-type' : 'n/a',
  topK: limit,
  tokenBudget: 0,
  // This harness asks one question and grades one answer, so the rule is `single` by construction. It is stated
  // rather than defaulted because `comparability()` treats a differing rule as a hard difference: a competitor
  // figure produced any-of-k cannot be placed beside a number from here.
  scoring: 'single',
};

// One payload object for both outputs, so the file and stdout cannot describe different runs.
const payload = { config, scores, ...(runLlmUsage === null ? {} : { llmUsage: runLlmUsage }) };

if (jsonOut !== undefined) {
  // Written before the table so a crash in rendering cannot cost the artifact, and with the same object the
  // table is rendered from, so the two cannot describe different runs.
  writeFileSync(jsonOut, `${JSON.stringify(payload, null, 2)}\n`);
}

if (asJson) {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  // `process.exit` does not wait for stdout to drain, and a pipe buffer is 8 KiB. The failure this prevents is
  // silent and it happened: with one record per question the payload crossed 8 KiB, and every consumer read a
  // file that stopped mid-string at char 8190 -- a truncated JSON document rather than an error. The callback
  // form of `write` fires only once the chunk has been handed to the operating system, so awaiting it is what
  // makes exit safe here.
  //
  // Redirecting to a file did not show this, because a file write is synchronous; only a pipe does. That is why
  // it survived until a tool started piping the output.
  await new Promise((resolve, reject) => {
    process.stdout.write(body, (error) =>
      error === null || error === undefined ? resolve() : reject(error),
    );
  });
  process.exit(0);
}

const pad = (value, width) => String(value).padEnd(width);
const pct = (value) => `${(100 * value).toFixed(1)}%`;

process.stdout.write(
  `${readAnswers ? 'retrieval + reading' : 'retrieval-only'} comparison — ` +
    `${dataset.name}/${dataset.questions.length}\n`,
);
process.stdout.write(`${provenance}\n`);

// The competitor's own description of itself, printed before any number it produced. `notes` carries the driver's
// configuration — which embedder, whether the LLM ran at ingest — which is exactly what a reader needs in order to
// decide whether the row can be set beside a published figure at all.
if (sut !== null) {
  process.stdout.write(
    `system under test: ${sut.manifest.name} ${sut.manifest.version} (build=${sut.manifest.build}) — ` +
      `${sut.manifest.notes}\n`,
  );
  if (unmeasuredSelfAnswerer) {
    // Said out loud rather than left as an absent row: a table that simply omits a system someone asked for is the
    // failure this whole file is written against.
    process.stdout.write(
      `system under test: ${sut.manifest.name} answers its own questions, so this retrieval-only stage has no ` +
        `column to fill and nothing was ingested; the reading stage builds the store it needs.\n`,
    );
  }
}
process.stdout.write('\n');

process.stdout.write(
  `${pad('provider', 20)}${pad('build', 7)}${pad('recall@k', 10)}${pad('all-gold', 10)}${pad('mrr', 8)}${pad('acc', 9)}${pad('by', 6)}${pad('llm/q', 8)}${pad('~tok', 8)}unmeasurable\n`,
);
for (const score of scores) {
  // `~tok` is `meanContextChars / 4`, the same conversion `charsForTokens` applies to the budget, and it is the only
  // column here that can be set beside a vendor figure. It is a dash rather than a zero for a self-answering arm:
  // the field it reads is derived from hits, and that arm has none. `contextTokensCell` states the rule.
  const tokens = contextTokensCell(score);
  // `—` and `0.0%` are different cells. An arm that was not read has no accuracy; one that was read and got
  // everything wrong has zero, and collapsing the two would let a skipped stage read as a failed one.
  const acc =
    score.accuracy === null ? '—' : `${pct(score.accuracy)} (${score.correct}/${score.read})`;
  // A self-answering system has no ranked list to score: its retrieval *is* the navigation, and the pages it read
  // are a reasoning trace rather than a result set. Printing `0.0%` there would say "it found nothing", which is a
  // claim about the system made from a fact about the interface.
  const recall = score.answerer === 'self' ? '—' : pct(score.recallAtK);
  const allGold = score.answerer === 'self' ? '—' : pct(score.recallAllAtK);
  const mrr = score.answerer === 'self' ? '—' : score.mrr.toFixed(3);
  // The system's own model spend per question, which is the half of the cost axis a retrieval-only table cannot
  // show. `—` is "not measured", and it must not print `0`: a system whose spend was never observed is not free.
  const llmPerQuestion =
    score.usage === null
      ? '—'
      : String(
          Math.round(
            (score.usage.promptTokens + score.usage.completionTokens) / Math.max(score.measured, 1),
          ),
        );
  const who = score.answerer === 'none' ? '—' : score.answerer;
  process.stdout.write(
    `${pad(score.provider, 20)}${pad(score.build, 7)}${pad(recall, 10)}${pad(allGold, 10)}${pad(mrr, 8)}${pad(acc, 9)}${pad(who, 6)}${pad(llmPerQuestion, 8)}${pad(tokens, 8)}${score.unmeasurable}\n`,
  );
}

const capabilities = [
  ...new Set(scores.flatMap((score) => Object.keys(score.byCapability))),
].sort();
if (capabilities.length > 0) {
  process.stdout.write(
    `\n${pad('capability', 12)}${scores.map((score) => pad(score.provider, 20)).join('')}\n`,
  );
  for (const capability of capabilities) {
    // One rule for both halves of the cell, in `report-cells.mjs` beside the argument it inherits from the recall
    // columns above: a self-answering arm's `found` count is zero by construction, and printing it says
    // "found nothing" about a system that answered its questions.
    const cells = scores.map((score) => pad(capabilityCell(score, capability), 20));
    process.stdout.write(`${pad(capability, 12)}${cells.join('')}\n`);
  }
}

// What this stage is, named from the values that ran rather than from constants.
//
// The line used to read `k=${limit}, mode=isolated, reader/judge=none`: the last two are literals, and the second
// was false on every reading run. Run `45096017960` answered its thirty questions with `deepseek-chat` and graded
// them with `deepseek-chat` -- its own JSON says so -- while the footer under its table said `reader/judge=none`.
// A reader quoting that footer would describe a retrieval-only table, which is the one thing this stage is not.
//
// `comparability(config, config)` used to supply a grade here, and a value compared with itself can only ever be
// A: a check whose failure branch is unreachable. What is worth stating instead is the difference between this
// reading stage and a retrieval-only run of the same arms, because that difference is exactly what has to be
// accounted for when these numbers are placed beside the retrieval table. It is a fact about the two stages, and
// `differing` names it field by field.
const retrievalOnly = { ...config, reader: NO_READER, judge: NO_READER, judgePolicy: 'n/a' };
const versusRetrieval = comparability(config, retrievalOnly);
process.stdout.write(
  configurationLine({
    limit,
    mode: MODE,
    reader: config.reader,
    judge: config.judge,
    differing: versusRetrieval.differing,
  }),
);
// The provider's own usage for the shared reader and judge, printed beside the configuration they ran under.
// An unpriced call is shown because a response that carried no `usage` block is an unknown price, not free.
if (runLlmUsage !== null) {
  process.stdout.write(
    `\nmodel usage in this process: ${String(runLlmUsage.calls)} call(s), ` +
      `${String(runLlmUsage.promptTokens)} prompt token(s), ` +
      `${String(runLlmUsage.completionTokens)} completion token(s)` +
      ` (cache-hit prompt ${String(runLlmUsage.cacheHitPromptTokens)}, unpriced ${String(runLlmUsage.unpricedCalls)})\n`,
  );
}
process.stdout.write(
  '\nscope: lexical-reference covers ordering and the empty store; cortex-session covers admission, the\n' +
    'session budget, the relevance key and the hit order. Both declare build=none, so neither row was\n' +
    'produced by a model.\n',
);
process.stdout.write(
  dataPath === undefined
    ? `\nThis table is a pipeline check, not a result. Its floor is zero by construction, and its ceiling here is\n` +
        `reached: the synthetic corpus writes each fact as \`name attribute=value\`, so a term-overlap signal scores\n` +
        `the gold turn 1.0 by construction. The remaining gap to lexical-reference is its stopword-free tokeniser\n` +
        `(\`what\` in the question inflates its denominator) rather than a difference in retrieval quality. So\n` +
        `cortex-session reading 100% and 1.000 means the signal is wired, not that the system is at SOTA. A corpus\n` +
        `that can separate lexical systems has to come from outside this repository; see\n` +
        `docs/PLAN-COMPETITOR-HARNESS.md.\n`
    : `\nGold here is annotated (\`answer_session_ids\`), not derived, and the corpus is not one we wrote. What this\n` +
        `table still cannot say: a hit is counted when its session text contains a gold turn, so a provider that\n` +
        `returns whole sessions is scored on recall of evidence, not on answer accuracy. There is no reader and no\n` +
        `judge on this path, which is why the numbers are not comparable with a QA benchmark's accuracy.\n`,
);

// Two counts a score cannot carry. `refusals` is the system declining a search; `emptyResults` is it answering
// with nothing. Both are claims about the system and they point opposite ways — a run that collapsed them would
// turn a broken driver into a retrieval failure, which is the defect this repository keeps finding in its own
// instruments.
//
// `ingestSkips` is the third, and it is the one that produced a wrong number: on run 40519523383 mem0's vector
// store was built 1536 dimensions wide and fed 1024-dimension vectors, so every `add` failed with an
// `AssertionError`, every session was skipped, and the resulting empty index scored `0.0%` — a retrieval failure
// printed where there had been no retrieval. It is printed whenever it is non-zero, and the row above means
// nothing without it.
if (sut !== null) {
  process.stdout.write(
    `\nsystem under test: ${String(sut.refusals.length)} refusal(s), ` +
      `${String(sut.emptyResults)} empty result(s) of ${String(dataset.questions.length)} question(s).\n`,
  );
  for (const refusal of sut.refusals.slice(0, 5)) {
    process.stdout.write(`  — ${refusal.error}\n`);
  }
  // Printed whether or not anything was refused. The first version printed only when the skip count was
  // non-zero, which made "every session was stored" and "ingest was never called" the same output — the
  // collapse this whole section exists to prevent, one level down. Run 40614772262 (mem0, 100 questions,
  // 0 refusals) is the counter-example: it is a good run and its log cannot say so.
  process.stdout.write(
    `ingest: ${String(sut.ingestedSessions)} of ${String(sut.offeredSessions)} session(s) stored, ` +
      `${String(sut.ingestSkips.length)} refused.\n`,
  );
  for (const skip of sut.ingestSkips.slice(0, 5)) {
    process.stdout.write(`  — ${skip}\n`);
  }
  if (sut.embedCache !== null) {
    const cache = sut.embedCache;
    const rate =
      cache.reuseRate === null || cache.reuseRate === undefined
        ? 'n/a'
        : `${(Number(cache.reuseRate) * 100).toFixed(1)}%`;
    process.stdout.write(
      `embed cache: ${String(cache.cacheHits)} hit(s) of ${String(cache.served)} served (reuse rate ${rate}), ` +
        `${String(cache.upstreamCalls ?? 0)} upstream call(s), ${String(cache.promptTokens ?? 0)} prompt token(s), ` +
        `${String(cache.unpricedCalls ?? 0)} unpriced.\n`,
    );
  }
}
