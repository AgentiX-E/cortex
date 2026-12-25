#!/usr/bin/env node
/**
 * I8 stage one, second candidate generator: model-side candidate items for the 94 enumeration questions.
 *
 *     node tools/i8-model-candidates.mjs --dataset data/longmemeval_s_cleaned.json \
 *         --out tools/i8-model-candidates.json [--budget-cny 5] [--model deepseek-chat] \
 *         [--max-tokens 1024] [--run-id 123456] [--dry-run]
 *
 * ## Why this file exists
 *
 * The first two gates measured a deterministic extractor against the annotated gold item names and read
 * 41.5% (item segments) and 88.3% (whole clauses, with the compression gone). Both are the same failure:
 * the candidate *generator* is lexical, and an item like `pair of boots` or `projects I led` is a phrase
 * a closed-class split cannot keep whole. The next candidate generator therefore has to be a reader
 * (`docs/PREREGISTRATION-I8-MODEL-CANDIDATES.md`, written before this file was run): the model sees the
 * question and the gold sessions, and returns a bounded list of verbatim candidate items.
 *
 * ## What the extractor sees, and what it never sees
 *
 * The question, the `answer_session_ids` sessions as `[session k | date]` blocks, and the rule block.
 * It does **not** see the gold answer and it does not see the gold item file: coverage is measured
 * afterwards, by `tools/model-candidate-coverage.mjs`, against labels produced by a different run.
 * The prompt is exported and its shape pinned by tests, so a future edit that adds the answer string
 * fails the build rather than quietly turning a prediction into a lookup.
 *
 * ## The bound, and why it is enforced twice
 *
 * The candidate list is what a verdict prompt would carry, so its size is part of the contract: at most
 * `CANDIDATE_CAP` (32) items, each a verbatim contiguous phrase of 1-10 words. The rule states the cap
 * to the model; the parser also enforces it by keeping the first 32 and marking `overCap: true`. A reply
 * that ignores the rule is therefore visible in the file (`summary.overCap`) rather than either rejected
 * as a parse failure or allowed to make the compression column meaningless. Truncating after the fact is
 * recorded as a cap violation, not repaired silently -- the pre-registration's M2 is a statement about
 * the replies as produced.
 *
 * ## Cost
 *
 * Priced with the repository's DeepSeek rate card before every call (`canAffordCall` over
 * `estimateTokenUpperBound` and the completion ceiling) and re-derived from the usage ledger after it.
 * A call that does not fit `--budget-cny` is not sent and the arm stops.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path, { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { classifyQuestionShape } from '../packages/cortex-memory/dist/index.js';
import { goldEvidence, selectEnumeration } from './i8-item-gold.mjs';
import { itemCandidatesByQuestion } from './item-coverage.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

/** The pre-registered cap on candidate items per question. */
export const CANDIDATE_CAP = 32;

/** One JSON object, no prose: the same shape the annotator uses, so one parser tests both. */
export const SYSTEM_PROMPT =
  'You list the candidate items a memory benchmark question asks a reader to enumerate. ' +
  'Reply with one JSON object and nothing else.';

/**
 * The candidate rules, fixed in the pre-registration before any call was made.
 *
 * v2 (docs/PREREGISTRATION-I8-MODEL-CANDIDATES-V2.md) adds two clauses to the rules that ran as run
 * `51201337385`: one item per entry at the grain of the question (never "8 courses" where the gold
 * lists each course) and the whole mentioning phrase with its verb and amounts. Both come from the
 * diagnosis of that run's 44 missed gold items; both are pinned by
 * `test_the_candidate_rules_ask_for_item_grain_and_the_whole_mentioning_phrase`.
 */
export const CANDIDATE_RULES = [
  'Rules for the JSON object:',
  `- "items" is a list of at most ${CANDIDATE_CAP} short phrases.`,
  '- Each phrase is 1 to 15 words copied verbatim, as a contiguous phrase, from the messages above;',
  '  do not paraphrase, and do not add parenthetical notes.',
  '- List the items the question asks about: for a count, every distinct thing that could be counted;',
  '  for a total, every entry that could be added up; for a largest/most/best question, every',
  '  competing candidate; otherwise the thing the question is about.',
  '- One item per entry, at the grain of the question: when the question counts named things',
  '  (courses, trips, purchases, people, games), name each distinct one separately, never as a',
  '  group such as "8 courses" or "a few trips".',
  '- Quote the whole phrase that mentions the item, including the words around it that tie it to',
  '  the question: keep its verb, amounts, durations and dates (for example "paid $20 to attend",',
  '  "drove for five hours"), rather than an isolated noun.',
  '- Include every plausible candidate that the messages mention in connection with the question,',
  '  even if you are unsure whether it belongs; a later pass decides what counts.',
  '- Do not include unrelated things from the messages.',
  'Return only: {"items": ["...", "..."]}',
].join('\n');

/** The prompt for one question: question, gold sessions, rules. No gold answer. */
export function buildPrompt(entry) {
  const user = [
    `Question: ${String(entry.question)}`,
    '',
    'Reference sessions (the sessions of the conversation to search):',
    goldEvidence(entry),
    '',
    CANDIDATE_RULES,
  ].join('\n');
  return { system: SYSTEM_PROMPT, user, text: `${SYSTEM_PROMPT}\n\n${user}` };
}

/**
 * The selection rules, for `--mode select` (docs/PREREGISTRATION-I8-SELECTION.md).
 *
 * The union of the deterministic and model-side lists covers 90.4% of the questions at 1,082
 * candidates a question, and the union reading named the missing piece: a rule that keeps the
 * candidates that cover and drops the rest. This interface asks the reader to be that rule: the same
 * cap and the same JSON shape as the extractor, but the model chooses from a list instead of reading
 * the sessions.
 */
export const SELECTION_RULES = [
  'Rules for the JSON object:',
  `- "items" is a list of at most ${CANDIDATE_CAP} candidates chosen from the list above.`,
  '- Each item is copied verbatim from the candidate list; a shorter contiguous sub-phrase of a',
  '  listed candidate is allowed when the sub-phrase alone is the item. Do not invent candidates.',
  '- Choose every candidate that could be an item the question asks about: for a count, every',
  '  distinct thing that could be counted; for a total, every entry that could be added up; for a',
  '  largest/most/best question, every competing candidate; otherwise the thing the question is about.',
  '- When unsure whether a candidate belongs, include it; a later pass decides what counts.',
  '- Do not include candidates unrelated to the question.',
  'Return only: {"items": ["...", "..."]}',
].join('\n');

/** The prompt for one question in `--mode select`: question, candidate list, selection rules. */
export function buildSelectionPrompt(entry, candidates) {
  const user = [
    `Question: ${String(entry.question)}`,
    '',
    `Candidate list (${candidates.length} spans, verbatim from the sessions of the conversation):`,
    candidates.join(', '),
    '',
    SELECTION_RULES,
  ].join('\n');
  return { system: SYSTEM_PROMPT, user, text: `${SYSTEM_PROMPT}\n\n${user}` };
}

/**
 * The union candidate list for every enumeration question: deterministic spans plus the model-side v2
 * list, de-duplicated by value in that order. De-duplication changes no containment and shortens the
 * prompt; the union reading (`docs/MEASURE-I8-UNION-GATE.md`) kept the duplicates only because a union
 * is not a selection rule.
 */
export function unionCandidateMap(dataset, modelCandidates) {
  const deterministic = itemCandidatesByQuestion(dataset);
  const model = new Map(
    (modelCandidates?.questions ?? []).map((question) => [String(question.id), question.items ?? []]),
  );
  const union = new Map();
  for (const id of deterministic.keys()) {
    const seen = new Set();
    const list = [];
    for (const value of [...(deterministic.get(id) ?? []), ...(model.get(String(id)) ?? [])]) {
      const text = String(value);
      if (seen.has(text)) continue;
      seen.add(text);
      list.push(text);
    }
    union.set(String(id), list);
  }
  return union;
}

/**
 * Parse one extractor reply. Returns `{ parseOk, overCap, items, note }`; never throws.
 *
 * Strict on the shape the rule block asks for: one JSON object whose `items` is a list of strings.
 * Empty strings are dropped; more than `cap` items are truncated to the first `cap` and reported as
 * `overCap`, so the cap violation stays countable.
 */
export function parseCandidates(content, cap = CANDIDATE_CAP) {
  const source = String(content ?? '').trim();
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : source).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return { parseOk: false, overCap: false, items: [], note: 'no JSON object in the reply' };
  let parsed;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch (error) {
    return { parseOk: false, overCap: false, items: [], note: `invalid JSON: ${error.message}` };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { parseOk: false, overCap: false, items: [], note: 'the reply is not one JSON object' };
  }
  if (!Array.isArray(parsed.items) || parsed.items.some((item) => typeof item !== 'string')) {
    return { parseOk: false, overCap: false, items: [], note: 'items is not a list of strings' };
  }
  const all = parsed.items.map((item) => item.trim()).filter((item) => item.length > 0);
  const overCap = all.length > cap;
  const items = overCap ? all.slice(0, cap) : all;
  return { parseOk: true, overCap, items, note: '' };
}

/** Characters of the candidate block as a verdict prompt would carry it: `", "`-joined. */
export function candidateChars(items) {
  return items.join(', ').length;
}

/** One question's record: the parsed reply, the cap flag and the candidate block size. */
export function candidateRecord(entry, replyContent) {
  const parsed = parseCandidates(replyContent);
  return {
    id: entry.question_id,
    question: String(entry.question),
    parseOk: parsed.parseOk,
    overCap: parsed.overCap,
    note: parsed.note,
    items: parsed.items,
    candidateChars: candidateChars(parsed.items),
  };
}

/** The run summary the pre-registration's gates read. Never throws on empty input. */
export function summarize(records) {
  const questions = records.length;
  const parsed = records.filter((record) => record.parseOk).length;
  const overCap = records.filter((record) => record.overCap).length;
  const candidates = records.map((record) => (record.parseOk ? record.items.length : 0));
  const sorted = [...candidates].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const medianCandidates =
    sorted.length === 0
      ? 0
      : sorted.length % 2 === 1
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2;
  const chars = records.map((record) => record.candidateChars ?? 0).sort((left, right) => left - right);
  const medianChars =
    chars.length === 0
      ? 0
      : chars.length % 2 === 1
        ? chars[middle]
        : (chars[middle - 1] + chars[middle]) / 2;
  return {
    questions,
    parsed,
    parseRate: questions === 0 ? 0 : parsed / questions,
    overCap,
    overCapRate: questions === 0 ? 0 : overCap / questions,
    candidates: candidates.reduce((sum, value) => sum + value, 0),
    medianCandidates,
    medianCandidateChars: medianChars,
  };
}

function parseArgs(argv) {
  const options = {
    dataset: 'data/longmemeval_s_cleaned.json',
    out: null,
    budgetCny: 5,
    model: 'deepseek-chat',
    maxTokens: 1024,
    runId: null,
    dryRun: false,
    mode: 'extract',
    modelCandidates: join(HERE, 'i8-model-candidates-v2.json'),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dataset') options.dataset = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--budget-cny') options.budgetCny = Number(argv[++index]);
    else if (arg === '--model') options.model = argv[++index];
    else if (arg === '--max-tokens') options.maxTokens = Number(argv[++index]);
    else if (arg === '--run-id') options.runId = argv[++index];
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--mode') options.mode = argv[++index];
    else if (arg === '--model-candidates') options.modelCandidates = argv[++index];
    else throw new Error(`unknown argument ${JSON.stringify(arg)}`);
  }
  if (!Number.isFinite(options.budgetCny) || options.budgetCny < 0) {
    throw new Error('--budget-cny must be a non-negative number');
  }
  if (!Number.isFinite(options.maxTokens) || options.maxTokens <= 0) {
    throw new Error('--max-tokens must be a positive number');
  }
  if (options.mode !== 'extract' && options.mode !== 'select') {
    throw new Error('--mode must be extract or select');
  }
  return options;
}

async function loadModule(pathname, label) {
  try {
    return await import(pathToFileURL(pathname).href);
  } catch (error) {
    throw new Error(`cannot load ${label} at ${pathname}; run \`pnpm build\` first: ${error.message}`);
  }
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.out === null) throw new Error('--out is required');
  const dataset = JSON.parse(readFileSync(options.dataset, 'utf8'));
  if (!Array.isArray(dataset)) throw new Error(`${options.dataset} is not a JSON array`);
  const entries = selectEnumeration(dataset);
  const selecting = options.mode === 'select';
  const union = selecting
    ? unionCandidateMap(dataset, JSON.parse(readFileSync(options.modelCandidates, 'utf8')))
    : null;

  const prompts = entries.map((entry) =>
    selecting
      ? buildSelectionPrompt(entry, union.get(String(entry.question_id)) ?? [])
      : buildPrompt(entry),
  );
  const meta = {
    arm: selecting ? 'i8-select' : 'i8-model-candidates',
    ...(selecting ? { mode: 'select', candidateSource: 'deterministic+model-v2 union (de-duplicated)' } : {}),
    model: options.model,
    temperature: 0,
    maxCompletionTokens: options.maxTokens,
    candidateCap: CANDIDATE_CAP,
    budgetCny: options.budgetCny,
    population: entries.length,
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    spentCny: 0,
    failedCalls: 0,
    budgetStopped: 0,
    parseFailures: 0,
    truncated: 0,
    overCap: 0,
    complete: false,
    errors: [],
  };
  if (selecting) {
    const sizes = [...union.values()].map((list) => list.length).sort((a, b) => a - b);
    meta.candidateCounts = {
      min: sizes[0] ?? 0,
      median: sizes.length === 0 ? 0 : sizes[Math.floor(sizes.length / 2)],
      max: sizes[sizes.length - 1] ?? 0,
    };
  }

  const what = selecting
    ? 'Model-side selection from the union candidate list for the 94 enumeration questions of LongMemEval-S (MR, non-abstention)'
    : 'Model-side candidate items for the 94 enumeration questions of LongMemEval-S (MR, non-abstention)';
  if (options.dryRun) {
    meta.complete = false;
    meta.note = 'dry run: prompts were built and no call was made';
    const output = {
      what,
      tool: 'tools/i8-model-candidates.mjs',
      dataset: path.basename(options.dataset),
      ...(options.runId === null ? {} : { runId: options.runId }),
      meta,
      summary: null,
      questions: [],
    };
    mkdirSync(dirname(resolve(options.out)), { recursive: true });
    writeFileSync(options.out, `${JSON.stringify(output, null, 2)}\n`);
    process.stdout.write(`dry run: ${entries.length} prompts built, 0 calls\n`);
    return output;
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (apiKey === undefined || apiKey.trim() === '') {
    throw new Error('DEEPSEEK_API_KEY is required for the extraction arm');
  }
  const ai = await loadModule(join(REPO, 'packages', 'cortex-ai', 'dist', 'index.js'), 'cortex-ai');
  const llms = await loadModule(
    join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-llms4ol.js'),
    'cortex-eval budget helpers',
  );
  const rates = llms.llms4olDeepSeekRates(options.model);
  const llm = new ai.OpenAICompatibleLLM({
    baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
    apiKey,
    model: options.model,
  });
  const tally = ai.createUsageTally();
  const restore = ai.observeUsage((usage, truncated, call) => tally.record(usage, truncated, call));

  const records = [];
  let stopped = false;
  try {
    for (let index = 0; index < entries.length; index += 1) {
      const prompt = prompts[index];
      const promptEstimate = llms.estimateTokenUpperBound(prompt.text);
      if (!llms.canAffordCall(meta.spentCny, meta.budgetCny, promptEstimate, options.maxTokens, rates)) {
        meta.budgetStopped += 1;
        stopped = true;
        break;
      }
      const before = tally.snapshot();
      let reading;
      try {
        reading = await llm.completeReading(prompt.text, {
          temperature: 0,
          maxTokens: options.maxTokens,
        });
      } catch (error) {
        meta.failedCalls += 1;
        meta.errors.push(`${entries[index].question_id}: ${error.message}`);
        continue;
      }
      meta.calls += 1;
      const after = tally.snapshot();
      meta.promptTokens += after.promptTokens - before.promptTokens;
      meta.completionTokens += after.completionTokens - before.completionTokens;
      meta.spentCny = llms.estimateCallCostCny(meta.promptTokens, meta.completionTokens, rates);
      if (reading.finishReason === 'length') meta.truncated += 1;
      const record = candidateRecord(entries[index], reading.content);
      if (!record.parseOk) meta.parseFailures += 1;
      if (record.overCap) meta.overCap += 1;
      records.push(record);
    }
  } finally {
    restore();
  }

  meta.complete = !stopped && meta.failedCalls === 0 && records.length === entries.length;
  const summary = summarize(records);
  const output = {
    what,
    tool: 'tools/i8-model-candidates.mjs',
    dataset: path.basename(options.dataset),
    ...(options.runId === null ? {} : { runId: options.runId }),
    meta,
    summary,
    questions: records,
  };
  mkdirSync(dirname(resolve(options.out)), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(output, null, 2)}\n`);
  process.stdout.write(
    [
      `questions    : ${summary.questions} (answered ${records.length}/${entries.length})`,
      `parse        : ${summary.parsed}/${summary.questions} (${(summary.parseRate * 100).toFixed(1)}%)`,
      `over cap     : ${summary.overCap}/${summary.questions} (${(summary.overCapRate * 100).toFixed(1)}%), cap ${CANDIDATE_CAP}`,
      `candidates   : ${summary.candidates} total, median ${summary.medianCandidates}, median chars ${summary.medianCandidateChars}`,
      `calls/tokens : ${meta.calls} calls, ${meta.promptTokens} prompt + ${meta.completionTokens} completion tokens`,
      `spent        : CNY ${meta.spentCny.toFixed(6)} of budget ${meta.budgetCny} (stopped=${meta.budgetStopped}, failed=${meta.failedCalls}, parseFailures=${meta.parseFailures})`,
      `complete     : ${meta.complete}`,
    ].join('\n') + '\n',
  );
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}

