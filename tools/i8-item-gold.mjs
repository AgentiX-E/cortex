#!/usr/bin/env node
/**
 * I8 stage one, anchor repair: annotate the gold item names of the 94 enumeration questions.
 *
 *     node tools/i8-item-gold.mjs --dataset data/longmemeval_s_cleaned.json --out tools/i8-item-gold.json \
 *         [--budget-cny 5] [--model deepseek-chat] [--max-tokens 1200] [--dry-run]
 *
 * ## Why a second anchor file exists
 *
 * The first gate (`tools/candidate-coverage.mjs`) asked whether a value-shaped extractor contained the
 * anchors it derived from the gold *answer string*. On this population 80 of 94 answers are a count, a
 * sum or a duration (`3`, `$185`, `8 days`) -- a derived value, not an item -- so that check measured
 * "does the number appear in the evidence" and reported 45.7%. The plan's gate is written about gold
 * *item names*: the things the question asks the reader to enumerate, whose count the answer states.
 * This tool produces that file: one annotator call per question, an independent model given the
 * question, the gold answer and the gold sessions, asked to list the items as verbatim phrases.
 *
 * ## What the annotator sees, and what it never sees
 *
 * The annotator is shown the question, the gold answer and the `answer_session_ids` sessions only. It
 * is shown the gold answer on purpose: this is a label, not a prediction, and the answer constrains
 * the label (`count` => `len(items) == answer`, checked by the `countConsistent` field). No extractor
 * candidate and no coverage reading is ever placed in the prompt -- the annotator cannot be shaped by
 * the instrument that will later be scored against its labels. The annotator's model, temperature
 * (0), prompt and budget ceiling are written in `docs/PREREGISTRATION-I8-ITEM-GOLD.md` before this
 * file is run.
 *
 * ## What is recorded per question, and why nothing is repaired silently
 *
 * Every call records the raw answer's parse outcome, every item with its *grounded* flag (its
 * normalised token sequence appears contiguously in the gold sessions), and `countConsistent` when
 * the relation is `count` on an integer answer. An item that does not ground is kept with
 * `grounded: false` rather than dropped: dropping it would make the file look cleaner than the
 * annotator was, and the pre-registration's F3 threshold is a statement about the file as produced.
 * A parse failure stays in the file as `parseOk: false`; a budget stop keeps the unfinished questions
 * out of `questions` and sets `meta.budgetStopped`, so a partial file cannot be mistaken for a full
 * annotation.
 *
 * ## Cost
 *
 * Priced with the repository's DeepSeek rate card before every call (`canAffordCall` over the
 * `estimateTokenUpperBound` prompt estimate and the full completion ceiling) and re-derived from the
 * usage ledger after it (`observeUsage` -> `estimateCallCostCny`). A call that does not fit
 * `--budget-cny` is not sent and the arm stops; `meta.complete` is then false.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path, { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { classifyQuestionShape } from '../packages/cortex-memory/dist/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

/** The system line: one JSON object, no prose. Kept short so every prompt starts the same way. */
export const SYSTEM_PROMPT =
  'You label the gold items a memory benchmark question enumerates. ' +
  'Reply with one JSON object and nothing else.';

/** The item rules, fixed in the pre-registration before any call was made. */
export const ITEM_RULES = [
  'Rules for the JSON object:',
  '- "relation" is one of: "count" (the answer is the number of distinct items, so list exactly that many items),',
  '  "sum" (the answer is a total of quantities, so list the entries that are added together),',
  '  "argmax" (the question picks the largest, most or best among candidates, so list the competing candidates),',
  '  "other" (none of the above; list the items the question is about, or [] if there are none).',
  '- Every item is a short phrase of 1 to 6 words copied verbatim from a user or assistant message above,',
  '  with no leading article and no parenthetical notes. Prefer the wording the message itself uses.',
  '- If the relation is "count" and the gold answer is an integer, the list must have exactly that many items.',
  '- Do not explain.',
  'Return only: {"relation": "count" | "sum" | "argmax" | "other", "items": ["..."]}',
].join('\n');

/** The 94-question population: multi-session, non-abstention, enumeration by the product's classifier. */
export function selectEnumeration(dataset) {
  return dataset.filter(
    (entry) =>
      entry.question_type === 'multi-session' &&
      !String(entry.question_id).endsWith('_abs') &&
      classifyQuestionShape(String(entry.question)) === 'enumeration',
  );
}

/** The gold-session turns in order: each carries its session label and its own content. */
export function goldTurns(entry) {
  const wanted = new Map((entry.answer_session_ids ?? []).map((id, index) => [id, index]));
  const turns = [];
  const sessions = entry.haystack_sessions ?? [];
  const ids = entry.haystack_session_ids ?? [];
  const dates = entry.haystack_dates ?? [];
  for (let index = 0; index < sessions.length; index += 1) {
    const id = String(ids[index] ?? '');
    if (!wanted.has(id)) continue;
    const label = `[session ${wanted.get(id) + 1}${dates[index] ? ` | ${dates[index]}` : ''}]`;
    for (const turn of sessions[index]) {
      turns.push({ label, role: turn.role, content: String(turn.content) });
    }
  }
  return turns;
}

/** The gold sessions as text: `[session k | date]` lines followed by `role: content` turns. */
export function goldEvidence(entry) {
  const blocks = [];
  let current = null;
  for (const turn of goldTurns(entry)) {
    if (current === null || current.label !== turn.label) {
      if (current !== null) blocks.push(current.lines.join('\n'));
      current = { label: turn.label, lines: [turn.label] };
    }
    current.lines.push(`${turn.role}: ${turn.content}`);
  }
  if (current !== null) blocks.push(current.lines.join('\n'));
  return blocks.join('\n\n');
}

/** The prompt text sent to the annotator for one question. Exported so a test can pin its shape. */
export function buildPrompt(entry) {
  const answer = typeof entry.answer === 'string' ? entry.answer : String(entry.answer);
  const user = [
    `Question: ${String(entry.question)}`,
    `Gold answer: ${answer}`,
    '',
    'Gold evidence (the sessions the gold answer was derived from):',
    goldEvidence(entry),
    '',
    ITEM_RULES,
  ].join('\n');
  return { system: SYSTEM_PROMPT, user, text: `${SYSTEM_PROMPT}\n\n${user}` };
}

/** Normalised alphanumeric tokens of a phrase, lowercased: the unit every containment test uses. */
export function phraseTokens(text) {
  return String(text)
    .toLowerCase()
    .split(/[^a-z0-9$%]+/)
    .filter((token) => token.length > 0);
}

/** Whether `needle` appears contiguously inside `haystack` as token lists. */
export function containsTokens(haystack, needle) {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) continue outer;
    }
    return true;
  }
  return false;
}

/** Parse one annotator reply. Returns `{ parseOk, relation, items, note }`; never throws. */
export function parseAnnotation(content) {
  const source = String(content ?? '').trim();
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : source).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return { parseOk: false, note: 'no JSON object in the reply' };
  let parsed;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch (error) {
    return { parseOk: false, note: `invalid JSON: ${error.message}` };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { parseOk: false, note: 'the reply is not one JSON object' };
  }
  const relation = typeof parsed.relation === 'string' ? parsed.relation.trim().toLowerCase() : '';
  if (!['count', 'sum', 'argmax', 'other'].includes(relation)) {
    return { parseOk: false, note: `unknown relation ${JSON.stringify(parsed.relation)}` };
  }
  if (!Array.isArray(parsed.items) || parsed.items.some((item) => typeof item !== 'string')) {
    return { parseOk: false, note: 'items is not a list of strings' };
  }
  const items = parsed.items.map((item) => item.trim()).filter((item) => item.length > 0);
  return { parseOk: true, relation, items, note: '' };
}

/**
 * One question's record: the annotation plus the two checks that make it usable as a label.
 *
 * Grounding is checked **per turn**, not against the flattened session text: an item must be
 * copied verbatim from one message, and flattening turns to one token stream would join the last
 * word of one message to the first of the next and ground a phrase that no message states.
 */
export function annotateRecord(entry, replyContent) {
  const answer = typeof entry.answer === 'string' ? entry.answer : String(entry.answer);
  const turnTokens = goldTurns(entry).map((turn) => phraseTokens(turn.content));
  const parsed = parseAnnotation(replyContent);
  if (!parsed.parseOk) {
    return {
      id: entry.question_id,
      question: String(entry.question),
      answer,
      parseOk: false,
      note: parsed.note,
      relation: null,
      items: [],
      countConsistent: null,
    };
  }
  const items = parsed.items.map((text) => {
    const tokens = phraseTokens(text);
    return { text, grounded: turnTokens.some((tokensOfTurn) => containsTokens(tokensOfTurn, tokens)) };
  });
  const integerAnswer = /^\d+$/.test(answer.trim()) ? Number(answer.trim()) : null;
  const countConsistent =
    parsed.relation === 'count' && integerAnswer !== null ? items.length === integerAnswer : null;
  return {
    id: entry.question_id,
    question: String(entry.question),
    answer,
    parseOk: true,
    note: parsed.note,
    relation: parsed.relation,
    items,
    countConsistent,
  };
}

/** The summary the quality gates F1–F3 of the pre-registration read. Never throws on empty input. */
export function summarize(records) {
  const questions = records.length;
  const parsed = records.filter((record) => record.parseOk).length;
  const allItems = records.flatMap((record) => record.items);
  const grounded = allItems.filter((item) => item.grounded).length;
  const countRecords = records.filter((record) => record.countConsistent !== null);
  const consistent = countRecords.filter((record) => record.countConsistent === true).length;
  const allGrounded = records.filter(
    (record) => record.items.length > 0 && record.items.every((item) => item.grounded),
  ).length;
  return {
    questions,
    parsed,
    parseRate: questions === 0 ? 0 : parsed / questions,
    items: allItems.length,
    grounded,
    groundedRate: allItems.length === 0 ? 0 : grounded / allItems.length,
    questionsAllGrounded: allGrounded,
    countQuestions: countRecords.length,
    countConsistent: consistent,
    countRate: countRecords.length === 0 ? 0 : consistent / countRecords.length,
    relations: ['count', 'sum', 'argmax', 'other'].reduce((counts, relation) => {
      counts[relation] = records.filter((record) => record.relation === relation).length;
      return counts;
    }, {}),
  };
}

function parseArgs(argv) {
  const options = {
    dataset: 'data/longmemeval_s_cleaned.json',
    out: null,
    budgetCny: 5,
    model: 'deepseek-chat',
    maxTokens: 1200,
    dryRun: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dataset') options.dataset = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--budget-cny') options.budgetCny = Number(argv[++index]);
    else if (arg === '--model') options.model = argv[++index];
    else if (arg === '--max-tokens') options.maxTokens = Number(argv[++index]);
    else if (arg === '--dry-run') options.dryRun = true;
    else throw new Error(`unknown argument ${JSON.stringify(arg)}`);
  }
  if (!Number.isFinite(options.budgetCny) || options.budgetCny < 0) {
    throw new Error('--budget-cny must be a non-negative number');
  }
  if (!Number.isFinite(options.maxTokens) || options.maxTokens <= 0) {
    throw new Error('--max-tokens must be a positive number');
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

  const prompts = entries.map((entry) => buildPrompt(entry));
  const meta = {
    arm: 'i8-item-gold',
    model: options.model,
    temperature: 0,
    maxCompletionTokens: options.maxTokens,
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
    complete: false,
    errors: [],
  };

  if (options.dryRun) {
    meta.complete = false;
    meta.note = 'dry run: prompts were built and no call was made';
    const output = {
      what: 'Gold item names for the 94 enumeration questions of LongMemEval-S (MR, non-abstention)',
      tool: 'tools/i8-item-gold.mjs',
      dataset: path.basename(options.dataset),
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
    throw new Error('DEEPSEEK_API_KEY is required for the annotation arm');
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
      if (
        !llms.canAffordCall(meta.spentCny, meta.budgetCny, promptEstimate, options.maxTokens, rates)
      ) {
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
      const record = annotateRecord(entries[index], reading.content);
      if (!record.parseOk) meta.parseFailures += 1;
      records.push(record);
    }
  } finally {
    restore();
  }

  meta.complete = !stopped && meta.failedCalls === 0 && records.length === entries.length;
  const summary = summarize(records);
  const output = {
    what: 'Gold item names for the 94 enumeration questions of LongMemEval-S (MR, non-abstention)',
    tool: 'tools/i8-item-gold.mjs',
    dataset: path.basename(options.dataset),
    meta,
    summary,
    questions: records,
  };
  mkdirSync(dirname(resolve(options.out)), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(output, null, 2)}\n`);
  process.stdout.write(
    [
      `questions    : ${summary.questions} (annotated ${records.length}/${entries.length})`,
      `parse        : ${summary.parsed}/${summary.questions} (${(summary.parseRate * 100).toFixed(1)}%)`,
      `grounded     : ${summary.grounded}/${summary.items} items (${(summary.groundedRate * 100).toFixed(1)}%)`,
      `count check  : ${summary.countConsistent}/${summary.countQuestions} (${(summary.countRate * 100).toFixed(1)}%)`,
      `relations    : ${JSON.stringify(summary.relations)}`,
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
