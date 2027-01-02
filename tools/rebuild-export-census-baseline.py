#!/usr/bin/env python3
"""Generates tools/export-census-baseline.json from a fresh census run.

Run after any change that legitimately adds or removes exports, then review the
diff: an entry disappearing is good news, an entry appearing needs a reason.
"""
import json
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

# The checkout this file lives in, rather than a literal `/workspace/cortex`.
#
# The literal worked and was wrong in the way a constant is always wrong: it made the tool runnable only
# from one directory on one machine, and it made the destination invisible to anyone reading a diff of the
# output. `push-via-api.py` carries the same repair for the same reason.
ROOT = Path(__file__).resolve().parents[1]

RATIONALE = {
    "observability-and-hooks-api": (
        "R227-R234 added the zero-dependency telemetry contract (`@agentix-e/cortex-core/observability`), "
        "its optional OTEL adapter (`@agentix-e/cortex-otel`), the observation helpers in `cortex-ai`, "
        "`cortex-io` and `cortex-memory`, and the provider-agnostic `ContextAugmenter` port in "
        "`cortex-memory/src/augment.ts`. The helpers that run inside the pipeline have callers "
        "(`createCortexTelemetry` is called by the OTEL adapter and the tests, `observeLLM`/`observeEmbedding`/"
        "`observeRerank` are host wrappers, `createMemoryObserver` and `augmentContext` are called by "
        "`CortexMemory`, `recordRefusals` by `ingest.ts`), while the published types, catalog constants, "
        "validation helpers and the OTEL entry point are named by hosts and tests rather than by another "
        "non-test source file, so the census counts them as orphans. Kept exported because a host names them "
        "to implement a sink, read the frozen catalogue, or construct the OTEL adapter; recorded as debt rather "
        "than deleted because removing `export` from a type that appears in a published signature would make "
        "the signature unnameable. R235's playground observability page and the manual examples consume the "
        "catalogue and the adapter."
    ),
    "ingestion-spi-surface": (
        "The SPI of `@agentix-e/cortex-ingestion`, the extraction package landed in round 169. Its 15 types are the contract a host names to implement an adapter (or to receive a bundle); 14 of them are orphaned after round 170 gave `IngestionBundle` a caller: `SourceRef`, `SourceBlob`, `SourceHint`, `SourceConnector`, `DecodeContext`, `NormalisedChunkKind`, `PhysicalAnchor` parameters, `KernelBinding`, `KnowledgeCategory`, `Capability`, `AdapterCapabilityRow`, `RegistryOutcome`, `TelemetrySink`, `IngestionBundle`, `IngestionOutcome` and the catalogue's `ColumnKind` / `ColumnProfile` / `ValueCount`. The census counts lexical references from non-test, non-barrel source files, so a type that appears only in its own signatures and in the public barrel has no caller to count -- the same position `efficiency-frontier-public-api` and `embedding-space-public-api` occupy. The runtime exports all have callers: `ingest` is called by `tools/cortex-ingest.mjs`, the decoders by `registry/builtin.ts`, `anchorFor`/`checkSpanText`/`sourceHash` by `ingest.ts`, `profileTable` by `ingest.ts`, and `createRegistry` by `registry/builtin.ts`. In-tree readers of the types are the 100-test suite (`src/__tests__/`) and the package README; recorded as debt rather than deleted because removing `export` from a type that appears in a published signature would make the signature unnameable, and the day a host wires an adapter or a playground path through this surface, the group shrinks. Update (round 179): the docx widening added the pure archive layer (`src/archive/inflate.ts`, `src/archive/zip.ts`): `InflateOutcome`, `MAX_INFLATED_BYTES`, `ZIP_MAX_ENTRIES`, `ZipEntry`, `ZipRead`, `ZipEntryRead` are the value types of the two internal reader modules, whose functions (`inflateRaw`, `readZip`, `readZipEntry`) are called by `docx.ts` and each other while these names appear only in their own signatures -- the same position the SPI types occupy. They are not re-exported from the package entry: the archive layer is an implementation detail of the decoders, recorded here so the census total stays honest; the day a host-level archive adapter is published they move to a public group. Update (round 180): `xlsx` added `xlsxAdapter` in `src/adapters/structured/xlsx.ts`; the registry calls it like the other nine decoders, so it has a non-test caller and adds no orphan names. Update (round 182): `parquet` added `parquetAdapter` in `src/adapters/structured/parquet.ts`; the registry calls it like the other eleven decoders, so it has a non-test caller and adds no orphan names. Update (round 183): `sql` added `sqlAdapter` in `src/adapters/structured/sql.ts`; the registry calls it like the other twelve decoders, so it has a non-test caller and adds no orphan names. Update (round 184): `turtle` added `turtleAdapter` in `src/adapters/structured/turtle.ts`; the registry calls it like the other thirteen decoders, so it has a non-test caller and adds no orphan names. Update (round 185): `ntriples`, `nquads`, `obo` and `trig` added four adapters (`ntriplesAdapter`, `nquadsAdapter`, `oboAdapter`, `trigAdapter`) and `rdf.ts`/`obo.ts` are new modules; the registry calls all four like the other fourteen decoders, so they add no orphan names, and the W3C RDF 1.1 suite reading (`tools/w3c-rdf-suite.py`) drives the four decoders through their package entries. Update (round 189): the SPARQL result input formats added `src/ingestion/text/xml.ts` (the positioned XML reader lifted out of `rdfxml.ts`, now shared with `srx.ts`), `src/ingestion/adapters/structured/sparql-results.ts` (the shared result model), the four adapters `srx.ts`/`srj.ts`/`sparql-csv.ts`/`sparql-tsv.ts`, and the W3C suite reading `tools/w3c-sparql-results-suite.py` over 527 result documents. The five adapters are called by the registry, `rowFromTerms`/`booleanRow`/`chunksOf` by the four decoders, and `termToken`/`cellOf` were kept module-private because their only readers are the shared model itself and its suite; the one orphan is `XmlText`, the text-node type that appears in `isXmlText`'s type predicate and in its own module signatures, the position `XmlNode`-style reader types occupy -- exported because the exported type guard names it, recorded here rather than inlined. Update (round 190): `rdfa` added the RDFa 1.1 evaluator under `src/ingestion/rdfa/` and `rdfaAdapter` in `src/ingestion/adapters/structured/rdfa.ts`; the registry calls the adapter, so no adapter export is orphaned. The one new name is `detectHost`, the host-language selector exported from the internal adapter module so the suite can drive each extension, DOCTYPE and root-element branch directly; it is not re-exported from the package barrel and its only callers are that module's decoder and `rdfa.test.ts`. Update (round 194): the `obo-graphs` input added `src/ingestion/text/yaml.ts` (`parseYamlBlock`, called by the `obo-graphs` adapter's decoder; `YamlSyntaxError` is the named failure it throws and the suites catch by name, not re-exported from the package barrel) and `src/ingestion/derived/obographs.ts` (`readOboGraphs`, called by the adapter; the four helper types `OboGraphsPair`, `OboGraphsValue`, `OboNodeKind` and `OboPropertyKind` appear only in `OboGraphsMeta`/`OboGraphsNode`/`OboGraphsEdge` signatures inside the declaring file). The `obo-graphs` adapter export is called by the registry like every other decoder, so it adds no orphan name. Update (round 195): the OKF v0.3 concept decoder added `src/ingestion/text/okf.ts` (`trustTierOf`, `linkTargetsOf`, `readOkfBytes`, `OkfOutcome`, `OkfTrustTier`, `OkfVerificationRecord`) and its adapter, registered after `skosAdapter` so the registry calls it like the other 32 and it adds no orphan. The six names here are surface: `trustTierOf` and `linkTargetsOf` are the pure trust-tier and link helpers called by `readOkf` and the suite, `readOkfBytes` is the decoder's byte entry point, `OkfOutcome`/`OkfTrustTier`/`OkfVerificationRecord` are the result, closed-tier and verification-record types a host naming a reading writes (the ingestion record type carries the `Record` suffix so it does not share a census identity with the export model's `OkfVerification`); the census counts neither same-file calls nor tests as callers, the position the GO-term helpers already occupy. Update (round 196): the R2RML mapping reader added `src/ingestion/rdf/r2rml.ts` (`readR2rml`, called by the `r2rml` adapter and the portal materialiser) and `r2rmlAdapter` in `src/ingestion/adapters/structured/r2rml.ts`; the registry calls the adapter like the other 33, so no adapter export is orphaned. The one new name is `R2rmlMapping`, the reader's return type: it appears only in `readR2rml`'s own signature and in the adapter that destructures it, so the census sees no cross-file caller -- the same position the other reader result types occupy. Update (round 197): the RIF rule reader added `src/ingestion/rules/rif.ts` and the `rif` adapter in `src/ingestion/adapters/text/rif.ts`. `readRif` is called by the adapter and the suites, `startsRifPresentation` and `startsRifXml` by the adapter, and `rifAdapter` by the registry like the other 34, so no runtime export is orphaned. The five new names are `RifTerm`, `RifFormula`, `RifPair`, `RifPrefix` and `RifImport`: the canonical formula tree and the directive shapes that appear only in the reader's signatures, the adapter that consumes them and the package barrel that publishes them, so the census sees no cross-file caller -- the same position `R2rmlMapping` and the other reader result types occupy. `XSD_NS` and `RDF_NS` were made module-private instead of recorded here because no other module imports them from this reader. Update (round 198): the SWRL rule reader added `src/ingestion/rules/swrl.ts` and the `swrl` adapter in `src/ingestion/adapters/structured/swrl.ts`. `readSwrl` is called by the adapter and the suites, `startsSwrlXml`, `startsSwrlPresentation` and `looksLikeSwrlRdf` by the adapter, and `swrlAdapter` by the registry like the other 35, so no runtime export is orphaned. The six new names are `SwrlVar`, `SwrlInd`, `SwrlLit`, `SwrlObject`, `SwrlAtom` and `SwrlRead`: the term union and the reader result type appear only in the reader's signatures, the adapter that consumes them and the package barrel that publishes them, so the census sees no cross-file caller -- the same position `RifTerm`/`RifFormula` and the other reader result types occupy. `SWRL_NS`, `SWRLB_NS`, `SWRLX_NS`, `RDF_NS` and the other constants were kept module-private because no other module imports them from this reader; `dtdEntities` and `readRdfXmlTriples` gained callers in the swrl reader. Update (round 199): the XTM topic-map decoder added `src/ingestion/topicmaps/xtm.ts` and the `xtm` adapter in `src/ingestion/adapters/structured/xtm.ts`. `readXtm` is called by the adapter, the suite and the portal reader, `looksLikeXtm` by the adapter, and `xtmAdapter` by the registry like the other 36, so no runtime export is orphaned. The seven new names are `XtmVersion`, `XtmRefKind`, `XtmRef`, `XtmVariant`, `XtmName`, `XtmOccurrence` and `XtmRole`: the reader's version and reference vocabulary and its name/variant/occurrence shapes appear only in the reader's signatures, the adapter that consumes them and the package barrel that publishes them, so the census sees no cross-file caller -- the same position `SwrlRead` and the other reader result types occupy. The XTM namespace and version tables were kept module-private because no other module imports them from this reader. Update (round 200): the Common Logic reader added `src/ingestion/clauses/common-logic.ts` and the `clif` adapter in `src/ingestion/adapters/structured/clif.ts`. `readClif` is called by the adapter and the suites, `looksLikeClif` by the adapter, and `clifAdapter` by the registry like the other 37, so no runtime export is orphaned. The six new names are `ClifSyntax`, `ClifTerm`, `ClifBinding`, `ClifFormula`, `ClifImport` and `ClifModule`: the dialect union, the term and formula trees and the import and module shapes appear only in the reader's signatures, the adapter that consumes them and the package barrel that publishes them, so the census sees no cross-file caller -- the same position `SwrlRead` and the other reader result types occupy. The operator and integer tables were kept module-private because no other module imports them from this reader. Update (round 201): the BioPAX pathway decoder added `src/ingestion/rdf/biopax.ts` and the `biopax` adapter in `src/ingestion/adapters/structured/biopax.ts`. `readBiopax` is called by the adapter, the suite and the portal reader, and `biopaxAdapter` by the registry like the other 38, so no runtime export is orphaned. The five new names are `BiopaxModel`, `BiopaxProperty` and `biopaxLevelOf` in the projection module, plus `looksLikeBiopaxXml` and `looksLikeBiopaxTurtle` exported so the detector's XML and Turtle content probes can be driven directly by the unit tests: the model types appear only in the projection's signatures, the adapter and the package barrel, the level helper is called from `readBiopax` in the same file, and the two content predicates are called by the adapter's own probe in the same file -- the census sees no cross-file caller, the same position the other reader result types occupy. Update (round 202): the RuleML rule reader added `src/ingestion/rules/ruleml.ts` and the `ruleml` adapter in `src/ingestion/adapters/structured/ruleml.ts`. `readRuleml` is called by the adapter and the suites, `looksLikeRuleml` by the adapter, and `rulemlAdapter` by the registry like the other 39, so no runtime export is orphaned. The fourteen new names are `RULEML_NS` and `RULEML_LEGACY_NS`, the namespace constants exported so the suites and hosts can name the claimed and unclaimed namespaces, plus `RulemlVar`, `RulemlInd`, `RulemlData`, `RulemlSkolem`, `RulemlRest`, `RulemlExpr`, `RulemlTerm`, `RulemlSlot`, `RulemlBinding`, `RulemlFormula`, `RulemlPerformative` and `RulemlRead`: the term/formula tree, performative union and reader result appear only in the reader's signatures, the adapter that consumes them, the suites and the package barrel, so the census sees no cross-file caller -- the same position the other reader result types occupy.\" Update (round 203): the wikitext and DSN readers added `src/ingestion/text/wikitext.ts` and `src/ingestion/text/dsn.ts` with their adapters under `src/ingestion/adapters/text/`. `readWikitext` and `readDsn` are called by the adapters and the suites, `looksLikeWikitext` and `looksLikeDsn` by the adapters, and `wikitextAdapter` / `dsnAdapter` by the registry like the other 41, so no runtime reader entry is orphaned. The six new names are `WikitextArgument`, `DsnForm`, `DsnCategory`, `DsnRead`, `categoryOf` and `isSecretKey`: the argument and descriptor shapes appear only in the readers' signatures, the adapters, the suites and the package barrel, while `categoryOf` and `isSecretKey` are called from `readDsn` in the same file and by the DSN suite -- the census counts neither a same-file reference nor a test, the same position the other reader result types occupy."
    ),
    "ingestion-assembly-surface": (
        "The public types and binding names of `@agentix-e/cortex-ingestion`'s assembly layer, "
        "landed in rounds 170-174: `LearningConfig`, `LearningStage`, `LearningRefusal`, "
        "`LearningAssembly`, `LearningOutcome`, `GroundingStage`, `GroundingRefusal`, "
        "`GroundingAssembly`, `GroundingOutcome`, `ConsistencyInput`, `ConsistencyOutcome`, "
        "`ConsistencyRefusal`, `EdgeFinding`, `FactFinding`, `ClosureOptions`, "
        "`ClosureAssembly`, `ClosureOutcome`, `DocumentDiff`, `UnreadShapeReading`, "
        "`ShapeCheckOptions`, `ShapeCheckAssembly`, `ShapeCheckOutcome`, `AnswerPlanInput`, "
        "`CERTIFICATE_BINDINGS`, `Certificate`, `CertificateBindingName`, `CertificateBindings`, "
        "`CertificateBindingsOutcome`, `CertificateEvidence`, `CertificateProblem`, "
        "`CertificateRefusal`, `CertificateVerdict`, `PairedGateOptions`, `PairedGateOutcome`, "
        "`ProposalAssembly`, `ProposalInput` and `ProposalPolicy`. They name what the assembly "
        "seams take and return, so a host or a playground reads the refusal stage, the gate "
        "findings, the certificate bindings and the report without re-declaring a structural "
        "copy; the census counts lexical references from non-test, non-barrel source files, and "
        "a type that appears only in its own signatures, in the assembly functions' signatures "
        "and in the public barrel has no caller to count -- the same position "
        "`ingestion-spi-surface` occupies. `CERTIFICATE_BINDINGS` is the one runtime constant in "
        "this group: it is the closed nine-name list a checker iterates, so the order a "
        "certificate lists and a checker checks cannot drift, and its readers today are the "
        "certificate suite and the README example. The runtime functions all have callers: "
        "`assembleLearning`, `compileDeclaredOntology`, `foldDeclaredQuads`, "
        "`assembleGrounding`, `termMentions`, `assembleConsistency`, "
        "`materializeDeclaredClosure`, `diffDeclaredDocuments`, `assembleShapeCheck`, "
        "`compileDeclaredMetric`, `chooseDeclaredTier`, `admitDeclaredOperation`, "
        "`assembleAnswerPlan`, `assemblePairedGate`, `assembleProposal`, "
        "`certificateBindingsOf`, `decideDeclaredProposal`, `sealCertificate` and "
        "`verifyCertificate` are called by `tools/cortex-ingest.mjs`, and `declareChunkDocuments` "
        "by `learning.ts`; `compileOntology` and `foldNamedGraphs` stay the only authorities on "
        "gate 1's model compile and fold, `checkFact` / `checkEdge` / `buildKnowledgeUnit` on "
        "gate 2, `materializeRlGuarded` / `diffDocuments` / `fingerprintQuads` on gate 3, "
        "`readShapesGraph` / `validateShapes` on gate 4, `compileMetric` / `chooseTier` / "
        "`planAnswer` / `admitOperation` on gate 5 and `createProposal` / `decide` / "
        "`signEvidence` / `verifyEvidence` / `admitPairedGate` / `readPairs` / `verifyLedger` on "
        "gate 6. In-tree readers of the types are the assembly suites (`assembly.test.ts` 11 "
        "tests, `grounding.test.ts` 8 tests, `gate-one.test.ts` 6 tests, `consistency.test.ts` 6 "
        "tests, `closure.test.ts` 7 tests, `shapes.test.ts` 5 tests, `query.test.ts` 11 tests, "
        "`certificate.test.ts` 23 tests) and the package README; recorded as debt rather than "
        "deleted because removing `export` from a type in a published signature would make the "
        "signature unnameable, and the day a playground route consumes the outcomes or the "
        "certificate bindings directly the group shrinks."
    ),
    "playground-surface": (
        "The published surface of `@agentix-e/cortex-playground`, landed in round 175 as the E6 portal slice: the closed component catalogue (`COMPONENT_KINDS`, `BADGE_TONES`, `COMPONENT_CATALOGUE`, `escapeHtml`, `validateComponent`, `renderComponent`), the capability-map projection (`CAPABILITY_STATES`, `capabilityTile`, `capabilityTiles`, `capabilityMapComponent`) and the approval token (`APPROVAL_DECISIONS`, `APPROVAL_KIND`, `EMPTY_APPROVAL_STATE`, `signApproval`, `verifyApprovalToken`, `applyApproval`), with the type names a host reads off a verdict, a tile, a problem or a state. A type that appears only in its own signatures, in the public barrel and in the 43-test suite has no caller for the census to count -- the position `ingestion-spi-surface` and `ingestion-assembly-surface` occupy. `renderPortalPage` is the one runtime export whose only caller today is the README's manual example (`manual:check` compiles 11 pages / 92 examples); the other runtime functions have test callers only (`capability-map.test.ts` reads the committed ledger and checks each tile equals its row, `components.test.ts` breaks every refusal kind, `approval.test.ts` replays a token and `portal.test.ts` refuses the page around a refused tile). Recorded as debt rather than deleted because removing `export` from a type a published signature names would make the signature unnameable, and the day a browser route or an MCP surface calls the catalogue and the approval queue the runtime part of this group gains product callers. Update (round 178): the durable queue and the HTTP/SSE transport added the pure queue exports (`APPROVAL_QUEUE_VERSION`, `emptyQueue`, `enqueueApproval`, `parseQueue`/`serialiseQueue`, `resolveApproval`, `pendingApprovals`) and the Node entry's (`openQueueFile`, `createPlaygroundHandler`, `resumeRefusalStatus`, `startPlaygroundServer`, `MAX_BODY_BYTES`), with the type names a host reads off a problem, an outcome or a server option (`ApprovalQueue`, `QueueEntry`, `QueueStatus`, `QueueProblem`, `QueueProblemKind`, `EnqueueOutcome`, `ResolveOutcome`, `ResolvedQueueEntry`, `PlaygroundServerOptions`, `PlaygroundListenOptions`, `RunningPlayground`). `enqueueApproval` and `resolveApproval` are called by `src/node/server.ts`; `parseQueue`, `serialiseQueue` and `emptyQueue` by `src/node/store.ts`; `openQueueFile`, `startPlaygroundServer` and the tile projection by `tools/playground-server.mjs`, which the server suite runs against a real socket. The remaining names are the published contract a host or browser client reads and are exercised by `queue.test.ts`, `store.test.ts` and `server.test.ts` (42 tests added). Update (round 179): memory cards and the dual-store sync added the card model and merge contract (`CARD_REPLICA_VERSION`, `MemoryCard`, `CardStamp`, `CardSeen`, `CardReplica`, `CardDraft`, `CardProblem`, `CardProblemKind`, `CardWriteOutcome`, `ConflictResolution`, `CardConflict`, `SyncReport`, `MergeOutcome`) in `src/cards.ts`. The runtime exports all have product callers (`putCard`, `forgetCard`, `mergeCardReplicas`, `parseCardReplica` are called by `src/node/server.ts`; `parseCardReplicaText`, `serialiseCardReplica`, `emptyCardReplica` by `src/node/card-store.ts`; `cardsComponent` by `src/portal.ts`; `renderCardsPage` by the `GET /cards` route) and the card-store names (`openCardFile`, `CardStore`) by `tools/playground-server.mjs`; the types and the version constant are the contract a browser client or host names and are exercised by `cards.test.ts`, `cards-view.test.ts`, `card-store.test.ts`, `server.test.ts` and `test_playground_server.py` (33 tests added). Update (round 180): the extractive knowledge question added `src/qa.ts` and `src/qa-view.ts` plus the page and route. `askKnowledge` is called by the `POST /api/qa` route and `qaComponent` by `src/portal.ts`; `QA_MIN_TERM_LENGTH`, `QA_MAX_HITS`, `QA_MAX_CITATIONS`, `QaHit` and `QaOutcome` are the published cap constants and result types exercised by `qa.test.ts` and `qa-view.test.ts`, and `renderQaPage` is the host-facing page renderer those tests pin (the server route answers JSON, not the page) -- recorded as orphans rather than deleted because a host embedding the portal renders the same page. Update (round 182): the browser card vault added `src/card-vault.ts`: `openCardVault` is the vault constructor the host page calls, `CARD_VAULT_TABLE` is the default row table, and `CardVaultBackend`, `CardVaultOptions` and `CardVault` are the port and handle types a host names; the census counts lexical references from non-test, non-barrel source files, so these five are recorded as orphans like the rest of the published surface. Two earlier orphans left the list because `card-vault.ts` imports them: `CardWriteOutcome` and `MergeOutcome` are now referenced by the vault method signatures. Update (round 183): the cross-tab lock added `webLockPort`, `CardVaultLock` and `WebLockManagerLike` to `src/card-vault.ts`; the browser probe composes `webLockPort` with `navigator.locks` through the built entry, and the two types describe the lock port in the options and the manager adapter -- recorded as orphans like the rest of the published surface. Update (round 184): the capability map became an export source: `capabilityGraph` in `src/node/server.ts` projects the committed ledger tiles as RDF quads and `GET /api/export` renders that graph through `@agentix-e/cortex-export` with `?format=` / `Accept` content negotiation and `?variant=` selection; `capabilityGraph` is called by the same file's route handler, which the census does not count as a caller (same-file references), and the server suite drives every refusal (unknown format, non-graph format, unknown variant, 406). It is exported so the graph projection can be reused and tested on its own, and recorded here for the same reason `renderPortalPage` is: its callers are an HTTP route in the same module and the tests. Update (round 185): the upload-to-export transfer added `src/transfer.ts`: `convertUpload` is called by the `POST /api/convert` route and `toExportInput` by `convertUpload` (same-file, so the census does not count it), while `ConvertReading` and `ConvertRefusal` are the result and refusal types a host or the server route names -- exported from the barrel and the node entry and recorded as orphans like the rest of the published surface. The server suite drives the route's four failure shapes and its content negotiation, and `tools/w3c-rdf-suite.py` converts 414 W3C eval result files through `convertUpload`. Update (round 189): the studio page added `src/studio.ts` (`renderStudioPage`, `renderStudioErrorPage`, called by the `GET /studio`, `POST /upload` and `POST /convert` routes; `STUDIO_CSP` and `StudioPageOptions` are the page's policy constant and options type, read by the studio suite and named in `renderStudioPage`'s signature) and `src/node/multipart.ts` (`parseMultipart`, called by the server's `readStudioForm`; `MultipartPart` and `MultipartReading` are named in the parser's signature and at the server call site). The two orphans are the policy constant and the options type: both are part of the page's published surface a host or a test names directly, the same position `renderPortalPage` and its page type occupy. Update (round 194): the vocabulary and shape portals added `src/structured.ts` (`readStructured`, called by `readVocabulary` and `readShapes`; `StructuredReading` is named in its signature and in both readers), `src/vocabulary.ts` (`readVocabulary`, called by the `GET`/`POST /vocabulary` and `POST /api/vocabulary` routes; `vocabularyOf` is the pure label projection called by `readVocabulary` and the suites; `VocabularyProjection` is its return type, and `VocabularyScheme`/`VocabularyCollection`/`VocabularyConcept`/`VocabularyReading` are named across `vocabulary-view.ts`, `portal.ts` and the routes), `src/shapes.ts` (`readShapes`, called by the `/shapes` routes; `shapesOf` is its pure projection; `ShapesProjection`, `ShapeParameter`, `ShaclShapeView` and `ShapesReading` are named in those signatures and the views) and the two view modules `src/vocabulary-view.ts` (`vocabularyComponent`) and `src/shapes-view.ts` (`shapesComponent`). The six orphans in this group are `StructuredReading`, `VocabularyProjection`, `ShapeParameter`, `ShapesProjection`, `vocabularyOf` and `shapesOf`: the three projection types exist only in the pure functions' signatures, and the two projection functions are called from their own module and the suites, so the census (which counts cross-file callers) sees no caller outside the declaring file -- the same position `parseMultipart`'s companion types occupy above. Update (round 195): the OKF concept page added `src/okf.ts` (`okfOf`, `OkfProjection`, `OkfVerifiedEvent`), `src/okf-view.ts` (`okfComponent`) and the `/okf` routes. `readOkf` is called by the `GET`/`POST /okf` and `POST /api/okf` routes and `okfComponent` by `portal.ts`; `okfOf` is the pure label projection called by `readOkf` and the suites (the same position as `vocabularyOf`/`shapesOf`), while `OkfProjection` and `OkfVerifiedEvent` appear only in the projection's signature and the view's event list, so the census sees no cross-file caller. Update (round 196): the R2RML mapping page added `src/r2rml.ts` (`r2rmlOf`, `R2rmlProjection`, `R2rmlTermMapKind`, `R2rmlJoin`, `R2rmlReference`, `R2rmlSkip`, `R2rmlTable`, `R2rmlTableUpload`, `R2rmlTablesReading`), `src/r2rml-view.ts` (`r2rmlComponent`) and the `/r2rml` routes. `readR2rml`, `readR2rmlTables` and `materializeR2rml` are called by the `GET`/`POST /r2rml`, `POST /api/r2rml` and studio routes; `r2rmlComponent` by `portal.ts`; `r2rmlOf` is the pure label projection called by `readR2rml` and the suites (the same position as `okfOf`/`vocabularyOf`/`shapesOf`), and the eight remaining names are the projection, term-map, join, reference, skip, table and upload types that appear only in the projection's signatures, the view and the node routes, so the census sees no cross-file caller. Update (round 197): the RIF rule page added `src/rif.ts` (`rifOf`, `RifProjection`, `RifQuantifier`, `RifSyntax`, `RifPairView`, `RifRuleView`, `RifFactView` and their sibling view types), `src/rif-view.ts` (`rifComponent`) and the `/rif` routes. `readRif` is called by the `GET`/`POST /rif` and `POST /api/rif` routes, `rifComponent` by `portal.ts`, and `rifOf` is the pure label projection called by `readRif` and the suites (the same position as `r2rmlOf`/`okfOf`/`vocabularyOf`/`shapesOf`). The remaining orphaned names in this group are `RifQuantifier`, `RifSyntax`, `RifPairView`, `RifRuleView`, `RifFactView`, `RifProjection` and `rifOf`: the projection and sentence types appear only in the projection's signatures, the view module and the node routes, so the census sees no cross-file caller. Update (round 198): the SWRL rule page added `src/swrl.ts` (`swrlOf`, `SwrlProjection`, `SwrlSyntax`, `SwrlVarView`, `SwrlIndView` and their sibling view types), `src/swrl-view.ts` (`swrlComponent`) and the `/swrl` routes. `readSwrl` is called by the `GET`/`POST /swrl` and `POST /api/swrl` routes, `swrlComponent` by `portal.ts`, and `swrlOf` is the pure label projection called by `readSwrl` and the suites (the same position as `rifOf`/`r2rmlOf`/`okfOf`). The remaining orphaned names in this group are `SwrlSyntax`, `SwrlVarView`, `SwrlIndView` and `SwrlProjection`: the syntax union and projection types appear only in the projection's signatures, the view module and the node routes, so the census sees no cross-file caller. Update (round 199): the XTM topic-map page added `src/xtm.ts` (`xtmOf`, `XtmProjection`, `XtmVersionView`, `XtmRefKindView`, `XtmRefView`, `XtmNameView`, `XtmOccurrenceView`, `XtmTopicView`, `XtmRoleView`, `XtmAssociationView`), `src/xtm-view.ts` (`xtmComponent`) and the `/xtm` routes. `readXtm` is called by the `GET`/`POST /xtm` and `POST /api/xtm` routes, `xtmComponent` by `portal.ts`, and `xtmOf` is the pure label projection called by `readXtm` and the suites (the same position as `swrlOf`/`rifOf`). The remaining orphaned names in this group are `XtmProjection`, `XtmVersionView` and `XtmRefKindView`: the projection and the version/reference-kind unions appear only in the projection's signatures, the view module and the node routes, so the census sees no cross-file caller. Update (round 200): the Common Logic page added `src/clif.ts` (`clifOf`, `ClifProjection`, `ClifSyntaxView`, `ClifModuleView`, `ClifTermView`, `ClifBindingView`, `ClifFormulaView`, `ClifSentenceView`, `ClifReading`), `src/clif-view.ts` (`clifComponent`) and the `/clif` routes. `readClif` is called by the `GET`/`POST /clif` and `POST /api/clif` routes, `clifComponent` by `portal.ts`, and `clifOf` is the pure label projection called by `readClif` and the suites (the same position as `xtmOf`/`swrlOf`/`rifOf`). The remaining orphaned names in this group are `ClifSyntaxView`, `ClifModuleView` and `ClifProjection`: the syntax union, module header view and projection appear only in the projection's signatures, the view module and the node routes, so the census sees no cross-file caller. Update (round 201): the BioPAX pathway page added `src/biopax.ts` (`biopaxOf`, `BiopaxProjection`, `BiopaxLevelView`, `BiopaxPropertyView`, `BiopaxEntityView`, `BiopaxReading`), `src/biopax-view.ts` (`biopaxComponent`) and the `/biopax` routes. `readBiopax` is called by the `GET`/`POST /biopax` and `POST /api/biopax` routes, `biopaxComponent` by `portal.ts`, and `biopaxOf` is the pure label projection called by `readBiopax` and the suites (the same position as `clifOf`/`xtmOf`). The remaining orphaned names in this group are `BiopaxLevelView` and `BiopaxProjection`: the level union and the projection appear only in the projection's signatures, the view module and the node routes, so the census sees no cross-file caller. Update (round 202): the RuleML rule page added `src/ruleml.ts` (`rulemlOf`, `RulemlProjection`, `RulemlFormulaKindView`, `RulemlVarView`, `RulemlIndView`, `RulemlDataView`, `RulemlSkolemView`, `RulemlRestView`, `RulemlExprView`, `RulemlActBlockView`, `RulemlPerformativeBlockView`, `RulemlBlockView`) and `src/ruleml-view.ts` (`rulemlComponent`). `readRuleml` is called by the `GET`/`POST /ruleml` and `POST /api/ruleml` routes, `rulemlComponent` by `portal.ts`, and `rulemlOf` is the pure label projection called by `readRuleml` and the suites (the same position as `biopaxOf`). The remaining orphaned names in this group are `RulemlProjection`, `RulemlFormulaKindView`, `RulemlVarView`, `RulemlIndView`, `RulemlDataView`, `RulemlSkolemView`, `RulemlRestView`, `RulemlExprView`, `RulemlActBlockView`, `RulemlPerformativeBlockView`, `RulemlBlockView` and `rulemlOf`: the projection and its view/variant unions appear only in the projection's signatures, the view module and the node routes, so the census sees no cross-file caller.\" Update (round 203): the Wikitext and DSN pages added `src/wikitext.ts` (`readWikitext`, `wikitextOf`, `WikitextProjection`, `WikitextReading` and their view types) and `src/dsn.ts` (`readDsn`, `dsnOf`, `DsnProjection`, `DsnReading`, `DsnCategoryView` and their view types), wired in `src/wikitext-view.ts` and `src/dsn-view.ts`. `readWikitext` and `readDsn` are called by the `GET`/`POST /wikitext`, `GET`/`POST /dsn` and `POST /api/wikitext`, `POST /api/dsn` routes, `wikitextComponent` and `dsnComponent` by `portal.ts`, and `wikitextOf` / `dsnOf` are the pure label projections called by `readWikitext` / `readDsn` and the suites (the same position as `rulemlOf`). The remaining orphaned names in this group are `WikitextProjection`, `DsnProjection`, `DsnCategoryView`, `wikitextOf` and `dsnOf`: the projections and the category union appear only in the projection signatures, the view modules and the node routes, so the census sees no cross-file caller. Update (round 204): the three server-side SVG drawings and the SHACL validation page added `src/svg.ts` (`numberText`, `fitText`, `localName`, `svgDocument`, `SvgDocumentOptions`), `src/vocabulary-svg.ts` (`vocabularyTreeSvg`, `VocabularyTreeView`, `MAX_TREE_CONCEPTS`), `src/xtm-svg.ts` (`xtmMapSvg`, `XtmMapView`, `MAX_MAP_TOPICS`, `MAX_MAP_ASSOCIATIONS`), `src/validation.ts` (`readValidation`, `validationOf`, `termText`, `ValidationUpload`, `ValidationInput`, `ValidationResultView`, `ShapeFocusView`, `ValidationReading`), `src/validation-view.ts` (`validationComponent`) and `src/validation-svg.ts` (`validationReportSvg`, `ValidationReportView`, `MAX_REPORT_RESULTS`), with the `GET`/`POST /validate` and `POST /api/validate` routes and the studio form. `svgDocument` is called by all three drawings, `fitText`, `localName` and `numberText` by the tree, map and report modules, `vocabularyTreeSvg` and `xtmMapSvg` by the vocabulary and topic-map page renderers in `portal.ts`, `validationReportSvg` and `validationComponent` by `renderValidationPage`, and `readValidation` by the validation routes and the suites. The twelve orphaned names are `termText`, `validationOf`, `MAX_TREE_CONCEPTS`, `MAX_MAP_TOPICS`, `MAX_MAP_ASSOCIATIONS`, `MAX_REPORT_RESULTS`, `SvgDocumentOptions`, `VocabularyTreeView`, `XtmMapView`, `ValidationInput`, `ValidationUpload` and `ValidationReportView`: `termText` is called by `validationOf` in the same file and by its suite, `validationOf` by `readValidation` in the same file and by the suite, and the cap constants and the view/upload types appear only in their modules' signatures, the node routes and the suites -- the same position the earlier view types occupy. No runtime renderer is orphaned: each is reached by a page renderer or a route. Update (round 205): the universal chunk inspector and the optional HTTP Basic gate added `src/chunks.ts` (`readChunks`, `previewChunkText`, `chunksComponent`, `MAX_CHUNK_ROWS`, `CHUNK_TEXT_PREVIEW`, `ChunkField`, `ChunkRow`, `ChunksAccepted`, `ChunksRefused`) and `src/node/auth.ts` (`authorizePortal`, `portalChallenge`, `assertPortalBinding`, `DEFAULT_PORTAL_REALM`, `PortalAuth`, `PortalCredential`), with the `GET`/`POST /chunks` and `POST /api/chunks` routes and the studio form. `readChunks` and `chunksComponent` are called by the page renderer and routes, `previewChunkText` by the page, `authorizePortal`, `portalChallenge` and `assertPortalBinding` by the server; four names are orphans: `ChunksAccepted` and `ChunksRefused` appear only in `ChunksReading`, the page signature and the barrel, `DEFAULT_PORTAL_REALM` only in `portalChallenge`'s fallback and the tests, and `PortalCredential` only inside `PortalAuth`'s signature. Update (round 206): scoped credentials, tenant marking, the batch reader and the rate limiter added `src/node/auth.ts` (`DEFAULT_PORTAL_SCOPES`, `authenticatePortal`, `hasPortalScope`, `PortalIdentity`, `PortalScope`), `src/tenant.ts` (`PORTAL_TENANT`, `portalTenant`), `src/batch.ts` (`MAX_BATCH_FILES`, `readBatch`, `batchComponent`, `BatchReading`, `BatchUpload`) and `src/node/limits.ts` (`createRateLimiter`, `PortalLimits`, `RateLimitVerdict`, `RateLimiter`). `authenticatePortal` is called by the server gate, `hasPortalScope` by the scope check, the tenant names by every reader and the batch names by the batch routes and page. Six exported names have no caller outside their own module: `DEFAULT_PORTAL_SCOPES` is the fallback `identityOf` returns and `PORTAL_TENANT` the fallback `portalTenant` returns (both public so a host can compare against the same defaults), `PortalIdentity` and `PortalScope` appear only in signatures, `RateLimitVerdict` is `RateLimiter`'s return type and `RateLimiter` only the return type of `createRateLimiter`; `authorizePortal` lost its production caller when the server moved to `authenticatePortal` and stays as the boolean gate predicate hosts already import. Update (round 207): the SHACL report serialiser (`reportQuads` in `cortex-core`) and the report download route added `VALIDATION_REPORT_FORMATS`, `ValidationReportFormat`, `ValidationReportExport` and `validationReportOf` to `src/validation.ts`. `reportQuads` has a production caller in `validation.ts`, and `validationReportOf` is the pure entry `readValidationReport` delegates to after decoding; the format list and the two type names are the public vocabulary of that route (the form's `Answer` select, the response headers and the exported result), so they appear only in their own module, the barrel and the tests, the same position the round-206 types occupy. Update (round 208): the stateless graph editor added `src/graph-edit.ts` (`MAX_GRAPH_ROWS`, `graphEditOf`, `graphEditTextOf`, `readGraphEdit`, `graphEditComponent`, `GraphEditUpload`, `GraphEditInput`, `GraphEdits`, `GraphEditTriple`, `GraphEditRow`, `GraphEditReading`) and the `GET`/`POST /graph-edit` and `POST /api/graph-edit` routes. `readGraphEdit` is called by both routes, `graphEditTextOf` by the carrier branch of both routes, `graphEditComponent` by `renderGraphEditPage`, and `MAX_GRAPH_ROWS` by the page renderer; three names have no cross-file caller: `graphEditOf` is the pure projection `readGraphEdit` delegates to after decoding (the same position as `validationOf`), and `GraphEditUpload` and `GraphEditInput` appear only in the reader and projection signatures. Update (round 209): the proposal slice added `src/proposal.ts` and its fifteen uncalled exports. Called across files: `proposalOf`, `putProposal`, `decideProposalBook`, `proposalCard`, `proposalDigest` (server), `parseProposalBook`, `serialiseProposalBook`, `emptyProposalBook` (`node/proposal-store.ts`), `proposalComponent` (`portal.ts`). The remaining names are the module's own vocabulary and pure transition: `decideProposal` is the single-proposal transition `decideProposalBook` delegates to, `proposalId` derives the id inside `proposalOf` and is recomputed in the parse check, and `PROPOSAL_BOOK_VERSION`, `PROPOSAL_STATUSES`, `PROPOSAL_DECISIONS`, `ProposalStatus`, `ProposalDecision`, `ProposalRequest`, `ProposalReply`, `ProposalProblem`, `ProposalProblemKind`, `ProposalOutcome`, `DecisionOutcome`, `PutOutcome`, `DecideOutcome` are the closed vocabulary and outcome unions of that module, exported beside the transitions the same way the queue and card modules export theirs. Update (round 210): the review-authority slice added the approval edit to `src/proposal.ts` and the `decide` scope to the gate. `effectiveAnswer` and `effectiveCitations` are called by the portal page. The three new orphan names have no cross-file caller: `amendmentDigest` is called inside `decideProposal` and in the parse check of `parseProposal`, `ProposalAmendment` appears only in the `Proposal` type and the parser, and `ProposalEdit` is the caller-facing shape of the `edit` argument that the HTTP layer passes untyped so the transition can name a bad shape. `decide` is a member of the closed `PortalScope` union whose values `server.ts` compares. Update (round 211): the batch convert and batch validation slice added `batchConvert`, `batchConvertComponent`, `BatchConvertFile` and `BatchConvertReading` to `src/batch.ts`, `validationBatchOf`, `readValidationBatch`, `BatchValidationFile` and `BatchValidationReading` to `src/validation.ts`, `batchValidationComponent` to `src/validation-view.ts` and the two page renderers `renderBatchConvertPage` and `renderBatchValidationPage` to `src/portal.ts`. `batchConvert` and `readValidationBatch` are called by the HTML and JSON routes, `batchConvertComponent` and `batchValidationComponent` by the page renderers, and the two page renderers by the server routes. One new runtime name is an orphan: `validationBatchOf` is the pure half `readValidationBatch` delegates to after decoding (the same position as `validationOf`), called by its module and the suite only. The four reading types (`BatchConvertFile`, `BatchConvertReading`, `BatchValidationFile`, `BatchValidationReading`) are named in the reader signatures, the view modules and the portal page renderers only, so the census sees no cross-file caller. Update (round 212): the approve-with-edits amendment and proposal expiry added `amendment` to the AG-UI resume payload in `src/agui.ts` (`ResumeAmendment` named in `ResolvedResume` and `resumeAmendment`, read back by the approval decision route), `expiresAt` to `src/proposal.ts` (`proposalOf`, `withoutExpiry` in the replay comparison, the `expired` problem, `PROPOSAL_BOOK_VERSION` 3) and `proposalTtlMs` to `src/node/server.ts` (the option that stamps both the proposal and its approval ask). `resumeAmendment` is called by the approval decision route, `withoutExpiry` and `readAmendment` from their own modules and the suites. One new export is an orphan: `ResumeAmendment` is the payload shape of the optional `amendment` field on `ResolvedResume`, named in that union and in `resumeAmendment`'s signature only, so the census sees no cross-file caller -- the same position the other published types occupy. `expiresAt` and `proposalTtlMs` are fields and options of existing types rather than exports."
    ),
    "export-surface": (
        "The published surface of `@agentix-e/cortex-export`, the serialisation package landed in round 184. "
        "Its runtime entry points all have callers: `exportKnowledge`, `exportMetadata` and `negotiate` are called "
        "by `packages/cortex-playground/src/node/server.ts` (`GET /api/export`), `EXPORT_FORMATS` is read by the "
        "same route through `exportMetadata()`, `tools/__tests__/test_export_interop.py` drives the dist entry, "
        "and `tools/manual-examples.mjs` compiles the package README example. The 48 names here fall into three "
        "groups, each in the position `ingestion-spi-surface` and `ingestion-assembly-surface` occupy because "
        "the census counts lexical references from non-test, non-barrel source files only. First, the declared "
        "shapes a host names to build an input or read a refusal: `NamedGraph`, `SelectRow`, `ShaclNodeKind`, "
        "`ShaclProperty`, `ShaclShape`, `SkosConcept`, `OboTypedef`, `RenderedExport`, `ExportErrorCode`, "
        "`NegotiatedExport`, `AcceptRange`, `TurtleRenderOptions`, `Characteristic`, `OwlAnnotation`, `OwlClass`, "
        "`OwlIndividual`, `OwlModel`, `OwlProperty` and `OwlPropertyKind`. They are the members of `ExportInput` "
        "and `ExportArtifact` and of the OWL model an OWL renderer reads; a type that appears only in its own "
        "signatures and in the public barrel has no caller to count. Second, the per-format renderers and their "
        "helpers: `turtleTriples`, `ntriplesDocument`, `nquadsDocument`, `rdfxmlDocument`, `jsonldDocument`, "
        "`renderOwlFunctional`, `renderOwlXml`, `renderOwlManchester`, `extractOwlModel`, `skosDocument`, "
        "`skosQuads`, `shaclDocument`, `shaclQuads`, `sparqlJsonDocument`, `sparqlXmlDocument`, "
        "`sparqlCsvDocument`, `sparqlTsvDocument`, `csvDocument`, `tsvDocument`, `checkTable`, `okfFiles`, "
        "`oboFlatDocument` and `oboGraphsDocument`. Each is called by its module's own `Exporter` entry or by a "
        "sibling function in the same file, which the census does not count as a caller, and is exported because "
        "the suite drives one syntax rule in isolation -- the `census-tool-public-api` position: TypeScript has no "
        "package-private visibility. `EXPORTERS` is the format-to-renderer table `exportKnowledge` reads; it is "
        "exported so the registry suite can assert every catalog format has exactly one entry. Third, the shared "
        "prefix helpers `DEFAULT_PREFIXES`, `checkPrefixes` and `shortenIri`, which are the prefix map and its "
        "validation and shortening used by the Turtle-family renderers and exercised directly by the term and "
        "registry tests. Importing `BlankNode` from `@agentix-e/cortex-core/ontology` gives that core type a "
        "non-test caller, which is why `cortex-core: BlankNode` left the ledger in this round. Recorded as debt "
        "rather than de-exported for the reason `export-surface.test.ts` states: removing `export` from a "
        "declaration that appears in a published signature would make the signature unnameable, and the day a "
        "host-facing CLI or portal route calls one renderer directly the runtime part of this group gains a "
        "product caller."
        " Update (round 185): OKF v0.3 trust signals added `OkfSource`, `OkfUsageWindow`, `OkfGenerated`, "
        "`OkfVerificationRecord`, `OkfStatus` and `OkfLogEntry` to `src/model.ts`, and the 21st format added "
        "`oboGraphsYaml`/`oboGraphsYamlExporter` beside `oboGraphsDocument` in `src/formats/obo.ts`. The "
        "five types appear only in `OkfConcept`/`OkfInput` and in the exporter that serialises them, the same "
        "position the earlier value types occupy; `oboGraphsYaml` is the YAML block renderer called by its "
        "exporter and the shared `graphLabelTerm` helper (called by the N-Quads and TriG renderers for a "
        "`_:label` graph name) has non-test callers, so only the renderer's own export is an orphan."
    ),
    "layered-memory-api": "The L2 record contract and the zero-cost producer of `DESIGN-LAYERED-MEMORY.md` T2. `extractiveSessionSummary` is the no-model summary \u00a77 asks a paid producer to be paired against: deterministic, provenance-carrying and bounded by a declared character ceiling. `createLazySessionSummaries` is the `(sessionId, promptVersion)` memo the design specifies -- single-flight, failure not memoised, and every returned record checked for key, prompt version, non-empty provenance and a text that is not blank -- with `erase(sessionId)` as the one forgetting hook it owns. `LayerFailure` and the `LayerError` / `LayerErrorKind` / `DerivedRecord` / `SessionSummary` / `MemoryLayer` shapes are what a host names to catch a refusal by `kind` instead of matching a message. Their only in-repo readers are `layers.test.ts` (24 tests, 100/100/100/100) and the public-entry import, because the layer is not wired into the prompt yet: \u00a76 refuses a layer that cannot show an erasure surface and isolation, and that wiring is the next T2 step. Recorded as debt rather than deleted because deleting them would delete the baseline a paired reading needs; the day the partition and erasure surface land, these gain product callers and the group shrinks. Update (T2 remainder, T4, 2026-12-24): `extractiveProfiles` is the deterministic L3 fold (declared atom kinds only, ordered union of atom provenance as `sourceTurnIds`, printed atom ids in `sourceAtomIds`, no model call); every derived record also reports `promptDigest` (FNV-1a of the producer prompt, never the text); `createLazySessionSummaries` accepts a `createLayerTrace` for pre-call quota admission (`maxCalls`, `maxChars`, `maxCostCny`) and content-free events; `createLayeredSummaryStore` and `createLayeredProfileStore` are isolation-filtered `TextEraser` surfaces and both are registered in `DisclosureSession`'s erasure census (`summaries` and `profiles` on `ErasureRecord`), so the erasure path is a product caller; `partitionedBuildPrompt` can relocate the exact `routeInstructions` bytes into the stable prefix while `buildPrompt` stays byte-identical; readers are `layers.test.ts`, `layer-prompt.test.ts`, `layer-store.test.ts`, `layer-trace.test.ts` (62 tests, 100/100/100/100 across the four files), the erasure suites and the compiled manual sections \u00a76.14.4/\u00a76.14.5. Update (model producer, 2026-12-24): `createModelSessionSummarizer` is the opt-in L2 model producer (`llm-summary-v1:<model>` default memo version, `promptDigest` over version and template, provenance for printed turns, refusals as `LayerFailure`, signal forwarded to `LLM.complete` which now cancels the transport); its readers are `layer-model.test.ts` (13 tests, 100/100/100/100), the public-entry import and manual section 6.14.6, and the product default remains the extractive producer until a lazy rollout cap is registered.",

    "host-integration-api": (
        "The host integration contract added for issue #8: deterministic corpus snapshots "
        "(`snapshotCorpus`, `snapshotBodyJson`, `snapshotDigest`, `verifyCorpusSnapshot`, "
        "`assertCorpusSnapshot`, `restoreCorpusSnapshot`, `CORPUS_SNAPSHOT_SCHEMA` and their types) "
        "and the reference in-memory adapter `MemoryStorage` with its options type. Both are "
        "host-facing API: the snapshot helpers are called by the `Corpus.snapshot()/verifySnapshot()/"
        "restore()` methods inside `corpus.ts` and the census does not count a same-file reference as "
        "a caller, and `MemoryStorage` is instantiated by a host application through the "
        "`@agentix-e/cortex-storage/memory` subpath, just like `PgStorage` in the catch-all group. "
        "The compiled manual examples in `docs/HOST-INTEGRATION-CONTRACT.md` and the unit suites are "
        "their only in-tree readers. Recorded rather than deleted because deleting them would delete "
        "the contract the issue asked for."
    ),
    "census-tool-public-api": (
        "The census module's own exports. Three of them (`censusPackage`, `buildCensusReport`, "
        "`listOrphans`) are called by tools/export-census.mjs and so are already counted. The rest "
        "are internal seams extracted for direct unit testing: `extractExportedSymbols`, "
        "`countCallers`, `identifierPattern`, `isTestFile`, `isInstrumentFile` and friends exist so a test can drive "
        "one rule in isolation instead of round-tripping through the CLI. They are exported "
        "because TypeScript has no package-private visibility. This is the one place where an "
        "orphan is a deliberate design choice rather than debt, and it is recorded as debt anyway "
        "so the number stays honest."
    ),
    "browser-storage-surface": (
        "The browser storage surface added in implementation step 3: `openBrowserStorage`, "
        "`openOpfsStorage`, `IdbStorage`, the tier and refusal types, and the error classes that "
        "tell a caller which tier it got and why. Every one of these is called -- by the browser, "
        "from an application, not from TypeScript in this repository: the only exerciser here is "
        "`test/browser/probe.mjs`, which drives the **built** package in a real Chromium, and the "
        "census counts non-test callers by design. So the orphan count for this group measures the "
        "absence of a shipped application, not the absence of a caller, and the evidence for "
        "`openOpfsStorage` in particular is 24 named assertions plus a digest that survives a "
        "browser restart. Two of these ARE reachable from `src/index.ts`'s subpaths and are how a "
        "consumer's bundler finds them; if this package ever ships an application of its own, this "
        "group should shrink to nothing and that shrinkage is the signal to look for."
    ),
    "ablation-and-diagnostic-surface": (
        "The ablation and diagnostic instrumentation. Roadmap-adjacent: the audit of "
        "AUDIT-B7-ANNOTATION-PRODUCER.md found that several of these features were built, tested "
        "and never wired, which is why they are orphans. They are recorded rather than deleted "
        "because the roadmap may still wire them; each must be adjudicated by a roadmap item, not "
        "by this ledger."
    ),
    # Appended in place: the ledger is a snapshot, and a snapshot whose rationale is not updated
    # alongside it is a list without a reason. These six are the embedder-cache surface.
    "cortex-ai-embedder-cache-api": (
        "The embedder cache added at the `EmbeddingModel` boundary. `CachingEmbedding` is a decorator whose "
        "caller is a deployment: this repository ships no application, so the only in-tree reader is the "
        "user manual's compiled example and the 23 assertions in `embedding-cache.test.ts`, neither of which "
        "the census counts. The five others exist because a caller has to be able to name what it uses: "
        "`EmbeddingCacheStore` is the documented extension point (a deployment implements three methods over "
        "whatever it already runs), `MemoryEmbeddingCacheStore` is the default, `CachingEmbeddingOptions` and "
        "`EmbeddingCacheStats` are the constructor's shape and the return of `stats()`, and "
        "`defaultEmbeddingCacheKey` is exported so a store that persists keys can reproduce them rather than "
        "reimplement them. This is the `PgStorage` shape rather than the dead-code shape: an API whose consumer "
        "is outside the repository. Recorded rather than deleted because deleting it would delete the feature; "
        "`03` section 22.92 and USER-MANUAL 4.2 are the documents that describe it, and the day a shipped "
        "application wires it in, this group shrinks to nothing and that shrinkage is the signal to look for."
    ),
    "eval-harness-surface": (
        "Evaluation harness internals. This is the largest bucket and the one most likely to hold "
        "genuine defects: most of the repository's orphaned exports are here. Some are reached only "
        "through indirection the census does not follow (dynamic property access, options objects "
        "passed as data). Triaged entry by entry: 221 of 277 were referenced inside their own "
        "declaring file and NOT ONE was unreferenced everywhere, so this bucket contains no dead "
        "code and its members are unnecessary `export` keywords, not deletions. The gate's value is "
        "preventing growth, not certifying this snapshot. `PositionEffect` (step 20) joins for the "
        "same reason as the other shapes: `positionEffect` returns it and `tools/a3-review.mjs` "
        "prints it, but a type named only in a signature has no caller to count. It is recorded "
        "rather than inlined because the return shape is the thing being asserted in its six tests."
    ),
    "core-llm-node-surface": (
        "Library surface of cortex-core, cortex-ai and cortex-storage. An export with no caller in "
        "this repository is either a genuinely unused helper or a deliberate extension point of a "
        "library whose consumers would be external. This repository is private and publishes "
        "nothing, so a consumer outside it does not exist today; `cortex-ai/src/retry.ts` alone "
        "contributes 13, which suggests its helpers are used as building blocks internally rather "
        "than called by name. THE THREE ENTRIES OF cortex-ai ARE ONE LIBRARY WITH THREE "
        "DEPENDENCY PROFILES: `.` (remote providers, needs only fetch), `./local` "
        "(transformers.js, an optional peer) and `./web` (the browser's built-in model). Almost "
        "every export in this group is part of that surface and is called by a consumer, not by "
        "this repository -- the repository ships no application. Two of them are worth naming "
        "because they look like internal helpers and are not: `createFeatureExtractor` and "
        "`createRerankClassifier` are the loading layer that pins `dtype` and reads raw logits, and "
        "`test/parity/run.mjs` drives both against real weights. ONE GROUP IS NOT DEBT: the federation surface added in "
        "implementation step 2 (`FederatedStorage`, `ReadSideAssembler`, `ScopeViolation`, "
        "`FederationError`, `scopeOf` and their types) is the code the remaining steps wire "
        "up -- the read-side assembler builds the evidence window at step 3 and the card "
        "queue calls it at step 6. It shows as orphaned because the repository has no caller "
        "YET; it is recorded rather than deleted because deleting it would delete the next "
        "step. If those steps are abandoned, this paragraph is the first thing to remove. "
        "THE SAME APPLIES TO THE TRIAGE SURFACE from implementation steps 5 and 6 "
        "(`TriageWriter`, `CardQueue`, `RULE_TABLE`, `classify`, `destinationOf`, "
        "`assertRuleTable`, `TriageError`, `RuleTableError` and their types): it is the write "
        "side of the boundary and the queue that fills the shared store, called internally and "
        "by the four test files that measure the sixty labelled utterances, the card lifecycle "
        "and the output guard. `OutputGuard` (step 7) is the same table read in the other "
        "direction -- what may be said rather than what may be stored -- and it is called by a "
        "product that does not exist in this repository yet. THE PROPOSAL LAYER (step 9: "
        "`TriageProposer`, `groundedIn`, `buildProposerPrompt`, `PROPOSER_PROMPT_VERSION`, "
        "`MAX_FACTS`, `MAX_FACT_CHARS` and their types) is the same kind of entry: its only "
        "in-repository callers are the proposer\u2019s own gates and the card queue\u2019s "
        "`attach`, and the thing that will call it in production is an application that does "
        "not exist here. It is exported so the four gates can be driven from a test one at a "
        "time and so a caller can build the same prompt it will validate against -- "
        "`buildProposerPrompt` is exported for exactly that reason, and a card renderer needs "
        "`MAX_FACTS` to say \"3 of 8\" without inventing a second constant. " 
        "THE ECHO SURFACE (step 11) is three entries and one removal worth naming: "
        "`hashWindow` is called by `EchoCorpus.contains` in its own file and by the corpus "
        "tests, so it is a test seam in the same sense as `clampAwayFromZero`; "
        "`DEFAULT_ECHO_WIDTH` and `EchoCorpusStats` are a constant and the shape `stats` "
        "returns, with no caller yet. And `OutputGuard` LEFT this ledger, which is the "
        "honest record of what happened in this step: the guard finally has a caller, and "
        "that caller is `packages/cortex-core/test/echo/run.mjs` -- a measurement script, "
        "not a product. It is the first time the output side has been driven from outside "
        "a test file, and it is still not a shipped path. "
        "THE PROFILE SURFACE (step 14) is eight entries with one caller between them: "
        "`resolveLlmProfile`, `describeProfile`, `readApiKey` and `PROFILE_ENV` are called by "
        "the two tools, and the five types (`LlmProfile`, `LocalProfile`, `RemoteProfile`, "
        "`ProfileRequest`, `ProfileEnv`), `DEFAULT_LOCAL_MODEL` and `DEFAULT_WEIGHT_HOST` are "
        "named in those tools' signatures and docs but not called. That is the honest shape of "
        "a configuration module: the values exist so that a failure message and a document can "
        "cite the same string, and nothing in the library decides anything with them. "
        "`cortex-ai: CrossEncoderRerankerOptions` LEFT this ledger for a dull reason worth one "
        "line: it moved to `rerank/cross-encoder.ts`, and the census resolves a re-exported type "
        "to its declaration site, which is now reached from `./local` -- the same file, a "
        "different path, so it counts as used. Not a change in behaviour. "
        "THE REVIEW PAGE (step 16) adds one entry with a caller -- `renderA3ReviewPage`, "
        "called by `tools/a3-review-page.mjs` -- and five that exist for the test suite: "
        "`planReview` and `resumeKey` are called inside their own file and by the tests, so "
        "they are test seams in the sense this ledger already uses for `hashWindow`; the four "
        "types (`ReviewCard`, `ReviewPageInput`, `ReviewPair`, `ReviewPlan`) are the shapes "
        "those signatures use. `trialLine` was written, exported, and then removed: its only "
        "caller was a test, and a one-line wrapper around JSON.stringify does not earn an "
        "export -- the test stringifies the trial itself and asserts the same thing. "
        "Three more joined when the command line moved out of the tool and into this "
        "package: `parseReviewPageArgs`, `readReviewCards` and `resolveOutPath` are called "
        "by `tools/a3-review-page.mjs`, so they have a caller and are not in this ledger "
        "at all -- they are named here only because the move is the interesting part. The "
        "first version of that logic lived in the tool, whose test ran before `pnpm build` "
        "and therefore failed on every clean checkout. A tool that needs `dist` cannot be "
        "tested by the step that runs before `dist` exists. "
        "THE ABSTENTION GATE (step 23) adds three entries, down from four when step 24 gave "
        "`declinedItems` a caller outside the tests: `test/mr-census/run.mjs` imports it so that the "
        "census and the gate cannot drift apart, which is why that entry left this ledger rather "
        "than being rationalised. `planAbstentionRecovery` and `buildRecoveryPrompt` have their "
        "caller in `memory.ts`; `asksForCount` is called by `buildRecoveryPrompt` for that same "
        "reason, so it is a test seam in the sense this ledger already uses for "
        "`hashWindow`. `DECLINE_TOKEN` is exported because a test couples it to `ABSTAIN_TOKEN` "
        "across a layer that cannot share a constant, and `RecoveryPlan` is a shape named only in "
        "a signature. None of them is a deletion candidate: the module exists so that the "
        "decision \"is this decline honest\" is one function called from one place, rather than a "
        "regex written twice. "
        "THE GROUNDING CHANGE (step 21) adds four entries and gives the others callers. "
        "`contentGrounded` is called by `TriageProposer.filter` and by `CardQueue.attach`, and "
        "`distillationOf` by `tools/a3-review.mjs`; `isVerbatimRun` and `looksTemporal` are called "
        "inside `grounding.ts` and by its tests, so they are test seams in the sense this ledger "
        "already uses for `hashWindow`. The two types are shapes named only in signatures. They are "
        "exported rather than inlined because the reading and the gate must call the same functions: "
        "a reading that re-implemented \"is this a verbatim run\" would produce a number about a "
        "different question than the one the product asks. "
        "THE CLAIMS GATE (step 18) adds ONE entry and gives the other two callers: `claimsIn` is "
        "called by `CardQueue.open`, which is the path that decides whether a turn becomes a "
        "question at all; `splitSentences` is called by `test/card-volume/run.mjs`, the same way "
        "`OutputGuard` left this ledger when `test/echo/run.mjs` started driving it; `isClaim` is "
        "called only inside `claims.ts` and by `claims.test.ts`, so it lands here as a test seam in "
        "the sense this ledger already uses for `hashWindow`. The three exist as a module rather "
        "than as private helpers because the reading, the tests and the queue must call the same "
        "predicate: a reading that re-implemented the gate would measure a different gate. "
        "NOT triaged entry by entry, with one exception recorded here so the "
        "next reader does not have to re-derive it: `cortex-core: clampAwayFromZero` and "
        "`cortex-core: degenerateDfPValue` are TEST SEAMS. Both are called from `betaContinuedFraction` "
        "and `welchTTest` in their own file, so they are live code; the `export` keyword exists only "
        "so `src/__tests__/stats-degenerate.test.ts` can drive the degenerate branches directly. That "
        "matters because the census excludes test files from the caller count by design, so a "
        "test-facing export is reported as an orphan no matter how well covered it is -- the "
        "`referenced-locally` class it lands in does not distinguish a test caller from an in-file "
        "one. They were extracted from six inline guards that carried `c8 ignore next` while still "
        "counting against the 95% floor, and neither `c8 ignore` nor `v8 ignore` was honoured by "
        "`@vitest/coverage-v8`, so extraction was the only way to keep the protection AND earn the "
        "coverage honestly. THE SPEND INSTRUMENT (13.140) adds ONE entry: `LlmUsage` is the shape "
        "`parseUsage` returns and `recordUsage` takes, and neither of those two names it at a call "
        "site -- the adapter passes the parser's result straight through -- so the type is named "
        "only in two signatures. It is exported because a signature that returns a private name "
        "cannot be declared, and it is NOT inlined into `UsageSnapshot` because the two are "
        "different facts: a per-response report has no call count, and a ledger total has no "
        "single response it describes. Merging them would let a caller pass a total where a report "
        "belongs. "
        "THE THIRD TEST SPELLING (this rebuild) moves THREE entries in and corrects a sentence the "
        "paragraphs above state four times. `isTestFile` recognised `__tests__/` and "
        "`.test.ts`/`.spec.ts`, and did not recognise `packages/<pkg>/test/**` -- which four "
        "packages use for their probe scripts. Every one of those scripts was therefore counted as "
        "a **product caller**, and the paragraphs above cite `test/echo/run.mjs`, "
        "`test/card-volume/run.mjs` and `test/mr-census/run.mjs` as callers on exactly that "
        "basis. They are callers of the measurement, not of the product, so those sentences "
        "describe the census's old classification rather than a shipped path. Recognising the third "
        "spelling moves `buildProposerPrompt` (whose only caller was `test/proposer/`), "
        "`rollingHashes` and `splitSentences` into this ledger, and nothing else: the three "
        "`withCaller` positions lost across the whole repository are those three, which is the "
        "measurement that this was a narrow defect rather than a miscount in the hundreds. The "
        "same change moved seven of `cortex-ai`'s provider-wiring exports out of 'called by the "
        "product' and into the capability ledger's boundary, where they are adjudicated rather "
        "than counted."
        "HE MULTI-QUERY ROUND (plan §34) adds two names and neither is debt in the ordinary sense: `cortex-memory: SearchChannel` and `cortex-memory: QueryPlan` are the two shapes a caller writes when it configures the index -- `index: { channels: ['vector'], queryPlan }` -- and both are named only inside `retrieval/search-index.ts`, which is the file that declares them, so the census has no other caller to count. They are exported because the alternative is a caller restating the union and the signature: the user manual's §6.9 example imports `QueryPlan` to type the function it hands over, and a deployment that writes `readonly ('lexical' | 'vector')[]` by hand is a deployment that breaks the day a channel is added. `WidthPlan` and `SearchOptions` are recorded in this ledger for exactly this reason: a type named only in a signature has no call site, and `referenced-locally` is the class that says so. `SearchHit` was in that sentence too and has left: `cortex-agent/src/tools.ts` returns it, so the loop's retrieval tool and the product's index name one type instead of two structural copies -- which is what this ledger means by an export a caller reached."
        " The consumer-contract surface joined in the round that closed the "
        "`cortex-ai` consumption-contract issue: `CompletionReading` is the named reading "
        "`OpenAICompatibleLLM.completeReading` returns (`contentPresent` separates a genuinely "
        "empty string from an absent content field, `finishReason` carries the provider's stop "
        "reason, neither of which `complete()`'s string return can express), `UsageCall` is the "
        "per-call entry a non-`cortex-eval` consumer receives through `observeUsage` (model, "
        "priced flag, optional token counts, truncation), and `StepwiseOptionsError` is the typed "
        "refusal `retrieveStepwise` throws for an unclampable bound. All three are named in "
        "`packages/cortex-ai/CONSUMERS.md` and pinned by the package suite; their only readers are "
        "a downstream consumer and that package's own tests, which the census counts as no caller."
    ),
    "anchor-recall-signature": """The two types in `restoreAnchorNeighbourhoods`' signature. TypeScript has no package-private visibility, so a function exported for its one real caller (`relevance-index.ts`) forces its parameter and return types to be exported as well -- a caller cannot name what it was handed otherwise. They are recorded as debt rather than argued away, which is the rule this file states for every entry: the number stays honest. The mechanism's other symbols are module-private (`selectAnchors`, the three defaults) precisely so this bucket stays at two.""",
    "source-aware-protocol-awaiting-its-dispatch": """The second grading protocol (`arXiv:2610.05343` / `arXiv:2610.09193`) is implemented and tested at 100% on all four coverage measures, and it has no caller yet -- because wiring it needs an audit cache, the cache needs a 500-call generation pass, and that pass needs the dataset file the artifact deliberately does not carry. `renderAuditCache` has no writer and `sourceAwareScorer` has no scorer construction to wrap. They are recorded as debt rather than wired into `bench/run-ablation.ts` behind an environment variable, because a scorer that is reachable only through an unset variable is a pipeline stage the build does not have: the census would go green and the protocol would still never run. What exists today is the half that needs no model -- `tools/source-aware-audit.mjs`, which screens an existing artifact for lexical reachability and reports the reader/retrieval split -- and the whole reading is in `docs/PROMPT-ROOM-IS-LOAD-BEARING.md` and `docs/SOTA-LANDSCAPE.md` §17. The two names move out of this ledger in the commit that gives them a caller.""",
    "efficiency-frontier-public-api": """The declared types of the efficiency frontier, which is the one module in this package whose public surface is a contract rather than an implementation detail: `compareEfficiency` returns `EfficiencyComparison` and `efficiencyFrontier` returns `EfficiencyFrontier`, so a consumer outside the package cannot use either function without these names. `tools/efficiency-frontier.mjs` is the in-package caller and it is a `.mjs`, so it reaches the runtime values through `dist` and the types are erased before it ever sees them -- which is why the five runtime exports are `with-caller` and these seven are not. They are recorded as debt rather than de-exported for the reason `export-surface.test.ts` states in the other direction: removing `export` from a declaration that appears in a published signature would make the signature unnameable.""",
    "cost-per-capability-public-api": """The declared types and two constants of `docs/MEASURE-MR-CEILING.md`'s join, in the same position `efficiency-frontier-public-api` occupies and for the same reason: `costPerCapability` returns `CostByCapability` and takes a `CostArtifactShape` plus optional `TokenPrices`, so a consumer outside the package cannot call it without these names. `tools/cost-per-capability.mjs` is the in-package caller and it is a `.mjs`, so it reaches `costPerCapability` and `renderCostByCapability` through `dist` and the types are erased before it sees them -- which is why those two are `with-caller` and these six are not. `COST_REFUSALS` is the sixth because its six reasons are the module's contract for a caller that renders them, and `COST_BY_CAPABILITY_POLICY` because the threshold a published verdict is graded against must be readable rather than guessed from the output. Recorded as debt rather than de-exported for the reason `export-surface.test.ts` states: removing `export` from a declaration that appears in a published signature would make the signature unnameable.""",
    "embedding-space-public-api": """The error surface of `EmbeddingSpace`, which is the one part of the guard a caller is expected to branch on. `EmbeddingSpace` itself is `with-caller`: `cortex-eval/src/retrieval.ts` and `cortex-eval/src/embedding-memory.ts` both open one, so the guard runs on every retrieved question rather than waiting for a user to adopt it. The three names here are what catching it requires -- `EmbeddingSpaceError` is the thrown class, `EmbeddingSpaceRefusal` is the discriminant its `reason` field carries so a caller can tell "this store is in another space" from "this model is broken", and `EmbeddingSpaceOptions` is the parameter type of `open`, which a wrapper that forwards its own options cannot name without. No in-repo caller catches the error: the two call sites let it fail the run, which is the correct behaviour for a benchmark whose whole point is that a space mismatch is not a recoverable condition. Recorded as debt rather than de-exported for the reason `export-surface.test.ts` states.""",
    "failure-stability-public-api": """The declared shapes and one constant of `docs/MEASURE-FAILURE-STABILITY.md`\'s partition, in the same position `cost-per-capability-public-api` occupies and for the same reason: `stabilityOf` returns `StabilityReading`, `repetitionNull` returns `NullReading` and `conversionCeiling` returns `CeilingReading`, each taking a `StabilityArtifactShape` and producing a structure a consumer outside the package cannot name without these declarations. `tools/failure-stability.mjs` is the in-package caller and it is a `.mjs`, so it reaches `stabilityOf`, `repetitionNull`, `conversionCeiling`, `renderStability` and `renderCeilings` through `dist` and the types are erased before it sees them -- which is why those five are `with-caller` and the eight here are not. `STABILITY_REFUSALS` is the last because its six reasons are the module\'s contract for a caller that renders them, and a mechanism arm whose target set is refused has to say which refusal it hit. `StabilityQuestionShape` and `StabilitySelection` are the two parameter types of the public functions, which a wrapper that forwards its own options cannot name without. Recorded as debt rather than de-exported for the reason `export-surface.test.ts` states.""",
    "conflict-surfacing-public-api": """The pieces of `cortex-memory/src/conflict.ts` that `CortexMemory` does not itself read. `conflictBlock` is not here: `#withConflicts` calls it on every flat-route prompt, so it is `with-caller` and the guard runs on every retrieved question rather than waiting for an arm to be dispatched with the option on. The four names here are what a consumer of the mechanism needs to talk about it -- `conflictStatements` is the population before it is rendered (the reading in `docs/MEASURE-CONFLICT-SURFACING.md` section 2 counts statements per question and needs the structures, not the string), `renderConflicts` is the rendering on its own so a caller that wants the block in a different position is not forced to take `conflictBlock`\'s, `valueSignature` is the population's own definition -- which tokens count as a value -- and a reader who wants to know why a block did or did not appear on one question needs to be able to call it rather than infer it from a docblock, and `ConflictStatement` plus `ConflictOptions` are the return and parameter types those three functions cannot be called without naming. The reason they are exported at all is the one `export-surface.test.ts` states, and it is also why they are recorded as debt rather than de-exported: a mechanism whose population cannot be inspected is one whose reach has to be taken on faith, and this campaign has spent three rounds learning what that costs.""",
    "feedback-ingestion-api": """Downstream feedback ingestion, the first gap in issue #1's feedback -> credit -> calibration chain. The triage queue curates writes at admission time, but nothing carried a post-hoc signal from the task that consumed a memory back to the store: this module supplies that append-only event. `FeedbackLedger` validates at the boundary (finite score/weight in [0, 1], finite injected clock, non-empty ids, closed signal union, duplicate-id refusal) so a NaN weight cannot turn a memory's credit into a sticky NaN and a redelivery cannot overwrite the first verdict; `tryAppend` gives untrusted streams a reason and a census instead of a throw. `aggregateCredit` and `feedbackToCalibrationSamples` are the two projections: the first is the input gap 2 needs, the second labels the samples gap 3 fits. `fitFeedbackCalibrator` closes the bridge today by calling `fitAbstentionCalibrator` directly, which gives `fitAbstentionCalibrator` and its `Calibrator` return type their first in-repo callers and shrinks the `abstention-calibration-api` group by two (5 to 3). The types are what a host names to pass and read. They are recorded as debt rather than deleted because deleting them would delete the capability, and the remaining names have no in-repo consumer outside the feedback module itself. Gap 2 (credit assignment) has since landed: `feedbackDelta` in `credit/eligibility.ts` imports `FeedbackEvent` as its input type, so that one export gained a real cross-module caller and this group shrank from 8 to 7. The other seven still await a deployment that wires a verdict into the credit loop. Evidence and method: `docs/AUDIT-FEEDBACK-INGESTION.md` and the 31 red/green/double-reverse-mutation tests in `feedback-ingestion.test.ts` (100/100/100/100 coverage).""",
    "eligibility-credit-api": """Delayed credit assignment via eligibility traces, the second gap in issue #1's feedback -> credit -> calibration chain. A verdict from gap 1 is a delayed outcome: it arrives after the read window that produced it, and nothing attributed it back to the specific memories read, so the value function stayed a fixed prior never updated by experience. `eligibilityTrace` marks which memories participated in the window and how strongly, processing reads in time order (a stable sort on an injected clock) so arrival order cannot misattribute the trace; `replace` is the default because an accumulating trace lets a frequently-read item exceed eligibility 1 and be amplified over the item that actually caused the outcome, with `accumulate` opt-in. `feedbackDelta` scores a verdict as a reward prediction error (observed outcome minus the utility the reader saw, scaled by strength) rather than an arbitrary sign, and consumes gap 1's `FeedbackEvent`. `assignCredit` multiplies the delta across the trace and clamps to a symmetric bound; `applyCredit` writes into a caller-owned store, validating the whole batch before any write so a NaN cannot leave it half-corrupted, and clamps values to MemoryValue's [0, 1] contract. `attributedCalibrationSamples` and `fitAttributedCalibrator` close the bridge to gap 3 by turning credit into labelled samples and calling `fitAbstentionCalibrator`. The six types are what a host names to pass and read. They are recorded as debt rather than deleted because deleting them would delete the capability, and no shipped consumer wires its read window into the trace yet. Evidence and method: `docs/AUDIT-ELIGIBILITY-CREDIT.md` and the 38 red/green/double-reverse-mutation tests in `eligibility-credit.test.ts` (100/100/100/100 coverage).""",
    "learning-loop-api": """The product-side composition that closes issue #1's feedback -> credit -> calibration chain inside cortex-memory. `MemoryLearningLoop` owns the state the three pure gaps cannot: observed read windows, post-hoc verdicts from gap 1's `FeedbackLedger`, and the settled-id set that makes credit attribution idempotent (settling twice would otherwise drift a value). It attributes a verdict only to the most recent window whose reads precede the verdict and actually contain the target memory (time order, not arrival order), applies credit through gap 2 into a caller-owned value store, and fits gap 3's abstention calibrator from labelled verdicts. It is injected through `CortexMemoryOptions.learning` and returned by `CortexMemory.learning()`; absent, every published answer stays byte-identical, which is why the getter is a real caller but the capability costs nothing by default. The class itself is `with-caller` (the getter and the option type both name it). These four types are the shapes a host must name to construct the loop (`LearningOptions`), register and inspect a window (`ReadWindow`), read the settlement outcome (`SettlementReport`) and report what the loop did (`LearningCensus`). They are exported from the barrel so a distributed host can call the API without restating its types, and recorded as debt rather than de-exported because a signature that names a non-exported type is unnameable at the boundary (`export-surface.test.ts`). Evidence and method: `docs/AUDIT-LEARNING-LOOP.md`, the 21 TDD tests in `learning-loop.test.ts` (100/97.5/100/100, two reverse mutations for idempotency and temporal order) and the 3 product-reach tests in `learning-reach.test.ts`.""",
    "memory-consolidation-api": """The product seam for core's FSRS/Hebbian consolidation, added to close the gap both audits record: `AUDIT-CODE-VS-DOCS.md` §6 lists `consolidate` as shipped, tested and unused, and `AUDIT-CONSOLIDATION-CLOCK.md` §8 names `cortex-memory` as the seam that would give it a caller. `consolidateMemoryStore` is that call -- one function a host runs on a schedule over the store it already owns, which adds observation (one `cortex.memory.consolidate` span with counts only) and re-implements none of core's forgetting arithmetic. `MemoryConsolidationOptions` is the option bag a caller must be able to name, which is also where the optional `telemetry` hook lives. Neither has an in-repo caller because the host that keeps a `Map<string, MemoryValue>` and a `MemoryGraph` is a deployment, not this repository: `CortexMemory` stores turns, so wiring consolidation into the answer path would be inventing a second store. Recorded as debt rather than de-exported because a seam a host cannot import is not a seam; the retirement signal is a shipped scheduler or worker that calls it.""",
    "strategic-forgetting-api": """Architectural replication of SF-AMS (Yang et al., arXiv:2607.22562), the first move past the issue #1 boundary fixes toward a genuine SOTA mechanism. The paper replaces a static memory value with a utility that evolves from usage, redundancy and entity-consistent structure, reporting up to +9.65 F1 on multi-hop LoCoMo. `compositeImportance` blends caller-supplied semantic salience with entity priors and min-max normalises with an epsilon floor (a tie collapses to zero, never NaN); `diversityFactor` reinforces novel memories and penalises redundant ones via a bounded tanh; `survivalPotential` applies the bounded reinforcement-minus-decay update with a non-negative clamp and a strictly binary usage gate; `strategicEvict` retains the highest-potential memories under a capacity bound with deterministic tie-breaking. All four are pure, provider-agnostic and need no LLM or clock -- every signal is injected -- so this is the arithmetic core a deployment wires to its own usage stream, not a locked-in model. The four functions and five types are host-facing (a deployment must name the shapes it passes and reads). They are recorded as debt rather than deleted because deleting them would delete the capability, and no shipped consumer has wired its usage/redundancy stream into the value function yet; the accuracy gain is a hypothesis until a registered ablation measures it, not a published figure. Evidence and method: `docs/AUDIT-STRATEGIC-FORGETTING.md` and the 33 RED/GREEN/double-reverse-mutation tests in `strategic-forgetting.test.ts` (100/100/100/100 coverage).""",
    "hybrid-retrieval-scoring-api": """Retrieval-side replication of mem0's hybrid scoring pipeline (mem0ai/mem0, mem0/utils/scoring.py), the third architectural mechanism after SF-AMS (write/survival) and HORMA (retrieval reward). In the matched-model LongMemEval/s pilot, mem0's embedding-only retrieval path reached recall@10 = 100% / MRR 0.908 at 1,768 tokens, the cheapest high-recall read path measured, and the driver already runs mem0's own code. `bm25SigmoidParams` maps a caller-supplied normalised term count to the piecewise (midpoint, steepness) table; `normalizeBm25` is the logistic map raw->[0,1] with an exponent clamp so extreme scores saturate without NaN; `scoreAndRank` fuses semantic + BM25 + entity boost additively as min((s+b+e)/maxPossible, 1), where maxPossible is the GLOBAL sum of active-signal weights (1 / 1.5 / 2 / 2.5), gates candidates on the semantic score BEFORE fusion (a high BM25 cannot rescue a below-floor semantic), sorts descending with a deterministic first-appearance tie-break and truncates to top-k. All are pure, provider-agnostic -- every score is injected, no LLM or clock. The three functions, one weight constant and five types are host-facing (a deployment names the shapes it passes and reads). Recorded as debt rather than deleted because no shipped harness wires these primitives into the retrieval path yet; the token/recall gain is a hypothesis for a registered ablation, not a published Cortex figure. Evidence and method: `docs/AUDIT-HYBRID-RETRIEVAL-SCORING.md`, 27 RED/GREEN/double-reverse-mutation tests in `hybrid-scoring.test.ts` (100/100/100/100 coverage) and the mem0 pilot at `evidence/mem0-pilot-46529321244/`.""",
    "evidence-reward-api": """Architectural replication of HORMA (Hsu et al., arXiv:2606.11680), the retrieval-side half of the SOTA attack after SF-AMS covered the write/survival side. HORMA trains a lightweight retrieval agent with an auxiliary reward decoupled from the answer: eq. 7 J(C,E) = |C∩E|/|C∪E| over normalised evidence units, which rewards relevant evidence and penalises irrelevant or redundant context -- the arithmetic reason it uses at most 22.17% of baseline tokens on long conversations. `evidenceRetrievalReward` implements eq. 7 plus its precision/recall decomposition with explicit vacuous cases (both-empty is a perfect match, never 0/0=NaN); `marginalRetrievalReward` is the Jaccard delta of one select (negative for noise, zero for a duplicate); `retrievalStopDecision` quantifies the select/done action space (sufficient > diminishing > budget); `groupRelativeAdvantage` is the GRPO group normalisation A_i=(r_i-mean)/(std+eps) with a zero-variance floor. All four are pure, provider-agnostic and need no LLM or clock -- the caller supplies already-normalised units -- so this is the reward a deployment scores its retriever with offline or trains against, not a locked-in model. The four functions and four types are host-facing (a deployment must name the shapes it passes and reads). They are recorded as debt rather than deleted because no shipped harness wires a retriever's selected units into the reward yet; the token/accuracy gain is a hypothesis for a registered ablation, not a published Cortex figure. Evidence and method: `docs/AUDIT-EVIDENCE-REWARD.md` and the 32 RED/GREEN/double-reverse-mutation tests in `evidence-reward.test.ts` (100/100/100/100 coverage).""",
    "mechanism-ablation-instrument-api": """The offline instrument that closes the loop from the three replicated mechanisms to a direction signal, so a runner is only spent where a mechanism actually moves the metric. `mem0RetrievalReading` reorders a fixed hit list through `scoreAndRank` (delegating the audited fusion arithmetic to cortex-core); `hormaRetrievalReading` scores candidate evidence sets by Jaccard and prices them with group-relative advantage; `sfamsRetentionReading` projects a memory pool through composite importance, diversity and one survival step before capacity eviction; `compareMechanism` reports a baseline/treatment recall delta for the reordering mechanism. The nine types are the shapes a host names to pass hits, retention candidates and read the three readings. Every signal is injected -- no model, embedder, clock or I/O -- so the instrument is provider-agnostic and free to run locally. Recorded as debt rather than deleted because this is an instrument, not a shipped answer path: no production harness consumes its reading yet, and the accuracy claim still requires a registered DeepSeek-pinned A/B dispatch. The next runner is justified only by a non-zero delta here. Evidence and method: `docs/AUDIT-MECHANISM-ABLATION.md` and the RED/GREEN/reverse-mutation suite in `mechanism-ablation.test.ts` (100/100/100/100 coverage).""",
    "abstention-calibration-api": """Host-adaptive abstention calibration, the third gap in issue #1's feedback -> credit -> calibration chain. `value/value.ts` documented its threshold as "calibrated" while applying a caller-supplied constant to a raw utility; this module supplies the missing Platt sigmoid (A/B fitted by Newton on labelled (score, outcome) pairs, A constrained non-negative so the mapping stays monotonic) and decides retrieval on the calibrated probability. The five names are the host-facing surface: `fitAbstentionCalibrator` and `fitAbstentionModel` fit from a deployment's own labelled observations (a base rate this repository cannot know), `decideRetrievalCalibrated` applies them, and `Calibrator` and `CalibratedRetrievalDecision` are the types a caller needs to name what it passes and reads. The numerics in `math/platt.ts` are deliberately module-private so they do not add orphans; only the API a host uses is exported. They are recorded as debt rather than deleted because deleting them would delete the capability, and they have no in-repo caller yet: the labelled feedback that would supply the calibration set is gap 1 of the same issue, which is not implemented. The day a host wires its outcomes into `fitAbstentionCalibrator`, this group shrinks and that shrinkage is the signal to look for. Evidence and method: `docs/AUDIT-ABSTENTION-CALIBRATION.md` and the 15 red/green/reverse-mutation tests in `platt-calibration.test.ts`.""",
    "storage-embedding-cache-api": """THE STORE A DEPLOYMENT KEEPS. `StorageEmbeddingCache` is the durable half of the memo in `cortex-core/src/cache/embedding-cache.ts`: the same synchronous four-method interface the capability ledger's row 12 already sells, over the `Storage` a deployment already has. Its construction site cannot be inside the product, and that is a property of the interface rather than a missing wire: `open` is asynchronous because every backend this repository ships is (a SQLite worker behind a `MessageChannel`, `IndexedDB`, a Postgres socket), while `EmbeddingMemo.embed` asks `get(key)` inside the loop that decides hit or miss, so the store itself has to be synchronous. Durability is therefore a pair of edges -- hydrate before the assembly, flush after it -- and both are the caller's to place. The in-repo caller is `packages/cortex-memory/test/browser/corpus-page.html`, a page that drives the built bundle in a real Chromium across a restart; the census excludes test files by design, so this group measures the absence of a shipped application, exactly as `browser-storage-surface` does. The other three exist because a caller has to be able to name what it uses: `StorageEmbeddingCacheOptions` is the constructor's shape (which table, and the width that turns a stale vector into a miss), `StorageEmbeddingCacheReport` is what `report` returns after hydration, and `DEFAULT_EMBEDDING_CACHE_TABLE` is the table name a deployment inspects to confirm the rows are where the product said they would be -- a name rather than a literal copied out of a docblock. What makes them worth keeping is one number: after a browser restart the second assembly hydrated five rows and sent zero texts upstream, with the prompt digest unchanged at 536714097.""",
    "ontology-public-surface": """The ontology layer added in this iteration (`@agentix-e/cortex-core/ontology` and the `cortex-memory` gate over it). Every entry here is a type or constructor a consumer reaches through the published subpath: a published surface has no in-repo product caller by design, and the census cannot see a customer. The runtime entries (`createOntologyGate`, `ontologySupport`) gain a product caller at roadmap step P3, when the gate is wired into the write path as an opt-in validator; the type-only entries stay surface, because a type is not callable at all. Recorded as one group rather than eighteen separate justifications so the debt is visible and bounded, and so its retirement is a single decision. The reasoning surface joined the same group when the OWL 2 RL table went from 18 rules to all 78: `RlOptions` is the option bag `rlClosure` takes -- iteration cap, axiomatic emission, the quadratic `dt-diff` pair budget and the list cap -- and `DatatypePairCensus` is what `datatypePairs` returns when a caller needs to know whether that budget truncated the comparison. Both are shapes a caller has to be able to name, and neither has an in-repo caller because the product path reaches them through defaults. `Literal` left this ledger in the same change: `literalValue` stopped being exported, so the type that describes its return had a reader again and is no longer an orphan. That removal is the record that the entry was never about the type. The shapes-reading surface joined last: `createShapesGate` is the constructor a host calls when the shapes graph arrived as a file rather than as a document this repository compiled, and `readShapesGraph`/`parseNTriples`/`serializeNTriples` are how it gets there. Those three now have in-repo callers (the `cortex-memory` gate), which is why they left this list in the same change that added the gate; what remains is `createShapesGate` and its result type, plus `ShapeTarget`, `NodeKind`, `PathIssue` and `PathRead` -- names a caller must be able to write to describe what it received, in a package whose only customer is a deployment. The conformance reader joined in the same change as the test that drives it: `readConformanceSuite`/`runConformanceSuite` have exactly one in-repo caller, `tools/shacl-conformance.mjs`, and the census counts a tool as a caller only when it imports TypeScript -- this one imports `dist/`, which is the reason the suite moved into the package in the first place. `readSeverity` and `readComponent` are the inverse of the two renderings the validator performs, exported so that reading an expected report cannot disagree with producing one; the conformance module is their caller, and it is in this same group. The semantic-contract and proposal-reading surface joined the same group in the iteration that shipped `O-42`–`O-44` and `O-56`/`O-57`/`O-59`: `checkAction` and `recordAttempt` are the kernel's five actions and the chained audit log of every attempt, and `normaliseLoose`/`validateRecords`/`admitRecords` are the three steps that read what a model wrote. Their types are surface for the same reason as the rest -- a caller has to be able to name a verdict, a violation and a repair -- and the three derived lists (`CONTRACT_REASONS`, `SCHEMA_RULES`, `LOOSE_RULES`) are recorded as `unreferenced` rather than removed because each is the *definition* of a closed enum, the thing a caller iterates to render a legend; deleting the list would leave the map as the only spelling and make the enum look open. The one local edge out of the layer is unchanged: `compliance.ts` and `contract.ts` both hash through `cache/sha256.js`, the same pinned path. The extraction surface joined in the iteration that shipped `O-58` and `O-60`-`O-64`: `createExtractionGate` is the constructor a host calls to hold one vocabulary, one corpus and one journal together, and `ExtractionGate`/`ExtractionGateReading` are what it returns. Its only in-repo caller is the test that drives it through the published entry -- the census reads that test's namespace access as no caller at all, which is why the entry is `unreferenced` rather than `withCaller` -- and that is the same position `createCompilationGate` is in, for the same reason: the gate is the seam a deployment wires, and a repository that called it from product code would be one making the extraction decisions this layer leaves to its host. `JournalVerdict` is the return type of `verifyJournal` and the type of the `verdict` field on a refused `RecordOutcome`; a caller names it when it stores a refusal, and no product path stores one yet. Two names left this ledger in the same change, which is the record that they were never surface for their own sake: `GENESIS` and `LedgerVerdict` stopped being orphans the moment `session.ts` imported them, because a second hash chain reused the first one's vocabulary instead of restating it. `EntryBody` was not added at all: `JournalEntry` is the name a caller needs, and the body it is built from is a detail of the seal. The learning family joined last: `declareDocuments`, `extractCandidates`, `assignTypes`, `discoverEdges`, `admitLearning`, `cueProposal`, `bm25Index`, `rankByBm25`, `ndcgAtK`, `validateRules` and `mcnemarExact`/`admitPairedGate` are the arm a deployment runs when it has no model, and the instrument that decides whether a model paid for itself, so their caller is a customer rather than this repository -- the two in-tree paths that drive all of them end to end are the no-store run in `tools/ontology-independence.mjs` and the gate test in `cortex-memory`, and the census counts a test as no caller. The refusal vocabularies (`LEARN_REASON_MEANING`, `TYPE_REFUSALS`, `HELD_EDGE_REASONS`) are published because a caller rendering a review queue has to name what it is showing, which is the same argument the extraction enums already carry. Recorded in this group rather than a new one, because the retirement decision is the same one. The graph, traversal and alignment surface joined in the iteration that shipped `O-07`, `O-08`, `O-24` and `O-30`: `projectFactGraph` folds a document's TBox and a log of fact operations into one projection and answers whether discarding it loses anything, `traceTypedHops` walks a hop-capped chain of licensed properties, `reviewAlignment` folds the cross-over count, the logical criteria and the conservativity reading into the one value a reviewer decides on, `alignmentAxioms` shows what approving a zone would write, `proposeAlignment` is the lexical arm, and `ONTOLOGY_MEANINGS` is the five published sentence maps a review panel renders instead of printing a code. Six of the eight are `unreferenced` in the census's sense for the reason the rest of this group already documents -- their caller is the deployment, and the in-tree drivers are `tools/ontology-independence.mjs`, which imports `dist/`, and the gate test in `cortex-memory`, which the census counts as no caller -- while `AlignmentReading` and `FactGraphReading` are the two narrowed shapes those calls return. The retirement signal is the same as for the rest of this group: the day the product path calls them, they leave this list, and the list's shrinkage is what says so. The kernel consumption contract joined this group with the published manifest: `ONTOLOGY_KERNEL_MANIFEST` is the data a downstream consumer reads at load to name a missing or renamed symbol instead of failing at first call, and its four types (`KernelExport`, `KernelExportKind`, `KernelManifest`, `KernelRuntime`) are the shape a consumer writes to describe what it read. Their only in-repo readers are `tools/ontology-kernel.mjs` (which imports the built subpath, so the census does not count it as a caller) and the public-subpath contract test, which the census counts as no caller -- the same position as the rest of this group. The retirement signal is the same: a shipped consumer reading the manifest would bring them back as called. The host-link ports joined in the round that landed the consumption seam for a downstream consumer linking the kernel: `foldNamedGraphs` folds named-graph quads onto the triple model with a policy and provenance, `shapesCacheKey`/`readShapesGraphCached` give a content-addressed shapes key with the caller holding the map, `partitionByPredicate` splits a quad set by predicate with its census, `materializeRlGuarded` refuses a truncated closure by name, `declareBenchmarkDomain` registers a host's benchmark sidecar without touching the kernel's 19-id inventory or 101-row ledger, and `projectReport`/`liftReport`/`violationRowKey` are the two report directions with their shared row key. They are public surface for the same reason as the rest: the only caller is a deployment that links the subpath, and the in-tree driver is the ontology test suite, which the census counts as no caller. The retirement signal is the same: the day a shipped consumer calls them, they leave this list. The certification ladder joined in round 174: `CERTIFICATION_LEVELS`, `CERTIFICATION_ACTIONS`, `CERTIFICATION_TRANSITIONS` and `CERTIFICATION_REFUSAL_MEANING` are the tables a host renders and iterates, `CertificationLevel`/`CertificationAction`/`CertificationRefusal`/`CertificationAnchor`/`CertificationGate`/`CertificationDecision`/`CertificationRecord`/`CertificationRequest`/`CertificationOutcome` are the names a caller writes to describe a record and its history, and `certificationPayload` is the domain-tagged payload a third-party checker verifies with `verifyEvidence`; `startCertification`, `applyCertification` and `attestCertification` have callers in `tools/cortex-ingest.mjs`, while `certificationPayload`'s only in-tree reader is the certification suite -- the same position the rest of this group documents, and the retirement signal is unchanged: a shipped consumer that calls them or renders the tables leaves the list.""",
    "agent-domain-tools-surface": """The published domain tool runtime added when `renderToolList` was wired into a prompt-building loop (`@agentix-e/cortex-ai/agent`, USER-MANUAL 6.14.2). `runDomainTools` is the counterpart of `createToolSurface` in the ontology group: a host calls it with a published domain, a surface, an LLM and an executor, and this repository ships no host application, so its only in-repo readers are the domain-tools unit suite and the cortex-memory integration suite, neither of which the census counts. Keeping it exported is the point of the module -- a deployment imports it from the package subpath -- and deleting it would delete the runtime the P1 gap was closed for. It is recorded as unreferenced rather than referenced-locally because nothing inside its declaring file calls it; the day a shipped application or a bench entry point wires it in, this group shrinks to nothing and that shrinkage is the signal to look for.""",
    "memory-agent-bench-instrument-api": """The MemoryAgentBench FactConsolidation L4 instrument added at §236.290: `memory-agent-bench.ts` parses a numbered fact pool, consolidates repeated (subject, relation) keys by newest or oldest serial, walks relation chains over the question cues, and scores exact/substring/token-F1 with the official normalization. `tools/memory-agent-bench.mjs` imports the built dist module, so the census does not count it as a TypeScript caller; the only TypeScript reader is the unit suite `memory-agent-bench.test.ts` and the exports are each other's internal API. The types (`MabFact`, `MabRow`, `MabConsolidation`, `MabEdge`, `MabTable`, `MabAnswerReason`, `MabAnswer`, `MabRowScore`, `MabAggregate`, `MabReport`) are the public shape the CLI, the report reader and the tests name. Kept exported because the harness module is the eval-side contract for the L4 instrument; the day a shipped harness imports it as TypeScript, these leave the ledger.""",
    "oaei-diso-instrument-api": """The OAEI DISO-OAEI 2026 Task 1 scoring instrument added at §236.263: `scoreDisoPair` computes the official partiality-corrected precision/recall/F1 with the judgeable denominator restricted to predictions touching a covered entity, `aggregateDiso` pools counts for micro and averages pairs for macro, and `scoreDisoDataset` scores every pair against the repaired R+ and unrepaired R references side by side. `tools/diso-global.mjs` imports the built `dist/ontology-diso.js`, so the census does not count it as a TypeScript caller; the only TypeScript readers are the unit suite `ontology-diso.test.ts` and each other inside the module. The types (`DisoPair`, `DisoPairScore`, `DisoMacro`, `DisoAggregate`, `DisoCasePayload`, `DisoDataset`, `DisoPairReport`, `DisoReport`) are the public shape the fixture, the CLI and a report reader name. Kept exported because the harness module is the eval-side contract for the DISO track; the day a shipped harness imports it as TypeScript, these leave the ledger. The class-completion arm added at §236.268 joins the same group: `ontology-diso-completion.ts` builds the deterministic closed candidate lists for unmatched classes (`ambiguous-label` and `token-overlap`), chunks them, renders the restricted JSON prompt, and parses the model's selections back to declared targets; `tools/diso-complete.mjs` and `tools/diso-global.mjs` consume it through the built dist module, and the unit suite drives every branch, so the exports are the eval-side contract of the same track and leave the ledger with it. The class-level synonym extension added at §236.302 joins the same group: `extendDisoClassAliasPairs` pairs unmatched classes through `skos:altLabel` synonyms and `DisoClassOntology` names the ontology shape that carries them; `tools/diso-global.mjs` and `tools/diso-complete.mjs` consume the function through the built dist module, so the exports are the eval-side contract of the same track and leave the ledger with it. The cross-kind extension added at §236.303 joins the same group: `extendDisoIndividualClassPairs` fills a target class that no class-level alignment claimed from the same-named source individual and `DisoIndividualClassOntology` names the ontology shape it reads; `tools/diso-global.mjs` consumes it through the built dist module, so the exports are the eval-side contract of the same track and leave the ledger with it. The case-variant extension added at §236.304 joins the same group: `extendDisoCaseVariantPairs` pairs a unique source entity with the one unclaimed same-kind target of the same folded name when the raw names differ in case, and `DisoNamedEntity` / `DisoEntityOntology` name the entity and ontology shapes it reads; `tools/diso-global.mjs` consumes it through the built dist module, so the exports are the eval-side contract of the same track and leave the ledger with it. The same-name extension pass added at §236.305 joins the same group: `buildDisoExtensionItems` lists the unclaimed same-kind same-name targets of an already-matched source, `acceptDisoExtensionSelections` re-checks the model's selections against the scorer's pairs, and `buildDisoExtensionPrompt` renders the closed list beside the existing match; `DisoExtensionEntity`, `DisoExtensionOntology`, `DisoExtensionCandidate` and `DisoExtensionItem` name the shapes they read, and `tools/diso-complete.mjs` / `tools/diso-global.mjs` consume them through the built dist module, so the exports are the eval-side contract of the same track and leave the ledger with it. The head-noun extension added at §236.306 joins the same group: `extendDisoHeadNounPairs` pairs an unmatched source whose name carries an unclaimed same-kind target's tokens as a proper subset with its maximum-overlap target, and `tools/diso-global.mjs` consumes it through the built dist module, so the export is the eval-side contract of the same track and leaves the ledger with it. The lexical-variant extension added at §236.307 joins the same group: `extendDisoLexicalVariantPairs` pairs unclaimed same-kind sources and targets with explicit labels whose names differ by a one-letter abbreviation extension, a single-character edit or a single inflected token, and `tools/diso-global.mjs` consumes it through the built dist module, so the export is the eval-side contract of the same track and leaves the ledger with it. The same-name completion pass added at §236.308 joins the same group: `extendDisoSameNameCompletionPairs` expands a hierarchy-anchored same-name match to its other unclaimed same-kind targets and fills an unmatched unique folded name with the unique unclaimed target of that name, while `DisoMatchedEntities.pairs` and `DisoNamedEntity.subClassOf` name the partner and hierarchy evidence it reads; `tools/diso-global.mjs` consumes it through the built dist module, so the export is the eval-side contract of the same track and leaves the ledger with it. The multi-target refinement added at §236.309 lets one anchored source claim every unclaimed same-kind target of its folded name while a target proposed by two sources is still refused; no export changed, so the group keeps the same declaration sites""",
    "oaei-conference-instrument-api": """The OAEI Conference scoring instrument added for the dispatch-only alignment arm: `scoreOaeiDataset` and `scoreOaeiCase` call the kernel's published `proposeAlignments` and `checkAlignment`, `filterReference` applies the M1/M2/M3 variant filter and the owl:Thing / instance-to-any exclusion, and `scorePrediction` computes the micro precision/recall/F1/F2/F0.5 arithmetic. The tool `tools/oaei-conference.mjs` imports the built `dist/ontology-oaei.js`, so the census does not count it as a TypeScript caller, and the only TypeScript readers are the unit suite `ontology-oaei.test.ts` and each other inside this module, neither of which the census counts. The remaining types (`OaeiReport`, `OaeiScore`, `OaeiDataset`, `OaeiCaseInput`, `OaeiCaseResult`, `OaeiEntityKinds`, `OaeiOntologyInput`, `OaeiCasePayload`, `OaeiAlignmentPair`, `OaeiLogicalReading`, `OaeiReferenceVariant`) are the public shape a caller or a report reader needs to name. Kept exported rather than de-exported because the harness module is the eval-side contract for the OAEI track; the day a shipped harness or a runner script imports it as TypeScript, these leave the ledger. The selective oracle pass joins the same group at §236.240: `ontology-oaei-oracle.ts` builds the unmatched-class inventory and prompt, parses the model's JSON map back to declared IDs, and states the per-model completion ceiling; `tools/oaei-conference.mjs` reads its built module beside the scorer, so the same reason applies -- the harness, not a TypeScript caller in this repository, is the consumer. The selective oracle pass joins the same group at §236.240, and the published-submission readout joins at §236.244: `selectSubmittedPairs`, `scoreSubmittedAlignment` and `scoreSubmission` plus `OaeiSubmissionCaseResult` and `OaeiSubmissionReport` are consumed by `tools/oaei-competitors.mjs` through the built module, reusing the scorer's own variant filter and micro arithmetic. The verification profile joins the same group at §236.245: `OaeiVerifyProfile` is the prompt-profile parameter type of `buildOaeiOracleVerificationPrompt` and `buildOaeiPropertyOracleVerificationPrompt`, and `tools/oaei-conference.mjs` reads it through the built module.""",
    "llms4ol-challenge-instrument-api": """The LLMs4OL 2026 ontology-learning instrument added for the dispatch-only learning arm: `scoreLlms4olDataset` and `scoreLlms4olCase` reproduce the official exact graph-similarity rows (edge F1, neighbourhood similarity, taxonomy similarity and their mean) plus the three task-oriented micro rows (Term-Typing, Taxonomy-Discovery, Non-Taxonomic-RE), `parsePredictedTriples` normalises a model answer and counts malformed entries, `constrainReusePrediction` applies the Task B closed-vocabulary/new-triples filter, `buildLlms4olPrompt` builds the system/user text, and `estimateTokenUpperBound` / `estimateCallCostCny` / `canAffordCall` are the budget arithmetic. The tool `tools/llms4ol-bench.mjs` imports the built `dist/ontology-llms4ol.js`, so the census does not count it as a TypeScript caller, and the only TypeScript readers are the unit suite `ontology-llms4ol.test.ts` and each other inside this module. The remaining types (`Llms4olTask`, `Llms4olTriple`, `Llms4olRelationGroup`, `Llms4olGraphSimilarity`, `Llms4olGroupScore`, `Llms4olCaseScore`, `Llms4olCaseInput`, `Llms4olSample`, `Llms4olPrompt`, `Llms4olParseReading`, `Llms4olCaseReport`, `Llms4olDatasetReport`, `Llms4olCostRates`) are the public shape a caller or a report reader needs to name. Kept exported because the harness module is the eval-side contract for the learning track; the day a TypeScript harness imports it, these leave the ledger. The champion's retrieval-augmented prompting joins the group at §236.249: `selectRetrievedExamples` ranks training demonstrations by cosine over context embeddings, and `Llms4olPromptExample` / `Llms4olRetrievalCandidate` name the demonstration record and the `{ embedding, item }` candidate that `selectRetrievedExamples` consumes. Their callers are `tools/llms4ol-bench.mjs` (a tool importing `dist/`, which the census does not count as a TypeScript caller) and the unit suite.""" ,
    "question-answering-surface": """The first-class evidence-bound question-answering surface added for cortex issue #7. The runtime entry points (`answerRouteFor`, `applyScope`, `answerEnvelope`, `retrieve`) are called by `memory.ts`, `product-provider.ts` and `benchmark.ts`, so they have production callers and are not in this ledger; the names recorded here are the shapes a consumer needs to name in order to use that surface: the answer route table (`AnswerRouteInput`, `AnswerDispatchRow`, `ANSWER_DISPATCH`, `FLAT_ANSWER_ROUTE`), the scope and policy inputs (`QaScope`, `RowVisibility`, `ScopeRow`, `ScopeDecision`, `ScopeResult`, `ScopeRefusal`, `ScopeError`, `PolicyPort`), and the envelope and citation records (`AnswerStatus`, `AnswerEnvelope`, `InlineCitation`, `ExtractedAnswer`, `CitationVerdict`, `CitationVerification`, `EnvelopeCitationCensus`, `EnvelopeCitationRefusal`, `ANSWER_REFUSAL_REASONS`). Every one is exercised by the unit suite and the compiled manual examples; they are recorded rather than de-exported for the same reason `efficiency-frontier-public-api` states: removing `export` from a type that appears in a published method signature would make the signature unnameable. `digestOfText` and `validScope` are the two internal helpers exported so a test can drive one rule in isolation; if a future refactor folds them back behind the callers they leave this ledger.""",
    "multi-step-citation-quality-api": """The evaluation-side multi-step arm and citation-quality protocol added for cortex issue #7. `withMultiStep` is the parity/one-step wrapper the evaluation arm applies to a session-aware system, `evaluateMultiStepArm` applies the pre-registered bar (paired exact McNemar, cost ratio ceiling and instrumentation assertion), and the citation-quality half scores deterministic sentence support over `verifyCitation` plus the dual-judge agreement audit. Their only in-repository readers today are the unit suites (`multi-step-arm.test.ts`, `citation-quality.test.ts`, `citation-verifier-regression.test.ts`) and the compiled manual examples; the dispatch that would consume them is a measurement run and is triggered on demand, so the exported shapes (`MultiStepBar`, `MultiStepDepth`, `MultiStepSystemOptions`, `MultiStepEvaluation`, `CitationQualityEnvelope`, `CitationQualityOptions`, `CitationQualityScore`, `JudgeAudit`, and their records) are the contract a dispatch harness or a future `tools/` reading will name. Kept exported so the evaluation protocol is reviewable before a key is spent; the day a bench entry imports them, they leave this ledger.""",    "optin-research-components-api": """The opt-in research components introduced by the CoEvo-Mem / DCPM / RecMem evaluation: the fixed-slot recurrent archive in `cortex-core/src/archive/`, the alternating co-evolution loop in `cortex-memory/src/coevolution/` and the nightly induction engine in `cortex-memory/src/induction/`. Every entry is recorded as debt rather than deleted because the synthetic POC suite showed where the mechanisms help and where they do not, and the host-facing classes are reachable through `CortexMemoryOptions.coevolution` / `.induction` and the matching getters; the default answer path never consults them, which is what keeps every published answer byte-identical. The remaining names are the shapes a host writes to call the API (`QueryReceipt`, `SettleInput`, `InductionFact`, `CollisionOptions` and their siblings) and the pure primitives the classes and tests call directly (`clusterPoints`, `clusterTwoStage`, `dualSpaceCollisions`, `propagateRelationCredit`, `softmaxDistribution`, `kullbackLeibler`, `streamConsistency`). Those primitives have no in-repo product caller for the same reason `hashWindow` does not: the census excludes tests, and the classes are the intended caller. They are exported so the tests, the POC suite and a deployment can drive one rule at a time without importing the class. The retirement signal is a host that wires the loop or the engine into its own orchestration: that host's caller count moves the class, and the shapes it names follow with it.""",

}


RATIONALE["proactive-continuity-api"] = (
    "The proactive memory and session continuity surface of issue #9: proactive types, lifecycle, "
    "gate, decision, session summary and scope in `cortex-core`; observation log, open loop store, "
    "spoken ledger, proactive memory, session provider, session registry, session window, "
    "cross-session view and skill provenance in `cortex-memory`; the two evaluation arms, their "
    "verdict and statistics and the six benchmark adapters in `cortex-eval`; and the read-only "
    "session view in `cortex-playground`. These are host-facing contracts: the consumer is a host "
    "application (and the provider integration outside this repository), while in-tree readers are "
    "the unit suites, the e2e registry audit and the package barrels. The census counts lexical "
    "references from non-test, non-barrel source files, so a type or factory that is named by a "
    "host and exercised by the suites has no counted caller -- the same position the layering and "
    "host integration groups occupy. Recorded as debt rather than deleted because the issue #9 "
    "deliverable is the public contract itself; the day a host wires the proactive profile or the "
    "session window into the product, this group shrinks."
)

GROUP_ORDER = [
    "census-tool-public-api",
    "observability-and-hooks-api",
    "core-llm-node-surface",
    "browser-storage-surface",
    "ablation-and-diagnostic-surface",
    "eval-harness-surface",
    "anchor-recall-signature",
    "source-aware-protocol-awaiting-its-dispatch",
    "efficiency-frontier-public-api",
    "cost-per-capability-public-api",
    "embedding-space-public-api",
    "failure-stability-public-api",
    "conflict-surfacing-public-api",
    "cortex-ai-embedder-cache-api",
    "storage-embedding-cache-api",
    "abstention-calibration-api",
    "feedback-ingestion-api",
    "eligibility-credit-api",
    "learning-loop-api",
    "memory-consolidation-api",
    "strategic-forgetting-api",
    "evidence-reward-api",
    "hybrid-retrieval-scoring-api",
    "mechanism-ablation-instrument-api",
    "ontology-public-surface",
    "agent-domain-tools-surface",
    "oaei-conference-instrument-api",
    "oaei-diso-instrument-api",
    "llms4ol-challenge-instrument-api",
    "memory-agent-bench-instrument-api",
    "question-answering-surface",
    "multi-step-citation-quality-api",
    "optin-research-components-api",
    "layered-memory-api",
    "proactive-continuity-api",
    "host-integration-api",
    "ingestion-spi-surface",
    "ingestion-assembly-surface",
    "playground-surface",
    "export-surface",
]

# The three single-file groups, matched by suffix so a package rename does not silently
# re-fold them into the catch-all.
ANCHOR_RECALL_PATH = "cortex-eval/src/anchor-recall.ts"
SOURCE_AWARE_PATH = "cortex-eval/src/source-aware.ts"
EFFICIENCY_FRONTIER_PATH = "cortex-eval/src/efficiency-frontier.ts"
COST_PER_CAPABILITY_PATH = "cortex-eval/src/cost-per-capability.ts"
EMBEDDING_SPACE_PATH = "cortex-core/src/vector/embedding-space.ts"
FAILURE_STABILITY_PATH = "cortex-eval/src/failure-stability.ts"
CONFLICT_SURFACING_PATH = "cortex-memory/src/conflict.ts"
EMBEDDER_CACHE_PATH = "cortex-ai/src/embedding/cache.ts"
STORAGE_EMBEDDING_CACHE_PATH = "cortex-core/src/cache/storage-embedding-cache.ts"
CALIBRATION_PATH = "cortex-core/src/value/calibration.ts"
FEEDBACK_INGEST_PATH = "cortex-core/src/feedback/ingest.ts"
ELIGIBILITY_CREDIT_PATH = "cortex-core/src/credit/eligibility.ts"
LEARNING_LOOP_PATH = "cortex-memory/src/learning-loop.ts"
MEMORY_CONSOLIDATION_PATH = "cortex-memory/src/consolidation.ts"
STRATEGIC_FORGETTING_PATH = "cortex-core/src/value/utility-survival.ts"
EVIDENCE_REWARD_PATH = "cortex-core/src/retrieval/evidence-reward.ts"
HYBRID_SCORING_PATH = "cortex-core/src/retrieval/hybrid-scoring.ts"
MECHANISM_ABLATION_PATH = "cortex-eval/src/mechanism-ablation.ts"
DOMAIN_TOOLS_PATH = "cortex-ai/src/agent/domain-tools.ts"
LAYERS_PATH = "cortex-memory/src/layers.ts"
LAYER_PROMPT_PATH = "cortex-memory/src/layer-prompt.ts"
LAYER_STORE_PATH = "cortex-memory/src/layer-store.ts"
LAYER_TRACE_PATH = "cortex-memory/src/layer-trace.ts"
LAYER_MODEL_PATH = "cortex-memory/src/layer-model.ts"
LAYER_NAVIGATION_PATH = "cortex-memory/src/layer-navigation.ts"
OAEI_PATH = "cortex-eval/src/ontology-oaei.ts"
OAEI_ORACLE_PATH = "cortex-eval/src/ontology-oaei-oracle.ts"
DISO_PATH = "cortex-eval/src/ontology-diso.ts"
DISO_COMPLETION_PATH = "cortex-eval/src/ontology-diso-completion.ts"
MEMORY_AGENT_BENCH_PATH = "cortex-eval/src/memory-agent-bench.ts"
LLMS4OL_PATH = "cortex-eval/src/ontology-llms4ol.ts"
# The ontology kernel is two files wide in the sense that matters: the subpath is the surface and
# the gate is the one product-side consumer. Matched by prefix and by suffix rather than by listing
# the seven files, because the eighth file added to the directory is still the same surface.
ONTOLOGY_DIR = "cortex-core/src/ontology/"
ONTOLOGY_GATE_PATH = "cortex-memory/src/ontology.ts"

ABLATION_KEYS = (
    "ablation",
    "b7-cohort",
    "candidate-discrimination",
    "candidate-context",
    "variance",
    "recall-curve",
    "retrieval-attribution",
    "failure-census",
    "tr-failure-class",
    "retrieval-diagnostics",
    "temporal-engine",
)


# Symbols added for the host integration contract (issue #8): the deterministic corpus snapshot and its
# verification/restore helpers. Listed by name rather than by file so the older corpus exports stay in the
# catch-all group they were recorded under.
HOST_INTEGRATION_SYMBOLS = {
    "CORPUS_SNAPSHOT_SCHEMA",
    "CorpusSnapshot",
    "CorpusSnapshotBody",
    "SnapshotCheck",
    "SnapshotSession",
    "SnapshotTurn",
    "assertCorpusSnapshot",
    "restoreCorpusSnapshot",
    "snapshotBodyJson",
    "snapshotCorpus",
    "snapshotDigest",
    "verifyCorpusSnapshot",
}

def category(orphan: str) -> str:
    _, rest = orphan.split(": ", 1)
    symbol = rest.split(" (", 1)[0]
    path = rest.split("(")[1].split(":")[0]
    # R227-R234: the structural telemetry contract, its OTEL adapter, the observation helpers and
    # the generic context-augmenter port are host-facing surfaces whose caller is a deployment's
    # exporter or augmenter implementation. Their own group keeps that reason next to the names
    # instead of folding them into a package catch-all.
    if (
        "cortex-core/src/observability/" in path
        or "cortex-otel/" in path
        or path.endswith("cortex-memory/src/augment.ts")
        or path.endswith("cortex-memory/src/observe.ts")
        or path.endswith("cortex-ai/src/observe.ts")
        or path.endswith("cortex-io/src/ingestion/observe.ts")
        or "cortex-playground/src/observability" in path
    ):
        return "observability-and-hooks-api"
    if (
        "cortex-core/src/proactive/" in path
        or "cortex-core/src/session/" in path
        or "cortex-memory/src/proactive/" in path
        or "cortex-memory/src/session/" in path
        or "cortex-eval/src/proactive/" in path
        or "cortex-eval/src/session/" in path
        or "cortex-eval/src/adapters/" in path
        or path.endswith("cortex-playground/src/session-view.ts")
        or path.endswith("cortex-playground/src/proactive-replay.ts")
        or path.endswith("cortex-playground/src/session-panel.ts")
    ):
        return "proactive-continuity-api"
    if "cortex-io/src/export/" in path:
        return "export-surface"
    if "cortex-io/src/ingestion/assembly/" in path:
        return "ingestion-assembly-surface"
    if "cortex-io/src/ingestion/" in path:
        return "ingestion-spi-surface"
    if "cortex-playground/" in path:
        return "playground-surface"
    # Issue #8's host integration surface: the corpus snapshot contract and the reference in-memory
    # adapter. Both are host-facing APIs whose caller is a deployment rather than this repository, so
    # the census counts them as orphans exactly as it counts `PgStorage` and the manual's compiled
    # examples. Their own paragraph keeps that reason next to the names.
    if symbol in HOST_INTEGRATION_SYMBOLS or path.endswith("cortex-storage/src/storage/memory.ts"):
        return "host-integration-api"
    if path.endswith("cortex-memory/src/scope.ts") or path.endswith(
        "cortex-memory/src/envelope.ts"
    ) or path.endswith("cortex-core/src/protocol/capability-route.ts"):
        return "question-answering-surface"
    if path.endswith("cortex-eval/src/multi-step-arm.ts") or path.endswith(
        "cortex-eval/src/citation-quality.ts"
    ):
        return "multi-step-citation-quality-api"
    if "export-census.ts" in path:
        return "census-tool-public-api"
    if "cortex-storage/src/browser/" in path:
        return "browser-storage-surface"
    if path.endswith(STORAGE_EMBEDDING_CACHE_PATH):
        # The durable half of the same memo, in a file of its own for the reason the class comment gives:
        # a synchronous cache that is durable at `flush()` is a different contract from a process-lifetime
        # map, and folding it into `embedding-cache.ts` would have made the default look like the durable
        # option. One file, one argument, in the position `cortex-ai-embedder-cache-api` occupies.
        return "storage-embedding-cache-api"
    if path.endswith(EMBEDDER_CACHE_PATH):
        # One file, one argument, in the position `embedding-space-public-api` and the three measurement
        # groups occupy. Folding it into the cortex-ai catch-all would have put a cache API next to `retry.ts`
        # helpers under a paragraph about dependency profiles, which is a different claim.
        return "cortex-ai-embedder-cache-api"
    if (
        "cortex-core/src/archive/" in path
        or "cortex-memory/src/coevolution/" in path
        or "cortex-memory/src/induction/" in path
    ):
        return "optin-research-components-api"
    if path.endswith(CALIBRATION_PATH):
        # Abstention calibration (issue #1, gap 3): host-facing API whose consumer is a deployment's
        # labelled calibration set, which this repository does not ship. Its own paragraph, not the
        # core catch-all, so the reason it is recorded is not lost among unrelated helpers.
        return "abstention-calibration-api"
    if path.endswith(FEEDBACK_INGEST_PATH):
        # Downstream feedback ingestion (issue #1, gap 1), the event that starts the chain gap 3
        # ends. Its own paragraph so the reason these exports are debt -- the credit-assignment
        # consumer is still gap 2 -- is not lost in the core catch-all.
        return "feedback-ingestion-api"
    if path.endswith(ELIGIBILITY_CREDIT_PATH):
        # Delayed credit assignment (issue #1, gap 2), the attribution step between gap 1's event
        # and gap 3's calibrator. Its own paragraph so the reason these exports are debt -- no
        # deployed consumer has wired the read window -- is not lost in the core catch-all.
        return "eligibility-credit-api"
    if path.endswith(LEARNING_LOOP_PATH):
        # Product-side learning loop (issue #1). `MemoryLearningLoop` itself has a caller (the
        # CortexMemory.learning() getter), but the four types a host names to construct it and read
        # its reports have no in-repo caller. Its own paragraph so that distinction is recorded.
        return "learning-loop-api"
    if path.endswith(MEMORY_CONSOLIDATION_PATH):
        # The seam that gives core's `consolidate()` a production caller (AUDIT-CODE-VS-DOCS §6,
        # AUDIT-CONSOLIDATION-CLOCK §8). Its own paragraph so the audit trail is next to the names.
        return "memory-consolidation-api"
    if path.endswith(STRATEGIC_FORGETTING_PATH):
        # SF-AMS strategic forgetting: host-facing arithmetic core whose consumer is a deployment's
        # usage/similarity stream, which this repository does not ship. Its own paragraph so the
        # reason it is recorded as debt -- the value-function integration is not wired -- survives.
        return "strategic-forgetting-api"
    if path.endswith(EVIDENCE_REWARD_PATH):
        # HORMA evidence-grounded retrieval reward: host-facing arithmetic core whose consumer is a
        # deployment's retriever (selected units + ground-truth evidence), which this repository
        # does not ship. Its own paragraph so the reason it is recorded as debt -- no harness scores
        # a retriever with it yet -- survives.
        return "evidence-reward-api"
    if path.endswith(HYBRID_SCORING_PATH):
        # mem0 hybrid retrieval scoring: host-facing arithmetic core whose consumer is a deployment's
        # fused retriever (semantic + BM25 + entity scores), which this repository does not ship.
        # Its own paragraph so the reason it is debt -- no harness wires it into retrieval yet -- survives.
        return "hybrid-retrieval-scoring-api"
    if (
        path.endswith(LAYERS_PATH)
        or path.endswith(LAYER_PROMPT_PATH)
        or path.endswith(LAYER_STORE_PATH)
        or path.endswith(LAYER_TRACE_PATH)
        or path.endswith(LAYER_MODEL_PATH)
        or path.endswith(LAYER_NAVIGATION_PATH)
    ):
        # Layered-memory T2: the L2 record contract and its zero-cost producer. Its reader is a host
        # application until the prompt partition and erasure surface wire it; recording it as its own
        # group keeps that retirement signal visible.
        return "layered-memory-api"
    if path.endswith(DOMAIN_TOOLS_PATH):
        # The domain tool runtime: one published function (`runDomainTools`) whose caller is a host
        # application and whose in-tree readers are the unit and integration suites plus the manual
        # example. Its own paragraph so the closure of the `renderToolList` prompt gap is recorded.
        return "agent-domain-tools-surface"
    if ONTOLOGY_DIR in path or path.endswith(ONTOLOGY_GATE_PATH):
        return "ontology-public-surface"
    if "cortex-eval" in path:
        # The three named groups come first: each is one file whose reason for being
        # exported is its own argument, and folding them into the catch-all would have
        # merged three distinct accounts into one 10,000-character rationale. Order
        # also settles the overlap -- `efficiency-frontier.ts` matches none of
        # ABLATION_KEYS today, but a future key could shadow it silently if this ran
        # second.
        if path.endswith(ANCHOR_RECALL_PATH):
            return "anchor-recall-signature"
        if path.endswith(SOURCE_AWARE_PATH):
            return "source-aware-protocol-awaiting-its-dispatch"
        if path.endswith(EFFICIENCY_FRONTIER_PATH):
            return "efficiency-frontier-public-api"
        if path.endswith(COST_PER_CAPABILITY_PATH):
            return "cost-per-capability-public-api"
        if path.endswith(EMBEDDING_SPACE_PATH):
            return "embedding-space-public-api"
        if path.endswith(FAILURE_STABILITY_PATH):
            return "failure-stability-public-api"
        if path.endswith(MECHANISM_ABLATION_PATH):
            return "mechanism-ablation-instrument-api"
        if path.endswith(OAEI_PATH) or path.endswith(OAEI_ORACLE_PATH):
            return "oaei-conference-instrument-api"
        if path.endswith(DISO_PATH) or path.endswith(DISO_COMPLETION_PATH):
            return "oaei-diso-instrument-api"
        if path.endswith(LLMS4OL_PATH):
            return "llms4ol-challenge-instrument-api"
        if path.endswith(MEMORY_AGENT_BENCH_PATH):
            return "memory-agent-bench-instrument-api"
        if path.endswith(CONFLICT_SURFACING_PATH):
            return "conflict-surfacing-public-api"
        if any(key in path for key in ABLATION_KEYS):
            return "ablation-and-diagnostic-surface"
        return "eval-harness-surface"
    return "core-llm-node-surface"


def key(orphan: str) -> str:
    """The stable identity of an orphan: `pkg: name`, without the line number.

    Line numbers are excluded on purpose. Deleting an unrelated line above a
    declaration shifts every line number below it, which would make the whole
    baseline look stale and force a rewrite of this file for a change that
    removed no orphan. The first version of this ledger stored full
    `pkg: name (file:line)` strings and broke exactly that way when seven dead
    lines were removed from export-census.ts. Identity is the package and the
    name; the location is metadata.
    """
    pkg, rest = orphan.split(": ", 1)
    name = rest.split(" (")[0]
    return f"{pkg}: {name}"


class RationaleConflict(Exception):
    """The recorded prose and the generator's disagree in a way no tool should resolve alone."""


def merge_note(generated: str, existing: str | None) -> str:
    """The ledger's `note`, under the same three-case rule as a group's rationale.

    ## Why the note needs the rule too

    The defect §13.156 fixed was a rebuild deleting a hand-appended paragraph from a group's
    `rationale`. The `note` field has the identical shape and the identical failure: it is
    written from a literal in this file on every rebuild, it carries the ledger's account of
    what the census measures and which corrections have moved it, and each round appends a
    paragraph to it.

    Measured on 2026-10-30, immediately after the string-body and line-grid corrections:
    rebuilding the ledger with this tool would have discarded 1,171 characters recording that
    `stripStringContent` exists and why, and that `stripComments` was renumbering every file
    it read. The six entries those corrections restored are listed only in that paragraph.

    So the rule is applied to the field rather than to the paragraph: a rebuild keeps recorded
    prose that extends the generator's text, and refuses when the two disagree. Appending the
    paragraph to the literal here instead would have worked once and taught nothing.
    """
    return _merge_prose('note', generated, existing)


def _merge_prose(field: str, generated: str, existing: str | None) -> str:
    """The shared three-case rule, with the field named so a refusal says which one to read."""
    if existing is None or existing == generated:
        return generated
    if existing.startswith(generated.rstrip()):
        return existing
    raise RationaleConflict(
        f"{field}: the recorded prose does not start with the generator's text "
        f"({len(existing)} characters recorded, {len(generated)} generated). Merge them by hand and "
        f"re-run: this tool will not choose between two accounts of one {field}."
    )


def merge_rationale(category: str, generated: str, existing: str | None) -> str:
    """The prose a rebuild may write for one group.

    ## Why this exists

    This tool regenerated every `rationale` from `RATIONALE`, and the ledger's prose is not the
    generator's prose: each step appends a sentence when an entry joins or leaves, and those sentences are
    the only statement of why the numbers are what they are. On 2026-10-30 a rebuild run to record two new
    entries deleted the paragraph §13.149 had appended -- 9,982 characters to 9,472 -- and nothing warned.
    `--check` passed before and after, because the tool's output was consistent with itself.

    ## The three cases

    1. No existing ledger: write the generator's text. There is no record to protect.
    2. The ledger **starts with** the generator's text: write the ledger's, so every hand-added sentence
       survives. This is the case that failed, and it is the ordinary one.
    3. The two disagree some other way: raise. That means the generator's own text was edited, so the
       recorded sentences may now be duplicated, superseded or contradicted, and no tool can say which of
       two accounts of the same group is current.

    No `--force`. An escape hatch would be used on the first inconvenient Tuesday and the defect would come
    back with a flag in front of it. The manual merge is: edit `RATIONALE`, run the tool, read the diff.
    """
    if existing is None or existing == generated:
        return generated
    if existing.startswith(generated.rstrip()):
        return existing
    raise RationaleConflict(
        f"{category}: the recorded rationale does not start with the generator's text "
        f"({len(existing)} characters recorded, {len(generated)} generated). Merge them by hand in "
        f"RATIONALE and re-run: this tool will not choose between two accounts of one group."
    )


GENERATED_NOTE = (
    "Debt ledger for `node tools/export-census.mjs --check`. Records the exports that had "
    "no non-test caller when the gate was introduced. This is NOT an allowlist of "
    "acceptable orphans: it is a snapshot of an unresolved backlog. The gate fails on any "
    "orphan ABSENT from this file, so its only job is to stop new ones appearing silently. "
    "Removing an entry requires deleting the export or giving it a caller; adding one "
    "requires a reason recorded here. "
    "`knownOrphans` holds `pkg: name` keys WITHOUT line numbers, because a line number "
    "changes when any unrelated line above it moves; this is the list the checker consults. "
    "`locations` maps each key to every file:line that declares it. "
    "`groups` carries the rationale, and its `declarationSites` are counted per site, so "
    "their total exceeds `knownOrphans.length` by the number of TypeScript overloads: one "
    "name, several declaration lines, one identity. "
    "`totals.referencedLocally` and `totals.unreferenced` split the orphan count by "
    "whether the declaring file still mentions the symbol. They sum to `totals.orphaned`. "
    "`orphanClass` maps each key to its class: `referenced-locally` means the symbol has a "
    "live call site and only the `export` keyword is unnecessary, `unreferenced` means "
    "nothing mentions it anywhere and it is a dead-code candidate. "
    "The ledger was rebuilt once to correct the caller matcher, and the size of that "
    "correction is the reason it is recorded here. The matcher used to test a symbol's "
    "name against each file's raw text, so a name written in a comment counted as a call: "
    "`referencedLocally`/`unreferenced` moved 185/48 from 196/16 and 21 exports entered "
    "the list the moment comments stopped counting. Every one of the 21 had ONLY comment "
    "matches outside its declaring file -- verified by diffing raw-text matches against "
    "comment-stripped matches for each. The worst part of the old behaviour was its "
    "direction: documenting a symbol silently retired its finding, so the report looked "
    "cleanest on the code someone had taken most trouble to explain. `stripComments` in "
    "`export-census.ts` now blanks comments before matching while copying string and "
    "template literals through verbatim, because template literals hold real calls "
    "(`hashText` is called six times that way)."
)


LEDGER_PATH = ROOT / "tools" / "export-census-baseline.json"


def _recorded_rationales() -> dict[str, str]:
    """The rationales currently in the ledger, by category. Empty when there is no ledger yet.

    Read rather than assumed: an absent file is the first run, and a file that does not parse is a
    corrupted ledger. The second is not the first, and continuing on either would let this tool overwrite
    the record it exists to extend.
    """
    if not LEDGER_PATH.exists():
        return {}
    try:
        document = json.loads(LEDGER_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise SystemExit(f"{LEDGER_PATH} is not valid JSON ({error}); refusing to overwrite it") from error
    return {group["category"]: group["rationale"] for group in document.get("groups", [])}


def _recorded_note() -> str | None:
    """The ledger's `note` as committed, or None when there is no ledger yet."""
    if not LEDGER_PATH.exists():
        return None
    try:
        return json.loads(LEDGER_PATH.read_text(encoding="utf-8")).get("note")
    except json.JSONDecodeError as error:
        raise SystemExit(f"{LEDGER_PATH} is not valid JSON ({error}); refusing to overwrite it") from error


def main() -> int:
    # The census output is large; capture it through a file rather than a pipe,
    # which truncates at the OS buffer size and produced a JSON parse error.
    with open("/tmp/export-census-raw.json", "w") as sink:
        subprocess.run(
            ["node", "tools/export-census.mjs", "--json"],
            stdout=sink,
            check=True,
            cwd=str(ROOT),
        )
    with open("/tmp/export-census-raw.json") as source:
        payload = json.load(source)
    orphans = sorted(payload["orphans"], key=key)
    report = payload["report"]
    unreferenced = {key(orphan) for orphan in payload["unreferenced"]}

    groups = defaultdict(list)
    for orphan in orphans:
        groups[category(orphan)].append(orphan)

    # Collected before the ledger is built so one run reports every conflict rather than the first one:
    # a rebuild that stops at group one makes the operator iterate five times to learn five things.
    recorded = _recorded_rationales()
    conflicts: list[str] = []
    merged: dict[str, str] = {}
    for name in GROUP_ORDER:
        if name not in groups:
            continue
        try:
            merged[name] = merge_rationale(name, RATIONALE[name], recorded.get(name))
        except RationaleConflict as conflict:
            conflicts.append(str(conflict))
    if conflicts:
        raise SystemExit(
            "RATIONALE CONFLICT -- nothing written, the ledger still holds the previous prose:\n  "
            + "\n  ".join(conflicts)
        )

    try:
        merged_note = merge_note(GENERATED_NOTE, _recorded_note())
    except RationaleConflict as conflict:
        raise SystemExit(
            "NOTE CONFLICT -- nothing written, the ledger still holds the previous note:\n  " + str(conflict)
        ) from conflict

    ledger = [
        {
            "category": name,
            "count": len(groups[name]),
            "rationale": merged[name],
            "declarationSites": sorted(groups[name]),
        }
        for name in GROUP_ORDER
        if name in groups
    ]

    document = {
        "note": merged_note,
        "totals": {
            "exports": report["totalSymbols"],
            "withCaller": report["totalSymbols"] - report["orphanCount"],
            "orphaned": report["orphanCount"],
            "referencedLocally": report["referencedLocallyCount"],
            "unreferenced": report["unreferencedCount"],
        },
        "groups": ledger,
        "knownOrphans": sorted({key(orphan) for orphan in orphans}),
        "orphanClass": {
            name: ("unreferenced" if name in unreferenced else "referenced-locally")
            for name in sorted({key(orphan) for orphan in orphans})
        },
        "locations": _locations(orphans),
    }

    with open(LEDGER_PATH, "w", encoding="utf-8") as handle:
        # `indent=1`, because that is what the committed ledger is. The generator used `indent=2`
        # while the file on disk had been written at 1, so the first rebuild in a year produced a
        # 3,022-line diff in which three added orphans were invisible -- the whole file changed and
        # nothing changed. The instruction at the top of this script is *review the diff*, and a
        # generator that cannot reproduce its own output byte for byte makes that instruction
        # unexecutable. This is the same defect class as `§19.3`'s committed reading that prettier
        # rewrote: a file a tool owns has to be a file the tool can rewrite identically.
        json.dump(document, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    print(
        f"wrote {len(document['knownOrphans'])} known orphans in {len(ledger)} groups "
        f"({len(orphans)} declaration sites: a TypeScript overload declares one symbol "
        f"on several lines)"
    )
    return 0


def _locations(orphans):
    """Maps each identity to EVERY file:line that declares it, sorted.

    A list rather than a single string because one name can be declared more than
    once: `classifyTrFailure` in tr-failure-class.ts has two overload signatures
    plus the implementation, i.e. three declaration sites and one identity. A
    scalar map would silently keep one and drop two.
    """
    result = defaultdict(list)
    for orphan in orphans:
        result[key(orphan)].append(orphan.split(" (", 1)[1].rstrip(")"))
    return {name: sorted(sites) for name, sites in sorted(result.items())}


if __name__ == "__main__":
    sys.exit(main())
