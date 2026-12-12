#!/usr/bin/env node
/**
 * Bar 1 of the reranking registration, evaluated instead of printed.
 *
 * `benchmark-cortex-memory.yml` declares the bar in its own input description: *"fallbacks must be
 * zero ... `fallbacks > 0` is registered as an ASSEMBLY FAILURE, not as evidence that reranking does
 * not help"*. `report.ts` prints the counter and that sentence beside it, and **no step read it**.
 * Dispatch `48925857293` degraded on 1,000 of its 2,000 scoring calls and the job failed on a
 * different gate -- repeat identity, 378 questions carrying two different prompts, which was a
 * *symptom* of the same degradation and not a statement about it. A bar no checker evaluates is the
 * defect `C2` produced a round earlier: a document claiming a criterion the build does not read.
 *
 * ## Why the counter has two homes
 *
 * When the harness index ranks (`relevanceSignal: 'retrieval-anchored'`), the census is
 * `memoryArmConfig.rerank.census`. When the **product** ranks (`self-index`), that field is absent by
 * construction and the same five counters live on `memoryArmConfig.selfIndex` -- `48774999372` is the
 * run whose section called the stage unmeasured while five of its counters sat in the same file. This
 * tool reads both and **sums** them when both are present, because the population is "scoring calls
 * this artifact made", and an arm that ran the stage in two places made both.
 *
 * ## The five states, and why four of them are not a pass
 *
 * | state | exit | why |
 * | --- | ---: | --- |
 * | the stage is not configured | 0 | bar 1 does not apply, and "0 fallbacks" would describe a stage that never ran |
 * | product counters, none degraded | 0 | the pass |
 * | harness counters, none degraded | 0 | the pass |
 * | counters present, at least one degraded | 1 | the bar's refusal, with counts and its own sentence |
 * | the stage is configured and there is no counter | 2 | a missing counter is not a zero |
 *
 * A missing artifact is also 2. `--json` prints the reading instead of the sentence, which is what a
 * caller composing several gates wants.
 *
 * ## Usage
 *
 *     node tools/rerank-fallback-gate.mjs <artifact.json> [--json]
 *     node tools/rerank-fallback-gate.mjs --self-test
 */
import { readFileSync } from 'node:fs';

/** The bar's own sentence, quoted so a log line and the registration cannot drift apart. */
export const BAR_SENTENCE =
  'fallbacks > 0 is registered as an ASSEMBLY FAILURE, not as evidence that reranking does not help';

/**
 * What this artifact's cross-encoder did, or that it did not run.
 *
 * `sources` is carried rather than folded into one total because the two counters are written by
 * different instruments -- the harness index and the product's own `indexCost()` -- and a reading that
 * says which one produced the number is the difference between a measurement and an assertion.
 */
export function fallbackCensus(report) {
  const config = report?.memoryArmConfig ?? report?.config ?? {};
  const rerank = config?.rerank;
  const provider = typeof rerank?.provider === 'string' ? rerank.provider : null;
  if (rerank === undefined || rerank === null || provider === null || provider === 'none') {
    return {
      stage: false,
      sources: [],
      calls: 0,
      fallbacks: 0,
      measured: true,
      changed: 0,
      failures: [],
      provider,
    };
  }
  const sources = [];
  const product = config?.selfIndex;
  if (product && typeof product.rerankCalls === 'number' && typeof product.rerankDegraded === 'number') {
    sources.push({
      source: 'product',
      calls: product.rerankCalls,
      fallbacks: product.rerankDegraded,
      changed: typeof product.rerankChanged === 'number' ? product.rerankChanged : 0,
      // The stage's own words, carried beside its count. `48951944700` refused on 2,000 of 2,000 calls and
      // the gate could say how many and not why, so the decision it printed -- "fix and re-dispatch" -- named
      // no fix. A verdict that cannot name the next action sends its reader back to a two-hour log.
      failure: typeof product.rerankFailure === 'string' ? product.rerankFailure : null,
    });
  }
  const harness = rerank?.census;
  if (harness && typeof harness.calls === 'number' && typeof harness.fallbacks === 'number') {
    sources.push({
      source: 'harness',
      calls: harness.calls,
      fallbacks: harness.fallbacks,
      changed: typeof harness.changed === 'number' ? harness.changed : 0,
      failure: typeof harness.failure === 'string' ? harness.failure : null,
    });
  }
  // De-duplicated and ordered: four passes over one endpoint report one sentence four times, and the reader
  // who needs it needs it once. Distinct sentences are kept, because two refusals in one run is a second fact
  // -- a 401 that became a socket timeout is not the 401 explained differently.
  const failures = [...new Set(sources.map((entry) => entry.failure).filter((entry) => entry !== null))];
  const calls = sources.reduce((total, entry) => total + entry.calls, 0);
  const fallbacks = sources.reduce((total, entry) => total + entry.fallbacks, 0);
  const changed = sources.reduce((total, entry) => total + entry.changed, 0);
  return {
    stage: true,
    sources,
    calls,
    fallbacks,
    changed,
    provider,
    failures,
    // A configured stage with no counter is not a clean stage. `measured: false` is what the verdict
    // reads, so the distinction cannot be lost by a caller that only looks at `fallbacks`.
    measured: sources.length > 0,
  };
}

/**
 * Does this reading license a pair?
 *
 * There is no branch for "the stage is not configured": `fallbackCensus` answers that state with
 * `measured: true, fallbacks: 0`, so the arithmetic below returns the pass the state earns. The
 * branch was written first and a mutation proved it dead -- deleting it changed no test -- and a
 * branch no test can reach is the kind of decoration this repository removes rather than keeps.
 */
export function fallbackVerdict(census) {
  if (!census.measured) return 2;
  return census.fallbacks > 0 ? 1 : 0;
}

const thousands = (value) => value.toLocaleString('en-US');

/** The sentence a log line and a terminal both read. */
export function renderFallbackCensus(census) {
  if (!census.stage) {
    return 'cross-encoder: not configured on this arm, so bar 1 does not apply -- and no fallback count is claimed for a stage that never ran';
  }
  if (!census.measured) {
    return (
      `cross-encoder: configured (${String(census.provider)}), and the artifact carries no counter: a missing ` +
      'counter is not a zero, so this artifact cannot say whether the stage degraded and is refused'
    );
  }
  const where = census.sources.map((entry) => entry.source).join('+');
  const head =
    `cross-encoder: ${thousands(census.fallbacks)} fallback(s) of ${thousands(census.calls)} scoring call(s) ` +
    `(${where}), ${thousands(census.changed)} question(s) reordered`;
  if (census.fallbacks === 0) {
    return `${head} -- ${BAR_SENTENCE.split(',')[0]} holds: the stage ran on every call`;
  }
  // The provider's words come before the bar's sentence, because the sentence states a decision and the words
  // state what the decision is about. A reader who stops after the first clause should stop holding a cause.
  const said =
    census.failures.length === 0
      ? ' -- and the artifact carries no message, so the cause is not in it'
      : ` -- the stage said: ${census.failures.join(' | ')}`;
  return (
    `${head}${said} -- ${BAR_SENTENCE}. This artifact is not a reading of the stage's effect: it is a record ` +
    'of an assembly that degraded, and the decision is to fix and re-dispatch rather than to read anything ' +
    'else in it (PREREGISTRATION-CORTEX-MEMORY-ARM section 3 decision 1)'
  );
}

function selfTest() {
  let checks = 0;
  const assert = (condition, message) => {
    if (!condition) throw new Error(`self-test: ${message}`);
    checks += 1;
  };
  const off = fallbackCensus({ memoryArmConfig: { rerank: { provider: 'none' } } });
  assert(fallbackVerdict(off) === 0, 'an unconfigured stage passes');
  assert(!off.stage, 'an unconfigured stage is not a stage');
  const clean = fallbackCensus({
    memoryArmConfig: {
      rerank: { provider: 'openai-compatible' },
      selfIndex: { rerankCalls: 2000, rerankDegraded: 0, rerankChanged: 2000 },
    },
  });
  assert(fallbackVerdict(clean) === 0, 'a clean stage passes');
  assert(clean.calls === 2000, 'the product calls are read');
  const dirty = fallbackCensus({
    memoryArmConfig: {
      rerank: { provider: 'openai-compatible' },
      selfIndex: { rerankCalls: 2000, rerankDegraded: 1000, rerankChanged: 1000 },
    },
  });
  assert(fallbackVerdict(dirty) === 1, 'a degraded stage is refused');
  assert(dirty.failures.length === 0, 'a counter with no message reads as no message, not as a clean run');
  const named = fallbackCensus({
    memoryArmConfig: {
      rerank: { provider: 'openai-compatible' },
      selfIndex: {
        rerankCalls: 2000,
        rerankDegraded: 2000,
        rerankChanged: 0,
        rerankFailure: '429 Too Many Requests -- {"code":"1113"}',
      },
    },
  });
  assert(fallbackVerdict(named) === 1, 'a stage that named its cause is still refused');
  assert(named.failures[0].includes('1113'), 'the provider words survive the gate');
  assert(renderFallbackCensus(named).includes('1113'), 'the printed sentence carries the cause');
  assert(
    renderFallbackCensus(dirty).includes('carries no message'),
    'a message-less refusal says so instead of inventing a cause',
  );
  const both = fallbackCensus({
    memoryArmConfig: {
      rerank: { provider: 'openai-compatible', census: { calls: 100, fallbacks: 0, changed: 100 } },
      selfIndex: { rerankCalls: 2000, rerankDegraded: 500, rerankChanged: 1500 },
    },
  });
  assert(both.calls === 2100 && both.fallbacks === 500, 'both homes are summed');
  const unmeasured = fallbackCensus({ memoryArmConfig: { rerank: { provider: 'openai-compatible' } } });
  assert(fallbackVerdict(unmeasured) === 2, 'a configured stage with no counter is refused');
  process.stdout.write(`rerank-fallback-gate self-test: ${String(checks)} checks passed\n`);
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) {
  selfTest();
} else {
  const positional = args.filter((arg) => !arg.startsWith('--'));
  if (positional.length !== 1) {
    process.stderr.write('usage: node tools/rerank-fallback-gate.mjs <artifact.json> [--json] | --self-test\n');
    process.exitCode = 2;
  } else {
    const [path] = positional;
    let report;
    try {
      report = JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      process.stderr.write(`cannot read ${path}: ${error.message}\n`);
      process.exit(2);
    }
    const census = fallbackCensus(report);
    if (args.includes('--json')) {
      process.stdout.write(`${JSON.stringify(census, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderFallbackCensus(census)}\n`);
    }
    process.exitCode = fallbackVerdict(census);
  }
}
