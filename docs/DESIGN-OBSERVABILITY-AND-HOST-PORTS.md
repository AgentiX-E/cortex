# Design: observability, host hooks and experience-provider ports

**Round**: R226 (design freeze; no code change, CNY 0)
**Date**: 2026-12-30
**Author**: Lambertyan
**Chinese design and roadmap**: `AgentiX-E/cortex-docs/docs/DESIGN-OBSERVABILITY-HOOKS-MICROGLIA.md`
**Audited snapshots**: `AgentiX-E/cortex` @ `a0a9cd9c`, `AgentiX-E/microglia` @ `edf3438` (read-only)

> **Abstract.** Cortex should emit OpenTelemetry-aligned spans, metrics and logs, including LLM calls
> and validation failures, with host-supplied dimensions for filtering and aggregation. It should do
> so through a zero-dependency structural contract (`@agentix-e/cortex-core/observability`) plus an
> optional adapter package (`@agentix-e/cortex-otel`) rather than hard-depending on
> `@opentelemetry/api`. It should expose observation callbacks at named pipeline stages, while keeping
> decision-bearing extension as explicit ports rather than a generic middleware chain. Finally, cortex
> and microglia can be integrated on the host side with zero imports between the repositories: cortex
> adds a generic `ContextAugmenter` port for bounded, attributed context and emits telemetry; the host
> owns the bridge and feeds microglia's existing structural `CortexStorage` / `CortexJournal` seam.

---

## 1. Answers in one table

| Question | Answer | Shape |
| --- | --- | --- |
| Should cortex provide standard OTEL metrics/traces/logs (LLM calls, validation failures), and host custom tags/dimensions? | **Yes for signals; no for owning an SDK/exporter.** Custom dimensions are first-class. | Zero-dependency contract in `@agentix-e/cortex-core/observability`; optional `@agentix-e/cortex-otel` package; dimensions in three scopes with an allowlist for metric cardinality. |
| Should cortex provide callback hooks at pipeline nodes? | **Yes for read-only, synchronous, fail-open observation callbacks; no generic mutating middleware.** | One contract, three signals; **stages are named spans**. Hosts implement `CortexTelemetrySink` or `createCortexTelemetry({ onSpan, onMetric, onLog })`. |
| Should cortex integrate microglia on the host side without coupling? | **Yes, asymmetrically.** | Microglia already uses cortex as storage through structural contracts; cortex adds a generic `ContextAugmenter` port. The host bridges `mg.recall()` into the augmenter and feeds `run.outcome/rate/edit/...` with its own content. |

---

## 2. Scope and non-goals

**In scope**

- A structural telemetry contract (spans, metrics, logs), a frozen catalog of names and units, host
  dimensions, context propagation, privacy rules and fail-open semantics.
- Instrumentation in orchestration layers (`cortex-memory`, `cortex-ai`, `cortex-io`) and an optional
  OpenTelemetry adapter package.
- A typed set of pipeline stage spans that doubles as the host callback surface.
- A generic `ContextAugmenter` port and a documented host-side microglia bridge contract.

**Out of scope**

- Exporters, backends, background timers, sampling, or a counter aggregator inside cortex.
- A generic before/after middleware chain that can rewrite pipeline state.
- Any runtime import of microglia in any cortex package, or vice versa.
- A published bridge package (extraction criteria are stated in §5.6).
- Any claim that telemetry raises accuracy; any accuracy claim needs a preregistered paired run.

---

## 3. Observability contract

### 3.1 Dependency decision

| Option | Verdict | Reason |
| --- | --- | --- |
| Hard dependency on `@opentelemetry/api` in `cortex-core` | Rejected | Violates the zero-dependency portable core and the entry/bundle guards. |
| JSON log lines only | Rejected | No context propagation, no metric semantics; hosts still re-parse. |
| Structural contract + optional `@agentix-e/cortex-otel` | **Adopted** | Keeps core portable, lets OTEL mapping version independently, does not force the dependency on non-OTEL hosts. |

The contract lives in a new subpath `@agentix-e/cortex-core/observability` so the root entry and the
`./isolation` and `./ontology` closures keep their current budgets.

### 3.2 Core types (sketch)

```ts
export type TelemetryValue = string | number | boolean;
export type CortexAttributes = Readonly<Record<string, TelemetryValue>>;

export type TraceContext = {
  readonly traceId: string; // 32 hex, W3C-compatible
  readonly spanId: string;  // 16 hex
  readonly traceFlags?: number;
  readonly traceState?: string;
};

export type SpanInfo = {
  readonly name: string;
  readonly kind?: 'internal' | 'server' | 'client' | 'producer' | 'consumer';
  readonly parent?: TraceContext;
  readonly attributes?: CortexAttributes;
};

export interface CortexSpan {
  readonly context: TraceContext;
  setAttribute(key: string, value: TelemetryValue): void;
  addEvent(name: string, attributes?: CortexAttributes): void;
  setStatus(status: 'ok' | 'error', reason?: string): void;
  end(): void;
}

export type MetricRecord = {
  readonly name: string;
  readonly instrument: 'counter' | 'histogram' | 'gauge';
  readonly value: number;
  readonly unit: string;
  readonly attributes: CortexAttributes;
};

export type LogRecord = {
  readonly severity: 'info' | 'warn' | 'error';
  readonly body: string;
  readonly attributes: CortexAttributes;
};

export interface CortexTelemetry {
  startSpan(info: SpanInfo): CortexSpan;
  recordMetric(record: MetricRecord): void;
  recordLog(record: LogRecord): void;
}

export type SpanRecord = {
  readonly name: string;
  readonly kind: string;
  readonly context: TraceContext;
  readonly parentSpanId?: string;
  readonly startAt: number;
  readonly endAt: number;
  readonly status: 'ok' | 'error' | 'unset';
  readonly statusReason?: string;
  readonly attributes: CortexAttributes;
  readonly events: readonly { readonly name: string; readonly at: number; readonly attributes: CortexAttributes }[];
};

export interface CortexTelemetrySink {
  readonly span?: (span: SpanRecord) => void;
  readonly metric?: (record: MetricRecord) => void;
  readonly log?: (record: LogRecord) => void;
}

export type TelemetryScope = {
  readonly parent?: TraceContext;
  readonly attributes?: CortexAttributes;
};

export const NOOP_TELEMETRY: CortexTelemetry;

export function createCortexTelemetry(options: {
  readonly sink: CortexTelemetrySink;
  readonly resource?: CortexAttributes;
  readonly attributes?: CortexAttributes;
  readonly metricKeys?: readonly string[];
  readonly clock?: () => number;
  readonly onError?: (error: unknown, signal: 'span' | 'metric' | 'log') => void;
}): CortexTelemetry;
```

**Rules**

1. A span is delivered to the sink as one completed `SpanRecord`; the OTEL adapter reconstructs it
   with `tracer.startSpan(name, { startTime })` and `end(endTime)`.
2. Parent context is explicit. `AsyncLocalStorage` is not used: packages must stay portable, and one
   `CortexMemory` instance can serve concurrent requests with different tenants.
3. Telemetry is **fail-open**: sink errors are caught, optionally reported through `onError`, and never
   change a result. Attributes and events are frozen copies.
4. Time comes from an injected `clock`; instrumentation never reads `Date.now()`.
5. There is no sampling inside cortex; sampling and export belong to the host SDK/sink.
6. `NOOP_TELEMETRY` is a shared singleton and allocates nothing; with telemetry unset, outputs
   (answers, prompts, digests, readings) are byte-identical to the pre-change behaviour.

### 3.3 Signal catalog (P0/P1)

**Spans**

| Span | Package | Key attributes |
| --- | --- | --- |
| `cortex.memory.retrieve` | memory | `route`, `candidate.count`, `admitted.count`, `delivered.count`, `refusal` |
| `cortex.memory.retrieve.filter` / `.rerank` | memory | candidate in/out counts, rerank kind |
| `cortex.memory.answer` | memory | `route`, `status`, `reason`, `prompt.chars`, `prompt.digest`, `citation.count`, `reply.kind` |
| `cortex.memory.prompt.build` | memory | `prompt.chars`, `evidence.count`, `stable.chars`, `augment.providers` |
| `cortex.memory.remember` / `.admit` / `.write.gate` | memory | appended/duplicates, admitted/rejected, decision/value/threshold |
| `cortex.memory.consolidate` / `.disclosure` | memory | in/out/removed/merged; action/found/clean |
| `cortex.context.augment` | memory | `provider`, `outcome`, `chars`, `digest` |
| `cortex.shacl.validate` | memory | `shapes`, `data`, `violations`, `conforms` |
| `cortex.llm.complete` / `.complete_structured` | ai | `gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.*`, `cortex.outcome` |
| `cortex.embedding.embed` | ai | model, count, dimensions, cache hit, outcome |
| `cortex.rerank.score` | ai | kind, candidate count, outcome |
| `cortex.ingest.source` + `probe` / `decode` / `anchor` / `profile` | io | `format.id`, `chunks`, `refusals` |

**Metrics**

| Metric | Instrument / unit | Labels (besides host dimensions) |
| --- | --- | --- |
| `cortex.llm.calls` | counter `{call}` | model, operation, outcome |
| `cortex.llm.tokens` | counter `{token}` | model, token type (input/output/cache_read), operation |
| `cortex.llm.duration` | histogram `ms` | model, operation |
| `cortex.llm.retries` | counter `{attempt}` | reason, status |
| `cortex.embedding.calls` | counter `{call}` | model, outcome |
| `cortex.validation.failures` | counter `{failure}` | **surface**, **reason** |
| `cortex.retrieval.items` / `cortex.retrieval.duration` | histogram `{item}` / `ms` | phase, route |
| `cortex.abstentions` | counter `{abstention}` | closed reason (6 values) |
| `cortex.memory.writes` | counter `{item}` | decision, reason |
| `cortex.citations` | counter `{citation}` | verdict |
| `cortex.context.augment.calls` / `.chars` | counter / histogram | provider, outcome |
| `cortex.ingestion.refusals` / `.chunks` | counter | format, closed io refusal reason |

**Validation surfaces** (closed): `shacl`, `shapes`, `ontology`, `compilation`, `extraction`,
`learning`, `certificate`, `reply`, `citation`, `scope`. The `reason` label reuses each surface's
existing closed vocabulary; no synonyms are invented for telemetry. A surface that today only has
free-form text gets a closed code before it gets a metric label.

**Logs** (fixed short bodies, no content): validation failures, scope refusals, abstentions, quota
exhaustion, retry exhaustion, declined citations, augmenter refusals/errors/timeouts.

### 3.4 Host dimensions / tags

| Scope | Supplied at | Applies to | Example |
| --- | --- | --- | --- |
| `resource` | `createCortexTelemetry` | every signal | `service.name`, `deployment.environment`, `tenant.id` |
| `attributes` (instance defaults) | `createCortexTelemetry` | every signal | `app.version`, `app.name` |
| `TelemetryScope.attributes` | per operation (`retrieve`, `answerEnvelope`, `remember`, `ingest`, ...) | that operation and all child signals | `app.request.id`, `app.task.id`, `app.experiment.arm` |
| Built-in attributes | instrumentation | one signal | `cortex.validation.surface`, `gen_ai.request.model` |

Rules:

1. **Reserved prefixes**: `cortex.`, `gen_ai.`, `error.`, `otel.`. Host bags drop these keys; built-ins
   win, so a host cannot spoof a semantic label.
2. **Scalar values only** (string, finite number, boolean). Objects, arrays, `null`, `undefined`, `NaN`
   and infinities are dropped.
3. **Limits**: keys match `^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$`; string values ≤ 256 chars; at most 64 host
   keys per bag. Over-limit values are dropped, not truncated.
4. **Strict at construction, lenient per call**: invalid `resource` / `attributes` / `metricKeys` throw
   a named `CortexTelemetryConfigError`; invalid per-call attributes are sanitized without throwing
   (telemetry must never break a request).
5. **Metric allowlist**: `metricKeys` restricts host dimensions on metric records (built-in labels
   always stay); span/log keep all host dimensions. Without it, all host dimensions are attached; the
   docs recommend putting high-cardinality keys such as request ids only on spans/logs.
6. **Merge order**: `resource` → instance `attributes` → per-call attributes → built-ins.
7. **No content**: cortex never puts prompts, answers, evidence or memory text into any signal. It
   also does not claim PII detection; hosts are expected to pass hashed user identifiers.

### 3.5 OpenTelemetry mapping (`@agentix-e/cortex-otel`)

- Spans map to `tracer.startSpan` / `setAttribute` / `addEvent` / `setStatus` / `end`; parent context
  is injected with `trace.setSpanContext`.
- Metrics map to cached `Counter` / `Histogram` / `Gauge` instruments on a `Meter`.
- Logs map to `Logger.emit` when available; otherwise they degrade to span events or an `onLog`
  callback. The adapter documents its capability matrix.
- Error status carries `error.type` (class name or closed code) and **no message**, so content cannot
  leak through an error string.
- The package declares `@opentelemetry/api` as an optional peer and depends on no other package
  besides `@agentix-e/cortex-core` (type-only).

### 3.6 Compatibility with the current host contract

`docs/HOST-INTEGRATION-CONTRACT.md` §3 states that the product emits readings, not telemetry, and
ships no exporter or counter aggregator. This design preserves the default: with no `telemetry`
configured, behaviour is unchanged (pure readings, no timers, no exporter). The new sink is optional
and every signal is derived from the same readings, so there is no second definition of what counts
as a refusal. `cortex-io`'s existing `TelemetrySink` stays supported; `IngestionPorts.observer?` is
added alongside it and the legacy events are adapted into spans/metrics.

---

## 4. Pipeline callbacks

### 4.1 Two extension surfaces, kept separate

| Surface | Purpose | Contract | May change decisions? |
| --- | --- | --- | --- |
| Observation callback (new) | Deliver stage start/end/error/readings | `CortexTelemetry`; stages are named spans | **No**; read-only, synchronous, fail-open |
| Decision port (existing) | Replace a pure decision or data source | `valueFunction`, `confidenceFor`, `policy`, `GateOptions`, `QueryPort`, `Decoder`, `SourceConnector`, reranker, `LLM`, `EmbeddingModel` | Yes, inside the port's own semantics |

A generic `beforeStage` / `afterStage` middleware chain is explicitly rejected: it would make the same
input produce irreproducible answers and would blur where a decision was made.

### 4.2 Callback semantics

- The host implements a sink (or passes callbacks to `createCortexTelemetry`); it does not subclass
  cortex internals.
- Callbacks are synchronous and must return immediately; asynchronous buffering belongs to the host
  sink, matching OTEL `SpanProcessor` behaviour.
- Multiple destinations are composed inside the host sink. There is no process-global telemetry
  setter: telemetry is per instance/call, avoiding global state and cross-request contamination.
- Exceptions are isolated and reported to the optional `onError`; the product result is unaffected.
- Sink payloads are frozen copies, not internal references.

### 4.3 Instrumented nodes

Orchestration layers emit: retrieval and its filter/rerank stages, answer, prompt build, remember,
admit, write gate, consolidate, disclosure, context augmentation, SHACL validation, LLM calls
(complete and structured), embeddings, rerank, retry events, and ingestion (source, probe, decode,
anchor, profile). Pure kernels in `cortex-core` are not instrumented directly; the callers record
their outcomes. `cortex-storage` is not instrumented by default (host storage instrumentation covers
it better and avoids high-cardinality spans).

### 4.4 Acceptance criteria for callbacks

1. Without telemetry, every output field and digest is byte-identical to the current behaviour.
2. With a throwing sink, the product returns the same answers/refusals and `onError` is invoked.
3. Concurrent calls on one `CortexMemory` with different `TelemetryScope.attributes` never mix
   dimensions.
4. No signal contains sentinel prompt/answer/evidence text.
5. `metricKeys` keeps high-cardinality host keys out of metric attributes.

---

## 5. Microglia integration without coupling

### 5.1 What already exists

Microglia's SDK carries a structural copy of cortex's storage and memory shapes
(`memory/cortex-contract.ts`), a `CortexJournal` that stores its journal tables in cortex storage and
gates knowledge on the `memories` row's `value >= 0.5`, and `scripts/cortex-conformance.mjs` (run by
`.github/workflows/cortex.yml`) that clones and builds cortex, compares the projected
`MemoryValue` field by field and runs the journal over a real `SqliteStorage`. Production source in
microglia has zero runtime imports of cortex. This is the proven pattern for zero coupling.

Note: microglia's older gap table (TECH-DESIGN §8.3, read 2026-12-13) says cortex lacks feedback
types, credit assignment and calibration. Current cortex exports `feedback/ingest.ts`,
`credit/eligibility.ts` and `value/calibration.ts`. The remaining difference is product surface
(capture hooks, 23 runtime gates, flywheel orchestration, control plane / AG-UI), not a kernel gap.

### 5.2 Three directions

| Direction | Status | Decision |
| --- | --- | --- |
| Microglia → cortex (cortex as storage/memory layer) | Exists in microglia | Keep; cortex only keeps `Storage` / `MemoryValue` / `Fact` shapes stable |
| Cortex telemetry → microglia | New | Host bridge: host uses its own content and correlation ids to call `run.outcome/rate/edit/...`; cortex never sends content |
| Microglia packs → cortex prompt | New | Generic `ContextAugmenter` port; no microglia types in cortex |

### 5.3 The `ContextAugmenter` port

```ts
export type AugmentRequest = {
  readonly question: string;
  readonly route: TurnCapRoute;
  readonly scope?: QaScope;
  readonly budgetChars: number;
  readonly telemetry?: TelemetryScope;
  readonly signal?: AbortSignal;
};

export type Augmentation = {
  readonly provider: string;       // stable lowercase id, e.g. 'microglia'
  readonly text: string;
  readonly digest: string;         // recomputed and verified by cortex
  readonly placement: 'stable';
  readonly version?: string;
};

export interface ContextAugmenter {
  readonly id: string;
  readonly timeoutMs?: number;
  augment(request: AugmentRequest): Promise<Augmentation | undefined> | Augmentation | undefined;
}
```

Invariants:

1. Optional: with no augmenters configured, prompts and digests are byte-identical.
2. `budgetChars` is computed from the prompt's remaining room; over-budget output is refused
   (`augment-over-budget`), never truncated.
3. Errors, bad shapes, digest mismatch and timeout are isolated and recorded; the answer proceeds.
4. The augmented block is a stable prefix outside the evidence region. Citations still index corpus
   evidence only; `AnswerEnvelope` may carry `augmentations` metadata (provider, digest, chars,
   version) and never the text.
5. The augmenter runs after retrieval/admission/rerank and cannot add, remove or reorder candidates.
6. `AugmentRequest` carries the question, route, scope, budget and correlation, **not** cortex
   evidence or stored memory text; microglia's `recall` needs only `{ task, text: question, scope }`.

### 5.4 Host bridge sketch (host-owned code)

```ts
const mg = await openMicroglia({ app, namespace, store: mgStore });
const augmenter = {
  id: 'microglia',
  timeoutMs: 250,
  async augment(req) {
    const pack = await mg.recall({ task: taskType, text: req.question, scope: req.scope });
    if (!pack.rendered) return undefined;
    return { provider: 'microglia', text: pack.rendered, digest: digestOf(pack.rendered), placement: 'stable' as const };
  },
};

const memory = new CortexMemory({ /* llm/storage/gate */, contextAugmenters: [augmenter], telemetry });

const task = mg.openTask({ taskId: requestId, taskType });
const envelope = await memory.answerEnvelope(question, {
  telemetry: { parent: trace, attributes: { 'app.request.id': requestId, 'app.task.type': taskType } },
});
const run = task.begin({ attempt: 1, input: { question }, pack });
await run.complete({ answer: envelope.answer });
if (!envelope.ok) await run.outcome(false, envelope.reason);
await task.complete({ status: 'accepted' });
await mg.distill();
```

The host owns the content (`question`, `answer`, edits) and passes it to microglia directly. Cortex
telemetry carries counts, digests, closed reasons and host dimensions; it never carries content.
Microglia's timing guidance (recall after a non-terminal failure, before the repair turn; an empty
rendered pack leaves the prompt unchanged) is respected by calling the augmenter only in that flow.

### 5.5 Quantitative evidence and limits

`microglia/eval/results/history/cortex-gain-r428.json` reads a LongMemEval-S notes harness (transcript
withheld, base 77.20%) where microglia's pack raised 500 questions from 77.20% to 80.20% (+3.0pp,
21/6, p=0.0059, 95% CI [1.00, 4.25]pp). This is **not** cortex's official `S1` 94.55% setting (public
prompt, official judge, 500×4). Microglia's R485 family-corrected permutation test gives p=0.10725
(not family-significant), and R485/R486 preregistered a same-harness two-arm confirmation at CNY 5.32
expected / CNY 5.86 ceiling. Therefore this design makes no accuracy claim: the bridge is an enabler,
and any S1/MR gain must come from a preregistered paired run.

### 5.6 Coupling rules and bridge package

- No cortex package imports, names or types microglia; microglia keeps zero cortex runtime imports.
- Cross-system conformance stays owned by microglia's existing `cortex` workflow; cortex contributes
  contract docs and fixtures, not a copy of microglia code.
- No bridge package is published now. Extraction requires at least one of: two independent hosts
  duplicating >200 lines of bridge code; a cross-repo compatibility matrix requirement; or the bridge
  becoming a compliance/audit object. If extracted, it must be a separate package/repo with optional
  peers on both sides, never a dependency of either core.

---

## 6. Package layout and public API changes

```text
packages/cortex-core/src/observability/
  contract.ts  catalog.ts  dimensions.ts  telemetry.ts  index.ts
packages/cortex-core/src/interfaces/llm.ts   # CompleteOptions.onUsage?, CompletionUsage
packages/cortex-ai/src/observe.ts            # observeLLM / observeEmbedding / observeRerank
packages/cortex-ai/src/llm/openai-compatible.ts  # calls opts.onUsage
packages/cortex-io/src/ingestion/observe.ts  # legacy TelemetrySink adapter
packages/cortex-memory/src/observe.ts        # validation/abstention/retrieval/write emitters
packages/cortex-memory/src/augment.ts        # ContextAugmenter port
packages/cortex-memory/src/{memory,envelope,types,prompt}.ts  # options + stableBlock
packages/cortex-otel/                        # optional package, peer @opentelemetry/api
packages/cortex-playground/src/telemetry-{buffer,view}.ts    # no-script /observability page
```

Backward compatibility:

- New subpath export; core root unchanged.
- Optional fields only: `CompleteOptions.onUsage?`, `CortexMemoryOptions.telemetry?`,
  `contextAugmenters?`, `RetrievalOptions.telemetry?`, `AnswerEnvelopeOptions.telemetry?`,
  `PromptOptions.stableBlock?`, `AnswerEnvelope.augmentations?` (omitted when empty).
- `observeUsage` keeps its replacement semantics for existing eval consumers; `observeLLM` uses
  per-call `onUsage` and does not install a global observer.
- `cortex-io` keeps `telemetry?: TelemetrySink`; `observer?: CortexTelemetry` is additive.

Guards: new modules must reach 100/100/100/100 coverage; `entry-guard` / `bundle-guard` budgets are
re-derived from clean-build measurements, never silently loosened; adding the 8th package requires
updating release-candidate evidence, publish metadata, export census and README package tables in the
same round.

---

## 7. Roadmap after this design round

| Round | Deliverable | Depends on | Parallel with | Effort | Cost |
| --- | --- | --- | --- | --- | --- |
| R226 | This design + Chinese design/roadmap + microglia audit (done) | — | — | 0.5 d | CNY 0 |
| R227 | Observability contract, catalog, dimensions, `createCortexTelemetry`, subpath export | R226 | docs | 1.0 d | CNY 0 |
| R228 | `CompleteOptions.onUsage`, `cortex-ai` decorators, retry metrics | R227 | R231, R232 | 1.0 d | CNY 0 |
| R229 | Memory read/answer instrumentation + unified validation-failure emitter | R228 | R231, R232 | 1.5 d | CNY 0 |
| R230 | Memory write/admit/consolidate/disclosure instrumentation + closed reasons | R229 | R233 | 1.5 d | CNY 0 |
| R231 | `cortex-io` unified observer + legacy sink adapter | R227 | R228-R232 | 1.0 d | CNY 0 |
| R232 | `@agentix-e/cortex-otel` package + real OTEL API/SDK in-memory exporter tests | R227 | R228-R231 | 1.5 d | CNY 0 |
| R233 | Playground bounded sink + no-script `/observability` page | R229 | R230 | 1.0 d | CNY 0 |
| R234 | `ContextAugmenter` port + host bridge contract docs | R229/R230 | — | 1.5 d | CNY 0 |
| R235 | Full gates, clean-build release evidence, manual examples, dual-repo docs/CI | all | — | 0.5 d | CNY 0 |
| P-S1 | Microglia preregistered LongMemEval confirmation (microglia repo) | none | all | ≤0.5 d + CI | CNY 5.3237 expected / 5.8561 ceiling |
| P-S2 | Optional host-level cortex + microglia augmenter paired run (500×4) | R234 | — | 1.5 d | est. CNY 20-30 / ceiling 35 |

**Serial effort**: 10.5 working days. **Parallel wall-clock**: 7.0 days ideal (7.5-8.0 days including
baseline/evidence merge serialization). **Engineering cost**: CNY 0. **Maximum foreseeable paid
spend**: CNY 40.86 (5.86 + 35); cumulative upper bound CNY 1130.97, current cumulative CNY
1090.109243. No npm package is published.

Parallelizable: R228/R231/R232 after R227; R230/R233 after R229; P-S1 any time (different repo).
Serialization points: contract first (R227), `cortex-ai` before memory read (R228→R229), read before
write (R229→R230), R234 after R230, R235 last, and single-writer shared files
(`tools/export-census-baseline.json`, `evidence/release-candidate-0.1.0.json`, lockfile, tracking
report) merged in round order by one integrator.

**Stop/cut rules** (do not lower quality): if `@agentix-e/cortex-otel` proves too costly to the release
evidence in R232, ship the contract + a documented reference adapter and defer the package; if the
playground page (R233) blocks the critical path, defer it. The P0 contract, memory/ai/io
instrumentation and the `ContextAugmenter` port are not cut. If P-S1 fails its preregistered rule,
skip P-S2 and make no accuracy claim.

---

## Implementation status (round 227)

Round 227 landed the contract and most instrumentation in parallel, at CNY 0 and with no npm
package published:

- **R227 done** — `packages/cortex-core/src/observability/` (`contract.ts`, `catalog.ts` with 21 spans / 15
  metrics / 10 validation surfaces, `dimensions.ts`, `telemetry.ts`, `index.ts`), `./observability`
  export, 41 tests at 100/100/100/100, bundle baseline written (2,973 B gzip).
- **R228 done** — `CompleteOptions.onUsage` + `CompletionUsage`; `cortex-ai/src/observe.ts`
  (`observeLLM`/`observeEmbedding`/`observeRerank`); `OpenAICompatibleLLM` forwards usage at the
  `recordUsage` site with `priced: false` when no usage block exists; 15 tests, 100/100/100/100;
  root closure 13→14 files in `CONSUMERS.md`.
- **R229 done (read path)** — `cortex-memory/src/observe.ts`, `retrieve` span + funnel + scope
  validation, `answerEnvelope` outer span with envelope-level abstention/reply/citation signals;
  scope refusal counted once.
- **R230 partial** — unified validation exit for the read path and option/envelope type extension;
  write/consolidate/disclosure spans not yet wired.
- **R231 done** — `IngestionPorts.observer?: CortexTelemetry` beside the legacy sink; refusal
  counter by closed reason; root/probe/decode/anchor/profile spans; 8 new tests at 100%.
- **R232 done** — `@agentix-e/cortex-otel`, the eighth release unit (optional peer
  `@opentelemetry/api`), mapping onto tracer/meter/logger with explicit parent context, dimension
  sanitisation, `metricKeys` projection, `onLog` branch and fail-open guards; 12 tests against the
  real SDK with in-memory exporters; README, publish metadata, install-smoke and release-candidate
  lists updated.
- **R233 not started** — playground `/observability` page deferred under the design's stop rule.
- **R234 done (code/tests)** — `cortex-memory/src/augment.ts` and `#consult`-time stable block:
  budget from the route room minus the assembled prompt, refusal (never truncation) on over-budget,
  digest recomputation, timeout via `setTimeout` + `AbortController`, failure isolation, metadata-only
  `AnswerEnvelope.augmentations`, promptDigest coverage; 100/100/100/100.

Deviations recorded: budget uses `#promptCharsFor(route) ?? DEFAULT_MAX_PROMPT_CHARS`; the block is
prepended at the single `#consult` choke point instead of threading `PromptOptions.stableBlock`
through every builder; per-question augmentation state on the instance matches the class's existing
per-question fields (no `AsyncLocalStorage`).

Gates: 12,924 tests / 708 files across eight packages; coverage gate 527 files × 4 dimensions,
31 exempt, 0 ratcheted; export census 3,865 / 2,299 with caller / 1,566 orphans / 35 groups; manual
check 12 pages / 114 examples / 95 of 95 options demonstrated; publish metadata 8 packages × 13
rules 0 red; install-smoke 8 packages / 1,698 files / 6,752 KiB; release candidate matches
(8 packages, 31 gates, publishable). Cumulative cost unchanged at CNY 1090.109243.
