/**
 * Score the lexical floor on `BEIR` and print the reading, with the two causes of any gap separated.
 *
 *     node --import tsx bench/beir.ts --data /tmp/beir [--out report.json] [--only scifact,nfcorpus]
 *                                       [--analyzer none,english] [--tolerance 0.02]
 *
 * ## Why this is a command and not a workflow input
 *
 * The corpus is downloaded by `tools/beir-prepare.sh`, which is a `curl` and an `unzip` — nothing about
 * the dataset is a credential and nothing about the scoring is a model. So the whole arm runs where it
 * is dispatched from, and `.github/workflows/beir-bm25.yml` exists only to put a runner in front of it
 * and archive the artifact. That is the difference between this arm and the memory arms: there is no
 * provider account whose emptiness can void a run, which is what happened to `44159514514` mid-pass.
 *
 * ## What it prints, and in what order
 *
 * For every dataset: the production reading, the anchored reading, the published anchor, and the two
 * differences. The order is the argument — production first, because that is the arm the product
 * actually serves with; anchored second, because that is the arm the anchor is comparable to; the
 * anchor last, because it is the only number here that somebody else computed.
 *
 * ## Why a missing dataset is printed rather than skipped
 *
 * A run over four of six datasets produces a mean over four, and a mean whose denominator is invisible
 * is the defect `armVerdict` was written to refuse. `skipped` names every dataset that was asked for
 * and not found, with the path it looked in, so a partial artifact cannot be read as a complete one.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type AnalyzerName } from '@agentix-e/cortex-core/ontology';

import {
  BEIR_DEPTH,
  PYSERINI_BM25,
  PYSERINI_BM25_ANCHORS,
  anchorVerdict,
  buildBeirDataset,
  calibrateBeirDataset,
  meanNdcg10,
  type AnchorVerdict,
  type BeirCalibration,
  type BeirSources,
} from '../src/beir.js';

type Args = {
  readonly data: string;
  readonly out: string | null;
  readonly only: readonly string[];
  readonly tolerance: number;
  readonly analyzers: readonly AnalyzerName[];
};

/**
 * The two analyses this arm can be run with, in the order a table should read them.
 *
 * A list and a narrowing function rather than a cast: the flag arrives as text, and the union is what
 * the rest of the program relies on. Anything else is refused by name, because a run that silently fell
 * back to `none` would produce a row labelled with an analysis it did not use.
 */
const ANALYZERS: readonly AnalyzerName[] = ['none', 'english'];

function parseAnalyzers(value: string): readonly AnalyzerName[] {
  const wanted: AnalyzerName[] = [];
  for (const entry of value.split(',')) {
    const name = entry.trim();
    if (name === '') continue;
    const known = ANALYZERS.find((one) => one === name);
    if (known === undefined) {
      throw new Error(`--analyzer: ${name} is not one of ${ANALYZERS.join(', ')}`);
    }
    if (!wanted.includes(known)) wanted.push(known);
  }
  if (wanted.length === 0) throw new Error(`--analyzer: ${value} names no analysis`);
  return wanted;
}

function parseArgs(argv: readonly string[]): Args {
  let data = '';
  let out: string | null = null;
  let only: string[] = [];
  let tolerance = 0.02;
  let analyzers: readonly AnalyzerName[] = ['none'];
  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at];
    const value = argv[at + 1];
    if (flag === '--data' && value !== undefined) {
      data = value;
      at += 1;
    } else if (flag === '--out' && value !== undefined) {
      out = value;
      at += 1;
    } else if (flag === '--only' && value !== undefined) {
      only = value
        .split(',')
        .map((one) => one.trim())
        .filter((one) => one !== '');
      at += 1;
    } else if (flag === '--tolerance' && value !== undefined) {
      tolerance = Number(value);
      at += 1;
    } else if (flag === '--analyzer' && value !== undefined) {
      analyzers = parseAnalyzers(value);
      at += 1;
    }
  }
  if (data === '')
    throw new Error('--data <dir> is required: the directory holding <dataset>/ subdirs');
  if (!Number.isFinite(tolerance) || tolerance < 0)
    throw new Error(`--tolerance: ${tolerance} is not a length`);
  return { data, out, only, tolerance, analyzers };
}

/** The three files one dataset directory has to hold, named so a missing one is a message. */
const FILES = ['corpus.jsonl', 'queries.jsonl', join('qrels', 'test.tsv')] as const;

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const wanted =
    args.only.length === 0 ? PYSERINI_BM25_ANCHORS.map((one) => one.dataset) : args.only;
  const readings: BeirCalibration[] = [];
  const skipped: { readonly dataset: string; readonly reason: string }[] = [];
  const failures: { readonly dataset: string; readonly reason: string; readonly detail: string }[] =
    [];

  for (const dataset of wanted) {
    const dir = join(args.data, dataset);
    const missing = FILES.filter((file) => !existsSync(join(dir, file)));
    if (missing.length > 0) {
      skipped.push({ dataset, reason: `missing ${missing.join(', ')} under ${dir}` });
      continue;
    }
    const sources: BeirSources = {
      name: dataset,
      corpus: readFileSync(join(dir, 'corpus.jsonl'), 'utf8'),
      queries: readFileSync(join(dir, 'queries.jsonl'), 'utf8'),
      qrels: readFileSync(join(dir, join('qrels', 'test.tsv')), 'utf8'),
    };
    // One corpus, two indexes, in sequence. The parse is shared because it is the expensive part of a
    // run and because two parses could disagree; the index cannot be shared, because an analysis is a
    // property of the index, so the earlier one is dropped before the next is built.
    for (const analyzer of args.analyzers) {
      const built = buildBeirDataset(sources, analyzer);
      if (!built.ok) {
        failures.push({ dataset, reason: built.reason, detail: built.detail });
        continue;
      }
      const calibrated = calibrateBeirDataset(built.value, { depth: BEIR_DEPTH });
      if (!calibrated.ok) {
        failures.push({ dataset, reason: calibrated.reason, detail: calibrated.detail });
        continue;
      }
      readings.push(calibrated.value);
      // Printed as each row completes, not only in the final table. A run that dies — and the first
      // six-dataset dispatch did, at `TREC-COVID`, with four gigabytes of postings against a four-gigabyte
      // heap — then still leaves the rows it finished, which is the difference between "the arm failed" and
      // "the arm scored four datasets and stopped".
      console.error(
        `scored ${dataset} (${analyzer}): production ${calibrated.value.production.toFixed(4)}, anchored ${calibrated.value.anchored.toFixed(4)}`,
      );
    }
  }

  // One row per (dataset, analysis), because the anchored comparison is only meaningful inside an
  // analysis: the anchor was read with `Lucene`'s, and a row that scored without one is a different arm.
  const anchors = readings.flatMap((reading) => {
    const one = PYSERINI_BM25_ANCHORS.find((entry) => entry.dataset === reading.dataset);
    if (one === undefined || reading.reference === null) return [];
    const verdict: AnchorVerdict = anchorVerdict(
      { dataset: reading.dataset, ndcg10: reading.anchored },
      one,
      args.tolerance,
    );
    return [
      {
        dataset: reading.dataset,
        analyzer: reading.analyzer,
        anchor: one.ndcg10,
        source: one.source,
        delta: verdict.delta,
        tolerance: verdict.tolerance,
        withinTolerance: verdict.withinTolerance,
      },
    ];
  });

  const means = args.analyzers.map((analyzer) => {
    const rows = readings.filter((one) => one.analyzer === analyzer);
    return {
      analyzer,
      production: meanNdcg10(rows.map((one) => one.production)),
      anchored: meanNdcg10(rows.map((one) => one.anchored)),
      reference: meanNdcg10(
        rows.map((one) => one.reference).filter((one): one is number => one !== null),
      ),
    };
  });

  /**
   * What the analysis buys, per dataset, at each pair of constants.
   *
   * The subtraction is sound because both rows were built from one parse of one corpus and scored
   * against one set of judgements: the only difference left is the index's terms. A dataset scored under
   * one analysis contributes no row here rather than a row holding a zero — a zero would read as "the
   * analysis changed nothing", which is a measurement, and this would be an absence.
   */
  const analysisEffect = readings
    .filter((one) => one.analyzer === ANALYZERS[0])
    .flatMap((baseline) => {
      const analysed = readings.find(
        (one) => one.dataset === baseline.dataset && one.analyzer === ANALYZERS[1],
      );
      if (analysed === undefined) return [];
      return [
        {
          dataset: baseline.dataset,
          atProduction: analysed.production - baseline.production,
          atAnchored: analysed.anchored - baseline.anchored,
        },
      ];
    });

  const report = {
    depth: BEIR_DEPTH,
    anchoredConstants: PYSERINI_BM25,
    analyzers: args.analyzers,
    tolerance: args.tolerance,
    datasets: readings,
    anchors,
    means,
    analysisEffect,
    skipped,
    failures,
  };

  const lines = [
    `# BEIR BM25 arm — depth ${BEIR_DEPTH}, k1 ${PYSERINI_BM25.k1}/b ${PYSERINI_BM25.b} anchored, tolerance ±${args.tolerance}`,
    `# analyzers: ${args.analyzers.join(', ')}`,
    '',
    '| dataset | analyzer | scored | blank | production | anchored | anchor | Δ constants | Δ anchored−anchor |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  const signed = (value: number): string => `${value >= 0 ? '+' : ''}${value.toFixed(4)}`;
  for (const reading of readings) {
    const reference = reading.reference === null ? '—' : reading.reference.toFixed(4);
    const residual = reading.anchoredResidual === null ? '—' : signed(reading.anchoredResidual);
    lines.push(
      `| ${reading.dataset} | ${reading.analyzer} | ${reading.scored} | ${reading.blankDocuments} | ${reading.production.toFixed(4)} | ${reading.anchored.toFixed(4)} | ${reference} | ${signed(reading.constantsEffect)} | ${residual} |`,
    );
  }
  for (const mean of means) {
    lines.push(
      `| **mean (${mean.production.over})** | ${mean.analyzer} | | | ${mean.production.mean.toFixed(4)} | ${mean.anchored.mean.toFixed(4)} | ${mean.reference.mean.toFixed(4)} | | |`,
    );
  }
  if (analysisEffect.length > 0) {
    lines.push(
      '',
      `Δ analysis = ${ANALYZERS[1]} − ${ANALYZERS[0]}, one corpus, one set of judgements:`,
      '',
      '| dataset | Δ at production constants | Δ at anchored constants |',
      '| --- | --- | --- |',
    );
    for (const effect of analysisEffect) {
      lines.push(
        `| ${effect.dataset} | ${signed(effect.atProduction)} | ${signed(effect.atAnchored)} |`,
      );
    }
    const atProduction = meanNdcg10(analysisEffect.map((one) => one.atProduction));
    const atAnchored = meanNdcg10(analysisEffect.map((one) => one.atAnchored));
    lines.push(
      `| **mean (${atProduction.over})** | ${signed(atProduction.mean)} | ${signed(atAnchored.mean)} |`,
    );
  }
  if (skipped.length > 0)
    lines.push('', `skipped: ${skipped.map((one) => `${one.dataset} (${one.reason})`).join('; ')}`);
  if (failures.length > 0)
    lines.push(
      '',
      `failed: ${failures.map((one) => `${one.dataset} ${one.reason}: ${one.detail}`).join('; ')}`,
    );
  const rendered = lines.join('\n');
  console.log(rendered);
  if (args.out !== null) writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);
  if (failures.length > 0) process.exit(1);
}

main();
