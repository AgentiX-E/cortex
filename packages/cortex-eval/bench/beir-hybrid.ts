/**
 * Score the product's hybrid retrieval path on `BEIR`: lexical and dense channels fused by the
 * product's own reciprocal rank fusion, on the same corpus, queries and judgements.
 *
 *     node --import tsx bench/beir-hybrid.ts --data /tmp/beir [--only scifact,nfcorpus,fiqa,arguana,scidocs,trec-covid]
 *                                           [--out report.json] [--budget-cny 1]
 *                                           [--depth 10] [--max-chars 12000] [--candidates 100]
 *                                           [--analyzer english] [--k1 1.2] [--b 0.75] [--rrf-k 60]
 *                                           [--price-per-million 0.5] [--rerank] [--rerank-pool 100]
 *                                           [--shard i --shards N | --from-shards dir]
 *                                           [--query-shard i --query-shards N | --from-query-shards dir]
 *
 * ## Why this arm exists
 *
 * Two single-channel arms have readings: the lexical floor reproduces the anchored `BM25` inside
 * ±0.02 on six datasets, and the dense arm reads `0.7200` on `SciFact` with the self-hosted
 * `bge-small-en-v1.5` weights. The fusion question is separate: does the product's RRF over the two
 * channels clear both of them? Every row reports the three scores over the same scored query set
 * (`arms.lexical`, `arms.dense`, `arms.hybrid`) so the answer is a subtraction on one artifact
 * rather than a comparison across runs.
 *
 * ## Optional rerank stage
 *
 * `--rerank` enables the product `OpenAICompatibleReranker` against `RERANK_BASE_URL` /
 * `RERANK_API_KEY` / `RERANK_MODEL` (the workflow serves a local fastembed cross-encoder over the
 * same `/rerank` protocol, so the eval calls the same adapter a deployment would). The report adds
 * a `rerank` block with paired per-query scores against the hybrid order.
 *
 * ## Two sharding modes
 *
 * `--shard/--shards` and `--from-shards` split the dense document channel: a shard emits its top
 * candidates per query and the merge scores the lexical channel, fusion and every metric over the
 * full corpus (`--rerank` belongs to the merge).
 *
 * `--query-shard/--query-shards` and `--from-query-shards` split the query population instead: a
 * shard scores the full corpus on its queries including the cross-encoder stage and writes
 * `{provenance, queryShard: {shard, shards, score}}`; the merge re-adds the per-query ledgers in
 * dataset order without an embedding credential or a reranker, because every score it needs is
 * already in the pieces. The two modes cannot be combined.
 *
 * ## Cost
 *
 * Only the dense channel calls the provider. Pricing, preflight and the per-dataset budget check
 * are the dense arm's; lexical scoring and fusion are arithmetic and free. Without a credential the
 * factory's offline hash embedding is refused rather than published as a dense reading.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_RRF_K, type AnalyzerName } from '@agentix-e/cortex-core';
import { BM25_DEFAULTS } from '@agentix-e/cortex-core/ontology';
import { OpenAICompatibleReranker } from '@agentix-e/cortex-ai';

import {
  createEmbeddingWithProvenanceFromEnv,
  type EmbeddingProvenance,
} from '../src/embedding-factory.js';
import { preflightEmbedding } from '../src/embedding-preflight.js';
import { BEIR_DEPTH, PYSERINI_BM25_ANCHORS, meanNdcg10, type BeirSources } from '../src/beir.js';
import { DENSE_MAX_CHARS, EMBEDDING3_PRICING } from '../src/beir-dense.js';
import { BEIR_FUSION_DESIGNS } from '../src/beir-fusion.js';
import {
  HYBRID_CANDIDATES,
  mergeBeirHybridQueryShards,
  scoreBeirHybrid,
  scoreBeirHybridFromShards,
  scoreBeirHybridShard,
  type BeirFusionDesignScore,
  type BeirHybridQueryShard,
  type BeirHybridScore,
  type BeirHybridShard,
} from '../src/beir-hybrid.js';
import { setEmbeddingBatchIntervalMs } from '../src/retrieval.js';

type Args = {
  readonly data: string;
  readonly out: string | null;
  readonly only: readonly string[];
  readonly depth: number;
  readonly maxChars: number;
  readonly candidates: number;
  readonly budgetCny: number;
  readonly intervalMs: number;
  readonly pricePerMillion: number;
  readonly analyzer: AnalyzerName;
  readonly k1: number;
  readonly b: number;
  readonly rrfK: number;
  readonly rerank: boolean;
  readonly rerankPool: number | null;
  readonly shard: number | null;
  readonly shards: number | null;
  readonly fromShards: string | null;
  readonly queryShard: number | null;
  readonly queryShards: number | null;
  readonly fromQueryShards: string | null;
};

function parseAnalyzer(value: string): AnalyzerName {
  if (value === 'none' || value === 'english') return value;
  throw new Error(`--analyzer: ${value} is not one of none, english`);
}

function parseArgs(argv: readonly string[]): Args {
  let data = '';
  let out: string | null = null;
  let only: string[] = [];
  let depth = BEIR_DEPTH;
  let maxChars = DENSE_MAX_CHARS;
  let candidates = HYBRID_CANDIDATES;
  let budgetCny = 1;
  let intervalMs = Number(process.env['EMBEDDING_BATCH_INTERVAL_MS'] ?? 100);
  let pricePerMillion = Number(
    process.env['EMBEDDING_CNY_PER_MILLION'] ?? EMBEDDING3_PRICING.cnyPerMillionTokens,
  );
  let analyzer: AnalyzerName = 'english';
  let k1 = BM25_DEFAULTS.k1;
  let b = BM25_DEFAULTS.b;
  let rrfK = DEFAULT_RRF_K;
  let rerank = false;
  let rerankPool: number | null = null;
  let shard: number | null = null;
  let shards: number | null = null;
  let fromShards: string | null = null;
  let queryShard: number | null = null;
  let queryShards: number | null = null;
  let fromQueryShards: string | null = null;
  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at];
    const value = argv[at + 1];
    if (flag === '--rerank') {
      rerank = true;
    } else if (flag === '--rerank-pool' && value !== undefined) {
      rerankPool = Number(value);
      at += 1;
    } else if (flag === '--data' && value !== undefined) {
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
    } else if (flag === '--candidates' && value !== undefined) {
      candidates = Number(value);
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
    } else if (flag === '--analyzer' && value !== undefined) {
      analyzer = parseAnalyzer(value);
      at += 1;
    } else if (flag === '--k1' && value !== undefined) {
      k1 = Number(value);
      at += 1;
    } else if (flag === '--b' && value !== undefined) {
      b = Number(value);
      at += 1;
    } else if (flag === '--rrf-k' && value !== undefined) {
      rrfK = Number(value);
      at += 1;
    } else if (flag === '--shard' && value !== undefined) {
      shard = Number(value);
      at += 1;
    } else if (flag === '--shards' && value !== undefined) {
      shards = Number(value);
      at += 1;
    } else if (flag === '--from-shards' && value !== undefined) {
      fromShards = value;
      at += 1;
    } else if (flag === '--query-shard' && value !== undefined) {
      queryShard = Number(value);
      at += 1;
    } else if (flag === '--query-shards' && value !== undefined) {
      queryShards = Number(value);
      at += 1;
    } else if (flag === '--from-query-shards' && value !== undefined) {
      fromQueryShards = value;
      at += 1;
    }
  }
  if (data === '')
    throw new Error('--data <dir> is required: the directory holding <dataset>/ subdirs');
  if ((shard === null) !== (shards === null))
    throw new Error('--shard and --shards must be given together');
  if ((queryShard === null) !== (queryShards === null))
    throw new Error('--query-shard and --query-shards must be given together');
  if (fromShards !== null && shard !== null)
    throw new Error('--from-shards cannot be combined with --shard/--shards');
  if (fromQueryShards !== null && queryShard !== null)
    throw new Error('--from-query-shards cannot be combined with --query-shard/--query-shards');
  if (fromShards !== null && fromQueryShards !== null)
    throw new Error('--from-shards and --from-query-shards cannot be combined');
  if ((shard !== null || fromShards !== null) && (queryShard !== null || fromQueryShards !== null))
    throw new Error(
      'dense document sharding (--shard/--shards, --from-shards) cannot be combined with query ' +
        'sharding (--query-shard/--query-shards, --from-query-shards)',
    );
  if (fromShards !== null && fromShards.trim() === '')
    throw new Error('--from-shards: expected a directory path');
  if (fromQueryShards !== null && fromQueryShards.trim() === '')
    throw new Error('--from-query-shards: expected a directory path');
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new Error(`--interval-ms: ${String(intervalMs)} is not a duration`);
  }
  if (!Number.isFinite(pricePerMillion) || pricePerMillion < 0) {
    throw new Error(`--price-per-million: ${String(pricePerMillion)} is not a non-negative rate`);
  }
  return {
    data,
    out,
    only,
    depth,
    maxChars,
    candidates,
    budgetCny,
    intervalMs,
    pricePerMillion,
    analyzer,
    k1,
    b,
    rrfK,
    rerank,
    rerankPool,
    shard,
    shards,
    fromShards,
    queryShard,
    queryShards,
    fromQueryShards,
  };
}

const FILES = ['corpus.jsonl', 'queries.jsonl', join('qrels', 'test.tsv')] as const;

type Row = {
  readonly dataset: string;
  readonly ndcg10: number;
  readonly arms: { readonly lexical: number; readonly dense: number; readonly hybrid: number };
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
  readonly fusion: readonly BeirFusionDesignScore[];
  readonly rerank?: {
    readonly model: string;
    readonly pool: number;
    readonly ndcg10: number;
    readonly pairs: number;
    readonly moved: number;
    readonly deltaVsHybrid: number;
    readonly wins: number;
    readonly ties: number;
    readonly losses: number;
    readonly perQuery: readonly { readonly query: string; readonly ndcg10: number }[];
    readonly baseline: readonly {
      readonly query: string;
      readonly ndcg10: number;
      readonly hits: number;
      readonly gold: number;
      readonly retrieved: number;
    }[];
  };
};

function rowFromScore(value: BeirHybridScore): Row {
  let rowRerank: Row['rerank'];
  if (value.rerank !== undefined) {
    // The ledger carries the lexical and dense per-query scores for a query-shard merge; the
    // report's baseline rows keep the five fields every archived report has carried.
    const baseline = value.perQuery.map((row) => ({
      query: row.query,
      ndcg10: row.ndcg10,
      hits: row.hits,
      gold: row.gold,
      retrieved: row.retrieved,
    }));
    const reranked = value.rerank.perQuery;
    let delta = 0;
    let wins = 0;
    let ties = 0;
    let losses = 0;
    for (let index = 0; index < reranked.length; index += 1) {
      const left = reranked[index]!.ndcg10;
      const right = baseline[index]!.ndcg10;
      delta += left - right;
      if (left > right + 1e-12) wins += 1;
      else if (left < right - 1e-12) losses += 1;
      else ties += 1;
    }
    rowRerank = {
      model: value.rerank.model,
      pool: value.rerank.pool,
      ndcg10: value.rerank.ndcg10,
      pairs: value.rerank.pairs,
      moved: value.rerank.moved,
      deltaVsHybrid: reranked.length === 0 ? 0 : delta / reranked.length,
      wins,
      ties,
      losses,
      perQuery: reranked,
      baseline,
    };
  }
  return {
    dataset: value.dataset,
    ndcg10: value.ndcg10,
    arms: value.arms,
    scored: value.scored,
    documents: value.documents,
    truncatedDocuments: value.truncatedDocuments,
    empty: value.empty,
    missed: value.missed,
    embedding: value.embedding,
    fusion: value.fusion?.designs ?? [],
    ...(rowRerank === undefined ? {} : { rerank: rowRerank }),
  };
}

function pricingFor(
  args: Args,
  provenance: EmbeddingProvenance,
): {
  readonly model: string;
  readonly cnyPerMillionTokens: number;
  readonly source: string;
} {
  return {
    model: provenance.model ?? EMBEDDING3_PRICING.model,
    cnyPerMillionTokens: args.pricePerMillion,
    source:
      args.pricePerMillion === EMBEDDING3_PRICING.cnyPerMillionTokens
        ? EMBEDDING3_PRICING.source
        : `--price-per-million ${args.pricePerMillion} (self-hosted)`,
  };
}

function rerankLimitMs(name: string): number | undefined {
  const raw = (process.env[name] ?? '').trim();
  if (raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    console.error(
      `beir-hybrid: ${name} must be a positive integer number of milliseconds, got ${raw}`,
    );
    process.exit(2);
  }
  return value;
}

function buildReranker(args: Args): {
  readonly reranker: OpenAICompatibleReranker | null;
  readonly rerankModel: string;
} {
  const rerankModel = (process.env['RERANK_MODEL'] ?? '').trim();
  const rerankBaseUrl = (process.env['RERANK_BASE_URL'] ?? '').trim();
  const rerankApiKey = (process.env['RERANK_API_KEY'] ?? '').trim();
  if (!args.rerank) return { reranker: null, rerankModel };
  if (rerankModel === '' || rerankBaseUrl === '' || rerankApiKey === '') {
    console.error(
      'beir-hybrid: --rerank requires RERANK_MODEL, RERANK_BASE_URL and RERANK_API_KEY; refusing to publish the hybrid order as a reranked reading',
    );
    process.exit(2);
  }
  // A self-hosted CPU cross-encoder scores a full candidate pool in tens of seconds, so the
  // remote-API defaults (60 s per attempt inside a 120 s budget) can refuse a legitimate
  // reading: run `50319139852` failed arguana on the bge-reranker-v2-m3-int8 backend that way.
  // Both bounds are therefore overridable, and the workflow raises them together for local
  // backends.
  const timeoutMs = rerankLimitMs('RERANK_TIMEOUT_MS');
  const retryBudgetMs = rerankLimitMs('RERANK_RETRY_BUDGET_MS');
  return {
    reranker: new OpenAICompatibleReranker({
      baseUrl: rerankBaseUrl,
      apiKey: rerankApiKey,
      model: rerankModel,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(retryBudgetMs === undefined ? {} : { retryBudgetMs }),
    }),
    rerankModel,
  };
}

function readDataset(data: string, dataset: string): BeirSources | null {
  const dir = join(data, dataset);
  const missing = FILES.filter((file) => !existsSync(join(dir, file)));
  if (missing.length > 0) {
    console.error(`beir-hybrid: ${dataset}: missing ${missing.join(', ')} under ${dir}`);
    return null;
  }
  return {
    name: dataset,
    corpus: readFileSync(join(dir, 'corpus.jsonl'), 'utf8'),
    queries: readFileSync(join(dir, 'queries.jsonl'), 'utf8'),
    qrels: readFileSync(join(dir, join('qrels', 'test.tsv')), 'utf8'),
  };
}

function renderReport(context: {
  readonly args: Args;
  readonly provenance: EmbeddingProvenance;
  readonly rows: readonly Row[];
  readonly skipped: readonly { readonly dataset: string; readonly reason: string }[];
  readonly failures: readonly {
    readonly dataset: string;
    readonly reason: string;
    readonly detail: string;
  }[];
  readonly spentEstimate: number;
  readonly rerank: { readonly model: string } | null;
  readonly shardCount: number | null;
  readonly queryShardCount: number | null;
}): void {
  const { args, provenance, rows, skipped, failures, spentEstimate, rerank } = context;
  const mean = {
    hybrid: meanNdcg10(rows.map((row) => row.ndcg10)),
    lexical: meanNdcg10(rows.map((row) => row.arms.lexical)),
    dense: meanNdcg10(rows.map((row) => row.arms.dense)),
    ...(rows.some((row) => row.rerank !== undefined)
      ? {
          reranked: meanNdcg10(
            rows
              .map((row) => row.rerank?.ndcg10)
              .filter((value): value is number => value !== undefined),
          ),
        }
      : {}),
  };
  const baselineName = 'rrf-1:1';
  const fusionSummaries = BEIR_FUSION_DESIGNS.map((design) => {
    const byDataset = rows.map((row) => ({
      dataset: row.dataset,
      ndcg10: row.fusion.find((entry) => entry.name === design.name)?.ndcg10,
    }));
    const baselineQueries = rows.flatMap(
      (row) => row.fusion.find((entry) => entry.name === baselineName)?.perQuery ?? [],
    );
    const designQueries = rows.flatMap(
      (row) => row.fusion.find((entry) => entry.name === design.name)?.perQuery ?? [],
    );
    let delta = 0;
    let wins = 0;
    let ties = 0;
    let losses = 0;
    for (let index = 0; index < designQueries.length; index += 1) {
      const left = designQueries[index]!.ndcg10;
      const right = baselineQueries[index]!.ndcg10;
      delta += left - right;
      if (left > right + 1e-12) wins += 1;
      else if (left < right - 1e-12) losses += 1;
      else ties += 1;
    }
    const values = byDataset
      .map((entry) => entry.ndcg10)
      .filter((value): value is number => value !== undefined);
    return {
      name: design.name,
      weights: design.weights,
      mean: meanNdcg10(values),
      deltaVsBaseline: designQueries.length === 0 ? 0 : delta / designQueries.length,
      wins,
      ties,
      losses,
      byDataset,
    };
  });
  let rerankWins = 0;
  let rerankTies = 0;
  let rerankLosses = 0;
  let rerankDeltaSum = 0;
  let rerankPairsQueries = 0;
  for (const row of rows) {
    if (row.rerank === undefined) continue;
    rerankWins += row.rerank.wins;
    rerankTies += row.rerank.ties;
    rerankLosses += row.rerank.losses;
    const count = row.rerank.wins + row.rerank.ties + row.rerank.losses;
    rerankDeltaSum += row.rerank.deltaVsHybrid * count;
    rerankPairsQueries += count;
  }
  const rerankSummary =
    rerank === null
      ? null
      : {
          model: rerank.model,
          // The requested pool, not the candidate depth: run `50319139852` failed before any row
          // existed and its report claimed `pool: 100` (the candidate depth) while the dispatch
          // had asked for 30, because the fallback only had `args.candidates` to stand on.
          pool:
            rows.find((row) => row.rerank !== undefined)?.rerank?.pool ??
            args.rerankPool ??
            args.candidates,
          baseline: 'hybrid',
          mean: mean.reranked?.mean ?? 0,
          deltaVsBaseline: rerankPairsQueries === 0 ? 0 : rerankDeltaSum / rerankPairsQueries,
          wins: rerankWins,
          ties: rerankTies,
          losses: rerankLosses,
          byDataset: rows
            .filter((row) => row.rerank !== undefined)
            .map((row) => ({
              dataset: row.dataset,
              hybrid: row.ndcg10,
              reranked: row.rerank!.ndcg10,
              delta: row.rerank!.deltaVsHybrid,
              wins: row.rerank!.wins,
              ties: row.rerank!.ties,
              losses: row.rerank!.losses,
            })),
        };
  const report = {
    depth: args.depth,
    maxChars: args.maxChars,
    candidates: args.candidates,
    analyzer: args.analyzer,
    k1: args.k1,
    b: args.b,
    rrfK: args.rrfK,
    budgetCny: args.budgetCny,
    pricing: pricingFor(args, provenance),
    ...(context.shardCount === null ? {} : { shards: context.shardCount }),
    ...(context.queryShardCount === null ? {} : { queryShards: context.queryShardCount }),
    provenance,
    rows,
    mean,
    fusion: { baseline: baselineName, designs: fusionSummaries },
    ...(rerankSummary === null ? {} : { rerank: rerankSummary }),
    spending: { estimatedCny: spentEstimate },
    skipped,
    failures,
  };
  const pricing = pricingFor(args, provenance);
  const lines = [
    `# BEIR hybrid arm — depth ${args.depth}, model ${provenance.model ?? 'unknown'} @ ${provenance.dimensions} dims, maxChars ${args.maxChars}`,
    `# lexical: BM25 analyzer=${args.analyzer} k1=${args.k1} b=${args.b}; fusion: RRF k=${args.rrfK}, candidates=${args.candidates}${rerankSummary === null ? '' : `; rerank: ${rerankSummary.model} over ${rerankSummary.pool}`}${context.shardCount === null ? '' : `; dense sharding: ${context.shardCount} shard(s)`}${context.queryShardCount === null ? '' : `; query sharding: ${context.queryShardCount} shard(s)`}`,
    `# pricing: ${pricing.model} ${pricing.cnyPerMillionTokens} CNY/M tokens (${pricing.source})`,
    '',
    '| dataset | lexical | dense | hybrid | scored | docs | truncated | empty | missed | tokens est | cost est CNY |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      (row) =>
        `| ${row.dataset} | ${row.arms.lexical.toFixed(4)} | ${row.arms.dense.toFixed(4)} | ${row.ndcg10.toFixed(4)} | ${row.scored} | ${row.documents} | ${row.truncatedDocuments} | ${row.empty} | ${row.missed} | ${row.embedding.tokensEstimate} | ${row.embedding.estimatedCostCny.toFixed(6)} |`,
    ),
    `| **mean (${mean.hybrid.over})** | ${mean.lexical.mean.toFixed(4)} | ${mean.dense.mean.toFixed(4)} | ${mean.hybrid.mean.toFixed(4)} | | | | | | | ${spentEstimate.toFixed(6)} |`,
    '',
    `Fusion designs (paired against ${baselineName} over every scored query):`,
    '',
    '| design | lexical | dense | mean | Δ vs baseline | wins | ties | losses |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...fusionSummaries.map(
      (entry) =>
        `| ${entry.name} | ${entry.weights[0]} | ${entry.weights[1]} | ${entry.mean.mean.toFixed(4)} | ${entry.deltaVsBaseline >= 0 ? '+' : ''}${entry.deltaVsBaseline.toFixed(4)} | ${entry.wins} | ${entry.ties} | ${entry.losses} |`,
    ),
    '',
    `| dataset | ${BEIR_FUSION_DESIGNS.map((design) => design.name).join(' | ')} |`,
    `| --- | ${BEIR_FUSION_DESIGNS.map(() => '---').join(' | ')} |`,
    ...(fusionSummaries[0]?.byDataset.length
      ? fusionSummaries[0].byDataset.map((entry, index) => {
          const cells = fusionSummaries.map((summary) => {
            const value = summary.byDataset[index]?.ndcg10;
            return value === undefined ? '—' : value.toFixed(4);
          });
          return `| ${entry.dataset} | ${cells.join(' | ')} |`;
        })
      : []),
  ];
  if (rerankSummary !== null) {
    lines.push(
      '',
      `Rerank (product rerankHits over the fused pool, paired against the hybrid order):`,
      '',
      '| dataset | hybrid | reranked | Δ vs hybrid | wins | ties | losses |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...rerankSummary.byDataset.map(
        (entry) =>
          `| ${entry.dataset} | ${entry.hybrid.toFixed(4)} | ${entry.reranked.toFixed(4)} | ${entry.delta >= 0 ? '+' : ''}${entry.delta.toFixed(4)} | ${entry.wins} | ${entry.ties} | ${entry.losses} |`,
      ),
      `| **mean (${mean.hybrid.over})** | ${mean.hybrid.mean.toFixed(4)} | ${rerankSummary.mean.toFixed(4)} | ${rerankSummary.deltaVsBaseline >= 0 ? '+' : ''}${rerankSummary.deltaVsBaseline.toFixed(4)} | ${rerankSummary.wins} | ${rerankSummary.ties} | ${rerankSummary.losses} |`,
    );
  }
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

async function runShard(args: Args): Promise<void> {
  if (args.rerank) {
    console.error(
      'beir-hybrid: --rerank is applied by the merge, not by a shard; drop --rerank from the shard jobs',
    );
    process.exit(2);
  }
  const wanted = args.only;
  if (wanted.length !== 1) {
    console.error('beir-hybrid: --shard/--shards expects exactly one dataset in --only');
    process.exit(2);
  }
  const dataset = wanted[0]!;
  const sources = readDataset(args.data, dataset);
  if (sources === null) process.exit(2);
  const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv(process.env);
  if (provenance.provider !== 'openai-compatible') {
    console.error(
      'beir-hybrid: no embedding credential in the environment (ZHIPU_API_KEY); refusing to score the offline hash vectors as a dense channel',
    );
    process.exit(2);
  }
  const preflight = await preflightEmbedding(embedding);
  if (!preflight.ok) {
    console.error(
      `beir-hybrid: embedding preflight failed (vectors=${preflight.vectors}, dimension=${preflight.dimension}): ${preflight.message}`,
    );
    process.exit(3);
  }
  setEmbeddingBatchIntervalMs(args.intervalMs);
  const pricing = pricingFor(args, provenance);
  const result = await scoreBeirHybridShard(sources, embedding, {
    shard: args.shard!,
    shards: args.shards!,
    maxChars: args.maxChars,
    candidates: args.candidates,
    batchIntervalMs: args.intervalMs,
    budgetCny: args.budgetCny,
    pricing,
  });
  if (!result.ok) {
    console.error(`beir-hybrid shard refused: ${result.reason}: ${result.detail}`);
    process.exit(1);
  }
  if (args.out === null) {
    console.error('beir-hybrid: --shard requires --out <file>');
    process.exit(2);
  }
  writeFileSync(args.out, `${JSON.stringify({ provenance, shard: result.value }, null, 2)}\n`);
  console.error(
    `shard ${result.value.shard}/${result.value.shards} of ${dataset}: ${result.value.slice}/${result.value.documents} docs, ${result.value.queries.length} queries, ${result.value.embedding.texts} texts / ${result.value.embedding.requests} request(s)`,
  );
}

async function runMerge(args: Args): Promise<void> {
  const wanted = args.only;
  if (wanted.length !== 1) {
    console.error('beir-hybrid: --from-shards expects exactly one dataset in --only');
    process.exit(2);
  }
  const dataset = wanted[0]!;
  const sources = readDataset(args.data, dataset);
  if (sources === null) process.exit(2);
  if (args.fromShards === null) process.exit(2);
  const names = readdirSync(args.fromShards)
    .filter((name) => name.endsWith('.json'))
    .sort();
  if (names.length === 0) {
    console.error(`beir-hybrid: no shard json under ${args.fromShards}`);
    process.exit(2);
  }
  const pieces: BeirHybridShard[] = [];
  let provenance: EmbeddingProvenance | undefined;
  for (const name of names) {
    const file = join(args.fromShards, name);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      console.error(`beir-hybrid: ${name} is not valid JSON: ${String(error)}`);
      process.exit(2);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      console.error(`beir-hybrid: ${name} is not a shard record`);
      process.exit(2);
    }
    const record = raw as Record<string, unknown>;
    const recordProvenance = record['provenance'];
    const recordShard = record['shard'];
    if (
      typeof recordProvenance !== 'object' ||
      recordProvenance === null ||
      Array.isArray(recordProvenance) ||
      typeof recordShard !== 'object' ||
      recordShard === null ||
      Array.isArray(recordShard)
    ) {
      console.error(`beir-hybrid: ${name} does not carry both provenance and shard records`);
      process.exit(2);
    }
    const shardProvenance = recordProvenance as EmbeddingProvenance;
    if (provenance === undefined) provenance = shardProvenance;
    else if (JSON.stringify(provenance) !== JSON.stringify(shardProvenance)) {
      console.error(`beir-hybrid: ${name} provenance disagrees with the first shard`);
      process.exit(2);
    }
    pieces.push(recordShard as BeirHybridShard);
  }
  if (provenance === undefined) {
    console.error('beir-hybrid: no shard provenance was read');
    process.exit(2);
  }
  const pricing = pricingFor(args, provenance);
  const { reranker, rerankModel } = buildReranker(args);
  const result = await scoreBeirHybridFromShards(sources, pieces, {
    depth: args.depth,
    maxChars: args.maxChars,
    candidates: args.candidates,
    batchIntervalMs: args.intervalMs,
    budgetCny: args.budgetCny,
    pricing,
    analyzer: args.analyzer,
    k1: args.k1,
    b: args.b,
    rrfK: args.rrfK,
    fusionDesigns: BEIR_FUSION_DESIGNS,
    ...(reranker === null
      ? {}
      : {
          rerank: {
            score: reranker.score,
            model: rerankModel,
            ...(args.rerankPool === null ? {} : { pool: args.rerankPool }),
          },
        }),
  });
  const rows: Row[] = [];
  const failures: { readonly dataset: string; readonly reason: string; readonly detail: string }[] =
    [];
  if (!result.ok) {
    failures.push({ dataset, reason: result.reason, detail: result.detail });
  } else {
    rows.push(rowFromScore(result.value));
    console.error(
      `scored ${dataset} from ${pieces.length} shard(s): hybrid ${result.value.ndcg10.toFixed(4)} (lexical ${result.value.arms.lexical.toFixed(4)}, dense ${result.value.arms.dense.toFixed(4)}${result.value.rerank === undefined ? '' : `, reranked ${result.value.rerank.ndcg10.toFixed(4)}`}; ${result.value.scored} queries, ${result.value.documents} docs, est ${result.value.embedding.estimatedCostCny.toFixed(4)} CNY)`,
    );
    if (result.value.fusion !== undefined) {
      const variants = result.value.fusion.designs
        .map((design) => `${design.name} ${design.ndcg10.toFixed(4)}`)
        .join(', ');
      console.error(`  fusion designs: ${variants}`);
    }
  }
  renderReport({
    args,
    provenance,
    rows,
    skipped: [],
    failures,
    spentEstimate: result.ok ? result.value.embedding.estimatedCostCny : 0,
    rerank: reranker === null ? null : { model: rerankModel },
    shardCount: pieces.length,
    queryShardCount: null,
  });
}

async function runQueryShard(args: Args): Promise<void> {
  const wanted = args.only;
  if (wanted.length !== 1) {
    console.error(
      'beir-hybrid: --query-shard/--query-shards expects exactly one dataset in --only',
    );
    process.exit(2);
  }
  if (args.out === null) {
    console.error('beir-hybrid: --query-shard requires --out <file>');
    process.exit(2);
  }
  const dataset = wanted[0]!;
  const sources = readDataset(args.data, dataset);
  if (sources === null) process.exit(2);
  const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv(process.env);
  if (provenance.provider !== 'openai-compatible') {
    console.error(
      'beir-hybrid: no embedding credential in the environment (ZHIPU_API_KEY); refusing to score the offline hash vectors as a dense channel',
    );
    process.exit(2);
  }
  const { reranker, rerankModel } = buildReranker(args);
  const preflight = await preflightEmbedding(embedding);
  if (!preflight.ok) {
    console.error(
      `beir-hybrid: embedding preflight failed (vectors=${preflight.vectors}, dimension=${preflight.dimension}): ${preflight.message}`,
    );
    process.exit(3);
  }
  setEmbeddingBatchIntervalMs(args.intervalMs);
  const pricing = pricingFor(args, provenance);
  const scored = await scoreBeirHybrid(sources, embedding, {
    depth: args.depth,
    maxChars: args.maxChars,
    candidates: args.candidates,
    batchIntervalMs: args.intervalMs,
    budgetCny: args.budgetCny,
    pricing,
    analyzer: args.analyzer,
    k1: args.k1,
    b: args.b,
    rrfK: args.rrfK,
    fusionDesigns: BEIR_FUSION_DESIGNS,
    queryShard: { shard: args.queryShard!, shards: args.queryShards! },
    ...(reranker === null
      ? {}
      : {
          rerank: {
            score: reranker.score,
            model: rerankModel,
            ...(args.rerankPool === null ? {} : { pool: args.rerankPool }),
          },
        }),
  });
  if (!scored.ok) {
    console.error(`beir-hybrid query shard refused: ${scored.reason}: ${scored.detail}`);
    process.exit(1);
  }
  const piece: BeirHybridQueryShard = {
    shard: args.queryShard!,
    shards: args.queryShards!,
    score: scored.value,
  };
  writeFileSync(args.out, `${JSON.stringify({ provenance, queryShard: piece }, null, 2)}\n`);
  console.error(
    `query shard ${piece.shard}/${piece.shards} of ${dataset}: ${scored.value.scored} scored queries over ${scored.value.documents} docs, ${scored.value.embedding.requests} request(s), est ${scored.value.embedding.estimatedCostCny.toFixed(4)} CNY`,
  );
}

async function runQueryShardMerge(args: Args): Promise<void> {
  const wanted = args.only;
  if (wanted.length !== 1) {
    console.error('beir-hybrid: --from-query-shards expects exactly one dataset in --only');
    process.exit(2);
  }
  const dataset = wanted[0]!;
  const sources = readDataset(args.data, dataset);
  if (sources === null) process.exit(2);
  if (args.fromQueryShards === null) process.exit(2);
  const names = readdirSync(args.fromQueryShards)
    .filter((name) => name.endsWith('.json'))
    .sort();
  if (names.length === 0) {
    console.error(`beir-hybrid: no query shard json under ${args.fromQueryShards}`);
    process.exit(2);
  }
  const pieces: BeirHybridQueryShard[] = [];
  let provenance: EmbeddingProvenance | undefined;
  for (const name of names) {
    const file = join(args.fromQueryShards, name);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      console.error(`beir-hybrid: ${name} is not valid JSON: ${String(error)}`);
      process.exit(2);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      console.error(`beir-hybrid: ${name} is not a query shard record`);
      process.exit(2);
    }
    const record = raw as Record<string, unknown>;
    const recordProvenance = record['provenance'];
    const recordQueryShard = record['queryShard'];
    if (
      typeof recordProvenance !== 'object' ||
      recordProvenance === null ||
      Array.isArray(recordProvenance) ||
      typeof recordQueryShard !== 'object' ||
      recordQueryShard === null ||
      Array.isArray(recordQueryShard)
    ) {
      console.error(`beir-hybrid: ${name} does not carry both provenance and queryShard records`);
      process.exit(2);
    }
    const shardProvenance = recordProvenance as EmbeddingProvenance;
    if (provenance === undefined) provenance = shardProvenance;
    else if (JSON.stringify(provenance) !== JSON.stringify(shardProvenance)) {
      console.error(`beir-hybrid: ${name} provenance disagrees with the first shard`);
      process.exit(2);
    }
    pieces.push(recordQueryShard as BeirHybridQueryShard);
  }
  if (provenance === undefined) {
    console.error('beir-hybrid: no query shard provenance was read');
    process.exit(2);
  }
  const merged = mergeBeirHybridQueryShards(sources, pieces);
  const rows: Row[] = [];
  const failures: { readonly dataset: string; readonly reason: string; readonly detail: string }[] =
    [];
  if (!merged.ok) {
    failures.push({ dataset, reason: merged.reason, detail: merged.detail });
  } else {
    rows.push(rowFromScore(merged.value));
    console.error(
      `merged ${dataset} from ${pieces.length} query shard(s): hybrid ${merged.value.ndcg10.toFixed(4)} (lexical ${merged.value.arms.lexical.toFixed(4)}, dense ${merged.value.arms.dense.toFixed(4)}${merged.value.rerank === undefined ? '' : `, reranked ${merged.value.rerank.ndcg10.toFixed(4)}`}; ${merged.value.scored} queries, ${merged.value.documents} docs, est ${merged.value.embedding.estimatedCostCny.toFixed(4)} CNY)`,
    );
  }
  renderReport({
    args,
    provenance,
    rows,
    skipped: [],
    failures,
    spentEstimate: merged.ok ? merged.value.embedding.estimatedCostCny : 0,
    rerank:
      merged.ok && merged.value.rerank !== undefined ? { model: merged.value.rerank.model } : null,
    shardCount: null,
    queryShardCount: pieces.length,
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.fromQueryShards !== null) {
    await runQueryShardMerge(args);
    return;
  }
  if (args.fromShards !== null) {
    await runMerge(args);
    return;
  }
  if (args.queryShard !== null) {
    await runQueryShard(args);
    return;
  }
  if (args.shard !== null) {
    await runShard(args);
    return;
  }
  const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv(process.env);
  if (provenance.provider !== 'openai-compatible') {
    console.error(
      'beir-hybrid: no embedding credential in the environment (ZHIPU_API_KEY); refusing to score the offline hash vectors as a dense channel',
    );
    process.exit(2);
  }
  const { reranker, rerankModel } = buildReranker(args);
  const preflight = await preflightEmbedding(embedding);
  if (!preflight.ok) {
    console.error(
      `beir-hybrid: embedding preflight failed (vectors=${preflight.vectors}, dimension=${preflight.dimension}): ${preflight.message}`,
    );
    process.exit(3);
  }
  setEmbeddingBatchIntervalMs(args.intervalMs);
  const pricing = pricingFor(args, provenance);
  const wanted =
    args.only.length === 0 ? PYSERINI_BM25_ANCHORS.map((one) => one.dataset) : args.only;
  const rows: Row[] = [];
  const skipped: { readonly dataset: string; readonly reason: string }[] = [];
  const failures: { readonly dataset: string; readonly reason: string; readonly detail: string }[] =
    [];
  let spentEstimate = 0;

  for (const dataset of wanted) {
    if (args.pricePerMillion > 0 && spentEstimate >= args.budgetCny) {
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
    const scored = await scoreBeirHybrid(sources, embedding, {
      depth: args.depth,
      maxChars: args.maxChars,
      candidates: args.candidates,
      batchIntervalMs: args.intervalMs,
      budgetCny: args.budgetCny - spentEstimate,
      pricing,
      analyzer: args.analyzer,
      k1: args.k1,
      b: args.b,
      rrfK: args.rrfK,
      fusionDesigns: BEIR_FUSION_DESIGNS,
      ...(reranker === null
        ? {}
        : {
            rerank: {
              score: reranker.score,
              model: rerankModel,
              ...(args.rerankPool === null ? {} : { pool: args.rerankPool }),
            },
          }),
    });
    if (!scored.ok) {
      failures.push({ dataset, reason: scored.reason, detail: scored.detail });
      if (scored.reason === 'budget-exceeded') break;
      continue;
    }
    const value = scored.value;
    spentEstimate += value.embedding.estimatedCostCny;
    rows.push(rowFromScore(value));
    console.error(
      `scored ${dataset}: hybrid ${value.ndcg10.toFixed(4)} (lexical ${value.arms.lexical.toFixed(4)}, dense ${value.arms.dense.toFixed(4)}${value.rerank === undefined ? '' : `, reranked ${value.rerank.ndcg10.toFixed(4)}`}; ${value.scored} queries, ${value.documents} docs, est ${value.embedding.estimatedCostCny.toFixed(4)} CNY)`,
    );
    if (value.fusion !== undefined) {
      const variants = value.fusion.designs
        .map((design) => `${design.name} ${design.ndcg10.toFixed(4)}`)
        .join(', ');
      console.error(`  fusion designs: ${variants}`);
    }
  }

  renderReport({
    args,
    provenance,
    rows,
    skipped,
    failures,
    spentEstimate,
    rerank: reranker === null ? null : { model: rerankModel },
    shardCount: null,
    queryShardCount: null,
  });
}

await main();
