# Why Cortex imports CodeGraph and agent behaviour traces: meaning, necessity, contract, and boundaries

This is the English counterpart of `cortex-docs/docs/ANALYSIS-CODEGRAPH-AND-AGENT-TRACES.md`,
written as external design documentation for `AgentiX-E/cortex`. It answers the question
"why should the ingestion layer support importing CodeGraph and behaviour traces, and what do
they actually mean?" and defines the neutral contracts the two input formats use.
As of round 192 both formats are **implemented** as the 28th and 29th built-in decoders
(`codegraph`, `agent-trace`); the 24-item input template has 12 implemented items and 12 remaining.
Round 193 adds the next two built-in decoders, `shacl` and `skos` (30th and 31st; template 14/24).

## 1. Short answer

- **CodeGraph** is the **static structural memory of the code world**: a directed property
  graph whose nodes are code entities (file, module, class, function, variable, …) and whose
  edges are code relations (contains, imports, calls, extends, implements, references,
  route-handles, …). Every node and edge carries a source location. Importing it lets Cortex
  answer multi-hop, exact-closure questions such as "what breaks if I change X", "who calls
  X", "how does A reach B" — questions that flat chunks plus embeddings cannot answer
  reliably.
- **Agent behaviour trace** is the **dynamic experiential memory of the agent itself**: for
  one run, the span tree that records the request, plan, model calls, tool invocations,
  retrievals, and outcome with timing, causality, status, and cost — a structured episode of
  goal, action, observation, result, and price. Importing it lets Cortex answer episodic and
  procedural questions ("what did we try last time", "which step failed and why", "which tool
  usage worked") and grounds reflection, evaluation attribution, and skill extraction.
- Both are **derived knowledge**, not ordinary text syntax formats. Their value is not in the
  characters but in the entity/relation/time structure. Importing them is therefore not "one
  more text decoder": it attaches structured facts produced by external analysers and
  runtimes to the memory layer, with verifiable source locations and provenance.

## 2. Context: what the existing 29 input formats are

As of round 192, `cortex-io` ships 29 built-in input formats, almost all of them **carrier
syntaxes** describing how information is written as characters: general documents and data
(CSV, TSV, JSON, YAML, TOML, XML, INI, ENV, Markdown, HTML, logs, SQL DDL, …), graph and
ontology formats (`turtle`, `ntriples`, `nquads`, `trig`, `rdfxml`, `jsonld`, `rdfa`, `obo`,
plus the two OWL 2 syntaxes `owl-functional` and `owl-xml` added in round 191), the four
SPARQL result formats (`srx`, `srj`, `sparql-csv`, `sparql-tsv`), and the two derived inputs
`codegraph` and `agent-trace` added in round 192. They all decode into the same
`NormalisedChunk` contract with a code-point `span`, satisfy `text === span`, and refuse with
the closed `Refusal` vocabulary. They answer "**what does the document say**".

The last two items of the 24-item template — CodeGraph and behaviour (plan) traces — have no
W3C standard behind them. They are **exchange shapes of tool products**: one is the output of
a static analyser, the other is the output of a runtime or evaluation harness. They answer
"**how is the code connected**" and "**how did the process go**". Round 192 landed both behind
the contracts defined here; §7 records what shipped.

## 3. CodeGraph: meaning, origin, why import it

### 3.1 Meaning (data model)

A neutral code-graph model is a directed attributed graph with source locations:

- **Nodes** name code entities: files, directories/modules, packages, classes/interfaces/enums,
  functions/methods, variables/fields, type aliases, sometimes routes and tests. Each node has
  a stable identity (qualified name + kind + repository), a location (file path plus
  line/column range, or a character range), a language, optional signature/docstring, and the
  snapshot it belongs to (repository + revision).
- **Edges** assert code relations (`contains`/`defines`, `imports`, `calls`, `extends`/
  `implements`, `references`, `instantiates`, `returns`, `route-handles`, …). Each edge has
  source and target nodes, the **call-site/reference location**, and a resolution kind with
  confidence: exact (type-system / language-server resolution) versus heuristic (name
  matching, cross-language bridging). The resolution kind matters for trust.

### 3.2 How it is produced

Mainstream CodeGraph tools follow the same pipeline: parse source with tree-sitter (or an LSP
index) into ASTs and extract symbols and edges per language; resolve references (import
bindings, method resolution, framework routing, cross-language bridges); store the graph in
local SQLite with FTS5 (e.g. `Cleboost/codegraph-rs`, `colbymchenry/codegraph`) or a
graph/document store (e.g. `Jakedismo/codegraph-rust` on SurrealDB, `codegraph-ai/CodeGraph`
in RocksDB with 38 languages and 42 MCP tools); serve it to coding agents over MCP as
`codegraph_search`, `codegraph_callers`, `codegraph_callees`, `codegraph_impact`,
`codegraph_trace`/`explore`, `codegraph_affected`, `codegraph_status`, with a file watcher
for incremental sync.

The pitch is not "faster grep" but **fewer tool round-trips**: vendors report roughly 16%
lower cost, 58% fewer tool calls, and 47% lower token use — all reductions in **context
acquisition cost**. The same shape exists beyond one product: SCIP, language-server indexes,
ctags, Sourcegraph. It is a class of queryable code-structure graphs, not a vendor format.

### 3.3 Why Cortex needs to import it

1. **Multi-hop relations cannot be approximated by vector search.** "What does changing X
   affect" is a reverse-reachability set; "how does A reach B" is a graph path; "which tests
   are affected" is reachability filtering. Flattened chunks plus BM25/embeddings only match
   similar words by accident and cannot guarantee closure. Cortex has entity/fact/ontology
   facilities, but not this most machine-checkable source of facts.
2. **Every assertion is verifiable and traceable.** Nodes and edges carry `file:line`;
   answers can cite a location a human can open. `cortex-io`'s `SourceRef`/span contract
   makes this natural — the difference between memory and guesswork.
3. **Incrementality and staleness.** Stable qualified name + kind + repository aligns the
   same symbol across snapshots; repository + revision is a version tag so a new snapshot
   supersedes older edges instead of silently mixing facts from two code versions.
4. **Native fit with the ontology/fact layer.** `cortex-core` already has entities,
   relations, and facts with valid/system time; code symbols and call/inheritance edges are
   unambiguous ontology instances that anchor mentions of symbols in documents, reviews, and
   bug reports to the same entity.
5. **Closing the loop with review and rule engines.** Static-analysis outputs (CFG, taint,
   rule engines, review bridges) are graphs too; importing a third-party CodeGraph avoids
   re-parsing and enables cross-checking (two parsers disagreeing about a call edge is
   itself a signal).
6. **Direct context-cost benefit for coding agents.** Persisting the graph in the memory
   layer replaces "search–read–search" round-trips with "query the imported graph", and
   captures what CodeGraph tools do not: which relation was consulted before which edit —
   experience must be held by the memory layer.

### 3.4 Import contract (vendor-neutral envelope)

- **Envelope fields**: `schemaVersion`, `generatedBy` (tool + version), `language`, `repo`,
  `revision`, `generatedAt`, `nodes[]`, `edges[]`.
- **Node → chunk**: one `symbol` chunk per node, span anchored to the declaration when the
  source file is available, or file-level when only the graph exists. Labels: `qualifiedName`,
  `kind`, `language`, `file`, `startLine`/`endLine`, optional `signature`/`doc`, and a stable
  `symbolId` for dedup and cross-snapshot alignment.
- **Edge → chunk**: one relation chunk (or `symbol` chunk with `edgeKind`) per edge. Labels:
  `source`, `target`, `kind`, `resolution` (`exact`/`heuristic`), optional `confidence` and
  `callSite` location.
- **Derived semantics are not materialised at import**: `callers`/`impact`/`trace` are graph
  traversals computed on demand with explicit depth/node limits; caches, if any, must be
  invalidatable.
- **Do not copy bodies**: when the same repository is also imported as files, graph nodes
  carry a `SourceRef` back to the file instead of duplicating function bodies; the value of
  graph import is symbols and relations.
- **Freshness**: `repo` + `revision` labels; a newer snapshot supersedes the older one; removed
  symbols/edges are marked stale rather than disappearing, so "not found" and "does not
  exist" stay distinguishable.
- **Refusals**: unknown `schemaVersion`, missing node/edge arrays, malformed JSON, conflicting
  sources → named `decode-failed` refusals (detail prefixed `codegraph:`). Unknown edge kinds
  keep the raw `kind` instead of being dropped silently — an unknown relation is still a
  fact.
- **Security boundary**: graphs may expose private repository structure. Import is a local /
  trusted-source action with no network requests; paths keep repository-relative form.

## 4. Agent behaviour trace: meaning, what it represents, why import it

### 4.1 Meaning (data model)

A run is recorded as a tree (or DAG) of spans, each an observable operation:

- root `invoke_agent` (`gen_ai.agent.name`/`gen_ai.agent.id`, `gen_ai.conversation.id`, …);
- children: model calls `chat` (`gen_ai.request.model`, `gen_ai.response.model`,
  `gen_ai.response.finish_reasons`, `gen_ai.usage.input_tokens`/`output_tokens`, temperature),
  tool execution `execute_tool` (`gen_ai.tool.name`, `gen_ai.tool.call.id`,
  `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`, `error.type`), `retrieval` (query,
  hits, scores), `embeddings`, sub-agents `invoke_agent`, `create_agent`, plus application
  spans for planning, human input, and memory reads/writes.
- each span carries `spanId`, `parentSpanId`, start/end times, status, attributes, and events
  (optional prompt/response content).

The standard anchor is the OpenTelemetry GenAI semantic conventions: `gen_ai.operation.name`
takes `chat`, `create_agent`, `embeddings`, `execute_tool`, `generate_content`,
`invoke_agent`, `text_completion`, with attributes such as `gen_ai.conversation.id`, token
usage, and tool arguments/results. Importantly, **OTel captures no prompt or response content
by default**, only metadata such as model names, token counts, and durations; content capture
is an explicit opt-in. Real-world sources are broader than OTel: LangSmith, Langfuse, OpenAI
Agents SDK traces, Claude Code session transcripts, SWE-agent trajectories, and the AG-UI
event stream the playground already supports (`packages/cortex-playground/src/agui.ts`).
Hence the import needs one envelope plus several source adapters.

### 4.2 What it represents: not a log, an episode

A log is text for debugging; a trace is a **structured episode for learning**: what the goal
was, which actions were taken, what was observed, what the outcome was, and what it cost.
Three things are possible only with traces:

1. **Failure attribution** — was it the model's choice, a tool error, a retrieval miss, or an
   exhausted retry/budget? The answer is in span status, `error.type`, `finish_reasons`,
   retrieval hits, and token spend, not in free text.
2. **Reflection and skill extraction** — successful traces compress into procedural memory
   ("for this kind of question, look up X before changing Y"); failures become an
   anti-pattern list ("never call Z on an empty set"). This is the raw material for
   episodic → procedural memory.
3. **Provenance for memory writes** — a memory card, a fact, or a learned preference should
   trace back to the interaction/span that produced it. Cortex already has provenance and
   erasure machinery; the trace is the original receipt and supports trace-granular deletion.

Traces also feed the evaluation and learning loop directly: ablations, reranker tuning, and
SOTA attribution need "how each run went" as context; cross-session continuity needs a
long-horizon locator (when, which task, what outcome) beyond a short session transcript.

### 4.3 Import contract

- **Entry formats**: OTLP JSON (`resourceSpans` / `scopeSpans` / `spans`) and flat span
  arrays / JSONL (LangSmith, Langfuse, custom exports), plus AG-UI event streams; adapters
  normalise into one envelope: `{ traceId, conversationId, agent, startedAt, outcome, spans[] }`.
- **Chunk mapping**: trace header → header/block chunk (`traceId`, `agent`, model, start/end,
  outcome, token totals, cost); each span → one step row chunk (ordinal, `parentSpanId`,
  `operation`, duration, status) with key fields as `cells` and semantic fields as labels;
  tool arguments/results and message content become **optional** event sub-chunks under a
  strict privacy policy.
- **Location anchoring**: spans anchor to the source JSON member / JSONL line so
  `text === span` holds.
- **Identity and idempotence**: `traceId:spanId` is the identity; a content digest makes
  re-import idempotent — importing the same trace twice must not duplicate memory.
- **Privacy defaults**: import **metadata** only by default (model, tokens, tool names,
  durations, status, error class), never prompt/response bodies (matching OTel's default);
  content requires an explicit switch and key/PII scrubbing before storage; the imported
  document records its content level (`metadata`/`content`) and supports trace/session-level
  erasure. Traces can contain API keys, user data, and unpublished code: this is a boundary
  that must exist before the feature, not a later patch.
- **Embedding policy**: do not feed raw LLM text into vector indexes; index the structure
  (tool names, error classes, cost, timing) first, and embed only optional summaries, so
  noise and sensitive text do not spread into the index.
- **Refusals**: missing `traceId`, non-monotonic times, non-object spans → named
  `decode-failed`; orphan spans (missing parent) are marked explicitly (or treated as roots)
  rather than dropped — trace integrity is itself information.

## 5. Why these two together

| Axis | CodeGraph | Agent behaviour trace |
|---|---|---|
| Memory type | semantic/structural (static world model) | episodic/procedural (dynamic experience) |
| Question answered | what exists, how it connects, what a change affects | what was tried, which step failed, what worked |
| Structure | property graph (nodes + edges + locations + confidence) | span tree/DAG (time + causality + status + cost) |
| Authority | third-party parsers (tree-sitter/LSP/SCIP); no official suite | OTel GenAI conventions (still evolving); no official suite |
| Staleness | source revision makes a snapshot stale | time, privacy erasure, summarisation/compression |
| Evidence | `file:line` a human can open | `traceId:spanId` replayable/auditable |

Together they close the loop: **the structural graph tells the agent what the world looks
like; the trace tells it what was done in that world and with what result.** At retrieval
time one locates impact and symbols, the other reuses experience and avoids repeated
mistakes; they also point at each other — a trace step cites a code symbol, and a symbol's
change history can be traced back to episodes.

Integration points:

- `cortex-io`: each is an input format (new adapter) behind the same SPI (`SourceRef`,
  `Span`, `Capability`, closed `Refusal`) and the same `NormalisedChunk` contract; the 24-item
  template moves from 11 implemented to 13.
- `cortex-core`: code nodes/edges map to entities and relations (`contains`, `calls`,
  `imports`); traces map to episodic memory and provenance.
- `cortex-playground`: the `/studio` upload form and `GET /api/formats` extend
  automatically; no scripts, strict CSP preserved.
- Review / rule engines: CodeGraph feeds rule-hit localisation, traces feed false/true
  positive feedback for rules.

## 6. Why these come later in the roadmap (honest assessment)

1. **No W3C-grade conformance suite.** OWL 2, RDF 1.1, JSON-LD, RDFa, and SPARQL results
   have official test suites used as external oracles in this repository; CodeGraph and
   traces have no equivalent and their fields differ per tool. We must first define the
   neutral envelope and adapt two or three mainstream exports, with acceptance changed to:
   golden fixtures generated by the real third-party tool/framework, structural isomorphism
   read-back (the same idea as comparing OWL output against OWL API's RDF/XML), 100×4 per
   file, and no mocks.
2. **Derived knowledge needs an upstream producer.** They carry no complete semantics without
   a tool generating the graph or trace, whereas document and ontology formats decode
   directly from source text.
3. **Larger privacy and security surface.** Graphs may expose private repository structure;
   traces may contain keys and user data. The boundary "metadata by default, explicit content
   opt-in, erasable" must exist first.
4. Hence the order: finish the syntax surface with authoritative suites first (round 191
   reached both OWL 2 syntaxes, 27 input formats), then land these two structural/experiential
   inputs behind frozen contracts rather than rushing a vendor-specific reader (round 192).

## 7. Implementation status (contract first)

1. **Schema specs — done in round 191.** This document is the English spec; the Chinese
   counterpart is `cortex-docs/docs/ANALYSIS-CODEGRAPH-AND-AGENT-TRACES.md`.
2. **CodeGraph input — done in round 192.** `codegraph` reads the neutral envelope v1 in
   `src/ingestion/derived/codegraph.ts` through `adapters/structured/codegraph.ts`: header `block`
   plus one `symbol` chunk per node and per edge, each anchored to the source object
   (`text === slice`), with `graphElement` and typed labels; unknown edge kinds are kept verbatim;
   duplicate ids, reversed line ranges and document shape defects are refused with a `codegraph:`
   prefix, a bad unit is refused individually, and `repo`/`revision` ride on every unit.
   `tools/codegraph-export.py` turns a real `@colbymchenry/codegraph` SQLite index into the
   envelope (fixture provenance `@colbymchenry/codegraph@1.6.7`). Exporters for other tools
   (e.g. SCIP JSON) remain optional follow-ups; the frozen envelope is the seam.
3. **Trace input — done in round 192.** `agent-trace` reads OTLP JSON
   (`resourceSpans[].scopeSpans[].spans[]`), the neutral envelope v1 and flat JSONL in
   `src/ingestion/derived/trace.ts` through `adapters/structured/agent-trace.ts`: spans become
   `row` chunks with `ordinal`/`traceId`/`spanId`/`parentSpanId`/`operation`/`status`/`durationMs`
   cells, a `trace-header` block counts spans/traces/errors/orphans and totals, an orphan parent
   sets `orphan=true`, and every unit is `contentLevel=metadata`. Content attributes
   (`gen_ai.input.messages`, `gen_ai.tool.call.arguments`, `input.value`, …) are never copied into
   labels or cells and are counted once in `contentOmitted`; the raw span text remains reachable
   through the anchored chunk. An explicit content opt-in is not implemented: metadata-only is the
   default and the only mode today.
4. **Portal — done in round 192.** `/api/formats` and the `/studio` list read the registry
   directly and now show 29 formats (`codegraph` with `span-addressable`/`qualified-names`,
   `agent-trace` with `span-addressable`/`stable-row-id`); upload and convert stay script-free
   under the strict CSP.
5. **Acceptance — done in round 192.** `tools/derived-inputs-suite.py` decodes three third-party
   fixtures through the built registry and checks the chunk contract plus structural isomorphism:
   **3 fixtures, 29 chunks, 0 refusals, 0 span-contract violations, isomorphic**; the reading is
   committed as `cortex-docs/evidence/derived-inputs.json` and pinned by
   `tools/__tests__/test_derived_inputs.py` (17 tests). The five new production modules are at
   100/100/100/100 coverage with 41 tests and no mocks.

## 8. Risks and boundaries

- **Leakage/exfiltration**: private code structure and trace bodies; metadata-only defaults,
  local/trusted import with no network calls, trace/snapshot-granular erasure.
- **Schema drift**: envelope carries `schemaVersion`; unknown versions are named refusals;
  unknown fields are kept as extensible attributes.
- **Graph scale / materialisation cost**: no transitive closure materialised; traversal has
  explicit depth/node limits and reports overflow instead of truncating silently.
- **Memory pollution**: wrong conclusions in traces must not become facts; they require
  provenance, confidence, and revocability.
- **Duplication with file import**: graph nodes point back to source files; bodies are not
  copied; multiple snapshots supersede by revision.
- **No official oracle**: replace suite-based acceptance with real-tool generation plus
  structural isomorphism, and record the method and sample provenance in the evidence file
  so the test does not certify itself.
