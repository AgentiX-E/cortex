# Where the `MR` failures are, on the whole population

**Status:** read. Three archived artifacts (`47740312256` · `47746919575` · `45760081761`), no model
call spent producing this document. Every number below is recomputable from those files with
`tools/evidence-completeness.py`, `tools/paired-delta-census.mjs` and the census block each artifact
carries.

## 0. One paragraph

`§236.133` closed a dispatch with the sentence *"MR 的约束不是装多少也不是排多好，而是 cortex 在 MR 上做的
取舍本身在伤害它"*, read off a **two-question** gap against the reference pipeline. Three things are wrong
with that sentence and only the first is arithmetic. The gap is **not significant**: the paired
discordant split on the `MR` population is 13–9, exact McNemar **p = 0.52**, and the control's own `MR`
reading moves between **101 and 104** across dispatches while cortex's moves between **99 and 105**. The
population decomposition says the opposite of "selection harms it": on 121 questions the retrieval
offers **every** annotated gold turn (**0** records with `pool < total`), and **17 of the 21** failures
have **all** of the eligible gold delivered. And the arm that sentence was measured on is **not the arm
the product ships**: `resolution: layered` reads `MR` **105/121 = 86.78%**, which is above both reference
readings on record. What is left on `MR` is the reader, and the sentence that said otherwise has been
retracted.

## 1. The pair, and why a two-question gap cannot carry a mechanism

| dispatch | arm | `MR` | note |
| --- | --- | ---: | --- |
| `47740312256` | `raw`, `flat`, `deepseek-chat`, thinking on `MR`+`TR`, 4 reps | **100/121 = 82.64%** | `MR`-only dispatch, 121 questions |
| `47746919575` | `raw`, `idf`, same reader, 4 reps | **99/121 = 81.82%** | the 500-question dispatch of `§236.133` |
| `45760081761` | **`layered`** (the shipped arm), 2 reps | **105/121 = 86.78%** | product arm, whole 500 |

Reference pipeline on the same population: **104/121 = 85.95%** (`47740312256`) and **101/121 = 83.47%**
(`47746919575`). So the control alone spans three questions across two dispatches, and the whole
quantity under discussion is two.

The paired reading on the cleanest artifact — the `MR`-only dispatch, four repetitions, one reader,
one judge:

```
discordant:  baseline-correct/feature-wrong 13   baseline-wrong/feature-correct 9
exact McNemar (two-sided):                   0.5235
```

`p = 0.52` on 22 discordant questions is a coin flip. `§236.130` re-attributed five earlier negative
readings to *"the target was smaller than the floor"*; the same arithmetic applied to a **positive**
reading is what this section is. A two-question deficit is not a finding in either direction, and the
dispatch that produced it was not wrong — the sentence written on top of it was.

## 2. The population, and what it says the failures are

`tools/evidence-completeness.py` splits a capability's records by whether the reader received every
gold turn the dataset named. On `47740312256`:

| population | n | accuracy | what a repair of it would have to be |
| --- | --: | --: | --- |
| `full` — every eligible gold turn delivered | 105 | **83.8%** | a reasoning repair; the evidence was in hand |
| `partial` — at least one gold turn not delivered | 16 | **75.0%** | a window or retrieval repair |

**17 of the 21 wrong answers sit in `full`.** The window-repair headroom — `(83.8% − 75.0%) × 16` — is
**+1.4 questions**, and it is an assumption, not a measurement: it is what closing the partial gap
would be worth *if* partial could be lifted to full.

The retrieval half is not a matter of degree:

```
0 partial questions also had a gold turn the retrieval never offered (`pool < total`)
```

On 121 of 121 questions the ranking surfaced every annotated gold turn. **Retrieval is not a
constraint on `MR` at all**, and neither is the ranking width: `relevanceTopK` was `256` and the pool
never bound.

That closes the family `§236.127`–`§236.133` was circling — room, ranking depth, window width, density —
on the whole population rather than on the 19 numeric questions `§236.130` had classified. The ceiling
is 1.4 questions; the floor at this resolution is 12. **A mechanism aimed at selection cannot certify
here.**

## 3. The denominator the tool was not printing

`full` is measured against `goldOverlap.total`, which is the gold the **role policy** admitted, not the
turn count the dataset carries. On this arm the two differ on **every** `MR` question:

| field | count |
| --- | --: |
| `goldOverlap.totalAll` — every turn of the answer sessions | 3,663 |
| `goldOverlap.total` — the turn per answer session the policy kept | 1,832 |
| outside the denominator | **1,831** |
| records where `totalAll > total` | **121 of 121** |

**The first draft of this subsection read that as "the policy hid half of the annotation", and that
reading is wrong.** `goldTurnsOf` (`longmemeval-loader.ts`) builds the annotation from
`answer_session_ids` and pushes **every turn** of each named session, so `totalAll` counts two turns
per answer session and `total` counts one. The 1,831 turns outside the denominator belong to sessions
the policy **admitted**; no gold session is lost, and `total` is the number of gold sessions.

The ratio is what settles it, and it is a property of the artifact rather than of the loader: on the
shipped 500-question artifact `totalAll` is **exactly twice** `total` on **245 of 248** records, and
the three that are not are one turn short of double (53 against 27, 59 against 30, 19 against 10 —
one session with three turns). A filter that dropped sessions could not produce that ratio.

`evidenceRoles: user` is still the reason the two numbers differ, and it is **not** a defect: `§13.84`
adopted it on a measured `MR +7` / `TR +5` (`39298662801`). What it costs is narrower than "half the
gold": the assistant's half of each answer session is not delivered, so a fact the assistant states and
the user never does is unreachable on these questions. What it does **not** cost is gold sessions.

The tool now prints both totals and the ratio:

```
  The dataset's `goldTurns` is every turn of the answer sessions, both roles
  (`goldTurnsOf` in `longmemeval-loader.ts`), so a turn outside this denominator
  belongs to an answer session the policy ADMITTED -- it is not an additional gold
  session. On 245 of 248 record(s) the ratio is exactly 2 (`totalAll` is
  twice `total`; 3 is not), which is that distinction in the
  arithmetic: no gold session is lost, `total` is the number of gold sessions
  (3447 here, MR 1831, TR 1613). `full` is a statement about those sessions, not
  about the turn count.
```

Six assertions in `tools/__tests__/test_evidence_completeness.py`, three reverse mutations each breaking
a different one (the ratio rule relaxed from `==` to `>=`: 1 failed; the ratio rule widened to any
`totalAll > total`: 1 failed; the same-session sentence removed: 1 failed), 114 statements at **100%**
statement coverage. The third mutation is why the fixture carries a record at ratio 3: without it
`==` and `>=` are the same rule, and the sentence printed for a three-turn session would be one the
arithmetic does not support.

## 4. The arm that was diagnosed is not the arm that ships

| arm | `resolution` | `MR` | prompt tokens / question |
| --- | --- | --: | --: |
| registered control | `raw` | 99–100 / 121 | 13,019 |
| **shipped** (`45760081761`) | **`layered`** | **105 / 121** | **7,346** |

The shipped arm reads **five to six questions better on `MR`** than every artifact the last four
iterations were diagnosed on, and it spends **45% fewer** prompt tokens per question doing it. So:

- the deficit `§236.133` reported does not exist in the product arm — it reads above both reference
  readings on record (101 and 104);
- the reads that produced the deficit were taken on `raw`, which is the *control* configuration;
- and the cost comparison that accompanies every competitor row in `SOTA-LANDSCAPE.md` must use 7,346,
  not the 13,019–15,912 the `raw` artifacts carry.

This is the `eval → product` gap requirement in its precise form: not a missing mechanism, but a
**reading taken on the control arm and then written as the product's position**. `tools/arm-adoptions.json`
has shipped `resolution: layered` since `45543010618`, and `DEFAULT_RESOLUTION` is `raw` on purpose —
a dispatch that names nothing administered the rendering every archived number was produced under, and
its artifact says so truthfully. The sentence in `§236.133` is the second time this cost a conclusion
(`45636994046` charged an ask with a rendering worth `+7` `MR` questions and read `−4.96`), and the
guard is the one `§201.9` already states — *read the acceptance row, not the prose*.

## 5. What remains on `MR`, and what it is worth

The 21 wrong answers of the `raw` `MR` dispatch, read one by one, are the shape `§236.130` named: **19
are numeric**, and the four that are not are two prose refusals and one bare decline with the evidence
delivered (`12/12`, `12/12`, `11/11` gold carried).

So the honest ceiling on this capability is *"the reader must do arithmetic over evidence it already
has"*, and the two families that tried to help it are both closed by measurement: `tally` (−9.5),
`spec` (−7.8), `audit` (−6.10), `item-ids` (−2), `selfConsistency` (86.2 on `MR`). A third attempt at
the same layer would be the fourth dispatch of a closed family.

The one thing the population does **not** price is the room. On 119 of 121 questions the arm offered
more evidence than it delivered — median **54,436** characters offered against **45,858** delivered —
yet only **4** of the 21 failures lose an annotated gold turn to that cut. The annotation sees the
loss; the window carries it. Both statements are true and a plan can be written against either, which
is why `tools/room-census.mjs` and this tool have to be read side by side rather than one instead of
the other.

## 6. The three sentences that change

| # | on the record | what the artifacts say |
| --- | --- | --- |
| 1 | `MR` trails the reference pipeline by 1.65 points and cortex's own selection is the cause | the gap is **13–9 discordant, p = 0.52**; the control spans 101–104 and cortex 99–105 across dispatches |
| 2 | the constraint on `MR` is what cortex chooses to put in the room | **0 of 121** questions lose an annotated gold turn to retrieval; **17 of 21** failures have every eligible gold turn delivered; window-repair headroom **+1.4** |
| 3 | cortex's position on `MR` is 99–100 / 121 | the shipped arm (`layered`) reads **105/121 = 86.78%** at **7,346** prompt tokens per question — above both reference readings on record |
