#!/usr/bin/env node
/**
 * Zero-cost measurement of `k`: how many sessions one question's retrieval touches.
 *
 * `DESIGN-LAYERED-MEMORY.md` §7.2 leaves the lazy L2 price as `3.16 * k` CNY (DeepSeek rates) with
 * `k` unmeasured. This script measures it without a model call: it builds the product's lexical
 * `SearchIndex` over each LongMemEval-S haystack, asks the index for the top `k` turns, maps each
 * hit to its session, and reports how many distinct sessions a question touches. Two quantities are
 * reported because the design names both:
 *
 * - **touched**: distinct sessions among the top-`k` hits the retrieval returns;
 * - **delivered**: distinct sessions among the hits a 24,000-character evidence room can print at
 *   the registered 400-character per-turn cap, in rank order.
 *
 * A session summary is memoised by session id, so the cost of a lazy pass is `unique(sessions) *
 * per-session price`, not `sum(per-question) * price`; both totals are reported. The per-session
 * price is the design's own arithmetic: 2,860 prompt tokens at 2 CNY/M plus 200 output tokens at
 * 3 CNY/M = 0.00632 CNY.
 *
 * Usage: node tools/measure-lazy-reach.mjs --dataset <longmemeval_s_cleaned.json> --out <report.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { SearchIndex } from '../packages/cortex-memory/dist/index.js';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const key = process.argv[index];
  if (key.startsWith('--')) {
    const value = process.argv[index + 1];
    args.set(key.slice(2), value);
    index += 1;
  }
}
const datasetPath = args.get('dataset');
const outPath = args.get('out');
if (datasetPath === undefined || outPath === undefined) {
  console.error('usage: node tools/measure-lazy-reach.mjs --dataset <file> --out <file>');
  process.exit(2);
}
const limit = args.has('limit') ? Number(args.get('limit')) : Infinity;
const topK = args.has('k') ? Number(args.get('k')) : 64;
const room = args.has('room') ? Number(args.get('room')) : 24_000;
const turnCap = args.has('turn-chars') ? Number(args.get('turn-chars')) : 400;
// Per-session summary price at two rate schedules: the repository's conservative budget-guard rates
// (2 / 8 CNY per million, `LLMS4OL_DEEPSEEK_RATES`) and the published 2 / 3 schedule.
const perSessionGuardCny = (2_860 * 2 + 200 * 8) / 1_000_000;
const perSessionPublishedCny = (2_860 * 2 + 200 * 3) / 1_000_000;

const dataset = JSON.parse(readFileSync(datasetPath, 'utf8'));
const questions = dataset.slice(0, Math.min(dataset.length, limit));

function percentile(sorted, fraction) {
  if (sorted.length === 0) return null;
  const at = Math.min(sorted.length - 1, Math.floor(fraction * (sorted.length - 1)));
  return sorted[at];
}

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    n: sorted.length,
    mean: Math.round((total / sorted.length) * 100) / 100,
    p50: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    max: sorted[sorted.length - 1],
    total,
  };
}

const rows = [];
const touchedIds = new Set();
const deliveredIds = new Set();
let totalSessions = 0;
let totalTurns = 0;

for (const question of questions) {
  const sessionIds = question.haystack_session_ids;
  const sessions = question.haystack_sessions;
  const texts = [];
  const turnSession = [];
  let turnCount = 0;
  for (let s = 0; s < sessions.length; s += 1) {
    totalSessions += 1;
    for (const message of sessions[s]) {
      const content = typeof message.content === 'string' ? message.content : '';
      texts.push(content);
      turnSession.push(s);
      turnCount += 1;
      totalTurns += 1;
    }
  }

  const index = new SearchIndex({ channels: ['lexical'], k: topK });
  index.add(texts);
  await index.prime();
  const hits = await index.search(question.question, topK);

  const touchedAt = {};
  for (const width of [8, 16, 32, topK]) {
    const ids = new Set(hits.slice(0, width).map((hit) => turnSession[hit.turn]));
    touchedAt[String(width)] = ids.size;
  }
  const touched = new Set(hits.map((hit) => turnSession[hit.turn]));
  const delivered = new Set();
  let used = 0;
  for (const hit of hits) {
    const clipped = Math.min(texts[hit.turn].length, turnCap);
    const cost = clipped + 4;
    if (used + cost > room) break;
    used += cost;
    delivered.add(turnSession[hit.turn]);
  }
  for (const id of touched) touchedIds.add(sessionIds[id]);
  for (const id of delivered) deliveredIds.add(sessionIds[id]);
  rows.push({
    questionId: question.question_id,
    questionType: question.question_type,
    sessions: sessionIds.length,
    turns: turnCount,
    hits: hits.length,
    touched: touched.size,
    touchedAt,
    delivered: delivered.size,
    deliveredChars: used,
  });
}

const byType = {};
for (const row of rows) {
  const bucket = (byType[row.questionType] ??= { n: 0, touched: 0, delivered: 0 });
  bucket.n += 1;
  bucket.touched += row.touched;
  bucket.delivered += row.delivered;
}
for (const bucket of Object.values(byType)) {
  bucket.meanTouched = Math.round((bucket.touched / bucket.n) * 100) / 100;
  bucket.meanDelivered = Math.round((bucket.delivered / bucket.n) * 100) / 100;
}

const touchedAggregate = summary(rows.map((row) => row.touched));
const deliveredAggregate = summary(rows.map((row) => row.delivered));
const costOf = (sessions, rate) => Math.round(sessions * rate * 1000) / 1000;
const touchedCosts = (sessions) => ({
  perQuestion: costOf(sessions, perSessionGuardCny),
  unique: costOf(touchedIds.size, perSessionGuardCny),
  perQuestionPublished: costOf(sessions, perSessionPublishedCny),
  uniquePublished: costOf(touchedIds.size, perSessionPublishedCny),
});
const deliveredCosts = (sessions) => ({
  perQuestion: costOf(sessions, perSessionGuardCny),
  unique: costOf(deliveredIds.size, perSessionGuardCny),
  perQuestionPublished: costOf(sessions, perSessionPublishedCny),
  uniquePublished: costOf(deliveredIds.size, perSessionPublishedCny),
});

const report = {
  kind: 'lazy-reach-measurement',
  cost: '0 CNY: lexical SearchIndex over the local dataset, no model call',
  configuration: {
    questions: rows.length,
    k: topK,
    roomChars: room,
    turnCapChars: turnCap,
    channels: ['lexical'],
    perSessionGuardCny,
    perSessionPublishedCny,
    arithmetic:
      'guard: (2,860 prompt tokens x 2 CNY/M) + (200 output tokens x 8 CNY/M) = 0.00732 CNY; published: 2 / 3 = 0.00632 CNY',
  },
  population: {
    sessionInstances: totalSessions,
    turns: totalTurns,
    sessionsPerQuestion: summary(rows.map((row) => row.sessions)),
    turnsPerQuestion: summary(rows.map((row) => row.turns)),
  },
  touched: { ...touchedAggregate, uniqueSessions: touchedIds.size, costsCny: touchedCosts(touchedAggregate.total) },
  delivered: { ...deliveredAggregate, uniqueSessions: deliveredIds.size, costsCny: deliveredCosts(deliveredAggregate.total) },
  byType,
  rows,
};
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  JSON.stringify(
    {
      questions: rows.length,
      sessionsPerQuestionMean: report.population.sessionsPerQuestion.mean,
      touched: { mean: touchedAggregate.mean, p50: touchedAggregate.p50, p90: touchedAggregate.p90, max: touchedAggregate.max, uniqueSessions: touchedIds.size, costsCny: touchedCosts(touchedAggregate.total) },
      delivered: { mean: deliveredAggregate.mean, p50: deliveredAggregate.p50, p90: deliveredAggregate.p90, max: deliveredAggregate.max, uniqueSessions: deliveredIds.size, costsCny: deliveredCosts(deliveredAggregate.total) },
    },
    null,
    2,
  ),
);
