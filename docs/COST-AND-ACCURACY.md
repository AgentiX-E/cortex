# What a run costs, and where the remaining accuracy is

Two questions that were being answered separately and were in fact one: **how much does a pass
spend**, and **what is left to fix**. The first is now an instrument on the dispatch path
(`tools/spend-projection.mjs`, gated by `--budget`); the second is a reading of the archived
artifacts that changes what the next run should be.

## 1. The answer in three sentences

**One full pass of the cortex-memory A/B costs 14.26 CNY** -- 500 questions, 4 repetitions, 27.23M
prompt and 2.29M completion tokens on artifact `42467`, priced at the provider's published
2026-11-09 rates. **The same measurement on 200 questions at 2 repetitions costs 2.85 CNY**, which
is 20% of it and is enough to answer whether a change moved the arm. **Nothing on the dispatch path
said either number**, so the two dispatches looked identical at the moment of choosing, and the
archive is seven full passes deep in one day.

## 2. Where the money goes, by line

`42467`, feature arm, priced with `tools/spend-projection.mjs`:

| line | tokens | CNY | share |
| --- | --- | --- | --- |
| input, cache hit | 26.15M | 5.23 | 36.7% |
| input, cache miss | 1.08M | 2.16 | 15.1% |
| output | 2.29M | 6.87 | 48.2% |
| **total** | | **14.26** | |

Two readings in that table are not obvious and both change what an optimisation should be.

**The cache already absorbed the input line.** 96.0% of the prompt tokens are prefix-cache hits,
priced at 0.2 CNY/M against 2 CNY/M. Priced as if it were all uncached the same run is **61.34 CNY**, so
the design that puts the stable block first is worth **47.08 CNY a pass** and is already in place. What is
left on that line is 27.23M tokens at an average of 0.27 CNY/M, which is close to the floor.

**The output line is the largest one, and it is not the answers.** Feature completion is 1,071
tokens per call, while the median delivered answer is **18 characters** and the sum of all 500 raw
outputs is 145K characters -- about 36K tokens, or 1.6% of what was billed. The rest is reasoning:
`DEEPSEEK_THINKING` is `multi-session+temporal`, and those are the two routes where the answer is a
count over evidence that is spread across sessions.

## 3. What that means for optimisation, in the order the money is

| lever | effect | verdict |
| --- | --- | --- |
| fewer questions (500 -> 200) | -60% on the question axis, and the sampler keeps every capability | **adopt for screening** |
| fewer repetitions (4 -> 2) | -50% on the repetition axis; McNemar still pairs | **adopt for screening** |
| narrow the thinking reach | **-5.8 CNY of a 12.78 pass (-45%)**: the completion line 2.22M -> 0.29M at the full pass's own token count | **measured, §8-§9**: two draws, accuracy flat at 180.5/200 against 181. The 200-question sample reads -53% on the feature side and must not be scaled: its share of `MR`/`TR` is 28.5% against the file's 49.6% |
| shrink the delivered context | -2.4 CNY at most | **reject** |
| judge verdict cache | -0.15 CNY | not worth the change |

The two rejected rows are the interesting ones.

**Shrinking the context is refused because the input line is already cheap.** Halving the delivered
window from 48,460 to 24,000 characters would save about 2.4 CNY on a 14.26 CNY run, and the room
experiment recorded in `PREREGISTRATION-CORTEX-MEMORY-ARM.md` measured the price on the other side:
at that window `MR` loses 6.61 points and `TR` loses 4.72,
while `IE`, `KU` and `ABS` fall by less than 1.4. Two and a half CNY against eight points of the
capability the arm is losing on is not a trade.

**Narrowing the thinking reach is the one lever that could be worth 40%, and it is refused as a
projection.** The reasoning tokens are a property of the questions asked, not of the reach that
enabled them, so a tool that scaled completion by the reach would understate a thinking run and
overstate the saving from disabling it. `project()` therefore returns `thinkingReachChanged` and a
**lower bound**, and the answer for the reach is a measurement: a screening run at the narrower
reach, paired against the shipped one.

## 4. Where the remaining accuracy is, and where it is not

The category table says the arm is 3.65 points behind the vendor's published figure, and that the
gap sits in two rows: `KU` 88.89% against 97.2 (-8.33) and `MR` 83.47% against 92.6 (-9.13). Every
other row is at or above parity, `ABS` by +6.7.

The question a repair depends on is **whether the evidence was there**. `goldOverlap` answers it per
question, and on `42467` the answer is that **no wrong answer on any capability had its gold
entirely absent from the delivered window**:

| capability | n | accuracy | wrong | gold absent | gold partial | gold fully carried |
| --- | --- | --- | --- | --- | --- | --- |
| IE | 150 | 94.0% | 9 | 0 | 5 | 4 |
| MR | 121 | 82.6% | 21 | 0 | 10 | 11 |
| TR | 127 | 93.7% | 8 | 0 | 4 | 4 |
| KU | 72 | 88.9% | 8 | 0 | 7 | 1 |
| ABS | 30 | 100.0% | 0 | 0 | 0 | 0 |

Reproduce with the artifact and the `goldOverlap` field:

```sh
python3 - <<'PY'
import json, collections
d = json.load(open('benchmark-cortex-memory-ablation-report.json'))
stat = collections.defaultdict(collections.Counter)
for x in d['questions']:
    o, s = x.get('goldOverlap'), stat[x['capability']]
    if o is None: continue
    carried, total = o['carried'], o['total']
    if x['correct']: s['correct'] += 1; continue
    s['wrong'] += 1
    s['absent'] += carried == 0
    s['full'] += total > 0 and carried / total >= 0.99
    s['partial'] += 0 < carried and not (total > 0 and carried / total >= 0.99)
for cap, s in stat.items():
    print(cap, s['correct'] + s['wrong'], f"{s['correct']/(s['correct']+s['wrong']):.1%}", dict(s))
PY
```

**This closes the retrieval line of enquiry for the current failures.** A chunker, a reranker or a
wider window can only convert questions whose gold is outside the window, and there are none. The
11 `MR` questions whose gold is fully carried and which are still wrong are counting failures over
evidence the reader was given, and nothing upstream of the prompt can repair them.

## 5. The two candidate repairs, read off the failures

### `KU`: the same attribute at several dates, and the reader takes the earlier one

Five of the eight `KU` failures are one shape -- a value stated in one session and changed in a
later one, where the arm answers the earlier value:

| question | gold | arm |
| --- | --- | --- |
| What day do I take a cocktail-making class? | Friday | Thursday |
| Where did I go on my most recent family trip? | Paris | Hawaii |
| How many eggs do we have stocked up? | 20 | 30 dozen |
| What time do I usually go to the gym? | 6:00 pm | 7:00 pm on Mondays, Wednesdays, and Fridays |
| How many Instagram followers do I have now? | 1300 | 1250 |

The `knowledge-update` block already states the rule (`Use the evidence with the latest date ...`),
and the dates are in the text -- every delivered turn opens with `[2023/06/16 (Fri) 13:26]`. What is
missing is not the instruction and not the date: it is that retrieval orders by relevance, so the
later statement can sit **behind** the earlier one, and a reader that reads the block in delivery
order hits the stale value first. 7 of the 8 carry part of their gold and 1 carries all of it, so
none of them is a miss.

The registered candidate is therefore a **date-ordered delivery on the `knowledge-update` route
alone**, with the same multisets: the turns are a permutation, nothing is added and nothing is
dropped, which is the property that makes a movement attributable to order. That is the same
mechanism `turn-clock.ts` already implements for the temporal window, so the change is a route
reach and not a new parser.

### `MR`: counting over a list the reader composes and cannot audit

The 21 `MR` failures are 20 counting answers, most of them one member out:

| question | gold | arm |
| --- | --- | --- |
| How many projects have I led or am currently leading? | 2 | 1 |
| How many different doctors did I visit? | 3 | 2 |
| How many weddings have I attended this year? | 3 | 5 |
| How many times did I bake something in the past two weeks? | 4 | 5 |
| How much money did I raise for charity in total? | $3,750 | $8,750 |

Six instruction variants have been measured on this population (`enumerated`, `sweep`,
`aggregation`, `silent`, `operands`, `candidates`) and none moved it past 88, which is why the
registered next step is not a seventh wording. The vendor's difference is structural: its prompt
carries `[thing N]` groups, so each counted item has a stable identifier the reader can audit
against, and the count is of identifiers rather than of recollections. `tools/mr-failure-census.mjs`
already partitions these failures into `decline` / `off-by-one` / `aggregation`, and the
`off-by-one` class is the one a stable identifier is supposed to repair.

## 6. The budget ladder

Recorded so a dispatch is a choice and not a habit:

| configuration | questions x runs | projection | what it answers |
| --- | --- | --- | --- |
| smoke | 60 x 1 | 0.43 CNY | does the code run at all |
| screening | 200 x 2 | **2.85 CNY** | did this change move the arm |
| half | 500 x 2 | 7.13 CNY | the same, without the small-sample band |
| full | 500 x 4 | **14.26 CNY** | the pre-registered point estimate |

`--budget` defaults to 3.00 CNY, which is the screening row. A full pass is one flag away and is
now a decision someone types rather than the value the table happens to carry.

## 7. What this round did not do

- **Did not narrow the thinking reach.** It is the largest single line and the saving is plausible;
  it is also unmeasured, and a projection that priced it would be the estimate this document is
  arguing against. It is the first screening run after the two repairs below.
- **Did not change `limit`'s default.** `INPUTS` is the adopted configuration and
  `test_preregistration_config.py` compares it against §10.3; the screening size is a dispatch flag
  (`--screening`) rather than a quiet change to the registered table.
- **Did not add a judge verdict cache.** It is 0.15 CNY of a 14.26 CNY run -- 1% -- and a disk cache
  buys a correctness question about staleness for a saving that does not show up in the total.
- **Did not touch retrieval.** §4 measures that no current failure has its gold outside the window,
  so a retrieval change would be aimed at a population that does not exist on this artifact.

## 8. The reasoning line: what the literature says before we measure it

§3 lists "narrow the thinking reach" as `up to -6 CNY (-42%)` and refuses to project it. That refusal is
correct and it leaves the largest line in the bill unmeasured, so this section records what the published
work predicts, **before** the arm is read, and what would count as a surprise.

| source | intervention | finding |
| --- | --- | --- |
| TALE (ACL 2025 Findings) | model-estimated token budget | 67% fewer output tokens, <3 points lost; a budget set too tight is **ignored** and the trace grows again |
| Chain of Draft | each step ≤ 5 words | commonsense/symbolic unchanged, **arithmetic −4 points for −80% output** |
| NoWait (EMNLP 2025) | suppress reflection tokens | 27–51% shorter, negligible on RL-trained models, **>12 points on distilled ones** |
| Price of Thinking (arXiv 2608.16956) | `high` effort explicit vs omitted | **+$0.0103/call** for **+0.0133 accuracy, CI [−0.0267, +0.0467]** |

Read together they say the price of trimming is **task-shaped, not model-shaped**: symbolic and commonsense
work survives it, arithmetic pays for it, and an explicit effort term on a frontier model has been measured
buying no detectable accuracy at a real cost. `T1`'s two routes are on both sides of that line — `MR` counts
items across sessions (the arithmetic-adjacent case), `TR` does arithmetic over turns that already carry
dates (the symbolic case) — so the registered prediction is **`MR` loses more than `TR`**, and a flat `MR`
result is treated as a suspicion about the instrument (did the reach reach the request?) rather than as a
finding.

The measurement itself is `T1` in `PREREGISTRATION-CORTEX-MEMORY-ARM.md` §13.343: the same 200 questions x 2
repetitions at `thinking=disabled`, paired against run `42600727738`'s control, with the bar written in
questions rather than points because −1.0 point on 29 `MR` questions is 0.3 of a question. Its cost is
**≈1.7 CNY** — the reason it goes before the two prompt-side arms, whose screening reads cost 5.70 each: if
the reasoning is worth less than a point, every later arm in this campaign is 45% cheaper to run.

One thing this section will not do is call the saving free before the accuracy side is read. The output line
is 48.2% of the bill and 92.9% of that line is reasoning, so a `T1` that loses 2 questions on 57 thinking
questions is a 45% saving for **1.0 point of the 200** and **3.5 points of the 57** — a trade to be accepted
deliberately, and one that has to be
written down rather than discovered later in a cost report that no longer mentions accuracy.

## 9. The current ledger, and the arm that halves it without moving the token count

§2's table is `42467`, which predates the route budget. The shipped configuration's latest full pass is
`42533236864` (500 x 4, **91.20%**), and its ledger is the one every later comparison should be made against:

| line | tokens | CNY | share |
| --- | ---: | ---: | ---: |
| input, prefix-cache hit (97.8%) | 18.0M | 3.60 | 28.2% |
| input, cache miss | 0.4M | 0.80 | 6.3% |
| **output** | **2.22M** | **6.65** | **52.0%** |
| feature total | | **11.08** | |
| reference arm (the A/B contrast, not the product) | 2.9M | 1.71 | |
| **one full pass** | | **12.78** | |

So the output line is now **more than half** the bill, and `T1` measured what it buys: at `thinking=disabled`
the feature side is **0.944 CNY against 2.021** on the same 200 questions (−53.3%), with accuracy **182/200
against 181/200** on the warm draw and 179 on the cold one — a mean of 180.5 against 181.

**The token count barely moves.** Per question-run the shipped configuration sends 9,201 prompt and 1,071
completion tokens (7,448 since §32 returned `temporal`'s unused room; the comparison below is unaffected,
because both sides of it moved together); the treatment sends 9,201 and 138. That is **−9% on tokens and −53% on money**, because a
completion token costs fifteen times a cached input token (3.00 against 0.20 per million). This is §22.68's
first rule measured on the one arm where it decides: a cost review that reads tokens would rank this change
ninth, and a cost review that reads money ranks it first.

Three points on the curve, two of them now measured on the same 200 questions:

| configuration | full pass (500 x 4) | accuracy on 200 | feature CNY on 200 |
| --- | ---: | ---: | ---: |
| **`multi-session+temporal` (shipped)** | **12.79 CNY / 91.20%** | 90.5% (181) | 2.021 |
| `temporal` only (adopted by §13.345, **reverted by §13.347**) | **10.69 CNY / 90.15%** | 92.0% (184) | 1.180 |
| `disabled` (`T1`, ranked second) | ≈7.0 CNY projected | 91.0% (182), 89.5% on the cold draw | 0.944 |

The middle row is the one to read twice: it is the only row with a **measured** full pass on both axes,
and it measures **−1.05 points for −16% of the bill**, with `MR`'s abstentions at 7 against 1. It was
adopted on a 200-question sample that read +3 questions, and the confirmation run reversed the sign. The
sample's projection of ≈8.36 CNY was right about the completion line (2.22 M -> 0.90 M tokens) and wrong
about the input line, which is where a configuration change pays for its cache re-warm.

The projected row is computed by re-pricing the completion line at the full pass's own token count and
holding the rest fixed, which is the only scaling this section will do: the sample's per-question completion is
985 tokens against the full pass's 1,071, because the sample carries 28.5% of the two thinking routes where the
file carries 49.6%, so multiplying the sample's saving by 2.5 overstates it by about a sixth. **The
`disabled` row has no 500-question reading**, and after §13.347 it is not worth buying: it is dominated by
`temporal` on the sample and `temporal` is dominated by the shipped reach on the full set, so the axis is
closed rather than unexplored.

The middle row exists because the per-capability pattern inverts this section's own prediction: across both
draws `MR` gained 1–2 questions and `KU` 1–1.5 while **`TR` lost 1.5–2 consistently**, so the reasoning looked
worth something on exactly the route the literature said would survive trimming and worth less than nothing on
the two it said would pay. `T2` moved the reach to `temporal`, read +3 questions and −41.6% of the feature side
on the 200-question sample, and was adopted on that — with the `TR` clause of its own bar **unmet** (`TR` read
25.5 against 26). **The full pass then reversed all of it** (§13.347): at 500 questions `temporal` reads 90.15%
against 91.20%, the pair is 10 regressions to 5 conversions on `MR`, and `MR`'s abstentions go 1 -> 7. The
per-capability prediction was right that the two routes behave differently and wrong about which one was paying:
removing `MR`'s reasoning costs six questions, and the sample's +3 was the reader-noise band.

## 10. Buying resolution on one capability instead of the whole file

Every arm so far was read on a mixed 200-question sample, where a capability-level effect is diluted by
construction: a 4-point `MR` effect is **4.8 questions of 121** and **1.2 questions of 200**, and only the first
survives the floor that a byte-identical prompt already produces. The selector costs money in exactly one place
and saves it in another:

| dispatch | questions | scale | projected | a file-scaled reading | at the 3.00 CNY default |
| --- | ---: | ---: | ---: | ---: | --- |
| `capability=MR`, 1 run | 121 | 0.060 | **0.86** | 3.57 | passes either way |
| `capability=MR`, 2 runs | 121 | 0.121 | **1.73** (billed **5.87**) | 7.13 | passes only with `--budget 8` |
| `capability=MR`, 4 runs | 121 | 0.242 | **3.45** | 14.26 | refused either way |
| whole file, 2 runs | 500 | 0.500 | 7.13 | 7.13 | refused |

**The third column is a floor, not an estimate, and the first scoped dispatch proved it by a factor of
3.4**: `capability=MR` x 2 runs was projected at 1.73 CNY and billed **5.87**, because the census scales
by question count while per-question cost is route-scoped — `MR`'s question-run costs **0.0243 CNY**
against the file's **0.0064**, since it is one of the two routes that carry the reasoning. So a scoped
dispatch now **needs a named budget**; `--budget 8` dispatches and `--no-budget` dispatches unpriced. That
is the honest form of the gate: it will not print a confident figure it knows to be low.

The third column is what `tools/spend-projection.mjs` prints when the capability is forwarded; the fourth is what
the same tool prints when it is not. **The gate had to learn the census**: with only `limit` and `runs` in hand it
would have priced `I1` as a 7.13 CNY double pass and refused a 1.73 CNY dispatch, which is the "cheap and
expensive look identical at the moment of choosing" defect one layer up from where it was fixed.

### 10.1 The floor is gone where a bill exists to replace it

That third column was a **floor** and the tool said so, which left the selector's own price unquotable: an
operator who wants the 5.87 CNY run had to *guess* 6. The missing ingredient was not a better model — it was
the invoice, written down in the form the projection can use. `tools/spend-baseline.json` now carries
`capabilityRates.measured.MR`: `billedCny: 5.87`, `billedQuestions: 121`, `billedRuns: 2`, and nothing else.
The rate is `5.87 / (121 x 2)` **computed at read time**, because a file that also stored `0.0243` would be two
numbers that disagree in the fourth decimal and the one a reader checked would not be the one the arithmetic
used.

| dispatch | questions | projected before | priced now | basis |
| --- | ---: | ---: | ---: | --- |
| `capability=MR`, 1 run | 121 | 0.86 | **2.94** | billed (half of the 2-run bill) |
| `capability=MR`, 2 runs | 121 | 1.73 | **5.87** | billed |
| `capability=MR`, 4 runs | 121 | 3.45 | **11.74** | billed, extrapolated in repetitions (marked) |
| whole file, 1 run | 500 | 3.57 | 3.57 | file-scaled, exact |
| whole file, 2 runs | 500 | 7.13 | 7.13 | file-scaled, exact |
| whole file, 4 runs | 500 | 14.26 | 14.26 | billed (`42467`) |
| `capability=TR`, 2 runs | 127 | 1.81 | 1.81 | **still a floor**: no bill for `TR` alone |

Two rules the implementation keeps, both of them about which of the two arithmetics produced a number:

1. **All or nothing on the selection.** `MR,TR` is one billed row and one floored row, so the total is a floor
   and the label says `LOWER BOUND`. A mixed total printed under a measurement's heading is the §13.348 defect
   in the other direction, and the gate keys on that label: it refuses a floor without a stated budget and
   prices a measurement like anything else.
2. **Repetitions are the only extrapolated axis.** Each repetition is its own call, which is the claim the
   file-scaled branch already makes on the only axis that carries no cache-order assumption. Above the billed
   count the line is marked `*`, the same mark `tools/scoped-spend.mjs` prints.

The consequence for a plan is not a discount on the same designs — it is that the cheap designs become
**quotable**, which is what makes ordering them a decision instead of a wager. §194 in `cortex-docs` does the
arithmetic for the queue that was previously priced at 95 CNY: three capability-scoped mechanisms cost
**7.76** between them, and the 4-repetition file confirmation is 3.57 for one more repetition pooled with the
two already archived — not 16, because the first two were already bought.

Two limits on the selector, stated so the numbers above are not read as a general discount:

- **It buys resolution on one capability, not on the arm.** The five-way union is available
  (`capability=MR,TR`), but the census shares are the file's, so a union is exactly as expensive as its parts.
- **`IE` remains the weak reading.** It is 150 of 500 questions and 30% of the file, and a 200-question screening
  gives it 86; the selector does not change that, because the resolution limit is the bucket's own size.

---

## 11. The bill split by capability, which is the table the earlier sections could not print

Sections 1-10 read the run as one line. Every one of them divides the same totals by the same 500, which
is right for a projection and wrong for a decision: the six-route allocation gives `multi-session` 48,460
characters and `temporal` 48,000 where the other four routes get 24,000, so the file is not one product
with one price. `tools/cost-per-capability.mjs` joins the per-capability accuracy to the token ledger and
prints the exchange rate each capability actually gets.

Run `42533236864`, `deepseek-chat`, four repetitions. Reconstructed from the rows: **11.078 CNY** against
the 11.06 the round was recorded at.

| capability |   n | chars/q | share of prompt | tok/q-run | accuracy |  CNY | CNY/correct | x money | tok/correct | x **prompt** |
| ---------- | --: | ------: | --------------: | --------: | -------: | ---: | ----------: | ------: | ----------: | -----------: |
| `IE`       | 150 |  22,981 |           19.4% |     5,965 |   94.17% | 2.86 |      0.0051 |   1.06x |       6,334 |        1.06x |
| `MR`       | 121 |  48,311 |           33.0% |    12,539 |   83.06% | 3.07 |      0.0076 |   1.60x |  **15,097** |    **2.52x** |
| `KU`       |  72 |  23,084 |            9.4% |     5,992 |   87.15% | 1.37 |      0.0055 |   1.15x |       6,875 |        1.15x |
| `TR`       | 127 |  47,841 |           34.3% |    12,417 |   95.08% | 3.21 |      0.0066 |   1.39x |      13,060 |    **2.18x** |
| `ABS`      |  30 |  23,099 |            3.9% |     5,995 |  100.00% | 0.57 |      0.0048 |   1.00x |       5,995 |    **1.00x** |

**`MR` and `TR` are 67.3% of the prompt characters.** `MR` is the second-largest line on the bill and the
worst accuracy in the file, and per correct answer it costs **2.52x** what `ABS` does and **2.38x** what
`IE` does.

Two columns of ratios, and the difference between them is a warning rather than a detail. The prompt
column divides two measurements — delivered characters, and the ledger's own token total — so it is the
one a threshold should be read off. The money column additionally divides a **completion** half that the
artifact records per run and not per question, so the tool apportions it by question-runs and every ratio
is pulled toward 1. `MR` reads 2.52x on prompts and 1.60x on money; the 0.92 gap is the null model, not a
measurement. `COST_BY_CAPABILITY_POLICY.expensiveRatio` therefore grades the **prompt** column.

What this does *not* license is cutting `MR`'s window. `MEASURE-COST-LEVER.md` retraction 12 prices the
clean 48k to 24k pair at **-2.75 MR questions, -2.65 points**, so the reasoning routes' room is
load-bearing at the smaller size. A capability that is both the least accurate and the most expensive is
the one whose *accuracy* is worth buying.

## 12. The projection prices the rendering the dispatch will run

The pre-dispatch projection (`tools/spend-projection.mjs`) scales a billed run by question count and
repetition count. Both axes are exact — one question is one prompt, one repetition is one call — and
neither is the axis that decides the bill when the **rendering** changes.

A rendering is not proportional to the prompt. `layered` prints each question's room by form, which
cuts the common prefix between questions into pieces: on the same 500 questions x 4 passes it spends
35% fewer prompt tokens (8,821 per question per pass against 13,617) and is billed **20% more**
(17.16 CNY against 14.26). The quantity that decides the bill is the *uncached* share, which rose from
1.09M to 4.08M tokens while the total fell, because a cached input token costs 0.2 CNY per million and
an uncached one costs 2.

So `tools/spend-baseline.json` carries one billed shape per rendering (`renderings.shapes`), and the
projection refuses to price a dispatch that does not say which one it runs:

```console
$ node tools/spend-projection.mjs --report tools/spend-baseline.json --limit 500 --runs 4
REFUSED: this baseline bills layered, raw and the projection names none: a figure that does not say
which rendering it prices would scale one rendering's cache mix onto another, ...

$ node tools/spend-projection.mjs --report tools/spend-baseline.json --rendering layered --limit 500 --runs 4
Projected spend for 500 questions x 4 runs (scale 1.000 of the observed run)
  rendering: layered  (bill 48098500569)
  ...
  TOTAL           17.16 CNY   (cache hit 76.9% of input)
```

That console block is the `48098500569` bill, which is what the section is about. The shape was refreshed
to the compact contract afterwards, and the current command prints `51794300574` and `9.99 CNY`; section
20 records the refresh, the balance delta, and why the old shape refused a payable dispatch.

Three properties make that a measurement rather than a second opinion:

1. **`raw` is the file's own bill.** `renderings.shapes.raw` is asserted byte-equal to the top-level
   `llmUsage` by `tools/__tests__/test_spend_rendering.py`, so a refresh that moves one and not the
   other is a red build rather than two numbers a reader has to reconcile.
2. **A billed capability carries its rendering too.** `capabilityRates.measured.MR` records
   `rendering: raw` — the 5.87 CNY invoice is dispatch `42659283427`, which predates the form list's
   adoption — and `measuredScopedCost` answers `null` for a request at another rendering. The floor and
   its `LOWER BOUND` label are the honest answer there, exactly as they are for another model.
3. **Both dispatchers name it.** `dispatch-cortex-memory-ab.py` passes `resolution_switch()`, the value
   it is about to write into the repository variable; `dispatch-semantic-carry.py` derives it from
   `pairing`, with a test that parses the workflow's own `CORTEX_MEMORY_RESOLUTION:` expression and
   fails if the two lists of pairings ever disagree.

The default budget moved with it: 3.00 → **4.00** CNY, because the screening configuration (200
questions x 2 passes) is 3.43 at the registered rendering and 2.85 at the control. A default that
refuses the cheap configuration while the expensive one needs a typed ceiling is the failure that
constant exists to avoid.

## 13. The registration now carries a rendering, and three numbers moved with it

Section 12 priced a dispatch from the shape of the rendering it will run. Section 236.152 took the step
that pricing made inevitable: `tools/arm-config-baseline.json` was re-recorded from `48098500569`, a
dispatch of the registered arm **rendered by form**, so `memoryArmConfig.resolution` is now part of the
record rather than a row in `tools/arm-adoptions.json`. The row was retired rather than deleted
(`retiredBy: 48098500569`), because the evidence that adopted the form list is still the evidence.

Three numbers moved because they are read from files that describe the arm:

| reading | before | after | where |
| --- | ---: | ---: | --- |
| `C1` prompt tokens per question per pass | 7,448 | **7,326** | `evidence/longmemeval/cost.json` |
| `S1` end-to-end accuracy, four repetitions | 91.25% | **93.05%** | `evidence/longmemeval/categories.json#pooled` |
| `S16`'s pair element (`deltaQuestions` vs `S9`) | −1 | **−1** | `evidence/longmemeval/route-room.json` |

The first two are the same dispatch read two ways, and they are *cheaper* and *more accurate* together
because the form list spends fewer prompt tokens and gets more answers right — the same trade the
adoption measured on `45543010618` (+1.8 points, `MR +6.20`, `p = 0.0452`). The third did not move at
all, and that is the part worth keeping: `route-room.json` is the pair that chose the room table, both
of its sides were rendered `raw`, and a pair is only readable while the two sides hold the rendering
fixed. It is now listed in `CONFIGURATION_COUNTERFACTUAL` with `departs: resolution=raw`, and
`arm-reading-ledger.py` refuses to build a new one from a treatment and a control that differ in any
declarative field the row does not name — which is what pairing a `layered` treatment with the `raw`
`S9` would have done, publishing the rendering's nine questions under the room table's name.

`S1` moved its source with it: `route-room.json#overall.accuracy` → `categories.json#pooled.mean`. The
two were the same statistic computed twice — both are the mean of `ablation.featureCorrectByRun` over
the same artifact — and agreed at 0.9125 for as long as both were green. A pair file cannot follow the
registration across a rendering change, and a level should not be a second copy of a number another
file already carries. The attestation list shrank from two files to one, and `S1`'s clauses are now the
four `S2`-`S5` already used, asserted against `S2` rather than copied.

## 14. The fourth instrument: what the account holds

Sections 1–13 price a run, check it against a wall clock, and read what it spent. A dispatch on
2026-12-10 found the one question none of them asked.

`48447192991` was the `idf` arm — 500 questions, four repetitions, dispatched for 17.16 CNY, the
projection printed by `tools/spend-projection.mjs` before it fired. It placed 4,530 calls, spent about
**15.70 CNY**, and died on repetition three of four:

```
402 Payment Required — {"error":{"message":"Insufficient Balance (request_id: …)",
                                  "type":"insufficient_balance_error"}}
```

The artifact it uploaded is a 0.1 MB partial: answers, no verdicts, and therefore **no reading**. Seventy
minutes and the whole budget bought nothing, and nothing in the path was broken. `retry.ts` did the right
thing — it refuses to retry a 402, because a throttle clears and an empty balance does not — and that
refusal is what the run reported when there was nothing left to ask.

### 14.1 Why the existing instruments could not see it

| instrument | the question it answers | why it missed |
| --- | --- | --- |
| `tools/spend-projection.mjs` | what will this cost | it prices the run, not the account |
| `tools/job-budget.py` | will it fit in 360 minutes | time is not money |
| `probe-quota.yml` | can the provider be reached, and what is the balance | it is a **dispatch**, and nobody dispatches a probe before spending |
| `retry.ts` | a 402 is not retryable | correct, and it only learns at the moment of the first refusal |

The last row is the shape of the defect: the fact existed, was correct, and arrived seventy minutes into a
run instead of five seconds before it.

### 14.2 The repair, and why it compares the *quoted* number

`tools/balance-check.py` asks `GET /user/balance` and refuses unless the spendable CNY balance covers the
run. Three states are treated as "cannot be compared" and all three refuse:

1. `is_available: false` — a funded but suspended account is not a payable one;
2. no CNY entry — the projection is in CNY because the price table is, and comparing it to a USD balance
   is a unit error with money attached;
3. an unreadable response — an instrument that cannot run is not evidence of solvency, which is
   `projected_spend`'s rule for a missing baseline inverted, because here the cost of being wrong is a
   bill rather than a footnote.

The number it compares is `CORTEX_DISPATCH_PROJECTION`, written by the dispatcher from the projection it
printed to the operator. A second projection computed inside the workflow would be a second opinion about
the same run, and the gate has to check the run that is about to happen. An empty value is a delete, so a
dispatch the dispatcher could not price falls back to `--min-cny 10`: "unpriced" is not "free".

Two refusal codes rather than one, because the repairs differ: `3` is a top-up and `4` is a credential or
an endpoint. A single "failed" for both sends an operator to the billing page for a problem that is in
`secrets.DEEPSEEK_API_KEY`.

### 14.3 What this round still does not know

The `idf` arm remains **unmeasured at the accuracy level**. Its retrieval half is priced and its paid half
is not:

| reading | value | where |
| --- | ---: | --- |
| LoCoMo conv-26, 197 questions, flat, turn rank MRR | 0.304 | local replay, `SearchIndex` with `lexicalWeighting: flat` |
| the same, `idf` | **0.440** | same code path, one field different |
| turn recall@10, flat → `idf` | 0.329 → **0.498** | same replay |
| LongMemEval-S, zero-recall questions, `flat` → `idf` | 21 → **11** | `44231332168`, `§13.380` |
| gold turns delivered, `flat` → `idf` | 4,299 → **4,489** | same dispatch |

Every one of those is model-free and every one points the same way. None of them is an accuracy number,
and the campaign's rule is that a candidate is adopted on the reading that matters, which is why the
default stays `flat` until the paid half exists.

The next dispatch of that arm should be `--screening` (200 questions, 2 passes, ~4 CNY) rather than a full
pass. The full pass was the right size for a *confirmation* and the wrong size for a *first look*, and at
17.16 CNY it was also the dispatch that emptied the account.

## 15. The cost ceiling has a roof, and it is 6,752

`C1` asks for **6,000** prompt tokens per question. The registered arm bills **7,326**. Sections 12–14
priced, gated and paid for dispatches against that gap; this one asks a cheaper question first — *is the
gap reachable by the mechanism the campaign has left?* — because the answer was already on disk.

`resolution.ts` names that mechanism in one sentence:

> the saving has to come from printing the same events in fewer characters

A delivered prompt is `promptChars = fixed + evidence`; `fixed` is the instruction block and the question
line, and the only characters a rendering may remove without removing an event are inside each turn's own
prefix:

```
[2023/05/20 (Sat) 03:51] user: Can you give me numbered topics on radiation therapy ...
 |<-- date+day ---->|<-time->|<role>|
```

So the best a re-rendering can do is `fixed + evidence × (1 − headerShare)`, and `tools/render-ceiling.py`
computes exactly that from an artifact. On `48098500569`:

| reading | value |
| --- | ---: |
| prompt tokens per question (`C1`) | 7,326.2 |
| prompt characters per question | 29,188 |
| — evidence (`promptChars`) | 28,180 |
| — instruction block and question line | 1,008 |
| characters per token | 3.985 |
| header share of the turn characters | **8.11%** |
| — of which date+day | 4.66% |
| — of which role | 1.63% |
| **ceiling: every header character removed, no event removed** | **6,752.4** |
| against the target | **+752.4** |
| evidence characters per question still to cut | **2,998** |

**The lever cannot reach the number.** Removing 100% of every dateline and every role prefix — which is
not a rendering anybody can ship, because on `temporal` the dateline *is* the answer — leaves the bill
**752 tokens above the target**, and closing the rest means removing 2,998 characters of evidence per
question, i.e. 10.6% of the body.

That is a cost cut, and the two cost cuts already measured are priced: the room table bought −18.8% of the
bill for **−1.15 points** and the width plan bought −27.1% for **−4.00 points**. So the honest statement of
`C1`'s remaining path is not "one rendering variant away" — it is *inside the family that trades accuracy
for tokens*, at roughly 1.4 points by the measured exchange rate, and nothing in the rendering family
reaches it at all.

### 15.1 The published means are pinned, not re-measured

The tool's test suite builds the registered arm's own means at a twenty-question roster — 82 turns of 401
characters, 28,180 characters of evidence, a 29,188-character prompt, 7,326.2 tokens after four runs — and
asserts the ceiling lands at **6,780 ± 30**. That is what keeps the instrument honest across a change: a
future edit that makes a rendering look cheaper than it is fails a test rather than a document.

### 15.2 Three defects the tool refuses

Each is a way the arithmetic can flatter the mechanism, and each is a test:

1. **The wrong side.** `llmUsage.promptTokens` is the arm *and* the reference pipeline — 17,642,247 against
   the feature side's 14,652,345 on this run, a `C1` of 8,821 against the published 7,326. A tool reading
   the top level would have credited a re-rendering with 2,344 tokens the arm never had.
2. **A quotient of totals.** The character total is over one pass and the token total over four, so
   `14,090,220 / 14,652,345 = 0.96` is neither a density nor its inverse; it would price the 6,000 target
   at 5,770 characters, a fifth of the prompt. The ratio is only meaningful between two per-question means,
   and it is 3.985.
3. **The evidence read as the prompt.** `promptChars` is the evidence after the fit and
   `deliveredPromptChars` is the whole prompt. Using the first understates the fixed block by 1,008
   characters per question and reports a ceiling that is not comparable to a token total taken over the
   whole prompt.

### 15.3 What this buys, and what it does not

It closes a family. `C1` is now known to be unreachable by rendering before anybody spends 17.16 CNY
finding out, and the next candidate that claims to reach it has to name which **events** it removes rather
than which characters it saves.

It does not move `C1` itself, which stays at 7,326 — the criterion is a reading, and this section is
arithmetic about a reading rather than a new one. What it changes is the price of the next attempt.

### 15.4 The cheapest published point is no longer Zep's 4,400

`C1`'s competitor block quotes Zep at 4,400 context tokens as "the cheapest published point on the
board". That board is the ledger's `cost` rows, and this round added a figure that is not on it:
**PolarDB Agent Memory publishes about 1,400 prompt tokens per question** at 91.2% on LoCoMo
(2,171,182 tokens over 1,540 questions, template and question and retrieved memories included).

It is not a `cost` row, and the reason is the one `token-basis.py` exists for: this repository's token
projection is a LongMemEval arm, and dividing a LoCoMo prompt count against it would be the basis error
that retracted a 1.64x in §13.340.3. So the two rules hold at once — the sentence above is about the
board it names, and the cheaper figure is recorded in `tools/competitor-ledger.json` with its dataset
and its basis stated rather than divided.

What it means for `C1` is not a new number but a smaller excuse. A system reading 1.4k tokens per
question reaches 91.2 on LoCoMo, so 6,000 on LongMemEval-S is a generous ceiling rather than a tight
one, and the 2,998 evidence characters this section prices are the price of *this* arm's mechanism —
rendering turns — rather than the price of memory.

## 16. What term weighting is worth, measured as a pair

§15 closed the rendering family by arithmetic. The lever it left open was `resolution.ts`'s own sentence —
*print the same events in fewer characters* — and this section prices the other lever that costs nothing to
try: `SearchIndexOptions.lexicalWeighting`.

### 16.1 The two arms

One commit, one sampler, 200 questions, two repetitions, `indexEmbedding: none` on both so the only channel
that can rank is the lexical one:

| arm | `lexicalWeighting` | correct | accuracy |
| --- | --- | ---: | ---: |
| control `48480237393` | `flat` | 167 / 200 | **83.5%** |
| treatment `48477206053` | `idf` | 172 / 200 | **86.0%** |

### 16.2 The pair, not the percentages

162 questions both arms answer correctly and 33 both answer wrongly. Those 195 cannot inform the choice, and
a comparison of two accuracy figures treats them as evidence anyway. The sixteen that can:

| | count | questions |
| --- | ---: | --- |
| only `flat` correct | 5 | `1c0ddc50`, `46a3abf7`, `6071bd76`, `gpt4_2ba83207`, `gpt4_7fce9456` |
| only `idf` correct | 10 | `06878be2`, `195a1a1b`, `1a1907b4`, `38146c39`, `3a704032`, `6b168ec8`, `6d550036`, `b0479f84`, `c4ea545c`, `gpt4_2f8be40d` |

McNemar's exact test over those sixteen gives **p = 0.3018**. Five questions of net gain on 200 questions is
a direction, not a reading, and the honest statement of this table is that it licenses a confirmation run
rather than a conclusion.

### 16.3 Where the gain sits, and why that is the prediction rather than a surprise

| capability | n | `flat` | `idf` | gained | lost |
| --- | ---: | ---: | ---: | ---: | ---: |
| `IE` | 86 | 67 | 72 | **6** | 1 |
| `MR` | 29 | 24 | 24 | 3 | 3 |
| `KU` | 28 | 22 | 22 | 1 | 1 |
| `TR` | 28 | 25 | 25 | 0 | 0 |
| `ABS` | 29 | 29 | 29 | 0 | 0 |

The whole net gain is `IE`, and §15 predicted exactly that from the other side. `IE` is the flat route, where
the lexical channel is what ranks. `MR` is a tie because its budget is spent by `selectSessionBudget` over
session-level scores rather than by turn order, and `ABS` cannot move at all: its 29 questions are answered by
declining, and both weightings decline. A mechanism whose gain is a tie on `MR` and a gain on `IE` is a lever
on one route, which is a narrower claim than "term weighting is better" and the only one this table supports.

### 16.4 What was already measured, and the sentence this section had to retract

A local probe ran the same corpus under four configurations before anything was dispatched. With both
channels open, `flat` and `idf` delivered **the same turns** on four synthetic turns of identical length;
with `channels: ['lexical']` they delivered different turns. The first version of this section read that as
"the option is inert wherever an embedder exists" and wrote it down.

**That sentence was wrong, and the repository had refuted it three days earlier.** Run `47746919575` is
`indexEmbedding: injected` with `lexicalWeighting: idf` at 500 questions and four repetitions, and it reads
**92.35%** — 1.25 points above the registered arm's 91.1%. An option cannot be inert and worth a point and a
quarter at the same time.

What the 12-07 analysis (`04-execution-tracking-report.md` §236.133) established is narrower and it survived
this round's evidence exactly: that run moved **two** variables, `idf` *and* `thinking: enabled`, and on `MR`
it landed on the identical cell —

| run | configuration | `MR` |
| --- | --- | ---: |
| `47740312256` | `thinking` off, `flat` | 99/121 = 81.82% |
| `47746919575` | `thinking` **on**, `idf` | 99/121 = 81.82% |

Two variables moved and one cell did not, which refutes both of them on that population and gives a stronger
statement than either: **`MR`'s 99/121 is a ceiling that is insensitive to retrieval order and to reasoning
mode.** §16.8 reaches the same place from a different instrument — 0 of 29 `multi-session` questions were
delivered a different prompt — and two independent measurements agreeing is worth more than either.

So §16.4's claim survives in one population and dies in the other: `idf` is inert **on `multi-session`**, and
its effect on the whole 500 is entangled with `thinking` and therefore unattributed. The clean reading this
round produced is `indexEmbedding: none`, where the only channel that ranks is lexical and `thinking` is held
at the registered value.

### 16.5 Two things the product could not reach, and now can

The probe also found that no configuration outside this repository's own bench could set `lexicalWeighting`
at all: `CortexProductProvider` assembled through `assembleMemory` without passing `index`, so an installed
product ran `flat` over both channels whatever a deployment asked for. `index` and `maxPromptChars` are now
forwarded, and the test that pins them observes delivery rather than options — four sessions of one long turn,
a 760-character room, `travel` in three and `albatross` in one. Flat delivers a `travel` turn; idf delivers
the `albatross` turn.

`channels: ['lexical']` had a second gap: every test of that option built an index with no embedder, where the
vector channel was absent anyway, so an index that read the option and ignored it passed them all while
charging a user who asked for none. `lexical-weighting.test.ts` now asserts zero embed calls with one channel
named and a non-zero count with both.

### 16.6 What this costs

**17.16 CNY** for the confirmation and **6.86 CNY** for the pair above. Both arms of the screening carry the
same prompt shape, so `idf` is a zero-token change: the bill is identical and the only difference is which
turn the budget spends its room on. That is the shape a cheap lever should have, and it is why it is worth a
confirmation run at `S14`'s own scale.

### 16.7 The pair separates into a mechanism and a floor, and only one of them is signal

An accuracy delta says two arms disagreed about ten questions. It does not say whether the *treatment
changed anything the reader saw*, and that is the question a mechanism claim has to answer. Both artifacts
carry `promptDigest` per question, so it is answerable without a second dispatch: 141 of the 200 questions
were delivered a different prompt and 59 were delivered the same one.

| subset | questions | gained | lost | net | McNemar exact p |
| --- | ---: | ---: | ---: | ---: | ---: |
| prompt **changed** | 141 | 7 | 2 | **+5** | 0.1797 |
| prompt **unchanged** | 59 | 3 | 3 | **0** | 1.0 |
| all | 200 | 10 | 5 | +5 | 0.3018 |

The unchanged subset is the control the pair did not have to dispatch. Two arms that delivered byte-identical
prompts to 59 questions answered three of them differently in each direction — net zero, p = 1.0 — so the
reader's own variance on this instrument is about **±3 questions per 59**, and every question the treatment
"won" or "lost" inside that subset is that variance. The entire measured effect lives in the 141 questions
whose evidence actually moved.

That is a narrower and much stronger claim than the accuracy table supports, and it is the one worth carrying:
`idf` is worth about **one question in twenty-eight of the questions it changes**, not "+2.5 points".

### 16.8 Where the mechanism reaches, as a table

The same digest comparison run per route is a map of what the lever touches, and the emptiest row is the
useful one:

| route | prompts changed | questions |
| --- | ---: | ---: |
| `assistant` | 28 | 28 |
| `flat` | 52 | 58 |
| `abstention` | 27 | 29 |
| `knowledge-update` | 25 | 28 |
| `temporal` | 9 | 28 |
| **`multi-session`** | **0** | **29** |

Term weighting reaches every flat route and **none** of `multi-session`, because that route's budget is spent
by `selectSessionBudget` over per-session scores rather than by turn order — which is exactly why its +3/−3 in
§16.3 is a coin landing eleven times, and not a trade-off the weighting made.

The row is also the next question. `multi-session` is 121 of the 500 questions (`24%`) and it is the only
population where no ranking configuration has ever moved anything: `S8` is `-3.75` against `+9`, `S17` is
`1.75` against `+5`, and this section adds a third mechanism that reaches it zero times. A lever that reaches
24% of the population zero times is not a lever with a small effect; it is a lever aimed at the other 76%.

### 16.9 The confirmation run, and what it is not

The 500-question run at `S14`'s own scale is `48483999838`:

| reading | value |
| --- | --- |
| `indexEmbedding` / `lexicalWeighting` | `none` / `idf` |
| accuracy, four repetitions | **87.40%** (per-run 87.0 – 87.8, median 87.4) |
| `S14`'s registered reading (`43829744532`, `flat`) | 85.75% (per-run 85.4 – 86.2) |
| difference | **+1.65 points** |
| against `S14`'s threshold of 88.0% | **−0.6 points, so the row stays an aim** |

That difference is **not** a paired delta and this section will not present it as one. The two runs are eight
weeks apart, they are different dispatches, and the only thing held constant is the dataset fingerprint and
the reader. The 200-question pair in §16.1 is the paired measurement; this is a confirmation at full scale that
lands in the same direction and slightly larger.

What it does establish is the size of the remaining gap: `S14` is 88.0% and the lexical index with term
weighting reaches 87.4%, which is **two questions**. What it does not establish is whether that 87.4% would
survive pairing, and the artifact that would answer it — `featureCorrectByRun`, four repetitions of five
hundred booleans — is on both sides.

### 16.10 The decision this unlocks, and the reading it needs first

If `idf` costs nothing on an arm that has an embedder, then it should be the default rather than an option a
deployment has to discover: one default that is neutral where the vector channel ranks and +1.65 points where
it does not is strictly better than one that is only correct half the time.

The blocker is that "costs nothing on an arm with an embedder" is currently a probe over a four-turn synthetic
corpus, not a reading. §16.4 saw both channels deliver the same turns there, which says the dilution exists
and says nothing about whether it is total on a 550-turn haystack. Changing a registered default on that
evidence would be the same defect this file has retracted twice: a mechanism argued from a shape rather than
measured on the population it ships to.

So the order is fixed, and it is not the dispatch this section originally proposed. `idf` with
`indexEmbedding: injected` has **already** been run (`47746919575`) and its 92.35% cannot be attributed
because `thinking` moved with it. The single-variable pair that would decide the default is one of:

1. `idf` with `injected` at the **registered** `thinking` value (both routes off), against the registered
   arm's 91.1%; or
2. `flat` with `injected` at `thinking: enabled`, against `47746919575`'s 92.35%.

Either costs 17.16 CNY and either settles it. Option 1 is the one to buy, because its control already exists
as a registered reading rather than as a second dispatch.

Until then the default stays `flat`, for the reason this file has retracted two claims over: a mechanism
argued from a shape rather than measured on the population it ships to.

## 17. A correction to §9 of `MEASURE-COST-LEVER.md`, the two readings that replace two projections, and the C1 path they imply

Two paragraphs in this repository were written against a state that has since moved. Neither is edited —
a section that names a run is a record of that run — but a reader who stops there will be reading the
wrong configuration, so this section states what changed and what it costs.

### 17.1 `S14` is no longer 85.75%, and the default-weighting question is no longer the one §16.9 poses

On 2026-12-25 the lexical-only index was given a `bm25` default: a same-generation `flat` control on `TR`
(run `51721379633`) read 87.01% and agreed with `bm25` on 111 of 111 paired questions, so the 85.75% that
`S14` carried was a code-generation difference rather than a weighting one. `S14`'s registered reading is now
run `51709656128` at **91.30%** against a threshold of 88.0 — the row is a **pass**, not an aim — and what a
call site with no embedder gets is `bm25`, with `flat` kept only where a vector channel is active. §16.9's
"two questions short" and §16.10's ordering therefore describe the previous default, not this one.

### 17.2 §9 of `MEASURE-COST-LEVER.md` priced the presentation too low, and a dispatch had already measured it

That section computed the per-turn label at **8.45%** of delivered characters and concluded that removing it
was lossy because the date is the `TR` answer. The lossless form of the same lever was already measured two
weeks earlier and is not: **`stamp-on-change`** (`[date (day) time]` printed only when it differs from the
previous delivered turn) is **8.42%** of the block, uniform-role omission another **3.05%**, and the
`evidence-blocks-compact` contract built from both was dispatched on `MR` (121 × 4): run `47740312256`
control against `47734149557` treatment, **prompt tokens 7,430,699 → 6,686,873, −10.0%**, delivered turns
**+21.94**, correct answers **+4.75 inside a 5.22 band** (pre-registered `E1` 88% missed, so the contract is
recorded as a cost lever and not adopted). So the presentation is not a closed lever worth 3–5% of
characters: it is a measured **10% of prompt tokens on `MR`**, at zero measured accuracy cost, and the only
reason it is not the default is a bar it did not clear rather than a loss it caused.

### 17.3 The path to `C1` that follows, computed from readings and not from a new one

§15 established the ceiling of the rendering family alone: removing **every** header character leaves
6,752 tokens against a target of 6,000, so at least 752 tokens have to come out of the evidence. §17.2 adds
that the realistic share of that ceiling a deployable contract reaches is **−10.0% on `MR`** and the
date-only share of the other routes is 0.9–1.2% of their characters, so adopting it across the file lands
near **6,900–7,030** tokens per question. From there the room coefficient this file already carries
(`tokens = 4,284.7 + 0.242 · room / 3.856`, i.e. 0.0628 tokens per `multi-session` character) prices the
remainder:

| path | `multi-session` room | tokens/question | accuracy at the measured rate (§15: 0.835 points per 1,000 tokens) |
| --- | ---: | ---: | ---: |
| registered | 48,460 | 7,326 | 93.05% |
| room trim alone | 27,330 | 6,000 | −1.11 points → 91.9% (§6's interpolation reads 91.8%) |
| compact rendering, then room trim | 33,000 | ≈5,980 | −0.79 points → 92.3% |

The second row is §6's trade restated; the third is the same trade bought about **0.3 points cheaper** by a
contract that is already implemented, already measured at 121 × 4, and unadopted only because it landed
inside its noise band. **Nobody has dispatched the pair** — the row is arithmetic over two readings, not a
reading, and adopting the contract would move `S1` off `48098500569` and every fingerprint-pinned evidence
file with it. It is recorded as the price of the next attempt, which is what §15 said this file owes.

## 18. The full-file compact saving, and what is left of `C1`

Section 17.3 priced `C1` from projections. The full 500 x 4 confirmation (round 162: runs `51760367627`
control and `51767211533` treatment, head `43ac6dc4`) replaces the projection with a reading: the compact
rendering cuts **prompt tokens per question per run from 7,305.1 to 6,619.1 (-9.39%)** at **93.55% -> 93.75%**
(pooled; majority 473 -> 472, McNemar p = 1.0). The `MR` share was -14.22%; across the file the saving is
smaller because five of the six routes carry only 2.8-3.1% label characters.

The `C1` target is 6,000, so **619 tokens** remain. On section 17.3's coefficients
(`tokens = 4,284.7 + 0.242 * room / 3.856`, i.e. 0.0628 tokens per `multi-session` character) that is about
9,860 characters of `multi-session` room: **48,460 -> ~38,600**, which section 15's measured exchange rate
(0.835 points per 1,000 tokens) prices at about **-0.52 points** — 93.75% -> ~93.2%, still above the 91.0
gate. Adopting the contract is authorised and deferred (see section 17.3 and the pre-registration
`cortex-docs/docs/PREREGISTRATION-COMPACT-FULL-CONFIRMATION.md`); the row still reads 7,326 until the
adoption lands, because `cost.json` is pinned to the registered run.

## 19. The adoption landed: `C1` reads 6,619 and the fingerprint moved with it

Section 18's adoption was executed in round 163, as §13.384 of
`PREREGISTRATION-CORTEX-MEMORY-ARM.md` records. The reading the row now prints is the treatment arm's:
**6,619 prompt tokens per question per run** (`51767211533`, 500 x 4), against **93.75%** pooled
accuracy; `S2`–`S5` moved with the same artifact (89.9 / 91.1 / 95.3 / 100.0). The previous registration
(`48098500569`, `evidence-blocks-unsourced`) read 93.05% at 7,326 and stays in the record as the arm
that priced the room table.

Three things moved that are worth naming where the bill is read:

- **The fingerprint.** `arm-config-baseline.json` is re-recorded from the treatment artifact, so the
  configuration fingerprint the pinned evidence files carry is
  `sha256:0a290b54…` (it was `sha256:f823a493…`). `categories.json`, `cost.json` and
  `evidence-budget.json` were re-written through their own tools from that artifact — the tools refuse
  `--write` for an artifact of another configuration, which is the check §13.336 left behind.
- **What the re-record carries that did not change.** `judge.source` reads `pinned` because the workflow
  pins `CORTEX_JUDGE_MODEL=deepseek-chat`; the judge model is `deepseek-chat` on both records. Four
  `identity`-class fields (`edgeTimeline`, `extraction`, `l2Summaries`, `lexicalAnalysis`) enter the
  record for the first time because the workflow's artifact now spells them. Neither is a dispatch input.
- **The bill the pair paid.** The treatment arm's run cost more (¥13.23 against ¥10.20) because the
  control's prompt text hit the cache at 93.9% and the new text at 82.2%. The mechanism quantity is
  prompt tokens, which fell 9.39%; the run bill is cache temperature and is recorded as such in the
  confirmation evidence.

What is left of `C1` is section 18's 619 tokens (~9,860 characters of `multi-session` room, ~−0.52 points
at section 15's exchange rate), still a separate registration and not part of this adoption.

## 20. The layered shape refreshed to the compact contract

Round 163 adopted `evidence-blocks-compact` and moved `C1` from 7,326 to 6,619, but
`renderings.shapes.layered` stayed on `48098500569`, the pre-compact bill. When the round-164 treatment
was dispatched at head `06330e61`, the balance gate refused it before any call:

```console
balance 16.83 CNY is below the 17.16 CNY this dispatch is projected to spend (short by 0.33 CNY)
```

The account could afford the run. A compact full pass bills **9.99 CNY** on a warm cache and 16.83
covered it by 6.84; the gate was reading a contract the repository no longer runs. The shape was
refreshed to `51794300574`, the round-164 control: 500 questions x 4 passes, both arms and the judge,
head `06330e61`, `memoryArmConfig` equal to the registered record up to the census fields.

| | before (`48098500569`) | after (`51794300574`) |
| --- | ---: | ---: |
| contract | `evidence-blocks-unsourced` | `evidence-blocks-compact` |
| prompt tokens | 17,642,247 | 16,336,356 |
| prefix-cache hits | 13,566,241 (76.9%) | 15,265,957 (93.4%) |
| completion tokens | 2,097,265 | 1,600,328 |
| CNY at the 2026-11-09 list price | 17.16 | 9.99 |
| account across the run | — | 27.26 -> 16.83 |

The `raw` shape (`42467`, 14.26 CNY) and the capability bills are unchanged. Three test files moved
with the shape: `test_spend_rendering.py` pinned the new five numbers, `test_dispatch_spend.py` moved the
screening price 3.43 -> 2.00 CNY, `test_semantic_carry_spend.py` moved the resolution pair 17.16 -> 9.99.
The dispatch it admitted was run `51803596155`, and the account could not pay for that one either --
section 21 is what happened, and why `51794300574` was not the right source after all.

## 21. The 402 at call 4018: a warm shape does not price an arm that changes prompts

Run `51803596155` (head `06330e61`, the pair of `51794300574`, `multi-session` room 48,460 -> 35,000)
started at 15:02:49Z with the balance gate reading

```console
balance 13.34 CNY covers the 10.00 CNY this dispatch is projected to spend
```

-- 10.00 because the default `--min-cny` floor was larger than the 9.99 projection. It placed 4,015
calls, died at **15:36:59Z on call 4018 with `402 Payment Required -- Insufficient Balance`** on
repetition 3 of 4 (`run=2 q=224/500`), and uploaded a 59 KB partial with no verdicts. The account read
**-0.06 CNY, `is_available: false`** when probed afterwards (`probe-quota.yml`, run `51808618013`).
The balance had read 16.83 CNY at 14:38 and 13.34 at 15:02 with no dispatch between the two readings,
so the 3.49 CNY is billing that settled in the interval or another consumer of the same key; the
account is shared and the balance endpoint is a snapshot, which is why the gate carries headroom.

The partial gives the mechanism as a number, not a guess:

| | `51794300574` (warm repeat) | `51767211533` (first pass) | `51803596155` partial (2.44 passes) | partial x 4 / 2.44 |
| --- | ---: | ---: | ---: | ---: |
| prompt tokens | 16,336,356 | 16,382,777 | 10,167,667 | ~16.7M |
| cache hit share | 93.4% | 82.2% | **83.7%** | -- |
| completion tokens | 1,600,328 | 1,562,964 | 1,007,091 | ~1.65M |
| CNY at list price | 9.99 | 13.23 | 8.05 | **13.19** |

The warm shape was 9.99 because its prompts were the text the previous passes had already sent; this
arm changes the 121 `multi-session` prompts, and the provider's prefix cache is keyed on the prompt
(`AUDIT-CACHE-WARMTH.md`). The partial's cache-hit share (83.7%) lands on the first-pass figure
(82.2%), and the extrapolated bill (13.19) reproduces the first-pass bill (13.23) within 0.3%. The
projection priced the wrong pass by **32%**, the gate compared the default floor instead of the
projection, and the run died mid-pass exactly as section 14's `48447192991` did. `--budget 20` was
not the binding constraint; the account was.

**The rule this leaves.** A gate must price the cache state a dispatch will meet, and any arm that
departs from the registered prompt text meets a cold one. `renderings.shapes.layered` is therefore
**the compact contract's first full pass, `51767211533`** (16,382,777 / 13,459,180 / 1,562,964 ->
**13.23 CNY** at list price, 82.2% hit), not its warm repeat; the arithmetic is the same one the pair
evidence already carries in `compact-full-confirmation.json`. The warm repeat stays recorded here and
in the adoption evidence as what a rerun of the registered text bills -- after this shape the full pass
is 13.23 CNY and the screening configuration is **2.65 CNY** (`test_dispatch_spend.py`), and the
resolution pair in `test_semantic_carry_spend.py` is 13.23 against the raw control's 14.26. A gate
that is right about the registered text and wrong about every experiment is not a gate.

**What this costs the round.** Run `51803596155` took the account from 13.34 to -0.06 CNY for no
reading: the
registration `PREREGISTRATION-ROOM-TRIM-C1` stays `pending` (an aborted attempt is recorded there and
is not a verdict), the control `51794300574` stays usable at head `06330e61` if the arm is re-dispatched
from that head after a top-up, and no adoption or refutation may be read from the partial. A re-dispatch
needs a balance above 13.23 with headroom for the 4% gross-up between the list arithmetic and the
debits this account actually sees (section 14); **20 CNY** is the operating figure.

## 22. The room trim landed: `C1` reads 5,939 and its 6,000 aim is met

After the top-up (balance **199.93 CNY**, probe `51813088533`) the treatment of
`PREREGISTRATION-ROOM-TRIM-C1` was re-dispatched at head `06330e61` as run **`51813616563`**, paired with
the control `51794300574` (same head, 500 x 4 each). One variable: `multi-session` 48,460 -> 35,000; the
other five routes 24,000. All five criteria hold and the adoption is §13.385.

| | control `51794300574` | treatment `51813616563` | delta |
| --- | ---: | ---: | ---: |
| pooled accuracy | 93.55% (467/465/471/468) | 93.25% (463/465/470/467) | -0.30 points |
| question majority | 467 | 463 | -4 (up 5 / down 9, p = 0.424) |
| `C1` tokens per question per run | 6,621.5 | **5,939.1** | -682.4 (-10.3%) |
| delivered chars, 121 `multi-session` | 47,935.3 | 34,894.4 | -13,040.9 |
| list-price spend (both arms + judge) | 9.6193 CNY | 9.3008 CNY | 18.9201 CNY pair |

`C1` is now **5,939** against the 6,000 aim, **0.99x** the threshold and 1.35x Zep's published 4.4K. The
registration predicted 5,899 from the 0.230 tokens-per-character slope on the 121 `multi-session`
questions; the reading is 40 tokens above that (0.7%). The accuracy cost is -0.30 pooled points and -4
majority questions, inside the -1.5 points / -8 questions bound priced in §15. The 379 prompts that do
not run the trimmed route are byte-identical across arms (`T4`), so the `TR` (95.08 -> 94.29) and `KU`
(90.28 -> 89.24) movement is the repetition draw; `MR`, whose 121 prompts changed, moved -0.21 points.
The shape is the cold first pass (13.23 CNY projection); the arm actually paid 9.30 on a 93.95% hit rate
because the account's earlier dispatches had warmed most prefixes. The dispatch's own projection was
the 13.23 CNY cold shape (bill `51767211533`, `CORTEX_DISPATCH_PROJECTION=13.23`), which the 199.93
balance covered comfortably.

The adoption moved `renderings`-independent things only: `C1` 6,619 -> 5,939, `S1` 93.75% -> 93.25%,
`S2` 90.28% -> 89.24%, `S3` 89.26% -> 89.46%, `S4` 95.28% -> 94.29%, `S5` 100.00% unchanged, and the
`evidence-budget` room table to `multi-session` 35,000 (median utilisation 99.19%, 208 characters unspent
against a median of 23,149). `T1` is met, so the refutation clause ("T1 fails -> do not dispatch a
second cell") does not fire and no further room trim is registered.


## 23. Reader thinking on the `knowledge-update` route: 1.73 CNY for +9.03 `KU` points on the 72-question pair

`PREREGISTRATION-KU-THINKING.md` was dispatched as run **`51830920525`** (head `1e5649e5`, 72 `KU`
questions x 4 repetitions, `capability=KU`, `thinking=multi-session+temporal+knowledge-update`, judge
pinned); the control is the registered arm `51813616563` restricted to the same 72 questions. One
variable, the route list; the prompts are byte-identical on all 72 (`promptDigest` equal).

| | control (`51813616563`, `KU` 72) | treatment (`51830920525`) | delta |
| --- | ---: | ---: | ---: |
| pooled accuracy, `KU` | 89.24% (64/64/65/64, 64.25 / 72) | **98.26%** (70/71/71/71, 70.75 / 72) | **+9.03 points** (+26 questions) |
| question majority | 63 / 72 | **71 / 72** | +8 (up 8 / down 0, p = 0.0078) |
| feature prompt tokens per question-pass | 5,040.3 (same bytes) | 5,040.3 | 0 |
| feature completion tokens per question-pass | — (whole roster 745.1) | **540.6** | below the roster mean |
| list-price spend, feature side | — | **1.4790 CNY** | |
| list-price spend, both sides + judge | — | **1.6752 + 0.0569 = 1.7321 CNY** | ceiling 15 |

The treatment's feature side read 1,451,600 prompt tokens (1,050,722 cached) and 155,692 completion
tokens over 288 question-passes (292 calls); the baseline side 200,150 / 5,995 (387 calls) and the
judge 205 calls. Completion across the whole arm is **below** the registered 500-question roster's mean
per question-pass, so `K4`'s `+1,200` bound needed no estimate of the control's `KU` completion
column. The five of six stable stale-value failures converted in at least three of four passes and
`K1`-`K5` all hold; the adoption is §13.386. `S1` 93.25% and `C1` 5,939 still name the two-route
configuration until the full 500 x 4 confirmation at this default lands.

## 24. The three-route thinking reach confirmed at 500 x 4: +1.30 points for +0.44 CNY (+5.5%)

Run `51833999963` (head `bf9a48fc`, 500 questions × 4 repetitions, judge pinned `deepseek-chat`) is the
full-roster confirmation §13.387 records; the control is the registered arm `51813616563` at the
two-route reach. The same audit gives the same reading as in §23, now with the whole roster in the
denominator: the prompts are byte-identical on 500 of 500 (`promptDigest` equal, mean `promptChars`
24,912.6 both), so the whole delta sits on the decoder's `KU` calls.

| | control (`51813616563`) | treatment (`51833999963`) | delta |
| --- | ---: | ---: | ---: |
| pooled accuracy | 93.25% (1,865 / 2,000) | **94.55%** (1,891 / 2,000) | **+1.30 points** (+26 questions) |
| `KU` (72 questions × 4) | 89.24% (257 / 288) | 97.92% (282 / 288) | +8.68 (+25) |
| feature prompt tokens per question-pass | 5,939.1 | 5,946.7 | +7.6 (+0.13%) |
| → cache-hit prompt tokens | 5,743.0 | 5,752.7 | +9.7 |
| feature completion tokens per question-pass | 745.1 | **814.0** | +68.9 (+9.2%) |
| feature calls | 2,022 (1.011 / question-pass) | 2,024 (1.012) | +2 |
| list-price spend, feature side | 7.5521 CNY | **7.9611 CNY** | +0.4090 |
| list-price spend, judge | 0.3701 CNY | 0.4006 CNY | +0.0305 |
| feature + judge | 7.9222 CNY | **8.3617 CNY** | +0.4395 (+5.5%) |
| prompt tokens per correct answer | 6,369.0 | **6,289.5** | −79.5 (−1.2%) |

The whole run (both arms plus the judge) billed **10.0718 CNY** against the 20 CNY ceiling of the
dispatch (`--budget 20`, projection 13.23). The prompt side moves 0.13% because the bytes are unchanged
— `tools/cost-ledger.py` reads `C1` **5,947**, still 0.99x the 6,000 aim — and completion moves 9.2%
because the 72 `KU` questions now think on all four repetitions. The 1.30 points are not spread across
the roster: `KU` moves 8 questions up / 1 down (McNemar p = 0.039) and the four capabilities whose
reader call did not change move 11 up / 9 down among themselves (p = 0.82, the repetition draw). Per
correct answer the prompt bill falls 1.2%, so the adoption is cheaper per solved question than the arm
it replaced as well as 1.30 points stronger.
