#!/usr/bin/env node
/**
 * OAEI Conference track harness: score an alignment zone against a crisp reference.
 *
 * The heavy lifting — conversion of OWL/RDF-XML into `OntologyDocument` values and reference pairs —
 * is `tools/oaei-prepare.py`, because the kernel has no XML parser. This tool reads the converted
 * JSON, calls the tested scorer in `packages/cortex-eval/dist/ontology-oaei.js`, and prints both a
 * readable summary and an optional JSON report.
 *
 * ## Two arms, one report shape
 *
 * `--oracle none` (the default) is the deterministic arm: the kernel's label proposer (exact, folded,
 * token-normal) and nothing else — 0 LLM calls, 0 embeddings, 0 CNY. `--oracle deepseek` adds the
 * selective completion pass: for each pair whose lexical proposal leaves unmatched classes on both
 * sides, one model call lists the unmatched classes of both vocabularies with their parents and asks
 * for a JSON map from source name to target name. Every accepted map is admitted through the core's
 * `extendAlignmentZone` (declared endpoints, one target per source, the `caller-supplied` cue), the
 * scorer reads the zone that was actually produced, and `checkAlignment` still reports the two
 * logical criteria over the merged model. The budget guard prices the worst-case prompt and the
 * model line's completion ceiling before every call; a call that does not fit stops the pass and is
 * counted in `budgetStopped`, never charged past the budget.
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

function usage() {
  console.error(
    'usage: node tools/oaei-conference.mjs --input <cases.json> [--variant M1|M2|M3] [--label ra1] [--out report.json] [--oracle none|deepseek] [--model deepseek-chat] [--budget-cny 0.5] [--thinking default|enabled|disabled] [--reasoning-effort default|low|high|max]',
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
      arg === '--reasoning-effort'
    ) {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      index += 1;
      options[arg.slice(2)] = value;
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
      transport,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      spentCny: 0,
      budgetStopped: 0,
      accepted: 0,
      extensionRefused: 0,
      unparsed: 0,
      notAnObject: 0,
      truncated: 0,
      emptyContent: 0,
      failedCalls: 0,
      dropped: { unknownSource: 0, unknownTarget: 0, ambiguousName: 0, nonStringTarget: 0 },
      errors: [],
    };
  }

  const zones = new Map();
  const cases = [...dataset.cases].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  try {
    for (const entry of cases) {
      const source = dataset.ontologies[entry.source];
      const target = dataset.ontologies[entry.target];
      if (source === undefined || target === undefined) continue;
      const proposal = core.proposeAlignments(source.document, target.document);
      if (!proposal.ok) continue;
      let zone = proposal.zone;
      if (oracle !== null) {
        const inventory = oracleModule.oracleInventory(source.document, target.document, zone);
        if (inventory.source.length > 0 && inventory.target.length > 0) {
          const prompt = oracleModule.buildOaeiOraclePrompt(inventory);
          const promptTokensEstimate =
            llms.estimateTokenUpperBound(prompt.system) +
            llms.estimateTokenUpperBound(prompt.user) +
            llms.estimateTokenUpperBound('\n\n');
          if (
            !llms.canAffordCall(
              oracle.spentCny,
              options.budgetCny,
              promptTokensEstimate,
              maxTokens,
              rates,
            )
          ) {
            oracle.budgetStopped += 1;
          } else {
            oracle.calls += 1;
            let reading;
            try {
              reading = await llm.completeReading(`${prompt.system}\n\n${prompt.user}`, {
                temperature: 0,
                maxTokens,
              });
            } catch (error) {
              oracle.failedCalls += 1;
              oracle.errors.push(`${entry.id}: ${error.message}`);
              continue;
            }
            const snapshot = tally.snapshot();
            oracle.promptTokens = snapshot.promptTokens;
            oracle.completionTokens = snapshot.completionTokens;
            oracle.spentCny = Number(
              llms
                .estimateCallCostCny(snapshot.promptTokens, snapshot.completionTokens, rates)
                .toFixed(6),
            );
            if (reading.finishReason === 'length') oracle.truncated += 1;
            if (reading.content === '') oracle.emptyContent += 1;
            const parsed = oracleModule.parseOaeiOracleAssignments(reading.content, inventory);
            if (!parsed.ok) {
              if (parsed.code === 'unparsed') oracle.unparsed += 1;
              else oracle.notAnObject += 1;
              continue;
            }
            for (const key of Object.keys(oracle.dropped)) {
              oracle.dropped[key] += parsed.dropped[key];
            }
            if (parsed.assignments.length === 0) continue;
            const extended = core.extendAlignmentZone(
              source.document,
              target.document,
              zone,
              parsed.assignments,
            );
            if (extended.ok) {
              zone = extended.zone;
              oracle.accepted += parsed.assignments.length;
            } else {
              oracle.extensionRefused += 1;
            }
          }
        }
      }
      zones.set(entry.id, zone);
    }
  } finally {
    restore();
  }

  const report = scorer.scoreOaeiDataset(dataset, options.variant, zones);
  const meta = { reference: options.label, variant: options.variant };
  console.log(
    `oaei conference: reference=${meta.reference} variant=${meta.variant} cases=${report.totals.cases} scored=${report.totals.scored} refused=${report.totals.refused} arm=${options.oracle === 'none' ? 'lexical' : `lexical+oracle(${options.model})`}`,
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
      `oracle: calls=${oracle.calls} accepted=${oracle.accepted} promptTokens=${oracle.promptTokens} completionTokens=${oracle.completionTokens} cny=${oracle.spentCny} budgetCny=${options.budgetCny} budgetStopped=${oracle.budgetStopped} extensionRefused=${oracle.extensionRefused} unparsed=${oracle.unparsed} notAnObject=${oracle.notAnObject} truncated=${oracle.truncated} emptyContent=${oracle.emptyContent} failedCalls=${oracle.failedCalls}`,
    );
    console.log(
      `oracle dropped: unknownSource=${oracle.dropped.unknownSource} unknownTarget=${oracle.dropped.unknownTarget} ambiguousName=${oracle.dropped.ambiguousName} nonStringTarget=${oracle.dropped.nonStringTarget}`,
    );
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
