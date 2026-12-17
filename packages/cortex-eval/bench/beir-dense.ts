/**
 * Score the product's vector channel on `BEIR` with the injected embedding backend.
 *
 *     node --import tsx bench/beir-dense.ts --data /tmp/beir [--only scifact,nfcorpus]
 *                                           [--out report.json] [--budget-cny 2]
 *                                           [--depth 10] [--max-chars 12000]
 *                                           [--price-per-million 0.5]
 *
 * ## Why this is a separate arm from the lexical floor
 *
 * The lexical arm answers "is the BM25 floor reproduced"; this one answers "where does cortex's
 * dense path land on the same corpus and judgements". It shares the retrieval-free parsing in
 * `src/beir.ts` and the `nDCG@10` arithmetic, and it uses the same `EmbeddingModel` factory the
 * memory benchmark uses, so the backend is the product's and the provenance is recorded rather
 * than assumed. Without a credential the factory returns the offline hash embedding; this arm
 * refuses that backend rather than publishing hash vectors as a dense reading.
 *
 * ## Cost
 *
 * A preflight call establishes that the provider serves this credential before any corpus is
 * embedded, and each dataset is priced before its first call: the estimate uses `ceil(chars/4)`
 * and the published `embedding-3` rate, and the run's remaining ceiling shrinks by what each
 * dataset is estimated to cost. The provider's bill is authoritative; the estimate is printed
 * beside every row.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createEmbeddingWithProvenanceFromEnv } from '../src/embedding-factory.js';
import { preflightEmbedding } from '../src/embedding-preflight.js';
import { BEIR_DEPTH, PYSERINI_BM25_ANCHORS, meanNdcg10, type BeirSources } from '../src/beir.js';
import { DENSE_MAX_CHARS, EMBEDDING3_PRICING, scoreBeirDense } from '../src/beir-dense.js';
import { setEmbeddingBatchIntervalMs } from '../src/retrieval.js';

type Args = {
  readonly data: string;
  readonly out: string | null;
  readonly only: readonly string[];
  readonly depth: number;
  readonly maxChars: number;
  readonly budgetCny: number;
  readonly intervalMs: number;
  readonly pricePerMillion: number;
};

function parseArgs(argv: readonly string[]): Args {
  let data = '';
  let out: string | null = null;
  let only: string[] = [];
  let depth = BEIR_DEPTH;
  let maxChars = DENSE_MAX_CHARS;
  let budgetCny = 2;
  let intervalMs = Number(process.env['EMBEDDING_BATCH_INTERVAL_MS'] ?? 100);
  let pricePerMillion = Number(
    process.env['EMBEDDING_CNY_PER_MILLION'] ?? EMBEDDING3_PRICING.cnyPerMillionTokens,
  );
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
    } else if (flag === '--depth' && value !== undefined) {
      depth = Number(value);
      at += 1;
    } else if (flag === '--max-chars' && value !== undefined) {
      maxChars = Number(value);
      at += 1;
    } else if (flag === '--budget-cny' && value !== undefined) {
      budgetCny = Number(value);
      at += 1;
    } else if (flag === '--interval-ms' && value !== undefined) {
      intervalMs = Number(value);
      at += 1;
    } else if (flag === '--price-per-million' && value !== undefined) {
      pricePerMillion = Number(value);
      at += 1;
    }
  }
  if (data === '')
    throw new Error('--data <dir> is required: the directory holding <dataset>/ subdirs');
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new Error(`--interval-ms: ${String(intervalMs)} is not a duration`);
  }
  if (!Number.isFinite(pricePerMillion) || pricePerMillion < 0) {
    throw new Error(`--price-per-million: ${String(pricePerMillion)} is not a non-negative rate`);
  }
  return { data, out, only, depth, maxChars, budgetCny, intervalMs, pricePerMillion };
}

const FILES = ['corpus.jsonl', 'queries.jsonl', join('qrels', 'test.tsv')] as const;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv(process.env);
  if (provenance.provider !== 'openai-compatible') {
    console.error(
      'beir-dense: no embedding credential in the environment (ZHIPU_API_KEY); refusing to score the offline hash vectors as a dense arm',
    );
    process.exit(2);
  }
  const preflight = await preflightEmbedding(embedding);
  if (!preflight.ok) {
    console.error(
      `beir-dense: embedding preflight failed (vectors=${preflight.vectors}, dimension=${preflight.dimension}): ${preflight.message}`,
    );
    process.exit(3);
  }
  setEmbeddingBatchIntervalMs(args.intervalMs);
  const pricing = {
    model: provenance.model ?? EMBEDDING3_PRICING.model,
    cnyPerMillionTokens: args.pricePerMillion,
    source:
      args.pricePerMillion === EMBEDDING3_PRICING.cnyPerMillionTokens
        ? EMBEDDING3_PRICING.source
        : `--price-per-million ${args.pricePerMillion} (self-hosted)`,
  };
  const wanted =
    args.only.length === 0
      ? PYSERINI_BM25_ANCHORS.slice(0, 2).map((one) => one.dataset)
      : args.only;
  const rows: {
    readonly dataset: string;
    readonly ndcg10: number;
    readonly scored: number;
    readonly documents: number;
    readonly truncatedDocuments: number;
    readonly empty: number;
    readonly missed: number;
    readonly embedding: {
      readonly texts: number;
      readonly requests: number;
      readonly tokensEstimate: number;
      readonly estimatedCostCny: number;
    };
  }[] = [];
  const skipped: { readonly dataset: string; readonly reason: string }[] = [];
  const failures: { readonly dataset: string; readonly reason: string; readonly detail: string }[] =
    [];
  let spentEstimate = 0;

  for (const dataset of wanted) {
    if (spentEstimate >= args.budgetCny) {
      skipped.push({ dataset, reason: 'budget exhausted before this dataset' });
      continue;
    }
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
    const scored = await scoreBeirDense(sources, embedding, {
      depth: args.depth,
      maxChars: args.maxChars,
      batchIntervalMs: args.intervalMs,
      budgetCny: args.budgetCny - spentEstimate,
      pricing,
    });
    if (!scored.ok) {
      failures.push({ dataset, reason: scored.reason, detail: scored.detail });
      if (scored.reason === 'budget-exceeded') break;
      continue;
    }
    const value = scored.value;
    spentEstimate += value.embedding.estimatedCostCny;
    rows.push({
      dataset,
      ndcg10: value.ndcg10,
      scored: value.scored,
      documents: value.documents,
      truncatedDocuments: value.truncatedDocuments,
      empty: value.empty,
      missed: value.missed,
      embedding: value.embedding,
    });
    console.error(
      `scored ${dataset}: dense nDCG@10 ${value.ndcg10.toFixed(4)} (${value.scored} queries, ${value.documents} docs, est ${value.embedding.estimatedCostCny.toFixed(4)} CNY)`,
    );
  }

  const mean = meanNdcg10(rows.map((row) => row.ndcg10));
  const report = {
    depth: args.depth,
    maxChars: args.maxChars,
    budgetCny: args.budgetCny,
    pricing,
    provenance,
    rows,
    mean,
    spending: { estimatedCny: spentEstimate },
    skipped,
    failures,
  };
  const lines = [
    `# BEIR dense arm — depth ${args.depth}, model ${provenance.model ?? 'unknown'} @ ${provenance.dimensions} dims, maxChars ${args.maxChars}`,
    `# pricing: ${pricing.model} ${pricing.cnyPerMillionTokens} CNY/M tokens (${pricing.source})`,
    '',
    '| dataset | nDCG@10 | scored | docs | truncated | empty | missed | tokens est | cost est CNY |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      (row) =>
        `| ${row.dataset} | ${row.ndcg10.toFixed(4)} | ${row.scored} | ${row.documents} | ${row.truncatedDocuments} | ${row.empty} | ${row.missed} | ${row.embedding.tokensEstimate} | ${row.embedding.estimatedCostCny.toFixed(6)} |`,
    ),
    `| **mean (${mean.over})** | ${mean.mean.toFixed(4)} | | | | | | | ${spentEstimate.toFixed(6)} |`,
  ];
  if (skipped.length > 0)
    lines.push('', `skipped: ${skipped.map((one) => `${one.dataset} (${one.reason})`).join('; ')}`);
  if (failures.length > 0)
    lines.push(
      '',
      `failed: ${failures.map((one) => `${one.dataset} ${one.reason}: ${one.detail}`).join('; ')}`,
    );
  console.log(lines.join('\n'));
  if (args.out !== null) writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);
  if (failures.length > 0) process.exit(1);
}

await main();
