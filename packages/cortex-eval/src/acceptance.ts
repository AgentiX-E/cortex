/**
 * Every acceptance criterion the project claims, as data, with the number computed rather than quoted.
 *
 * ## The problem this solves
 *
 * Acceptance criteria used to live in eight `PREREG-*.md` files and four measurement reports, written in
 * prose, each with its own numbers. That arrangement fails in two ways that are both silent:
 *
 * - **A number in a document drifts from the code that produces it.** Nothing notices, because no build step
 *   reads the document.
 * - **A criterion with no current value cannot fail.** "MR should reach 85%" is a wish until something
 *   compares 69.6% against 85% and exits non-zero.
 *
 * So a criterion is a record: an id, a capability, a metric with a direction, a threshold, a **source** the
 * checker evaluates, a competitor figure with its comparability grade, and the rule for reverting if the
 * threshold is missed. `tools/acceptance-check.mjs` evaluates every row, prints a table, and fails the build
 * on a regression.
 *
 * ## Why the source is declared rather than the value
 *
 * A hard-coded `current: 0.75` is a second copy of a measurement, and two copies of one number is exactly how
 * a repository ends up disagreeing with itself. Each row instead says **where** the number comes from, and the
 * checker computes it at run time. A row whose source cannot be evaluated is `unrun` — not `pass`, and not a
 * number somebody remembered.
 *
 * ## The comparability grade, and why it is part of the criterion
 *
 * The memory-benchmark literature is full of numbers that cannot be compared: one system reports four
 * different LoCoMo scores depending on judge, reader and subset, and vendor self-reports diverge from
 * independent runs by 18–24 points. So every competitor figure carries a grade:
 *
 * | Grade | What it means |
 * | --- | --- |
 * | `A` | same dataset, same judge, same reader, same metric — the only grade that may be used to claim a gap |
 * | `B` | same dataset and metric, different reader or judge, or a proxy metric such as session hit rate |
 * | `C` | different dataset, different subset, or a vendor figure with no published recipe |
 *
 * A `C` number may motivate work. It may not appear in a claim of the form "we are behind X".
 */

/**
 * How comparable a competitor figure is to ours.
 *
 * Hand-attached while the figure is a citation. The moment a run exists, the grade stops being a judgement and
 * becomes a computation: `comparability()` in `competitor.ts` takes the two run configurations and returns it.
 * The two types are deliberately separate rather than aliased — one describes a citation, the other a run — and
 * `docs/PLAN-COMPETITOR-HARNESS.md` is the plan for replacing the first with the second.
 */
export type Grade = 'A' | 'B' | 'C';

/** Which direction passes. `equals` is for counts that must be exact, such as "no leakage". */
export type Comparator = 'at-least' | 'at-most' | 'equals';

/**
 * How the number is written, so a gap in points is not printed as a percentage of nothing.
 *
 * `count-mean` is a count averaged over repetitions, and it is a distinct unit because the two are printed
 * differently for a reason: there is no fractional prompt token (`C1`'s 12,105 is a mean whose decimals are
 * an artefact of the division), while `S17`'s 1.75 questions is the measurement -- rounding it to 2 prints a
 * number the artifact does not contain, and 2 would meet a bar that 1.75 does not.
 */
export type Unit = 'ratio' | 'points' | 'count' | 'count-mean';

/**
 * Whether a criterion is a **gate** or an **aim**.
 *
 * A gate is a number the project has already reached; falling below it is a regression and blocks. An aim is
 * a number it has not reached; missing it is the work, and blocking on it would mean the build can never be
 * green while the project is honest about its position. Both are reported, and the difference is the reason
 * the table can be trusted rather than maximised.
 */
export type Kind = 'gate' | 'aim';

/**
 * Where a criterion's current value comes from.
 *
 * Every variant is evaluated by the checker; none of them is a number typed into this file.
 */
export type Source =
  /** One arm of the controlled contradiction set, evaluated on the spot. */
  | { readonly kind: 'arm'; readonly arm: 'no-memory' | 'flat' | 'annotated' | 'gated' }
  /** How far the ledger arm is ahead of the same ranking without it, in accuracy points. */
  | { readonly kind: 'gap' }
  /**
   * What an append-only store is worth against no store at all, in accuracy points.
   *
   * The one reading on this fixture that can be **negative**, and the sign is the whole point: a store that
   * keeps superseded evidence can score below a deployment that never remembered anything, because a reader
   * with nothing declines and a reader with the wrong thing answers. TEPA (`arXiv:2608.07429`) measured
   * exactly that, append-only `0.210` against no memory `0.309`.
   */
  | { readonly kind: 'floor' }
  /** Facts served although the ledger had retired them, summed over the set. Must be zero. */
  | { readonly kind: 'leak' }
  /** The gap between the `gated` arm and the same set with one mechanism removed. */
  | { readonly kind: 'ablation'; readonly removed: string }
  /** A reading the knowledge probe produces from a review page. */
  | {
      readonly kind: 'probe';
      readonly reading:
        'strict-accepted' | 'unresolved-markers' | 'block-tokens' | 'naive-tokens' | 'block-saving';
    }
  /**
   * A number a runner wrote to a file, addressed by dotted path.
   *
   * Relative to the workspace root, not to this package: the evidence for a benchmark run lives beside the
   * documents that discuss it, because a number and the paragraph that qualifies it have to travel together.
   */
  | {
      readonly kind: 'artifact';
      readonly path: string;
      readonly key: string;
      /**
       * What the artifact has to say about itself for the number to describe the system as it is now.
       *
       * A path is not an identity. `S1` read `summary.json#overall.accuracy` for three rounds and printed
       * **83.45%** while the arm it names measured **90.85%** on the same 500 questions: the file was a real
       * measurement of a configuration that no longer existed, and nothing in it said so. An attestation is
       * the field that says so — each entry names a path the artifact must carry and the value it must hold,
       * and a miss is reported as **stale**, which is neither a pass nor a fail.
       */
      readonly attest?: readonly { readonly key: string; readonly equals: string | number }[];
    }
  /**
   * How many distinct built-in input formats the `cortex-io` registry resolves.
   *
   * Counted from `createBuiltinRegistry().capabilities()` at check time rather than typed here: an adapter
   * that was registered and then stopped resolving is a regression the table can catch, and a count written
   * down by hand is the second copy this file exists to delete.
   */
  | { readonly kind: 'formats' }
  /**
   * How many portal pages the `cortex-playground` HTTP server answers `200` on `GET`.
   *
   * The value is measured by starting the built server on an ephemeral port and requesting each documented
   * page; it is not the number of render functions an index happens to export, because a page that renders
   * but has no route is not a portal a user can reach.
   */
  | { readonly kind: 'portal' }
  /** No run exists. Reported as `unrun`, never as a pass. */
  | { readonly kind: 'unrun'; readonly reason: string };

/** One competitor figure, with the grade that decides what may be claimed with it. */
export type Competitor = {
  readonly name: string;
  readonly value: number;
  readonly grade: Grade;
  /** The recipe, so a reader can check the grade rather than take it. */
  readonly recipe: string;
};

export type Criterion = {
  readonly id: string;
  /** The capability, in the form a reader would search for. */
  readonly capability: string;
  readonly metric: string;
  /** What the number is measured on. Free text, because datasets have names not identifiers. */
  readonly dataset: string;
  readonly comparator: Comparator;
  readonly threshold: number;
  readonly unit: Unit;
  readonly kind: Kind;
  /**
   * The rows this number is only a reading of when they pass.
   *
   * ## Why a criterion needs its preconditions written down
   *
   * A number can be computable and still mean nothing. The case this was added for is `S12`: the semantic
   * layer's paired delta, whose registered form is `deltaQuestions >= -5` and whose mechanism **can be on and
   * reach nothing** -- an update is about the record it was authorised by, and a window that does not carry
   * that record is not the window it describes. On a population whose questions each bring their own corpus the
   * reach is zero by construction, so the delta is `0` because nothing was administered, not because nothing
   * was gained. `0` satisfies `>= -5`, so without a declared prerequisite the row would **pass** and say
   * nothing.
   *
   * A prerequisite that is itself `unrun` makes the dependent row `void` rather than `pass`: not a number, not a
   * regression, and not "we did not measure" either -- "we measured something that cannot answer the question".
   * The distinction matters because the repairs differ: an `unrun` row needs a dispatch, a `void` row needs a
   * population.
   */
  readonly requires?: readonly string[];
  /**
   * A known miss the project has decided not to fix, with the reason in `onMiss`.
   *
   * Reported, never hidden — and never counted as a build failure, because a criterion that is deliberately
   * unmet and a criterion that broke are different states and collapsing them teaches people to delete rows.
   */
  readonly accepted?: boolean;
  readonly source: Source;
  readonly competitors?: readonly Competitor[];
  /**
   * What happens when the threshold is missed.
   *
   * A criterion without this is a wish: the revert rule is the part that makes the measurement binding, and
   * it is written before the run for the same reason the threshold is.
   */
  readonly onMiss: string;
};

/**
 * Where the four category rows read from, and what the file has to say about itself.
 *
 * They used to read `summary.json`, which is four *independent dispatches* of a configuration that no
 * longer ships. `S1` was moved off that file three rounds ago with an attestation; `S2`-`S5` were left
 * on it, so the matrix printed `MR 71.7%` and `TR 78.3%` while the arm the project ships read **83.9%**
 * and **96.1%** on the same 500 questions -- the same defect `S1` had, four rows over, and it had already
 * been written down as "the distance between the two is one script".
 *
 * `tools/capability-ledger.py` is that script. Its file carries the run id, and the four clauses below are
 * what makes the rows about *this* system rather than about whichever artifact was read last: the mean
 * rather than one repetition, four repetitions rather than two, the shipping configuration label, and the
 * 500-question denominator that the per-category counts are taken from.
 */
const CATEGORY_LEDGER = 'cortex-docs/evidence/longmemeval/categories.json';

/**
 * The evidence files that name the configuration they were measured on, and have to name the registered one.
 *
 * ## Why this is a list and not a clause on a row
 *
 * `S1`'s third attestation clause was `shipping.arm == route-room`, and the note beside it made a claim that
 * turned out to be false: a label "cannot silently resolve to an older file". §13.336 adopted a six-route room
 * map; the label was still spelled `route-room` and still resolved, to the map it replaced. A label is a name,
 * and a name outlives its meaning -- which is the same defect as `S1` reading `summary.json` for three rounds,
 * one indirection further out.
 *
 * So the thing compared is the configuration, by fingerprint, against `tools/arm-config-baseline.json`, which
 * `arm-config-record.py --record` writes from the artifact that adopted it. That comparison spans two
 * repositories' roots and one file in each, which `attestationOf` cannot do with an in-file clause; it is
 * therefore a check of its own in `tools/acceptance-check.mjs`, and it fails the build rather than marking a
 * row, because an evidence file describing another configuration is not a reading of this one at all.
 *
 * The list is here rather than in the checker for the reason every other list is: this file is the single
 * statement of what the project claims, and a second copy in a script is a second statement.
 */
export const CONFIGURATION_ATTESTED: readonly { readonly path: string; readonly key: string }[] = [
  // `frontier.json` was on this list until §32, when `S1` stopped reading it. The list's rule is that a
  // file whose number a row reads must also carry the configuration that number was measured on, and a
  // six-arm study carries six of them: pinning its reference block to the live registration was only ever
  // true on the day the study was taken. The file is still evidence -- of the efficiency frontier, which
  // `C3` reads and which is `unrun` -- but it is no longer the file a row reads for a level.
  //
  // `route-room.json` was on this list for the same span and left it for a version of the same reason.
  // §236.152 re-recorded the baseline onto a dispatch of the arm rendered by form, and the pair file could
  // not follow: its control was rendered the other way, so regenerating it would have published the
  // rendering's +1.8 points as the room table's cost. `S1` moved to `categories.json`, which is the file the
  // registered configuration writes about itself *and* the file its four category rows already read -- one
  // artifact, one run, one fingerprint, one statistic per population. The pair stays as evidence of the
  // adoption that chose the room table, and it is listed below with the rendering it was measured at.
  { path: CATEGORY_LEDGER, key: 'configurationFingerprint' },
];

/**
 * The evidence files that name a configuration **on purpose not this one**, and the axis each departs on.
 *
 * ## Why the mirror image is a check
 *
 * `CONFIGURATION_ATTESTED` grew the check that a file a row reads must carry the registered
 * configuration. That leaves the other half unstated: a file whose whole value is that it is *not* the
 * registered arm — `no-ranking.json` (39.55%, `relevanceSignal=none`), `room-24k.json` (`S15`'s single
 * 24,000-character table), `lexical-index.json` (the offline lexical instrument), `route-room.json` (the
 * pair that chose the room table, rendered raw) — could drift into
 * carrying the registered fingerprint and keep passing every check in the repository, because none of
 * them asks what such a file is supposed to be. Its number would then be quoted as a contrast against
 * a configuration it no longer differs from.
 *
 * `departs` is prose, and that is deliberate: the fingerprint is a hash, so it cannot say *which* field
 * moved. Writing the axis down beside the file is what keeps the label honest — the same lesson
 * `route-room`'s paragraph records about names outliving their meanings.
 */
export const CONFIGURATION_COUNTERFACTUAL: readonly {
  readonly path: string;
  readonly key: string;
  readonly departs: string;
}[] = [
  {
    path: 'cortex-docs/evidence/longmemeval/no-ranking.json',
    key: 'configurationFingerprint',
    departs: 'relevanceSignal=none: the arrival-order arm, measured at 39.55%',
  },
  {
    path: 'cortex-docs/evidence/longmemeval/room-24k.json',
    key: 'configurationFingerprint',
    departs:
      'maxPromptCharsByRoute: `S15` cut `multi-session` to 24,000 and lost 1.30 points overall (6.20 on `MR`, 0 won / 6 lost on majority verdicts, p = 0.031)',
  },
  {
    // §236.152. The pair that adopted the room table (`S16` against `S9`), measured when `raw` was the
    // only rendering. It is a counterfactual now: the registration renders by form, so this file's 91.25%
    // is the level of a configuration the project no longer runs, and its `deltaQuestions` is still the
    // right number for the room because both sides of that pair were rendered the same way. Moving it here
    // is what makes the difference between "a reading of another configuration" and "a reading that
    // silently became the shipping level" a build failure rather than a paragraph.
    path: 'cortex-docs/evidence/longmemeval/route-room.json',
    key: 'configurationFingerprint',
    departs:
      "resolution=raw: `S16`'s pair, measured before §236.152 re-recorded the baseline by form",
  },
  {
    path: 'cortex-docs/evidence/longmemeval/lexical-index.json',
    key: 'configurationFingerprint',
    departs:
      'indexEmbedding=none, lexicalWeighting=bm25: the lexical-only deployment, which is the shipping arm ' +
      'for a caller with no embedder (91.30%)',
  },
];

const CATEGORY_ATTEST = [
  { key: 'accuracySource', equals: 'repetition-mean' },
  { key: 'runs', equals: 4 },
  { key: 'arm', equals: 'route-room' },
  { key: 'pooled.denominator', equals: 500 },
] as const;

/**
 * The criteria.
 *
 * Grouped by capability, and the order inside a group is the order the work happened — which is also the
 * order in which a failure is cheapest to diagnose.
 */
export const CRITERIA: readonly Criterion[] = [
  // ---- the relation gate (step 28) ---------------------------------------------------------------
  {
    id: 'G1',
    capability: 'relation-preserving split',
    metric: 'share of reviewed pairs the strict gate accepts',
    dataset: 'the 20 pairs the reviewer judged (A3 round 1)',
    comparator: 'at-least',
    threshold: 0.7,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'probe', reading: 'strict-accepted' },
    onMiss:
      'A gate that refuses most proposals is a gate the product cannot ship. Revert to `policy: record` for the shipping path and re-derive the v6 prompt before re-testing; do not lower the threshold.',
  },
  {
    id: 'G2',
    capability: 'relation-preserving split',
    metric: 'unresolved markers the gate reports',
    dataset: 'the same 20 pairs',
    comparator: 'equals',
    threshold: 5,
    unit: 'count',
    kind: 'gate',
    source: { kind: 'probe', reading: 'unresolved-markers' },
    onMiss:
      'A different count means either the marker table or the census changed without the other. Diff the two tables before touching either — the two implementations are supposed to share one list.',
  },
  {
    id: 'G3',
    capability: 'relation-preserving split',
    metric: 'token saving of the grouped block against self-contained blocks',
    dataset: 'g00, the reviewed pair with an explicit causal marker',
    comparator: 'at-least',
    threshold: 0.3,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'probe', reading: 'block-saving' },
    onMiss:
      'The grouping argument is quantitative, so a saving below 30% means the grouping stopped paying. Measure `naive-tokens` beside it and revert the frame-once rendering if the ratio moved.',
  },

  // ---- cost ownership (round 87) ------------------------------------------------------------------
  //
  // These two read a census written by `tools/embedding-reuse-census.mjs`, which asks three questions of one
  // `CortexMemory` over a fixed four-turn corpus twice -- once with the embedding store and once with
  // `reuse: false`. They are gates rather than aims because both properties were reached the round the store
  // landed, and because the failure they prevent is a **silent** one: an index that re-embeds its corpus per
  // question produces exactly the same answers as one that does not, so no accuracy row can see the defect.
  {
    id: 'C5',
    capability: 'embedding cost',
    metric: 'texts embedded by the second question over an unchanged corpus',
    dataset: 'synthetic: 4 turns, 3 questions, `tools/embedding-reuse-census.mjs`',
    comparator: 'equals',
    threshold: 1,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/embedding-reuse/census.json',
      key: 'secondQuestionEmbedTexts',
    },
    competitors: [
      {
        name: 'Mem0',
        value: 6787,
        grade: 'B',
        recipe:
          'mean tokens of retrieved context per query on LongMemEval (mem0, `memory-benchmarks`); a token ' +
          'count where ours is a text count, so the two are not the same unit and the figure is context for ' +
          'the axis rather than a row we may claim a gap against.',
      },
    ],
    onMiss:
      'A second question that embeds more than its own query means the store did not reach the index. Check ' +
      'that `CortexMemory` still passes `store` into `SearchIndexOptions` and that `reuse` was not turned off ' +
      'in the arm under test; do not relax this to "fewer than the corpus".',
  },
  {
    id: 'C6',
    capability: 'embedding cost',
    metric: 'prompts identical between the store and `reuse: false`',
    dataset: 'the same three questions, both arms',
    comparator: 'equals',
    threshold: 1,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/embedding-reuse/census.json',
      key: 'identicalPrompts',
    },
    onMiss:
      'A cache that changes the prompt has changed the ranking, which makes it a defect rather than a result. ' +
      'Revert the store before reading any accuracy from the run: the two arms are no longer one variable ' +
      'apart.',
  },
  {
    id: 'C7',
    capability: 'verifiable erasure',
    metric: 'occurrences of an erased sentence across every table of both stores',
    dataset: 'synthetic: 2 sentences, 5 surfaces, `tools/erasure-census.mjs`',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/erasure/census.json',
      key: 'residualOccurrences',
    },
    competitors: [
      {
        name: 'AfterDeleteBench, exact source deletion',
        value: 0.68,
        grade: 'C',
        recipe:
          'a recovery *rate* over 200 synthetic secrets with a fixed-weight reader, hierarchical memory: 0.680 ' +
          'in-distribution and 0.640 held-out, against 0 of 200 for never-exposed controls (arXiv:2610.31366). ' +
          'A behavioural rate where ours is a deterministic occurrence count, so this is the direction and the ' +
          'magnitude of the failure mode rather than a number we may subtract from',
      },
      {
        name: 'MemCut, LLM-guided deletion of ten extra turns',
        value: 0.39,
        grade: 'C',
        recipe:
          'residual recovery after deleting ten additional turns from twenty retrieval candidates: 39-76% ' +
          'across five memory designs and four LLMs (arXiv:2610.21405). The low end is quoted because it is ' +
          'the best case their baselines reached; ours counts surviving copies instead of asking a reader',
      },
    ],
    onMiss:
      'A surviving occurrence means a copy outlived the delete, and the copies that leak are the derived ones, ' +
      'not the row: a card keeps the wording, the turn it came from and the turns around it; a release record ' +
      'keeps the wording and its digest. Repair the erasure, never the threshold -- relaxing this to "no ' +
      'verbatim copy in the facts table" measures the one copy that was never in doubt.',
  },
  {
    id: 'C8',
    capability: 'verifiable erasure',
    metric: 'read paths that still return an erased sentence',
    dataset: 'the same session: private evidence, shared evidence, the export, the release log',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/erasure/census.json',
      key: 'leakingReadPaths',
    },
    competitors: [
      {
        name: 'AfterDeleteBench, provenance-aware closure',
        value: 0,
        grade: 'B',
        recipe:
          'the one defence that eliminated recovery in every tested cell: retire the source *and every ' +
          'descendant traced to it* (arXiv:2610.31366). It is a behavioural audit rather than a read-path ' +
          'enumeration, so the grade is B and the claim is "the same mechanism reaches zero", not "we match a ' +
          'published number"',
      },
    ],
    onMiss:
      'A leaking read path is the specific failure AfterDeleteBench measures: the store says the row is gone and ' +
      'a surface still answers with it. Each of the four is a different copy -- the shared one is the one a ' +
      'colleague read, the card is the one the owner exports -- so check which one answered before touching ' +
      'anything, and do not treat an empty private scope as evidence that the shared scope is clean.',
  },

  // ---- the assumption ledger (step 29) -----------------------------------------------------------
  {
    id: 'K0',
    capability: 'assumption ledger',
    metric: 'accuracy of the ledger arm on the controlled set',
    dataset: 'controlled contradiction set, 17 cases',
    comparator: 'equals',
    threshold: 1,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'arm', arm: 'gated' },
    onMiss:
      'Every case in the set is one the design claims to answer. Missing one means either the mechanism regressed or a case was added without a mechanism behind it; the per-family table says which.',
  },
  {
    id: 'K1',
    capability: 'assumption ledger',
    metric: 'accuracy points the ledger arm gains over the same ranking without it',
    dataset: 'controlled contradiction set, 17 cases',
    comparator: 'at-least',
    threshold: 0.4,
    unit: 'points',
    kind: 'gate',
    source: { kind: 'gap' },
    onMiss:
      'If the ledger does not beat the flat ranking on a set built to contain the failures it addresses, the mechanism is not doing what it claims. Read the per-family breakdown before changing anything: an even gap across families means the baseline moved, not the mechanism.',
  },
  {
    id: 'K2',
    capability: 'assumption ledger',
    metric: 'accuracy with the persistence mechanism removed',
    dataset: 'the same 17 cases',
    comparator: 'at-most',
    threshold: 0.65,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'ablation', removed: 'persistence' },
    onMiss:
      'Removing retirement should be expensive. If it is cheap, the fixture stopped containing retired facts and the reading is about the fixture.',
  },
  {
    id: 'K3',
    capability: 'assumption ledger',
    metric: 'facts served although the ledger retired them, summed over the set',
    dataset: 'the same 17 cases, gated arm',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: { kind: 'leak' },
    onMiss:
      'Any leak is a defect in `assemble` rather than a threshold too tight. The exclusion is supposed to happen before ranking, so a leak means a path bypassed it.',
  },

  // ---- the comparison the fixture never had a floor for -------------------------------------------
  //
  // Every arm on the controlled set was compared to another arm, so the set could price a mechanism and
  // could never price *memory itself*. TEPA (`arXiv:2608.07429`) is the paper that makes that a defect
  // rather than an omission: during full reversal, append-only and last-write-wins both score `0.210`
  // while **no memory at all** scores `0.309`, because a reader with nothing declines and a reader handed
  // the superseded value answers. A store below the floor is not a weak store; it is a store that makes
  // the product worse than not having one, and nothing on this page could have shown that.
  //
  // The arm is the product with an empty candidate list, not a second implementation of "answer from
  // nothing" -- `resolve` passes `ranked: []` down the same `assemble` call every other arm uses, so a
  // difference between the floor and an arm is a difference the product would also show.
  {
    id: 'V1',
    capability: 'memory pollution',
    metric: 'accuracy points an append-only store is worth against no store at all',
    dataset: 'controlled contradiction set, 17 cases, `flat` minus `no-memory`',
    comparator: 'at-least',
    threshold: 0,
    unit: 'points',
    kind: 'gate',
    source: { kind: 'floor' },
    competitors: [
      {
        name: 'TEPA, append-only against no memory',
        value: -0.099,
        grade: 'B',
        recipe:
          'the paper\u2019s controlled hidden-regime drift, 50 seeds, full-reversal phase: append-only 0.210, last-write-wins 0.210, no memory 0.309, so the difference is \u22120.099. Same shape as this row and the same unit -- two accuracies subtracted -- measured on its own synthetic drift rather than on this fixture, which is why it is a B and not an A',
      },
    ],
    onMiss:
      'The reading is the sign, and a negative one is a finding rather than a broken fixture. It means the loses column outgrew the gains column: the store still answers questions whose gold is a fact, but it answers questions whose gold is "unknown" with a superseded fact, and the second is what memory pollution *is*. At zero the store is worth exactly nothing on a set built to contain contradictions, which is the honest description of an append-only design and the reason revocation is a mechanism rather than a tidy-up. The repair for a negative reading is revocation, never deletion: TEPA keeps revoked precedents in an archive for audit, and a store that forgets to fix a score is a store that cannot answer a dated question -- `h-city-as-of-january` and `c-city-as-of-march` are in this same set and both need the superseded fact to still exist.',
  },
  // ---- temporality and the plan lifecycle (step 30) ----------------------------------------------
  {
    id: 'T1',
    capability: 'settled fact versus plan',
    metric: 'accuracy with the futurity axis not read',
    dataset: 'the same 17 cases',
    comparator: 'at-most',
    threshold: 0.9,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'ablation', removed: 'temporality' },
    onMiss:
      'The axis is supposed to cost accuracy when removed, on two families at once. A null means the fixture no longer contains a commitment that competes with a fact.',
  },
  {
    id: 'T2',
    capability: 'settled fact versus plan',
    metric: 'accuracy with the immutability protection removed',
    dataset: 'the same 17 cases',
    comparator: 'at-most',
    threshold: 0.95,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'ablation', removed: 'immutability' },
    onMiss:
      'With the protection off, a later trip retires an earlier one. If that costs nothing, the settled-event case stopped being built.',
  },
  {
    id: 'T3',
    capability: 'settled fact versus plan',
    metric: 'accuracy with declared fulfilment not applied',
    dataset: 'the same 17 cases',
    comparator: 'at-most',
    threshold: 0.95,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'ablation', removed: 'fulfil' },
    onMiss:
      'A plan that is never marked fulfilled answers no question about what happened. A null here means the case whose only evidence is the declaration was dropped.',
  },
  {
    id: 'T4',
    capability: 'settled fact versus plan',
    metric: 'accuracy with the lapse transition removed, which must not move',
    dataset: 'the same 17 cases',
    comparator: 'equals',
    threshold: 1,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'ablation', removed: 'lapse' },
    onMiss:
      'This row is a recorded structural null: supersession separates two plans on one slot before `lapse` is consulted. A move means the two mechanisms started overlapping differently — investigate before accepting the improvement.',
  },

  // ---- the date frame and the reader (earlier steps, still binding) ------------------------------
  {
    id: 'D1',
    capability: 'extraction fidelity',
    metric: 'share of atoms that are verbatim runs of their frame',
    dataset:
      'LongMemEval-S `IE`, 150 questions x 4 repetitions, dispatch 48704774588, `pairing=extraction`',
    comparator: 'at-most',
    threshold: 0.45,
    unit: 'ratio',
    kind: 'aim',
    // Read at **7.1%** on the registration's own dispatch: 671 of 9,449 published atoms are verbatim runs of
    // the turn they came from. The bar was written for the failure `MEASURE-DISTILLATION.md` priced -- an
    // "atom" that is the first 240 characters of a turn, i.e. a window with extra steps -- and 7.1% says the
    // proposer is not doing that.
    //
    // The reading is worth more than its verdict, because the arm that produced it lost 22.5 questions of
    // accuracy while passing this guard. A guard aimed at slicing cannot see paraphrase, and paraphrase is
    // the direction this arm failed in: an atom that keeps the action and drops the entity ('coupons are sent
    // to email subscribers' from 'Target sends coupons to Target's email subscribers') is maximally distant
    // from a slice and equally distant from the turn. `PREREGISTRATION-EXTRACTION.md` §6 records the reading
    // and what the next guard has to measure instead -- entity retention, not verbatim share.
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/extraction-ie.json',
      key: 'extraction.verbatimShare',
    },
    onMiss:
      'Above 45% the proposer is cutting sentences rather than extracting facts, which is the complaint that started this line of work.',
  },
  {
    id: 'R1',
    capability: 'abstention recovery',
    metric: 'net correct answers gained by the recovery pass',
    dataset: 'LongMemEval-S, 500 questions, DeepSeek reader',
    comparator: 'at-least',
    threshold: 1,
    unit: 'count',
    kind: 'aim',
    accepted: true,
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/recovery.json',
      key: 'recovery.net',
    },
    onMiss:
      'Measured at 404 against 405: the pass converts one refusal and costs two. Keep `reviewPass: none` as the default; the criterion stays here so a future run cannot quietly re-enable it.',
  },
  {
    id: 'S1',
    capability: 'end-to-end memory',
    metric: 'overall LongMemEval-S accuracy, official judge',
    dataset: 'LongMemEval-S, 500 questions',
    comparator: 'at-least',
    threshold: 0.91,
    unit: 'ratio',
    // A gate, and the promotion is the point of this row rather than a detail of it. The threshold was 85%
    // against a **83.45%** reading and could never be green; the reading then moved to 90.85% and the row was
    // not re-read, because an `aim` that is met is easy to leave as an `aim` — it still prints `pass` and
    // still blocks nothing. A criterion that cannot fail after it has been reached is the row this matrix was
    // built to prevent, so the row changes class in the same edit that re-hangs it.
    //
    // The threshold is 91.0%, and it is derived rather than rounded. It was derived against a shipping arm
    // reading **91.95%** and a four-repetition standard error of **0.43 points** (`noiseFloor`, measured from
    // `ablation.featureCorrectByRun`, not assumed): 2.2 standard errors below the reading, and 1.15 points
    // above the arm that reading replaced (90.85%).
    //
    // Round 57 moved the reading to **91.05%** without touching the threshold, and the margin is now 0.05
    // points. That is the honest consequence of §13.336 and it is recorded rather than repaired: the room map
    // that ships reads 0.90 points below the map it replaced, which is inside the 0.90-point span three draws
    // of the predecessor configuration produced (91.95 / 91.65 / 91.05), so no capability changed — and the
    // bill fell 24.2%, which is the axis the adoption was for. Lowering the threshold to restore the margin
    // would be indistinguishable from lowering the bar to stay green, which this file refuses everywhere else;
    // leaving it means the next dispatch that reads below 91.0 is reported as a regression whether or not one
    // occurred, and that is a fact about the population's resolution rather than about this row.
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: CATEGORY_LEDGER,
      key: 'pooled.mean',
      // This row read `frontier.json#shipping.accuracy` until §32, and `route-room.json#overall.accuracy`
      // until §236.152. Each move was the same discovery one level down: the file was *about* something
      // else. `frontier.json` is a six-rung study whose reference arm happened to be the registered one on
      // the day it was taken; `route-room.json` is `S16`'s **pair**, and a pair cannot follow the
      // registration across a rendering change, because the control it was measured against was rendered
      // the old way -- the tool refuses to take that pair at all, which is the check §236.152 added after
      // trying it.
      //
      // The row now reads the pooled row of the capability ledger: the registered configuration's own file,
      // computed from the same masks as `S2`-`S5`, carrying the same fingerprint. `pooled.mean` and the old
      // `overall.accuracy` were two implementations of one statistic and agreed at 0.9125 for as long as
      // both were green -- which is the definition of a second copy, not of a second opinion.
      //
      // Four clauses, and they are `S2`'s: the mean rather than one repetition (`feature.metrics` is one
      // pass and read 90.20% where the mean read 90.85%), four repetitions rather than two, the label the
      // registered arm runs under, and the 500-question denominator. `S2`-`S5` read the same file with the
      // same four, so the five rows cannot disagree about what makes the file evidence.
      attest: CATEGORY_ATTEST,
    },
    competitors: [
      {
        name: 'memoricai',
        value: 0.858,
        grade: 'A',
        recipe:
          'LongMemEval-S, 500 questions, official prompts, gpt-4o-2024-08-06 as reader and judge (~11k-token contexts)',
      },
      {
        name: 'Supermemory',
        value: 0.816,
        grade: 'A',
        recipe:
          'the published GPT-4o-reader configuration, measured by a third party on the same 500 questions rather than reported by the vendor — the grade-C Supermemory row below is the same system reporting itself, 15.4 points higher',
      },
      {
        name: 'Zep',
        value: 0.712,
        grade: 'A',
        recipe: 'as reported in Zep\u2019s own LongMemEval paper, GPT-4o reader',
      },
      {
        name: 'full-context GPT-4o',
        value: 0.602,
        grade: 'A',
        recipe: 'the paper baseline: the whole history in the window',
      },
      {
        // The row that decides what S1's threshold means. An oracle run is handed the gold evidence and asked
        // only to read it, so its score is the ceiling for a GPT-4o-class reader on this benchmark. Cortex sits
        // 1.6 points under it, which is why raising the reader is a separate question from improving retrieval:
        // no retrieval change can move a score past the reader that reads it.
        name: 'oracle context, GPT-4o',
        value: 0.824,
        grade: 'B',
        recipe:
          'one oracle configuration: the answer evidence handed over, GPT-4o reading it. **Not a ceiling** — see onMiss',
      },
      {
        // The row that retired "oracle is the reader ceiling". A raw-RAG pipeline — timestamps, chunking,
        // dense retrieval, reranking, no extraction and no rewriting — reads 87.53 with a GPT-4o-mini reader,
        // which is 5.1 points *above* the oracle figure. So 82.4 was a configuration, not a bound, and the
        // inference "we are 1.6 under the ceiling so retrieval is nearly done" does not survive it.
        //
        // It also matters for a second reason: this pipeline is the shape Cortex already has. No LLM
        // extraction at ingest, no fact rewriting, raw turns plus dates, hybrid retrieval, a reranking stage.
        // A same-shaped system reaching 87.53 is the strongest evidence available that the distance from
        // 80.80 is mostly the reader rather than the architecture.
        name: 'Raw-RAG (naive, GPT-4o-mini)',
        value: 0.8753,
        grade: 'B',
        recipe:
          'arXiv:2610.30755: timestamps, chunking, dense retrieval and reranking over raw turns, no extraction, no rewriting — 87.53 against the strongest agentic memory system at 87.40',
      },
      {
        // The one row measured with a DeepSeek reader, which is the reader this arm uses. StateMem reports
        // 0.656 on LongMemEval with DeepSeek and 0.580 with Qwen, against Mem0 at 0.594 and full history
        // lower still. It is the only published DeepSeek-reader reading on this benchmark, so it is the only
        // (weak) anchor for what 80.80 means: 15.2 points above it, on a different corpus version and judge.
        name: 'StateMem (DeepSeek reader)',
        value: 0.656,
        grade: 'B',
        recipe:
          'arXiv:2608.19652: state-tracking memory, DeepSeek reader — 0.656; the only published DeepSeek-reader figure on this benchmark',
      },
      {
        // The controlled half of Mastra's own reader ablation: same memory system at 84.23% (GPT-4o) and 94.87%
        // (GPT-5-mini). Both are vendor-reported, so neither is grade A, but the *difference* between them is a
        // single-variable experiment on the reader and it is larger than this project's entire gap.
        name: 'Mastra OM, GPT-4o',
        value: 0.8423,
        grade: 'B',
        recipe: 'vendor research page: observational memory, GPT-4o reader, GPT-4o judge',
      },
      {
        name: 'Mem0 OSS, reproduced',
        value: 0.324,
        grade: 'B',
        recipe:
          'benchd.ai, six systems on 500 questions: open-source Mem0 at 32.4% against a 57.6% no-memory baseline — a reproduction of a vendor 94.4%, which configures LLM extraction this run does not',
      },
      {
        name: 'no-memory baseline',
        value: 0.576,
        grade: 'B',
        recipe:
          'benchd.ai: the whole history in the window with no memory system — the bar a memory system has to clear before any leaderboard comparison is interesting',
      },
      {
        name: 'Hindsight (vendor)',
        value: 0.946,
        grade: 'C',
        recipe:
          'vendor-reported; reader, judge and preprocessing not published in a form that can be reproduced',
      },
      {
        name: 'Mastra OM, GPT-5-mini',
        value: 0.9487,
        grade: 'C',
        recipe:
          'vendor research page, strongest reader — the same memory system as the GPT-4o row above, differing only in the model that reads it, which is what makes the 10.6-point gap an experiment on the reader',
      },
      {
        // The row that shows what a vendor's own number is worth, and it is the sharpest single piece of
        // evidence in this table. Supermemory appears TWICE above and here: 0.816 as the GPT-4o-reader
        // configuration measured by an independent comparison (grade A), and 0.970 as the vendor's own
        // report on the same benchmark, same 500 questions, same GPT-4o reader (grade C). Same system, same
        // model, same dataset, **15.4 points apart**. Nothing about the difference is disclosed as a
        // mechanism: the vendor publishes category scores and a run count, the independent comparison
        // publishes a configuration. That gap is larger than this project's entire distance to grade A, so
        // a campaign that quotes vendor figures as targets is aiming at a number nobody can reproduce --
        // which is why §13.220 made the artifact's own configuration part of what the job checks.
        name: 'Supermemory (self-reported, GPT-4o)',
        value: 0.97,
        grade: 'C',
        recipe:
          'vendor comparison page, LongMemEval-S 500 questions, GPT-4o answering: 97% overall with per-category 97/100/95/100/95/96. The SAME system reads 81.6% in the independent comparison two rows up, so this figure prices the reporting difference rather than the memory',
      },
      {
        name: 'agentmemory V4',
        value: 0.962,
        grade: 'C',
        recipe:
          'single deterministic run, Claude Opus 4.6 reader, GPT-4o judge seed 42, six-signal retrieval — the second-highest figure in this table, and the least comparable: one run, no repetitions, no configuration record',
      },
      {
        // Highest published S-number that states its setting. Included because the previous table's top
        // row (agentmemory V4) is a single deterministic run, and a claim to "highest published" needs the
        // runner-up that is stated in a form a reader can argue with.
        name: 'Agent Zero Memory (Zero Labs)',
        value: 0.956,
        grade: 'C',
        recipe:
          'arXiv, August 2026: gpt-5.5 answering, 92.2 to 95.6 across eight answer models, 500 questions; the setting is not stated and the judge model is not named',
      },
      {
        // The managed-platform number, and the reason the OSS row reads 32.4: the 94.4 configures an LLM
        // extraction pass and a top-200 retrieval budget that the open-source package does not.
        name: 'Mem0 managed platform, GPT-5',
        value: 0.944,
        grade: 'C',
        recipe:
          'vendor memory-benchmarks repository, April 2026 algorithm: 472 of 500 at a top-200 retrieval budget, GPT-5 as answer model AND as judge — self-reported, and the OSS package reproduced at 32.4 two rows up',
      },
      {
        name: 'Graphonomous (QA proxy)',
        value: 0.926,
        grade: 'C',
        recipe:
          'keyword-recall proxy rather than the official judge, on an oracle split — not the same metric',
      },
      {
        // The highest published figure on this benchmark, and the row that ended "the gap to close is 85.8%".
        // Vendor-reported with a stronger reader than any grade-A row, so it may motivate and may not be
        // quoted as a gap: the same vendor publishes 90.2 for the same memory with a GPT-4o reader, which is
        // the row below and the only published figure in this arm's reader class.
        name: 'Recallium (Claude Opus 5.5 reader)',
        value: 0.984,
        grade: 'C',
        recipe:
          'vendor benchmark page, 2026-10-17: 500 questions, Claude Opus 5.5 reader, official GPT-4o grading prompts, 3.8 results handed to the reader per question; six of six disclosure conditions stated. Self-reported and not reproduced',
      },
      {
        // The closest like-for-like row in the table: same dataset, same official judge, a GPT-4o-class
        // reader, and a disclosed depth. It is grade B rather than A only because this arm's judge is its own,
        // which is why "level with Recallium" is the most this row can license.
        name: 'Recallium (GPT-4o reader)',
        value: 0.902,
        grade: 'B',
        recipe:
          'the same vendor run with the official LongMemEval reader script and GPT-4o, official grading prompts, 3.8 results per question — same memory as the row above, differing only in the model that reads it',
      },
      {
        name: 'ContextStream (Claude Opus 5.5 reader)',
        value: 0.968,
        grade: 'C',
        recipe:
          'vendor benchmark page, 2026-10-27: 484 of 500 through the production API, Claude Opus 5.5 reader, official pinned GPT-4o judge, Wilson 95% CI [94.9, 98.0]; the held-out half of the suite reads 96.0% (239/249)',
      },
    ],
    onMiss:
      'Below 91.0% means the shipping configuration gave back the +1.10 points this round certified, and the ' +
      'first thing to read is the ladder rather than the total: `route-room` is ahead of `registered` by ' +
      '0.50 points for `ask: verbatim-acts` and 0.60 for the route room, each measured as its own single-' +
      'variable step, and the two add up to the 1.10 the combined pair reads. A total that drops while both ' +
      'steps hold is a dispatch problem; a total that drops because one step stopped paying is a mechanism ' +
      'that regressed, and the ladder names which. **Do not raise the reader to answer this row** — the ' +
      'reader axis is priced by `M1`, and changing it here would make the number incomparable with every ' +
      'reading in this file. ' +
      'The history matters for the same reason the attestation exists: this row read **83.45%** for three ' +
      'rounds off `summary.json`, which is four *independent dispatches* of a configuration that no longer ' +
      'ships, while the arm it names measured 90.85% on the same 500 questions. The 7.4-point error was not ' +
      'a wrong number — it was a correct number about a different system, which is why the repair is an ' +
      'attestation on the source and not an edit to the figure. ' +
      '**A retracted reading is recorded here rather than deleted**: an earlier version called the 82.4% ' +
      'oracle a reader ceiling and inferred that a seat 1.6 points under it meant retrieval had little left ' +
      'to buy. arXiv:2610.30755 retired that inference — a naive raw-RAG pipeline reads 87.53 with a ' +
      'GPT-4o-mini reader, above the oracle. So 82.4 was a configuration and not a bound.',
  },
  {
    id: 'S2',
    capability: 'knowledge update',
    metric: 'LongMemEval-S knowledge-update category',
    // The denominator is the local regrouping, and the published split is 78. Renaming the dataset to the
    // number the file actually divides by is the whole of this edit's point: a row that says 78 and divides
    // by 72 is a row whose percentage is right and whose population is wrong.
    dataset: 'LongMemEval-S, 72 questions (local regrouping; the published split is 78)',
    comparator: 'at-least',
    threshold: 0.85,
    unit: 'ratio',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: CATEGORY_LEDGER,
      key: 'categories.KU.mean',
      attest: CATEGORY_ATTEST,
    },
    onMiss:
      'Reads 88.5% off the shipping arm, up from the 87.2% the stale file reported. A regression here after a ' +
      'ledger change means the ledger is retiring a fact the judge wanted named -- and the exact interval is ' +
      '**[77.6, 94.1] on 72 questions**, so only a fall of more than about ten points is distinguishable from ' +
      'this population at all. A reading inside that band is a dispatch, not a regression: the first thing to ' +
      'check is that `categories.json` still names the arm and the run, because a stale file is the failure ' +
      'mode this row was re-hung to end.',
  },
  {
    id: 'S3',
    capability: 'multi-session reasoning',
    metric: 'LongMemEval-S multi-session category',
    dataset: 'LongMemEval-S, 121 questions (local regrouping; the published split is 133)',
    comparator: 'at-least',
    threshold: 0.85,
    unit: 'ratio',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: CATEGORY_LEDGER,
      key: 'categories.MR.mean',
      attest: CATEGORY_ATTEST,
    },
    onMiss:
      // The prose that used to be here said "at 69.6% this is the largest deficit" and named retrieval as
      // the cause. Both halves were readings of the dead configuration. The corrected reading is 83.9%, and
      // the correction changes the *kind* of the question: the remaining gap is 1.1 points, and this
      // population's own resolution floor is **9.4 points** at 80% power (Miller, arXiv:2411.00640). So the
      // row cannot be evidence of a deficit, and a threshold 1.1 points above a 121-question reading is
      // decoration in the sense `S1`'s 85% was decoration against 83.45%. The row stays because the number is
      // real and the direction is not: what is measurable on multi-session is a **paired** gain, which is
      // `S8`, and that is why `S8` was registered as a count rather than a ratio.
      "Reads 83.9% on 121 questions, and the 1.1-point gap to the threshold is **inside this population's " +
      'own resolution floor of 9.4 points**, so a miss here is not evidence of a deficit and a pass would not ' +
      'be evidence of a gain. The measurable form of this target is `S8`, which counts paired conversions ' +
      'instead of differencing two ratios: 121 questions cannot see a one-point move, and no number of ' +
      "repetitions changes that, because repetitions divide the reader's noise and not the question sample. " +
      'What a reading here can still do is catch a **large** regression, which is why the row is kept.',
  },
  {
    id: 'S4',
    capability: 'temporal reasoning',
    metric: 'LongMemEval-S temporal-reasoning category',
    dataset: 'LongMemEval-S, 127 questions (local regrouping; the published split is 133)',
    comparator: 'at-least',
    threshold: 0.94,
    unit: 'ratio',
    // Promoted from `aim` to `gate` in the round that re-hung it, for the reason `S1` gives: an aim that is
    // met and left as an aim prints `pass` while blocking nothing. The threshold is derived, not rounded --
    // the arm reads **96.06%**, the four repetitions are 120/122/125/121 of 127, their standard deviation is
    // 2.08 points and the standard error of the mean is 1.04, so 94.0 is **1.98 standard errors** below the
    // measured value. A red gate therefore means a real loss of at least the size of the whole old aim's
    // remaining gap, and the old aim's 85% is now unreachable-by-regression rather than a target.
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: CATEGORY_LEDGER,
      key: 'categories.TR.mean',
      attest: CATEGORY_ATTEST,
    },
    onMiss:
      // The first version of this line said the date-frame pre-registration predicted the recovery.
      // `PREREG-DATE-FRAME.md` §0 withdrew it: the temporal prompt has carried the published anchor
      // ("The question was asked on …") and the per-turn date since the contract existed, so the
      // frame is not a treatment this route can receive. The second version priced the remaining gap as
      // "21 of TR's 33 misses are abstentions" -- a census of a configuration that no longer ships. On the
      // arm this row now reads, temporal reasoning misses **5 of 127**, so the recovery pass has 5 questions
      // of room in total and cannot be the lever at all: a pass that converts 5 would be at the exact
      // ceiling, and `R1` measured the pass at net -1.
      'Red means temporal reasoning gave back more than two standard errors of its own four repetitions. ' +
      'Nothing small can move this row: the exact interval is **[91.1, 98.7] on 127 questions** and 5 ' +
      'questions are wrong in an average repetition, so the remaining headroom is smaller than the interval ' +
      'and the only defensible next step here is to keep it, not to optimise it. The lever this row used to ' +
      'name -- the recovery pass -- had 5 questions of room, and `R1` measured that pass at net -1.',
  },
  {
    id: 'S5',
    capability: 'abstention',
    metric: 'LongMemEval-S abstention subset',
    dataset: 'LongMemEval-S, 30 questions (the false-premise subset; no regrouping here)',
    comparator: 'at-least',
    threshold: 0.8,
    unit: 'ratio',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: CATEGORY_LEDGER,
      key: 'categories.ABS.mean',
      attest: CATEGORY_ATTEST,
    },
    onMiss:
      'Thirty questions is a wide interval -- the exact one at 30 of 30 is **[88.4, 100]** -- so a single run ' +
      'decides nothing and a gate at 80% is a gate against a **collapse**, not against drift. That is the ' +
      'honest reading of a fixed 30-question subset: 0.8 is 6 questions of slack, and the row blocks only the ' +
      'failure that loses a fifth of the subset at once. The difference from the stale file is that this row ' +
      'used to read 96.7% off a configuration that no longer ships, which made 0.8 look like a threshold with ' +
      'room above it; it has 0 wrong answers and no room at all.',
  },

  // ---- the one RAW-RAG stage this arm did not have (§13.115) --------------------------------------
  {
    id: 'S6',
    capability: 'reranking',
    metric: 'questions whose rerank reply was discarded, falling back to the retrieved order',
    dataset: 'LongMemEval-S, 500 questions, one rerank invocation per question',
    comparator: 'at-most',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/rerank-stage.json',
      key: 'census.fallbacks',
    },
    onMiss:
      'This is an invariant rather than a reading, so there is no partial pass: `rerankHits` degrades to the retrieved order on a thrown request, a short reply or a non-finite score, which means an endpoint answering 401 five hundred times and a cross-encoder that agreed every time produce the **same accuracy**. A single fallback therefore makes the paired run unreadable — it is an assembly failure, not a null result — and the answer is to fix the call (credential, model name, declared bounds) and re-dispatch, never to read the delta. The census in the artifact carries `calls` beside it so that a stage which never ran (`calls: 0`) cannot be mistaken for a clean one.',
  },
  {
    id: 'S7',
    capability: 'reranking',
    metric:
      'multi-session correct answers gained by the cross-encoder over the same 128-wide pool without it',
    dataset:
      'LongMemEval-S, 121 multi-session questions, treatment and control paired in one invocation; ' +
      'the primary draw read +0.50 and a fresh confirmation at the same width read +3.00 exactly, so ' +
      'the two average +1.75 against a bar of 3',
    comparator: 'at-least',
    threshold: 3,
    // `count-mean` and not `count`: the reading is the per-question mean over R repetitions, so it is
    // fractional by construction. The first pair read **0.5** and printed as `1` under `count` -- which
    // looks like a rounding to a reader and is a half-question of overstatement in the one direction
    // that matters, because `2.5` would print `3` and pass a bar the pair did not clear.
    unit: 'count-mean',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/rerank-stage.json',
      key: 'delta.multiSession',
      // The confirmation block carries its own `verdict.S7 = pass`, computed from that draw alone:
      // +3.00 against a bar of 3. A reader who stops at that field has the row backwards, because the
      // row's criterion is the primary draw's delta and a second draw cannot grant a pass it did not
      // earn on the first. `tools/rerank-confirmation.mjs` derives the row's verdict from both draws
      // and `guard:rerank-confirmation` re-derives it on every `pnpm check`, so the two numbers this
      // row is read against -- the verdict and the pooled estimate -- cannot drift from the draws
      // sitting beside them.
      attest: [
        { key: 'confirmation.rowVerdict', equals: 'fail' },
        { key: 'confirmation.pooled.multiSession', equals: 1.75 },
      ],
    },
    competitors: [
      {
        name: 'RAW-RAG (their set, reranker on)',
        value: 0.4832,
        grade: 'C',
        recipe:
          'their own 20,000-sample set, k = 15, 256/32-token windows, their reader — a different corpus, which is why the grade is C and the figure prices the mechanism rather than our gap. Their single-variable ablation with Holm correction puts the same pipeline at 44.40 with the reranker removed, so the stage is worth 3.92 points to the pipeline that has it; removing reranking costs them more than any mechanism they added (atomic facts −19.62 and summaries −5.81 are additions that hurt)',
      },
    ],
    onMiss:
      'Two ways to miss, and they are different findings. If `changed > 0` and the multi-session category moves by 3 or fewer, **delete the stage**: a mechanism the strongest published pipeline needs and this arm does not is either a difference in the corpus or a difference in what it is reranking, and both are results rather than reasons to keep it. If `changed = 0` with `fallbacks = 0`, the cross-encoder agreed with the fusion on all 500 questions, which settles the reranking question negatively for this corpus at this pool width — also a result, and also a reason to stop paying for it. The row is not reachable by overall accuracy: a stage that buys 3 questions in one category and loses 3 in another has moved the order without improving the answer, so no capability may fall by more than 2 within the same pair. ' +
      'And a second draw of the same size does not re-open the bar. The confirmation read **+3.00** -- the bar itself -- on a fresh extraction, which is the one number that makes this row look passed; the two draws average **+1.75**, and a bar replayed until it lands is a threshold chosen by the draw rather than before it. The registered remedy is four repetitions at one width (`S1`), not another pair of two: a confirmation can withdraw a pass and cannot grant one, and `tools/rerank-confirmation.mjs` is that sentence with an exit code.',
  },

  // ---- the product's own retrieval (§13.380) -------------------------------------------------------
  //
  // `self-index` is the first signal in this campaign where the ranking is built by the **product**. Every
  // other one is a callback `cortex-eval` fills before the run, so the arm has been measuring what the
  // harness can rank, not what the product can. `SearchIndex` has had unit tests and `C5`/`C6` since round 87
  // and no reading on a real corpus, which is exactly the shape of claim this matrix exists to refuse: a
  // capability with evidence only on a fixture is a capability nobody has measured.
  //
  // The row is a **parity** claim and not an improvement claim, on purpose. The harness's index is a dense
  // bi-encoder over the same turns with the same width; the product's is postings over `contentTerms` fused
  // with the same vectors by reciprocal rank, plus two channels instead of one. Which of those wins on 500
  // real questions is not knowable in advance, and a row that promised a win would be a hypothesis with a
  // threshold attached.

  // ---- the instruction the reference pipeline actually runs (§13.123) ------------------------------
  {
    id: 'S8',
    capability: 'multi-session reasoning',
    metric:
      "multi-session correct answers gained by the reference pipeline's aggregation contract, migrated whole, over the registered ask it replaced",
    dataset:
      'LongMemEval-S, 121 multi-session questions, four repetitions per side, read as the difference between the treatment and a control dispatched at a different room and corrected by the reference pipeline’s own drift between the two runs',
    comparator: 'at-least',
    threshold: 9,
    unit: 'count-mean',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/aggregation-ask.json',
      key: 'doubleDifference.questions',
      // The row named `silent-ask.json#delta.multiSession` for three rounds and that file does not exist in
      // the docs repository, so the row read `unrun` -- a criterion with no current value cannot fail, which
      // is the state this matrix exists to refuse. `silent` is also the wrong ask for this metric: it removes
      // the written list (`-26`) rather than migrating the reference's aggregation contract. The attestation
      // pins the ask and the repetition count so a re-pointed copy cannot satisfy the row with a different
      // experiment's file.
      //
      // The key is the **double difference** and not the raw feature-to-feature gap, because the treatment and
      // the control were dispatched at different multi-session rooms (`62,000` against `48,460`) and a raw
      // difference would charge the ask for the room. The file carries all three readings and the reason each
      // one exists: `within` (no second variable, no counterfactual), `crossRun` (the intended variable plus
      // the room), and the anchor drift on an arm nobody changed (`-2.50` questions, which is this harness's
      // run-to-run noise floor on 121 questions). The unit is `count-mean` because the reading is a mean over
      // four repetitions, and printing `-4` for `-3.75` would round a number the artifact does not contain.
      attest: [
        { key: 'row', equals: 'S8' },
        { key: 'ask', equals: 'aggregation' },
        { key: 'repetitions', equals: 4 },
      ],
    },
    competitors: [
      {
        name: 'reference pipeline, multi-session (same model, same dataset, smaller window)',
        value: 0.8678,
        grade: 'B',
        recipe:
          'the `reference-pipeline` arm inside every cortex-memory artifact: same DeepSeek reader, same 500 questions, same judge, and a SMALLER window. Its multi-session builder (`buildAggregationQaPrompt`) enumerates in writing under a fixed `item | verb | session date` schema and ends on an `Answer:` cue; this arm has asked for the list since section 13.34 but under a different schema, a different Step 2 and no reply terminator. Section 13.246 corrects the earlier reading, which quoted `conInstruction` — the single-session skeleton — and concluded the reference was silent. That description is historical: section 13.248 adopted `ask=verbatim`, which IS this builder text line for line, so from run `41860773768` onward the two arms differ in the evidence and in the *order* of the prompt, not in its wording. Section 13.278 records the stale-premise defect this row caused, and section 13.279 measures the order',
      },
      {
        name: 'Raw-RAG (naive), overall',
        value: 0.875,
        grade: 'B',
        recipe:
          'arXiv:2610.30755 — timestamps, chunking, dense retrieval and reranking over raw turns, no extraction, no rewriting. The same paper reports 87.53 against the strongest agentic memory system at 87.40, which is what makes a naive pipeline a meaningful bar rather than a straw one',
      },
      {
        name: 'MemCog, multi-session',
        value: 0.925,
        grade: 'C',
        recipe:
          'arXiv:2605.28046 Table 2, MemCog (full) multi-session 92.48 -- the highest published multi-session figure, reached by agentic multi-step retrieval (2-3 ReAct steps per query, capped at 6 tool calls) rather than by a prompt. Grade C because the reader and judge are not reported in a form this arm can reproduce, and because that table copies its baseline rows from two other papers while measuring only its own row, so its 95.80 overall is not a paired difference against the 85.71 it prints for Mastra (whose own report is 94.87); it is here as the ceiling the next phase aims at, not as a comparison',
      },
    ],
    onMiss:
      "Section 13.246 corrects what this row is aiming at. The stage was registered as *the reference pipeline's ask*, and the dispatch that measured it (`silent`) administered an ask the reference does not use: `conInstruction` is the single-SESSION skeleton, and the multi-session path calls `buildAggregationQaPrompt`, which enumerates in writing. So a miss here retires *silence*, not the reference's contract, and `silent`'s -26 is re-read as the price of removing the written list. The corrected target is `ask=verbatim`, the aggregation builder migrated whole, with its own predictions in §13.246.6; the assembly check below still applies unchanged. Given a clean pair on `verbatim` — which `41860773768` supplied at +1.8 questions, and section 13.248.4 reads as exhausting the wording — the axis it leaves is the assembly: section 13.279 dispatches the reference order with the same block, and gate 5 (prompt digests on the 379 questions outside the route) is what stops a movement there being read as a leak. Beyond that the evidence axis stands: — section 13.243.2's partial-coverage band reads 48.7% where the full band reads 89.0%, and the reference never produces that band because it retrieves sessions and truncates per session. If MR does not move and declines rise, the reference's decline licence is the mechanism rather than its enumeration.",
  },

  // ---- the product's own retrieval (§13.380) -------------------------------------------------------
  //
  // `self-index` is the first signal in this campaign where the ranking is built by the **product**. Every
  // other one is a callback `cortex-eval` fills before the run, so the arm has been measuring what the
  // harness can rank, not what the product can. `SearchIndex` has had unit tests and `C5`/`C6` since round 87
  // and no reading on a real corpus, which is exactly the shape of claim this matrix exists to refuse: a
  // capability with evidence only on a fixture is a capability nobody has measured.
  //
  // The row is a **parity** claim and not an improvement claim, on purpose. The harness's index is a dense
  // bi-encoder over the same turns at the same width; the product's is postings over `contentTerms` fused
  // with those vectors by reciprocal rank, plus two channels instead of one. Which of those wins on 500 real
  // questions is not knowable in advance, and a row that promised a win would be a hypothesis with a
  // threshold attached.
  {
    id: 'S9',
    capability: 'self-index retrieval',
    metric:
      "correct answers the product's own index delivers against the adopted harness index, paired by question",
    dataset:
      'LongMemEval-S, 500 questions, one dispatch per signal, the per-question mean of four repetitions compared across the two',
    comparator: 'at-least',
    threshold: -15,
    // A mean over four repetitions, so it keeps its decimals: `S8`'s `-3.75` and `S17`'s `1.75` are the same
    // unit, and a `count` here printed `+3.25` as `3` -- a reading rounded into a form that reads like an
    // integer count of questions when it is a quarter-question average.
    unit: 'count-mean',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/self-index.json',
      key: 'paired.deltaQuestions',
    },
    competitors: [
      {
        name: 'Mem0 (graph, published)',
        value: 0.6824,
        grade: 'C',
        recipe:
          'mean of four published LongMemEval-S readings in their own harness (68.24, 68.44, 66.88, 68.24); ' +
          'a different reader and a different judge, so the figure locates the axis rather than our gap. What ' +
          'it does establish is that a system whose retrieval is **its own** is scored end to end there, ' +
          'while this campaign has so far scored only what a harness hands the product',
      },
    ],
    onMiss:
      "Below −15 questions the product's own ranking is worse than the harness's by more than the arm's own " +
      'noise floor (1.6–2.2pp, §13.118.5), and the finding is a **defect in the stack** rather than a reason ' +
      'to retire the signal: the two channels are the same vectors plus a lexical one, so a loss that large ' +
      'means the fusion or the postings are mis-weighted, and the repair is `rrfK`, `k` or the lexical ' +
      "channel's term list rather than the switch. Above the threshold, adopt the signal only if " +
      '`selfIndex.embedTexts` per question is at or below the corpus size — a product that pays twice for ' +
      'one corpus has bought nothing with a tie.',
  },

  // ---- the room, which is a budget per route rather than one number (§29) ---------------------------
  //
  // The manual has priced its cheapest tier at "about 6,000 tokens per question" since `C1` was written,
  // and until this row no reading had been taken at the room that sentence implies. Every published figure
  // came from the six-route map in section 13.336, which spends 48,460 on `multi-session` and 48,000 on
  // `temporal` -- 9,201 tokens per question, 1.53x the ceiling in the cost row.
  //
  // So the cell is not "is the product cheap": it is "what does the product score at the price it
  // advertises". The answer is **91.65%** at **5,722** prompt tokens per question, against the
  // registered arm's 92.95% at 7,334 -- the first pair in this row's history taken at one build
  // (2026-12-12, `48934124252` against `48941029998`), at four repetitions on both sides, with one
  // configuration field moved. The earlier reading was 89.40% and its control ran `temporal` at 48,000,
  // so it moved two fields and priced them together.
  //
  // The fall is one route's, and the pairing says so: `MR` loses 6.20 points (4 won / 16 lost over 36
  // disagreeing questions, p = 0.0013), while `IE` -0.17, `KU` +0.69, `TR` +0.59 and `ABS` 0.00 move
  // inside their own noise. So the 24,000 room is a *multi-session* statement wearing the name of a
  // room table, exactly as the route split predicted when the row was written.
  {
    id: 'S15',
    capability: 'the prompt room: the registered arm with every route cut to 24,000 characters',
    metric:
      'overall LongMemEval-S accuracy with `maxPromptCharsByRoute` at 24,000 on all six routes, read ' +
      'against the registered arm question by question',
    dataset:
      'LongMemEval-S, 500 questions, four repetitions on both arms, `relevanceSignal: self-index`, ' +
      '`multi-session` 48,460 -> 24,000 with the other five routes already at 24,000 -- one field, at ' +
      'builds `a046aa8b` and `f4404e03` whose difference is confined to the reading tools; paired ' +
      'against run `48934124252` on majority verdicts over the four repetitions',
    comparator: 'at-least',
    // S1's own threshold, not S1's minus a tolerance. The row asks whether *the room* costs anything,
    // and an arm that is allowed three points of slack answers a different question -- "does the room
    // matter much" -- which is weaker and is not the one the manual's price claim depends on.
    threshold: 0.91,
    unit: 'ratio',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/room-24k.json',
      key: 'overall.accuracy',
      // `row` keeps a re-pointed file from passing under this criterion; the control run pins *which*
      // registered arm the pair was taken against, because the delta below is the reading that names
      // the mechanism and a different control would change it without changing this file's accuracy.
      attest: [
        { key: 'row', equals: 'S15' },
        { key: 'paired.control.run', equals: '48934124252' },
      ],
    },
    competitors: [
      {
        name: 'Maximem Synap',
        value: 0.956,
        grade: 'C',
        recipe:
          'vendor page 2026-10-28: 95.6% (478 of 500) at about 7.4K memory tokens per question with a ' +
          'Gemini 3.8 Flash reader and public per-question run data. It is the row this one is placed ' +
          'against because it is the only published point that quotes both numbers on the same suite at ' +
          'a cost between this cell and the registered arm: at 7.4K it scores 6.2 points above this ' +
          'cell, which is the gap a room buys and the gap a mechanism has to close without one',
      },
    ],
    onMiss:
      'The reading is 89.40% against a floor of 91.0%, so the priced tier costs 2.0 points and the ' +
      'sentence the manual may print is "89.4% at about 5,900 tokens per question", never "91% cheap". ' +
      'What the miss does **not** say is that the room is uniformly expensive, and the route split is ' +
      'the part worth carrying forward: `multi-session` lost 9 of the 13 questions (b 10 / c 1, exact ' +
      'p = 0.012) while `temporal` lost 2 (b 3 / c 1, p = 0.63) with the same halving applied to both, ' +
      'and the four routes nobody touched lost 2 between them on 252 questions. Two of the six rooms ' +
      'were cut, one of them paid, and the total cannot say which -- which is why the total is not the ' +
      'finding. The mechanism reading is the one `docs/PROMPT-ROOM-IS-LOAD-BEARING.md` section 3 ' +
      'predicted and this row confirms at a different arm: a count over turns needs the turns, so ' +
      'halving a multi-session packet truncates the count, while a temporal question needs its anchor ' +
      'and its neighbours and survives the cut. The consequence for the next increment is specific: the ' +
      'room is a per-route budget and the route table is where the next two points live, which is what ' +
      '`S16` registers and has since measured: giving `multi-session` its width back and leaving ' +
      '`temporal` cut reads 91.25% at 7,448 tokens, so the two points this row gave up were bought back ' +
      'for -1 question and -19.1% of the bill.',
  },

  // ---- the middle of the room curve, which two measured endpoints made predictable (§29.3) ----------
  //
  // `S15` priced the cut and put all of it on one route. That makes the next cell arithmetic rather
  // than a hypothesis: put `multi-session` back to 48,460, leave `temporal` at 24,000, leave the four
  // single-turn routes where they already were. The prediction is 453-455 questions at about 7,500
  // tokens per question, against 9,074 for the registered arm at the same accuracy -- i.e. the same
  // score for 17% fewer tokens, which would be the first point on this campaign's cost/accuracy curve
  // that dominates the registered configuration instead of trading against it.
  //
  // Two conditions, and the row is a conjunction because the experiment is one: a cut that is free and
  // a cut that is cheaper are different claims, and either alone is a trade rather than a finding. The
  // numeric source is the accuracy half; the bill is read from `cost.json` on adoption, because the
  // matrix has exactly one cost row and a second threshold for one bill is how `S11` and `S14` came to
  // share 0.88.
  //
  // Read (run `44017278305`, 500 x 4, 2,078 reader calls of which 78 were retries): **91.25%**, paired
  // **-1 question** against `S9` (448 both, 6 only this arm, 7 only `S9`, 39 neither, exact p = 1.0) at
  // **7,448** prompt tokens per question against 9,074 -- **-19.1%**. Both criteria met on the numbers
  // they were registered with (-1 against a floor of -5, and 7,448 against 7,821). §32 adopts the table,
  // and the sentence the manual may now print is "91.25% at about 7,400 tokens per question": the
  // registered arm is no longer the dearest table this product has measured.
  {
    id: 'S16',
    capability: 'the prompt room: `multi-session` at 48,460 with the other five routes at 24,000',
    // The 9,201 is **frozen**, and the sentence has to say whose number it is or the row ages into a
    // falsehood. It was the registered arm's bill when this row was written: six routes at 48,000, 9,201
    // prompt tokens per question. §32 then adopted this row's own room map, so the registered arm now
    // reads 7,326 and **is the arm below** -- and a threshold re-derived as `0.85 x 7,326` would fail a
    // row that met its criterion, because the thing it was 19.1% cheaper than no longer exists. The bar
    // stays against the predecessor, which is what the row was registered against, and the row no longer
    // says "the registered arm" as though that were still the 9,201 configuration.
    metric:
      'question-by-question net correct answers against `S9`, **and** a bill at or below 85% of the ' +
      '9,201 prompt tokens per question the registered arm spent when this row was registered (the ' +
      'six-route room map adopted since reads 5,947 under the §13.385 room and the §13.387 three-route thinking reach (5,939 before the reach moved; 6,619 at the §13.384 compact contract’s 48,460 room), and this row’s arm is that map)',
    dataset:
      'LongMemEval-S, 500 questions, one dispatch, four repetitions, `relevanceSignal: self-index` with ' +
      '`maxPromptCharsByRoute` at 48,460 on `multi-session` and 24,000 on the other five; the same ' +
      'reader, judge and prompt as `S9`, paired against run `43778036604`',
    comparator: 'at-least',
    // The same five-question convention `S10` uses, which is also this arm's measured noise scaled up:
    // two dispatches of one configuration differed by 1 question on 252 untouched questions, and 500
    // questions is twice that population. Not a second tolerance -- the same one, on a larger
    // population, stated as the count it is.
    threshold: -5,
    unit: 'count',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/route-room.json',
      key: 'paired.deltaQuestions',
      attest: [
        { key: 'row', equals: 'S16' },
        { key: 'paired.control.run', equals: '43778036604' },
      ],
    },
    competitors: [
      {
        name: 'Mem0 (managed)',
        value: 6800,
        grade: 'C',
        recipe:
          'vendor memory-benchmarks repository: 94.4% at a top-200 retrieval budget, about 6.8K tokens ' +
          'per question with an unreported reader and judge. It is the row this one has to be read ' +
          'beside rather than against: 6.8K is the nearest published bill to this cell’s predicted ' +
          '7.5K, and that vendor’s accuracy is six points above this arm’s -- which locates ' +
          'the remaining gap in *what* the room is spent on, not in how much of it there is',
      },
    ],
    onMiss:
      'Two ways to miss, and they mean opposite things. A net delta below -5 questions says the cut is ' +
      'not free and the registered room table was already the frontier: the product keeps 9,074 tokens ' +
      'and the manual keeps 91.40%, and the finding is that `temporal` needs its width for a reason this ' +
      'campaign has not found yet -- which `docs/PROMPT-ROOM-IS-LOAD-BEARING.md` must then say, because ' +
      'its section 5 predicted the opposite. A bill above 7,821 with the delta inside tolerance says ' +
      'the room map did not move the money, i.e. the characters were not what the tokens were made of, ' +
      'and the cost work has to move to the budget *unit* rather than the budget *size*. Both at once ' +
      'would mean the arithmetic in section 29.3 of the plan was wrong about the arms rather than about ' +
      'the noise, and the two endpoints would have to be re-read before a third cell is dispatched. ' +
      'Above both, the registered configuration moves to this room map and `cost.json` is regenerated ' +
      'from this artifact -- adoption is what makes the row a product fact rather than a benchmark one.',
  },

  // §13.377: the expansion reaching the product's own ranking.
  //
  // The row was created before the dispatch and read `unrun` for eighteen rounds, because the two states mean
  // different things to a reader of the matrix: `aim` with no artifact is a row whose number could not be
  // computed from the artifact it names, while `unrun` is a row no artifact exists for. The first state is a
  // defect to repair, the second a dispatch to make, and collapsing them is the confusion `S9`'s row had for
  // four rounds.
  //
  // Round 144 dispatched it (`44689033513`) and the row reads: **102 of 121, the control's own count.** The
  // receipt is what makes that a reading rather than a repeat of the wiring defect §13.377.1 found --
  // `selfIndex.queries` 3,424 against 2,000 indexes -- and the bill came in under the ceiling, so `E1` is
  // the only criterion that missed.
  //
  // It is not a row that licenses a conclusion about the mechanism, and the reason is the third criterion
  // rather than the first: `E3` found 50 of 379 non-`MR` prompts moved with their evidence bytes identical,
  // 48 of them on the temporal route, and the treatment's own configuration carries four surfaces the
  // control's does not (`lexicalWeighting`, `sessionClock`, `factTimeline`, `resolution`) plus a
  // `selfIndex.queries` field the control's code never wrote. The control is `S16`, three days and several
  // merges older, so the difference between the two arms is not the one flag the registration named.
  // §13.377.5's gate says an unreadable delta is not evidence, so the family stayed open and `S18` re-ran the
  // pair at one tree.
  //
  // Round 145 dispatched `S18` (`44717750493` control, `44723845151` treatment, both `a7eafcced3f3`) and the
  // row now reads the attributable number: **+1.75 of 121 on the four-repetition mean, 101.0 against the
  // control's 99.25**. `E0` passes on both artifacts naming the same sha, which is the field this row's own
  // round added to `AblationReport` for exactly this purpose. `E1'` -- the relative bar, because the absolute
  // 107 was written for `S16`'s 102 and this pair's control is 99.25 -- misses by more than three questions,
  // and `E2'` passes at 0.992x, so what little it bought was not bought with tokens.
  //
  // The first reading of this pair said +4, and it was wrong: `questions[].correct` is repetition 0, not the
  // majority of four, and both artifacts prove it -- the field reproduces repetition 0 on 121 of 121
  // questions and the majority on 117. That is the collapse `efficiency-frontier.ts` documents, where the same
  // 121 questions read 2 won to 9 lost on repetition 0 and 16 won to 5 lost on the means. Corrected, the pair
  // is 8 won to 5 lost, exact sign-flip `p = 0.3901`, and the tool that produced the original number reads the
  // means now and prints which statistic the field reproduces.
  //
  // The noise floor this row has is the one its own artifacts carry: the reference pipeline moved -0.75
  // questions between the two dispatches, 6 won to 7 lost. A +1.75 treatment delta is the same order, which
  // is why `p = 0.39` is the honest headline and `+1.75` is the point estimate rather than a gain.
  //
  // What the pair does say, and it is the uncomfortable part: both arms' memory side is BELOW the reference
  // pipeline on the same 121 questions with the same reader -- -4.55pp on the control and -2.48pp on the
  // treatment. That deficit is several times what the expansion bought, and it is the next thing to read.
  //
  // The family closes on §13.377.9's row 3 -- `E1'` fail with `E0`/`E2'`/`E4` pass, attribution intact --
  // which this pair is the first to be able to invoke, because it is the first with `E0`.
  {
    id: 'S17',
    capability: 'query expansion on the product’s own ranking',
    metric:
      'question-by-question net correct answers on `MR`, **averaged over four repetitions**, against the ' +
      'control dispatched at the same commit, **and** a bill at or below 1.15x that control’s own bill, ' +
      '**and** the product’s own receipt `selfIndex.queries > selfIndex.indexes`',
    dataset:
      'LongMemEval-S, the `MR` cell, 121 questions, four repetitions, `relevanceSignal: self-index` with ' +
      '`queryExpansion: llm` as the single departure from the table `tools/arm-config-baseline.json` ' +
      'registers, paired against a control dispatched at the same sha within the same round; the same ' +
      'reader, judge and prompt everywhere else. The estimator is the four-repetition mean with an exact ' +
      'sign-flip over per-question count differences, which is the campaign’s registered ' +
      '`accuracySource`; `questions[].correct` is repetition 0 and is not the reading',
    comparator: 'at-least',
    threshold: 5,
    unit: 'count-mean',
    // `aim`, with an `artifact` source: the kind says what the criterion would do with a number -- print the
    // miss and keep the build green, because the row is a target -- and the source says where the number is.
    // The two `attest` entries are what stop the row reading a different experiment's file: a file whose
    // `row` is not this one, or whose treatment run is not the attributable dispatch, renders `STALE` rather
    // than a number. The first version pointed at `query-expansion.json` and read the `S17` pair; this one
    // points at the `S18` pair, because `S17`'s delta was two code versions and `S18`'s is one flag.
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/query-expansion-s18.json',
      key: 'mr.deltaQuestions',
      attest: [
        { key: 'row', equals: 'S17' },
        { key: 'pair.treatment.run', equals: '44723845151' },
      ],
    },
    competitors: [
      {
        name: 'MemCog',
        value: 0.9248,
        grade: 'C',
        recipe:
          'vendor multi-session reading on LongMemEval-S, 92.48%, the row `MR` is measured against. What ' +
          'this dispatch tests is the one published mechanism that speaks to the gap rather than to the ' +
          'engine: the reference pipeline’s own `expansionQueries`, whose trace carries three phrases whose ' +
          'words the question does not contain',
      },
    ],
    onMiss:
      'A net MR delta below +5 says the ranking axis is exhausted as a way to raise `MR`: the phrases reach ' +
      'the pool and the reader still answers from what it already had, which leaves §13.96’s diagnosis — ' +
      'which mentions count as instances — as the only live one. A delta inside the noise the reference ' +
      'pipeline itself shows between two dispatches (0.75 questions on this pair) is not a gain at all, and ' +
      'the point estimate is what to quote rather than the smaller of two p-values. A bill above 1.15x the ' +
      'control with the delta in tolerance says the extra queries bought pool rather than precision, and the ' +
      'next increment is the phrase count rather than a new stage. A run whose `selfIndex.queries` equals ' +
      'its `indexes` is neither: the treatment never reached the ranking, and ' +
      '`assertQueryExpansionReached` refuses to write that artifact rather than letting this row read it as ' +
      'a verdict on the mechanism. A run whose artifacts name two different commits is not a reading at all ' +
      '— `E0` is checked before any of these.',
  },

  // The preference route: the first row in this family whose source is a product package's own reading
  // rather than an `evidence/`-file artifact. `docs/PREREGISTRATION-PREFERENCE-ROUTE.md` registered the
  // dispatch before the code existed, on the argument that a preference question's gold is a *composition*
  // and the flat path closes on "reply with the answer alone", which licenses the one reply that cannot be
  // right. The number is the paired conversion of the ten questions the flat contract got wrong -- not the
  // arm's aggregate, which moved +8 while one of those eight was a flip on a prompt whose bytes never
  // changed. That one belongs to the reach guard, and counting it here would be the arithmetic error this
  // round found in its own first draft: 137 + 7 is 144, and the arm moved to 145.
  //
  // The id starts at 19 because `S18` already names a *dispatch* in this file's prose -- the query-expansion
  // pair that `S17` reads -- so a row reusing the label would make every sentence about that pair ambiguous.
  {
    id: 'S19',
    capability: 'single-session preference',
    metric:
      'preference questions converted by the preference contract, paired by question against the flat contract that answered them, at the same reader, judge and evidence',
    dataset:
      'LongMemEval-S `IE`, the 30 questions whose gold states a preference, run 45297492685 against the archived `S16` on the same 150',
    comparator: 'at-least',
    threshold: 5,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex/packages/cortex-memory/test/preference-route/result.json',
      key: 'paired.buckets.changedPrompt.up',
      // Two clauses on the arm the number was taken on. A miss in either renders `STALE` rather than a
      // number, which is the state this row should be in the moment the contract is edited: a wording
      // change is a change of variable, and `preference-route.test.ts` pins the bytes of that variable.
      attest: [
        {
          key: 'generatedFrom.treatment.inputs.cortex_memory_prompt_contract',
          equals: 'evidence-blocks-unsourced',
        },
        { key: 'generatedFrom.treatment.inputs.cortex_memory_ask', equals: 'verbatim-acts' },
      ],
    },
    onMiss:
      'Below 5 of the 10 the route reverts, and the file stays as the ablation reference the way `C6`\u2019s ' +
      'did. The threshold is the registered one and not a fit to the reading: it was written before the ' +
      'dispatch, at half the ceiling, so that a conversion count reachable by the guard\u2019s own 5% reader ' +
      'floor could not pass it. A reading whose delta is larger than its own conversion count is not a ' +
      'reading of this row -- that is the aggregate moving for a second reason, and the attribution split is ' +
      'what names it.',
  },

  // §14.143's window. Non-inferiority rather than a win, because the mechanism spends the **same**
  // characters: it can move accuracy only by printing a better sentence, and a row that promised a gain
  // would be a hypothesis with a threshold attached. The negative form is the number that matters --
  // below −5 questions (one point on 500) the window costs more than the head it replaced, and the
  // family closes the way `C6`'s did.
  {
    id: 'S10',
    capability: 'turn window',
    metric:
      'correct answers at `turnWindow=match` against the registered configuration, paired by question, at the same cap and the same bill',
    dataset:
      'LongMemEval-S, 500 questions, four repetitions per side, one dispatch each, the per-question mean compared across the two',
    comparator: 'at-least',
    threshold: -5,
    unit: 'count',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/turn-window.json',
      key: 'paired.deltaQuestions',
    },
    competitors: [
      {
        name: 'Mem0 (published)',
        value: 94.4,
        grade: 'C',
        recipe:
          'vendor figure at ~6.8K context tokens per question, produced by single-pass **extraction** rather than by ' +
          'rendering turns; the axis this row sits on is therefore not theirs to win -- what it locates is that a ' +
          'system can beat a verbatim window by choosing what text it prints, and that the cheapest version of that ' +
          'choice is a window inside a turn rather than an extraction call per turn',
      },
    ],
    onMiss:
      'Below −5 questions the window loses more than it recovers, and the reading is a falsification of the lexical ' +
      'anchor rather than of windows in general: the mechanism that would survive it is one that ranks **sentences** ' +
      'rather than placing a span around a match (the `dispatch2` artefact in `MEASURE-READING-STAGE.md` §203 is the ' +
      'published shape, at +4.0pp on the same capability). Above the threshold it earns its place beside ' +
      '`turnCutMarker`, and the pair is read together: a window that starts mid-turn is a cut the reader cannot see, ' +
      'which is the `a4996e51` defect with a different offset.',
  },

  // ---- the arm nobody chooses, which is also the one every caller starts on ------------------------
  //
  // `RELEVANCE_SIGNALS.none` is `DEFAULT_RELEVANCE_SIGNAL` in `bench-memory-arm.ts`, and it is what
  // `CortexMemory` does when neither `relevanceFor` nor `index` is configured: the budget spends the
  // arrival-order prefix. Three arms therefore exist -- `retrieval-anchored` (the harness ranks, `S1`),
  // `self-index` (the product ranks, `S9`) and `none` (nobody ranks) -- and the third is the one a caller gets
  // without choosing. It had no row, so the delivery shape that costs nothing to reach was the only one the
  // matrix could not describe.
  {
    id: 'S11',
    capability: 'end-to-end memory, no ranking configured',
    metric:
      'overall LongMemEval-S accuracy with `relevanceSignal: none` -- no table, no index, the budget spends the ' +
      'arrival-order prefix from the tail',
    dataset:
      'LongMemEval-S, 500 questions, one dispatch, four repetitions, the same reader, judge and prompt as S1, ' +
      'arm `relevanceSignal: none`',
    comparator: 'at-least',
    // 0.88 is S1's 0.91 minus S9's registered tolerance, and the reuse is the point rather than an economy.
    // `S9` already priced how much ranking this project is willing to give up: 15 questions over 500, i.e. 3.0
    // points. This row asks the harder question -- what if there is no ranking at all -- so it inherits that
    // tolerance instead of inventing a second one. A bare-install reading inside S1's own 3.0 points would say
    // ranking is not a delivery requirement; below it, S9's 3.0 points are the price of *which* ranking and
    // not of having one. The dependency is asserted in `acceptance.test.ts`, so the three rows cannot drift.
    threshold: 0.88,
    unit: 'ratio',
    kind: 'aim',
    // Accepted with the delivery change its own on-miss names. The reading -- 39.55% against 88.0% -- is a
    // pass/fail miss either way, because the bare construction stays the conformance profile the manual
    // labels with that number; closing it as `accept` records the decision that the row is priced and the
    // Quick Start now passes `index` (round 166) rather than asking the arm to be green.
    accepted: true,
    // No competitor rows, deliberately. Every other benchmark row places this arm against a system built by
    // someone else; this one places it against the other two arms of the same product, and a peer figure would
    // invite a gap that is not a gap -- the difference between bare and ranked is not a difference in readers,
    // budgets or datasets, which is exactly what makes it readable.
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/no-ranking.json',
      key: 'overall.accuracy',
    },
    onMiss:
      'Below 88.0% the bare construction is not a shippable configuration, and the consequence is a delivery ' +
      'change rather than a code change: the Quick Start has to pass an `index` in its minimal example, which ' +
      'also means the caller owns an embedder before the first answer. The mechanism reading says that is the ' +
      'likely outcome rather than a hypothesis -- under arrival order the gold turn was inside the evidence the ' +
      'model actually read for **11.6%** of questions, 14 of 121 (run `38142407062`, PREREGISTRATION 13.17.1), ' +
      'against a ceiling of 92.1%. At or above the threshold the conclusion inverts and is worth more than the ' +
      'row: it would mean the room itself carries the answer on enough questions that ranking cannot be shown ' +
      'to matter, which is a statement about the budget rather than about the ranker and has to be read beside ' +
      '`C1` and `S10`. The delivery change is in place (round 166): `USER-MANUAL.md` §6 passes `index` in its ' +
      'minimal example -- lexical, so no embedder is required -- and §6.6 labels the bare profile `39.55%`. The ' +
      'reading and the threshold are unchanged; only the consequence is now applied.',
  },

  // ---- the second absent-mechanism row, registered after the first one was priced (§27) -----------
  //
  // `S11` asked what a bare install scores and answered it: 39.55%. That reading made ranking a delivery
  // requirement, and it left the *next* documented option unpriced. `index` has been optional since the
  // index existed -- `SearchIndexOptions.embed` absent means the lexical index, and the manual said so in
  // as many words -- so every caller without an embedding provider was running a configuration that no
  // published number came from. This row is that configuration.
  //
  // It is registered exactly as `S11` is: same instrument, same population, same tolerance, same producer
  // (`tools/arm-reading-ledger.py --row S14`). The two rows are one question asked twice -- *what does one
  // absent mechanism cost?* -- and the project may not answer it with two different thresholds.
  //
  // The lexical-only arm now reads 91.30% (run `51709656128`), because a lexical-only index defaults to the
  // `bm25` weighting: on the five-hundred-question arm that lifted the mean from the flat arm's 85.75% by
  // `IE +14.34`, `KU +6.95`, `MR +5.37` with `ABS` level. The one apparent harm was `TR` (87.01% against the
  // archived flat arm's 89.76%); the same-head flat control dispatched for it (run `51721379633`, 127 `TR`
  // questions, four repetitions) read 87.01% with all 111 per-question majority verdicts identical, so the
  // archived gap was the code generation's. An index with a vector channel keeps `flat`, the configuration
  // every other registered reading was taken under.
  {
    id: 'S14',
    capability: 'index channel: the retrieval index without a vector channel',
    metric:
      'overall LongMemEval-S accuracy with `CORTEX_MEMORY_INDEX_EMBEDDING=none`, i.e. the lexical index ' +
      'alone, read against the registered instrument and paired by question with the `injected` arm',
    dataset:
      'LongMemEval-S, 500 questions, one dispatch, four repetitions, `relevanceSignal: self-index` with ' +
      '`CORTEX_MEMORY_INDEX_EMBEDDING=none` and the `bm25` weighting a lexical-only index defaults to ' +
      '(run `51709656128`), the same reader, judge and prompt as S1 and S9',
    comparator: 'at-least',
    // `S1`'s threshold less the same 3.0 points `S9` registered and `S11` inherited -- `s1.threshold -
    // |s9.threshold| / 500` -- rather than a second number. A mechanism whose absence costs less than the
    // tolerance this project already granted itself is an optimisation; one that costs more is a
    // requirement, and the manual has to say which.
    threshold: 0.88,
    unit: 'ratio',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/lexical-index.json',
      key: 'overall.accuracy',
      // A path is not an identity, and this row's whole content is which arm produced the number: `S14`
      // and `S11` differ in one field, and an evidence file re-pointed at an `injected` run would publish
      // the registered arm's 91.40% as the reading for a deployment that owns no embedder. The attestation
      // is what makes that re-pointing a `stale` verdict instead of a pass.
      attest: [
        { key: 'row', equals: 'S14' },
        { key: 'arm.indexEmbedding', equals: 'none' },
      ],
    },
    onMiss:
      'Below 88.0% the vector channel is a requirement rather than an optimisation, and the consequence is ' +
      'documentation that stops implying otherwise: the manual may not present a lexical-only index as an ' +
      'equivalent deployment, and the number a caller trades by omitting `embed` has to be printed beside ' +
      'the option. The mechanism reading says where the cost lands rather than whether there is one -- the ' +
      '`self-index` arm retrieves by embedding the query and the corpus, so a lexical-only index fails on ' +
      'the questions whose wording does not appear in the evidence, which is the integration and ' +
      'knowledge-update populations. At or above the threshold the conclusion inverts: the embedding ' +
      'provider is optional for accuracy, and `S6`/`S7` become the rows that decide whether it is worth ' +
      'buying for anything else.',
  },

  // ---- the semantic layer's own measurement (§E6) -------------------------------------------------
  {
    id: 'S12',
    capability: 'semantic layer: carrying an authorised update into a later window',
    metric: 'questions answered differently from the same-configuration control, paired',
    // The population is the row's other half, and it changed in the round that made the row
    // measurable. `AUDIT-SEMANTIC-REACH.md` §15.2 gives the arithmetic: an update is about the record
    // it was authorised by, and a population that answers every question from its own haystack cannot
    // carry one. So the instrument asks each corpus twice over one store and pairs the **second**
    // window -- the only one a carry can reach -- which keeps the 500 the threshold is expressed in.
    dataset:
      'LongMemEval-S, 500 corpora each asked twice over one store, four repetitions, ' +
      '`CORTEX_MEMORY_AB=carry` against itself: the same system with `CORTEX_MEMORY_SEMANTIC_CARRY` ' +
      'on against the same configuration with it unset, the same reader, judge and prompt, paired on ' +
      'the second window',
    comparator: 'at-least',
    // The convention `S10` registered, not a second one: a treatment earns its place if it costs at most five
    // of five hundred questions, which is one percentage point.
    threshold: -5,
    unit: 'count',
    kind: 'aim',
    // **The clause that makes this row a measurement.** `0` satisfies `>= -5`, and `0` is also what a mechanism
    // that never reached a window produces. `S13` is the reach, so a null result can only be read when
    // something was actually carried; without this, the row would pass on a population the mechanism cannot
    // act on and say nothing at all.
    requires: ['S13'],
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/semantic-carry.json',
      key: 'paired.deltaQuestions',
    },
    onMiss:
      'Below -5 the semantic layer is a negative result, and `DECISION-SEMANTIC-LAYER-ROUTE.md` §7 names the ' +
      'consequence in advance: it enters `RETRACTIONS` and Route A -- declare store-side semantics out of ' +
      'scope, retract the product sheet rows that claim them -- is reconsidered **with a reading in hand**, ' +
      'which the decision document says is the better position. This is the only row in the matrix whose miss ' +
      'changes what the product is rather than what it scores.',
  },
  {
    id: 'S13',
    capability: 'semantic layer: whether the treatment reached any window at all',
    metric: 'prompts whose window still carried a record an absorbed update was authorised by',
    dataset:
      'the `semanticCarry: true` arm of `S12`, over the same two-window population, summed over ' +
      'every worker instance the run answered through',
    comparator: 'at-least',
    threshold: 1,
    unit: 'count',
    // An aim rather than a gate, and the reason is `S11`'s: a zero here is an **expected** finding about the
    // population rather than a regression, and a gate would make the honest answer a red build.
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/semantic-carry.json',
      key: 'semanticCarry.matched',
    },
    onMiss:
      'Zero means the treatment was administered and reached no window, which makes `S12` `void` rather than ' +
      '`pass`. On the registered population that is the predicted outcome and not a defect: every question ' +
      "brings its own corpus, so no window carries another question's record, and the reach is zero by " +
      'construction (`DECISION-SEMANTIC-LAYER-ROUTE.md` §5). The repair is a population with more than one ' +
      'window over one corpus -- the same corpus asked about twice -- not a dispatch of this one.',
  },

  // ---- the cost dimension, which had no row until the 2026-10 board printed a context column -------
  {
    id: 'C1',
    capability: 'cost',
    metric:
      'prompt tokens delivered to the reader for one question, one repetition, retries included',
    dataset:
      'LongMemEval-S, 500 questions, four repetitions, feature arm only, registered configuration',
    comparator: 'at-most',
    threshold: 6000,
    unit: 'count',
    kind: 'aim',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/cost.json',
      key: 'readings.perQuestionPerRun',
    },
    competitors: [
      {
        name: 'Zep',
        value: 4400,
        grade: 'C',
        recipe:
          'vendor figures as published 2026-10: 90.2% accuracy at about 4.4K context tokens per question (0.6x the 115K corpus). Run data and harness are not public, so the token figure is a claim rather than a reproduction — quoted because it is the cheapest published point on the board and therefore the bar any cost claim has to clear',
      },
      {
        name: 'Mem0 (managed)',
        value: 6800,
        grade: 'C',
        recipe:
          'vendor memory-benchmarks repository: 94.4% at a top-200 retrieval budget, about 6.8K tokens per question. Reader and judge are not stated at claim level and the open-source package measures about 32% on the same suite, so the token figure travels with a configuration this arm cannot rebuild',
      },
      {
        name: 'Maximem Synap',
        value: 7400,
        grade: 'C',
        recipe:
          'vendor page 2026-10-28: 95.6% (478 of 500) at about 7.4K memory tokens per question, Gemini 3.8 Flash reader, public per-question run data — the highest published accuracy at a published cost, and the row that makes 11.7K indefensible',
      },
      {
        name: 'Hindsight',
        value: 43600,
        grade: 'C',
        recipe:
          'vendor comparison page: about 43.6K tokens per retrieval against under 7K for Mem0, i.e. the accuracy leader near the top of this table buys its 94.6% with 5.9x the context. Included because it is the counter-example that stops this row being read as "accuracy costs nothing"',
      },
    ],
    onMiss:
      'Met by §13.385 and confirmed by §13.387: the reading is 5,947 on the registered configuration (run 51833999963, the `multi-session` room at 35,000 at the three-route thinking reach), 0.99x the threshold and 1.35x Zep\u2019s published 4.4K; it read 5,939 before the reach moved (51813616563) and 6,619 on the 48,460 room under §13.384, and 12,137 for a round, because the file named the run of a room map that had stopped shipping -- see the sixth point below, which is the correction rather than a caveat. Four things must not be read off this miss. First, the number is generated by `tools/cost-ledger.py`, which names its division (per question per repetition, retries included) because the same artifact yields 11,690 per call and 48,420 per question across all four repetitions \u2014 a 4.14x spread from one token count and three defensible divisions, and a row that does not state one lets every reader pick a different deficit. Second, it is not a reason to shrink the window: the reading sits at the arm\u2019s own `maxPromptChars: 48000` (48,000 characters at 4.11 characters per token is 11,680, i.e. the delivery fills the window rather than selecting from it), and section 13.291 measured that delivering every gold turn \u2014 98 of 121 questions to 120 of 121 \u2014 moved accuracy by exactly zero. So the extra room is not what the missing points are made of, and the repair is the budget UNIT (characters, section 13.287.2: the same budget buys 2.62x more tokens when written in tokens) rather than the budget size, with any cap change verified by a run because \u201cthe tokens are wasted\u201d is a prediction and not yet a measurement. Third, it is not comparable to any competitor row above 6.8K unless the reader is the same, and none of them is: a stronger reader that also declines to be terse can spend more tokens and score lower, which is section 13.232\u2019s IE result in the other direction. Fourth, cache hits are not a discount on this row: 18,933,570 of the 24,209,976 prompt tokens were cache hits, which changes the bill and not the context the reader had to read. The row exists so that the next increment that changes the room has to say what it did to this number. Fifth, and this one was written after the row was read: `42373407439` shrank the window to 24,000 characters and the reading on it is **5,623 tokens per question**, so the threshold above is reachable -- at **-3.20 accuracy points**, which `A` refused. The fall is not spread: `MR -6.61` and `TR -4.72` against `ABS 0.00`, `IE -0.67`, `KU -1.39`, on a run where every capability lost about half its turns. So the sentence above -- that shrinking the window is not the repair -- was right about the whole window and wrong about the parts: a **per-route** room is close to free on the 252 questions whose answer lives in one turn and expensive on the 248 that count over turns. `docs/PROMPT-ROOM-IS-LOAD-BEARING.md` records the reading and §13.302 registers the arm; this row kept its 12,137 while the registered configuration had not moved, and a met cost row at a room the accuracy registration refuses is a boundary rather than a licence. Sixth, and this is the correction rather than a caveat: **the registered configuration moved and this row did not follow it.** Section 13.336 adopted the six-route room map, and `cortex-docs/evidence/longmemeval/cost.json` went on naming `42355323615`, which delivered 12,137 tokens per question under the map it replaced. The registered configuration bills **9,201** (`42533236864`, four repetitions, 18,401,041 prompt tokens over 2,076 calls), so the row was overstating the bill by **24.2%** for a round while being a correct record of a real run. That is §2.2\u2019s defect class one axis further: there four accuracy rows read a configuration that no longer shipped, here the bill did. The repair is not this paragraph -- `tools/cost-ledger.py --write` now refuses an artifact whose configuration fingerprint is not `tools/arm-config-baseline.json`\u2019s, so the file cannot outlive an adoption, and `tools/acceptance-check.mjs` fails the build when a committed evidence file names another configuration.',
  },

  // ---- the browser axis, which the plan called "maturity" and no row priced ------------------------
  //
  // Requirement 9 puts product maturity ahead of the SOTA chase, and until these two rows the only
  // statement of it was the number 24/24 inside three documents. A number in a document is not a
  // criterion: nothing recomputes it, so a suite that loses a check keeps reading 24/24 in prose while
  // the artifact beside it says 23. The artifacts already exist and are already regenerated in CI
  // (`guard:browser` compares committed against fresh), so these rows cost nothing and close the gap.
  //
  // Why `failed` rather than `passed`: a `passed: 24` threshold hard-codes the size of the suite, so the
  // next person to add a check either breaks a gate or edits a threshold, and both of those are
  // indistinguishable from lowering the bar. `failed: 0` is scale-free.
  {
    id: 'B1',
    capability: 'browser persistence',
    metric: 'checks that failed in the committed Chromium reading',
    dataset:
      'cortex-storage browser suite: 24 checks over 2,000 rows, OPFS and IndexedDB tiers, restart and reopen',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex/packages/cortex-storage/test/browser/last-run.json',
      key: 'summary.failed',
    },
    onMiss:
      'A non-zero count means the committed reading describes a tree that no longer works in Chromium, so the browser claim in the whitepaper is false as of this commit. The repair is not to edit the number: re-run `pnpm test:browser`, commit the fresh reading, and if the failure is real fix the tier. `guard:browser` is the companion check — it answers "does the committed reading still match a fresh run", which is a different question from "did the fresh run pass", and a reading can be stale and green or fresh and red.',
  },
  {
    id: 'B2',
    capability: 'browser persistence',
    metric: 'checks that failed in the committed Firefox reading',
    dataset: 'the same suite on a second engine, so the tier is not a Chromium artifact',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex/packages/cortex-storage/test/browser/last-run-firefox.json',
      key: 'summary.failed',
    },
    onMiss:
      'Same repair as B1. It is a separate row rather than a sum because the two engines fail for different reasons — Firefox has no `createSyncAccessHandle` on the main thread, so a tier that degrades silently on Chromium can be outright absent here — and a summed count would let one engine fail while the total looked plausible.',
  },
  // `B3` is the row `B1`/`B2` could not be: those price the storage **tier**, and a tier is not the
  // product. They were green for rounds while `assembleMemory` had never been handed a transcript in a
  // browser, because a tier that moves rows and a composition that produces a prompt are two claims.
  // So this row reads the reading of the composition suite, and the three acceptance clauses it answers
  // are the suite's own check names: the `full` profile assembles, the transcript survives a browser
  // restart, and the prompt bytes equal the ones `node:sqlite` produces for the same transcript
  // (`summary.digestMatches`, which the reading check compares but which has no unit this table can
  // hold — a boolean is not a count of anything, so it lives in `onMiss` rather than as a fake zero).
  {
    id: 'B3',
    capability: 'browser composition',
    metric: 'checks that failed in the committed corpus reading',
    dataset:
      'cortex-memory corpus suite: 11 checks, the `full` profile over OPFS in a real Chromium, across a browser restart, the prompt digest compared with `node:sqlite`',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex/packages/cortex-memory/test/browser/corpus-run.json',
      key: 'summary.failed',
    },
    onMiss:
      'A non-zero count means the composition — not the tier — stopped working in a browser, so "a customer can run this in a browser" is false as of this commit. The repair is the same as `B1`\u2019s: re-run `pnpm test:browser`, commit the fresh reading, and fix the composition if the failure is real. Two things this row is not. First, it is not `B1` with a different file: `B1` reads a suite that opens a tier and moves rows, and the defect that motivated this row was a composition no tier test can reach \u2014 `assembleMemory` had never been handed a transcript in a browser at all, and every unit test in `cortex-memory` was green while that was true. Second, `failed: 0` is not the whole claim: the suite\u2019s central assertion is an equality, `summary.digestMatches`, that the prompt the browser reproduces equals the one `node:sqlite` produced before it. A reading with `failed: 0` and `digestMatches: false` cannot exist \u2014 two of the eleven checks are that equality \u2014 which is why the boolean is not a separate row: it has no unit, and a threshold on a boolean is a row that either duplicates this one or is decoration.',
  },

  // `B4` is the distribution leg the three rows above stop short of: `B3` runs the composition from
  // the workspace sources, and `install-smoke` runs the packed tarballs only under Node. This row reads
  // the one suite that starts from the tarballs, compiles the user manual's §6.8 example against them,
  // and runs that exact example in Chromium over OPFS twice. Its prompt digest is pinned by the suite's
  // own comparator, so a prompt-template change that leaves every check green still fails the reading.
  {
    id: 'B4',
    capability: 'browser distribution',
    metric: 'checks that failed in the committed manual-example reading',
    dataset:
      'cortex-memory manual suite: 6 checks, the §6.8 example read from docs/USER-MANUAL.md, compiled against packages installed from tarballs, run over OPFS in Chromium twice, prompt digest compared with Node',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex/packages/cortex-memory/test/browser/manual-run.json',
      key: 'summary.failed',
    },
    onMiss:
      'A non-zero count means a customer who installs the published tarballs, copies the manual example and opens it in Chrome no longer gets the product that the Node baseline renders, so the browser distribution claim is false as of this commit. Re-run the probe with pnpm build done, commit the fresh reading when the change is intentional, and fix the tarballs or the manual when it is not. `installedOnly` in the reading is part of the claim: an input resolved from the workspace would mean the probe measured sources rather than what a consumer installs.',
  },

  // ---- cost, part two: the criterion section 13.297.7 said was registered and was not ---------------
  //
  // This row exists because a document claimed it did. `PREREGISTRATION` 13.297.7 states "the
  // adaptive-budget criterion is `C2`, and it is an aim with no reading" and that it "is registered as
  // an aim". It was not registered. A prose claim that a criterion exists is the failure mode the
  // matrix was built for, one level up: not a number drifting from its code, but a *criterion* existing
  // only in prose. Nothing would have caught it, because nothing reads a paragraph.
  //
  // `C1` prices the current window. This row prices the change to it, and it is two-sided on purpose:
  // the outside board's finding is that a system can buy accuracy by retrieving more, so a token cut
  // that costs accuracy is not a win. Both halves must hold, and the matrix holds one number, so the
  // number is the tokens and the accuracy half lives in `onMiss` as a precondition rather than a wish.
  {
    id: 'C2',
    capability: 'cost',
    metric:
      'median evidence tokens per question, as a fraction of the registered configuration, with overall accuracy held',
    dataset: 'LongMemEval-S, 500 questions, paired against the registered configuration',
    comparator: 'at-most',
    threshold: 0.7,
    unit: 'ratio',
    kind: 'aim',
    // The numerator arrived. `42373407439` is the same 500 questions, the same reader and the same
    // judge with one field moved -- `max_prompt_chars` 48,000 -> 24,000 -- and the median prompt
    // characters per question went `46,926 -> 22,830`, a ratio of **0.487**. The source moved from the
    // registered arm's self-ratio (1.0000 by construction, `paired: false`) to a file that names both
    // runs, so the number on this row is now a comparison rather than a denominator.
    //
    // It is a pass with a cost that another row refuses, and the row must not be read alone. The first
    // version of that cost sentence said **3.20 points** and named two capabilities, and both halves
    // were wrong for the same reason: the control it was read against (`42355323615`) moves `ask` as
    // well as the window, so the deltas belonged to the pair. Against the arm that differs in exactly
    // one field (`42310779222`), and on the population `report.ts` says to read
    // (`ablation.featureAggregate.avg`, not `feature.metrics`), the cut reads **-2.65 overall** and
    // **TR -4.53**; `IE -2.33` and `MR -2.27` sit inside the 2.5-point margin and only those two block. `room-cut.json` now carries both pairings and says which
    // question each answers; `tools/efficiency-frontier.mjs` refuses to certify a pair that differs in
    // more than one field, which is the check that makes the mistake unavailable rather than regrettable.
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/room-cut.json',
      key: 'ratio.ratio',
    },
    // No competitor row: this criterion's unit is a *fraction of our own window*, so an absolute token
    // figure from another system cannot be placed in it — 4,400 tokens is 48% of 9,201 and 0% of the
    // number a reader would think it was looking at. The absolute figures stay on `C1` where they print
    // as tokens, and the one comparison that matters here (ours against ours at two budgets) has no
    // external counterpart because no vendor publishes a paired budget ablation.
    onMiss:
      'Registered so that the next increment touching the budget has to state what it did to this number, not so that it can be met by cutting. The precondition is the first half of the sentence: overall accuracy at or above the registered configuration on the same 500 questions. A 30% cut that costs two questions is a miss, not a pass, and the honest reading of that outcome is section 13.291 — delivering every gold turn bought +0.00, so evidence *volume* is not what the missing points are made of, which makes a cut safe in principle and unmeasured in fact. ' +
      'The unit change section 13.293.2 asked for is done, in the sense that matters: `tools/evidence-budget.py` reads the per-question records (`promptChars` against `deliveredPromptChars`), measures the characters-to-tokens factor from the artifact instead of inferring it from the cap (4.06 on `42355323615`, against the 4.11 the cap implied), and reports the median evidence in tokens. What the row still lacks is the *numerator*: the artifact it reads is one arm at the registered configuration, so the ratio is 1.0000 by construction and the file records `paired: false`. A ratio of one is a denominator, not a result — it says the registered budget is 100% of itself and that the 0.70 bar is unmet, and it cannot say anything about a reduced arm until one is dispatched. Reading the two claims apart matters: this row moved from "no instrument" to "instrument, denominator, named arm", and it has not moved at all on the quantity it measures.',
  },

  // ---- the shipping decision, made by the same instrument that reads the arms ----------------------
  //
  // The frontier was a report and is now a gate. `C1`-`C3` price a *candidate*; nothing priced the
  // answer to "should the candidate replace what we ship", which is the only decision the frontier
  // exists to inform. Six arms have been read at full 500 with four or two repetitions and none of them
  // dominates the configuration on the order. Round 57 is what makes the count mean that: the reference
  // is now the registered configuration, and before the re-hang it was `42310779222`, which is not what
  // ships. So the row used to report dominance over an arm nobody was running, and the arm that *is*
  // running would have been counted as a candidate to adopt rather than as the thing on the box.
  //
  // The count, not the verdict list, because a gate reads a number. `summary.dominating` is computed by
  // `tools/efficiency-frontier.mjs` from the artifacts rather than typed here, and it is 0 only while
  // every measured arm is either worse on a blocking reading or incomparable.
  {
    id: 'C4',
    capability: 'cost',
    metric: 'measured arms that dominate the shipping configuration on the three-axis order',
    dataset:
      'every full-500 arm this project has read, compared against the registered configuration',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/frontier.json',
      key: 'summary.dominating',
    },
    onMiss:
      'A non-zero count is not a measurement problem, it is a shipping problem: an arm that answers at least as well on every gated capability, reads less, and does not cost more has been built and is not the one on the box. The repair is to adopt it or to state in this row what it does not do that the shipping arm does. ' +
      'Two things this row cannot see, stated so it is not read as more than it is. It counts only arms this project has dispatched, so it says nothing about a competitor. And it inherits the pair rule: `tools/efficiency-frontier.mjs` reports `confounded` when the two artifacts differ in more than one configuration field and `incomparable` when neither records what it ran, so an arm that would dominate on a two-variable comparison — or on none at all — is counted as zero here. The count is conservative, which is the direction a gate may err in.',
  },

  // ---- the third cost axis: what the saving costs to run -------------------------------------------
  //
  // `C1` prices the context and `C2` prices the cut, and both are silent on the only number a customer
  // pays. The two dispatches that produced `C2` produced the reading this row exists for, and it is not
  // the reading either of them could give: `42373407439` reads **6,077** context tokens per question
  // against **12,105** on `42310779222` — 0.502x — and **3,036 billed against 2,828**, 1.074x. Halving
  // the window broke the prefix cache (51.07% hits against 78.21%) and a hit is charged at 2% of a miss,
  // so the arm that reads half as much costs 7.4% more to run. `C2` reads that configuration as a met
  // budget with a named accuracy cost; this row says the money went up, and both sentences are true.
  //
  // 2026-12-12. The row had a value for a while, off the first pair that satisfied every condition its
  // `onMiss` used to list as missing: both arms at four repetitions, one configuration field moved
  // (`multi-session` 48,460 -> 24,000, the other five routes already at 24,000), and two builds whose
  // difference is confined to the reading tools rather than to the arm. `48934124252` read **7,334**
  // context tokens per question and **357** billed; `48941029998` read **5,722** and **526** -- 0.780x
  // on the context and **1.474x** on the bill, because the cache share fell from 97.08% to 92.66%.
  //
  // 2026-12-24. The 1.474 is withdrawn: both arms were reading inherited cache, not their own
  // repetitions. Four repetitions hit at most 75%, the cold dispatch of the same registered arm
  // (`48098500569`) read 77.26%, and `billComparable` checked `runs` only while its own comment said
  // that was not sufficient. `docs/AUDIT-CACHE-WARMTH.md` records the ledger; the pair is regenerated
  // with `billComparable: false` and the row is `unrun`. `S15` still prices the accuracy axis at
  // -1.30 points (0 won / 6 lost, p = 0.031).
  {
    id: 'C3',
    capability: 'cost',
    metric:
      'billed prompt tokens per question at a reduced context budget, as a fraction of the registered configuration',
    dataset:
      'LongMemEval-S, 500 questions, four repetitions, `48934124252` (registered, 2026-12-12) against ' +
      '`48941029998` (all six routes at 24,000) -- both warm, so the bill is not a comparable reading ',
    comparator: 'at-most',
    threshold: 1.0,
    unit: 'ratio',
    kind: 'aim',
    source: {
      kind: 'artifact',
      // Not `frontier.json`: that file's reference arm is `route-room`, and appending an arm measured
      // against a *different* reference to a board whose verdicts are all computed against the first
      // path would have re-based five readings to save one file. This is the pair's own board, written
      // by the same tool, with the registered arm as its reference.
      path: 'cortex-docs/evidence/longmemeval/frontier-room-24k.json',
      key: 'summary.matched.billedTokenRatio',
      attest: [
        { key: 'summary.matched.arm', equals: 'room-24k' },
        { key: 'reference.arm', equals: 'registered-48k' },
      ],
    },
    onMiss:
      '**This row has no comparable reading.** Both arms of the 2026-12-12 pair were reading inherited ' +
      'cache: `48934124252` read 97.08% cache hits and `48941029998` 92.66%, while four repetitions of one ' +
      'prompt can hit at most 75.00% and the cold dispatch of the same registered arm (`48098500569`) read ' +
      '77.26%. `billComparable` checked `runs` only, so the pair filled this row with **1.474**; that number ' +
      'is a ratio of two cache states, not of two rooms. `compareEfficiency` now refuses the bill unless ' +
      'both arms have a cold-explainable hit share (at most (runs - 1) / runs + 0.04), the evidence file is ' +
      'regenerated under that rule (`billComparable: false`, `billedTokenRatio: null`), and the row is ' +
      '`unrun` -- it has no value here rather than a failing one. `docs/AUDIT-CACHE-WARMTH.md` records the ' +
      'ledger and the repair. ' +
      'The cold re-measurement was registered in `cortex-docs/docs/PREREGISTRATION-C3-COLD-ROOM24K.md` and ' +
      'dispatched as `51503006642` (500 questions, four repetitions, all six routes at 24,000, 10.651 CNY). ' +
      'It came back warm too: **90.45%** hits. Five of the six routes -- 379 of 500 prompts -- are ' +
      'byte-identical to the registered arm, because the registered map already reads 24,000 on them, and ' +
      'those prompts stay cached across dispatches; only the 121 `multi-session` prompts were new, and they ' +
      'read the 75% their own repetitions produce. A cold pair is therefore not constructible on an account ' +
      'whose incumbent prompts are warm: a new configuration pays the cache fill on the prompts it changes ' +
      'while the incumbent does not. ' +
      'What survives the correction is the read axis: 5,722 prompt tokens per question against 7,333.6 ' +
      '(0.780x, 22% less), and `S15` prices the same pair on accuracy at -1.30 points (0 won / 6 lost, ' +
      'p = 0.031). The 47% bill increase does not survive it: at matched cache states the billed ratio ' +
      'equals the read ratio, 0.780, and the old 1.474 needed a 4.42-point hit-share gap to exist. The ' +
      'criterion stays 1.0; what does not exist yet is a pair whose two arms are measured at the same cache ' +
      'state, or a bill normalised for cache history. ' +
      'What this row cannot be used for. It is not comparable to a competitor: no vendor publishes a ' +
      'cache-hit share, so `Zep 4.4K` is a context figure and stays on `C1` where it is one. And it prices ' +
      'one variable at one build.',
  },

  // ---- two rows the product needs and the campaign has never measured ------------------------------
  //
  // Requirement 11 asks that a deployment on a third provider not stay silently worse; requirement 12
  // asks that the strong reader beat the weak one. Both are stated here as aims with a recipe rather
  // than left as properties the architecture is said to have. `M1` gained a generated reading in round
  // 60 (below); `P1` still has none, because the second provider answers 1.41 questions per minute and
  // a 500-question dispatch on it is five times the run budget. The outside evidence says what to expect: one vendor measured +10.64 points from a reader
  // swap on a fixed memory system, and a 12-system study found the swap moves the level and barely the
  // order. So a *negative* delta here is not variance — it is a prompt-contract defect.
  {
    id: 'M1',
    capability: 'reader strength',
    metric:
      'accuracy points gained by the reasoning reader over the non-reasoning one, paired, same configuration',
    dataset: 'LongMemEval-S, 500 questions, one dispatch, two arms, prompt bytes held',
    comparator: 'at-least',
    threshold: 0.03,
    unit: 'points',
    kind: 'aim',
    source: {
      kind: 'artifact',
      // Round 60: the pair is generated rather than narrated, because the row read prose for three
      // rounds while three different pairs existed in three different sections. `tools/reader-ladder.py`
      // takes the two artifacts and writes the four quantities below, and `tools/reader-ladder.py`'s own
      // refusals are what makes the file trustworthy: different populations, different repetition counts
      // and non-identical prompts are `SystemExit`, not warnings.
      path: 'cortex-docs/evidence/longmemeval/reader-ladder.json',
      key: 'reasoningGainPoints',
      // `reasoningGainPoints` is `reasoning - non-reasoning` with the reasoning side named in the file,
      // because `deltaPoints` is `treatment - control` and a row that read that directly would print a
      // negative gain every time the reasoning reader was the control.
      //
      // The three attestations are the admissibility conditions, not decoration. A pair whose prompts
      // differ on any question is not a reader comparison at all, and a pair drawn at two repetitions or
      // on 200 questions is a comparison of two instruments — each becomes `stale`, which the release gate
      // counts as missing rather than as a pass.
      attest: [
        { key: 'promptIdentity.differ', equals: 0 },
        { key: 'promptIdentity.missing', equals: 0 },
        { key: 'control.runs', equals: 4 },
        { key: 'control.questionCount', equals: 500 },
      ],
    },
    competitors: [
      {
        name: 'Mastra OM, reader ablation',
        value: 0.1064,
        grade: 'B',
        recipe:
          'the vendor\u2019s own single-variable pair: the same memory system at 84.23% with a `gpt-4o` reader and 94.87% with `gpt-5-mini`, judge held at `gpt-4o`',
      },
      {
        name: 'full-context GPT-4o, chain-of-note',
        value: 0.034,
        grade: 'A',
        recipe:
          'the benchmark paper\u2019s own ablation: 60.6 to 64.0 on the S variant, 87.0 to 92.4 on the oracle variant — a reading-side change on a fixed corpus, which is the same shape as this row',
      },
      {
        name: 'Agent Zero Memory, eight-backbone range (a bound, not a pair)',
        value: 0.034,
        grade: 'B',
        recipe:
          'arXiv:2608.29606 section 5.3: with the memory, retriever and control logic held fixed and only the backbone varied across eight model families, LongMemEval accuracy spans **3.4 points** while per-query cost spans about 30x. Recorded as a *range* and not as a pair, and that is the reading: the largest reader effect the strongest published system can find, on its own harness, is the same size as this row\u2019s threshold \u2014 so +3.0 here is at the top of the field\u2019s entire observed spread rather than comfortably inside it',
      },
    ],
    onMiss:
      'Three points is above this arm\u2019s measured noise floor (1.6–2.2) and far below the +10.64 the outside world reports, so a miss is a defect rather than a tight threshold. Two known causes, in the order they should be checked. First, the prompt contract: `AUDIT-READER-THINKING-REVERSES.md` found that the same knob measured −12 questions in section 13.197 and +23.50 in the pair above, on byte-identical prompts, which means the *routes* the thinking is enabled on decide the sign — a reasoning reader applied to extraction is a reasoning reader spending tokens on reformatting. Second, the decline licence: if the stronger reader declines less, `R1` reopens. A negative delta is not a reason to lower the threshold; it is a reason to read the per-category table before the aggregate.',
  },
  {
    // Definition revised on 2026-12-25 by owner instruction: provider portability closes on the
    // **contract**, not on a second 500-question accuracy dispatch. What has to be true is that the
    // provider abstraction admits more than one LLM provider and that both execute the contract end
    // to end (classify with the 12-probe set, obey the one-way guard) with independent recomputation
    // and zero violations. A full benchmark is explicitly not required.
    //
    // Historical record this reads:
    // - run `51475524183` (workflow `portability-probe.yml`, revision `9b21550d`): deepseek-chat and
    //   glm-4.6, 65 calls each, 12 probes x 5 repeats, controlled guard replay through
    //   `as-measured -> guarded -> minimal`, `violations = 0`, `issues = []`. This is evidence the
    //   contract works for two providers and that execution is real (not a stub).
    // - run `51354405144` (500 questions x 4, glm-4.6 vs deepseek reference): corroborates the
    //   two-provider path at scale with 499/500 prompt digests identical, but its one missing digest
    //   and over-cap spend make it `stale` as an accuracy reading; it is not needed for this gate.
    id: 'P1',
    capability: 'provider portability',
    metric:
      'LLM providers that satisfy the provider contract and execute the classify-and-guard path ' +
      'end to end (contract-level closure; no full benchmark required)',
    dataset:
      'the 12-probe capability set and controlled one-way guard replay on deepseek-chat and glm-4.6, ' +
      'five repeats per probe, independently recomputed by `verifyPortabilityEvidence`',
    comparator: 'at-least',
    threshold: 2,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/portability/guard-verification.json',
      key: 'providersCount',
      attest: [
        { key: 'probeCount', equals: 12 },
        { key: 'mustPassCount', equals: 6 },
        { key: 'repeats', equals: 5 },
        { key: 'violations', equals: 0 },
      ],
    },
    competitors: [
      {
        name: 'MemStrata, GLM 5.3 flash against its reference reader',
        value: -0.002,
        grade: 'B',
        recipe:
          'arXiv:2610.05343: on identical packets, `462` against `463` of 500 \u2014 one question, \u22120.2 points \u2014 with the paper\u2019s own non-inferiority bound of 3 points; recorded for context, not required by this contract gate',
      },
    ],
    onMiss:
      'Fewer than two providers executing the contract means either the provider abstraction is still single-provider or the evidence no longer verifies: run the 12-probe set on two providers (60 calls each, <=20 CNY by declared rates), regenerate `guard-verification.json`, and keep the file as written if `violations` is non-zero. Do not replace this with a full 500-question benchmark.',
  },
  {
    // P2 gates the mechanism that classifies a reader before first use (12 probes, 30-60 calls) and
    // downgrades it one way when observable signals cross the guard's threshold on live two-provider
    // evidence with an independent recomputation of every verdict. P1 (above) is the contract-level
    // closure gate for the same provider portability requirement; the historical 500-question loss
    // reading (1.30 points, stale on one missing digest) is corroboration only and is not required.
    id: 'P2',
    capability: 'reader portability guard',
    metric: 'contract violations in the probe classifier and the one-way degradation guard',
    dataset:
      'the 12-probe capability set on deepseek-chat and glm-4.6, 5 repeats per probe, classified and replayed',
    comparator: 'equals',
    threshold: 0,
    unit: 'count',
    kind: 'gate',
    source: {
      kind: 'artifact',
      path: 'cortex-docs/evidence/portability/guard-verification.json',
      key: 'violations',
      attest: [
        { key: 'probeCount', equals: 12 },
        { key: 'mustPassCount', equals: 6 },
        { key: 'providersCount', equals: 2 },
        { key: 'repeats', equals: 5 },
        { key: 'guardWindow', equals: 20 },
        { key: 'guardTrigger', equals: 3 },
        { key: 'guardPersistence', equals: 2 },
      ],
    },
    onMiss:
      'A non-zero count is not noise: the artifact has the probe verdicts, the recorded classification and the guard replay, and `verifyPortabilityEvidence` names every disagreement. Repair the classifier or the guard before shipping a classification; re-run the 12-probe set on both readers (60 calls each, ≤20 CNY by declared rates) and keep the artifact as written if the rerun still disagrees. A reader whose classification cannot survive this check is refused, not downgraded by hand.',
  },

  // ---- product surface: the two counts a format round can move without touching a benchmark -----------
  //
  // Every row above prices an outcome or a cost. These two price the surface a user actually meets: the
  // input formats `cortex-io` resolves at runtime, and the portal pages `cortex-playground` answers on
  // `GET`. Neither is a benchmark score, and both are gates for the same reason `B1` is one -- a registered
  // format that stops resolving, or a portal page whose route disappears, is a product regression even
  // while every offline measurement stays green. The thresholds are advanced with the round that adds a
  // format or a page; the values are read from the built registry and the running server at check time.
  {
    id: 'F1',
    capability: 'input format coverage',
    metric: 'distinct built-in input formats the runtime registry resolves',
    dataset: 'the `cortex-io` built-in adapter table',
    comparator: 'at-least',
    threshold: 42,
    unit: 'count',
    kind: 'gate',
    source: { kind: 'formats' },
    onMiss:
      'A format count below the threshold means a built-in decoder stopped being registered or stopped resolving, so a file the product claims to read is refused. Restore the registration and the test that counts formats; never lower the threshold to meet a smaller table. Raise the threshold in the round that adds a format, so the gate keeps meaning the whole table resolves.',
  },
  {
    id: 'U1',
    capability: 'portal coverage',
    metric: 'portal pages the playground HTTP server answers 200 on GET',
    dataset:
      'the `cortex-playground` server started on an ephemeral port against the documented page routes',
    comparator: 'at-least',
    threshold: 16,
    unit: 'count',
    kind: 'gate',
    source: { kind: 'portal' },
    onMiss:
      'A page that no longer answers 200 is a portal view a user cannot reach, even when its renderer still exists and every unit test passes. Restore the route or the handler, re-run `tools/portal-coverage.mjs`, and raise the threshold in the round that adds a page. Do not count pages from exported function names instead: a renderer with no route is not a page.',
  },
];

/** What the checker found for one criterion. Filled in by the runner, never by hand. */
export type Evaluation = {
  readonly id: string;
  readonly current: number | null;
  /**
   * Four states, and the fourth is the one this file learned last.
   *
   * `pass` and `fail` are computed and compared. `unrun` means the value could not be computed at all.
   * **`stale` means the value was computed, and the artifact it came from says it describes a different
   * system** — a different configuration, a different population, a different repetition count. It is not a
   * pass, because the number is about something else; it is not a fail, because nothing regressed; and it is
   * not `unrun`, because the run exists and its number is known. Collapsing it into any of the three is the
   * failure that produced an eight-and-a-half-point error in this matrix's own headline row.
   *
   * **`void` is the fifth, and it is the one a computable number needed**: the value exists and the row is
   * well-formed, but a row it declares in `requires` did not pass, so this number cannot answer this row's
   * question. `S12`'s `0` on a population that cannot carry the mechanism is the case it was added for --
   * `0 >= -5` is a pass, and a pass that means "the treatment did not run" is worse than no row at all.
   */
  readonly status: 'pass' | 'fail' | 'unrun' | 'stale' | 'void';
  /**
   * Whether this miss should stop a build.
   *
   * False for an aim and for an accepted miss, true for a gate that broke. The rule lives here rather than in
   * the checker so that the judgement is reviewable beside the criterion it applies to.
   */
  readonly blocking: boolean;
  /** Why it is unrun or stale, when it is. Empty otherwise. */
  readonly note: string;
};

/**
 * How to obtain each kind of reading.
 *
 * Passed in rather than imported so that one evaluation path serves every caller: the gate has a JSON reader
 * and a probe runner, a document checker has whatever it needs, and neither reimplements the lookup. A second
 * lookup would be a second definition of "what does K1 measure", which is the defect this whole file exists
 * to prevent.
 */
export type Resolvers = {
  readonly probe: (reading: string) => number | undefined;
  readonly artifact: (path: string, key: string) => number | undefined;
  /**
   * Reads any value out of the same artifact, for attestations only.
   *
   * Separate from `artifact` rather than a widening of it: `artifact` is typed `number | undefined` because
   * every reading is a number, and a reader that also had to invent a value for a string would be a reader a
   * caller can get subtly wrong. Optional, and its absence is reported as `stale` rather than as a pass —
   * an unverifiable attestation is not a satisfied one.
   */
  readonly artifactRaw?: (path: string, key: string) => unknown;
  /**
   * Whether the artifact exists at all, for the one case `artifactRaw` cannot express.
   *
   * An absent file and a file that says it describes another system both read as `undefined` through
   * `artifactRaw`, and the two need different words: the first is a row nobody has dispatched, the second
   * is a number about something else. Without this probe a row registered before its run reads `stale` --
   * the alarm for a re-pointed evidence file -- which is how `S16` read for the length of one round.
   */
  readonly artifactExists?: (path: string) => boolean;
  /** Distinct built-in input formats the `cortex-io` registry resolves. */
  readonly formats: () => number | undefined;
  /** Portal pages the `cortex-playground` HTTP server answers `200` on `GET`. */
  readonly portal: () => number | undefined;
  readonly arm: (arm: 'no-memory' | 'flat' | 'annotated' | 'gated') => number;
  readonly gap: () => number;
  readonly floor: () => number;
  readonly leak: () => number;
  readonly ablation: (removed: string) => number | undefined;
};

/**
 * Whether a reading's artifact still describes the system this build ships — `null` when it does.
 *
 * The rule is one comparison per clause and no interpretation: the artifact carries a field, the criterion
 * says what that field has to be, and a difference makes the *reading* stale rather than the artifact wrong.
 * A file can be a perfectly good record of a configuration three increments old, and the only defect is that
 * a criterion pointed at it.
 */
export function attestationOf(criterion: Criterion, resolve: Resolvers): string | null {
  const { source } = criterion;
  if (source.kind !== 'artifact') return null;
  const clauses = source.attest;
  if (clauses === undefined || clauses.length === 0) return null;
  const read = resolve.artifactRaw;
  if (read === undefined) {
    return `no raw reader is configured, so ${describe(source)} cannot be checked against its attestation`;
  }
  // A file that is not there yet has nothing to attest. Reporting `stale` for it would say "this number is
  // about a different system", which is a claim about a artifact that does not exist; the row is `unrun`,
  // and `unrun` is what `--strict-unrun` exists to make loud before a release rather than after.
  if (resolve.artifactExists !== undefined && !resolve.artifactExists(source.path)) return null;
  for (const clause of clauses) {
    const actual = read(source.path, clause.key);
    if (actual !== clause.equals) {
      return (
        `${source.path}#${clause.key} reads ${JSON.stringify(actual ?? null)} and the criterion needs ` +
        `${JSON.stringify(clause.equals)}: the artifact still records a measurement, but not of the ` +
        'configuration this row is about'
      );
    }
  }
  return null;
}

/** The current value of one criterion, or `undefined` when the resolver cannot supply one. */
export function currentOf(criterion: Criterion, resolve: Resolvers): number | undefined {
  const { source } = criterion;
  switch (source.kind) {
    case 'unrun':
      return undefined;
    case 'probe':
      return resolve.probe(source.reading);
    case 'arm':
      return resolve.arm(source.arm);
    case 'gap':
      return resolve.gap();
    case 'floor':
      return resolve.floor();
    case 'leak':
      return resolve.leak();
    case 'ablation':
      return resolve.ablation(source.removed);
    case 'artifact':
      return resolve.artifact(source.path, source.key);
    case 'formats':
      return resolve.formats();
    case 'portal':
      return resolve.portal();
    default:
      return undefined;
  }
}

/** Compare one value against one criterion. Extracted so the rule exists once. */
export function verdictOf(
  criterion: Criterion,
  current: number | null,
  stale: string | null = null,
): Evaluation {
  // Stale is checked first and swallows both branches, because a reading can be present *and* about the
  // wrong system. Returning it as a number would put a stale figure in the `current` column with no marker
  // beside it, which is exactly how 83.45% survived three rounds as the headline.
  if (stale !== null) {
    return { id: criterion.id, current, status: 'stale', blocking: false, note: stale };
  }
  if (current === null) {
    return {
      id: criterion.id,
      current: null,
      status: 'unrun',
      // An unrun aim is not a regression; an unrun gate is a lost measurement, and `--strict-unrun` is how a
      // release decides it cares.
      blocking: false,
      note: reasonOf(criterion),
    };
  }
  const pass =
    criterion.comparator === 'at-least'
      ? current >= criterion.threshold
      : criterion.comparator === 'at-most'
        ? current <= criterion.threshold
        : current === criterion.threshold;
  return {
    id: criterion.id,
    current,
    status: pass ? 'pass' : 'fail',
    blocking: !pass && criterion.kind === 'gate' && criterion.accepted !== true,
    note: '',
  };
}

function reasonOf(criterion: Criterion): string {
  const { source } = criterion;
  return source.kind === 'unrun' ? source.reason : `no value at ${describe(source)}`;
}

/**
 * One row, with the verdict `verdictOf` gave it.
 *
 * Not exported. The census counts an export with no caller as an orphan, and the only caller is the function
 * below: a consumer that wants this shape already has `Criterion` and `Evaluation` and can spell it. Exporting it
 * would also let a second module construct an entry pair, which is the one thing {@link applyRequirements} has to
 * be able to assume it produced.
 */
type EvaluationEntry = {
  readonly criterion: Criterion;
  readonly evaluation: Evaluation;
};

/**
 * Turn rows whose declared preconditions did not pass into `void`.
 *
 * A second pass rather than a third argument to {@link verdictOf}, because the two answer different questions:
 * `verdictOf` compares a number against a threshold and needs nothing but the row, while this needs **every
 * other row's verdict** and can only run once they are all computed. Folding the two would make `verdictOf`
 * depend on a registry it is deliberately independent of -- four different entry points call it, and only one of
 * them holds the whole matrix.
 *
 * ## The two ways this could be a decoration, and what stops each
 *
 * 1. **A prerequisite that does not exist.** A typo in `requires` would leave the row `void` forever with a note
 *    naming an id nobody can find -- plausible enough to be ignored. So an unknown id throws: the registry is
 *    data, and data that names a row which is not there is a defect in the file rather than a reading of a run.
 * 2. **A prerequisite that is itself `void`.** Chained preconditions would then make a row `void` because
 *    something else was `void`, one step removed from the cause. The note names the rows that are not `pass`
 *    rather than the reason, so the chain is one grep long rather than a recursion with no bottom.
 */
export function applyRequirements(entries: readonly EvaluationEntry[]): readonly EvaluationEntry[] {
  const known = new Set(entries.map((entry) => entry.evaluation.id));
  for (const { criterion } of entries) {
    for (const required of criterion.requires ?? []) {
      if (!known.has(required)) {
        throw new Error(
          `${criterion.id} requires ${required}, which is not a row in this matrix -- a precondition that ` +
            'names nothing would make this row void forever, with a note a reader cannot act on.',
        );
      }
    }
  }
  const results = new Map(entries.map((entry) => [entry.evaluation.id, entry.evaluation]));
  // To a fixpoint, because a precondition can be satisfied by a number that is itself void further up a chain:
  // `S12` reads `0`, `verdictOf` says `pass`, and `S13` says the `0` was not a reading. One pass over the input
  // statuses would let a row depend on that vacuous pass and stay a pass itself, which is the defect the whole
  // function exists to close one row further out. Termination is structural: a status only ever moves **into**
  // `void`, and a note only ever grows as more rows become void, so each of the two is bounded by the registry.
  let changed = true;
  while (changed) {
    changed = false;
    for (const { criterion, evaluation } of entries) {
      const unmet = (criterion.requires ?? []).filter((id) => results.get(id)!.status !== 'pass');
      if (unmet.length === 0) continue;
      const note =
        `void: ${unmet.join(', ')} ${unmet.length === 1 ? 'is' : 'are'} not a pass, so this number ` +
        'does not answer this row';
      const previous = results.get(evaluation.id)!;
      if (previous.status === 'void' && previous.note === note) continue;
      results.set(evaluation.id, {
        ...evaluation,
        status: 'void',
        // Not blocking: `void` is not a regression and not a missing measurement. It is a number that cannot
        // answer the question the row asks, and the repair is a population rather than a dispatch.
        blocking: false,
        note,
      });
      changed = true;
    }
  }
  return entries.map(({ criterion, evaluation }) => ({
    criterion,
    evaluation: results.get(evaluation.id)!,
  }));
}

/** A short human description of a source, used in the table and in notes. */
export function describe(source: Source): string {
  switch (source.kind) {
    case 'arm':
      return `arm:${source.arm}`;
    case 'gap':
      return 'gap:gated-flat';
    case 'floor':
      return 'floor:flat-no-memory';
    case 'leak':
      return 'leak:served-not-current';
    case 'ablation':
      return `ablation:-${source.removed}`;
    case 'probe':
      return `probe:${source.reading}`;
    case 'artifact':
      return `${source.path}#${source.key}`;
    case 'formats':
      return 'formats:builtin-registry';
    case 'portal':
      return 'portal:get-pages';
    case 'unrun':
      return 'unrun';
  }
}
