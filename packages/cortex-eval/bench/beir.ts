/**
 * Score the lexical floor on `BEIR` and print the reading, with the two causes of any gap separated.
 *
 *     node --import tsx bench/beir.ts --data /tmp/beir [--out report.json] [--only scifact,nfcorpus]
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
};

function parseArgs(argv: readonly string[]): Args {
  let data = '';
  let out: string | null = null;
  let only: string[] = [];
  let tolerance = 0.02;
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
    }
  }
  if (data === '')
    throw new Error('--data <dir> is required: the directory holding <dataset>/ subdirs');
  if (!Number.isFinite(tolerance) || tolerance < 0)
    throw new Error(`--tolerance: ${tolerance} is not a length`);
  return { data, out, only, tolerance };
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
    const built = buildBeirDataset(sources);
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
  }

  const anchors = PYSERINI_BM25_ANCHORS.map((one) => {
    const reading = readings.find((entry) => entry.dataset === one.dataset);
    const verdict: AnchorVerdict | null =
      reading === undefined
        ? null
        : anchorVerdict(
            { dataset: reading.dataset, ndcg10: reading.anchored },
            one,
            args.tolerance,
          );
    return {
      dataset: one.dataset,
      anchor: one.ndcg10,
      source: one.source,
      // `null` when the dataset was not scored at all, which is a different fact from "scored and
      // outside tolerance" and must not read as `false` — the one means the comparison happened.
      withinTolerance: verdict === null ? null : verdict.withinTolerance,
    };
  });

  const report = {
    depth: BEIR_DEPTH,
    anchoredConstants: PYSERINI_BM25,
    tolerance: args.tolerance,
    datasets: readings,
    anchors,
    mean: {
      production: meanNdcg10(readings.map((one) => one.production)),
      anchored: meanNdcg10(readings.map((one) => one.anchored)),
      reference: meanNdcg10(
        readings.map((one) => one.reference).filter((one): one is number => one !== null),
      ),
    },
    skipped,
    failures,
  };

  const lines = [
    `# BEIR BM25 arm — depth ${BEIR_DEPTH}, k1 ${PYSERINI_BM25.k1}/b ${PYSERINI_BM25.b} anchored, tolerance ±${args.tolerance}`,
    '',
    '| dataset | scored | production | anchored | anchor | Δ constants | Δ analyser |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const reading of readings) {
    const reference = reading.reference === null ? '—' : reading.reference.toFixed(4);
    lines.push(
      `| ${reading.dataset} | ${reading.scored} | ${reading.production.toFixed(4)} | ${reading.anchored.toFixed(4)} | ${reference} | ${reading.constantsEffect >= 0 ? '+' : ''}${reading.constantsEffect.toFixed(4)} | ${reading.analyserResidual === null ? '—' : `${reading.analyserResidual >= 0 ? '+' : ''}${reading.analyserResidual.toFixed(4)}`} |`,
    );
  }
  lines.push(
    `| **mean (${report.mean.production.over})** | | ${report.mean.production.mean.toFixed(4)} | ${report.mean.anchored.mean.toFixed(4)} | ${report.mean.reference.mean.toFixed(4)} | | |`,
  );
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
