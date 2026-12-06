# The evidence block now says where it came from

**Subject:** `cortex-memory`, the four `chooseEvidence` selections and the one of them that is not a
retrieval.
**Change:** `PromptOptions.arrivalNote`, `CortexMemoryOptions.arrivalNote`, `AssembleOptions.arrivalNote`,
and one sentence in the block, printed exactly when no relevance signal ordered the turns.
**Cost of reading this:** zero dispatches, zero LLM calls, zero API keys. Every number below is read out of
an artifact that has already been paid for.

---

## 1. The defect

`chooseEvidence` has four selections. Three of them spend the room on a ranked order. The fourth is the
first branch, and it does this:

```ts
if (plan.relevanceFor === undefined) {
  return { evidence: truncateCodePointSafe(plan.render(plan.turns), room), carried: null };
}
```

The room is spent on a **prefix of the arrival order**. The block the model then reads is a numbered list of
turns under an instruction that says to answer from them, and nothing in the prompt distinguishes it from a
block whose turns were chosen because they were relevant.

The two are different claims about the world. A reader that treats an arbitrary 45,000-character slice of a
conversation as "the evidence for this question" will answer with whatever is in the slice, and the run has
no way to tell that apart from a retrieval that failed.

## 2. The state is not hypothetical, and the artifact already counted it

`SearchCensus.pool` was added for exactly this question -- "did the index score nothing, or score turns
nobody delivered" -- and `windowComposition` is the question-level projection of it. Run `46416614554`
(the registered 121-question multi-session arm, **82.64%**) reads:

| `windowComposition` | questions |
| --- | --- |
| `offered == turns` (every turn scored, room decided delivery) | **120** |
| `offered == 0` (nothing scored, room filled from arrival order) | **1** |

The one question is `46a3abf7` -- *"How many tanks do I currently have, including the one I set up for my
friend's kid?"*, gold `3`. It received **67,652 characters** of arrival-ordered evidence in a **45,885
character** prompt, `unscoredChars: 56,883`, and its recorded answer is **empty**. It is wrong.

So the state is reachable in the shipped configuration, it lands on the window this campaign is about, and
the single question in it is a failure whose shape is "the model was handed a third of a conversation and
told nothing about why".

## 3. What the second reading says, and what it rules out

The same artifact answers a question the last two rounds kept re-deriving: **is the room the constraint, or
is the retrieval?**

| quantity | reading |
| --- | --- |
| questions whose evidence exceeded their prompt | **121 / 121** |
| share of rendered evidence that never reached the prompt | median **31.8%**, mean 32.4%, max 55.5% |
| same, split by outcome | correct (n=100) **31.7%**, wrong (n=21) **34.6%** |

Every question loses about a third of its evidence, and the wrong ones lose 2.9 points more. That direction
is consistent with truncation doing damage; the **magnitude** is the finding, because it is nearly the same
on both sides. A mechanism that is present in 121 of 121 questions and differs by 2.9 points between
outcomes is a **constant**, not the differentiator.

This is the same conclusion §13.34 reached from the other end, twice: `session` and `session-fill` both
re-allocated the room and both lost (`+1` and `−3` across the other four capabilities), because the turns
that are dropped are the low-relevance ones. A prefix of a relevance order is not the same defect as a
prefix of an arrival order, and the campaign has now priced both.

**What this rules out, for the record:** a coverage-first selection. The gold items are not outside the
prompt because nothing looked for them -- 120 of 121 questions scored every turn they had. They are outside
it because the room is 45,885 characters and the corpus is 1.5 times that.

## 4. The change

One sentence, one condition, three assembly sites, one place that decides the default.

```
The transcript below is in the order it arrived, cut to fit the room. No relevance signal ordered it.
```

- **Condition:** `plan.relevanceFor === undefined`. That is not a proxy -- it is the same test
  `chooseEvidence` branches on, so the sentence is printed exactly on the branch that spends the room on
  arrival order and is structurally unable to appear on the other three.
- **Placement:** inside `EVIDENCE:`, above the turns. A statement about a block is read before the block.
- **Budget:** the sentence is charged to the evidence's room, not reserved above it. If buying it leaves no
  turn at all, it is released and the selection is redone -- the mirror of the early return that already
  drops the session note when the evidence cannot survive it.
- **Default:** off in the builders, on in `CortexMemory#promptOptions`. The builders are what every archived
  artifact ran through; their default has to be the identity or a reading becomes a reading of a different
  arm. The product's default is decided in the one method all six routes read, so "the product says where
  its evidence came from" is a property of the composition rather than of a call site.

`arrivalClause` returns the sentence **with** its separator, because three sites join sections three ways
(`'\n'`, `assembleSections`, `'\n\n'`) and a gap that differs by one newline is a prompt difference no
reading could attribute. This is §13.13's defect -- the instruction block assembled two ways -- arriving on
a sentence instead.

## 5. Blast radius, stated as bytes

| configuration | prompts whose bytes change |
| --- | --- |
| registered arm (`relevanceSignal: self-index`, `relevanceUnits: turn`) | **1 of 121** (`46a3abf7`), **0 of the 500** |
| `minimal` profile (defined by having no ranking) | every question |
| builder called directly with no `relevanceFor` | none -- default is off |
| any caller naming `arrivalNote: false` | none, separator included |

The publication claim is unchanged: **91.25% was measured on prompts that did not carry the sentence**, and
`46a3abf7`'s own contribution to that reading was a loss. The next 121-question run is the one that can say
whether the sentence turns that question around.

## 6. Verification

Eight assertions in `packages/cortex-memory/src/__tests__/arrival-note.test.ts`:

1. printed when no signal ordered the turns, and **above** the evidence;
2. printed on the session route, which is the route `46a3abf7` was on;
3. **not** printed when a signal exists -- including a constant signal, because a flat score is still a
   ranked selection and the sentence would be false there;
4. not printed when the room bought no evidence;
5. released rather than displacing the only turn that fits;
6. `arrivalNote: false` restores the previous bytes and leaves `evidenceChars` untouched;
7. printed exactly once;
8. reachable through `assembleMemory` on the `minimal` profile, and suppressible through the same entry.

Package suite: **2,050 passing, 152 files**. Four files that construct `CortexMemory` and measure a
different mechanism were given `arrivalNote: false` explicitly, so each keeps one variable -- a test that
grows a second one is a test whose failure cannot be attributed.

Three reverse mutations, all killed:

| Mutation | Result |
| --- | --- |
| Invert the signal test in `arrivalClause` | **KILLED** -- 3 assertions |
| Delete the release branch (claim wins over the last turn) | **KILLED** -- 1 assertion |
| Ignore the switch (always print) | **KILLED** -- 2 assertions |

## 7. What this does not do

It does not change an answer. It removes a prompt that made a claim by omission, on the one question in the
registered arm where the claim was false. The question it leaves open is the one §236.124 already named: the
`enumerated` sixteen, where the gold was in the window and the count still came out wrong.

## 8. The gate that caught the documentation, and why that is the useful part

`pnpm check` failed the first time on `manual:check`, not on a test:

```
docs/USER-MANUAL.md:564: CortexMemoryOptions.arrivalNote is declared in the type and not documented
docs/USER-MANUAL.md:1016: AssembleOptions.arrivalNote is declared in the type and not documented
documented but demonstrated by no example: CortexMemoryOptions.arrivalNote, AssembleOptions.arrivalNote
```

The tool compares each `<!-- contract-table: -->` block against the option type **in both directions**, then
requires every row to appear inside a compiling `ts` fence. An option that exists and is not documented, or is
documented and demonstrated by nothing, is a red build.

That is requirement ⑯ answered by construction rather than by discipline: the product-side behaviour could not
ship without an example a reader can run. §6.16 of the manual is the section it produced, and the fence is
self-contained -- an `LLM` stub, a two-session corpus, both constructions -- so it compiles on its own rather
than as a continuation of the page.

The first attempt at that fence was not self-contained: it referenced an `llm` and a `SESSIONS` defined in
§6's opening example. `manual:check` writes **each fence to its own file** and type-checks it there, so a fence
that reads as a continuation of the page fails with "cannot find name". Worth recording because the mistake is
invisible in a Markdown preview and obvious to the compiler.

