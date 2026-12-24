# The bill axis: `billComparable` checked `runs`, and the hit share is not a property of `runs`

`C3` reads a **billed** token ratio -- prompt tokens priced with a cache hit at 2% of a miss -- and its
verdict is `1.474` against a threshold of `1.0`. That number is a function of the two arms' cache-hit
shares, and those shares were not produced by the arms: they are a property of the **order the dispatches
ran in**. One dispatch of the registered configuration read **77.26%** hits and another read **97.08%**,
at the same configuration, the same code and the same 500 questions. The rule that is supposed to refuse
a bill built from mismatched cache states is `billComparable = a.runs === b.runs`, and its own comment
already states that equal `runs` is *necessary and not sufficient*. This is the repair of that line, and
the record of what it means for `C3`.

## 1. The ledger, from the artifacts themselves

Feature side, `usageBySide.feature` of each report, `cacheHitPromptTokens / promptTokens`. The cold ceiling
is `(runs - 1) / runs`: `runs` repetitions of one distinct prompt can hit on at most all but the first.

| run | date (UTC) | arm | runs | prompt tokens | cache hits | hit share | cold ceiling | over |
| --- | --- | --- | --: | --: | --: | --: | --: | --: |
| `48098500569` | 2026-12-08 15:50 | registered | 4 | 14,652,345 | 11,320,569 | **77.26%** | 75.00% | +2.26 pp |
| `48909071621` | 2026-12-12 00:53 | registered | 2 | 7,322,407 | 6,189,889 | **84.53%** | 50.00% | +34.53 pp |
| `48922111488` | 2026-12-12 02:55 | registered | 2 | 7,319,908 | 7,115,574 | **97.21%** | 50.00% | +47.21 pp |
| `48934124252` | 2026-12-12 05:03 | registered | 4 | 14,667,201 | 14,238,292 | **97.08%** | 75.00% | +22.08 pp |
| `48941029998` | 2026-12-12 06:20 | `room-24k` | 4 | 11,444,714 | 10,604,832 | **92.66%** | 75.00% | +17.66 pp |
| `48972928794` | 2026-12-12 12:14 | registered | 4 | 14,491,273 | 14,095,260 | **97.27%** | 75.00% | +22.27 pp |
| `51503006642` | 2026-12-24 03:44 | `room-24k` | 4 | 11,434,837 | 10,343,088 | **90.45%** | 75.00% | +15.45 pp |

Three things are readable off it without a model call:

1. **The only dispatch whose share its own repetitions can produce is `48098500569`** (77.26%, 2.26 pp over
   the ceiling). That remainder is cross-question prefix sharing: the instruction block and the shared
   session prefixes that consecutive questions in the corpus begin with.
2. **Every dispatch after `48909071621` at 02:55 on 12-12 is over the ceiling at two repetitions** -- a
   number that cannot exist cold by 34 to 47 points -- and the registered arms at four repetitions sit at
   97.08% and 97.27% against a 75.00% ceiling. These dispatches sent the same 500 questions again after an
   earlier one had already sent them, and the provider's prefix cache answered them.
3. **The 24k arm sat between two warm runs of the 48k configuration** and inherited only the prefixes the
   two share, which is why its share (92.66%) is high but lower than theirs. Nothing about the reduced
   room produced the difference between 92.66% and 97.08%.
4. **Dispatched cold on 2026-12-24, the same 24k arm read 90.45% anyway.** Five of its six routes are
   byte-identical to the registered arm -- the registered map already reads 24,000 on them -- and 379 of
   500 prompts match `48098500569` digest for digest. Those prompts stay cached across dispatches; only
   the 121 `multi-session` prompts were new, and they read the 75% their own repetitions produce
   (0.758 × ~0.95 + 0.242 × 0.75 ≈ 0.90). So the cache is keyed on the prompt, not on the dispatch, and
   the reduced arm's **lower** share is simply the 121 prompts it changed paying their first-time fill.

## 2. What that does to the bill

`billed = prompt × (hit × 0.02 + (1 − hit))`. At the two arms' own readings:

| arm | read per question | hit share | billed per question |
| --- | --: | --: | --: |
| registered (`48934124252`) | 7,333.6 | 97.08% | 356.5 |
| `room-24k` (`48941029998`) | 5,722.0 | 92.66% | 526.0 |
| ratio | 0.780 | | **1.474** |

`billedTokenRatio = tokenRatio × (hit_a·0.02 + 1 − hit_a) / (hit_b·0.02 + 1 − hit_b)`: it **equals the
read ratio whenever the two hit shares are equal**, and the four points between 97.08% and 92.66% are what
turns a 22% saving into a 47% increase. At one shared hit share the same two arms read:

| shared hit share | registered billed | `room-24k` billed | ratio |
| --: | --: | --: | --: |
| 77.26% (the cold dispatch's own) | 1,781.0 | 1,389.6 | **0.780** |
| 97.08% (the warm arm's own) | 356.5 | 278.2 | **0.780** |

The ratio is the read ratio at any shared share, by construction. What `C3` is currently reading is the
cache's.

## 3. The line that did not check what its comment said

`packages/cortex-eval/src/efficiency-frontier.ts`:

```ts
const billComparable = a.runs === b.runs;
```

and, thirty lines below it in the same function:

> Equal `runs` is necessary for the bill but **not sufficient** -- `42310779222` and `42355323615` both ran
> four and read 78.21% and 98.34% hits -- which is why the bill is reported with `billComparable` beside
> it rather than trusted.

The pair the comment cites as the reason the bill cannot be trusted is declared comparable by the line
that reads `runs`. The comment was written when the rule was still "equal runs means equal walks", and the
counter-example it records never became a check. This is the repository's recurring class -- a comment
that asserts a property no line implements -- on the instrument rather than on the product.

## 4. The repair

`EfficiencyProfile` now carries `cacheHitShare` (it was on the point and dropped on the way through), and
`compareEfficiency` refuses the bill unless **both** arms' hit shares can be their own repetitions:

```ts
const CACHE_PREFIX_ALLOWANCE = 0.04;
function warmInherited(profile: EfficiencyProfile): boolean {
  return profile.cacheHitShare > 1 - 1 / profile.runs + CACHE_PREFIX_ALLOWANCE;
}
const billComparable = a.runs === b.runs && !warmInherited(a) && !warmInherited(b);
```

Four decisions, each with a number behind it:

- **The ceiling is `1 − 1/runs`, not a constant.** Two repetitions can hit at most once; four can hit at
  most three times. `48909071621` read 84.53% at two and `48934124252` 97.08% at four; a single threshold
  would refuse the first and admit the second for the wrong reason.
- **The allowance is 0.04.** The cold dispatch (`48098500569`) reads 2.26 pp over its ceiling from
  cross-question prefix sharing. Four points cover that with margin and still separate every warm run in
  the archive (the smallest excess is `48941029998` at +17.66 pp; the smallest allowed by the rule is 4 pp).
  The boundary is tested on both sides at 0.79 / 0.7901.
- **Either arm being warm refuses the pair.** A warm arm's bill is not wrong, it is not *its own*; the
  rule does not try to match two warm arms, because two warm arms that inherited different histories are
  as incomparable as one warm and one cold.
- **Nothing else changes.** The accuracy axes and the read-token axis are untouched; `billedTokenRatio`
  is still computed and reported (a reader can see the number), it just stops being evidence. The veto is
  dropped by the same neutral element it already had (`!billComparable || ...`).

Tests: `efficiency-frontier.test.ts` gains three cases (the `C3` pair refused on both orderings, a cold
arm against a warm one refused each way, the 0.79 / 0.7901 boundary), and the existing "admits the bill
when the repetition counts agree" fixture is moved to cold-consistent hit shares because a 98.34% share at
two repetitions is not a state a two-repetition dispatch can reach.

## 5. What this is not

- **Not a finding that the reduced room is cheaper.** At equal cache state `room-24k` reads 22% fewer
  tokens per question; whether that is worth 1.30 points of accuracy (`S15`) is the trade `C3` exists to
  price, and a read-token ratio is not a bill. The bill has to be measured again under a cold cache.
- **Not a re-grade of `S15`.** The accuracy pair is unaffected by cache warmth; `-1.30 points, 0 won / 6
  lost, p = 0.031` stands.
- **Not a re-definition of the threshold.** `C3` keeps `1.0` and the 2% hit-price normalisation; what
  changes is which pairs are allowed to fill it.
- **Not a statement about production.** A deployed memory serves distinct questions, so the
  repetition-warm hits the benchmark's four repetitions create do not exist there. If anything the
  production bill is closer to the read ratio, where the 24k arm is 0.780x -- but that is an argument, and
  the row reads an artifact.

## 6. What it implies for the row

The committed evidence file `cortex-docs/evidence/longmemeval/frontier-room-24k.json` was written under the
old rule. Regenerated under this one its single-variable pair reads `billComparable: false` and
`billedTokenRatio: null`, so `C3` has **no comparable reading**.

The cold pair was registered (`cortex-docs/docs/PREREGISTRATION-C3-COLD-ROOM24K.md`) and dispatched as
`51503006642` (500 questions, four repetitions, all six routes at 24,000, 10.651 CNY). Its criterion
`C3-COLD-b` failed: 90.45% hits against a 0.79 ceiling. The reason is row 4 above -- the prompts a new
configuration *shares* with the incumbent are warm and stay warm, so the two arms can never be measured
cold in the same account. `C3` stays `unrun`; what would fill it is a pair at matched cache state (which
the rule refuses by design, because a warm bill is not the room's) or a bill normalised for cache history.
The read axis the pair did measure is intact: 5,722 against 7,333.6 tokens per question, 0.780x.
