# Note-18 same-LLM comparison, 100 questions (run 47027164906)

> External measurement record. The companion product/tracking narrative is in
> `AgentiX-E/cortex-docs/docs/04-execution-tracking-report.md` §236.95. This file
> carries only what a reader of this repository needs to reproduce and interpret
> the numbers; it changes no shipped prompt, number or answer path.

## What this run is

`competitor-retrieval.yml questions=100 read_questions=100 temperature=0 limit=10
sut=mem0 product=cortex-product sut_infer=0`, run `47027164906` (2026-12-03),
`completed/success`, artifact `15697665595`. One DeepSeek reader and one DeepSeek
judge read all arms on the same 100 stratified LongMemEval-S questions:

- reader: `deepseek-chat`, chain-of-note, temperature 0, one request;
- judge: `deepseek-chat`, official per-type templates, temperature 0;
- top-k 10; mem0 2.2.1 with `infer=0` (turns stored as given, no LLM extraction,
  saving ~275k tokens); embedding-3 resource pack;
- **`CORTEX_JUDGE_MODEL=deepseek-chat`** pins the judge; R2 path A
  (`zhipu:glm-4.6`) stayed frozen — zero GLM-4.6 chat calls.

Competitor runs are triggered by hand for an experiment, never by a push gate.

## The reading

| arm | accuracy | prompt tok/q | recall@10 | answerer | pts / 1M prompt tok |
|---|---|---|---|---|---|
| cortex-product | 86.0% | 6,569 | — | **self** (own reader) | 130.92 |
| lexical-reference | 65.0% | 34,563 | 89% | shared | 18.81 |
| cortex-session | 64.0% | 33,310 | 87% | shared | 19.21 |
| mem0 (infer=0) | 59.0% | **1,942** | **99%** | shared | **303.81 (leader)** |
| cortex/trim-2.8k | 52.0% | 2,799 | 73% | shared | 185.78 |

cortex-product produced 100 own-reader calls (656,863 prompt + 7,039 completion
tokens, 0 failures, 0.014 CNY/question). Shared-reader arms share one DeepSeek
reader, so their token difference is retrieved-context length, not model.

## The comparability trap, stated plainly

`competitor-paired.txt` prints `mem0→cortex-product +27pp p=0.0000 improved`.
That is **not** "cortex memory beats mem0 by 27 points". cortex-product's
`answerer` is `self` — its 86% contains a reader; mem0's 59% is a shared-reader
arm. The subtraction mixes a self reader against a shared one: reader plus
memory, not memory. The same caveat applies to `cortex-session→cortex-product
+22pp` and every other `→cortex-product` pair in that file.

The fair comparisons are among shared-reader arms, and all three are
non-significant (two-tailed exact McNemar):

- `lexical-reference→mem0` −6pp, p=0.3771
- `cortex-session→mem0` −5pp, p=0.4421
- `cortex/trim-2.8k→mem0` +7pp, p=0.2478

So on this board mem0 is the **cost** leader, not an accuracy leader.

## Decision on replicating mem0's mechanism

- mem0's edge is efficiency: 1,942 tok/q at 59% → 303.81 pts/1M, versus
  cortex-session's 33,310 tok/q at 64% → 19.21 pts/1M (17× the tokens for a
  5-point, non-significant accuracy edge). recall@10 99% vs 87% reproduces the
  recurring finding: mem0 packs evidence densely, Cortex's read side is the
  bottleneck.
- The net value of the additive-score fusion is not established: in shared-reader
  form it gives no significant accuracy gain, and cortex-product's 86% is a
  reader+memory combination that cannot be attributed to a replicable retrieval
  mechanism. mem0's score-level additive fusion and Cortex's rank-level RRF are
  different mechanisms; a blind swap of the core retrieval path risks a
  regression, and "evidence first, regress → revert" forbids an unpaired change.
- **No core retrieval change and no new product capability is claimed this round.**
  The three mechanisms stay `instrument-only` in
  `PRODUCT-CAPABILITY-LEDGER.md`. Promoting one needs a non-zero offline
  instrument delta (`AUDIT-MECHANISM-ABLATION.md`); the archived artifacts carry
  only per-question verdicts, not per-question hits+scores, so the instrument
  cannot consume real data until the workflow additionally exports those scores.

## Comparability record

Four `ours` entries were added to `tools/competitor-ledger.json` under harness
`cortex-competitor-retrieval-47027164906-dsreader-dsjudge` (cortex-product 86/100,
lexical-reference 65/100, cortex-session 64/100, mem0 59/100). Each is a distinct
six-tuple (dataset | variant | scoring | answer model | judge | harness) from the
20-question pilot (`46529321244`), the 100-question letta race (`46257207068`) and
the 500-question product rows — none is sorted against another. Cost is recorded
in each note in prose (the same pattern as the existing same-harness rows), not
as a `cost` block, so no token-basis ratio is implied. `competitor-ledger.mjs
--check` passes (62 entries at the time of this run, every group agrees with itself).

The accuracy×cost figure is at
`/workspace/charts/competitor-same-llm-100q-47027164906.png`: log-x cost axis,
self vs shared reader distinguished, paired-McNemar panel split into fair
(shared) and reader-confounded (self) groups. Every arm on that board is
open-source / self-hosted on our harness; no closed cloud service is plotted
there (published-vendor numbers live in the six-tuple ledger and are not mixed).
