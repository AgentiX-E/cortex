/**
 * The ontology capability inventory, as data the build can check.
 *
 * ## Why this is code and not a table in a document
 *
 * A capability list in prose is a list nobody can falsify. It drifts from the implementation on the
 * first commit that renames a function, and the document keeps its row because nothing reads it.
 * This repository has already paid for that failure once: `AUDIT-CODE-VS-DOCS.md` records a
 * document claiming a subsystem that had no production callers.
 *
 * So the inventory is a value. `ONTOLOGY_CAPABILITIES` is the only list, `validateCapabilities()`
 * is the only integrity check, and `tools/ontology-independence.mjs` renders the table into the
 * document and fails the build when the two disagree. A row cannot exist in the document without
 * existing here, and a row here cannot cite a benchmark that `BENCHMARKS` does not declare.
 *
 * ## What each row promises
 *
 * - `surface` — where a user reaches it. For `shipped` rows this is a real export in a published
 *   package, not a plan; `validateCapabilities` refuses a `shipped` row with no surface.
 * - `tests` — the test files that exercise it. Empty is a violation: a capability with no test is a
 *   claim, and the point of the row is to make claims checkable.
 * - `benchmarks` — the authoritative suite that scores it. `NONE` is allowed and meaningful: an
 *   invariant can be certified by a contract property test without any external suite, and saying
 *   so is more honest than attaching a suite that measures something else.
 * - `acceptance` — the binary criterion *with its threshold*, so "done" is not a judgement.
 *
 * ## The two mappings that were wrong, and are corrected here
 *
 * 1. **Ontology learning is not scored by SHACL.** The W3C suites measure conformance of a
 *    validator; they say nothing about whether a term was extracted or a taxonomy was discovered.
 *    Term typing and taxonomy discovery are scored by the **LLMs4OL** challenge (ISWC 2024–2026),
 *    whose published baselines are Term-Typing F1 0.92 and Taxonomy F1 0.854 on the Reuse task.
 * 2. **Ontology alignment is not scored by GERBIL.** GERBIL evaluates entity linking and NER over
 *    NIF; aligning two ontologies is a different task with its own authority, **OAEI**, whose
 *    Conference track publishes micro P/R/F1 over 21 reference alignments *and* two logical
 *    criteria — consistency-principle and conservativity-principle violations. A matcher that
 *    maximises F1 while merging two disjoint classes into unsatisfiability is a worse matcher, and
 *    only the OAEI criteria can say so.
 */

import type { ShapesGraph } from './shapes.js';

/** The eleven families an ontology capability can belong to. */
export type OntologyFamily =
  | 'learning'
  | 'reasoning'
  | 'kernel'
  | 'contract'
  | 'approval'
  | 'compliance'
  | 'extraction'
  | 'compilation'
  | 'evolution'
  | 'measurement';

export type BenchmarkId =
  | 'SHACL-1.0'
  | 'SHACL-1.2'
  | 'RDF-1.1'
  | 'OWL2-SUITE'
  | 'OWL2-RL'
  | 'LLMS4OL'
  | 'OAEI'
  | 'BC5CDR'
  | 'SPIRES-GROUNDING'
  | 'GERBIL'
  | 'LONGMEMEVAL'
  | 'BEAM'
  | 'RAGCHECKER'
  | 'BIRD'
  | 'SPIDER2'
  | 'BEIR'
  | 'MCNEMAR'
  | 'BOOTSTRAP'
  | 'CONTRACT';

export type BenchmarkTier = 'offline' | 'runner';

export type Benchmark = {
  readonly id: BenchmarkId;
  readonly name: string;
  readonly metric: string;
  readonly tier: BenchmarkTier;
  /** Where the number comes from, or why there is no external number. */
  readonly note: string;
};

/**
 * The declared benchmark set.
 *
 * `tier: 'offline'` means the score is computable from values in this repository with no clock, no
 * network and no model: a contract property test, a rule-count arithmetic, a paired statistic.
 * `tier: 'runner'` means the number can only come from a pinned snapshot executed on an isolated
 * runner — and that a local property test may not be reported as if it were that number.
 */
export const BENCHMARKS: Readonly<Record<BenchmarkId, Benchmark>> = {
  'SHACL-1.0': {
    id: 'SHACL-1.0',
    name: 'W3C SHACL 1.0 test suite (Core)',
    metric: 'partial: sh:conforms agreement; full: normalised report equality',
    tier: 'runner',
    note: '98 approved Core cases; passing the suite is not complete conformance to the specification.',
  },
  'SHACL-1.2': {
    id: 'SHACL-1.2',
    name: 'W3C SHACL 1.2 Core test suite (draft)',
    metric: 'same two levels, against the current draft',
    tier: 'runner',
    note: 'The specification moved; a 1.0-only claim is stale by default and is labelled as such.',
  },
  'RDF-1.1': {
    id: 'RDF-1.1',
    name: 'W3C RDF 1.1 test suite (rdf-tests)',
    metric: 'Evaluation: graph isomorphism; Positive/Negative syntax: pass/fail',
    tier: 'runner',
    note: 'Requires the directory structure as well as the files: base IRIs resolve relatively.',
  },
  'OWL2-SUITE': {
    id: 'OWL2-SUITE',
    name: 'W3C OWL 2 test suite',
    metric: 'consistency and entailment cases',
    tier: 'runner',
    note: 'RL closure is sound but incomplete for OWL 2 DL; "no clash" is not "consistent".',
  },
  'OWL2-RL': {
    id: 'OWL2-RL',
    name: 'OWL 2 RL profile, Tables 4–9',
    metric: 'implemented rules / 78; false-headed rules / 17',
    tier: 'offline',
    note: '78 total and 17 false-headed heads, confirmed by two independent implementations.',
  },
  LLMS4OL: {
    id: 'LLMS4OL',
    name: 'LLMs4OL challenge (ISWC 2024–2026)',
    metric: 'Term-Typing F1, Taxonomy-Discovery F1, Semantic Graph Similarity',
    tier: 'runner',
    note: 'Published Reuse-task baseline: F1 0.92 / 0.854, SGS 0.8692; Flagship SGS 0.7416.',
  },
  OAEI: {
    id: 'OAEI',
    name: 'Ontology Alignment Evaluation Initiative',
    metric: 'micro P/R/F1 + consistency- and conservativity-principle violations',
    tier: 'runner',
    note: 'Conference track: 21 reference alignments over 7 OntoFarm ontologies.',
  },
  BC5CDR: {
    id: 'BC5CDR',
    name: 'BioCreative V CDR (SPIRES evaluation)',
    metric: 'chemical-induces-disease triple P/R/F1, exact match',
    tier: 'runner',
    note: '500 abstracts, 1,066 CID triples; zero-shot, so the published figure is a floor.',
  },
  'SPIRES-GROUNDING': {
    id: 'SPIRES-GROUNDING',
    name: 'SPIRES grounding experiment',
    metric: 'identifier accuracy over 100 sampled terms per ontology',
    tier: 'runner',
    note: 'GO, EMAPA, MONDO; success requires the label resolved, preserved and the id correct.',
  },
  GERBIL: {
    id: 'GERBIL',
    name: 'GERBIL (AIDA / CoNLL-2003)',
    metric: 'micro P/R/F1, mention-level and entity-id-level reported apart',
    tier: 'runner',
    note: 'Entity linking, not ontology alignment; the two must not be reported as one number.',
  },
  LONGMEMEVAL: {
    id: 'LONGMEMEVAL',
    name: 'LongMemEval',
    metric: 'QA accuracy, recall@k, nDCG; five ability dimensions',
    tier: 'runner',
    note: '500 curated questions; S and M settings reported separately.',
  },
  BEAM: {
    id: 'BEAM',
    name: 'BEAM long-context memory benchmark',
    metric: 'rubric grade + binary verdict, per size (100K…10M)',
    tier: 'runner',
    note: 'The name is overloaded in other fields; the memory reading is the one meant here.',
  },
  RAGCHECKER: {
    id: 'RAGCHECKER',
    name: 'RAGChecker',
    metric: 'claim recall, context precision, faithfulness, noise sensitivity',
    tier: 'runner',
    note: 'Used to attribute a gain to retrieval rather than to the reader.',
  },
  BIRD: {
    id: 'BIRD',
    name: 'BIRD text-to-SQL',
    metric: 'execution accuracy',
    tier: 'runner',
    note: 'Compare only against the same split and the same external-knowledge setting.',
  },
  SPIDER2: {
    id: 'SPIDER2',
    name: 'Spider 2.0',
    metric: 'success rate, reported by difficulty',
    tier: 'runner',
    note: 'No single pass mark: Easy/Medium/Hard are separate populations.',
  },
  BEIR: {
    id: 'BEIR',
    name: 'BEIR / MS MARCO retrieval',
    metric: 'nDCG@10 (BEIR mean), MRR@10 and Recall@1000 (MS MARCO)',
    tier: 'runner',
    note: 'BM25 reference mean is 0.429 nDCG@10 over the eighteen datasets BEIR reports; a lexical arm must beat it to be interesting, and the mean may only be compared over the datasets both sides cover.',
  },
  MCNEMAR: {
    id: 'MCNEMAR',
    name: "McNemar's exact test",
    metric: 'two-sided p over discordant pairs',
    tier: 'offline',
    note: 'Exact only; the chi-square approximation is refused below 25 discordant pairs.',
  },
  BOOTSTRAP: {
    id: 'BOOTSTRAP',
    name: 'Paired bootstrap',
    metric: '95% percentile interval of the paired difference, B ≥ 1000',
    tier: 'offline',
    note: 'Fixed seed; the interval is reported with the point estimate, never instead of it.',
  },
  CONTRACT: {
    id: 'CONTRACT',
    name: 'Contract property tests',
    metric: 'invariant violations',
    tier: 'offline',
    note: 'For a claim that is about internal consistency rather than about a published score.',
  },
};

export type CapabilityStatus = 'shipped' | 'specified';

export type Capability = {
  readonly id: string;
  readonly name: string;
  readonly family: OntologyFamily;
  /** Where a user reaches it: an exported symbol in a published package, or the port that will carry it. */
  readonly surface: string;
  readonly tests: readonly string[];
  readonly benchmarks: readonly BenchmarkId[];
  readonly acceptance: string;
  readonly tier: BenchmarkTier;
  readonly status: CapabilityStatus;
};

type Row = readonly [
  id: string,
  name: string,
  family: OntologyFamily,
  surface: string,
  tests: readonly string[],
  benchmarks: readonly BenchmarkId[],
  acceptance: string,
  status: CapabilityStatus,
];

const ROWS: readonly Row[] = [
  // A. Ontology learning
  [
    'O-01',
    'Term candidates from text',
    'learning',
    'core/ontology/learning/candidates.ts: extractCandidates',
    ['ontology-learning-candidates', 'ontology-learning-admission'],
    ['LLMS4OL'],
    'offline: every candidate carries a span into a declared document, and admission re-reads it before the term enters; runner: Flagship SGS ≥ 0.7416 (published baseline)',
    'shipped',
  ],
  [
    'O-02',
    'Term typing',
    'learning',
    'core/ontology/learning/typing.ts: assignTypes',
    ['ontology-learning-typing'],
    ['LLMS4OL'],
    'offline: a type outside the declared space is never returned and an equal-evidence tie is held; runner: Term-Typing F1 ≥ 0.92 (published baseline)',
    'shipped',
  ],
  [
    'O-03',
    'Taxonomy discovery',
    'learning',
    'core/ontology/learning/edges.ts: discoverEdges',
    ['ontology-learning-edges'],
    ['LLMS4OL'],
    'offline: acyclicity and single inheritance hold by construction and every edge names the cue that made it; runner: Taxonomy F1 ≥ 0.854 (published baseline)',
    'shipped',
  ],
  [
    'O-04',
    'Non-taxonomic relation discovery',
    'learning',
    'core/ontology/learning/edges.ts: discoverEdges (relation rules)',
    ['ontology-learning-edges', 'ontology-learning-admission'],
    ['LLMS4OL'],
    'offline: a domain or range violation is held with its reason, never dropped; runner: reported per relation, no threshold, the task is open',
    'shipped',
  ],
  [
    'O-05',
    'Closed fact type space',
    'learning',
    'core/knowledge/taxonomy.ts: FACT_TYPES',
    ['knowledge', 'ontology-capabilities'],
    ['CONTRACT'],
    'unknown type refused 1000/1000',
    'shipped',
  ],
  [
    'O-06',
    'Licence and borrowing typing',
    'learning',
    'core/knowledge/unit.ts: buildKnowledgeUnit',
    ['knowledge'],
    ['CONTRACT'],
    'typed signature identical across 9 configurations',
    'shipped',
  ],
  [
    'O-07',
    'Alignment candidates isolated from the asserted graph',
    'learning',
    'core/ontology/learning/alignment.ts: proposeAlignments, alignmentCrossOver',
    ['ontology-alignment'],
    ['OAEI'],
    'candidate/asserted reference cross-over = 0 over the three ways to cross: a self-correspondence, an axiom already stated, and a dangling endpoint',
    'shipped',
  ],
  [
    'O-08',
    'Alignment logical criteria',
    'learning',
    'core/ontology/learning/alignment.ts: checkAlignment',
    ['ontology-alignment'],
    ['OAEI'],
    'violations = 0 (a class the alignment empties, and any OWL 2 RL rule that concludes false); conservativity reported as the entailments the merge adds to one side that the merge without the alignment did not',
    'shipped',
  ],
  [
    'O-09',
    'Candidate TBox cannot activate itself',
    'learning',
    'core/ontology/candidate.ts: activate',
    ['ontology-candidate'],
    ['CONTRACT'],
    'unapproved activation attempts = 0',
    'shipped',
  ],
  [
    'O-10',
    'Ontology patch conflict detection',
    'learning',
    'core/ontology/patch.ts: applyPatch',
    ['ontology-patch'],
    ['CONTRACT'],
    'conflicting patch refused with a reason code',
    'shipped',
  ],

  // B. Ontology reasoning
  [
    'O-11',
    'sh:minCount',
    'reasoning',
    'core/ontology/shapes.ts: validateShapes',
    ['ontology-shapes'],
    ['SHACL-1.0', 'SHACL-1.2'],
    'Core cases for this component pass at full compliance',
    'shipped',
  ],
  [
    'O-12',
    'sh:maxCount',
    'reasoning',
    'core/ontology/shapes.ts: validateShapes',
    ['ontology-shapes'],
    ['SHACL-1.0', 'SHACL-1.2'],
    'Core cases for this component pass at full compliance',
    'shipped',
  ],
  [
    'O-13',
    'sh:datatype',
    'reasoning',
    'core/ontology/shapes.ts: validateShapes',
    ['ontology-shapes'],
    ['SHACL-1.0', 'SHACL-1.2'],
    'a wrong datatype produces exactly one result per offending value',
    'shipped',
  ],
  [
    'O-14',
    'sh:nodeKind',
    'reasoning',
    'core/ontology/shapes.ts: validateShapes',
    ['ontology-shapes'],
    ['SHACL-1.0'],
    'iri/literal/blank each distinguishable',
    'shipped',
  ],
  [
    'O-15',
    'sh:class',
    'reasoning',
    'core/ontology/shapes.ts: validateShapes',
    ['ontology-shapes'],
    ['SHACL-1.0'],
    'membership decided from the same data graph, no second store',
    'shipped',
  ],
  [
    'O-16',
    'sh:in',
    'reasoning',
    'core/ontology/shapes.ts: validateShapes',
    ['ontology-shapes'],
    ['SHACL-1.0'],
    'a value outside the list produces one result',
    'shipped',
  ],
  [
    'O-17',
    'Target selection',
    'reasoning',
    'core/ontology/shapes.ts: targetClass/targetSubjectsOf',
    ['ontology-shapes'],
    ['SHACL-1.0'],
    'focus set is a sorted set, duplicates collapsed',
    'shipped',
  ],
  [
    'O-18',
    'Report normalisation for full compliance',
    'reasoning',
    'core/ontology/shapes.ts: normalizeReportForFullCompliance',
    ['ontology-shapes'],
    ['SHACL-1.0'],
    'rows carry only whitelisted fields and are canonically ordered',
    'shipped',
  ],
  [
    'O-19',
    'Partial vs full compliance verdict',
    'reasoning',
    'core/ontology/shapes.ts: compareReports',
    ['ontology-shapes'],
    ['SHACL-1.0'],
    'a wrong extra result fails `full` while `partial` may pass',
    'shipped',
  ],
  [
    'O-20',
    'Focus census (anti-vacuous pass)',
    'reasoning',
    'core/ontology/shapes.ts: focusCensus',
    ['ontology-shapes'],
    ['CONTRACT'],
    'a shape with zero focus nodes is reported, not scored as conforming',
    'shipped',
  ],
  [
    'O-21',
    'RL forward closure to a fixed point',
    'reasoning',
    'core/ontology/rl.ts: materializeRl',
    ['ontology-rl'],
    ['OWL2-RL'],
    'fingerprint stops moving; iteration cap reported, not thrown',
    'shipped',
  ],
  [
    'O-22',
    'RL rule coverage arithmetic',
    'reasoning',
    'core/ontology/rl.ts: coverage',
    ['ontology-rl'],
    ['OWL2-RL'],
    'implemented/declared computed; denominator is the specification’s 78',
    'shipped',
  ],
  [
    'O-23',
    'Inconsistency witnesses',
    'reasoning',
    'core/ontology/rl.ts: inconsistencies',
    ['ontology-rl'],
    ['OWL2-RL', 'OWL2-SUITE'],
    'each clash names its rule and its premises',
    'shipped',
  ],
  [
    'O-24',
    'Typed multi-hop traversal',
    'reasoning',
    'core/ontology/traverse.ts: traverseTyped',
    ['ontology-traverse'],
    ['LONGMEMEVAL', 'BEAM'],
    'a hop needs a property whose domain is the class or an ancestor and a declared range; a datatype property and an out-of-document range are counted as refused, never taken; the cap is explicit, truncation is reported, and the result is a function of the document rather than of authoring order; adoption by the reader still requires a paired significance test',
    'shipped',
  ],

  // C. Unified semantic kernel
  [
    'O-25',
    'Single append-only event stream',
    'kernel',
    'core/knowledge/unit.ts',
    ['knowledge'],
    ['CONTRACT'],
    'one source of truth; projection is discardable',
    'shipped',
  ],
  [
    'O-26',
    'kind = fact | axiom',
    'kernel',
    'core/knowledge/taxonomy.ts',
    ['knowledge'],
    ['CONTRACT'],
    'two kinds, one lifecycle',
    'shipped',
  ],
  [
    'O-27',
    'lifecycleId across write, card, candidate, approval',
    'kernel',
    'core/knowledge/unit.ts',
    ['knowledge'],
    ['CONTRACT'],
    'every stage carries the id it was created under',
    'shipped',
  ],
  [
    'O-28',
    'Typed at write',
    'kernel',
    'core/knowledge/unit.ts: buildKnowledgeUnit',
    ['knowledge'],
    ['CONTRACT'],
    'type, constraint, validity and provenance decided once',
    'shipped',
  ],
  [
    'O-29',
    'Shape projection',
    'kernel',
    'core/ontology/projection.ts: compileOntology',
    ['ontology-projection'],
    ['SHACL-1.0'],
    'same document → same shapes → same fingerprint',
    'shipped',
  ],
  [
    'O-30',
    'Graph projection rebuild',
    'kernel',
    'core/ontology/graph.ts: projectGraph, extendProjection',
    ['ontology-graph'],
    ['CONTRACT'],
    'discard and rebuild produces an equal signature, at every page boundary and from the projection itself; the signature is a function of the graph rather than of the log, so two logs describing one graph agree',
    'shipped',
  ],
  [
    'O-31',
    'Bitemporal projection',
    'kernel',
    'core/knowledge/temporality.ts',
    ['knowledge'],
    ['LONGMEMEVAL'],
    'an interval fact appears in exactly the slices where it holds',
    'shipped',
  ],
  [
    'O-32',
    'In-memory quad index',
    'kernel',
    'core/ontology/quad-index.ts: indexQuads',
    ['ontology-quad-index'],
    ['CONTRACT'],
    'match order independent of input order',
    'shipped',
  ],
  [
    'O-33',
    'Code-point canonical ordering',
    'kernel',
    'core/ontology/terms.ts: codePointCompare',
    ['ontology-terms'],
    ['CONTRACT'],
    'agrees with code points, not UTF-16 units, above the BMP',
    'shipped',
  ],
  [
    'O-34',
    'Content-addressed blank nodes',
    'kernel',
    'core/ontology/terms.ts: blankFrom',
    ['ontology-terms'],
    ['CONTRACT'],
    'label is a function of content, never of a counter',
    'shipped',
  ],

  // D. Semantic contract and projection
  [
    'O-35',
    'Ontology document contract',
    'contract',
    'core/ontology/projection.ts: OntologyDocument',
    ['ontology-projection'],
    ['CONTRACT'],
    'immutable value; input order discarded',
    'shipped',
  ],
  [
    'O-36',
    'Document → shapes compilation',
    'contract',
    'core/ontology/projection.ts: compileOntology',
    ['ontology-projection'],
    ['SHACL-1.0'],
    'one shape per class; no shape without a target',
    'shipped',
  ],
  [
    'O-37',
    'OWL projection',
    'contract',
    'core/ontology/projection.ts: exportOWL',
    ['ontology-projection'],
    ['OWL2-SUITE'],
    'class/property/domain/range/subClassOf emitted, canonically ordered',
    'shipped',
  ],
  [
    'O-38',
    'SHACL projection',
    'contract',
    'core/ontology/projection.ts: exportSHACL',
    ['ontology-projection'],
    ['SHACL-1.0'],
    'minCount 0 never emitted; one property shape per property',
    'shipped',
  ],
  [
    'O-39',
    'JSON-LD projection',
    'contract',
    'core/ontology/projection.ts: toJSONLD',
    ['ontology-projection'],
    ['CONTRACT'],
    'readable without an RDF library; property order canonical',
    'shipped',
  ],
  [
    'O-40',
    'Projection round-trip',
    'contract',
    'core/ontology/projection.ts: projectionsAgree',
    ['ontology-projection'],
    ['CONTRACT'],
    'reversing the input does not change any projection',
    'shipped',
  ],
  [
    'O-41',
    'Projection fingerprint',
    'contract',
    'core/ontology/projection.ts: CompiledOntology.fingerprint',
    ['ontology-projection'],
    ['CONTRACT'],
    'SHA-256 over canonical quads of both projections',
    'shipped',
  ],
  [
    'O-42',
    'Action preconditions',
    'contract',
    'core/ontology/contract.ts: checkAction',
    ['ontology-contract'],
    ['CONTRACT'],
    'all-required policy; a missing precondition names its field path',
    'shipped',
  ],
  [
    'O-43',
    'Reject reason algebra',
    'contract',
    'core/ontology/contract.ts: CONTRACT_REASONS',
    ['ontology-contract'],
    ['CONTRACT'],
    'closed enum; no unknown reason can be produced',
    'shipped',
  ],
  [
    'O-44',
    'Append-only audit',
    'contract',
    'core/ontology/contract.ts: append/verifyLedger',
    ['ontology-contract'],
    ['CONTRACT'],
    'existing prefix is byte-identical after an append',
    'shipped',
  ],

  // E. HITL approval
  [
    'O-45',
    'Proposal state machine',
    'approval',
    'core/ontology/approval.ts: TRANSITIONS',
    ['ontology-approval'],
    ['CONTRACT'],
    'no undefined transition in the exhaustive table',
    'shipped',
  ],
  [
    'O-46',
    'Record before transition',
    'approval',
    'core/ontology/approval.ts: decide',
    ['ontology-approval'],
    ['CONTRACT'],
    'a failed transition leaves a record',
    'shipped',
  ],
  [
    'O-47',
    'Terminal rejection',
    'approval',
    'core/ontology/approval.ts: TRANSITIONS.rejected',
    ['ontology-approval'],
    ['CONTRACT'],
    'a rejected proposal cannot be approved afterwards',
    'shipped',
  ],
  [
    'O-48',
    'Withdrawal of an active artefact',
    'approval',
    'core/ontology/approval.ts: decide (withdraw)',
    ['ontology-approval'],
    ['CONTRACT'],
    'pointer reverts; no data deleted',
    'shipped',
  ],
  [
    'O-49',
    'Shadow retention',
    'approval',
    'core/ontology/approval.ts: Proposal.shadow',
    ['ontology-approval'],
    ['CONTRACT'],
    'the previous projection remains readable for replay',
    'shipped',
  ],
  [
    'O-50',
    'Quorum and lease',
    'approval',
    'core/ontology/approval.ts: ApprovalPolicy',
    ['ontology-approval'],
    ['CONTRACT'],
    'publish refused below quorum or with a foreign lease',
    'shipped',
  ],

  // F. Compliance
  [
    'O-51',
    'Port binding check',
    'compliance',
    'core/ontology/compliance.ts: bindPort',
    ['ontology-compliance'],
    ['CONTRACT'],
    'a port missing decide/verify/sign is fail-closed',
    'shipped',
  ],
  [
    'O-52',
    'Fail-closed read side',
    'compliance',
    'core/ontology/compliance.ts: governedRead',
    ['ontology-compliance'],
    ['CONTRACT'],
    'unbound port refuses the read with engineWriteDelta = 0',
    'shipped',
  ],
  [
    'O-53',
    'Evidence signature',
    'compliance',
    'core/ontology/compliance.ts: signEvidence/verifyEvidence',
    ['ontology-compliance'],
    ['CONTRACT'],
    'sign then verify succeeds; tamper and wrong key both refuse',
    'shipped',
  ],
  [
    'O-54',
    'Zero probe when absent',
    'compliance',
    'core/ontology/compliance.ts: ReadCensus',
    ['ontology-compliance'],
    ['CONTRACT'],
    'runnerCalls = probes = timers = 0',
    'shipped',
  ],
  [
    'O-55',
    'Code-point parity for signed payloads',
    'compliance',
    'core/ontology/canonical.ts: canonicalJson',
    ['ontology-canonical', 'ontology-compliance'],
    ['CONTRACT'],
    'signature is stable across key orderings',
    'shipped',
  ],

  // G. Extraction post-processing
  [
    'O-56',
    'LinkML-style schema validation',
    'extraction',
    'core/ontology/schema.ts: validateRecords',
    ['ontology-schema'],
    ['SPIRES-GROUNDING'],
    'required/range/value-set/prefix violations carry a field path',
    'shipped',
  ],
  [
    'O-57',
    'Loose JSON normalisation with trail',
    'extraction',
    'core/ontology/loose.ts: normaliseLoose',
    ['ontology-loose'],
    ['BC5CDR'],
    'every repair is recorded; externalProposal stays true',
    'shipped',
  ],
  [
    'O-58',
    'Closed-id grounding',
    'extraction',
    'core/ontology/grounding.ts: groundMentions',
    ['ontology-grounding'],
    ['SPIRES-GROUNDING', 'GERBIL'],
    'fabricated identifiers = 0',
    'shipped',
  ],
  [
    'O-59',
    'Prefix whitelist',
    'extraction',
    'core/ontology/schema.ts: validateSchema (prefixes)',
    ['ontology-schema'],
    ['SPIRES-GROUNDING'],
    'an out-of-list prefix is held with a reason',
    'shipped',
  ],
  [
    'O-60',
    'Citation verification',
    'extraction',
    'core/ontology/session.ts: verifyCitation',
    ['ontology-session'],
    ['RAGCHECKER'],
    'citation resolvability = 100% for admitted facts',
    'shipped',
  ],
  [
    'O-61',
    'State derived from the session log',
    'extraction',
    'core/ontology/session.ts: stateOf',
    ['ontology-session'],
    ['CONTRACT'],
    'replaying a log produces one state',
    'shipped',
  ],
  [
    'O-62',
    'canClose requires independent evaluation',
    'extraction',
    'core/ontology/session.ts: canClose',
    ['ontology-session'],
    ['CONTRACT'],
    'open items force canClose = false',
    'shipped',
  ],
  [
    'O-63',
    'Self-reported completion denied',
    'extraction',
    'core/ontology/session.ts: admitTool',
    ['ontology-session'],
    ['CONTRACT'],
    'a tool schema containing done/completed/status is refused',
    'shipped',
  ],
  [
    'O-64',
    'Held reason enum',
    'extraction',
    'core/ontology/session.ts: HELD_REASONS',
    ['ontology-session'],
    ['CONTRACT'],
    'closed set; no free-text refusal',
    'shipped',
  ],

  // H. Semantic compilation
  [
    'O-65',
    'Catalog snapshot contract',
    'compilation',
    'core/ontology/compilation/catalog.ts: declareCatalog',
    ['ontology-compilation-catalog'],
    ['BIRD'],
    'fingerprinted snapshot; no live connection',
    'shipped',
  ],
  [
    'O-66',
    'Term, relation and SQL-attribute compilation',
    'compilation',
    'core/ontology/compilation/model.ts: compileModel',
    ['ontology-compilation-model'],
    ['BIRD'],
    'same snapshot → same model fingerprint',
    'shipped',
  ],
  [
    'O-67',
    'Bridge-table enumeration',
    'compilation',
    'core/ontology/compilation/bridge.ts: enumerateBridges',
    ['ontology-compilation-bridge'],
    ['BIRD'],
    'deterministic name+type rules, every row with provenance',
    'shipped',
  ],
  [
    'O-68',
    'Read-only SQL AST firewall',
    'compilation',
    'core/ontology/compilation/firewall.ts: admitQuery',
    ['ontology-compilation-firewall'],
    ['BIRD', 'SPIDER2'],
    'no DDL/DML/SERVICE; LIMIT required; declared tables only',
    'shipped',
  ],
  [
    'O-69',
    'Authorisation truth table',
    'compilation',
    'core/ontology/compilation/firewall.ts: admitOperation',
    ['ontology-compilation-firewall'],
    ['CONTRACT'],
    'no default-allow branch',
    'shipped',
  ],
  [
    'O-70',
    'Tiered resolution',
    'compilation',
    'core/ontology/compilation/tier.ts: chooseTier',
    ['ontology-compilation-tier'],
    ['CONTRACT'],
    'metric → structured → agentic, decided by capability',
    'shipped',
  ],
  [
    'O-71',
    'Governed metric with zero model calls',
    'compilation',
    'core/ontology/compilation/tier.ts: compileMetric',
    ['ontology-compilation-tier'],
    ['CONTRACT'],
    'modelCalls = 0 and provenance attached',
    'shipped',
  ],
  [
    'O-72',
    'Provenance on every compiled artefact',
    'compilation',
    'core/ontology/compilation/provenance.ts: emitArtefact',
    ['ontology-compilation-provenance'],
    ['CONTRACT'],
    'an artefact without provenance cannot be emitted',
    'shipped',
  ],

  // I. Evolution and governance
  [
    'O-73',
    'Typed failure attribution',
    'evolution',
    'core/ontology/evolution/failure.ts: attributeFailures',
    ['ontology-evolution-failure'],
    ['CONTRACT'],
    'offline: every code of the five published refusal maps is classified, the class set has no `other`, and an unknown code is named rather than bucketed',
    'shipped',
  ],
  [
    'O-74',
    'Local patch with block-level constraints',
    'evolution',
    'core/ontology/patch.ts: applyPatch (scope)',
    ['ontology-patch'],
    ['CONTRACT'],
    'a patch that violates a block constraint is refused',
    'shipped',
  ],
  [
    'O-75',
    'Paired gate',
    'evolution',
    'core/ontology/significance.ts: admitPairedGate',
    ['ontology-significance'],
    ['MCNEMAR', 'BOOTSTRAP'],
    'accept requires p<0.05 and CI lower bound > 0',
    'shipped',
  ],
  [
    'O-76',
    'Draft merge with locked entities',
    'evolution',
    'core/ontology/patch.ts: mergeDraft',
    ['ontology-patch'],
    ['CONTRACT'],
    'a locked entity is byte-identical after any merge',
    'shipped',
  ],
  [
    'O-77',
    'Stale draft marking',
    'evolution',
    'core/ontology/patch.ts: draftState',
    ['ontology-patch'],
    ['CONTRACT'],
    'a changed source fingerprint marks the draft stale',
    'shipped',
  ],
  [
    'O-78',
    'Publish state machine',
    'evolution',
    'core/ontology/evolution/publish.ts: applyPublishDecision',
    ['ontology-evolution-publish'],
    ['CONTRACT'],
    'offline: DRAFT → IN-REVIEW → PUBLISHED is the only path forward, every decision is logged with its actor and reason, and a spliced or relabelled log is refused',
    'shipped',
  ],
  [
    'O-79',
    'Proposal diff with confirmation',
    'evolution',
    'core/ontology/patch.ts: diffDocuments/applyPatch',
    ['ontology-patch'],
    ['CONTRACT'],
    'a non-empty diff cannot apply unconfirmed',
    'shipped',
  ],
  [
    'O-80',
    'Published tool allowlist',
    'evolution',
    'core/ontology/evolution/allowlist.ts: resolveToolCall',
    ['ontology-evolution-allowlist'],
    ['CONTRACT'],
    'offline: a domain resolves only the tools it enumerates, a name held by a neighbour is refused with that domain named, and the rendered listing is built from one domain',
    'shipped',
  ],

  // J. Measurement and acceptance
  [
    'O-81',
    'Benchmark registry',
    'measurement',
    'core/ontology/capabilities.ts: BENCHMARKS',
    ['ontology-capabilities'],
    ['CONTRACT'],
    'every cited benchmark is declared, with a tier',
    'shipped',
  ],
  [
    'O-82',
    'Capability census',
    'measurement',
    'core/ontology/capabilities.ts: capabilityCensus',
    ['ontology-capabilities'],
    ['CONTRACT'],
    'counts computed from the rows, never typed',
    'shipped',
  ],
  [
    'O-83',
    'Document drift guard',
    'measurement',
    'tools/ontology-independence.mjs',
    ['ontology-capabilities'],
    ['CONTRACT'],
    'a row in the document without a row here fails the build',
    'shipped',
  ],
  [
    'O-84',
    'No-store acceptance run',
    'measurement',
    'tools/ontology-independence.mjs',
    ['ontology-capabilities'],
    ['CONTRACT'],
    'the whole pipeline runs with no adapter and no storage',
    'shipped',
  ],
  [
    'O-85',
    'Independence closure walk',
    'measurement',
    'tools/ontology-independence.mjs',
    ['ontology-capabilities'],
    ['CONTRACT'],
    'no node:/network/store specifier reachable from src/ontology',
    'shipped',
  ],
  [
    'O-86',
    'Determinism fingerprint',
    'measurement',
    'core/ontology/terms.ts: fingerprintQuads',
    ['ontology-terms'],
    ['CONTRACT'],
    'two runs of one input produce one fingerprint',
    'shipped',
  ],
  [
    'O-87',
    'Paired significance instrument',
    'measurement',
    'core/ontology/significance.ts: mcnemarExact',
    ['ontology-significance'],
    ['MCNEMAR', 'BOOTSTRAP'],
    'exact test only: no approximation is exported, and the 25-discordant floor a chi-square would have needed is carried in every verdict',
    'shipped',
  ],
  [
    'O-88',
    'Negative-control mutation',
    'measurement',
    'tools/ontology-independence.mjs --self-test',
    ['ontology-capabilities'],
    ['CONTRACT'],
    'each guard check is shown failing on a mutated copy',
    'shipped',
  ],
  [
    'O-89',
    'N-Triples serialisation round-trip',
    'contract',
    'parseNTriples / serializeNTriples',
    ['ontology-ntriples'],
    ['RDF-1.1'],
    'parse(serialise(graph)) equals the canonical graph, and every malformed line is refused with its number',
    'shipped',
  ],
  [
    'O-90',
    'Lexical baseline for term candidates',
    'learning',
    'core/ontology/learning/lexical.ts: rankByBm25',
    ['ontology-learning-lexical'],
    ['BEIR'],
    "offline: BM25 reproduces the hand-computed nDCG@10 on the fixture at k1=1.2, b=0.75, the postings rank exactly as a pass over every document does, and a repeated query term scores twice what a single occurrence scores; runner: per-dataset nDCG@10 against the Pyserini flat anchor for that same dataset, under the anchor's own analysis (`indexDocuments(set, 'english')`) as well as the product's, with any mean taken only over the datasets both sides cover (`cortex-eval` `beir.ts`)",
    'shipped',
  ],
  [
    'O-91',
    'sh:hasValue',
    'reasoning',
    'createOntologyGate().validate',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'one result per focus node whose value set omits the term; 98/98 partial and full on the pinned suite',
    'shipped',
  ],
  [
    'O-92',
    'sh:minLength, sh:maxLength, sh:pattern',
    'reasoning',
    'createOntologyGate().validate',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'length counted in code points, and a blank node is a violation rather than a skip',
    'shipped',
  ],
  [
    'O-93',
    'sh:minInclusive, sh:maxInclusive, sh:minExclusive, sh:maxExclusive',
    'reasoning',
    'createOntologyGate().validate',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'an incomparable pair is a violation, not a pass: dates with and without a timezone are unordered',
    'shipped',
  ],
  [
    'O-94',
    'sh:equals, sh:disjoint, sh:lessThan, sh:lessThanOrEquals',
    'reasoning',
    'createOntologyGate().validate',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'one result per node in the symmetric difference, not one result per shape',
    'shipped',
  ],
  [
    'O-95',
    'sh:languageIn, sh:uniqueLang',
    'reasoning',
    'createOntologyGate().validate',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'tags compared case-insensitively, subtags accepted for languageIn, one result per duplicated tag',
    'shipped',
  ],
  [
    'O-96',
    'sh:closed and sh:ignoredProperties',
    'reasoning',
    'createOntologyGate().validate',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'the result names the refused predicate as its path and the object as its value',
    'shipped',
  ],
  [
    'O-97',
    'sh:and, sh:or, sh:xone, sh:not',
    'reasoning',
    'createOntologyGate().validate',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'a shape reached only by reference is validated, not treated as conforming',
    'shipped',
  ],
  [
    'O-98',
    'sh:node and the qualified value shape family',
    'reasoning',
    'createOntologyGate().validate',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'qualifiedValueShapesDisjoint excludes siblings; without it the count is over-reported',
    'shipped',
  ],
  [
    'O-99',
    'Property paths, all six constructors',
    'reasoning',
    'evaluatePath / renderPath / readPath',
    ['ontology-paths'],
    ['SHACL-1.0'],
    'canonical results, cycle-safe closures, and oneOrMore differs from zeroOrMore by the start node',
    'shipped',
  ],
  [
    'O-100',
    'Shapes read from RDF',
    'contract',
    'readShapesGraph',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    'every uninterpreted sh: predicate is reported in `ignored`, never dropped silently',
    'shipped',
  ],
  [
    'O-101',
    'SHACL Core conformance run',
    'measurement',
    'tools/shacl-conformance.mjs',
    ['ontology-conformance'],
    ['SHACL-1.0'],
    '98/98 partial and full on snapshot f8f2489a46b1, with the blocked count printed beside it',
    'shipped',
  ],
  [
    'O-102',
    'Typed function DSL and forbidden-node refusal',
    'kernel',
    'checkDsl',
    ['ontology-kernel-functions'],
    ['CONTRACT'],
    'every forbidden key or string, unknown operator, bad reference, missing/extra/bad argument is refused with its path; the nine-operator set is closed',
    'shipped',
  ],
  [
    'O-103',
    'Function composition, type flow and canonical digest',
    'kernel',
    'composeFunction',
    ['ontology-kernel-functions'],
    ['CONTRACT'],
    "a reference only points to an earlier step, slot or input of the operator's input kind; the digest is over the canonical content",
    'shipped',
  ],
  [
    'O-104',
    'Function execution with operator and repair trace',
    'kernel',
    'executeFunction',
    ['ontology-kernel-functions'],
    ['CONTRACT'],
    'execution is a pure function of spec, snapshot and slots and reports the operator sequence and deduplicated repair reasons',
    'shipped',
  ],
  [
    'O-105',
    'Dual-graph trial before registration',
    'kernel',
    'trialFunction',
    ['ontology-kernel-functions'],
    ['CONTRACT'],
    'sample then full graph run; declared return kind equals produced kind, sample rows exist in sample, two full runs share a digest',
    'shipped',
  ],
  [
    'O-106',
    'Closed function catalog and freeze digest',
    'kernel',
    'createFunctionCatalog / registerFunction / freezeFunctionCatalog / verifyFunctionCatalog',
    ['ontology-kernel-functions'],
    ['CONTRACT'],
    'unique names, frozen catalogs refuse registration, and the digest is over the sorted (name, digest) list',
    'shipped',
  ],
  [
    'O-107',
    'Nine typed reasoning operators',
    'kernel',
    'OPERATOR_TABLE / executeFunction',
    ['ontology-kernel-functions'],
    ['CONTRACT'],
    'each operator validates its declared argument kinds and filters, traverses, projects or aggregates deterministically over the snapshot index',
    'shipped',
  ],
  [
    'O-108',
    'GraphSnapshot canonical fold, conflict and chunking',
    'kernel',
    'buildGraphSnapshot',
    ['ontology-kernel-snapshot'],
    ['CONTRACT'],
    'reverse input and any chunk size give one fingerprint; same (type, pk) folds count and conflicting bodies keep the canonical smaller one',
    'shipped',
  ],
  [
    'O-109',
    'Snapshot quarantine and dangling-link refusal',
    'kernel',
    'buildGraphSnapshot / gateGraph',
    ['ontology-kernel-snapshot'],
    ['CONTRACT'],
    'with quarantine off malformed or dangling input is refused; with it on the record is excluded and counted until no link dangles',
    'shipped',
  ],
  [
    'O-110',
    'Derived edges and incremental merge',
    'kernel',
    'mergeSnapshots',
    ['ontology-kernel-snapshot'],
    ['CONTRACT'],
    'derived edges follow declared rules from values rather than a model; merge equals a build over the concatenation and carries quarantine forward',
    'shipped',
  ],
  [
    'O-111',
    'Snapshot digest and result-row gates',
    'kernel',
    'gateGraph / gateRows',
    ['ontology-kernel-snapshot'],
    ['CONTRACT'],
    'a moved digest is refused; a result row that names no snapshot entity is refused',
    'shipped',
  ],
  [
    'O-112',
    'Compiled kernel and kernelId coverage',
    'kernel',
    'compileKernel',
    ['ontology-kernel-kernel'],
    ['CONTRACT'],
    'kernelId hashes S, F, O, G_fingerprint, OWS, policy, evaluator, toolchain, generation and parentRef; compileOntology.fingerprint is unchanged',
    'shipped',
  ],
  [
    'O-113',
    'Frozen kernel, deep freeze and mutation refusal',
    'kernel',
    'verifyKernelDigest / mutateKernel',
    ['ontology-kernel-kernel'],
    ['CONTRACT'],
    'the kernel is deep-frozen; a write attempt answers frozen-kernel; a re-derived id that differs is refused',
    'shipped',
  ],
  [
    'O-114',
    'Kernel execution span with logical ticks',
    'kernel',
    'executeKernel',
    ['ontology-kernel-kernel'],
    ['CONTRACT'],
    'one span per execution with closed tags and logical tick/ticks; no clock, model or I/O on the execution path',
    'shipped',
  ],
  [
    'O-115',
    'Sigma shape, approval signature and base check',
    'kernel',
    'parseSigma / signApproval',
    ['ontology-kernel-sigma'],
    ['CONTRACT'],
    'u, a, delta op/unit, rho and baseKernelId are validated; the signature covers canonical content and a tampered field is refused',
    'shipped',
  ],
  [
    'O-116',
    'Controlled patch rechecks, anchor regression and lineage',
    'kernel',
    'applySigmaPatch',
    ['ontology-kernel-sigma'],
    ['CONTRACT'],
    'S changes pass checkDl, F changes pass the dual-graph trial, anchor answers may not regress, and generation+1 keeps the previous kernel readable',
    'shipped',
  ],
  [
    'O-117',
    'Round cap and deterministic 20% sampling',
    'kernel',
    'roundSample',
    ['ontology-kernel-sigma'],
    ['CONTRACT'],
    'rounds above 5 are refused; the sample is max(1, ceil(0.2 n)) items ordered by the digest of round:item',
    'shipped',
  ],
  [
    'O-118',
    'Scoring denominator, counted outcomes and paired reporting',
    'measurement',
    'reconcileDenominator / finalizeResult / holmAdjust / clusterBootstrap / signFlipExact / cohenDz / passAtK',
    ['ontology-kernel-evaluator'],
    ['BOOTSTRAP'],
    'missing, duplicate and unknown scores are refused; empty/error/abstain count as 0; Holm, seeded cluster bootstrap, exact sign-flip (n<=16), dz and pass^k are fixed',
    'shipped',
  ],
  [
    'O-119',
    'Selective alignment completion on closed vocabularies',
    'learning',
    'core/ontology/learning/alignment.ts: proposeAlignments, extendAlignmentZone',
    ['ontology-alignment', 'ontology-oaei-oracle'],
    ['OAEI'],
    'token-normalised label keys lift the Conference ra1-M1 reading from 129/18/130 to 139/19/120 (P 0.8797, R 0.5367, F1 0.6667) with consistency violations 0; a caller assignment is admitted only for declared classes of both sides, at most one target per source, and carries the caller-supplied cue',
    'shipped',
  ],
  [
    'O-120',
    'Property alignment under a class correspondence',
    'learning',
    'core/ontology/learning/alignment.ts: proposePropertyAlignments',
    ['ontology-alignment', 'ontology-projection', 'ontology-oaei-oracle'],
    ['OAEI'],
    'property candidates are proposed lexically (exact, case-folded, token) and kept only when both kinds agree and the domain and range endpoints correspond in the class zone; admitted pairs assert equivalentProperty/subPropertyOf and pair kind mismatches are refused; OAEI ra1-M2 credits 18 true pairs (P 0.8571, R 0.3913, F1 0.5373) with consistency violations 0; a recall-first prompt variant cost 2.46 times more with no true-pair gain and was reverted',
    'shipped',
  ],
  [
    'O-121',
    'Refutation lane for negative entailments',
    'reasoning',
    'core/ontology/refutation.ts: refuteNegativeFacts',
    ['ontology-refutation'],
    ['OWL2-RL'],
    'a negative fact (distinct or not-instance-of) is entailed only when a consistent premise plus its asserted negation clashes in the same 78-rule chase; an inconsistent premise never reaches the lane; a consistent extension reports not-established, never false; budget exhaustion is undecided',
    'shipped',
  ],
  [
    'O-122',
    'Four-level certification ladder',
    'approval',
    'core/ontology/certification.ts: CERTIFICATION_TRANSITIONS',
    ['ontology-certification'],
    ['CONTRACT'],
    'draft, verified, certified and deprecated form an exhaustive table with no undefined transition standing in for a forbidden one; every attempt, refused or not, appends a decision; certified cannot re-verify and deprecated has no outgoing edge',
    'shipped',
  ],
  [
    'O-123',
    'Anchor before verification',
    'approval',
    'core/ontology/certification.ts: applyCertification (verify)',
    ['ontology-certification'],
    ['CONTRACT'],
    'verify refuses a record with no anchor (missing-anchor) or with an anchor that is not a 64-hex digest and a non-empty start:end span (malformed-anchor); a clean set is stored on the record',
    'shipped',
  ],
  [
    'O-124',
    'Signed attestation before certification',
    'approval',
    'core/ontology/certification.ts: applyCertification (certify)',
    ['ontology-certification'],
    ['CONTRACT'],
    'certify refuses while any declared gate is open, without a signature, without a key, or with a signature that does not verify over the domain-tagged payload of id, fingerprint, anchors and gates; deprecate requires a reason',
    'shipped',
  ],
];

export const ONTOLOGY_CAPABILITIES: readonly Capability[] = ROWS.map((row) => {
  const [id, name, family, surface, tests, benchmarks, acceptance, status] = row;
  const tier: BenchmarkTier = benchmarks.some(
    (benchmark) => BENCHMARKS[benchmark].tier === 'runner',
  )
    ? 'runner'
    : 'offline';
  return { id, name, family, surface, tests, benchmarks, acceptance, tier, status };
});

export type CapabilityCensus = {
  readonly total: number;
  readonly shipped: number;
  readonly specified: number;
  readonly byFamily: Readonly<Record<OntologyFamily, number>>;
  readonly byTier: Readonly<Record<BenchmarkTier, number>>;
  readonly benchmarked: number;
};

/** Counts, computed from the rows. Nothing in this object is typed by hand. */
export function capabilityCensus(
  capabilities: readonly Capability[] = ONTOLOGY_CAPABILITIES,
): CapabilityCensus {
  const byFamily: Record<OntologyFamily, number> = {
    learning: 0,
    reasoning: 0,
    kernel: 0,
    contract: 0,
    approval: 0,
    compliance: 0,
    extraction: 0,
    compilation: 0,
    evolution: 0,
    measurement: 0,
  };
  const byTier: Record<BenchmarkTier, number> = { offline: 0, runner: 0 };
  let shipped = 0;
  let benchmarked = 0;
  for (const capability of capabilities) {
    byFamily[capability.family] += 1;
    byTier[capability.tier] += 1;
    if (capability.status === 'shipped') shipped += 1;
    if (!capability.benchmarks.includes('CONTRACT')) {
      benchmarked += 1;
    }
  }
  return {
    total: capabilities.length,
    shipped,
    specified: capabilities.length - shipped,
    byFamily,
    byTier,
    benchmarked,
  };
}

export type CapabilityViolation = { readonly id: string; readonly problem: string };

/**
 * Integrity of the inventory.
 *
 * Returns violations rather than throwing: the guard prints them, a test asserts the list is empty,
 * and a caller that wants to inspect a draft inventory can do so without an exception. Every
 * violation is keyed by the row that caused it so a failure names the row rather than the file.
 */
export function validateCapabilities(
  capabilities: readonly Capability[] = ONTOLOGY_CAPABILITIES,
): readonly CapabilityViolation[] {
  const violations: CapabilityViolation[] = [];
  const seen = new Set<string>();
  for (const capability of capabilities) {
    if (seen.has(capability.id)) violations.push({ id: capability.id, problem: 'duplicate id' });
    seen.add(capability.id);
    // Three digits are allowed because the inventory is no longer bounded by ninety rows: the
    // constraint table alone is thirty-eight components across SHACL 1.0 and 1.2, and grouping them
    // into ten rows to stay under an arbitrary ceiling would hide the granularity a reader is here for.
    if (!/^O-\d{2,3}$/.test(capability.id)) {
      violations.push({ id: capability.id, problem: 'id is not O-N or O-NNN' });
    }
    if (capability.tests.length === 0) {
      violations.push({ id: capability.id, problem: 'no test cited' });
    }
    if (capability.benchmarks.length === 0) {
      violations.push({ id: capability.id, problem: 'no benchmark declared' });
    }
    for (const benchmark of capability.benchmarks) {
      if (BENCHMARKS[benchmark] === undefined) {
        violations.push({ id: capability.id, problem: `unknown benchmark ${benchmark}` });
      }
    }
    if (capability.status === 'shipped' && capability.surface.trim().length === 0) {
      violations.push({ id: capability.id, problem: 'shipped without a product surface' });
    }
    if (capability.acceptance.trim().length === 0) {
      violations.push({ id: capability.id, problem: 'no acceptance criterion' });
    }
  }
  return violations;
}

/** The shapes a caller can validate against, re-exported so a document-only consumer has one import. */
export type OntologyShapes = ShapesGraph;
