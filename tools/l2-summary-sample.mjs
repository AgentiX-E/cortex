#!/usr/bin/env node
/**
 * L2 summary sample: 50 sessions, DeepSeek `deepseek-chat`, hard CNY cap.
 *
 * `DESIGN-LAYERED-MEMORY.md` §7.2 prices a full-corpus ingest at ~150-175 CNY and a lazy pass at
 * `k` times a per-session price, with `k` now measured by `tools/measure-lazy-reach.mjs`. Before any
 * larger dispatch, this sample answers one question for a bounded price: does a model summary carry
 * the content of a session better than the zero-cost extractive producer, and what does it cost per
 * session in actual tokens?
 *
 * The budget guard prices every call at the repository's conservative peak rates (2 CNY/M prompt,
 * 8 CNY/M completion, `llms4olDeepSeekRates`), refusing the call when it would cross `--budget-cny`.
 * The report also prints the same tokens at the published 2/3 schedule so a reader can see both.
 *
 * Fidelity is measured deterministically, with no second model in the loop: `term recall` is the
 * share of distinct content terms of the source turns that appear as terms in the summary, and
 * `number recall` is the share of distinct numeric tokens the summary keeps. The extractive producer
 * is scored on the same sessions with the same ceiling, so the sample reads as a paired comparison.
 *
 * Usage:
 *   node tools/l2-summary-sample.mjs --dataset <longmemeval_s_cleaned.json> --out <report.json>
 *        [--sessions 50] [--budget-cny 2] [--model deepseek-chat] [--dry-run]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTokenizer } from '../packages/cortex-core/dist/index.js';
import { extractiveSessionSummary, digestOfText } from '../packages/cortex-memory/dist/index.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const key = process.argv[index];
  if (key.startsWith('--')) {
    const next = process.argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      args.set(key.slice(2), true);
    } else {
      args.set(key.slice(2), next);
      index += 1;
    }
  }
}
const datasetPath = args.get('dataset');
const outPath = args.get('out');
if (typeof datasetPath !== 'string' || typeof outPath !== 'string') {
  console.error(
    'usage: node tools/l2-summary-sample.mjs --dataset <file> --out <file> [--sessions 50] [--budget-cny 2] [--dry-run]',
  );
  process.exit(2);
}
const sessionCount = Number(args.get('sessions') ?? 50);
const budgetCny = Number(args.get('budget-cny') ?? 2);
const model = String(args.get('model') ?? 'deepseek-chat');
const dryRun = args.has('dry-run');
const summaryChars = 1200;
const maxTranscriptChars = 12_000;
const maxCompletionTokens = 240;

const SYSTEM_PROMPT =
  'You summarise one conversation session for later question answering. Keep every fact, name, ' +
  'number, date, place and stated preference; write it as a compact plain-text note, one item per ' +
  'line, at most 120 words. Do not add facts that are not in the session. Output plain text only.';

const tokenizer = createTokenizer();
const STOPWORDS = new Set(
  'the and for that with this from have has had was were are you your they them their what when where which who how did does doing about into over under just very also then than there here been being will would could should can may might must not but our out off all any some more most other only own same too such'.split(
    ' ',
  ),
);

function contentTermsOf(text) {
  const terms = new Set();
  for (const term of tokenizer.terms(text)) {
    if (term.length < 3) continue;
    if (STOPWORDS.has(term)) continue;
    if (/^[0-9]+$/.test(term)) continue;
    terms.add(term);
  }
  return terms;
}

function numbersOf(text) {
  return new Set(text.match(/[0-9]+(?:\.[0-9]+)?/g) ?? []);
}

function score(sourceText, summaryText) {
  const sourceTerms = contentTermsOf(sourceText);
  const summaryTerms = contentTermsOf(summaryText);
  let covered = 0;
  for (const term of sourceTerms) if (summaryTerms.has(term)) covered += 1;
  const sourceNumbers = numbersOf(sourceText);
  const summaryNumbers = numbersOf(summaryText);
  let numbersKept = 0;
  for (const number of sourceNumbers) if (summaryNumbers.has(number)) numbersKept += 1;
  return {
    sourceTerms: sourceTerms.size,
    termRecall: sourceTerms.size === 0 ? 1 : covered / sourceTerms.size,
    sourceNumbers: sourceNumbers.size,
    numberRecall: sourceNumbers.size === 0 ? 1 : numbersKept / sourceNumbers.size,
  };
}

const dataset = JSON.parse(readFileSync(datasetPath, 'utf8'));

// One entry per distinct session id, first occurrence wins. The sample takes evenly spaced ids from
// the sorted list, so it is deterministic and spans every capability rather than the first haystack.
const byId = new Map();
for (const question of dataset) {
  for (let index = 0; index < question.haystack_session_ids.length; index += 1) {
    const id = question.haystack_session_ids[index];
    if (byId.has(id)) continue;
    const messages = question.haystack_sessions[index] ?? [];
    byId.set(id, { id, questionId: question.question_id, messages });
  }
}
const ids = [...byId.keys()].sort();
const step = Math.max(1, Math.floor(ids.length / sessionCount));
const chosen = [];
for (let index = 0; index < ids.length && chosen.length < sessionCount; index += step) {
  chosen.push(byId.get(ids[index]));
}

function transcriptOf(session) {
  const lines = [];
  let used = 0;
  for (const message of session.messages) {
    const content = typeof message.content === 'string' ? message.content.trim() : '';
    if (content === '') continue;
    const role = message.role === 'assistant' ? 'Assistant' : 'User';
    const clipped = content.length > 1500 ? `${content.slice(0, 1500)}…` : content;
    const line = `${role}: ${clipped}`;
    if (used + line.length > maxTranscriptChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

function turnsOf(session) {
  return session.messages
    .map((message, index) => ({
      id: `${session.id}#${index}`,
      content: typeof message.content === 'string' ? message.content : '',
    }))
    .filter((turn) => turn.content.trim() !== '');
}

const rows = [];
let spentCny = 0;
let promptTokens = 0;
let completionTokens = 0;
let stopped = false;
let calls = 0;

if (!dryRun) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (apiKey === undefined || apiKey.trim() === '') {
    throw new Error('DEEPSEEK_API_KEY is required (or pass --dry-run)');
  }
  const [ai, llms] = await Promise.all([
    import('../packages/cortex-ai/dist/index.js'),
    import('../packages/cortex-eval/dist/ontology-llms4ol.js'),
  ]);
  const rates = llms.llms4olDeepSeekRates(model);
  const publishedRates = { promptPerMillionCny: 2, completionPerMillionCny: 3 };
  const llm = new ai.OpenAICompatibleLLM({
    baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
    apiKey,
    model,
  });
  const tally = ai.createUsageTally();
  const restore = ai.observeUsage((usage, truncated, call) => tally.record(usage, truncated, call));
  try {
    for (const session of chosen) {
      const turns = turnsOf(session);
      const sourceText = turns.map((turn) => turn.content).join('\n');
      const transcript = transcriptOf(session);
      const userPrompt = `Session transcript:\n${transcript}\n\nWrite the session summary.`;
      const promptEstimate = llms.estimateTokenUpperBound(SYSTEM_PROMPT) + llms.estimateTokenUpperBound(userPrompt);
      if (!llms.canAffordCall(spentCny, budgetCny, promptEstimate, maxCompletionTokens, rates)) {
        stopped = true;
        break;
      }
      const before = tally.snapshot();
      let reading;
      try {
        reading = await llm.completeReading(`${SYSTEM_PROMPT}\n\n${userPrompt}`, {
          temperature: 0,
          maxTokens: maxCompletionTokens,
        });
      } catch (error) {
        rows.push({ sessionId: session.id, error: String(error && error.message ? error.message : error) });
        stopped = true;
        break;
      }
      const after = tally.snapshot();
      promptTokens += after.promptTokens - before.promptTokens;
      completionTokens += after.completionTokens - before.completionTokens;
      spentCny = llms.estimateCallCostCny(promptTokens, completionTokens, rates);
      calls += 1;
      const text = typeof reading.content === 'string' ? reading.content.trim() : '';
      const extractive = extractiveSessionSummary({
        sessionId: session.id,
        isolation: { userId: 'sample', agentId: 'l2-sample', sessionId: session.id },
        turns,
        chars: summaryChars,
      });
      const modelScore = score(sourceText, text);
      const extractiveScore = score(sourceText, extractive.text);
      rows.push({
        sessionId: session.id,
        questionId: session.questionId,
        turns: turns.length,
        sourceChars: sourceText.length,
        transcriptChars: transcript.length,
        model: {
          chars: text.length,
          termRecall: modelScore.termRecall,
          numberRecall: modelScore.numberRecall,
          finishReason: reading.finishReason ?? null,
        },
        extractive: {
          chars: extractive.text.length,
          termRecall: extractiveScore.termRecall,
          numberRecall: extractiveScore.numberRecall,
        },
        promptTokens: after.promptTokens - before.promptTokens,
        completionTokens: after.completionTokens - before.completionTokens,
      });
    }
  } finally {
    restore();
  }
  const mean = (pick) => {
    const values = rows.map(pick).filter((value) => typeof value === 'number');
    return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
  };
  const report = {
    kind: 'l2-summary-sample',
    dataset: datasetPath,
    model,
    configuration: {
      sessionsRequested: sessionCount,
      sessionsSummarised: rows.filter((row) => row.error === undefined).length,
      summaryChars,
      maxTranscriptChars,
      maxCompletionTokens,
      budgetCny,
      guardRates: rates,
      publishedRates,
      promptDigest: digestOfText(SYSTEM_PROMPT),
      systemPrompt: SYSTEM_PROMPT,
    },
    budget: {
      spentCny: Number(spentCny.toFixed(6)),
      spentAtPublishedRatesCny: Number(
        ((promptTokens * publishedRates.promptPerMillionCny +
          completionTokens * publishedRates.completionPerMillionCny) /
          1_000_000).toFixed(6),
      ),
      promptTokens,
      completionTokens,
      calls,
      stopped,
      withinBudget: spentCny <= budgetCny + 1e-9,
    },
    fidelity: {
      model: {
        meanChars: mean((row) => row.model?.chars),
        meanTermRecall: mean((row) => row.model?.termRecall),
        meanNumberRecall: mean((row) => row.model?.numberRecall),
        meanPromptTokens: mean((row) => row.promptTokens),
        meanCompletionTokens: mean((row) => row.completionTokens),
      },
      extractive: {
        meanChars: mean((row) => row.extractive?.chars),
        meanTermRecall: mean((row) => row.extractive?.termRecall),
        meanNumberRecall: mean((row) => row.extractive?.numberRecall),
      },
    },
    rows,
  };
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ budget: report.budget, fidelity: report.fidelity }, null, 2));
} else {
  let worst = 0;
  for (const session of chosen) {
    const transcript = transcriptOf(session);
    const userPrompt = `Session transcript:\n${transcript}\n\nWrite the session summary.`;
    const estimate =
      Math.ceil((SYSTEM_PROMPT.length + userPrompt.length + 2) / 3) * (2 / 1_000_000) +
      maxCompletionTokens * (8 / 1_000_000);
    worst += estimate;
  }
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        sessions: chosen.length,
        worstCaseCnyAtGuardRates: Number(worst.toFixed(4)),
        budgetCny,
        fits: worst <= budgetCny,
        systemPromptDigest: digestOfText(SYSTEM_PROMPT),
      },
      null,
      2,
    ),
  );
}
