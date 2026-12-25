#!/usr/bin/env node
/**
 * I8 stage one, measurement: does the deterministic item extractor cover the annotated gold items?
 *
 *     node tools/item-coverage.mjs --dataset data/longmemeval_s_cleaned.json \
 *         --gold tools/i8-item-gold.json [--out tools/item-coverage-reading.json] [--json]
 *
 * ## What changed from `candidate-coverage.mjs`
 *
 * The first gate derived its anchors from the gold *answer string*: on 80 of 94 enumeration
 * questions that string is a count, a sum or a duration (`3`, `$185`, `8 days`) -- a value the
 * evidence derives, not an item the question lists. Its 45.7% was a reading about literal number
 * appearance, not about item extraction. This tool reads the annotated gold item names produced by
 * `tools/i8-item-gold.mjs` (pre-registered in `docs/PREREGISTRATION-I8-ITEM-GOLD.md`), and the
 * extractor below is the one written into that document's section 5 before any label existed:
 * clause segments split at closed-class words, determiners stripped at the edges, spans of 1-8
 * tokens, de-duplicated with the product's own value-preserving key.
 *
 * ## Why both numbers are printed
 *
 * As in the first gate: coverage alone is passed by an extractor that returns every span, and
 * compression alone is passed by one that returns nothing. `medianCandidates` over `medianTurns`
 * says what the candidate list costs the reader prompt; `coverage` says whether the gold item is
 * in it at all. Neither is quoted without the other.
 *
 * ## What is measured, and what is not
 *
 * Scope: a gold item counts only when it is *grounded* (its token sequence occurs in the gold
 * sessions); a question is covered when every grounded gold item is contained contiguously in some
 * candidate's token sequence. The relation split (`count` / `sum` / `argmax` / `other`) is reported
 * per question so a reader can see which shapes the misses sit in. No model call, no network: a
 * pure function of the dataset and the gold file.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path, { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { classifyQuestionShape, groupCandidateValues } from '../packages/cortex-memory/dist/index.js';
import { phraseTokens } from './i8-item-gold.mjs';

/**
 * Determiners: do not close a span; stripped from both edges of the finished one.
 *
 * Kept equal to the list the annotator prompt rules assume ("no leading article"), so a gold item
 * copied without its article and a candidate span still start from the same first word.
 */
const DETERMINERS = new Set([
  'a',
  'an',
  'the',
  'my',
  'our',
  'your',
  'his',
  'her',
  'its',
  'their',
  'this',
  'that',
  'these',
  'those',
  'some',
  'any',
  'each',
  'every',
  'another',
  'other',
]);

/**
 * Closed-class words that close a span and are dropped: pronouns, auxiliaries and modals,
 * conjunctions, prepositions, particles. The list is a lexical rule, not a parser; kept short
 * enough to state and stable enough to re-run.
 */
const CLOSED_WORDS = new Set([
  'i',
  'you',
  'he',
  'she',
  'it',
  'we',
  'they',
  'me',
  'him',
  'us',
  'them',
  'myself',
  'yourself',
  'himself',
  'herself',
  'itself',
  'ourselves',
  'themselves',
  'is',
  'am',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'do',
  'does',
  'did',
  'will',
  'would',
  'shall',
  'should',
  'can',
  'could',
  'may',
  'might',
  'must',
  'and',
  'or',
  'but',
  'if',
  'so',
  'because',
  'while',
  'when',
  'whenever',
  'where',
  'after',
  'before',
  'though',
  'although',
  'unless',
  'until',
  'since',
  'as',
  'then',
  'than',
  'which',
  'who',
  'whom',
  'whose',
  'what',
  'why',
  'how',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'with',
  'from',
  'by',
  'about',
  'into',
  'onto',
  'over',
  'under',
  'between',
  'through',
  'during',
  'against',
  'toward',
  'towards',
  'upon',
  'off',
  'out',
  'up',
  'down',
  'per',
  'via',
  'within',
  'without',
  'across',
  'behind',
  'beside',
  'besides',
  'among',
  'around',
  'near',
  'past',
  'along',
  'not',
  'no',
  'yes',
  'also',
  'just',
  'very',
  'really',
  'still',
  'too',
  'only',
  'even',
  'ever',
  'never',
  'always',
  'again',
  'already',
  'yet',
  'now',
  'here',
  'there',
  'please',
  'thanks',
  'thank',
  'ok',
  'okay',
  'well',
  'oh',
  'hi',
  'hello',
  'hey',
  'like',
  'get',
  'gets',
  'got',
  'need',
  'needs',
  'needed',
  'want',
  'wants',
  'wanted',
]);

const WORD = /[A-Za-z0-9$%]+(?:['\u2019-][A-Za-z0-9]+)*/g;

/**
 * Every candidate item phrase in `text`, in reading order, with `id` locating the occurrence.
 *
 * The exception for `am`/`pm`: both are in the closed list as words (`I am`), but a meridiem
 * directly after a bare number (`2 AM`) is part of the time item, so it does not close the span.
 * Without it the extractor would cut every clock time in half.
 */
export function itemCandidates(text, idPrefix = 't') {
  const found = [];
  const clauses = String(text).split(/[\n.!?;:,]+/);
  let occurrence = 0;
  for (const clause of clauses) {
    const tokens = clause.match(WORD) ?? [];
    let segment = [];
    const push = () => {
      while (segment.length > 0 && DETERMINERS.has(segment[0].toLowerCase())) segment.shift();
      while (segment.length > 0 && DETERMINERS.has(segment[segment.length - 1].toLowerCase())) segment.pop();
      if (segment.length >= 1 && segment.length <= 8 && segment.some((token) => /[A-Za-z0-9]/.test(token))) {
        found.push({ id: `${idPrefix}:${occurrence}`, value: segment.join(' ') });
        occurrence += 1;
      }
      segment = [];
    };
    for (const token of tokens) {
      const lower = token.toLowerCase();
      const previous = segment[segment.length - 1];
      const meridiem = (lower === 'am' || lower === 'pm') && previous !== undefined && /^\d+$/.test(previous);
      if (DETERMINERS.has(lower) || !CLOSED_WORDS.has(lower) || meridiem) segment.push(token);
      else push();
    }
    push();
  }
  return found;
}

/** Whether `needle` tokens occur contiguously inside `haystack` tokens. */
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

export function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Turns over the gold sessions of one entry: the denominator of the compression ratio. */
export function goldTurnsOf(entry) {
  const goldIds = new Set(entry.answer_session_ids ?? []);
  let turns = 0;
  for (let index = 0; index < entry.haystack_sessions.length; index += 1) {
    if (!goldIds.has(entry.haystack_session_ids[index])) continue;
    turns += entry.haystack_sessions[index].length;
  }
  return turns;
}

/**
 * The coverage arithmetic over one dataset object, one annotated gold file and a candidate list per
 * question id.
 *
 * Both gates share this function: stage one's deterministic extractor builds its lists from the gold
 * sessions here, and the model-side extractor feeds the lists its own replies produced. One copy of
 * the containment rule and the median arithmetic, because a second copy of "what counts as covered"
 * is the class of defect this campaign has already paid for once (the value gate measured the answer
 * string rather than the items).
 */
export function scoreCoverage(dataset, gold, candidatesById) {
  const goldById = new Map((gold.questions ?? []).map((question) => [String(question.id), question]));
  const enumeration = dataset.filter(
    (entry) =>
      entry.question_type === 'multi-session' &&
      !String(entry.question_id).endsWith('_abs') &&
      classifyQuestionShape(String(entry.question)) === 'enumeration',
  );
  const perQuestion = [];
  for (const entry of enumeration) {
    const annotation = goldById.get(String(entry.question_id));
    const turns = goldTurnsOf(entry);
    const candidates = candidatesById.get(String(entry.question_id)) ?? [];
    const candidateTokens = candidates.map((candidate) => phraseTokens(candidate));
    const grounded = (annotation?.items ?? []).filter((item) => item.grounded);
    const missing = grounded
      .filter((item) => !candidateTokens.some((tokens) => containsTokens(tokens, phraseTokens(item.text))))
      .map((item) => item.text);
    perQuestion.push({
      id: entry.question_id,
      relation: annotation?.relation ?? null,
      items: grounded.length,
      missing: missing.length,
      missingItems: missing,
      covered: grounded.length > 0 && missing.length === 0,
      candidates: candidates.length,
      turns,
    });
  }
  const covered = perQuestion.filter((row) => row.covered).length;
  const itemTotal = perQuestion.reduce((sum, row) => sum + row.items, 0);
  const itemMissing = perQuestion.reduce((sum, row) => sum + row.missing, 0);
  const questions = perQuestion.length;
  const coverage = questions === 0 ? 0 : covered / questions;
  const medianCandidates = median(perQuestion.map((row) => row.candidates));
  const medianTurns = median(perQuestion.map((row) => row.turns));
  return {
    questions,
    covered,
    coverage,
    items: itemTotal,
    itemCovered: itemTotal - itemMissing,
    itemCoverage: itemTotal === 0 ? 0 : (itemTotal - itemMissing) / itemTotal,
    medianCandidates,
    medianTurns,
    compression: medianTurns === 0 ? 0 : medianCandidates / medianTurns,
    gate: coverage >= 0.9,
    misses: perQuestion
      .filter((row) => !row.covered)
      .map((row) => ({
        id: row.id,
        relation: row.relation,
        items: row.items,
        missing: row.missing,
        missingItems: row.missingItems,
      })),
  };
}

/**
 * The deterministic candidate list per question id, over the gold sessions of every enumeration
 * question.
 *
 * Split out of `readItemCoverage` so a second gate can build its list from this function rather than
 * from a copy of the extraction loop (`tools/i8-union-coverage.mjs` unions these candidates with the
 * model-side ones). A copy is how two gates come to disagree about what the deterministic extractor
 * returned.
 */
export function itemCandidatesByQuestion(dataset) {
  const enumeration = dataset.filter(
    (entry) =>
      entry.question_type === 'multi-session' &&
      !String(entry.question_id).endsWith('_abs') &&
      classifyQuestionShape(String(entry.question)) === 'enumeration',
  );
  const candidatesById = new Map();
  for (const entry of enumeration) {
    const goldIds = new Set(entry.answer_session_ids);
    const occurrences = [];
    for (let index = 0; index < entry.haystack_sessions.length; index += 1) {
      if (!goldIds.has(entry.haystack_session_ids[index])) continue;
      const session = entry.haystack_sessions[index];
      for (let turn = 0; turn < session.length; turn += 1) {
        occurrences.push(
          ...itemCandidates(String(session[turn].content), `${entry.haystack_session_ids[index]}:${turn}`),
        );
      }
    }
    candidatesById.set(
      String(entry.question_id),
      groupCandidateValues(occurrences).map((group) => group.value),
    );
  }
  return candidatesById;
}

/**
 * The reading over one dataset object and one annotated gold file, for the deterministic extractor.
 *
 * Split out of `main` so a test can drive the arithmetic on a miniature dataset without the real
 * corpus or the real annotation file.
 */
export function readItemCoverage(dataset, gold) {
  return scoreCoverage(dataset, gold, itemCandidatesByQuestion(dataset));
}

function parseArgs(argv) {
  const options = {
    dataset: 'data/longmemeval_s_cleaned.json',
    gold: 'tools/i8-item-gold.json',
    out: null,
    json: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dataset') options.dataset = argv[++index];
    else if (arg === '--gold') options.gold = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--json') options.json = true;
    else throw new Error(`unknown argument ${JSON.stringify(arg)}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const dataset = JSON.parse(readFileSync(options.dataset, 'utf8'));
  const gold = JSON.parse(readFileSync(options.gold, 'utf8'));
  const reading = {
    what: 'Item-level extractor coverage against the annotated gold item names on the 94 enumeration questions of LongMemEval-S (MR, non-abstention)',
    tool: 'tools/item-coverage.mjs',
    dataset: path.basename(options.dataset),
    gold: path.basename(options.gold),
    goldRun: gold.runId ?? gold.meta?.runId ?? null,
    ...readItemCoverage(dataset, gold),
  };
  if (options.out !== null) writeFileSync(options.out, `${JSON.stringify(reading, null, 2)}\n`);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(reading, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    [
      `questions        : ${reading.questions}`,
      `covered          : ${reading.covered} (${(reading.coverage * 100).toFixed(1)}%)`,
      `items            : ${reading.itemCovered}/${reading.items} (${(reading.itemCoverage * 100).toFixed(1)}%)`,
      `median candidates: ${reading.medianCandidates} over ${reading.medianTurns} turns (${reading.compression.toFixed(2)})`,
      `gate (>=90%)     : ${reading.gate ? 'pass' : 'fail — do not register the verdict prompt'}`,
    ].join('\n') + '\n',
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
