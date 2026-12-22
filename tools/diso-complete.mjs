#!/usr/bin/env node
/**
 * DISO-OAEI 2026 Task 1 completion arm: candidate-restricted class matching with DeepSeek.
 *
 * ## What this does
 *
 * `tools/diso-global.mjs` emits the deterministic lexical alignment (0 model calls, 0 CNY). The
 * completion arm is the next stage of that harness: for every source class the lexical zone left
 * unmatched and for which a closed candidate list exists (an ambiguous shared label, a target
 * whose token set reaches the Jaccard threshold, or the same stemmed token bag), it asks the model
 * to choose the candidates that denote the same concept (possibly several when the reference
 * aligns same-named entities many-to-many) or none. The same pass also covers individuals: every
 * source individual left unmatched whose lexical key is shared with an unmatched target individual
 * is listed with the closed candidate list and the type/alias context the converter kept, so the
 * model can tell same-named individuals apart (a shared name alone is not enough). The candidate
 * lists themselves are built by `ontology-diso-completion.ts`; the parser maps the answer's
 * letters back to declared candidate IDs and refuses anything else by kind.
 *
 * A one-candidate individual item whose labels fold to the same name and that carries no alias
 * text on either side is admitted deterministically (`admitDisoIndividualCompletionItems`): the
 * shared label plus the absence of competing alias evidence is enough for a list that gives the
 * model no choice. On the class side, one-candidate `ambiguous-label` items whose source has a
 * named superclass are admitted (`admitDisoCompletionItems`) and multi-candidate lists whose
 * structure leaves one answer (identical candidates, a unique namespace hint, or a unique shared
 * parent) are resolved (`resolveDisoCompletionItems`); the model's answer for a resolved source
 * is ignored so the reading is deterministic. The class and individual prompts stay as they were,
 * and every deterministic selection is recorded beside the model selections.
 *
 * The arm never edits the lexical prediction: `diso-global.mjs --completions` merges these
 * selections only where neither endpoint is already matched, so a lexical proposal cannot be
 * overwritten. Every call is priced against a worst-case completion ceiling before it is sent and
 * the cumulative bill is estimated from the actual token counts of the usage ledger; `--budget-cny`
 * stops the arm and records `budgetStopped` when the next call does not fit.
 *
 * `--repeat N` (default 1) asks each batch N times with the same prompt and keeps a pair only when
 * at least `floor(N / 2) + 1` samples select it. DeepSeek's greedy decoding is not reproducible
 * across calls: run 50643182142 and its control 50640272321 sent byte-identical prompts and still
 * flipped 8 selections, losing two true positives and adding two judgeable false positives. The
 * majority vote is the stable reading of the same question, and with N=1 it is the single sample
 * every archived artifact used.
 *
 * On a reasoning line the vote is not free: DeepSeek's thinking mode ignores `temperature`,
 * `presence_penalty` and `frequency_penalty` (vendor documentation), so `repeat=3` is three
 * independent draws. Replaying both archived `deepseek-reasoner` artifacts under the current
 * pipeline reads 0.9474 (`choices`) and 0.9374 (`verdicts`), both below the published
 * `deepseek-chat` 0.9546, and the pre-registered single-sample arm (`repeat=1`, run 50933210902,
 * ¥6.010038) removes sampling noise yet still reads 0.9388 with 15 judgeable false positives
 * against 7. The published model line therefore stays `deepseek-chat`; a reasoning arm has to
 * solve the same-name precision–recall trade, not win a vote.
 *
 * `--answer-format auto|choices|verdicts` (default `auto`) chooses how the model reports each
 * item: `choices` lists the selected candidate letters, while `verdicts` asks for one boolean
 * verdict per listed candidate and makes every candidate an independent question. `auto` always
 * resolves to `choices`; `verdicts` is an explicit research switch only. The pre-registered
 * reasoning-line arm (run 50718731981, `auto` -> `verdicts`) scored R+ micro F1 0.9107 against the
 * 0.9297 single-choice baseline (tp 418 vs 430, 13 old true positives lost and 1 gained), so the
 * default stays `choices` on every model line. The two formats share the same item text,
 * candidate order, parser and merge.
 *
 * `--class-context none|definition` (default `none`) controls what evidence the class prompt prints
 * beside each label: the name, namespace hint and parents alone, or also the definition/comment the
 * converter read from the ontology into each class's `note`. Items, candidate order, the parser,
 * the deterministic admissions and the merge are identical in both settings, so an arm that turns
 * it on changes one sentence-level input. Individual prompts already carry their short alias text
 * and are untouched.
 *
 * `--items-only` writes the deterministic candidate inventory and exits without requiring a
 * credential, which is how the workflow's dry run and the CLI tests inspect what would be asked.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);

function usage() {
  console.error(
    'usage: node tools/diso-complete.mjs --input <cases.json> [--out completions.json] [--budget-cny 5] [--model deepseek-chat] [--batch-size 12] [--repeat 1] [--answer-format auto|choices|verdicts] [--class-context none|definition] [--extension off|on] [--items-out items.json] [--items-only]',
  );
}

const ANSWER_FORMATS = new Set(['auto', 'choices', 'verdicts']);
const CLASS_CONTEXTS = new Set(['none', 'definition']);
const EXTENSION_MODES = new Set(['off', 'on']);

function parseArgs(argv) {
  const options = {
    input: null,
    out: null,
    budgetCny: 5,
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    batchSize: 12,
    repeat: 1,
    answerFormat: 'auto',
    classContext: 'none',
    extension: 'off',
    itemsOut: null,
    itemsOnly: false,
  };
  const numeric = new Set(['budget-cny', 'batch-size', 'repeat']);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg === '--items-only') {
      options.itemsOnly = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new Error(`unknown argument ${arg}`);
    const name = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    index += 1;
    if (name === 'input') options.input = value;
    else if (name === 'out') options.out = value;
    else if (name === 'model') options.model = value;
    else if (name === 'items-out') options.itemsOut = value;
    else if (name === 'answer-format') {
      if (!ANSWER_FORMATS.has(value)) {
        throw new Error(
          `--answer-format must be auto, choices or verdicts, got ${JSON.stringify(value)}`,
        );
      }
      options.answerFormat = value;
    } else if (name === 'class-context') {
      if (!CLASS_CONTEXTS.has(value)) {
        throw new Error(`--class-context must be none or definition, got ${JSON.stringify(value)}`);
      }
      options.classContext = value;
    } else if (name === 'extension') {
      if (!EXTENSION_MODES.has(value)) {
        throw new Error(`--extension must be off or on, got ${JSON.stringify(value)}`);
      }
      options.extension = value;
    } else if (numeric.has(name)) {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`--${name} must be a positive number, got ${JSON.stringify(value)}`);
      }
      if (name === 'budget-cny') options.budgetCny = parsed;
      else {
        if (!Number.isInteger(parsed)) throw new Error(`--${name} must be an integer`);
        if (name === 'batch-size') options.batchSize = parsed;
        else options.repeat = parsed;
      }
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (options.input === null) throw new Error('--input is required');
  if (!options.itemsOnly && options.out === null) throw new Error('--out is required');
  return options;
}

async function loadModule(path, label) {
  try {
    return await import(pathToFileURL(path).href);
  } catch (error) {
    throw new Error(`cannot load ${label} at ${path}; run \`pnpm build\` first: ${error.message}`);
  }
}

function format(value) {
  return Number(value).toFixed(4);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const completionModule = await loadModule(
    join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-diso-completion.js'),
    'cortex-eval DISO completion module',
  );
  const scorer = await loadModule(
    join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-diso.js'),
    'cortex-eval DISO scorer',
  );
  const llms = await loadModule(
    join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-llms4ol.js'),
    'cortex-eval budget helpers',
  );
  const core = await loadModule(
    join(REPO, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js'),
    'cortex-core ontology entry',
  );

  const dataset = JSON.parse(readFileSync(options.input, 'utf8'));
  if (!Array.isArray(dataset.cases) || dataset.cases.length === 0) {
    throw new Error(`${options.input} has no cases`);
  }
  if (dataset.ontologies === null || typeof dataset.ontologies !== 'object') {
    throw new Error(`${options.input} has no ontologies`);
  }
  const cases = [...dataset.cases].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );

  const matchedByCase = new Map();
  const matchedPairsByCase = new Map();
  const classItemsByCase = new Map();
  const individualItemsByCase = new Map();
  const extensionItemsByCase = new Map();
  const admittedByCase = new Map();
  const admittedIndividualsByCase = new Map();
  let totalItems = 0;
  let totalAdmitted = 0;
  let totalAdmittedIndividuals = 0;
  let totalBatches = 0;
  let totalExtensionItems = 0;
  let totalExtensionBatches = 0;
  for (const entry of cases) {
    const source = dataset.ontologies[entry.source];
    const target = dataset.ontologies[entry.target];
    if (source === undefined || target === undefined) {
      throw new Error(
        `pair ${entry.id} names an ontology missing from the fixture (${entry.source}, ${entry.target})`,
      );
    }
    const classProposal = core.proposeAlignments(source.document, target.document);
    if (!classProposal.ok) {
      throw new Error(`pair ${entry.id}: class proposal refused (${classProposal.reason})`);
    }
    const classMatched = {
      sources: classProposal.zone.candidates.map((candidate) => candidate.source),
      targets: classProposal.zone.candidates.map((candidate) => candidate.target),
    };
    const classAliasPairs = scorer.extendDisoClassAliasPairs(source, target, classMatched);
    const classMatchedWithAliases = {
      sources: [...classMatched.sources, ...classAliasPairs.map((pair) => pair.source)],
      targets: [...classMatched.targets, ...classAliasPairs.map((pair) => pair.target)],
    };
    const classItems = completionModule.buildDisoCompletionItems(
      source.document,
      target.document,
      classMatchedWithAliases,
    );
    const sourceIndividuals = Array.isArray(source.individuals) ? source.individuals : [];
    const targetIndividuals = Array.isArray(target.individuals) ? target.individuals : [];
    const individualProposal = completionModule.proposeIndividuals(
      sourceIndividuals,
      targetIndividuals,
    );
    const individualMatched = {
      sources: individualProposal.map((pair) => pair.source),
      targets: individualProposal.map((pair) => pair.target),
    };
    const individualItems = completionModule.buildDisoIndividualCompletionItems(
      sourceIndividuals,
      targetIndividuals,
      individualMatched,
    );
    const admitted = [
      ...completionModule.admitDisoCompletionItems(classItems),
      ...completionModule.resolveDisoCompletionItems(classItems),
    ].sort((left, right) =>
      left.source < right.source
        ? -1
        : left.source > right.source
          ? 1
          : left.target < right.target
            ? -1
            : left.target > right.target
              ? 1
              : 0,
    );
    admittedByCase.set(entry.id, admitted);
    totalAdmitted += admitted.length;
    const admittedIndividuals =
      completionModule.admitDisoIndividualCompletionItems(individualItems);
    admittedIndividualsByCase.set(entry.id, admittedIndividuals);
    totalAdmittedIndividuals += admittedIndividuals.length;
    const matchedPairs = [
      ...classProposal.zone.candidates.map((candidate) => ({
        source: candidate.source,
        target: candidate.target,
      })),
      ...classAliasPairs,
      ...individualProposal,
    ];
    matchedPairsByCase.set(entry.id, matchedPairs);
    matchedByCase.set(entry.id, {
      sources: [...classMatchedWithAliases.sources, ...individualMatched.sources],
      targets: [...classMatchedWithAliases.targets, ...individualMatched.targets],
    });
    classItemsByCase.set(entry.id, classItems);
    individualItemsByCase.set(entry.id, individualItems);
    totalItems += classItems.length + individualItems.length;
    totalBatches +=
      completionModule.chunkDisoCompletionItems(classItems, options.batchSize).length +
      completionModule.chunkDisoCompletionItems(individualItems, options.batchSize).length;
    // The deterministic inventory lists the extension items the deterministic admissions imply;
    // the model-backed run rebuilds them after the completion selections are merged, because an
    // already-matched same-name source is what the extension pass starts from.
    const deterministicPairs = [...matchedPairs, ...admitted, ...admittedIndividuals];
    const extensionItems =
      options.extension === 'on'
        ? completionModule.buildDisoExtensionItems(
            { document: source.document, individuals: sourceIndividuals },
            { document: target.document, individuals: targetIndividuals },
            deterministicPairs,
          )
        : [];
    extensionItemsByCase.set(entry.id, extensionItems);
    totalExtensionItems += extensionItems.length;
    totalExtensionBatches +=
      completionModule.chunkDisoCompletionItems(extensionItems, options.batchSize).length;
  }

  if (options.itemsOut !== null) {
    const payload = {
      tool: 'tools/diso-complete.mjs',
      items: Object.fromEntries([...classItemsByCase.entries()]),
      individualItems: Object.fromEntries([...individualItemsByCase.entries()]),
      extensionItems: Object.fromEntries([...extensionItemsByCase.entries()]),
      admitted: Object.fromEntries([...admittedByCase.entries()]),
      admittedIndividuals: Object.fromEntries([...admittedIndividualsByCase.entries()]),
    };
    writeFileSync(options.itemsOut, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }
  if (options.itemsOnly) {
    console.log(
      `diso completion items: cases=${cases.length} items=${totalItems} batches=${totalBatches} batchSize=${options.batchSize} extensionItems=${totalExtensionItems} extensionBatches=${totalExtensionBatches}`,
    );
    return;
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (apiKey === undefined || apiKey.trim() === '') {
    throw new Error('DEEPSEEK_API_KEY is required for the completion arm');
  }
  const ai = await loadModule(
    join(REPO, 'packages', 'cortex-ai', 'dist', 'index.js'),
    'cortex-ai provider adapters',
  );
  // The model line decides both the completion ceiling and the transport allowance: a reasoning
  // line spends tokens on its chain of thought before the JSON answer and needs the longer
  // deadline, while `deepseek-chat` keeps the short ceiling and the default transport. The rates
  // follow the same line, so the budget guard prices the model that is actually called.
  const rates = llms.llms4olDeepSeekRates(options.model);
  // The reasoning line needs a higher completion ceiling than the LLMs4OL share: at 12,288 tokens
  // run 50472495654 truncated 5 of 12 batches of twelve items (`finish_reason: length`, empty
  // content after the chain of thought), losing half the items, and at 32,768 tokens run
  // 50698033901 truncated 1 of 84 calls the same way. The V3.2 reasoning line returns up to
  // 65,536 tokens; the budget guard prices that ceiling at the Pro rates before each call.
  const pro = rates === llms.LLMS4OL_DEEPSEEK_PRO_RATES;
  const maxCompletionTokens = pro
    ? Math.max(llms.llms4olMaxCompletionTokens('B', options.model), 65536)
    : llms.llms4olMaxCompletionTokens('B', options.model);
  const answerFormat = options.answerFormat === 'auto' ? 'choices' : options.answerFormat;
  const transport = llms.llms4olTransportOptions(options.model, 'default', 'default');
  const baseUrl = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
  const llm = new ai.OpenAICompatibleLLM({
    baseUrl,
    apiKey,
    model: options.model,
    ...transport,
  });
  const tally = ai.createUsageTally();
  let restore = () => {};
  restore = ai.observeUsage((usage, truncated, call) => tally.record(usage, truncated, call));

  const meta = {
    arm: 'deepseek-completion',
    model: options.model,
    budgetCny: options.budgetCny,
    maxCompletionTokens,
    answerFormat,
    classContext: options.classContext,
    extension: options.extension,
    batchSize: options.batchSize,
    repeat: options.repeat,
    items: totalItems,
    extensionItems: totalExtensionItems,
    admitted: totalAdmitted,
    admittedIndividuals: totalAdmittedIndividuals,
    batches: totalBatches,
    extensionBatches: totalExtensionBatches,
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    truncated: 0,
    emptyContent: 0,
    failedCalls: 0,
    budgetStopped: 0,
    unparsed: 0,
    notAnObject: 0,
    missingMatches: 0,
    dropped: { ...completionModule.emptyDisoCompletionDropped() },
    conflictsDropped: 0,
    minorityDropped: 0,
    selections: 0,
    extensionSelections: 0,
    errors: [],
  };
  let spentCny = 0;
  let budgetStopped = false;
  const selectionsByCase = new Map(cases.map((entry) => [entry.id, []]));
  const extensionSelectionsByCase = new Map(cases.map((entry) => [entry.id, []]));

  // Ask one batch group and return the majority-voted selections. A budget stop or a failed call
  // returns `stopped: true` so the caller ends the whole arm exactly as the previous single-loop
  // version did, with `complete` false.
  const ask = async (entryId, items, buildPrompt) => {
    const selections = [];
    for (const batch of completionModule.chunkDisoCompletionItems(items, options.batchSize)) {
      const prompt = buildPrompt(entryId, batch);
      const promptEstimate =
        llms.estimateTokenUpperBound(prompt.system) +
        llms.estimateTokenUpperBound(prompt.user) +
        llms.estimateTokenUpperBound('\n\n');
      const votes = new Map();
      for (let sample = 0; sample < options.repeat; sample += 1) {
        if (
          !llms.canAffordCall(
            spentCny,
            options.budgetCny,
            promptEstimate,
            maxCompletionTokens,
            rates,
          )
        ) {
          budgetStopped = true;
          meta.budgetStopped += 1;
          return { selections, stopped: true };
        }
        const before = tally.snapshot();
        let reading;
        try {
          reading = await llm.completeReading(`${prompt.system}\n\n${prompt.user}`, {
            temperature: 0,
            maxTokens: maxCompletionTokens,
          });
        } catch (error) {
          meta.failedCalls += 1;
          meta.errors.push(`${entryId}: ${error.message}`);
          return { selections, stopped: true };
        }
        meta.calls += 1;
        const after = tally.snapshot();
        meta.promptTokens += after.promptTokens - before.promptTokens;
        meta.completionTokens += after.completionTokens - before.completionTokens;
        spentCny = llms.estimateCallCostCny(meta.promptTokens, meta.completionTokens, rates);
        if (reading.finishReason === 'length') meta.truncated += 1;
        if (reading.content === '') meta.emptyContent += 1;
        const parsed = completionModule.parseDisoCompletion(reading.content, batch);
        if (!parsed.ok) {
          if (parsed.code === 'unparsed') meta.unparsed += 1;
          else if (parsed.code === 'not-an-object') meta.notAnObject += 1;
          else meta.missingMatches += 1;
          continue;
        }
        for (const key of Object.keys(meta.dropped)) {
          meta.dropped[key] += parsed.dropped[key];
        }
        for (const selection of parsed.selections) {
          const voteKey = `${selection.source}\u0000${selection.target}`;
          votes.set(voteKey, (votes.get(voteKey) ?? 0) + 1);
        }
      }
      const threshold = Math.floor(options.repeat / 2) + 1;
      for (const [voteKey, count] of votes) {
        if (count < threshold) {
          meta.minorityDropped += 1;
          continue;
        }
        const [source, target] = voteKey.split('\u0000');
        selections.push({ source, target });
      }
    }
    return { selections, stopped: false };
  };

  const completions = {};
  const extensions = {};
  const effectivePairsByCase = new Map();
  let stopped = false;
  try {
    for (const entry of cases) {
      const groups = [
        {
          items: classItemsByCase.get(entry.id),
          buildPrompt: (pairId, batch) =>
            completionModule.buildDisoCompletionPrompt(
              pairId,
              batch,
              answerFormat,
              options.classContext,
            ),
        },
        {
          items: individualItemsByCase.get(entry.id),
          buildPrompt: (pairId, batch) =>
            completionModule.buildDisoIndividualCompletionPrompt(pairId, batch, answerFormat),
        },
      ];
      for (const group of groups) {
        const result = await ask(entry.id, group.items, group.buildPrompt);
        selectionsByCase.get(entry.id).push(...result.selections);
        if (result.stopped) {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
    }
    // Merge the completion selections exactly as the scorer will, so the extension candidates are
    // built against the alignment state the scorer sees (lexical zone plus accepted completions).
    for (const entry of cases) {
      const matched = matchedByCase.get(entry.id);
      const baseSources = new Set(matched.sources);
      const baseTargets = new Set(matched.targets);
      const seenPairs = new Set();
      const chosen = [];
      const admitted = admittedByCase.get(entry.id) ?? [];
      const admittedIndividuals = admittedIndividualsByCase.get(entry.id) ?? [];
      const deterministicSources = new Set(admitted.map((selection) => selection.source));
      const modelSelections = selectionsByCase
        .get(entry.id)
        .filter((selection) => !deterministicSources.has(selection.source));
      const ordered = [...admitted, ...admittedIndividuals, ...modelSelections].sort((left, right) =>
        left.source < right.source
          ? -1
          : left.source > right.source
            ? 1
            : left.target < right.target
              ? -1
              : left.target > right.target
                ? 1
                : 0,
      );
      for (const selection of ordered) {
        const key = `${selection.source}\u0000${selection.target}`;
        // A class may have several same-named counterparts on the other side and several source
        // classes may share one target, so only the lexical zone and an exact repeat are refused.
        if (
          baseSources.has(selection.source) ||
          baseTargets.has(selection.target) ||
          seenPairs.has(key)
        ) {
          meta.conflictsDropped += 1;
          continue;
        }
        seenPairs.add(key);
        chosen.push({ source: selection.source, target: selection.target });
      }
      completions[entry.id] = chosen;
      meta.selections += chosen.length;
      effectivePairsByCase.set(entry.id, [
        ...(matchedPairsByCase.get(entry.id) ?? []),
        ...admitted,
        ...admittedIndividuals,
        ...chosen,
      ]);
    }
    if (!stopped && options.extension === 'on') {
      let actualExtensionItems = 0;
      let actualExtensionBatches = 0;
      for (const entry of cases) {
        const source = dataset.ontologies[entry.source];
        const target = dataset.ontologies[entry.target];
        const sourceIndividuals = Array.isArray(source.individuals) ? source.individuals : [];
        const targetIndividuals = Array.isArray(target.individuals) ? target.individuals : [];
        // The deterministic cross-kind and case-variant arms run after completion in the scorer;
        // applying them here too keeps a target those arms will claim out of the extension list.
        let effectivePairs = effectivePairsByCase.get(entry.id) ?? [];
        const crossKind = scorer.extendDisoIndividualClassPairs(
          { document: source.document, individuals: sourceIndividuals },
          target,
          {
            sources: effectivePairs.map((pair) => pair.source),
            targets: effectivePairs.map((pair) => pair.target),
          },
        );
        effectivePairs = [...effectivePairs, ...crossKind];
        const caseVariant = scorer.extendDisoCaseVariantPairs(
          { document: source.document, individuals: sourceIndividuals },
          { document: target.document, individuals: targetIndividuals },
          {
            sources: effectivePairs.map((pair) => pair.source),
            targets: effectivePairs.map((pair) => pair.target),
          },
        );
        effectivePairs = [...effectivePairs, ...caseVariant];
        const extensionItems = completionModule.buildDisoExtensionItems(
          { document: source.document, individuals: sourceIndividuals },
          { document: target.document, individuals: targetIndividuals },
          effectivePairs,
        );
        extensionItemsByCase.set(entry.id, extensionItems);
        actualExtensionItems += extensionItems.length;
        actualExtensionBatches += completionModule.chunkDisoCompletionItems(
          extensionItems,
          options.batchSize,
        ).length;
        if (extensionItems.length === 0) continue;
        const result = await ask(entry.id, extensionItems, (pairId, batch) =>
          completionModule.buildDisoExtensionPrompt(
            pairId,
            batch,
            answerFormat,
            options.classContext,
          ),
        );
        extensionSelectionsByCase.get(entry.id).push(...result.selections);
        if (result.stopped) {
          stopped = true;
          break;
        }
      }
      meta.extensionItems = actualExtensionItems;
      meta.extensionBatches = actualExtensionBatches;
    }
  } finally {
    restore();
  }

  for (const entry of cases) {
    const extensionSeen = new Set();
    const extensionChosen = [];
    for (const selection of extensionSelectionsByCase.get(entry.id)) {
      const key = `${selection.source}\u0000${selection.target}`;
      if (extensionSeen.has(key)) continue;
      extensionSeen.add(key);
      extensionChosen.push({ source: selection.source, target: selection.target });
    }
    extensionChosen.sort((left, right) =>
      left.source < right.source
        ? -1
        : left.source > right.source
          ? 1
          : left.target < right.target
            ? -1
            : left.target > right.target
              ? 1
              : 0,
    );
    extensions[entry.id] = extensionChosen;
    meta.extensionSelections += extensionChosen.length;
  }
  meta.spentCny = Number(spentCny.toFixed(6));
  meta.complete = meta.failedCalls === 0 && !budgetStopped;

  const payload = {
    tool: 'tools/diso-complete.mjs',
    meta,
    completions,
    extensions,
  };
  writeFileSync(options.out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(
    `diso completion: model=${meta.model} items=${meta.items} extensionItems=${meta.extensionItems} admitted=${meta.admitted} admittedIndividuals=${meta.admittedIndividuals} batches=${meta.batches} extensionBatches=${meta.extensionBatches} calls=${meta.calls} selections=${meta.selections} extensionSelections=${meta.extensionSelections} conflictsDropped=${meta.conflictsDropped} spentCny=${meta.spentCny} budgetCny=${meta.budgetCny} budgetStopped=${meta.budgetStopped} failedCalls=${meta.failedCalls} dropped=${JSON.stringify(meta.dropped)} complete=${meta.complete}`,
  );
  if (options.itemsOut !== null) console.log(`wrote items to ${options.itemsOut}`);
  console.log(`wrote completions to ${options.out}`);
  for (const entry of cases) {
    const chosen = completions[entry.id];
    console.log(`  ${entry.id}: completions=${chosen.length} extensions=${extensions[entry.id].length}`);
  }
  if (meta.calls > 0) {
    console.log(
      `cost: promptTokens=${meta.promptTokens} completionTokens=${meta.completionTokens} cny=${format(meta.spentCny)}`,
    );
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
