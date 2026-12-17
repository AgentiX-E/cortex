#!/usr/bin/env node
/**
 * LLMs4OL 2026 harness: score ontology learning on the public Task A / Task B test files.
 *
 * The dataset conversion (JSON fields to `Llms4olCaseInput`) lives here because the evaluator module
 * takes typed cases; the arithmetic, prompt construction, answer parsing and closed-vocabulary
 * filter live in the tested `packages/cortex-eval/dist/ontology-llms4ol.js`. The model arm uses
 * `@agentix-e/cortex-ai`'s OpenAI-compatible adapter with DeepSeek, a per-call worst-case budget
 * guard, and the process usage ledger for the actual token bill.
 *
 * `--examples-from <train.json>` adds the champion's retrieval-augmented prompting: every training
 * context and every selected case context is embedded through the shared embedding factory, and
 * the `--examples-k` nearest training passages (cosine, deterministic id order, query id excluded)
 * are prepended to the prompt as format demonstrations. The embedding provenance and its estimated
 * bill are written to `meta.retrieval`; the DeepSeek ledger and ceiling are unchanged. The workflow
 * that invokes this file is dispatch-only, so no benchmark runs on every commit.
 *
 * ## Sampling and completeness
 *
 * The 2026 test files are one flat list. `--limit N` keeps the first N records after sorting by
 * `id`; the ids are random hex strings, so this is a deterministic hash-ordered sample rather than
 * the file's topical order. A budget stop leaves the remaining records unattempted; the report
 * scores only the attempted records and records `requested` and `attempted` separately, so a
 * partial reading can never read as a complete one.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);

function usage() {
  console.error(
    'usage: node tools/llms4ol-bench.mjs --task a|b --input <dataset.json> [--arm deepseek] [--limit 120] [--budget-cny 3] [--model deepseek-chat] [--family exact|fuzzy|semantic] [--fuzzy-threshold 0.9] [--semantic-threshold 0.9] [--embeddings vectors.json] [--thinking default|enabled|disabled] [--reasoning-effort default|low|high|max] [--prompt-variant baseline|closed-vocabulary] [--examples-from train.json] [--examples-k 2] [--example-context-chars 1500] [--label public-test] [--predictions preds.json] [--complete-unplaced] [--type-terms] [--out report.json]',
  );
}

function parseArgs(argv) {
  const options = {
    task: null,
    input: null,
    arm: 'deepseek',
    limit: 120,
    budgetCny: 3,
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    family: 'exact',
    fuzzyThreshold: 0.9,
    semanticThreshold: 0.9,
    embeddings: null,
    thinking: 'default',
    reasoningEffort: 'default',
    promptVariant: 'baseline',
    examplesFrom: null,
    examplesK: 2,
    exampleContextChars: 1500,
    label: 'public-test',
    predictions: null,
    completeUnplaced: false,
    termTyping: false,
    out: null,
  };
  const numeric = new Set([
    'limit',
    'budget-cny',
    'fuzzy-threshold',
    'semantic-threshold',
    'examples-k',
    'example-context-chars',
  ]);
  let examplesKProvided = false;
  let exampleContextCharsProvided = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (!arg.startsWith('--')) throw new Error(`unknown argument ${arg}`);
    if (arg === '--complete-unplaced') {
      options.completeUnplaced = true;
      continue;
    }
    if (arg === '--type-terms') {
      options.termTyping = true;
      continue;
    }
    const name = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${arg} needs a value`);
    index += 1;
    if (name === 'task') {
      const lowered = value.toLowerCase();
      if (lowered !== 'a' && lowered !== 'b') throw new Error('--task must be a or b');
      options.task = lowered.toUpperCase();
    } else if (name === 'input') options.input = value;
    else if (name === 'arm') {
      if (value !== 'deepseek') throw new Error('--arm must be deepseek');
      options.arm = value;
    } else if (name === 'model') options.model = value;
    else if (name === 'family') {
      if (value !== 'exact' && value !== 'fuzzy' && value !== 'semantic') {
        throw new Error('--family must be exact, fuzzy or semantic');
      }
      options.family = value;
    } else if (name === 'embeddings') options.embeddings = value;
    else if (name === 'thinking') {
      if (value !== 'default' && value !== 'enabled' && value !== 'disabled') {
        throw new Error('--thinking must be default, enabled or disabled');
      }
      options.thinking = value;
    } else if (name === 'reasoning-effort') {
      if (value !== 'default' && value !== 'low' && value !== 'high' && value !== 'max') {
        throw new Error('--reasoning-effort must be default, low, high or max');
      }
      options.reasoningEffort = value;
    } else if (name === 'prompt-variant') {
      if (value !== 'baseline' && value !== 'closed-vocabulary') {
        throw new Error('--prompt-variant must be baseline or closed-vocabulary');
      }
      options.promptVariant = value;
    } else if (name === 'examples-from') options.examplesFrom = value;
    else if (name === 'label') options.label = value;
    else if (name === 'predictions') options.predictions = value;
    else if (name === 'out') options.out = value;
    else if (numeric.has(name)) {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`--${name} must be a non-negative number, got ${JSON.stringify(value)}`);
      }
      if (name === 'limit') {
        if (!Number.isInteger(parsed)) throw new Error('--limit must be an integer');
        options.limit = parsed;
      } else if (name === 'examples-k') {
        if (!Number.isInteger(parsed)) throw new Error('--examples-k must be an integer');
        options.examplesK = parsed;
        examplesKProvided = true;
      } else if (name === 'example-context-chars') {
        if (!Number.isInteger(parsed))
          throw new Error('--example-context-chars must be an integer');
        options.exampleContextChars = parsed;
        exampleContextCharsProvided = true;
      } else if (name === 'budget-cny') {
        options.budgetCny = parsed;
      } else if (name === 'fuzzy-threshold') {
        if (parsed > 1) throw new Error('--fuzzy-threshold must be in [0, 1]');
        options.fuzzyThreshold = parsed;
      } else {
        if (parsed > 1) throw new Error('--semantic-threshold must be in [0, 1]');
        options.semanticThreshold = parsed;
      }
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (options.task === null) throw new Error('--task is required');
  if (options.input === null) throw new Error('--input is required');
  if (options.family === 'semantic' && options.embeddings === null) {
    throw new Error('--family semantic requires --embeddings <vectors.json>');
  }
  if (options.completeUnplaced && options.termTyping) {
    throw new Error('--complete-unplaced and --type-terms are separate passes; run them in order');
  }
  if (options.completeUnplaced && options.predictions === null) {
    throw new Error('--complete-unplaced needs --predictions <prior report.json>');
  }
  if (options.completeUnplaced && options.task !== 'B') {
    throw new Error('--complete-unplaced is only defined for Task B');
  }
  if (options.termTyping && options.predictions === null) {
    throw new Error('--type-terms needs --predictions <prior report.json>');
  }
  if ((examplesKProvided || exampleContextCharsProvided) && options.examplesFrom === null) {
    throw new Error(
      '--examples-k and --example-context-chars require --examples-from <train.json>',
    );
  }
  if (
    options.examplesFrom !== null &&
    (options.predictions !== null || options.completeUnplaced || options.termTyping)
  ) {
    throw new Error('--examples-from applies to the main prediction pass only');
  }

  return options;
}

function triplesOf(value, field, id) {
  if (!Array.isArray(value)) throw new Error(`case ${id}: ${field} is not a list`);
  for (const entry of value) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      !entry.every((part) => typeof part === 'string')
    ) {
      throw new Error(`case ${id}: ${field} holds a malformed triple ${JSON.stringify(entry)}`);
    }
  }
  return value;
}

function stringsOf(value, field, id) {
  if (!Array.isArray(value) || !value.every((part) => typeof part === 'string')) {
    throw new Error(`case ${id}: ${field} is not a list of strings`);
  }
  return value;
}

/** Read one raw dataset record into the prompt sample, gold triples and closed vocabulary. */
function readRecord(raw, task) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('dataset entry is not an object');
  }
  const id = raw.id;
  if (typeof id !== 'string' || id === '') throw new Error('dataset entry has no string id');
  const context = raw.context;
  if (typeof context !== 'string') throw new Error(`case ${id}: context is not a string`);
  const terms = stringsOf(raw.terms, 'terms', id);
  const types = stringsOf(raw.types, 'types', id);
  if (task === 'A') {
    const gold = triplesOf(raw['primitive-ontology-triples'], 'primitive-ontology-triples', id);
    return {
      id,
      sample: { context, terms, types },
      gold,
      initial: [],
      vocabulary: [...terms, ...types],
    };
  }
  const initial = triplesOf(
    raw['initial-primitive-ontology-triples'],
    'initial-primitive-ontology-triples',
    id,
  );
  const gold = triplesOf(
    raw['extended-primitive-ontology-triples'],
    'extended-primitive-ontology-triples',
    id,
  );
  const vocabulary = [...terms, ...types, ...initial.flatMap((triple) => [triple[0], triple[2]])];
  return { id, sample: { context, terms, types, initial }, gold, initial, vocabulary };
}

/**
 * Load `--examples-from`: the same task's training split, parsed with the same record reader so
 * each demonstration carries the gold triples the case format declares. Records keep their id
 * order so equal cosine scores always pick the same demonstration on every run.
 */
function readTrainingExamples(path, task) {
  const rawText = readFileSync(path, 'utf8');
  const rawEntries = JSON.parse(rawText);
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new Error(`${path} is not a non-empty JSON array`);
  }
  const seen = new Set();
  const records = rawEntries.map((raw) => readRecord(raw, task));
  for (const record of records) {
    if (seen.has(record.id)) throw new Error(`${path}: duplicate training id ${record.id}`);
    seen.add(record.id);
  }
  records.sort((left, right) => left.id.localeCompare(right.id));
  return {
    sha256: createHash('sha256').update(rawText).digest('hex'),
    records: records.map((record) => ({
      id: record.id,
      context: record.sample.context,
      example:
        task === 'A'
          ? {
              context: record.sample.context,
              triples: record.gold,
              terms: record.sample.terms,
              types: record.sample.types,
            }
          : {
              context: record.sample.context,
              triples: record.gold,
              terms: record.sample.terms,
              types: record.sample.types,
              initial: record.sample.initial,
            },
    })),
  };
}

/** Load `--predictions`: a JSON object mapping case id to a list of triples. */ function readPredictions(
  path,
  parsePredictedTriples,
) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${path}: predictions must be an object mapping case id to triples`);
  }
  const map = new Map();
  for (const [id, value] of Object.entries(raw)) {
    const reading = parsePredictedTriples(JSON.stringify(value));
    if (!reading.ok) throw new Error(`${path}: case ${id}: ${reading.detail}`);
    if (reading.rejected > 0) {
      throw new Error(`${path}: case ${id}: ${reading.rejected} malformed triple(s)`);
    }
    map.set(id, reading.triples);
  }
  return map;
}

/**
 * Load `--embeddings`: `{ model: string, vectors: { [term]: number[] } }`, keys normalised the way
 * the scorer looks them up (trim, collapse whitespace, lowercase). The model is recorded in the
 * artifact so a reading always names the vectors that produced it.
 */
function readEmbeddings(path) {
  const rawText = readFileSync(path, 'utf8');
  const raw = JSON.parse(rawText);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${path}: embeddings must be an object with model and vectors`);
  }
  if (typeof raw.model !== 'string' || raw.model.trim() === '') {
    throw new Error(`${path}: embeddings must name a model`);
  }
  if (typeof raw.vectors !== 'object' || raw.vectors === null || Array.isArray(raw.vectors)) {
    throw new Error(`${path}: vectors must be an object mapping term to a vector`);
  }
  const vectors = new Map();
  for (const [term, vector] of Object.entries(raw.vectors)) {
    if (
      !Array.isArray(vector) ||
      vector.length === 0 ||
      !vector.every((value) => typeof value === 'number' && Number.isFinite(value))
    ) {
      throw new Error(`${path}: term ${JSON.stringify(term)} has no finite vector`);
    }
    const key = term.trim().replace(/\s+/gu, ' ').toLowerCase();
    if (vectors.has(key)) {
      throw new Error(`${path}: duplicate normalised term ${JSON.stringify(key)}`);
    }
    vectors.set(key, vector);
  }
  if (vectors.size === 0) throw new Error(`${path}: vectors is empty`);
  return {
    model: raw.model,
    vectors,
    sha256: createHash('sha256').update(rawText).digest('hex'),
  };
}

function format(value) {
  return Number(value).toFixed(4);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const evalPath = pathToFileURL(
    join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-llms4ol.js'),
  ).href;
  const aiPath = pathToFileURL(join(REPO, 'packages', 'cortex-ai', 'dist', 'index.js')).href;
  const {
    LLMS4OL_CORE_RELATIONS,
    LLMS4OL_DEEPSEEK_RATES,
    allowedRelationVocabulary,
    buildLlms4olCompletionPrompt,
    buildLlms4olPrompt,
    buildLlms4olTermTypingPrompt,
    canAffordCall,
    constrainPredictedOntology,
    constrainReusePrediction,
    estimateCallCostCny,
    estimateTokenUpperBound,
    llms4olDeepSeekRates,
    llms4olMaxCompletionTokens,
    llms4olTransportOptions,
    mergeCompletionPredictions,
    mergeTaskATermTypingPredictions,
    mergeTermTypingPredictions,
    parsePredictedTriples,
    restrictTaskATermTyping,
    scoreLlms4olDataset,
    selectRetrievedExamples,
    singleTypeAssignments,
    unplacedTaskATerms,
    unplacedVocabularyTerms,
    unplacedVocabularyTypes,
    vocabularySurfaceText,
  } = await import(evalPath).catch((error) => {
    throw new Error(`cannot load cortex-eval build; run \`pnpm build\` first: ${error.message}`);
  });

  const rawText = readFileSync(options.input, 'utf8');
  const datasetSha256 = createHash('sha256').update(rawText).digest('hex');
  const rawEntries = JSON.parse(rawText);
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new Error(`${options.input} is not a non-empty JSON array`);
  }
  const records = rawEntries.map((raw) => readRecord(raw, options.task));
  const seenIds = new Set();
  for (const record of records) {
    if (seenIds.has(record.id)) throw new Error(`duplicate case id ${record.id}`);
    seenIds.add(record.id);
  }
  records.sort((left, right) => left.id.localeCompare(right.id));
  const selected = options.limit === 0 ? records : records.slice(0, options.limit);

  // Retrieval-augmented prompting (the champion's `SemanticRetriever` seam): embed every training
  // context and every selected case context once through the shared embedding factory, then pick
  // the top-k training demonstrations by cosine similarity per case. The backend and its
  // provenance are recorded in the meta so a hash-embedding run can never read as a remote one.
  // The embedding bill is estimated separately from the DeepSeek ledger: this guard bounds model
  // calls, while the embedding estimate is printed and written beside the reading.
  let retrieval = null;
  let trainingCandidates = null;
  const queryVectors = new Map();
  if (options.examplesFrom !== null) {
    const training = readTrainingExamples(options.examplesFrom, options.task);
    const evalIndexPath = pathToFileURL(
      join(REPO, 'packages', 'cortex-eval', 'dist', 'index.js'),
    ).href;
    const { createEmbeddingWithProvenanceFromEnv, embedManyCached, embeddingSourceStats } =
      await import(evalIndexPath).catch((error) => {
        throw new Error(
          `cannot load cortex-eval build; run \`pnpm build\` first: ${error.message}`,
        );
      });
    const { EMBEDDING3_PRICING } = await import(
      pathToFileURL(join(REPO, 'packages', 'cortex-eval', 'dist', 'beir-dense.js')).href
    ).catch((error) => {
      throw new Error(`cannot load cortex-eval build; run \`pnpm build\` first: ${error.message}`);
    });
    const { embedding: embeddingModel, provenance } = createEmbeddingWithProvenanceFromEnv(
      process.env,
    );
    const texts = [
      ...training.records.map((entry) => entry.context),
      ...selected.map((record) => record.sample.context),
    ];
    const beforeStats = embeddingSourceStats();
    const vectors = await embedManyCached(embeddingModel, texts);
    const afterStats = embeddingSourceStats();
    const width = embeddingModel.dimension();
    for (const [index, vector] of vectors.entries()) {
      if (vector.length !== width) {
        throw new Error(
          `embedding backend returned a ${vector.length}-dimension vector for text ${index}; expected ${width}`,
        );
      }
    }
    trainingCandidates = training.records.map((entry, index) => ({
      id: entry.id,
      item: entry.example,
      embedding: Array.from(vectors[index]),
    }));
    for (const [index, record] of selected.entries()) {
      queryVectors.set(record.id, Array.from(vectors[training.records.length + index]));
    }
    const tokensEstimate =
      provenance.provider === 'hash'
        ? 0
        : texts.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0);
    const estimatedCostCny =
      provenance.provider === 'hash'
        ? 0
        : (tokensEstimate / 1_000_000) * EMBEDDING3_PRICING.cnyPerMillionTokens;
    retrieval = {
      trainFile: basename(options.examplesFrom),
      trainSha256: training.sha256,
      trainCases: training.records.length,
      k: options.examplesK,
      exampleContextChars: options.exampleContextChars,
      strategy:
        'cosine over context embeddings; training split sorted by id; query case id excluded',
      embedding: {
        provider: provenance.provider,
        model: provenance.model,
        baseUrl: provenance.baseUrl,
        dimensions: provenance.dimensions,
        pricing: provenance.provider === 'hash' ? null : EMBEDDING3_PRICING,
        texts: texts.length,
        liveTexts: afterStats.liveTexts - beforeStats.liveTexts,
        cachedTexts: afterStats.cachedTexts - beforeStats.cachedTexts,
        requests: afterStats.liveRequests - beforeStats.liveRequests,
        tokensEstimate,
        estimatedCostCny: Number(estimatedCostCny.toFixed(6)),
      },
    };
  }
  const examplesFor = (record) => {
    if (retrieval === null) return undefined;
    if (options.examplesK === 0) return [];
    const candidates = trainingCandidates.filter((candidate) => candidate.id !== record.id);
    return selectRetrievedExamples(queryVectors.get(record.id), candidates, options.examplesK);
  };

  const predictions = new Map();
  const diagnostics = {
    unparsed: 0,
    rejectedEntries: 0,
    truncated: 0,
    failedCalls: 0,
    emptyContent: 0,
    parsedEmpty: 0,
    filteredToEmpty: 0,
    errors: [],
    rawSamples: [],
  };
  let attempted = 0;
  let budgetStopped = 0;
  let spentCny = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let arm = options.arm;
  const rates = llms4olDeepSeekRates(options.model);
  const transport = llms4olTransportOptions(
    options.model,
    options.thinking,
    options.reasoningEffort,
  );
  const declaredTypesOf = (record) =>
    options.task === 'A'
      ? [...record.sample.types, ...record.sample.types.map(vocabularySurfaceText)]
      : record.sample.types;
  // Every model-produced prediction obeys the closed relation vocabulary (the core pair plus any
  // relation the case's own ontology already uses), the closed endpoint vocabulary (the case's
  // declared terms and types; Task A also in its surface spelling) and the typing role (a declared
  // type is never an instance-of subject). The provided-predictions arm leaves a file untouched so
  // competitor output is scored exactly as produced.
  // Task B is a Reuse task over a declared closed vocabulary, so its endpoints close to the
  // declared terms and types. Task A is open extraction: 1,849 of its 18,090 gold triples use a
  // class or individual outside the declared list, so closing its endpoints would cap recall by
  // construction and is left off.
  const declaredVocabularyOf = (record) =>
    options.task === 'B' ? [...record.sample.terms, ...record.sample.types] : undefined;
  const settle = (record, triples) =>
    constrainPredictedOntology(triples, {
      allowedRelations: allowedRelationVocabulary(record.initial),
      declaredTypes: declaredTypesOf(record),
      ...(declaredVocabularyOf(record) === undefined
        ? {}
        : { declaredVocabulary: declaredVocabularyOf(record) }),
    });

  let completionCases = 0;
  let completionCalls = 0;
  let typingCases = 0;
  let typingCalls = 0;
  let forcedTerms = 0;

  if (options.predictions !== null && !options.completeUnplaced && !options.termTyping) {
    arm = 'provided-predictions';
    const provided = readPredictions(options.predictions, parsePredictedTriples);
    for (const record of selected) {
      if (provided.has(record.id)) predictions.set(record.id, provided.get(record.id));
    }
    attempted = selected.length;
  } else if (options.predictions !== null && options.completeUnplaced) {
    arm = 'deepseek-completion';
    const provided = readPredictions(options.predictions, parsePredictedTriples);
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (apiKey === undefined || apiKey.trim() === '') {
      throw new Error('DEEPSEEK_API_KEY is required for the completion pass');
    }
    const baseUrl = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
    const { OpenAICompatibleLLM, createUsageTally, observeUsage } = await import(aiPath).catch(
      (error) => {
        throw new Error(`cannot load cortex-ai build; run \`pnpm build\` first: ${error.message}`);
      },
    );
    const llm = new OpenAICompatibleLLM({
      baseUrl,
      apiKey,
      model: options.model,
      ...(options.thinking === 'default' ? {} : { thinking: { type: options.thinking } }),
      ...(options.reasoningEffort === 'default'
        ? {}
        : { reasoningEffort: options.reasoningEffort }),
      ...transport,
    });
    const tally = createUsageTally();
    const restore = observeUsage((usage, truncated, call) => tally.record(usage, truncated, call));
    const maxTokens = llms4olMaxCompletionTokens(options.task, options.model);
    try {
      for (const record of selected) {
        const prior = provided.get(record.id) ?? [];
        const unplaced = unplacedVocabularyTypes(
          record.sample.context,
          record.sample.types,
          record.initial,
        );
        if (unplaced.length === 0) {
          predictions.set(
            record.id,
            settle(record, constrainReusePrediction(prior, record.initial, record.vocabulary)),
          );
          attempted += 1;
          continue;
        }
        completionCases += 1;
        const prompt = buildLlms4olCompletionPrompt(record.sample, unplaced);
        const promptTokensEstimate =
          estimateTokenUpperBound(prompt.system) +
          estimateTokenUpperBound(prompt.user) +
          estimateTokenUpperBound('\n\n');
        if (!canAffordCall(spentCny, options.budgetCny, promptTokensEstimate, maxTokens, rates)) {
          budgetStopped = selected.length - attempted;
          break;
        }
        let reading;
        try {
          reading = await llm.completeReading(`${prompt.system}\n\n${prompt.user}`, {
            temperature: 0,
            maxTokens,
          });
        } catch (error) {
          diagnostics.failedCalls += 1;
          diagnostics.errors.push(`${record.id}: ${error.message}`);
          break;
        }
        attempted += 1;
        completionCalls += 1;
        const snapshot = tally.snapshot();
        promptTokens = snapshot.promptTokens;
        completionTokens = snapshot.completionTokens;
        spentCny = estimateCallCostCny(promptTokens, completionTokens, rates);
        if (reading.finishReason === 'length') diagnostics.truncated += 1;
        if (reading.content === '') diagnostics.emptyContent += 1;
        const parsed = parsePredictedTriples(reading.content);
        if (!parsed.ok) {
          diagnostics.unparsed += 1;
          if (diagnostics.rawSamples.length < 5) {
            diagnostics.rawSamples.push({
              id: record.id,
              kind: parsed.reason,
              content: reading.content.slice(0, 400),
            });
          }
          predictions.set(
            record.id,
            settle(record, constrainReusePrediction(prior, record.initial, record.vocabulary)),
          );
          continue;
        }
        diagnostics.rejectedEntries += parsed.rejected;
        if (parsed.triples.length === 0) {
          diagnostics.parsedEmpty += 1;
          if (diagnostics.rawSamples.length < 5) {
            diagnostics.rawSamples.push({
              id: record.id,
              kind: 'parsed-empty',
              content: reading.content.slice(0, 400),
            });
          }
        }
        const merged = mergeCompletionPredictions(
          prior,
          parsed.triples,
          record.initial,
          record.vocabulary,
          unplaced,
        );
        if (merged.length === 0 && prior.length > 0) diagnostics.filteredToEmpty += 1;
        if (parsed.rejected > 0 && diagnostics.rawSamples.length < 5) {
          diagnostics.rawSamples.push({
            id: record.id,
            kind: 'rejected-entries',
            rejected: parsed.rejected,
            content: reading.content.slice(0, 400),
          });
        }
        predictions.set(record.id, settle(record, merged));
      }
    } finally {
      restore();
    }
  } else if (options.predictions !== null && options.termTyping) {
    arm = 'deepseek-term-typing';
    const provided = readPredictions(options.predictions, parsePredictedTriples);
    const baseUrl = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
    const { OpenAICompatibleLLM, createUsageTally, observeUsage } = await import(aiPath).catch(
      (error) => {
        throw new Error(`cannot load cortex-ai build; run \`pnpm build\` first: ${error.message}`);
      },
    );
    // A single-type vocabulary is assigned without any call, so the key is demanded only when an
    // ambiguous case actually needs the model.
    let llm = null;
    let tally = null;
    let restore = () => {};
    const ensureLlm = () => {
      if (llm !== null) return;
      const apiKey = process.env.DEEPSEEK_API_KEY;
      if (apiKey === undefined || apiKey.trim() === '') {
        throw new Error('DEEPSEEK_API_KEY is required for the term typing pass');
      }
      llm = new OpenAICompatibleLLM({
        baseUrl,
        apiKey,
        model: options.model,
        ...(options.thinking === 'default' ? {} : { thinking: { type: options.thinking } }),
        ...(options.reasoningEffort === 'default'
          ? {}
          : { reasoningEffort: options.reasoningEffort }),
        ...transport,
      });
      tally = createUsageTally();
      restore = observeUsage((usage, truncated, call) => tally.record(usage, truncated, call));
    };
    const maxTokens = llms4olMaxCompletionTokens(options.task, options.model);
    // Task A publishes identifiers with underscores while its triples use the natural-language
    // surface form, so the focused pass asks and assigns in that surface spelling.
    const surfaceTerms = (record) =>
      options.task !== 'A'
        ? record.sample.terms
        : [...new Set(record.sample.terms.map(vocabularySurfaceText))].filter((v) => v !== '');
    const surfaceTypes = (record) =>
      options.task !== 'A'
        ? record.sample.types
        : [...new Set(record.sample.types.map(vocabularySurfaceText))].filter((v) => v !== '');
    const unplacedOf = (record, prior) =>
      options.task === 'A'
        ? unplacedTaskATerms(prior, record.sample.terms, record.sample.types)
        : unplacedVocabularyTerms(record.sample, prior);
    const promptSample = (record, prior) =>
      options.task === 'A'
        ? {
            context: record.sample.context,
            terms: surfaceTerms(record),
            types: surfaceTypes(record),
            initial: restrictTaskATermTyping(
              prior,
              record.sample.terms,
              record.sample.types,
            ).filter(([, relation]) => relation === 'instance-of'),
          }
        : record.sample;
    const mergeOf = (record, prior, typing) =>
      options.task === 'A'
        ? mergeTaskATermTypingPredictions(prior, typing, record.sample.terms, record.sample.types)
        : mergeTermTypingPredictions(
            prior,
            typing,
            record.initial,
            record.vocabulary,
            record.sample.terms,
            record.sample.types,
          );
    const anyAmbiguous = selected.some((record) => {
      const prior = provided.get(record.id) ?? [];
      const unplaced = unplacedOf(record, prior);
      return (
        unplaced.length > 0 && singleTypeAssignments(unplaced, surfaceTypes(record)).length === 0
      );
    });
    if (anyAmbiguous && (process.env.DEEPSEEK_API_KEY ?? '').trim() === '') {
      throw new Error('DEEPSEEK_API_KEY is required for the term typing pass');
    }
    // Start from the constrained prior so a budget stop or a failed call keeps every earlier
    // prediction readable instead of turning the case into an empty answer.
    for (const record of selected) {
      predictions.set(
        record.id,
        settle(record, mergeOf(record, provided.get(record.id) ?? [], [])),
      );
    }
    try {
      for (const record of selected) {
        const prior = provided.get(record.id) ?? [];
        const unplaced = unplacedOf(record, prior);
        if (unplaced.length === 0) {
          attempted += 1;
          continue;
        }
        typingCases += 1;
        const forced = singleTypeAssignments(unplaced, surfaceTypes(record));
        forcedTerms += forced.length;
        // A single-type vocabulary forces every unplaced term to that type; only an ambiguous
        // type space needs a model call.
        const remaining = forced.length === 0 ? unplaced : [];
        if (remaining.length === 0) {
          predictions.set(record.id, settle(record, mergeOf(record, prior, forced)));
          attempted += 1;
          continue;
        }
        // A short answer that leaves requested terms unplaced is a coverage failure the parser
        // cannot see: every triple returned is valid JSON. One bounded follow-up call asks only
        // for what is still unplaced; two calls per case is the ceiling, so a model that keeps
        // under-answering cannot run up the bill.
        let acc = [...forced];
        let callsForCase = 0;
        let stopped = false;
        while (callsForCase < 2) {
          const mergedSoFar = mergeOf(record, prior, acc);
          const pending = unplacedOf(record, mergedSoFar);
          if (pending.length === 0) break;
          const prompt = buildLlms4olTermTypingPrompt(promptSample(record, mergedSoFar), pending);
          const promptTokensEstimate =
            estimateTokenUpperBound(prompt.system) +
            estimateTokenUpperBound(prompt.user) +
            estimateTokenUpperBound('\n\n');
          if (!canAffordCall(spentCny, options.budgetCny, promptTokensEstimate, maxTokens, rates)) {
            budgetStopped = selected.length - attempted;
            stopped = true;
            break;
          }
          let reading;
          try {
            ensureLlm();
            reading = await llm.completeReading(`${prompt.system}\n\n${prompt.user}`, {
              temperature: 0,
              maxTokens,
            });
          } catch (error) {
            diagnostics.failedCalls += 1;
            diagnostics.errors.push(`${record.id}: ${error.message}`);
            stopped = true;
            break;
          }
          callsForCase += 1;
          if (callsForCase === 1) attempted += 1;
          typingCalls += 1;
          const snapshot = tally.snapshot();
          promptTokens = snapshot.promptTokens;
          completionTokens = snapshot.completionTokens;
          spentCny = estimateCallCostCny(promptTokens, completionTokens, rates);
          if (reading.finishReason === 'length') diagnostics.truncated += 1;
          if (reading.content === '') diagnostics.emptyContent += 1;
          const parsed = parsePredictedTriples(reading.content);
          if (!parsed.ok) {
            diagnostics.unparsed += 1;
            if (diagnostics.rawSamples.length < 5) {
              diagnostics.rawSamples.push({
                id: record.id,
                kind: parsed.reason,
                content: reading.content.slice(0, 400),
              });
            }
            break;
          }
          diagnostics.rejectedEntries += parsed.rejected;
          if (parsed.triples.length === 0) {
            diagnostics.parsedEmpty += 1;
            if (diagnostics.rawSamples.length < 5) {
              diagnostics.rawSamples.push({
                id: record.id,
                kind: 'parsed-empty',
                content: reading.content.slice(0, 400),
              });
            }
          }
          if (parsed.rejected > 0 && diagnostics.rawSamples.length < 5) {
            diagnostics.rawSamples.push({
              id: record.id,
              kind: 'rejected-entries',
              rejected: parsed.rejected,
              content: reading.content.slice(0, 400),
            });
          }
          acc = [...acc, ...parsed.triples];
          predictions.set(record.id, settle(record, mergeOf(record, prior, acc)));
          if (callsForCase >= 2 || parsed.triples.length === 0) break;
        }
        if (callsForCase > 0 && predictions.get(record.id) === undefined) {
          predictions.set(record.id, settle(record, mergeOf(record, prior, acc)));
        }
        if (stopped) break;
      }
    } finally {
      restore();
    }
  } else {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (apiKey === undefined || apiKey.trim() === '') {
      throw new Error('DEEPSEEK_API_KEY is required for the model arm');
    }
    const baseUrl = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
    const { OpenAICompatibleLLM, createUsageTally, observeUsage } = await import(aiPath).catch(
      (error) => {
        throw new Error(`cannot load cortex-ai build; run \`pnpm build\` first: ${error.message}`);
      },
    );
    const llm = new OpenAICompatibleLLM({
      baseUrl,
      apiKey,
      model: options.model,
      ...(options.thinking === 'default' ? {} : { thinking: { type: options.thinking } }),
      ...(options.reasoningEffort === 'default'
        ? {}
        : { reasoningEffort: options.reasoningEffort }),
      ...transport,
    });
    const tally = createUsageTally();
    const restore = observeUsage((usage, truncated, call) => tally.record(usage, truncated, call));
    const maxTokens = llms4olMaxCompletionTokens(options.task, options.model);
    try {
      for (const record of selected) {
        const examples = examplesFor(record);
        const prompt = buildLlms4olPrompt(options.task, record.sample, {
          variant: options.promptVariant,
          ...(examples === undefined
            ? {}
            : { examples, exampleContextChars: options.exampleContextChars }),
        });
        const promptTokensEstimate =
          estimateTokenUpperBound(prompt.system) +
          estimateTokenUpperBound(prompt.user) +
          estimateTokenUpperBound('\n\n');
        if (!canAffordCall(spentCny, options.budgetCny, promptTokensEstimate, maxTokens, rates)) {
          budgetStopped = selected.length - attempted;
          break;
        }
        let reading;
        try {
          reading = await llm.completeReading(`${prompt.system}\n\n${prompt.user}`, {
            temperature: 0,
            maxTokens,
          });
        } catch (error) {
          diagnostics.failedCalls += 1;
          diagnostics.errors.push(`${record.id}: ${error.message}`);
          break;
        }
        attempted += 1;
        const snapshot = tally.snapshot();
        promptTokens = snapshot.promptTokens;
        completionTokens = snapshot.completionTokens;
        spentCny = estimateCallCostCny(promptTokens, completionTokens, rates);
        if (reading.finishReason === 'length') diagnostics.truncated += 1;
        if (reading.content === '') diagnostics.emptyContent += 1;
        const parsed = parsePredictedTriples(reading.content);
        if (!parsed.ok) {
          diagnostics.unparsed += 1;
          if (diagnostics.rawSamples.length < 5) {
            diagnostics.rawSamples.push({
              id: record.id,
              kind: parsed.reason,
              content: reading.content.slice(0, 400),
            });
          }
          predictions.set(record.id, []);
          continue;
        }
        diagnostics.rejectedEntries += parsed.rejected;
        if (parsed.triples.length === 0) {
          diagnostics.parsedEmpty += 1;
          if (diagnostics.rawSamples.length < 5) {
            diagnostics.rawSamples.push({
              id: record.id,
              kind: 'parsed-empty',
              content: reading.content.slice(0, 400),
            });
          }
        }
        const triples =
          options.task === 'B'
            ? constrainReusePrediction(parsed.triples, record.initial, record.vocabulary)
            : parsed.triples;
        if (parsed.triples.length > 0 && triples.length === 0) diagnostics.filteredToEmpty += 1;
        if (parsed.rejected > 0 && diagnostics.rawSamples.length < 5) {
          diagnostics.rawSamples.push({
            id: record.id,
            kind: 'rejected-entries',
            rejected: parsed.rejected,
            content: reading.content.slice(0, 400),
          });
        }
        predictions.set(record.id, settle(record, triples));
      }
    } finally {
      restore();
    }
  }

  const scoredCases = options.predictions !== null ? selected : selected.slice(0, attempted);
  const caseInputs = scoredCases.map((record) => ({
    id: record.id,
    task: options.task,
    gold: record.gold,
    initial: record.initial,
    vocabulary: record.vocabulary,
  }));
  const embeddings = options.family === 'semantic' ? readEmbeddings(options.embeddings) : null;
  const report = scoreLlms4olDataset(options.task, caseInputs, predictions, {
    family: options.family,
    fuzzyThreshold: options.fuzzyThreshold,
    ...(embeddings === null
      ? {}
      : { embeddings: embeddings.vectors, semanticThreshold: options.semanticThreshold }),
  });
  const complete =
    attempted === selected.length && diagnostics.failedCalls === 0 && budgetStopped === 0;
  const meta = {
    tool: 'tools/llms4ol-bench.mjs',
    task: options.task,
    arm,
    model: arm === 'provided-predictions' ? null : options.model,
    label: options.label,
    dataset: basename(options.input),
    datasetSha256,
    datasetCases: records.length,
    limit: options.limit,
    requested: selected.length,
    attempted,
    budgetStopped,
    budgetCny: options.budgetCny,
    spent: {
      promptTokens,
      completionTokens,
      cny: Number(spentCny.toFixed(6)),
      rates,
    },
    complete,
    sampling: 'first N records after sorting by id',
    family: options.family,
    fuzzyThreshold: options.family === 'fuzzy' ? options.fuzzyThreshold : null,
    semanticThreshold: options.family === 'semantic' ? options.semanticThreshold : null,
    embeddings:
      embeddings === null
        ? null
        : { model: embeddings.model, terms: embeddings.vectors.size, sha256: embeddings.sha256 },
    thinking: options.thinking === 'default' ? null : options.thinking,
    reasoningEffort: options.reasoningEffort === 'default' ? null : options.reasoningEffort,
    transport,
    promptVariant: options.promptVariant,
    retrieval,
    relationConstraint: 'closed-core-plus-given',
    endpointConstraint: options.task === 'B' ? 'declared-terms-and-types' : null,
    typingRoleConstraint: 'declared-type-subject-instance-of-dropped',
    coreRelations: [...LLMS4OL_CORE_RELATIONS],
    completionPass: options.completeUnplaced
      ? { cases: completionCases, calls: completionCalls }
      : null,
    termTypingPass: options.termTyping
      ? { cases: typingCases, calls: typingCalls, forced: forcedTerms }
      : null,
    evaluator:
      options.family === 'fuzzy'
        ? 'RapidFuzz Indel ratio + Hungarian aligned fuzzy graph similarity + micro task-group rows (no semantic)'
        : options.family === 'semantic'
          ? 'embedding cosine + Hungarian aligned semantic graph similarity + micro task-group rows'
          : 'exact graph similarity + micro task-group rows (no fuzzy, no semantic)',
  };

  console.log(
    `llms4ol: task=${meta.task} arm=${meta.arm} dataset=${meta.dataset} sha256=${datasetSha256.slice(0, 12)} cases=${records.length} requested=${selected.length} attempted=${attempted} budgetStopped=${budgetStopped} complete=${complete}`,
  );
  if (arm !== 'provided-predictions') {
    console.log(
      `cost: promptTokens=${promptTokens} completionTokens=${completionTokens} cny=${meta.spent.cny} budgetCny=${options.budgetCny}`,
    );
    console.log(
      `parse: unparsed=${diagnostics.unparsed} rejectedEntries=${diagnostics.rejectedEntries} truncated=${diagnostics.truncated} failedCalls=${diagnostics.failedCalls} emptyContent=${diagnostics.emptyContent} parsedEmpty=${diagnostics.parsedEmpty} filteredToEmpty=${diagnostics.filteredToEmpty}`,
    );
    for (const message of diagnostics.errors) console.log(`  error: ${message}`);
  }
  if (embeddings !== null) {
    console.log(
      `embeddings: model=${embeddings.model} terms=${embeddings.vectors.size} semanticThreshold=${options.semanticThreshold}`,
    );
  }
  if (retrieval !== null) {
    console.log(
      `retrieval: train=${retrieval.trainFile} trainCases=${retrieval.trainCases} k=${retrieval.k} provider=${retrieval.embedding.provider} model=${retrieval.embedding.model ?? 'none'} dims=${retrieval.embedding.dimensions} tokensEstimate=${retrieval.embedding.tokensEstimate} estimatedCostCny=${retrieval.embedding.estimatedCostCny}`,
    );
  }
  const graph = report.totals.macroGraph;
  console.log(
    `graph ${options.family} (macro): edgeF1=${format(graph.edgeF1)} neighborhood=${format(graph.neighborhoodSimilarity)} taxonomy=${format(graph.taxonomySimilarity)} graph=${format(graph.graphSimilarity)}`,
  );
  for (const group of ['term-typing', 'taxonomy', 'non-taxonomic']) {
    const row = report.totals.microGroups[group];
    console.log(
      `  ${group}: P=${format(row.precision)} R=${format(row.recall)} F1=${format(row.f1)} (tp=${row.tp} pred=${row.predicted} ref=${row.reference})`,
    );
  }
  if (options.out !== null) {
    const orderedPredictions = Object.fromEntries(
      [...predictions.entries()].sort(([left], [right]) => left.localeCompare(right)),
    );
    writeFileSync(
      options.out,
      `${JSON.stringify({ tool: meta.tool, meta, diagnostics, predictions: orderedPredictions, report }, null, 2)}\n`,
      'utf8',
    );
    console.log(`wrote ${options.out}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
