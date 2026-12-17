#!/usr/bin/env node
/**
 * OAEI Conference track harness: score an alignment zone against a crisp reference.
 *
 * The heavy lifting — conversion of OWL/RDF-XML into `OntologyDocument` values and reference pairs —
 * is `tools/oaei-prepare.py`, because the kernel has no XML parser. This tool reads the converted
 * JSON, calls the tested scorer in `packages/cortex-eval/dist/ontology-oaei.js`, and prints both a
 * readable summary and an optional JSON report.
 *
 * ## Two alphabets, one scored zone
 *
 * Classes and properties are proposed separately (`proposeAlignments` and
 * `proposePropertyAlignments`): each lexical proposer matches labels within its own alphabet
 * (exact, folded, token-normal), and the two zones are combined before scoring. The variant
 * selects which alphabet is scored, on the prediction side exactly as on the reference side: `M1`
 * classes, `M2` properties, `M3` both. `checkAlignment` still reads the whole combined zone, so a
 * property equivalence is checked as `owl:equivalentProperty` beside the class equivalences.
 *
 * ## Two arms, one report shape
 *
 * `--oracle none` (the default) is the deterministic arm: 0 LLM calls, 0 embeddings, 0 CNY.
 * `--oracle deepseek` adds the selective completion pass over the variant's entities: for each pair
 * whose lexical proposal leaves unmatched entities on both sides, one model call lists the unmatched
 * entities with their context (a class carries its parents; a property carries its kind, domain and
 * range) and asks for a JSON map from source name to target name. Every proposed map is then
 * admitted through the core's `extendAlignmentZone` (declared endpoints of one kind, one target per
 * source, the `caller-supplied` cue) — or, with `--verify`, held until a second strict pass answers
 * true/false for each candidate pair in batches of `--verify-batch`, and only the true ones are
 * admitted. A property oracle call also receives the aligned class pairs as context, so class
 * completion and property completion compose in that order for `M3`; that context is the
 * deterministic class zone (`proposeAlignments`) rather than the class zone the oracle extended,
 * so an unverified class proposal cannot steer the property pass. The verification prompt has two
 * recorded profiles: `strict` (the original conservative wording, only an exact concept identity
 * passes), `concept` (the same false conditions, but synonyms, spelling variants and compound
 * paraphrases of the same concept pass) and `concept-correspondence` (the `concept` question
 * without the blanket broader/narrower refusal, because conference reference correspondences pair
 * the closest counterpart even when one vocabulary splits a notion into more classes). The scorer
 * reads the zone that was actually produced, and
 * `checkAlignment` reports the two logical criteria over the merged model. The budget guard prices
 * the worst-case prompt and the model line's completion ceiling before every call across all
 * stages; a call that does not fit stops the pass and is counted in `budgetStopped`, never charged
 * past the budget.
 *
 * The workflow that invokes this file is dispatch-only, so no benchmark runs on every commit.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const VARIANTS = new Set(['M1', 'M2', 'M3']);
const ORACLES = new Set(['none', 'deepseek']);
const THINKING = new Set(['default', 'enabled', 'disabled']);
const EFFORTS = new Set(['default', 'low', 'high', 'max']);
const VERIFY_PROFILES = new Set(['strict', 'concept', 'concept-correspondence']);

function usage() {
  console.error(
    'usage: node tools/oaei-conference.mjs --input <cases.json> [--variant M1|M2|M3] [--label ra1] [--out report.json] [--oracle none|deepseek] [--verify] [--verify-batch 10] [--verify-profile strict|concept|concept-correspondence] [--model deepseek-chat] [--budget-cny 0.5] [--thinking default|enabled|disabled] [--reasoning-effort default|low|high|max]',
  );
}

function parseArgs(argv) {
  const options = {
    input: null,
    variant: 'M1',
    label: 'unspecified',
    out: null,
    oracle: 'none',
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    budgetCny: 0.5,
    thinking: 'default',
    reasoningEffort: 'default',
    verify: false,
    verifyBatch: 10,
    verifyProfile: 'strict',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (
      arg === '--input' ||
      arg === '--variant' ||
      arg === '--label' ||
      arg === '--out' ||
      arg === '--oracle' ||
      arg === '--model' ||
      arg === '--budget-cny' ||
      arg === '--thinking' ||
      arg === '--reasoning-effort' ||
      arg === '--verify-batch' ||
      arg === '--verify-profile'
    ) {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      index += 1;
      options[arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    } else if (arg === '--verify') {
      options.verify = true;
    } else if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (options.input === null) throw new Error('--input is required');
  if (!VARIANTS.has(options.variant)) {
    throw new Error(`--variant must be one of M1, M2, M3 (got ${JSON.stringify(options.variant)})`);
  }
  options.budgetCny = Number(options.budgetCny);
  if (!Number.isFinite(options.budgetCny) || options.budgetCny <= 0) {
    throw new Error('--budget-cny must be a positive number of CNY');
  }
  if (!ORACLES.has(options.oracle)) {
    throw new Error(
      `--oracle must be one of none, deepseek (got ${JSON.stringify(options.oracle)})`,
    );
  }
  if (!THINKING.has(options.thinking)) {
    throw new Error(`--thinking must be one of default, enabled, disabled`);
  }
  if (!EFFORTS.has(options.reasoningEffort)) {
    throw new Error(`--reasoning-effort must be one of default, low, high, max`);
  }
  if (!VERIFY_PROFILES.has(options.verifyProfile)) {
    throw new Error(
      `--verify-profile must be one of strict, concept, concept-correspondence (got ${JSON.stringify(options.verifyProfile)})`,
    );
  }
  options.verifyBatch = Number(options.verifyBatch);
  if (!Number.isInteger(options.verifyBatch) || options.verifyBatch < 1) {
    throw new Error('--verify-batch must be a positive integer');
  }
  if (options.verify && options.oracle === 'none') {
    throw new Error('--verify requires --oracle deepseek');
  }
  return options;
}

function format(value) {
  return Number(value).toFixed(4);
}

async function loadModule(path, label) {
  try {
    return await import(pathToFileURL(path).href);
  } catch (error) {
    throw new Error(`cannot load ${label} at ${path}; run \`pnpm build\` first: ${error.message}`);
  }
}

function compareCandidates(left, right) {
  if (left.source !== right.source) return left.source < right.source ? -1 : 1;
  if (left.target !== right.target) return left.target < right.target ? -1 : 1;
  if (left.entity !== right.entity) return left.entity < right.entity ? -1 : 1;
  return 0;
}

function emptyDropped() {
  return { unknownSource: 0, unknownTarget: 0, ambiguousName: 0, nonStringTarget: 0 };
}

function makeScope(name, enabled, verify) {
  return {
    name,
    enabled,
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    spentCny: 0,
    budgetStopped: 0,
    proposed: 0,
    accepted: 0,
    extensionRefused: 0,
    unparsed: 0,
    notAnObject: 0,
    truncated: 0,
    emptyContent: 0,
    failedCalls: 0,
    dropped: emptyDropped(),
    verify: verify
      ? {
          calls: 0,
          kept: 0,
          dropped: 0,
          missing: 0,
          invalid: 0,
          promptTokens: 0,
          completionTokens: 0,
          spentCny: 0,
          budgetStopped: 0,
          extensionRefused: 0,
          unparsed: 0,
          notAnObject: 0,
          truncated: 0,
          emptyContent: 0,
          failedCalls: 0,
        }
      : null,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const evalDir = join(REPO, 'packages', 'cortex-eval', 'dist');
  const scorer = await loadModule(join(evalDir, 'ontology-oaei.js'), 'cortex-eval scorer');
  const oracleModule = await loadModule(
    join(evalDir, 'ontology-oaei-oracle.js'),
    'cortex-eval oracle module',
  );
  const llms = await loadModule(join(evalDir, 'ontology-llms4ol.js'), 'cortex-eval helpers');
  const core = await loadModule(
    join(REPO, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js'),
    'cortex-core ontology entry',
  );
  const dataset = JSON.parse(readFileSync(options.input, 'utf8'));
  if (!Array.isArray(dataset.cases) || dataset.cases.length === 0) {
    throw new Error(`${options.input} has no cases`);
  }
  const scopes =
    options.variant === 'M1'
      ? ['class']
      : options.variant === 'M2'
        ? ['property']
        : ['class', 'property'];

  let oracle = null;
  let llm = null;
  let tally = null;
  let restore = () => {};
  let rates = null;
  let maxTokens = 0;
  if (options.oracle === 'deepseek') {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (apiKey === undefined || apiKey.trim() === '') {
      throw new Error('DEEPSEEK_API_KEY is required for --oracle deepseek');
    }
    const ai = await loadModule(
      join(REPO, 'packages', 'cortex-ai', 'dist', 'index.js'),
      'cortex-ai entry',
    );
    const transport = llms.llms4olTransportOptions(
      options.model,
      options.thinking,
      options.reasoningEffort,
    );
    llm = new ai.OpenAICompatibleLLM({
      baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
      apiKey,
      model: options.model,
      ...(options.thinking === 'default' ? {} : { thinking: { type: options.thinking } }),
      ...(options.reasoningEffort === 'default'
        ? {}
        : { reasoningEffort: options.reasoningEffort }),
      ...transport,
    });
    tally = ai.createUsageTally();
    restore = ai.observeUsage((usage, truncated, call) => tally.record(usage, truncated, call));
    rates = llms.llms4olDeepSeekRates(options.model);
    maxTokens = oracleModule.oracleMaxCompletionTokens(options.model);
    oracle = {
      enabled: true,
      provider: 'deepseek',
      model: options.model,
      budgetCny: options.budgetCny,
      rates,
      maxTokens,
      thinking: options.thinking === 'default' ? null : options.thinking,
      reasoningEffort: options.reasoningEffort === 'default' ? null : options.reasoningEffort,
      verifyProfile: options.verifyProfile,
      transport,
      scopes,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      spentCny: 0,
      budgetStopped: 0,
      extensionRefused: 0,
      unparsed: 0,
      notAnObject: 0,
      truncated: 0,
      emptyContent: 0,
      failedCalls: 0,
      dropped: emptyDropped(),
      errors: [],
      class: makeScope('class', scopes.includes('class'), options.verify),
      property: makeScope('property', scopes.includes('property'), options.verify),
    };
  }

  const classZones = new Map();
  const propertyZones = new Map();
  const items = [];
  const cases = [...dataset.cases].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const entry of cases) {
    const source = dataset.ontologies[entry.source];
    const target = dataset.ontologies[entry.target];
    if (source === undefined || target === undefined) continue;
    const classProposal = core.proposeAlignments(source.document, target.document);
    if (!classProposal.ok) continue;
    const propertyProposal = core.proposePropertyAlignments(
      source.document,
      target.document,
      classProposal.zone,
    );
    if (!propertyProposal.ok) continue;
    classZones.set(entry.id, classProposal.zone);
    propertyZones.set(entry.id, propertyProposal.zone);
    items.push({ entry, source, target });
  }

  const estimatePrompt = (prompt) =>
    llms.estimateTokenUpperBound(prompt.system) +
    llms.estimateTokenUpperBound(prompt.user) +
    llms.estimateTokenUpperBound('\n\n');
  const callModel = async (prompt, scope, verifyStage, label) => {
    oracle.calls += 1;
    scope.calls += 1;
    if (verifyStage) scope.verify.calls += 1;
    const before = tally.snapshot();
    let reading = null;
    let callError = null;
    try {
      reading = await llm.completeReading(`${prompt.system}\n\n${prompt.user}`, {
        temperature: 0,
        maxTokens,
      });
    } catch (error) {
      callError = error;
    }
    if (callError !== null) {
      oracle.failedCalls += 1;
      scope.failedCalls += 1;
      if (verifyStage) scope.verify.failedCalls += 1;
      oracle.errors.push(`${label}: ${callError.message}`);
      return null;
    }
    const after = tally.snapshot();
    const promptDelta = after.promptTokens - before.promptTokens;
    const completionDelta = after.completionTokens - before.completionTokens;
    oracle.promptTokens += promptDelta;
    oracle.completionTokens += completionDelta;
    oracle.spentCny = Number(
      llms.estimateCallCostCny(oracle.promptTokens, oracle.completionTokens, rates).toFixed(6),
    );
    scope.promptTokens += promptDelta;
    scope.completionTokens += completionDelta;
    if (verifyStage) {
      scope.verify.promptTokens += promptDelta;
      scope.verify.completionTokens += completionDelta;
    }
    if (reading.finishReason === 'length') {
      oracle.truncated += 1;
      scope.truncated += 1;
      if (verifyStage) scope.verify.truncated += 1;
    }
    if (reading.content === '') {
      oracle.emptyContent += 1;
      scope.emptyContent += 1;
      if (verifyStage) scope.verify.emptyContent += 1;
    }
    return reading;
  };

  const runScope = async (kind, zones, contextZones) => {
    if (oracle === null || !oracle[kind].enabled) return;
    const scope = oracle[kind];
    const pending = [];
    // Phase 1: propose over the unmatched entities of this alphabet.
    for (const item of items) {
      const zone = zones.get(item.entry.id);
      const inventory =
        kind === 'class'
          ? oracleModule.oracleInventory(item.source.document, item.target.document, zone)
          : oracleModule.oraclePropertyInventory(
              item.source.document,
              item.target.document,
              zone,
              contextZones === null ? undefined : contextZones.get(item.entry.id),
            );
      let assignments = [];
      if (inventory.source.length > 0 && inventory.target.length > 0) {
        const prompt =
          kind === 'class'
            ? oracleModule.buildOaeiOraclePrompt(inventory)
            : oracleModule.buildOaeiPropertyOraclePrompt(inventory);
        if (
          !llms.canAffordCall(
            oracle.spentCny,
            options.budgetCny,
            estimatePrompt(prompt),
            maxTokens,
            rates,
          )
        ) {
          scope.budgetStopped += 1;
          oracle.budgetStopped += 1;
        } else {
          const reading = await callModel(prompt, scope, false, `${item.entry.id} ${kind}`);
          if (reading !== null) {
            const parsed =
              kind === 'class'
                ? oracleModule.parseOaeiOracleAssignments(reading.content, inventory)
                : oracleModule.parseOaeiPropertyOracleAssignments(reading.content, inventory);
            if (!parsed.ok) {
              if (parsed.code === 'unparsed') {
                scope.unparsed += 1;
                oracle.unparsed += 1;
              } else {
                scope.notAnObject += 1;
                oracle.notAnObject += 1;
              }
            } else {
              for (const key of Object.keys(scope.dropped)) {
                scope.dropped[key] += parsed.dropped[key];
                oracle.dropped[key] += parsed.dropped[key];
              }
              assignments = parsed.assignments;
              scope.proposed += assignments.length;
            }
          }
        }
      }
      pending.push({ item, inventory, assignments });
    }
    // Phase 2: the strict verification pass. Only an explicit boolean true verdict admits a pair
    // through `extendAlignmentZone`; the budget guard runs before every call, and a call that does
    // not fit stops the remaining batches of that pair without charging.
    if (scope.verify !== null) {
      for (const held of pending) {
        if (held.assignments.length === 0) continue;
        const item = held.item;
        let zone = zones.get(item.entry.id);
        const batches = oracleModule.oracleVerificationBatches(
          held.assignments,
          options.verifyBatch,
        );
        for (const batch of batches) {
          const prompt =
            kind === 'class'
              ? oracleModule.buildOaeiOracleVerificationPrompt(
                  held.inventory,
                  batch,
                  options.verifyProfile,
                )
              : oracleModule.buildOaeiPropertyOracleVerificationPrompt(
                  held.inventory,
                  batch,
                  options.verifyProfile,
                );
          if (
            !llms.canAffordCall(
              oracle.spentCny,
              options.budgetCny,
              estimatePrompt(prompt),
              maxTokens,
              rates,
            )
          ) {
            scope.budgetStopped += 1;
            scope.verify.budgetStopped += 1;
            oracle.budgetStopped += 1;
            break;
          }
          const reading = await callModel(prompt, scope, true, `${item.entry.id} ${kind} verify`);
          if (reading === null) {
            scope.verify.dropped += batch.length;
            continue;
          }
          const verdicts = oracleModule.parseOaeiOracleVerdicts(reading.content, batch);
          if (!verdicts.ok) {
            if (verdicts.code === 'unparsed') {
              scope.unparsed += 1;
              scope.verify.unparsed += 1;
              oracle.unparsed += 1;
            } else {
              scope.notAnObject += 1;
              scope.verify.notAnObject += 1;
              oracle.notAnObject += 1;
            }
            scope.verify.dropped += batch.length;
            continue;
          }
          scope.verify.kept += verdicts.kept.length;
          scope.verify.dropped += verdicts.dropped;
          scope.verify.missing += verdicts.missing;
          scope.verify.invalid += verdicts.invalid;
          if (verdicts.kept.length > 0) {
            const extended = core.extendAlignmentZone(
              item.source.document,
              item.target.document,
              zone,
              verdicts.kept,
            );
            if (extended.ok) {
              zone = extended.zone;
              scope.accepted += verdicts.kept.length;
            } else {
              scope.extensionRefused += 1;
              scope.verify.extensionRefused += 1;
              oracle.extensionRefused += 1;
            }
          }
        }
        zones.set(item.entry.id, zone);
      }
    }
    scope.spentCny = Number(
      llms.estimateCallCostCny(scope.promptTokens, scope.completionTokens, rates).toFixed(6),
    );
    if (scope.verify !== null) {
      scope.verify.spentCny = Number(
        llms
          .estimateCallCostCny(scope.verify.promptTokens, scope.verify.completionTokens, rates)
          .toFixed(6),
      );
    }
  };

  try {
    if (oracle !== null) {
      // The property scope reads the deterministic class correspondence as its domain/range
      // context — the same context the standalone M2 arm was read with — rather than the zone
      // after the class oracle ran. A wrong oracle class pair would otherwise be presented to the
      // property pass as an accepted equivalence and pull its domain/range reasoning off target.
      const lexicalClassZones = new Map(classZones);
      await runScope('class', classZones, null);
      await runScope('property', propertyZones, lexicalClassZones);
    }
  } finally {
    restore();
  }

  const zones = new Map();
  for (const item of items) {
    const className = classZones.get(item.entry.id);
    const propertyZone = propertyZones.get(item.entry.id);
    if (className === undefined || propertyZone === undefined) continue;
    const candidates = [...className.candidates, ...propertyZone.candidates].sort(
      compareCandidates,
    );
    zones.set(item.entry.id, {
      sourceId: className.sourceId,
      targetId: className.targetId,
      candidates,
    });
  }

  const report = scorer.scoreOaeiDataset(dataset, options.variant, zones);
  const meta = { reference: options.label, variant: options.variant };
  console.log(
    `oaei conference: reference=${meta.reference} variant=${meta.variant} cases=${report.totals.cases} scored=${report.totals.scored} refused=${report.totals.refused} arm=${options.oracle === 'none' ? 'lexical' : `lexical+oracle(${options.model})${options.verify ? '+verify' : ''}`}`,
  );
  for (const row of report.cases) {
    if (!row.ok) {
      console.log(`  ${row.id}: refused (${row.reason})`);
      continue;
    }
    console.log(
      `  ${row.id}: ref=${row.reference} pred=${row.predicted} tp=${row.tp} fp=${row.fp} fn=${row.fn} P=${format(row.precision)} R=${format(row.recall)} F1=${format(row.f1)} logical(violations=${row.logical.violations}, conservative=${row.logical.conservative})`,
    );
  }
  console.log(
    `micro: P=${format(report.micro.precision)} R=${format(report.micro.recall)} F1=${format(report.micro.f1)} F2=${format(report.micro.f2)} F0.5=${format(report.micro.f05)} (tp=${report.micro.tp} fp=${report.micro.fp} fn=${report.micro.fn})`,
  );
  console.log(
    `logical: consistencyViolations=${report.totals.consistencyViolations} nonConservativeCases=${report.totals.nonConservativeCases} leakedEntailments=${report.totals.leakedEntailments} addedEntailments=${report.totals.addedEntailments}`,
  );
  if (oracle !== null) {
    console.log(
      `oracle: calls=${oracle.calls} promptTokens=${oracle.promptTokens} completionTokens=${oracle.completionTokens} cny=${oracle.spentCny} budgetCny=${options.budgetCny} budgetStopped=${oracle.budgetStopped} extensionRefused=${oracle.extensionRefused} unparsed=${oracle.unparsed} notAnObject=${oracle.notAnObject} truncated=${oracle.truncated} emptyContent=${oracle.emptyContent} failedCalls=${oracle.failedCalls}`,
    );
    for (const kind of ['class', 'property']) {
      const scope = oracle[kind];
      if (!scope.enabled) continue;
      console.log(
        `oracle ${kind}: calls=${scope.calls} proposed=${scope.proposed} accepted=${scope.accepted} promptTokens=${scope.promptTokens} completionTokens=${scope.completionTokens} cny=${scope.spentCny} budgetStopped=${scope.budgetStopped} extensionRefused=${scope.extensionRefused} unparsed=${scope.unparsed} notAnObject=${scope.notAnObject} truncated=${scope.truncated} emptyContent=${scope.emptyContent} failedCalls=${scope.failedCalls}`,
      );
      if (scope.verify !== null) {
        const verify = scope.verify;
        console.log(
          `oracle ${kind} verify: calls=${verify.calls} kept=${verify.kept} dropped=${verify.dropped} missing=${verify.missing} invalid=${verify.invalid} promptTokens=${verify.promptTokens} completionTokens=${verify.completionTokens} cny=${verify.spentCny} budgetStopped=${verify.budgetStopped} extensionRefused=${verify.extensionRefused} unparsed=${verify.unparsed} notAnObject=${verify.notAnObject} failedCalls=${verify.failedCalls}`,
        );
      }
      console.log(
        `oracle ${kind} dropped: unknownSource=${scope.dropped.unknownSource} unknownTarget=${scope.dropped.unknownTarget} ambiguousName=${scope.dropped.ambiguousName} nonStringTarget=${scope.dropped.nonStringTarget}`,
      );
    }
    for (const message of oracle.errors) console.log(`  oracle error: ${message}`);
  }
  if (options.out !== null) {
    writeFileSync(
      options.out,
      `${JSON.stringify({ tool: 'tools/oaei-conference.mjs', meta, oracle, report }, null, 2)}\n`,
      'utf8',
    );
    console.log(`wrote ${options.out}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
