/**
 * Which two systems a `cortex-memory` dispatch puts on its two sides.
 *
 * ## Why this is a selector and not a second workflow
 *
 * The arm's registered pair is *the reference pipeline against the cognitive one*: `run-ablation.ts`
 * builds `NaturalLanguageMemorySystem` as the baseline and `CortexMemory` as the feature, and the
 * delta is what the whole campaign's headline is made of. `S12` asks a different question -- what
 * the semantic layer's carry is worth -- and the two systems it compares differ by exactly one flag
 * of the same class. Running that comparison as two dispatches would pair two runs; running it here
 * pairs two sides of **one** pass, which is the invariant `PREREGISTRATION` §2.2 fixes for the whole
 * arm: time-of-day drift on this corpus is 1.7-2.1pp, larger than most effects an arm could find,
 * and a staggered pair buys that drift for nothing.
 *
 * ## Why the flag is not simply carried on the arm
 *
 * `CORTEX_MEMORY_SEMANTIC_CARRY` is the treatment's own switch and it stays one: it says what the
 * **feature** side does. This variable says what the **baseline** is, and the two are different
 * questions -- a run that set only the switch would compare carrying against the reference
 * pipeline, which is a comparison of two systems rather than of one flag.
 *
 * ## Why `reference` is the default rather than a required value
 *
 * Every archived artifact was produced by the reference pair, and a run that names nothing must
 * keep producing it. A missing variable is therefore not "unconfigured": it is the registered
 * pairing, and the alternative would make the default a decision nobody wrote down.
 */

/**
 * The variable a dispatch sets. Module-local for the reason `capability-filter.ts` gives: the
 * harness spells the name at its one call site, and a second exported spelling is a second
 * statement of one name with nothing checking that they agree.
 */
const PAIRING_VARIABLE = 'CORTEX_MEMORY_AB';

/**
 * The unit the `units` pairing holds on its control side.
 *
 * A literal rather than a read of `tools/arm-config-baseline.json`, and the reason is the same one
 * `ask`'s `'route'` states: **the control is the configuration the register's numbers were produced
 * under, and it must not move when the product adopts a new value.** `turn` is what `45760081761`
 * scored 93.40% at and what every artifact before it selected by; if `turn-fill` is adopted, that
 * artifact stays the reading a future `units` pair is placed against, so the control has to keep
 * naming it. Reading the registered value here would make two readings taken on either side of an
 * adoption incomparable -- deltas against two different controls -- and the register would have no
 * way to say so.
 */
const UNIT_PAIRING_CONTROL = 'turn';

/**
 * The cap the `width` pairing holds on its control side.
 *
 * A literal for the reason `UNIT_PAIRING_CONTROL` is one: **the control is the configuration the register's
 * numbers were produced under, and it must not move when the product adopts a new width.** `400` is the cap
 * every archived artifact was produced at; if `600` is adopted, that artifact stays the reading a future
 * `width` pair is placed against, so the control keeps naming it.
 */
const WIDTH_PAIRING_CONTROL = 400;

/**
 * The pairings this arm knows how to build.
 *
 * - `reference`: the reference pipeline against the cognitive one. The registered pair, and the
 *   baseline of every artifact this campaign has published.
 * - `carry`: the same cognitive system twice, `semanticCarry` off against on. `S12`'s instrument --
 *   one system, one flag, so the delta is the carry's and not the systems'.
 * - `clock`: the same cognitive system twice, `sessionClock` off against on. `S10`'s counterpart on
 *   the rendering side, and the instrument the boundary clock was registered against (§131 §3).
 * - `resolution`: the same cognitive system twice, `resolution` at the registered `raw` against
 *   `layered`. `C7`'s instrument (`PREREGISTRATION-RESOLUTION-LAYERING.md` §2), pre-registered nine
 *   rounds before this value existed -- its `F1`-`F5` all read "one job, one corpus, both sides", which
 *   is exactly what a one-flag pair produces and what two dispatches cannot.
 * - `ask`: the same cognitive system twice, each route's **reference instruction block** against the
 *   block the dispatch names in `CORTEX_MEMORY_ASK`. The instrument `§13.291`'s adoption should have
 *   been priced with and was not: every ask reading in the register compares two artifacts, and the one
 *   attempt to read a second ask (`45636994046`) compared against an arm whose *rendering* had moved as
 *   well, so the delta it published belonged to `resolution`. A pairing removes the question -- one pass,
 *   one corpus, one block between the sides -- and it is the shape `PREREG-CLOCK-AXIS.md` §7 asked for
 *   after that reading was withdrawn.
 * - `units`: the same cognitive system twice, the registered `turn` unit against the unit the dispatch
 *   names in `CORTEX_MEMORY_RELEVANCE_UNITS`. `PREREG-TURN-FILL.md` was written against a sentence that
 *   claimed "both sides in one job" and no such pairing existed, so the document described an instrument
 *   the harness could not build -- the same defect `resolution` carried for nine rounds. This value is
 *   what makes that pre-registration dispatchable rather than merely readable.
 * - `reader`: the same cognitive system twice, the second look (`readerSearch`) off against the
 *   registered configuration. `PREREGISTRATION-MULTI-STEP.md` §3 wrote its control column as "the
 *   registered arm, run `43140878641`" -- a **different run**, whose `MR` reading is seven questions stale
 *   and whose between-run drift this file's opening paragraph prices at 1.7-2.1pp (8.5-10.5 questions on
 *   500) against a bar of three questions. A bar smaller than the drift of the control it is read against
 *   is not a bar.
 * - `superseded`: the same cognitive system twice, the inline superseded rendering (`'mark'` or
 *   `'collapse'`) off against the configuration the dispatch names in `CORTEX_MEMORY_SUPERSEDED`.
 *   `PREREGISTRATION-CORTEX-MEMORY-ARM.md` §18's `I6` is the reason: it is the one product mechanism the
 *   register carried a **score** for, and its price was written down as `14.26 CNY` with the note "needs
 *   ABAB interleaving" -- four dispatches, because a cross-run comparison on this corpus cannot resolve an
 *   effect below 2.5 questions (`AUDIT-MR-ENUMERATION.md` §9 measured that floor) and the register knew it.
 *   A pairing is the instrument that note assumed did not exist: one job, one corpus, both sides, and the
 *   treatment is the only difference. It is also the only key here whose treatment changes the bytes
 *   **inside** a turn rather than which turns are carried, which is why `DESIGN-MULTI-STEP-RETRIEVAL.md`
 *   §6.1's oracle-evidence ceiling (C − S = 1.00 point, `p = 0.44`) does not bound it: that ceiling is a
 *   statement about the **set** of turns in the prompt, and this key leaves the set alone.
 * - `width`: the same cognitive system twice, the registered 400-character per-turn cap on the control
 *   side against the cap the dispatch names in `CORTEX_MEMORY_MAX_TURN_CHARS`. `PREREGISTRATION-TURN-WIDTH.md`
 *   §1 asks for the full 500 questions with both sides in one job and calls the comparison "the BASELINE side
 *   of this same dispatch" -- two dispatches cannot make it on a corpus whose between-run drift is 1.7-2.1pp.
 *   This value makes that pre-registration dispatchable: the feature side's cap is the treatment, the control
 *   side's is the registered 400, and `pairingViolation` refuses a run that leaves both sides at 400.
 * - `review`: the same cognitive system twice, the first answer kept on one side and the supersession pass
 *   on the other. `PREREGISTRATION-SUPERSEDE-FULL.md` asks for the full-500 net effect of the pass, and two
 *   dispatches would pair two runs on a corpus whose between-run drift is larger than the effect; this
 *   value puts `reviewPass` at `bare` on the control side and the dispatch's pass on the feature side.
 * - `extraction`: the same cognitive system twice, the reader shown **atoms** instead of the turns those
 *   atoms were drawn from. `PREREGISTRATION-EXTRACTION.md` §2 registers the treatment and its §4 first row
 *   writes the control as "the registered arm dispatched at the same commit" -- a second run, on a corpus
 *   whose between-run drift this file's opening paragraph prices at 1.7-2.1pp (8.5-10.5 questions on 500)
 *   against a bar of nine. This value is what turns that document's instrument from a hope into a pair.
 *
 *   It differs from every key above in **what it can change**: the others move which turns are carried, or
 *   the bytes inside one. This one replaces the sentence with a statement derived from it, so it is the only
 *   treatment in the list that can make a prompt both shorter and less true -- which is why the registration
 *   pairs its accuracy bar with a fidelity bar (`D1`, the share of atoms that are slices of their source),
 *   and why the arm publishes that meter on the same artifact (`AblationReport.extraction`).
 *
 * Every key above is one instrument with one key each, and that is why they live here rather than in one
 * file apiece: each asks "what is this one switch worth", each is built by calling the same constructor
 * twice, and each must keep the OTHER keys equal on the two sides. A second selector for the second flag
 * would be a second place that has to remember the same rule, and the rule is the whole instrument -- a
 * pair that differs by two keys publishes a delta neither key can claim.
 *
 * **Why nothing here counts its own keys.** This paragraph said "the last six are one instrument with six
 * keys" while there were seven, and the sentence above it said "this value is the sixth key" one round
 * after `units` had made it the sixth. Neither was caught by anything, because a count in prose has no
 * reader that can disagree with it -- the same defect `readArmPairing`'s message documents, arriving in the
 * docstring beside it. The repair is not a corrected number: it is to list the keys and never to number
 * them, so the next key cannot make this paragraph false.
 *
 * `ask` is the one key whose "off" state is not a `false`: the control is the reference block, which the
 * arm spells `'route'` because it is the *absence* of the option. That is the same shape `resolution`
 * has with `raw`, and it is the reason the pairing is a key table rather than a set of booleans.
 *
 * Not exported: `readArmPairing` is the only way to obtain one, and the export census reports a
 * type nothing names. The union travels in the function's signature, which is where a caller reads it.
 */
type ArmPairing =
  | 'reference'
  | 'carry'
  | 'clock'
  | 'resolution'
  | 'ask'
  | 'units'
  | 'reader'
  | 'superseded'
  | 'extraction'
  | 'width'
  | 'review';

/**
 * The pairing this environment asks for. Absent and blank mean `reference`.
 *
 * Case and surrounding space are folded, because the value is typed by hand into a dispatch and
 * `CARRY` is what a person writes. An **unknown** value still throws, because that is the case
 * where a run would publish a delta between two systems nobody asked it to compare -- and the
 * message names every pairing this file can build, since the usual mistake is a value it has never
 * heard of rather than a misspelling of one it has. A message that listed three of four would teach
 * its reader to invent the fourth -- and the count in prose is a second statement of the list, so the
 * arithmetic is stated too: a message that says "the three are" and then lists four is read as a list
 * that lost nothing to a reader scanning, and as a lie to a reader counting.
 */
export function readArmPairing(raw: string | undefined): ArmPairing {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (trimmed === '' || trimmed === 'reference') return 'reference';
  if (trimmed === 'carry') return 'carry';
  if (trimmed === 'clock') return 'clock';
  if (trimmed === 'resolution') return 'resolution';
  if (trimmed === 'ask') return 'ask';
  if (trimmed === 'units') return 'units';
  if (trimmed === 'reader') return 'reader';
  if (trimmed === 'superseded') return 'superseded';
  if (trimmed === 'extraction') return 'extraction';
  if (trimmed === 'width') return 'width';
  if (trimmed === 'review') return 'review';
  throw new Error(
    `${PAIRING_VARIABLE} does not name a pairing: got ${JSON.stringify(raw)}. The eleven are ` +
      '`reference` (the reference pipeline against the cognitive one, which is the registered ' +
      'pair and what an unset variable means), `carry` (the cognitive system against itself ' +
      "with `semanticCarry` off, which is `S12`'s instrument), `clock` (the cognitive system " +
      'against itself with `sessionClock` off, which is the boundary clock’s), `resolution` ' +
      '(the cognitive system against itself with `resolution` at the registered `raw`, which is ' +
      "`C7`'s -- the one pair whose delta is a rendering form's), `ask` (the cognitive system " +
      'against itself with each route’s reference instruction block on the control side, which is the ' +
      'pair `§13.291`’s adoption should have been priced with), `units` (the cognitive system ' +
      'against itself with the registered `turn` evidence unit on the control side, which is the pair ' +
      '`PREREG-TURN-FILL.md` was written against and could not be dispatched to), `reader` (the ' +
      'cognitive system against itself with the second look off, which is the pair ' +
      '`PREREGISTRATION-MULTI-STEP.md` priced and barred and then had no instrument for), ' +
      '`superseded` (the cognitive system against itself with the inline superseded rendering off, ' +
      'which is the only pair whose treatment changes the bytes **inside** a turn rather than which ' +
      'turns are carried), `extraction` (the cognitive system against itself printing atoms instead ' +
      'of turns, which is the pair `PREREGISTRATION-EXTRACTION.md` needs and the only one that can ' +
      'make a prompt shorter and less true at once), `width` (the cognitive system against itself with ' +
      'the registered 400-character per-turn cap on the control side and the cap named in ' +
      '`CORTEX_MEMORY_MAX_TURN_CHARS` on the feature side, which is the pair `PREREGISTRATION-TURN-WIDTH.md` ' +
      'asks for) and `review` (the cognitive system against itself ' +
      'with the supersession pass on the feature side and the shipped bare pass on the control, which ' +
      'is the pair the full-500 supersede registration asks for). A value that ' +
      'named none of them would publish a delta between two systems the dispatch never described.',
  );
}

/**
 * The treatment fields a pairing can split, as a pairing reads them.
 *
 * Structural rather than imported: the arm's own `ArmTreatment` is this type with two fields narrowed
 * (`resolution` to its union and `ask` to its own), so it is assignable here and the two cannot disagree
 * about the names. Declaring them in the harness instead would put the question "which keys can a
 * pairing move" in the file that builds instances rather than in the file that names pairings.
 *
 * That paragraph used to carry a count -- "the count in that first line was four until `reader` was
 * added" -- which is the same failure the `readArmPairing` message documents in its own prose count,
 * arriving in the docstring beside it. Both are gone now. A type lists its fields; a sentence that numbers
 * them is a second statement of the list with no reader that can disagree with it, and this file produced
 * two stale numbers that way.
 */
export type PairingTreatment = {
  readonly carry: boolean;
  readonly clock: boolean;
  readonly resolution: string;
  readonly ask: string;
  /**
   * The evidence unit the **feature** side is asked for, in the arm's own spelling.
   *
   * A `string` rather than the product's union for the reason `resolution` and `ask` are: the dependency
   * runs the other way, and the arm's parser (`readRelevanceUnits`) is the thing that validates it against
   * the product's list. What this field exists for is the refusal below -- a `units` pair whose feature side
   * names the control is two controls, and the artifact would publish a null for a comparison that never
   * administered a unit.
   */
  readonly units: string;
  /**
   * Whether the **feature** side takes the second look (`readerSearch`).
   *
   * A boolean, unlike `units`, because the control is the **absence** of the option rather than a named
   * value: the shipped configuration passes no `readerSearch` key at all, and `false` is how a treatment
   * record spells that. The refusal below exists because a `reader` pair with the switch off on both sides
   * is two controls, and the delta would be exactly zero with the artifact naming a stage on both lines.
   */
  readonly reader: boolean;
  /**
   * The inline superseded rendering the **feature** side is asked for, in the arm's own spelling.
   *
   * A `string` for the reason `units` is one: `cortex-memory` owns the union (`'off' | 'mark' |
   * 'collapse'`) and this package may not import it, so the arm's parser (`readSuperseded`) is what
   * validates the value against the product's list. `'off'` is the control and is also the shipped
   * default, which is why `run-ablation.ts` writes it rather than narrowing to `undefined`: the treatment
   * record has to say what the control side **is**, not merely that it was not asked for.
   *
   * The refusal below exists because a `superseded` pair with `'off'` on both sides renders every prompt
   * byte-identically, and `I6`'s four-question threshold would then read zero for a comparison that never
   * administered a rendering -- after which the register's only scored product mechanism would be retired
   * on a dispatch error.
   */
  readonly superseded: string;
  /**
   * Whether the **feature** side prints atoms instead of the turns they were drawn from.
   *
   * A boolean, like `reader` and for the same reason: the control is the **absence** of the pipeline rather
   * than a named value, because `CortexMemory` without an `extraction` option is the composition every
   * archived artifact was produced by, and `false` is how a treatment record spells that.
   *
   * The refusal below exists because a `extraction` pair with the switch off on both sides prints every turn
   * byte-identically, and `PREREGISTRATION-EXTRACTION.md` §2's bar 2 (a bill at most 0.85x the control's)
   * would then be satisfied trivially at a delta of exactly zero -- which the registration's §4 reads as
   * "extraction moved work from read time to write time without making the prompt cheaper", the wrong
   * conclusion drawn from a dispatch that never extracted anything.
   */
  readonly extraction: boolean;
  /**
   * The per-turn character cap the **feature** side renders at, or `undefined` when the arm named none.
   *
   * A number rather than a string because the arm's parser (`readMaxTurnChars`) validates the
   * `<width>[:ellipsis|::match]` grammar at parse time, so by the time the treatment is built the width IS a
   * number or absent. `undefined` is the arm's "no cap" state, which the product resolves to its registered
   * 400 on the two capped routes -- the same bytes the control side of a `width` pair renders, which is why
   * the refusal below refuses both `undefined` and `400`.
   *
   * The refusal exists because a `width` pair with the registered 400 (or no cap) on both sides renders
   * every prompt byte-identically, and `PREREGISTRATION-TURN-WIDTH.md` §3's bar (`MR` at least +4) would then
   * read zero for a comparison that never administered a wider turn -- after which §5.1 would close the axis
   * on a dispatch error.
   */
  readonly maxTurnChars: number | undefined;
  /**
   * The review pass the **feature** side runs, in the arm's own spelling.
   *
   * A `string` for the reason `resolution` and `ask` are: the arm validates it against the product's
   * pass list before the first call, and the dependency runs the other way. The control of a `review`
   * pair is the named `bare` pass, which is also the shipped state, so a pair left at `bare` on both
   * sides measures nothing and is refused.
   */
  readonly reviewPass: string;
};

/**
 * Why this treatment cannot be this pairing, or `null` when it can.
 *
 * ## Why this is a return value and not four throws in the harness
 *
 * All four checks lived in `run-ablation.ts`'s `main`, which is a 500-line function that opens a dataset and
 * a pool before it can be called -- so **not one of them was tested**, and the three-rung ladder of
 * identical refusals had been carried by prose alone. That is the shape this campaign keeps paying for: a
 * rule stated in a comment and enforced at a call site nothing exercises. Returning the message makes each
 * rung a value a test can assert, and it costs the harness one line.
 *
 * ## Why each pairing refuses rather than defaulting
 *
 * A pair that never administered its treatment publishes a **null**, and a null is read as "this lever is
 * worth nothing" -- the branch every criterion in this campaign treats as a finding. The rungs are not
 * equally dangerous, and the two shapes are worth separating:
 *
 * - `carry`, `clock` and `resolution` split a switch whose **default is the control**, so a dispatcher who
 *   names the pairing and forgets the switch gets two controls, and the artifact at least records the flag
 *   as off.
 * - `ask` is worse. The control side renders each route's reference block and the feature side renders
 *   `CORTEX_MEMORY_ASK`, which defaults to `route` — the same block. So a bare `pairing=ask` dispatch
 *   produces a zero delta **with an ask named on both sides of the record**, and `§13.291`'s adoption
 *   (93.50% against 91.70%) would be re-read as evidence that the instruction block does not matter.
 *   `units`, `reader`, `superseded` and `extraction` are that shape rather than the first: each one's
 *   control is a **named state** (`turn`, off, `off`, `none`) that the dispatcher can leave in place while
 *   naming the pairing, so the record claims a treatment both sides did not take.
 *
 * ## Why the messages name the variable and the value
 *
 * Each one is read by a person looking at a failed dispatch, at the moment they can still fix the inputs.
 * A message that said "incoherent pairing" would be a message that costs a second dispatch to interpret.
 */
export function pairingViolation(pairing: ArmPairing, treatment: PairingTreatment): string | null {
  switch (pairing) {
    case 'carry':
      if (treatment.carry) return null;
      return (
        'CORTEX_MEMORY_AB=carry pairs the cognitive system against itself with `semanticCarry` off, so the ' +
        'feature side must be the side that carries: set CORTEX_MEMORY_SEMANTIC_CARRY=1. Without it both ' +
        'sides are the control, and the artifact would publish a null result for a comparison that never ' +
        'administered the treatment.'
      );
    case 'clock':
      if (treatment.clock) return null;
      // Not symmetry for its own sake: the boundary clock's criterion (`PREREGISTRATION` §3, `C1`) reads a
      // **paired** movement on `MR`, and a pair with the clock off on both sides produces the null that
      // criterion was written to prevent -- whose branch says "the effect is below the floor or points the
      // other way". A run that never administered the treatment must not be able to land there.
      return (
        'CORTEX_MEMORY_AB=clock pairs the cognitive system against itself with `sessionClock` off, so the ' +
        'feature side must be the side with the clock: set CORTEX_MEMORY_SESSION_CLOCK=on. Without it both ' +
        'sides are the control, and the paired criterion would read zero for a comparison that never ' +
        'administered the treatment.'
      );
    case 'resolution':
      if (treatment.resolution === 'layered') return null;
      // The one `C7` needs: `F1` asks the run to show the mechanism executing (≥90/500 digests changed)
      // before any accuracy number is read, and a pair with `raw` on both sides reads `F1` as zero -- after
      // which the consequence table's first row blames the implementation for what was a dispatch error.
      return (
        'CORTEX_MEMORY_AB=resolution pairs the cognitive system against itself with `resolution` at its ' +
        'registered `raw`, so the feature side must be the side that layers: set ' +
        'CORTEX_MEMORY_RESOLUTION=layered. Without it both sides render whole turns, F1 reads zero, and ' +
        "C7's consequence table would blame the implementation for a dispatch error."
      );
    case 'ask':
      if (treatment.ask !== 'route') return null;
      return (
        'CORTEX_MEMORY_AB=ask pairs the cognitive system against itself with each route’s reference block on ' +
        'the control side, so the feature side must name a block: set CORTEX_MEMORY_ASK to one of the ' +
        'instruction blocks the arm knows (`verbatim`, `verbatim-acts`, `verbatim-clock`, `verbatim-scope`). ' +
        'Without it both sides render the reference block, the delta is zero by construction, and the ' +
        'artifact would publish a null for a comparison that never administered an instruction.'
      );
    case 'units':
      if (treatment.units !== UNIT_PAIRING_CONTROL) return null;
      // The `ask` rung's shape, one layer down: the control is a **named** unit rather than an absent key,
      // so a dispatcher who says `pairing=units` and leaves the variable at its registered `turn` gets the
      // same unit on both sides. The delta would then be exactly zero, the artifact would record a unit on
      // both lines, and `PREREG-TURN-FILL.md` §3's `P1` ("the mechanism fires", read as `promptChars` rising
      // on the 215 named questions) would fail for a reason that has nothing to do with the mechanism.
      return (
        'CORTEX_MEMORY_AB=units pairs the cognitive system against itself with the registered `turn` evidence ' +
        'unit on the control side, so the feature side must name a different one: set ' +
        'CORTEX_MEMORY_RELEVANCE_UNITS to `turn-fill`, `session`, `session-fill`, `anchor-window` or ' +
        '`session-text`. Without it both sides select by `turn`, every prompt is byte-identical, and the ' +
        'artifact would publish a null -- and a zero with a unit named on both sides is the sentence ' +
        '`PREREG-TURN-FILL.md` §5.1 exists to prevent.'
      );
    case 'reader':
      if (treatment.reader) return null;
      // The `units` rung's shape for a key whose control is an **absence**: `CORTEX_MEMORY_READER_SEARCH`
      // defaults to `0`, so a dispatcher who names the pairing and forgets the switch gets two first passes.
      // The delta would then be exactly zero with `readerSearch` recorded as a configuration the run carried,
      // and `PREREGISTRATION-MULTI-STEP.md` §4's bar 1 (+3 `MR` questions) would fail for a reason that has
      // nothing to do with the second look -- after which §4.1's stop rule closes the axis at its price.
      return (
        'CORTEX_MEMORY_AB=reader pairs the cognitive system against itself with the second look off, so the ' +
        'feature side must be the side that looks twice: set CORTEX_MEMORY_READER_SEARCH=1. Without it both ' +
        'sides are the first pass, the delta is zero by construction, and the artifact would publish a null ' +
        '-- and §4.1 of the registration closes the axis on that null at its price.'
      );
    case 'superseded':
      if (treatment.superseded !== 'off') return null;
      // The `reader` rung's shape: the control side is the **default**, so a dispatcher who names the
      // pairing and leaves `CORTEX_MEMORY_SUPERSEDED` at `off` gets two controls and a delta of exactly
      // zero. `I6`'s criterion (`PREREGISTRATION-CORTEX-MEMORY-ARM.md` §18) is a **paired** movement of at
      // least four questions across the `KU` stale twins; a zero produced by a dispatch that administered
      // nothing would be read as that criterion failing, and the register would retire the one product
      // mechanism it ever scored.
      return (
        'CORTEX_MEMORY_AB=superseded pairs the cognitive system against itself with the inline superseded ' +
        'rendering off, so the feature side must be the side that renders it: set CORTEX_MEMORY_SUPERSEDED ' +
        'to `mark` or `collapse`. Without it both sides render every turn byte-identically, the delta is ' +
        'zero by construction, and the artifact would publish a null -- and §18 would retire `I6` on that ' +
        'null at four times its price.'
      );
    case 'width':
      if (
        treatment.maxTurnChars !== undefined &&
        treatment.maxTurnChars !== WIDTH_PAIRING_CONTROL
      ) {
        return null;
      }
      // The `units` rung's shape for a key whose control is the registered value: a dispatcher who names
      // the pairing and leaves `CORTEX_MEMORY_MAX_TURN_CHARS` at `400` (or unset, which the product
      // resolves to the same cap on the two capped routes) gets two controls and a delta of exactly zero.
      // `PREREGISTRATION-TURN-WIDTH.md` §3's bar (`MR` at least +4) would then fail for a reason that has
      // nothing to do with the width, and §5.1 would close the axis on that null.
      return (
        'CORTEX_MEMORY_AB=width pairs the cognitive system against itself with the registered ' +
        '400-character per-turn cap on the control side, so the feature side must name a different cap: ' +
        'set CORTEX_MEMORY_MAX_TURN_CHARS=600. Without it both sides render every capped turn at 400 ' +
        '(or at the product default, which is the same cap), the delta is zero by construction, and the ' +
        'artifact would publish a null for a comparison that never administered a wider turn.'
      );
    case 'review':
      if (treatment.reviewPass === 'supersede') return null;
      return (
        'CORTEX_MEMORY_AB=review pairs the cognitive system against itself with the shipped `bare` pass ' +
        'on the control side, so the feature side must be the side that supersedes: set ' +
        'CORTEX_MEMORY_REVIEW_PASS=supersede. Without it both sides run the control pass, the delta is ' +
        'zero by construction, and the artifact would publish a null for a comparison that never ' +
        'administered the supersession pass.'
      );
    case 'reference':
      // The registered pair compares two systems, so there is no one key to require: `buildBaseline` and
      // `buildCortex` are different constructions rather than one construction with a flag between them.
      return null;
    case 'extraction':
      if (treatment.extraction) return null;
      // The `reader` rung's shape: the control is an absence, so a dispatcher who names the pairing and
      // forgets the switch gets two runs that print identical turns.
      return (
        'CORTEX_MEMORY_AB=extraction pairs the cognitive system against itself printing atoms instead of ' +
        'turns, so the feature side must be the side that extracts: set CORTEX_MEMORY_EXTRACTION=atoms. ' +
        'Without it both sides print the same turns, the delta is zero by construction, and §2 bar 2 of ' +
        'PREREGISTRATION-EXTRACTION.md -- a bill at most 0.85x the control -- would be reported as satisfied ' +
        'by a dispatch that never administered the treatment, which its §4 then reads as "extraction does ' +
        'not make the prompt cheaper".'
      );
  }
}
