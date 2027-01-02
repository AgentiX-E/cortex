#!/usr/bin/env node
/**
 * Entry guard: what a package's public entry points are allowed to reach.
 *
 * ## The property, stated as a check
 *
 * Two packages are guarded, for the same reason in two directions:
 *
 *  * `cortex-storage` exports a browser-safe root plus Node-only backend subpaths. The root must
 *    never reach `better-sqlite3`, `pg`, or a `node:` builtin -- if it does, every consumer that
 *    imports the root drags a native module into a bundle that was supposed to be portable, and the
 *    failure shows up at *their* build time, as a cryptic "cannot resolve" rather than as a bug
 *    here.
 *  * `cortex-ai` exports the remote adapters at the root and the local model runtime at `./local`.
 *    The root must not reach `@huggingface/transformers`, or every service that talks to an HTTP
 *    provider inherits an ONNX runtime and 90 MB of weights. `./local` is the control: it *is*
 *    expected to reach the peer, so a clean report there means the walk is broken.
 *
 * A size budget alone would not catch that: the root is a few hundred bytes and would pass any
 * threshold while quietly importing a database. So the check is a **closure walk** of the source
 * graph, and the budget is a secondary bound on the result.
 *
 * ## Why it is a separate tool and not a test in the package
 *
 * The package tests run under vitest with the package's own resolution rules. This check is about
 * the *published* shape -- which entry reaches what -- so it reads `src/` as text and follows
 * relative specifiers itself. That also makes it usable as a mutation target: point it at a file
 * that does import a native module and it must fail.
 *
 * ## Usage
 *
 *   node tools/entry-guard.mjs --package packages/cortex-storage
 *   node tools/entry-guard.mjs --self-test           # asserts the guard can fail
 *
 * Exit status is 1 when a forbidden specifier is reachable from a guarded entry.
 */

import { readFileSync, existsSync, statSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Specifiers a portable entry must never reach. Matched against the bare name. */
const FORBIDDEN = [
  /^better-sqlite3$/,
  /^pg$/,
  /^pg-/,
  /^node:/,
  /^fs$/,
  /^path$/,
  /^os$/,
  /^crypto$/,
];

/**
 * Byte budget for the whole closure of a guarded entry, unless the entry names its own.
 *
 * The budget is not a size target: it is the tripwire for an accidental heavy dependency -- one import of
 * an ONNX runtime is ninety megabytes of weights and would pass every other check in this file. A single
 * number for every entry therefore has to be either useless (huge enough for the product) or wrong (small
 * enough to be meaningful for a utility package), so an entry that is legitimately large states its own.
 */
const BUDGET = 300 * 1024;

/** Entries to guard, per package. Anything not listed is unguarded on purpose. */
const PLAN = {
  // The product entry, guarded since the corpus gave it state.
  //
  // `cortex-memory` was unguarded until this round, and the omission was structural rather than
  // deliberate: the plan listed the two packages that had a *browser* claim to defend, and this one had
  // no storage of its own to make the claim with. A corpus changes that -- `Corpus` takes any `Storage`,
  // and the manual documents SQLite, PostgreSQL, OPFS and IndexedDB against one assembly -- so the entry
  // closure now carries the claim, and a `node:` builtin reached from it would be the browser axis
  // failing in somebody else's bundler rather than here.
  'packages/cortex-memory': [
    {
      entry: 'src/index.ts',
      portable: true,
      // 1.125 MiB, and the number is still arithmetic rather than a haircut: this entry is the whole
      // product -- six prompt builders, the disclosure boundary, the retrieval stack, the aggregation
      // layer, the corpus and the composition root -- and it measured **1,029 KiB** of source when this
      // figure was set, against the **818 KiB** the previous 1 MiB budget was derived from. That is +26%
      // in eight months, which consumed the 25% the old number allowed.
      //
      // The recalibration keeps the tripwire in kind and makes it **tighter, not looser**: 1,029 x 1.12,
      // where the old rule was 818 x 1.25. What it costs is sensitivity to ordinary growth, and that cost
      // is now stated rather than absorbed silently by a budget nobody re-derived. An ONNX runtime or a
      // native driver is still two orders of magnitude over it, so the defect this entry exists to catch
      // -- a browser-claimed package reaching a `node:` builtin -- is unchanged.
      //
      // The 1.12 headroom was consumed by subsequent product work (the learning loop's calibrated
      // abstention, verifiable score provenance, and the host-observed adoption bridge). Three readings
      // were taken before this number moved: source closure **1,181,090 B (1,153 KiB)**, minified browser
      // bundle **121,851 B (119 KiB)**, gzipped **41,012 B (40 KiB)** -- the source budget is a ~29:1
      // proxy for the download, and the ONNX tripwire remains two orders of magnitude away. The rule is
      // tightened again, not loosened: 1,153 x 1.08 against the previous 1,029 x 1.12. The cost -- less
      // sensitivity to ordinary growth -- is written here rather than absorbed by a number nobody
      // re-derived. Shrinking comments until the figure fit would have traded reasoning for a budget.
      //
      // The **semantic compilation surface** (`ontology/compilation/*`, six modules) is the next
      // addition, and it is not an accident of a refactor: eight capability rows whose point is that a
      // deployment can compile its vocabulary onto a frozen catalogue and plan a metric with **zero
      // model calls** only exist if the code that does it is reachable from this entry. It measured
      // **1,282,813 B (1,253 KiB)**, which is 4,861 B over the previous figure -- the first time this
      // tripwire has fired on ordinary product growth rather than on a dependency.
      //
      // The rule is the same one used twice above, applied to a new reading rather than to a new
      // opinion: 1,253 x 1.08 = 1,353 KiB, recorded as 1,352 so the number is under its own arithmetic.
      // What that costs is stated: the tripwire now sits 7.9% above the tree instead of 0.4%, so it will
      // not catch the next four kilobytes of growth. What it still catches is what it was built for --
      // a native driver or an ONNX runtime is two orders of magnitude over this, and a `node:` builtin
      // reached from here fails the portable walk before size is consulted at all.
      // The **opt-in research components** (`cortex-core/src/archive`, `cortex-memory/src/coevolution`
      // and `cortex-memory/src/induction`) are the next addition: the CoEvo-Mem / DCPM / RecMem
      // evaluation, landed as host-injected opt-in classes with their own unit tests rather than as
      // default-path behaviour. They measured **1,435,233 B (1,401 KiB)** in 55 files, 152,420 B over the
      // prior reading (1,282,813 B). The same rule is applied to the new reading: 1,402 x 1.08 = 1,514
      // KiB, recorded as 1,513 so the budget stays under its own arithmetic. The tripwire remains two
      // orders of magnitude above an ONNX runtime or native driver, and the portable walk still
      // refuses a `node:` builtin before size is consulted.
      // The **layered-memory surface** (`layers.ts`, `layer-model.ts`, `layer-store.ts`,
      // `layer-prompt.ts`, `layer-trace.ts`) is the next addition: L2/L3 records with provenance,
      // an opt-in model producer, isolation-filtered erasure stores, the stable-prefix partition and
      // the quota/trace contract. It measured **1,559,640 B (1,523 KiB)**, 10,328 B over the prior
      // figure. The rule is the same one used three times above: 1,523 x 1.08 = 1,644.8 KiB, recorded
      // as 1,643 so the number stays under its own arithmetic. The tripwire remains two orders of
      // magnitude above an ONNX runtime or native driver, and the portable walk still refuses a
      // `node:` builtin before size is consulted.
      // Round 266 added the proactive profile and session continuity stores (`src/proactive/`
      // open-loop, observation, spoken-ledger, memory view and provider; `src/session/` registry,
      // turns, window, cross-session recall and skill provenance): 83 files, **1,694,311 B
      // (1,654.6 KiB)**, 134,671 B over the prior reading. The rule is the same one used four times
      // above: 1,654.6 x 1.08 = 1,787.0 KiB, recorded as 1,786 so the budget stays under its own
      // arithmetic. The tripwire remains two orders of magnitude above an ONNX runtime or native
      // driver, and the portable walk still refuses a `node:` builtin before size is consulted.
      budget: 1786 * 1024,
    },
  ],
  // The ontology subpath is the third projection of a downstream consumer (NovaDB), which loads it
  // in the same process as its deterministic evaluation worker. Its promise is the same one the
  // browser entries above make: pure values, no `node:` builtin, no storage, no network. Until now
  // that promise was asserted by the consumer against the built dist; guarding the source entry here
  // moves the failure into this repository's CI.
  'packages/cortex-core': [
    {
      entry: 'src/ontology/index.ts',
      portable: true,
      // The closure measured 43 files, 682,134 B (666 KiB) on the round the entry was guarded; the
      // rule is the same 1.08 headroom used for the product entry, so 666 x 1.08 = 719 KiB. The
      // host-link ports (`named-graphs.ts`, `shape-cache.ts`, `partition.ts`, `domain-sidecar.ts`,
      // `report-ports.ts`) moved it to 48 files, 707,298 B (691 KiB), and the rule was applied to
      // the new reading rather than to the old opinion: 691 x 1.08 = 746 KiB. The compiled-kernel
      // F side (`kernel/operators.ts`, `functions.ts`, `snapshot.ts`, `kernel.ts`, `sigma.ts`,
      // `evaluator.ts`) moved it to 54 files, 857,321 B (837 KiB): 837 x 1.08 = 904 KiB, applied to
      // the new reading. Round 216 added SHACL-SPARQL and SHACL-AF (`shapes.ts` validation of
      // `sh:sparql`/`sh:rule`/`sh:entailment`, `renderSparqlPath` in `paths.ts` and the RDFS closure
      // in `rdfs.ts`): 55 files, 944,467 B (922 KiB); 922 x 1.08 = 995.8 KiB, recorded as 995 so
      // the budget stays under its own arithmetic. Round 220 added the SHACL node-expression SPARQL
      // function library and custom function evaluation (`sparql-functions.ts`, `hashes.ts` and the
      // §5/§6 reader/evaluator in `node-expr.ts`): 62 files, 1,069,929 B (1045 KiB); 1045 x 1.08
      // = 1128.6 KiB, recorded as 1128 so the budget stays under its own arithmetic. What the budget
      // catches is an accidental dependency (an ONNX runtime or a native driver is two orders of
      // magnitude over it); a `node:` builtin reached from here fails the portable walk before size
      // is consulted at all. Rounds 254-257 added the SHACL-JS executable families (`sh:js`,
      // `sh:JSTarget`, `sh:JSRule` and `sh:JSValidator` in `shapes.ts`, with the port contract in
      // `js-port.ts`), round 258 the last JavaScript one (`sh:JSFunction` declarations and
      // `callJsFunction`), round 259 the SPARQL counterpart (`sh:SPARQLFunction` declarations
      // and `callSparqlFunction`), and round 260 the SHACL-AF §6.4 function expressions (the
      // `shaclFunction` node expression and `callFunctionExpression`), and round 261 the SHACL-AF
      // 1.0 legacy node expression spellings with the reading-cycle guard: 63 files, 1,204,719 B
      // (1176 KiB); 1176 x 1.08 = 1270.1 KiB, recorded as 1270 so the budget stays under its own
      // arithmetic.
      budget: 1270 * 1024,
    },
  ],
  'packages/cortex-ai': [
    // The root is the remote-provider entry: a service that talks HTTP must not inherit an ONNX
    // runtime and 90 MB of weights.
    {
      entry: 'src/index.ts',
      portable: true,
      forbid: ['@huggingface/transformers'],
    },
    // The control for THIS package: `./local` is supposed to reach the peer. A clean report here
    // means the walk stopped following dynamic imports and the root's result is therefore empty.
    //
    // It is also the entry whose product promise is that inference makes no network request, so it
    // must not reach the HTTP client either -- and until step 14 it did, through `parseJson`, which
    // lived in `llm/openai-compatible.ts` next to `retryableFetch`. A pure helper in a heavy file
    // makes every importer heavy, and nothing fails: the request count was zero either way. The
    // dependency is the thing a bundle is, so the dependency is what gets guarded.
    {
      entry: 'src/local/index.ts',
      portable: false,
      expect: '@huggingface/transformers',
      forbidFiles: ['src/retry.ts', 'src/llm/openai-compatible.ts'],
    },
    // The web entry reaches a platform global and nothing else -- the same rule, for the same reason
    // and with the same history: it imported `parseJson` from the HTTP adapter too.
    {
      entry: 'src/web/index.ts',
      portable: true,
      forbid: ['@huggingface/transformers'],
      forbidFiles: ['src/retry.ts', 'src/llm/openai-compatible.ts'],
    },
  ],
  // The portal's root entry is portable: the component catalogue, the approval token and the queue
  // transitions are what a browser imports, so a `node:` builtin reached from the root would turn
  // a browser bundle into a build error in somebody else's bundler. The control is the `./node`
  // entry, which is expected to reach `node:http` -- a clean report there would mean the walk
  // stopped following the relative imports.
  'packages/cortex-playground': [
    // The root barrel is portable (no `node:` builtin, no server-only module) and until round 198 it
    // stayed under the default 300 KiB budget without naming one. Round 199 added the XTM topic-map
    // inspection (the projection, the view component, the page renderer, the studio form and the
    // route wiring) and the closure crossed that default at 312,479 B (305 KiB); by the same 1.08
    // headroom rule the other entries use, 305 x 1.08 = 329.4 KiB, recorded as 329. Round 201 added
    // the BioPAX pathway inspection (the projection, the view component, the page renderer, the
    // studio form and the route wiring): 36 files, 348,366 B (340 KiB); 340 x 1.08 = 367.2 KiB,
    // recorded as 367. Round 202 added the RuleML inspection (the projection, the view component,
    // the page renderer, the studio form and the route wiring): 38 files, 376,437 B (367 KiB);
    // 367 x 1.08 = 396.4 KiB, recorded as 396. Round 203 added the Wikitext and DSN inspections
    // (two projections, two view components, two page renderers, two studio forms and the route
    // wiring): 42 files, 411,255 B (401 KiB); 401 x 1.08 = 433.08 KiB, recorded as 433. Round 204
    // added the three server-side SVG drawings (the shared SVG primitives, the SKOS concept tree,
    // the XTM topic map and the SHACL report) and the validation reading, view, page and routes:
    // 48 files, 462,678 B (451 KiB); 451 x 1.08 = 487.08 KiB, recorded as 487. Round 208 added the
    // stateless graph editor (the edit/diff module, the editor page renderer, the studio form and
    // the routes): 52 files, 504,125 B (492 KiB); 492 x 1.08 = 531.36 KiB, recorded as 531. Round
    // 211 added the batch convert and batch validation slices (two pure readers and their summary
    // components, the batch validation view component, two page renderers, two studio forms and
    // the route wiring): 53 files, 562,384 B (549 KiB); 549 x 1.08 = 592.9 KiB, recorded as 592.
    // Round 218 added the per-file progress callbacks to the batch readers (`onProgress` on
    // `readBatch`, `batchConvert` and `readValidationBatch`, with the per-file index, total, name
    // and outcome carried on each event): 55 files, 607,989 B (594 KiB); 594 x 1.08 = 641.5 KiB,
    // recorded as 641. Round 233 added the bounded telemetry buffer and the no-script observation
    // page (`observability.ts`, `observability-view.ts`) exported from the root: 61 files, 678,166
    // B (662 KiB); 662 x 1.08 = 715.0 KiB, recorded as 715. Round 238 added the equivalence
    // classes, property hierarchy and disjointness axioms to the reasoning reading (`reasoning.ts`
    // union-find groups, `superProperties` chains and the `contradictions` list, the
    // `equivalencePairCount`/`contradictionItem` views and the three import mappings): 65 files,
    // 742,123 B (724.7 KiB); 724.7 x 1.08 = 782.7 KiB, recorded as 782 so the budget stays under
    // its own arithmetic. Rounds 239 to 242 (the disjointness list import, the document-version
    // filter, the multi-step consolidation schedule and the class-expression closure) stayed under
    // that budget. Round 243 added the ontology class hierarchy drawing (`reasoning-svg.ts`, with
    // the portal figure and its CSS) to the root entry: 67 files, 804,473 B (785.6 KiB);
    // 785.6 x 1.08 = 848.5 KiB, recorded as 848 so the budget stays under its own arithmetic.
    // Rounds 244 to 246 (individual reasoning and property chains, individual equality, functional
    // and inverse functional properties and class keys) stayed under that budget. Round 247 added
    // inverse and disjoint properties (`inverseOf`/`disjointWith` on properties, the reverse-fact
    // closure, `propertyClashes` and their portal rendering) to the root entry: 67 files, 871,553
    // B (851.1 KiB); 851.1 x 1.08 = 919.2 KiB, recorded as 919 so the budget stays under its own
    // arithmetic. Round 265 added literal facts, `prp-npa2` negative literal assertions and their
    // import, view and page rendering (`reasoning.ts`, `ontology-source.ts`, `reasoning-view.ts`,
    // `portal.ts`) plus the browser card mapping (`chunkCards` in `chunks.ts`) to the root entry:
    // 67 files, 964,095 B (941.5 KiB); 941.5 x 1.08 = 1016.8 KiB, recorded as 1016.
    {
      entry: 'src/index.ts',
      portable: true,
      budget: 1016 * 1024,
    },
    { entry: 'src/node/index.ts', portable: false, expect: 'node:http' },
  ],
  // The io package is the pure exchange layer: bytes-in-chunks-out and values-in-text-out, no
  // clock, no I/O, no model and no `node:` builtin on any entry. The root barrel and the two
  // direction subpaths are what a browser portal or a server route imports, so the portable walk
  // is the contract a browser bundle can rely on as well.
  'packages/cortex-io': [
    // Round 186 merged cortex-ingestion and cortex-export into one package; the three entries are
    // pure: bytes-in-chunks-out and values-in-text-out, no clock, no I/O, no node: builtin. The
    // sizes are the sum of the two former packages, so the two larger entries carry their own
    // budget by the same 1.08 headroom rule used for the product entry.
    {
      entry: 'src/index.ts',
      portable: true,
      // Measured 462,066 B (451 KiB) on the round of the merge; 451 x 1.08 = 487.1 KiB, recorded
      // as 487 so the budget stays under its own arithmetic. Round 187 added rdfxml.ts and the
      // shared IRI module: 61 files, 508,018 B (496 KiB); 496 x 1.08 = 535.7 KiB, recorded as 535.
      // Round 188 added the JSON-LD 1.1 reader (jsonld/, the positioned JSON reader and adapter):
      // 67 files, 605,327 B (591 KiB); 591 x 1.08 = 638.3 KiB, recorded as 638.
      // Round 189 added the SPARQL results input adapters (srx, srj, sparql-csv, sparql-tsv) and the
      // shared positioned XML reader: 73 files, 647,505 B (632 KiB); 632 x 1.08 = 682.6 KiB,
      // recorded as 682.
      // Round 190 added the RDFa 1.1 reader (rdfa/ and the adapter): 79 files, 704,798 B (688 KiB);
      // 688 x 1.08 = 743.0 KiB, recorded as 743.
      // Round 191 added the OWL 2 readers (owl/structural model, Functional-Style, XML serialization,
      // RDF mapping and two adapters): 84 files, 822,210 B (803 KiB); 803 x 1.08 = 867.2 KiB,
      // recorded as 867. Round 193 added the shared positional Turtle reader and the SKOS and SHACL
      // readers plus their two adapters: 95 files, 925,965 B (904 KiB); 904 x 1.08 = 976.3 KiB,
      // recorded as 976. Round 194 added the OBO Graphs input (the block YAML reader, the graph
      // projection and the adapter): 98 files, 959,808 B (937 KiB); 937 x 1.08 = 1,011.96 KiB,
      // recorded as 1011. Round 195 added the OKF v0.3 concept reader and its adapter: 100
      // files, 996,117 B (972 KiB); 972 x 1.08 = 1,049.76 KiB, recorded as 1049.
      // Round 196 added the R2RML mapping reader (chunk label projection, base IRI carry,
      // IRI-position term map checks) and its adapter: 102 files, 1,018,980 B (995 KiB);
      // 995 x 1.08 = 1,074.6 KiB, recorded as 1074. Round 197 added the RIF rule reader
      // (positioned Presentation parser, canonical formula tree, XML twin) and its adapter:
      // 104 files, 1,071,688 B (1046 KiB); 1046 x 1.08 = 1,129.68 KiB, recorded as 1129.
      // Round 198 added the SWRL rule reader (three concrete syntaxes, shared canonical AST,
      // safeness checks) and its adapter: 106 files, 1,114,331 B (1088 KiB);
      // 1088 x 1.08 = 1,175.04 KiB, recorded as 1175. Round 199 added the XTM topic-map reader
      // (`topicmaps/xtm.ts`) and its adapter: 108 files, 1,153,786 B (1,126 KiB);
      // 1126 x 1.08 = 1,216.08 KiB, recorded as 1216. Round 203 added the Wikitext and DSN
      // readers plus their adapters: 118 files, 1,288,135 B (1,257 KiB); the 1,356 KiB ceiling
      // recorded at 1,256 KiB (1256 x 1.08 = 1,356.48) still holds.
      budget: 1356 * 1024,
    },
    {
      entry: 'src/ingestion/index.ts',
      portable: true,
      // Measured 38 files, 340,116 B (332 KiB) on the round of the merge; 332 x 1.08 = 358.6 KiB,
      // recorded as 358. Round 187: 40 files, 386,087 B (377 KiB); 377 x 1.08 = 407.2 KiB, recorded
      // as 407. Round 188: 46 files, 483,396 B (472 KiB); 472 x 1.08 = 509.8 KiB, recorded as 509.
      // Round 189: 52 files, 525,574 B (513 KiB); 513 x 1.08 = 554.0 KiB, recorded as 554.
      // Round 190: 58 files, 582,867 B (569 KiB); 569 x 1.08 = 614.5 KiB, recorded as 614.
      // Round 191: 63 files, 700,279 B (683 KiB); 683 x 1.08 = 737.6 KiB, recorded as 737.
      // Round 193: 74 files, 804,034 B (785 KiB); 785 x 1.08 = 847.8 KiB, recorded as 847.
      // Round 194: 77 files, 837,879 B (818 KiB); 818 x 1.08 = 883.4 KiB, recorded as 883.
      // Round 195: 79 files, 874,188 B (853 KiB); 853 x 1.08 = 921.24 KiB, recorded as 921.
      // Round 196: 81 files, 897,051 B (876 KiB); 876 x 1.08 = 946.08 KiB, recorded as 946.
      // Round 197 added the RIF rule reader and its adapter: 83 files, 949,759 B (927 KiB);
      // 927 x 1.08 = 1001.16 KiB, recorded as 1001. Round 198 added the SWRL rule reader and
      // its adapter: 85 files, 992,402 B (969 KiB); 969 x 1.08 = 1046.52 KiB, recorded as 1046.
      // Round 199 added the XTM topic-map reader and its adapter: 87 files, 1,031,857 B (1,007 KiB);
      // 1007 x 1.08 = 1,087.56 KiB, recorded as 1087. Round 201 added the BioPAX pathway reader and
      // its adapter: 91 files, 1,084,995 B (1,059 KiB). Round 202 added the RuleML rule reader and
      // its adapter: 93 files, 1,115,508 B (1,089 KiB); 1089 x 1.08 = 1,176.12 KiB, recorded as
      // 1176. Round 203 added the wikitext and DSN readers and their adapters: 97 files,
      // 1,166,206 B (1,138 KiB), within the 1,176 KiB ceiling.
      // Round 269 added the RDF 1.2 surface syntax (triple terms, reified triples, annotations,
      // directional language tags and VERSION) to the shared Turtle parser and its term spelling
      // module: the closure measures 1,208,624 B (1,180.3 KiB); 1,180.3 x 1.08 = 1,274.7 KiB,
      // recorded as 1274 so the budget stays under its own arithmetic.
      // An accidental dependency (an ONNX runtime or a native driver) is orders of
      // magnitude over this; a node: builtin fails the portable walk before size is consulted.
      budget: 1274 * 1024,
    },
    { entry: 'src/export/index.ts', portable: true },
  ],
  'packages/cortex-storage': [
    { entry: 'src/index.ts', portable: true },
    // The browser entries are guarded as well, and more strictly than by name: they must not reach
    // a `node:` builtin, which is the mistake that turns a browser subpath into a build error in
    // somebody else's bundler. `Worker`, `indexedDB` and OPFS are globals, so nothing needs to be
    // imported to get them -- which is exactly why an accidental `node:fs` would be easy to add.
    { entry: 'src/browser/opfs.ts', portable: true },
    { entry: 'src/browser/idb.ts', portable: true },
    { entry: 'src/browser/opfs-worker.ts', portable: true },
    // The control: this entry is *expected* to reach better-sqlite3. If the guard ever reports it
    // clean, the walk is broken and the portable result above means nothing.
    { entry: 'src/storage/sqlite.ts', portable: false, expect: 'better-sqlite3' },
  ],
};

// A side-effect import (`import 'node:fs';`) has no `from`, which the first version of this
// pattern did not match -- so a bare builtin imported for its side effect was invisible to the
// guard. The `packages/cortex-ai` closure fixture imports a builtin that way and fails the build
// when the pattern stops matching it.
const IMPORT_RE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;

/**
 * Comments are blanked before matching.
 *
 * Named `blankComments` rather than `stripComments` on purpose: `cortex-core` exports a
 * `stripComments` of its own, and the export census counts a symbol as *called* when its
 * identifier appears anywhere in `tools/*.mjs` (that is deliberate -- those scripts consume the
 * packages through `dist`). A same-named helper here would have silently retired a real orphan
 * entry in `tools/export-census-baseline.json`, which is exactly the kind of false "covered"
 * signal this repository keeps catching.
 *
 * Without this the walk reads example code out of documentation: the root entry's docstring
 * contains `import { ... } from '@agentix-e/cortex-storage'` as an illustration, and the guard
 * reported the package as reaching itself. A guard that fires on prose is a guard people learn to
 * ignore -- and the same blind spot would let a commented-out native import fail a clean build.
 * Bytes are still counted from the raw file, because that is what ships.
 */
function blankComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Resolve a relative specifier to a file on disk, trying the TypeScript source first. */
function resolveRelative(from, specifier) {
  const base = resolve(dirname(from), specifier);
  const candidates = [base.replace(/\.js$/, '.ts'), `${base}.ts`, join(base, 'index.ts')];
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}

/** Walk the import graph, returning reached files and bare specifiers. */
export function closure(entryFile) {
  const files = [];
  const seen = new Set();
  const bare = new Map();
  const queue = [entryFile];

  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    files.push(file);
    const text = blankComments(readFileSync(file, 'utf8'));
    for (const match of text.matchAll(IMPORT_RE)) {
      const specifier = match[1];
      if (specifier.startsWith('.')) {
        const resolved = resolveRelative(file, specifier);
        if (resolved === undefined) {
          bare.set(`${specifier} (unresolved from ${relative(REPO, file)})`, file);
        } else {
          queue.push(resolved);
        }
      } else {
        bare.set(specifier, file);
      }
    }
  }

  const bytes = files.reduce((total, file) => total + statSync(file).size, 0);
  return { files, bare: [...bare.keys()], bytes };
}

export function forbiddenIn(bare) {
  return bare.filter((specifier) => FORBIDDEN.some((pattern) => pattern.test(specifier)));
}

/**
 * File-level bans: paths a given entry must not reach through *its own* files.
 *
 * Separate from `FORBIDDEN`, which matches bare specifiers. "This entry must not contain the HTTP
 * client" cannot be written as a specifier rule -- both entries legitimately import nothing from the
 * network, and the client arrives through a relative import of a shared helper. Two mechanisms, two
 * questions: which third-party modules, and which of our own files.
 *
 * Pure and exported so the self-test can drive it without a package on disk.
 */
export function forbiddenFilesIn(reachedFiles, pkgDir, forbids) {
  const reached = new Set(reachedFiles.map((file) => relative(REPO, file)));
  return forbids.filter((file) => reached.has(join(pkgDir, file)));
}

function check(pkgDir, entries) {
  const failures = [];
  const report = [];

  for (const item of entries) {
    const entryFile = join(REPO, pkgDir, item.entry);
    if (!existsSync(entryFile)) {
      failures.push(`${pkgDir}/${item.entry}: entry does not exist`);
      continue;
    }
    const result = closure(entryFile);
    const bad = forbiddenIn(result.bare);

    // File-level bans apply to controls too: `./local` is a control for the peer and a subject for
    // the network client, and a plan that could only express one of those would have to drop one.
    const forbiddenFiles = forbiddenFilesIn(result.files, pkgDir, item.forbidFiles ?? []);
    if (forbiddenFiles.length > 0) {
      failures.push(
        `${pkgDir}/${item.entry}: reaches ${forbiddenFiles.join(', ')}, which this entry must not`,
      );
    }

    if (item.expect !== undefined) {
      // Positive control: the walk must *see* the forbidden module here, or it is not walking.
      const found = result.bare.some((specifier) => specifier === item.expect);
      if (!found) {
        failures.push(
          `${pkgDir}/${item.entry}: expected to reach ${item.expect} and did not -- the walk is broken`,
        );
      }
      report.push({
        entry: item.entry,
        role: 'control',
        files: result.files.length,
        bytes: result.bytes,
        reached: result.bare,
      });
      continue;
    }

    // Entry-specific bans, on top of the package-wide list. `cortex-ai` needs one: the root must
    // not reach the transformers peer, while `./local` must. Expressing that as a global FORBIDDEN
    // pattern would make the positive control impossible to write.
    const extra = (item.forbid ?? []).filter((specifier) => result.bare.includes(specifier));
    if (extra.length > 0) {
      failures.push(
        `${pkgDir}/${item.entry}: reaches ${extra.join(', ')}, which this entry must not`,
      );
    }

    if (bad.length > 0) {
      failures.push(
        `${pkgDir}/${item.entry}: reaches ${bad.join(', ')} -- a portable entry must not`,
      );
    }
    const budget = item.budget ?? BUDGET;
    if (result.bytes > budget) {
      failures.push(
        `${pkgDir}/${item.entry}: closure is ${result.bytes} bytes, over the ${budget} budget`,
      );
    }
    report.push({
      entry: item.entry,
      role: 'portable',
      files: result.files.length,
      bytes: result.bytes,
      reached: result.bare,
    });
  }

  return { failures, report };
}

function main(argv) {
  const selfTest = argv.includes('--self-test');
  const packageIndex = argv.indexOf('--package');
  const targets =
    packageIndex === -1
      ? Object.keys(PLAN)
      : [argv[packageIndex + 1].replace(/^\.\/?/, '').replace(/\/$/, '')];

  const failures = [];
  const rows = [];

  for (const target of targets) {
    const plan = PLAN[target];
    if (plan === undefined) {
      failures.push(`${target}: no guard plan -- add one to tools/entry-guard.mjs`);
      continue;
    }
    const result = check(target, plan);
    failures.push(...result.failures);
    rows.push(...result.report.map((row) => ({ package: target, ...row })));
  }

  for (const row of rows) {
    console.log(
      `${row.role === 'control' ? 'control ' : 'portable'} ${row.package}/${row.entry}: ` +
        `${row.files} file(s), ${row.bytes} bytes, bare: [${row.reached.join(', ')}]`,
    );
  }

  if (selfTest) {
    // A guard that cannot fail is not a guard. The mutation is a real file on disk that reaches a
    // forbidden module from a path declared portable.
    const dir = mkdtempSync(join(tmpdir(), 'entry-guard-'));
    writeFileSync(join(dir, 'index.ts'), "import Database from 'better-sqlite3';\n");
    const probe = closure(join(dir, 'index.ts'));
    const caught = forbiddenIn(probe.bare).length > 0;
    console.log(
      `${caught ? 'ok  ' : 'FAIL'} self-test: a portable entry importing better-sqlite3 is rejected`,
    );
    if (!caught) failures.push('self-test: the guard did not reject a native import');

    // The second rule, which is the one step 14 added and the one the real tree was violating.
    const reached = [
      join(REPO, 'packages/cortex-ai/src/local/index.ts'),
      join(REPO, 'packages/cortex-ai/src/retry.ts'),
    ];
    const caughtFile =
      forbiddenFilesIn(reached, 'packages/cortex-ai', ['src/retry.ts']).length === 1;
    console.log(
      `${caughtFile ? 'ok  ' : 'FAIL'} self-test: an entry reaching a banned file is rejected`,
    );
    if (!caughtFile) failures.push('self-test: the guard did not reject a banned file');
  }

  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    process.exitCode = 1;
  } else {
    console.log('entry-guard: all entries hold');
  }
}

// Run only when executed, not when imported. The package tests import `closure`/`forbiddenIn` so
// that the *same* walk decides both the build-time gate and the per-package assertion -- two
// implementations of "what does this entry reach" would disagree exactly when it matters.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main(process.argv.slice(2));
