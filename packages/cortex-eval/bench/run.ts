/**
 * Benchmark entry point. Reads the LongMemEval JSON from LONGMEMEVAL_PATH, builds
 * a DeepSeek LLM and a Zhipu embedding from environment variables, runs the
 * natural-language QA ablation, and writes Markdown + JSON reports.
 *
 * On failure the script writes `benchmark-error.log` with the full message and
 * stack before exiting non-zero. The workflow uploads this file as an artifact
 * so failures can be diagnosed even when the runner log stream is unavailable.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import {
  checkEmbeddingDeterminism,
  computeRetrievalDiagnostics,
  computeSessionRetrievalDiagnostics,
  createEmbeddingWithProvenanceFromEnv,
  resolveEmbeddingProvenance,
  createLlmFromEnv,
  computeRecallCurve,
  createRerankerFromEnv,
  readTemperature,
  type RerankFactoryOptions,
  type AdaptivePacerReading,
  type EmbeddingQuotaReading,
  describeEmbeddingCachePersist,
  describeFailure,
  describePacing,
  embeddingQuotaReading,
  llmQuotaLatchReading,
  deserializeEmbeddingCache,
  embeddingBatchIntervalMs,
  embeddingSourceStats,
  resetEmbeddingSourceStats,
  formatIdPreview,
  parseCritiqueMode,
  readOracleEvidence,
  readToggle,
  rerankArmOptions,
  transportRetryReport,
  setEmbeddingBatchIntervalMs,
  hasDiagnosticRecord,
  mergeEmbeddingCache,
  persistEmbeddingCache,
  runMrAggregationAblation,
  runNaturalLanguageBenchmark,
  runTemporalEngineAblation,
  runTimeWindowAnnotationAblation,
  runDeterministicCoverageAblation,
  runBitemporalKnowledgeUpdateAblation,
  runAbstentionRetryAblation,
  runQueryExpansionDecompositionAblation,
  runRerankAblation,
  CONJUNCTION_ABS_COHORT,
  ABLATION_SKIP_FILENAME,
  buildAblationSkipRecord,
  serializeAblationSkips,
  sampleInstances,
  selectDatasetInstances,
  datasetName,
  readWholeNumberLimit,
  toCapability,
  turnText,
  attributeRecallGap,
  decomposeFailures,
  describeOracleCensus,
  classifyTrFailure,
  adjudicateGroundedFailure,
  type Metrics,
  type DiagnosticRecord,
  type AblationSkipRecord,
  type DecisionTrace,
  type EmbeddingProvenance,
  type LongMemEvalInstance,
} from '@agentix-e/cortex-eval';
// The transport-retry counters live in the LLM package, beside `retryableFetch`
// that produces them. Importing them from `cortex-eval` would re-export state the
// eval package does not own, and the process aggregate is specifically the LLM
// layer's to report.
import { adaptivePacerReading, resetRetryStats, retryStats } from '@agentix-e/cortex-ai';

/**
 * A diagnostic record plus the fields the TR classifier reads.
 *
 * `DiagnosticRecord` in the eval package narrows `decision` to the two fields the
 * census needs. The classifier also reads `retrieved` and `answer`, and the
 * record carries `ground_truth` and `question_date`, so the wider shape is
 * stated here rather than widening the census type to fields it does not use.
 */
type TrClassifiableRecord = DiagnosticRecord & {
  readonly question_date?: string;
  readonly ground_truth?: string | number | null;
  readonly decision: DiagnosticRecord['decision'] & {
    readonly retrieved?: string;
    readonly answer?: string | null;
  };
};

/** Resolve an instance's answer session ids to their full session text. */
function answerSessionsContent(inst: LongMemEvalInstance): string[] {
  const sessionIds = inst.haystack_session_ids ?? [];
  const sessions = inst.haystack_sessions ?? [];
  const dates = inst.haystack_dates ?? [];
  const out: string[] = [];
  for (const answerId of inst.answer_session_ids ?? []) {
    const idx = sessionIds.indexOf(answerId);
    if (idx >= 0 && idx < sessions.length) {
      out.push(sessions[idx]!.map((turn) => turnText(turn, dates[idx])).join('\n'));
    }
  }
  return out;
}

/**
 * Flatten a `Metrics` figure into the per-capability array the attribution takes.
 *
 * Iterates the record rather than a hard-coded capability list, so a capability
 * added to the dataset is attributed without a second edit here -- and a
 * capability present in one arm but not the other is caught by the attribution's
 * own comparison rather than silently dropped by this function.
 */
function toCapabilityAccuracy(
  metrics: Metrics,
): { capability: string; total: number; correct: number; abstained: number }[] {
  return Object.entries(metrics.perCapability).map(([capability, value]) => ({
    capability,
    total: value.total,
    correct: value.correct,
    abstained: value.abstained,
  }));
}

/**
 * The embedding backend this run graded against, attached to every JSON artifact.
 *
 * The audit's §7.5 requirement is that two runs can be compared "without
 * assuming", and the artifact a reader compares is not always
 * `benchmark-diagnostics.json` — an ablation report is compared against the same
 * ablation from an earlier run. Stamping each artifact at the moment it is
 * written is what makes that possible without a reader having to find the one
 * file that happens to carry the backend, and without a run that predates this
 * change being mistaken for a run against a different backend.
 *
 * `null` until `main` has resolved the backend, so an artifact written before
 * that point records the absence of the fact rather than a plausible default.
 */
let runEmbeddingProvenance: EmbeddingProvenance | null = null;

/**
 * How the client was admitted by the provider, as an artifact reports it.
 *
 * Read at the moment the artifact is written rather than at startup, because the two numbers a
 * reader compares across runs are the ones that were in force while the run happened: an
 * `intervalMs` captured at startup is the floor every run starts at and would make a paced run and
 * an unpaced one look identical.
 *
 * `admission` is a sibling of `embedding` rather than a field inside it because the two are
 * independent facts and the audit's §11.4 is exactly the case where they diverged: the backend was
 * byte-identical across both arms and only the schedule differed. Without that block the artifacts
 * of the two arms are indistinguishable, which is how a 431-refusal run was read as a provider
 * outage.
 *
 * `null` is written, not omitted, for a client that had no schedule (the hash fallback) and for a
 * run that died before building one, so an artifact predating this field stays distinguishable
 * from an artifact whose client genuinely had no gate.
 */
function admissionProvenance(): {
  pacing: AdaptivePacerReading | null;
  quota: EmbeddingQuotaReading | null;
} {
  return { pacing: adaptivePacerReading(), quota: embeddingQuotaReading() };
}

/** Serialize a JSON artifact, naming the embedding backend and the admission it was measured under. */
function writeReportJson(filename: string, payload: unknown): void {
  writeFileSync(
    filename,
    JSON.stringify(
      {
        embedding: runEmbeddingProvenance,
        admission: admissionProvenance(),
        ...(payload as object),
      },
      null,
      2,
    ),
  );
}

/**
 * Prefix a Markdown report with the embedding backend it was measured on.
 *
 * The JSON artifacts are audited by comparison; the Markdown is read as a
 * conclusion. A reader who opens only the Markdown gets the accuracy figure with
 * no way to tell which embedding produced it, and the hash fallback is reachable
 * without any error — so the line goes where the conclusion is, not only where
 * the data is.
 */
function withEmbeddingProvenance(markdown: string): string {
  const p = runEmbeddingProvenance;
  const line =
    p === null
      ? 'Embedding: **not recorded** (the report was written before the backend was resolved)'
      : `Embedding: \`${p.provider}\`` +
        ` · model \`${p.model ?? 'n/a'}\`` +
        ` · baseUrl \`${p.baseUrl ?? 'n/a'}\`` +
        ` · dimensions ${p.dimensions}`;
  return `${line}\n\n${markdown}`;
}

async function main(): Promise<void> {
  const dataPath = process.env['LONGMEMEVAL_PATH'];
  if (!dataPath) {
    throw new Error('LONGMEMEVAL_PATH is required');
  }
  const parsed = JSON.parse(readFileSync(dataPath, 'utf8')) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error(`LONGMEMEVAL_PATH must contain a JSON array, got ${typeof parsed}`);
  }
  // CORTEX_DATASET selects how the parsed file becomes shared-loader rows.
  // Unset keeps the archived LongMemEval identity; 'locomo' converts dialogue
  // samples. The choice lives in a src module so it is unit-tested without a
  // downloaded corpus or an LLM; this entry point is only the thin wiring.
  const datasetKind = process.env['CORTEX_DATASET'];
  const categoryRaw = process.env['CORTEX_DATASET_CATEGORIES'];
  const categories =
    categoryRaw === undefined || categoryRaw.trim() === ''
      ? undefined
      : categoryRaw.split(',').map((s) => Number(s.trim()));
  // LIMIT below owns the question count for every dataset, so dataset selection
  // only scopes LoCoMo by category; it does not take a second, conflicting limit.
  const instances = selectDatasetInstances(datasetKind, parsed, {
    ...(categories !== undefined ? { categories } : {}),
  }) as never[];

  // A small LIMIT keeps first-run smoke tests cheap and fast; omit for the full set.
  // Stratified sampling keeps every capability (including abstention) represented.
  const limit = readWholeNumberLimit(process.env['LIMIT'], 'LIMIT', 0);
  const sampled = sampleInstances(instances as never, limit);

  const { embedding, provenance: embeddingProvenance } = createEmbeddingWithProvenanceFromEnv(
    process.env,
  );
  runEmbeddingProvenance = embeddingProvenance;
  // Pace consecutive embedding requests from the SECOND batch onward. The 429
  // audit found the provider throttles on request rate and the batch loop issued
  // back-to-back maximum-size batches, discovering the limit by being rejected.
  // The retry layer absorbs a rejection, but a retry spends wall-clock on a
  // request that was avoidable, so the rate stays under the limit rather than
  // probing it. Zero by default so an unset environment reproduces the previous
  // request pattern exactly.
  const appliedBatchIntervalMs = setEmbeddingBatchIntervalMs(
    Number(process.env['EMBEDDING_BATCH_INTERVAL_MS'] ?? 0),
  );
  if (appliedBatchIntervalMs !== 0) {
    throw new Error(
      `EMBEDDING_BATCH_INTERVAL_MS was already ${appliedBatchIntervalMs} before this run configured it`,
    );
  }
  resetEmbeddingSourceStats();
  // The transport-retry counters are reset here, beside the embedding-source
  // counters and for the same reason: the run reports both, so both must describe
  // this run. A stale count from an earlier phase of the same process would
  // attribute traffic to a configuration that did not produce it.
  resetRetryStats();
  // Printed before any request is made: the embedding backend is the single
  // largest determinant of the numbers that follow, and the factory falls back
  // silently to a 256-dimension hash embedding when no credential is present.
  // A run that graded against the fallback and a run that graded against Zhipu
  // each produced a real report; only this line distinguishes them in the log.
  console.log(
    `Embedding backend: ${embeddingProvenance.provider} ` +
      `(model=${embeddingProvenance.model ?? 'n/a'}, ` +
      `baseUrl=${embeddingProvenance.baseUrl ?? 'n/a'}, ` +
      `dimensions=${embeddingProvenance.dimensions}), ` +
      `batchIntervalMs=${embeddingBatchIntervalMs()}, ` +
      `pacing=${describePacing(adaptivePacerReading())}`,
  );
  const llm = createLlmFromEnv(process.env);
  const threshold = Number(process.env['ABSTAIN_THRESHOLD'] ?? 0.5);
  // The cross-encoder reranking stage (roadmap measure B1). Off unless
  // CORTEX_RERANK is set, so an unset environment reproduces the pre-reranker
  // pipeline exactly and the two configurations form a clean A/B.
  //
  // No `RerankFactoryOptions` is passed, and the annotation is the point: it names
  // the type so that "this caller takes the production default" is a statement the
  // type checker holds, rather than a code path this file never mentions. The
  // alternative -- leaving the parameter untyped here -- is what let the option go
  // unreferenced in the first place.
  const rerankOptions: RerankFactoryOptions = {};
  const reranker = createRerankerFromEnv(process.env, rerankOptions);
  // Candidate pool width. Defaults to the system's own topK, but reranking can
  // only promote what it is shown, so a real arm wants 3-10x the context width
  // here -- see `rerankCandidatePool`.
  const rerankPoolRaw = process.env['RERANK_CANDIDATE_POOL'];
  const rerankCandidatePool = rerankPoolRaw === undefined ? undefined : Number(rerankPoolRaw);
  // How many leading hits the reranker is not allowed to move. Left unset the
  // reranker reorders the whole list. It exists because the abstention decision is
  // read from `hits[0].score`: pinning the first hit keeps a reordering stage from
  // silently relocating the abstention boundary, which is how RRF v1 turned a
  // ranking change into an IE drop from 95.0% to 87.5%. Set it to the admitted head
  // width to A/B "reorder everything" against "reorder below a protected head"
  // without touching code.
  const rerankProtectedHeadRaw = process.env['RERANK_PROTECTED_HEAD'];
  const rerankProtectedHead =
    rerankProtectedHeadRaw === undefined ? undefined : Number(rerankProtectedHeadRaw);

  // Restore a persisted embedding cache when present. The haystack turns are the
  // SAME across repeated full runs and embedding is deterministic, so reusing a
  // previous run's vectors avoids re-embedding (and re-billing) ~115k turns per
  // run. The workflow supplies this file via GitHub Actions cache.
  const embeddingCachePath = process.env['EMBEDDING_CACHE_PATH'];
  if (embeddingCachePath && existsSync(embeddingCachePath)) {
    try {
      // The provenance of THIS run, so a file written by another backend is refused rather
      // than merged. `deserializeEmbeddingCache` compares all four fields and says which
      // ones differ, which is what makes `Could not restore` below diagnosable from the log.
      const persisted = deserializeEmbeddingCache(
        readFileSync(embeddingCachePath),
        embeddingProvenance,
      );
      mergeEmbeddingCache(persisted);
      console.log(`Restored ${persisted.size} embedding vectors from ${embeddingCachePath}`);
    } catch (err) {
      console.warn(
        `Could not restore embedding cache: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  // Default to a single deterministic run: with temperature 0 the systems are
  // deterministic, so repeated runs add cost without variance. Set RUNS>1 only
  // when sampling variance is deliberately introduced via TEMPERATURE>0.
  const runs = Number(process.env['RUNS'] ?? 1);
  // Sampling temperature for both systems (default 0, deterministic). A positive
  // value introduces real sampling variance so the over-run t-test is defined.
  //
  // Read through `readTemperature` so the sentinel the arm accepts (`default`) does not arrive
  // here as `NaN`: this pipeline's systems take a number and have always sent 0, so the sentinel
  // resolves to 0 for this caller only. That asymmetry is deliberate -- the reference pipeline
  // must not move between the two arms of §13.119's dispatch, or the control and the treatment
  // would differ in two places instead of one.
  const temperature = readTemperature(process.env) ?? 0;
  // Runs for the ABLATIONS, which is deliberately independent of `runs` above.
  //
  // Every ablation shares one answer cache across its two arms (the pairing
  // invariant: the endpoint is not reproducible across calls, so re-querying a
  // byte-identical prompt injects discordance the experiment never meant to
  // measure). The consequence is that a second ablation run replays the FIRST
  // run's cached answers, so `runs` > 1 multiplies the wall-clock and the bill
  // while producing a byte-identical report: measured on a one-question MR arm,
  // `runs: 8` issues the same 3 model calls (2 of them aggregation) as
  // `runs: 1`, and the over-run Welch t-test is NaN because all eight repeats
  // carry no independent information.
  //
  // Only the main benchmark benefits from `runs` > 1 — its over-run aggregate
  // statistics are genuinely defined — so the ablations get their own knob and
  // default to the cheapest correct value. Raise `ABLATION_RUNS` only when an
  // ablation's arms are given SEPARATE caches, which no current ablation does.
  const ablationRuns = Number(process.env['ABLATION_RUNS'] ?? 1);

  console.log(
    `Running benchmark on ${sampled.length} instance(s) ` +
      `(limit=${limit === 0 ? 'all' : limit}, runs=${runs}, ablationRuns=${ablationRuns}, ` +
      `temperature=${temperature}, abstainThreshold=${threshold})...`,
  );

  // Verify the embedding provider is deterministic before trusting retrieval
  // scores; a large drift would confound the threshold comparison. The probe
  // also reports the width the provider actually returned, which is recorded
  // beside the provenance: a determinism score of zero is a fact about an
  // embedding of a known dimension, not about an embedding in the abstract.
  const determinism = await checkEmbeddingDeterminism(embedding, [
    'determinism probe alpha',
    'determinism probe beta',
  ]);
  console.log(
    `Embedding determinism (max abs diff): ${determinism.maxAbsDiff} ` +
      `(vector width ${determinism.dimension})`,
  );

  // Measure the retrieval signal before grading so the abstention threshold can
  // be set from data instead of guessed. Turn-level recall is complemented by
  // session-level recall, which is the signal multi-session aggregation uses.
  //
  // Recall is a statistical estimate, so it is measured on a bounded stratified
  // sample rather than embedding every question's haystack. A full run already
  // embeds ~115k turns for QA retrieval; running the diagnostics over the whole
  // dataset would double that upfront cost and exhaust the embedding quota
  // before the actual benchmark starts. DIAGNOSTICS_LIMIT=0 disables the cap.
  const diagnosticsLimit = readWholeNumberLimit(
    process.env['DIAGNOSTICS_LIMIT'],
    'DIAGNOSTICS_LIMIT',
    100,
  );
  const diagnosticsSample =
    diagnosticsLimit > 0 && diagnosticsLimit < sampled.length
      ? sampleInstances(sampled as never, diagnosticsLimit)
      : sampled;
  const turnDiagnostics = await computeRetrievalDiagnostics(
    diagnosticsSample as never,
    embedding,
    5,
    { llm },
  );
  const sessionDiagnostics = await computeSessionRetrievalDiagnostics(
    diagnosticsSample as never,
    embedding,
    5,
    { llm },
  );
  const diagnosticsWithDeterminism = {
    ...turnDiagnostics,
    session: sessionDiagnostics,
    embedding: {
      ...embeddingProvenance,
      // The width the provider RETURNED, not the width that was requested. The
      // two agree for every configured backend today; recording the returned
      // value is what makes a disagreement visible instead of assumed away.
      returnedDimensions: determinism.dimension,
      maxAbsDiff: determinism.maxAbsDiff,
      // How the vectors behind the scores above were obtained. A run restored
      // from the persisted cache and a run that embedded everything live produce
      // identical reports, and the second is the one that actually exercised the
      // provider and the request-rate limit. Without these four numbers the
      // report cannot say which one it is reading.
      source: embeddingSourceStats(),
      batchIntervalMs: embeddingBatchIntervalMs(),
      // How many times the provider refused, and how many refusals the retry
      // layer absorbed. `source` above says where the vectors CAME from; without
      // these counters the artifact cannot say what the requests COST.
      //
      // This is the field the paced-vs-control A/B needed and did not have. Both
      // arms completed and both wrote full reports; the question the A/B existed
      // to answer -- does pacing reduce the throttling rate -- had no answer in
      // either artifact, because `retryableFetch` retried internally and returned
      // only the final response. A call rejected twice then succeeding and a call
      // succeeding immediately were byte-identical.
      //
      // Read from the process aggregate, so it describes the whole run rather than
      // this sampling step. `scope: 'process'` travels with the numbers for that
      // reason.
      transportRetry: transportRetryReport(retryStats(), { provider: 'embedding' }),
    },
  };
  writeReportJson('benchmark-diagnostics.json', diagnosticsWithDeterminism);
  console.log('=== Retrieval diagnostics ===');
  console.log(JSON.stringify(diagnosticsWithDeterminism, null, 2));

  // Printed separately AND included in the artifact. The artifact is the durable
  // record, but reading it requires downloading a ZIP; the A/B's whole purpose was
  // to compare one number between two runs, and a number that needs an artifact
  // fetch to see is a number that does not get compared. Same value, two readers.
  const retry = retryStats();
  console.log(
    `=== Transport retries (process scope) === ` +
      `calls=${retry.calls}, retriedCalls=${retry.retriedCalls}, ` +
      `attempts=${retry.attempts}, retried=${retry.retried}, ` +
      `rateLimited=${retry.rateLimited}, retryAfterHonoured=${retry.retryAfterHonoured}, ` +
      `retryRate=${(retry.retryRate * 100).toFixed(2)}%`,
  );

  // Recall curve (roadmap measure B2). recall@1 and recall@5 cannot say how much
  // recall is still on the table at 10/20/50, so they cannot justify a candidate
  // pool width. The curve separates breadth from ordering: `ceiling` is what a
  // perfect reranker could reach from a pool of that width, `recall` is what the
  // bi-encoder's own ordering already reaches, and `gain` is the difference --
  // the recall a reranker could add with no new retrieval.
  //
  // Measured at the same query set as the graded path (expansion included), so
  // the ceiling describes the pipeline that actually runs.
  //
  // The curve reports its own denominator and the questions it left out. That
  // matters because the graded accuracy is measured over `sampled.length` while
  // the curve can only cover questions with a retrievable answer turn; on the
  // first full run those were 500 and 428, and the artifact named neither. Any
  // reader comparing `ceiling` to accuracy is now comparing two populations
  // that are both stated.
  const recallCurve = await computeRecallCurve(diagnosticsSample as never, embedding, { llm });
  writeReportJson('benchmark-recall-curve.json', recallCurve);
  console.log('=== Recall curve ===');
  console.log(
    `  k      recall   ceiling  gain     (n=${recallCurve.considered} of ` +
      `${diagnosticsSample.length} sampled questions)`,
  );
  for (const point of recallCurve.points) {
    console.log(
      `  ${String(point.k).padEnd(6)} ${(point.recall * 100).toFixed(1).padStart(6)}%  ` +
        `${(point.ceiling * 100).toFixed(1).padStart(6)}%  ${(point.gain * 100).toFixed(1).padStart(5)}%`,
    );
  }
  if (recallCurve.excluded.length > 0) {
    const byReason = new Map<string, string[]>();
    for (const e of recallCurve.excluded) {
      byReason.set(e.reason, [...(byReason.get(e.reason) ?? []), e.questionId]);
    }
    console.log(`  excluded from the curve, by reason (${recallCurve.excluded.length} total):`);
    for (const [reason, ids] of [...byReason].sort()) {
      console.log(
        `    ${reason.padEnd(11)} ${String(ids.length).padStart(4)}  e.g. ${ids[0] ?? '-'}`,
      );
    }
  }

  // Trace per-question decisions so threshold- and LLM-driven abstentions can be
  // separated instead of being conflated into a single abstention rate. The
  // trace also carries the retrieved evidence and raw LLM output for MR
  // failure analysis.
  const decisions: DecisionTrace[] = [];
  // The entity-identity sentence and the admission cap shipped in the same
  // commit, so the run that recovered the abstention block cannot attribute the
  // movement to either. `ENTITY_IDENTITY_CLAUSE=0` removes the sentence while
  // leaving the cap in place, which is what separates them. Unset means the
  // shipped configuration (sentence present).
  const entityIdentityClause = readToggle(process.env, 'ENTITY_IDENTITY_CLAUSE', {
    defaultOn: true,
  });
  // Roadmap measure B7. Strict `'1'`, default off. The parsing lives in
  // `env-toggle.ts` rather than here because `bench/**` is outside coverage, so a
  // comparison written on this line cannot be tested; defect injection showed
  // that mutating it to `!== '0'` or to a literal left every test green.
  const candidateDiscrimination = readToggle(process.env, 'CANDIDATE_DISCRIMINATION');
  // Roadmap B7, channel C. Parsed here rather than compared inline for the same
  // reason as the toggle above: `bench/**` is outside coverage, so a comparison
  // written on this line is unreachable from any test, and defect injection
  // showed that mutating `CANDIDATE_DISCRIMINATION`'s read left every test green.
  //
  // This input did not exist until now, which is the §14 defect repeating: the
  // producer was wired and the switch was reachable from the runner, but no
  // dispatch could set it, so the channel-C arm could not be constructed. An
  // unset value is `false` and the shipped configuration is byte-identical.
  const retrievalSides = readToggle(process.env, 'RETRIEVAL_SIDES');
  // The multi-session aggregation critique. Strict `'1'`, default off -- the same reader and the same reasoning as
  // the toggles above, because `bench/**` is outside coverage and a comparison written on this line would be
  // unreachable from any test.
  //
  // This is the one switch in this file whose mechanism was fully built and whose only caller was a unit test. The
  // flag targeted a measured failure ("MR error is dominated by set membership") and had never been on the graded
  // path, so the ablation it documents -- "nothing is enabled until its own ablation is green" -- could not be run
  // at all. `AGGREGATION_CRITIQUE=1` is what makes it runnable.
  const aggregationCritique = readToggle(process.env, 'AGGREGATION_CRITIQUE');
  // Which critique: asking the model what its list missed (`recall`), or numbering every context line and requiring
  // one verdict per line (`per-item`). Parsed by a function in `src/**` rather than inline, for the reason the
  // toggles above are: a comparison written here cannot be tested.
  const aggregationCritiqueMode = parseCritiqueMode(process.env['AGGREGATION_CRITIQUE_MODE']);
  // The reader ceiling: grade the gold-only pool instead of the corpus, and change nothing else.
  //
  // Read through the same strict parser the product arm uses rather than through `readToggle`, because the two
  // arms must agree on what "on" means -- and because the parser rejects an unrecognised value instead of reading
  // it as off. A shipped score published under an oracle label is a number no later re-reading can repair, which
  // is the one class of error this whole dispatch exists to rule out.
  //
  // The variable name is passed for the message alone: this arm's channel is `ORACLE_EVIDENCE`, and a message that
  // named `CORTEX_MEMORY_ORACLE` would send its reader to the other workflow.
  const oracleEvidence = readOracleEvidence(process.env['ORACLE_EVIDENCE'], 'ORACLE_EVIDENCE');

  const { report, markdown } = await runNaturalLanguageBenchmark(sampled as never, embedding, llm, {
    // Report the corpus that was actually graded, not a hardcoded LongMemEval
    // name beside a foreign fingerprint (run 46225363204).
    datasetName: datasetName(datasetKind),
    abstainThreshold: threshold,
    entityIdentityClause,
    runs,
    temperature,
    onDecision: (trace) => decisions.push(trace),
    // Recorded in the report so the artifact states its own configuration. The
    // reranking ablation used to be the only writer of this field, and that arm
    // is skipped when no reranker exists -- so a run without one lost the record
    // of which switches it was actually testing. Both arms of an A/B then
    // produced the same artifact shape, and a delta between them could not be
    // attributed (`docs/09-progress-and-delivery-report.md` §20).
    featureConfig: {
      candidateDiscrimination,
      retrievalSides,
      entityIdentityClause,
      reranker: reranker !== undefined,
      aggregationCritique,
      aggregationCritiquePerItem: aggregationCritiqueMode === 'per-item',
    },
    ...(reranker !== undefined ? { reranker } : {}),
    ...(rerankCandidatePool !== undefined ? { rerankCandidatePool } : {}),
    ...(rerankProtectedHead !== undefined ? { rerankProtectedHead } : {}),
    ...(aggregationCritique ? { enableAggregationCritique: true } : {}),
    ...(aggregationCritique && aggregationCritiqueMode !== undefined
      ? { aggregationCritiqueMode }
      : {}),
    ...(oracleEvidence ? { oracleEvidence: true } : {}),
  });
  // Printed before any score, and printed on every run that carries the census, because the ratio is the
  // confound this condition cannot remove: the gold pool is ~12 turns where the corpus is ~550, so a ceiling is
  // measured at a shorter context as well as a correct one. A reader who is not told that will attribute the
  // whole delta to retrieval quality.
  if (report.oracleCensus !== undefined) {
    console.log(describeOracleCensus(report.oracleCensus));
  }
  const reasonCounts: Record<string, number> = { empty: 0, threshold: 0, llm: 0, answered: 0 };
  for (const d of decisions) {
    reasonCounts[d.reason] = (reasonCounts[d.reason] ?? 0) + 1;
  }
  console.log('=== Decision reasons (feature system) ===');
  console.log(JSON.stringify(reasonCounts));

  // Attribute the recall curve's k=1 gap to the mechanism that could close it.
  //
  // The curve reports a gap and the roadmap read it as "ranking is the
  // bottleneck". The rerank arms then measured no effect, which refuted the
  // inference without explaining the gap. The missing step is that a gap
  // measures what retrieval DELIVERED, not what the reader could have USED: a
  // question whose evidence sat at rank 30 but which the reader answered anyway
  // from the rest of its context is not recoverable by ranking better.
  //
  // Writing the attribution into the artifact rather than leaving it to a probe
  // is the point. The last three defects in this area were all a number that
  // existed only in a console line or in an operator's notebook (see
  // AUDIT-SILENT-DENOMINATOR.md and AUDIT-DISCORDANT-IDENTITY.md); a figure that
  // decides which subsystem gets worked on next has to be in the artifact the
  // decision is reviewed against.
  const k1Point = recallCurve.points.find((point) => point.k === 1);
  if (k1Point !== undefined) {
    const attribution = attributeRecallGap({
      curve: {
        considered: recallCurve.considered,
        ceiling: k1Point.ceiling,
        recallAtOne: k1Point.recall,
      },
      baseline: toCapabilityAccuracy(report.ablation.baselineMetrics),
      feature: toCapabilityAccuracy(report.ablation.featureMetrics),
      // The curve's own partition, passed through rather than recomputed. The
      // counts above are arithmetic over `curve`; the ids are not derivable from
      // them, and re-deriving the membership here would put a second
      // implementation of "was this question recalled" next to the curve's.
      membership: recallCurve.membership,
    });
    writeReportJson('benchmark-gap-attribution.json', attribution);
    console.log('=== k=1 gap attribution ===');
    console.log(
      `  denominator ${attribution.curveDenominator} (run graded ` +
        `${attribution.runQuestionCount}; ${attribution.absentFromDenominatorQuestions} ` +
        `absent, all abstention)`,
    );
    console.log(
      `  admitted ${attribution.admittedAtOne} + ranking gap ` +
        `${attribution.rankingGapQuestions} + retrieval gap ` +
        `${attribution.retrievalGapQuestions} = ${attribution.curveDenominator}`,
    );
    // The ids, printed as well as archived. A population that is only in the
    // artifact is checkable by whoever downloads it; a population that is also
    // printed is checkable in the run log, which is what a dispatching operator
    // actually reads. The cap keeps a 270-question list from burying the rest of
    // the step log -- the artifact carries the full list and this line says so.
    console.log(
      `  ranking gap ids (${attribution.rankingGapQuestionIds.length}): ` +
        `${formatIdPreview(attribution.rankingGapQuestionIds)}`,
    );
    console.log(
      `  retrieval gap ids (${attribution.retrievalGapQuestionIds.length}): ` +
        `${formatIdPreview(attribution.retrievalGapQuestionIds)}`,
    );
    console.log(
      `  of the ranking gap, ${attribution.gapAlreadyAbsorbedByReader} are already ` +
        `absorbed by the reader; recoverable ${attribution.recoverableFromRanking}`,
    );
    console.log(
      `  improvement: abstention ${attribution.improvementFromAbstention}, ` +
        `everything else ${attribution.improvementFromOtherCapabilities}`,
    );
  }

  // Per-question correctness of the feature system, keyed by question text so the
  // diagnostics below can annotate each failure with its verdict instead of
  // leaving it to be inferred from aggregate scores. `featureCorrect` is aligned
  // with `sampled` because `loadLongMemEval` maps instances in order.
  const correctByQuestion = new Map<string, boolean>(
    (sampled as LongMemEvalInstance[]).map((inst, i) => [
      inst.question,
      report.ablation.featureCorrect[i] ?? false,
    ]),
  );

  // Dump per-question diagnostics for multi-session (MR) questions so the exact
  // LLM failure mode (missing evidence / wrong format / multi-hop) is visible in
  // the uploaded artifact rather than guessed from aggregate scores.
  const mrDiagnostics = (sampled as LongMemEvalInstance[])
    .filter((inst) => toCapability(inst.question_id, inst.question_type) === 'MR')
    .map((inst) => {
      const trace = [...decisions].reverse().find((d) => d.question === inst.question);
      return {
        question_id: inst.question_id,
        question: inst.question,
        ground_truth: inst.answer,
        correct: correctByQuestion.get(inst.question) ?? false,
        answer_session_ids: inst.answer_session_ids ?? [],
        haystack_dates: inst.haystack_dates ?? [],
        answer_sessions_content: answerSessionsContent(inst),
        decision: trace ?? null,
      };
    });
  writeReportJson('benchmark-mr-diagnostics.json', mrDiagnostics);
  console.log('=== MR diagnostics ===');
  console.log(JSON.stringify(mrDiagnostics, null, 2));

  // Dump per-question diagnostics for every capability that carries one (IE/KU/TR
  // and ABS) so the exact failure mode — retrieval miss vs LLM over-abstention —
  // is visible in the uploaded artifact instead of guessed from aggregate scores.
  //
  // ABS is included. It was previously excluded on the grounds that it is not a
  // single-session question type, and the cost was that ABS — the capability with
  // both the smallest sample (30) and the largest percentage spread — was the only
  // one with no per-question record, so no cross-run flip analysis could cover it
  // and a re-sampled ABS block would have been invisible. The file name is kept
  // for artifact compatibility; the covered set is now the graded sample minus MR,
  // which has its own file above.
  const singleSessionDiagnostics = (sampled as LongMemEvalInstance[])
    .filter((inst) => hasDiagnosticRecord(inst.question_id, inst.question_type))
    .map((inst) => {
      const trace = [...decisions].reverse().find((d) => d.question === inst.question);
      return {
        question_id: inst.question_id,
        capability: toCapability(inst.question_id, inst.question_type),
        question: inst.question,
        question_date: inst.question_date ?? null,
        ground_truth: inst.answer,
        correct: correctByQuestion.get(inst.question) ?? false,
        decision: trace ?? null,
      };
    });
  writeReportJson('benchmark-single-session-diagnostics.json', singleSessionDiagnostics);
  console.log('=== Single-session diagnostics ===');
  console.log(JSON.stringify(singleSessionDiagnostics, null, 2));

  // Census where the failures actually are.
  //
  // The report states the accuracy as one figure and the roadmap spends it on
  // capability ranking, but nothing had ever said WHICH questions are missing --
  // even though the diagnostics above carry the capability, the verdict and the
  // decision for every one of them. The information was in the artifact and
  // absent from the reading of it.
  //
  // The census is written to its own file for the same reason the gap
  // attribution is: a figure that decides which subsystem gets worked on next
  // belongs in the artifact the decision is reviewed against, not in a console
  // line. See `failure-census.ts` for why the refused/answered split is two axes
  // rather than one, and why the capability is inferred for MR records.
  //
  // Both diagnostic files are read here because they partition the run: the
  // single-session file holds everything except MR, and the MR file holds MR.
  const census = decomposeFailures({
    records: [
      ...(mrDiagnostics as DiagnosticRecord[]),
      ...(singleSessionDiagnostics as DiagnosticRecord[]),
    ],
  });
  writeReportJson('benchmark-failure-census.json', census);
  console.log('=== Failure census ===');
  console.log(
    `  ${census.failed} failed of ${census.total} (${census.correct} correct); ` +
      `${census.failedAnswered} answered wrong, ${census.failedRefused} refused wrong`,
  );
  console.log(`  abstained overall: ${census.abstained}`);
  for (const [capability, slice] of Object.entries(census.byCapability).sort(
    (a, b) => b[1].failed - a[1].failed,
  )) {
    console.log(
      `    ${capability.padEnd(5)} ${String(slice.failed).padStart(3)} failed of ` +
        `${String(slice.total).padStart(3)}  ` +
        `(answered ${slice.failedAnswered}, refused ${slice.failedRefused})`,
    );
  }

  // Why the TR failures happened, which neither the census nor the report says.
  //
  // The census locates 36 TR failures and splits them into answered-wrong and
  // refused-wrong. It does not say why any of them failed, and the two possible
  // mechanisms need opposite work: an answer that was in the context and was
  // misread sends the work to the reader, while an answer that was never
  // retrieved sends it to retrieval. At 51% of all failures, TR is the
  // population where that distinction decides the next subsystem.
  //
  // The classification is emitted with its own confidence term. The retrieved
  // contexts run 8k-14k characters and the TR answers are single digits, so a
  // grounded verdict from a token that occurs once is a different claim from one
  // where the digit occurs ninety-five times as a date fragment. Reporting the
  // count rather than folding it into the verdict is what keeps the two
  // separable: the strong population is the one that justifies work on the
  // reader, and the weak one does not.
  //
  // Only answered-wrong questions are classified. A refusal cannot be grounded or
  // ungrounded -- the reader produced no assertion to check -- and putting the
  // refused population in either bucket would invent a finding.
  const trFailures = [
    ...(mrDiagnostics as TrClassifiableRecord[]),
    ...(singleSessionDiagnostics as TrClassifiableRecord[]),
  ]
    .filter((record) => record.capability === 'TR' && !record.correct && !record.decision.abstained)
    .map((record) => {
      const detail = classifyTrFailure(
        {
          question: record.question,
          groundTruth: record.ground_truth ?? null,
          answer: record.decision.answer ?? null,
          retrieved: record.decision.retrieved ?? '',
          questionDate: record.question_date ?? '',
        },
        { detail: true },
      );
      return {
        questionId: record.question_id,
        groundTruth: record.ground_truth ?? null,
        answer: record.decision.answer ?? null,
        classification: detail.classification,
        maxDistinctiveOccurrences: detail.maxDistinctiveOccurrences,
        maxOccurrenceToken: detail.maxOccurrenceToken,
        answerTokens: detail.answerTokens,
        // Only a grounded verdict has candidates to adjudicate. An ungrounded
        // question never retrieved the answer, so asking whether the reader
        // chose between retrieved candidates is not a question that applies.
        adjudication:
          detail.classification === 'grounded'
            ? adjudicateGroundedFailure({
                groundTruth: record.ground_truth ?? null,
                readerAnswer: record.decision.answer ?? null,
                retrieved: record.decision.retrieved ?? '',
              })
            : null,
      };
    });

  const trGrounded = trFailures.filter((f) => f.classification === 'grounded').length;
  const trUngrounded = trFailures.length - trGrounded;
  // Bucketed on the distinctive-token count, not the raw one. The raw count read
  // the English article in several real records: `gpt4_59149c78` was filed as
  // weak evidence because `the` occurs 95 times in its context, while
  // `metropolitan` -- the token that identifies the museum -- occurs once.
  const trStrong = trFailures.filter(
    (f) => f.classification === 'grounded' && f.maxDistinctiveOccurrences <= 2,
  ).length;
  const trWeak = trFailures.filter(
    (f) => f.classification === 'grounded' && f.maxDistinctiveOccurrences >= 10,
  ).length;
  const trCompeting = trFailures.filter((f) => f.adjudication === 'competing-candidates').length;
  const trEvidenceOnly = trFailures.filter((f) => f.adjudication === 'evidence-only').length;
  const trUnadjudicable = trFailures.filter((f) => f.adjudication === 'unadjudicable').length;

  writeReportJson('benchmark-tr-failure-classes.json', {
    total: trFailures.length,
    grounded: trGrounded,
    ungrounded: trUngrounded,
    groundedStrongEvidence: trStrong,
    groundedWeakEvidence: trWeak,
    adjudication: {
      competingCandidates: trCompeting,
      evidenceOnly: trEvidenceOnly,
      unadjudicable: trUnadjudicable,
    },
    questions: trFailures,
  });
  console.log('=== TR failure classification ===');
  console.log(
    `  ${trFailures.length} answered-wrong TR failures: ` +
      `${trGrounded} grounded, ${trUngrounded} ungrounded`,
  );
  console.log(
    `    of the grounded, ${trStrong} rest on 1-2 occurrences (reader-attributable), ` +
      `${trWeak} on >=10 (token is ubiquitous, verdict is weak)`,
  );
  console.log(
    `    adjudication: ${trCompeting} competing-candidates, ` +
      `${trEvidenceOnly} evidence-only, ${trUnadjudicable} unadjudicable`,
  );

  writeFileSync('benchmark-report.md', withEmbeddingProvenance(markdown));
  writeReportJson('benchmark-report.json', { ...report, decisionReasons: reasonCounts });
  console.log(markdown);

  // Isolate the MR aggregation prompt contribution: legacy inline-counting vs
  // CoT enumerate-then-count, with abstention held constant so the paired McNemar
  // test measures the prompt effect on MR questions directly.
  const mrAblation = await runMrAggregationAblation(sampled as never, embedding, llm, {
    runs: ablationRuns,
    temperature,
  });
  writeFileSync('benchmark-mr-ablation-report.md', withEmbeddingProvenance(mrAblation.markdown));
  writeReportJson('benchmark-mr-ablation-report.json', mrAblation.report);
  console.log('=== MR aggregation ablation ===');
  console.log(mrAblation.markdown);

  // Isolate the deterministic temporal engine contribution: LLM date-reading vs
  // deterministic date arithmetic, with abstention held constant so the paired
  // McNemar test measures the engine effect on TR questions directly.
  const trAblation = await runTemporalEngineAblation(sampled as never, embedding, llm, {
    runs: ablationRuns,
    temperature,
  });
  writeFileSync('benchmark-tr-ablation-report.md', withEmbeddingProvenance(trAblation.markdown));
  writeReportJson('benchmark-tr-ablation-report.json', trAblation.report);
  console.log('=== TR temporal-engine ablation ===');
  console.log(trAblation.markdown);

  // Isolate the time-window annotation: retrieval is identical in both arms and
  // the feature only relabels turns with their distance to the resolved window,
  // so a positive delta is attributable to the reader discriminating an anchor
  // turn from a near miss rather than to any change in what it was shown.
  const trWindowAblation = await runTimeWindowAnnotationAblation(sampled as never, embedding, llm, {
    runs: ablationRuns,
    temperature,
  });
  writeFileSync(
    'benchmark-tr-window-ablation-report.md',
    withEmbeddingProvenance(trWindowAblation.markdown),
  );
  writeReportJson('benchmark-tr-window-ablation-report.json', trWindowAblation.report);
  console.log('=== TR time-window annotation ablation ===');
  console.log(trWindowAblation.markdown);

  // Isolate the deterministic-engine refinements: weekday/named-day window
  // resolution with unit-scaled margins, and the "before/after <event>"
  // second-event predicate. Both arms run the deterministic path and differ only
  // in whether the refinements are enabled.
  const trCoverageAblation = await runDeterministicCoverageAblation(
    sampled as never,
    embedding,
    llm,
    { runs: ablationRuns, temperature },
  );
  writeFileSync(
    'benchmark-tr-coverage-ablation-report.md',
    withEmbeddingProvenance(trCoverageAblation.markdown),
  );
  writeReportJson('benchmark-tr-coverage-ablation-report.json', trCoverageAblation.report);
  console.log('=== TR deterministic-coverage ablation ===');
  console.log(trCoverageAblation.markdown);

  // Isolate the bitemporal knowledge-update contribution: CoT time-qualifier
  // mapping vs LLM fact-extraction + exact date-order selection, with abstention
  // held constant so the paired McNemar test measures the bitemporal path on KU
  // previous/current questions directly.
  const kuBitemporalAblation = await runBitemporalKnowledgeUpdateAblation(
    sampled as never,
    embedding,
    llm,
    { runs: ablationRuns, temperature },
  );
  writeFileSync(
    'benchmark-ku-bitemporal-ablation-report.md',
    withEmbeddingProvenance(kuBitemporalAblation.markdown),
  );
  writeReportJson('benchmark-ku-bitemporal-ablation-report.json', kuBitemporalAblation.report);
  console.log('=== KU bitemporal ablation ===');
  console.log(kuBitemporalAblation.markdown);

  // Isolate the bare-abstention retry. The only arm whose two systems are
  // configurationally identical apart from one flag, so its delta is attributable
  // to the retry itself. Reported alongside the retry fire count, because at
  // realistic run counts the accuracy signal is dominated by model-side noise and
  // the fire count is what separates "inert on this data" from "never wired in".
  const retryAblation = await runAbstentionRetryAblation(sampled as never, embedding, llm, {
    runs: ablationRuns,
    temperature,
  });
  writeFileSync(
    'benchmark-mr-retry-ablation-report.md',
    withEmbeddingProvenance(retryAblation.markdown),
  );
  // The report carries `retryFires` itself (see `AblationReport`), so it is
  // serialised as-is. Spreading the side-channel field back in here would
  // reintroduce exactly the two-paths-can-disagree shape that made the fire table
  // vanish from a re-rendered report: the Markdown got it from a concatenation at
  // the runner's return site, the JSON from this spread, and the renderer knew
  // about neither.
  writeReportJson('benchmark-mr-retry-ablation-report.json', retryAblation.report);
  console.log('=== MR abstention-retry ablation ===');
  console.log(retryAblation.markdown);

  // Isolate the query-expansion conjunction decomposition (R4). Scoped to ABS+IE
  // inside the arm: the mechanism affects a handful of conjunctive questions, and
  // a 500-question average would drown a real effect in model noise.
  //
  // The cohort guard runs inside the arm and throws when the sample lost part of
  // the seven-question conjunctive cohort, because P2/P3 are pre-registered
  // against those exact questions. `LIMIT=60` keeps only 1 of the 6 controls, so
  // the guard is what turns "the run silently scored a smaller cohort" into a
  // visible failure. Coverage is written to the artifact either way.
  //
  // The guard is deliberately NOT softened here. A partial cohort is a different
  // experiment, so downgrading it to a warning would relabel exactly the run the
  // guard exists to reject. What the catcher below fixes is the ORDER: every
  // other report is written before this arm runs, so an unrecovered throw
  // discarded all of them (run 35498421148 lost its main report, its markdown
  // and the embedding-cache persistence to this one line). Catching it keeps the
  // skip loud on stderr while letting the completed reports survive, which is
  // the difference between "refused to score a short cohort" and "scored
  // nothing at all".
  const ablationSkips: AblationSkipRecord[] = [];
  try {
    const conjunctionAblation = await runQueryExpansionDecompositionAblation(
      sampled as never,
      embedding,
      llm,
      {
        runs: ablationRuns,
        temperature,
        // Default 0: keep the guard loud, keep the reports. Set to 1 to restore
        // the strict behaviour where a short cohort fails the entire run.
        requireCohortCoverage: process.env['REQUIRE_CONJUNCTION_COHORT'] === '1',
      },
    );
    writeFileSync(
      'benchmark-conjunction-ablation-report.md',
      withEmbeddingProvenance(conjunctionAblation.markdown),
    );
    // The report already carries `cohortCoverage` (see `AblationReport`), so it
    // is serialised rather than re-attached here. Spreading the side-channel
    // field back in would leave two paths that can disagree about coverage,
    // which is how the Markdown came to describe a 1-of-7 cohort as an ordinary
    // ablation in the first place.
    writeReportJson('benchmark-conjunction-ablation-report.json', conjunctionAblation.report);
    console.log('=== query-expansion conjunction ablation ===');
    console.log(
      `Cohort coverage: ${conjunctionAblation.coverage.present.length}/${CONJUNCTION_ABS_COHORT.length} ` +
        `(${(conjunctionAblation.coverage.ratio * 100).toFixed(0)}%)` +
        (conjunctionAblation.coverage.missing.length > 0
          ? `; missing ${conjunctionAblation.coverage.missing.join(', ')}`
          : ''),
    );
    console.log(conjunctionAblation.markdown);
  } catch (err) {
    // Name the shortfall on stderr so the workflow log still carries it, and
    // record it in the artifact set so a reader who finds no conjunction report
    // learns why rather than guessing between "crashed", "never wired" and
    // "silently dropped".
    const reason = err instanceof Error ? err.message : String(err);
    console.error(`conjunction ablation skipped: ${reason}`);
    ablationSkips.push(buildAblationSkipRecord('conjunction', err, CONJUNCTION_ABS_COHORT.length));
  }

  // Reranking A/B (roadmap measure B1). Distinct from every arm above because those
  // each isolate a different feature; this one isolates the reranker. Skipped rather
  // than run when CORTEX_RERANK is unset, because an arm whose two sides are
  // configured identically measures nothing and would persist a 0.00 pp delta that
  // reads like a negative result.
  if (reranker === undefined) {
    console.log('=== reranking ablation skipped: CORTEX_RERANK is not enabled ===');
  } else {
    try {
      // No judge is passed: like every other arm here, the ablations construct
      // their own from `llm`, and the benchmark entry point holds no judge binding.
      //
      // The option object is built by `rerankArmOptions` rather than inline. An
      // inline object here is unreachable from any test -- `bench/**` is excluded
      // from coverage -- and defect injection showed that deleting the B7 spread
      // from this very call site, or defaulting the toggle on, changed nothing
      // any test could observe.
      const rerankAblation = await runRerankAblation(sampled as never, embedding, llm, {
        runs: ablationRuns,
        temperature,
        entityIdentityClause,
        ...rerankArmOptions({
          reranker,
          candidateDiscrimination,
          retrievalSides,
          aggregationCritique,
          ...(aggregationCritiqueMode === undefined ? {} : { aggregationCritiqueMode }),
          ...(rerankCandidatePool === undefined ? {} : { rerankCandidatePool }),
          ...(rerankProtectedHead === undefined ? {} : { rerankProtectedHead }),
        }),
      } as Parameters<typeof runRerankAblation>[3]);
      writeFileSync(
        'benchmark-rerank-ablation-report.md',
        withEmbeddingProvenance(rerankAblation.markdown),
      );
      writeReportJson('benchmark-rerank-ablation-report.json', {
        ...rerankAblation.report,
        abstentionShift: rerankAblation.abstentionShift,
        fallbacks: rerankAblation.fallbacks,
        // The configuration the delta was measured under, recorded beside it. A
        // B7 delta read from an artifact that does not say whether the feature
        // was on is a delta whose sign cannot be interpreted: the same file is
        // produced by the control arm. Recorded here rather than only in the
        // workflow log because the artifact is what gets downloaded and compared.
        featureConfig: { candidateDiscrimination, retrievalSides },
      });
      console.log('=== reranking ablation ===');
      // Stated before the numbers, not after. Every figure below this line is
      // conditioned on which side of the switch the run was on.
      console.log(
        `Candidate discrimination: ${candidateDiscrimination ? 'ON (feature arm carries the discriminating instruction)' : 'off (control)'}`,
      );
      // Printed separately from the line above because the two switches can
      // disagree, and when they do the feature arm has an instruction but no
      // sides to apply it to -- `discriminateContext` declines below two sides,
      // so the injection is a no-op and the delta below is a 0.00 pp that reads
      // like a refuted feature. Stated as a no-op rather than left to be
      // inferred from two booleans.
      console.log(
        `Retrieval sides (channel C): ${retrievalSides ? (candidateDiscrimination ? 'ON (sides drawn from the retrieved turns)' : 'set but INERT: candidate discrimination is off, so no producer runs') : 'off (the question-only extraction yields one side, and one side cannot annotate)'}`,
      );
      // Printed beside the accuracy delta on purpose: reranking changes the ordering
      // and the abstention decision is read from hits[0].score, so a shifted
      // abstention rate means the delta below it is confounded rather than earned.
      console.log(`Abstention shift: ${(rerankAblation.abstentionShift * 100).toFixed(2)} pp`);
      // Also printed beside the delta, and for a sharper reason. When every bucket
      // fails to parse, `LLMReranker` returns an empty array, `rerankHits` answers
      // with the input order, and the two arms become behaviourally identical — a
      // `0.00 pp` delta that reads as "reranking does not help" when the truth is
      // that reranking never ran. Without this line those two outcomes are the same
      // output, so a negative B1 verdict would be unfalsifiable.
      const { fallbacks } = rerankAblation;
      if (fallbacks === null) {
        console.log('Reranker fallbacks: not reported (reranker exposes no counters)');
      } else {
        const rate =
          fallbacks.bucketCount === 0 ? 0 : fallbacks.fallbackCount / fallbacks.bucketCount;
        console.log(
          `Reranker fallbacks: ${fallbacks.fallbackCount}/${fallbacks.bucketCount} buckets` +
            ` (${(rate * 100).toFixed(1)}%)`,
        );
        if (fallbacks.fallbackCount > 0) {
          console.log(
            'WARNING: fallbacks mean the reranker abstained on its own scoring, so the delta above' +
              ' understates the feature rather than measuring it.',
          );
        }
      }
      const mr = rerankAblation.report.ablation.perCapability['MR'];
      const tr = rerankAblation.report.ablation.perCapability['TR'];
      console.log(
        `MR: baseline ${mr.baselineCorrect}/${mr.total} vs feature ${mr.featureCorrect}/${mr.total}` +
          ` (McNemar p=${mr.mcnemarPValue.toExponential(3)})`,
      );
      console.log(
        `TR: baseline ${tr.baselineCorrect}/${tr.total} vs feature ${tr.featureCorrect}/${tr.total}` +
          ` (McNemar p=${tr.mcnemarPValue.toExponential(3)})`,
      );
      console.log(rerankAblation.markdown);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error(`reranking ablation skipped: ${reason}`);
      ablationSkips.push(buildAblationSkipRecord('rerank', err, sampled.length));
    }
  }

  // Written unconditionally, including as `[]`, so the artifact set has the same
  // shape on every run and "nothing was skipped" is not indistinguishable from
  // "this run predates skip recording".
  writeFileSync(ABLATION_SKIP_FILENAME, serializeAblationSkips(ablationSkips));

  // Persist the embedding cache so a later run (which uses the same haystack
  // turns) can restore it and skip the embedding provider. Done after every
  // report so a partial run still saves whatever it has already embedded.
  //
  // Through the shared rule rather than a bare `writeFileSync`, because "whatever
  // it has already embedded" may be nothing: a process that dies before it
  // restores reaches this line with an empty cache and once published that
  // emptiness to the Actions cache under a key fresher than every populated one.
  // `persistEmbeddingCache` refuses the write in that case and the sentence it
  // pairs with says which happened.
  console.log(
    describeEmbeddingCachePersist(
      // Resolved here rather than carried out of `main`, because this handler is reached when
      // main threw -- possibly before it built the embedding at all. The provenance is a pure
      // function of the environment, so it is still knowable, and a cache written without it
      // would be a cache no later run could attribute.
      persistEmbeddingCache(embeddingCachePath, resolveEmbeddingProvenance(process.env)),
      embeddingCachePath,
    ),
  );
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  const full = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : message;
  // The same summary `bench/run-ablation.ts` writes, built by the same function, so the two entry points
  // cannot disagree about what a failed pass leaves behind. Until this line, only the ablation entry point
  // carried the census and the latch: a dispatch of THIS one that died on an exhausted embedding account
  // would have left a stack trace and no way to tell a 402 from a 429 from a wire fault -- which is exactly
  // what run `44354315890` cost, one entry point over.
  //
  // `progress: null` rather than `undefined`, because this entry point drives ten ablations in sequence
  // without a progress callback: "no question was started" is not a statement it can make, and the summary
  // has a line for the honest one.
  const summary = describeFailure({
    progress: null,
    error: err,
    latch: embeddingQuotaReading(),
    pacing: adaptivePacerReading(),
    llmLatch: llmQuotaLatchReading(),
  });
  // Emit a GitHub Actions error annotation (single line) so the failure reason
  // is visible through the check-runs API even when the raw log stream is
  // unavailable. Workflow-command special characters are percent-escaped.
  const annotation = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.error(`::error::${annotation}`);
  console.error(summary);
  console.error(full);
  try {
    writeFileSync('benchmark-error.log', `${summary}\n${full}\n`);
  } catch {
    // Ignore write errors; the console output is the primary diagnostic.
  }
  // Preserve whatever embeddings were computed before the failure so the next
  // run can resume without re-billing for them.
  try {
    const cachePath = process.env['EMBEDDING_CACHE_PATH'];
    if (cachePath) {
      console.error(
        describeEmbeddingCachePersist(
          persistEmbeddingCache(cachePath, resolveEmbeddingProvenance(process.env)),
          cachePath,
        ),
      );
    }
  } catch {
    // Persisting the cache is best-effort; never mask the original error.
  }
  process.exit(1);
});
