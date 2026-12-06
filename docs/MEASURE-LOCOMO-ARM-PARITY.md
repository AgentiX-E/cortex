# The two boards were read on different instruction contracts

**Status:** measured, dispatch surface changed, no accuracy claim.

## 1. What was found

Every LoCoMo artifact in this repository was produced with

| field | LoCoMo (artifact `47663979076`) | registration (`arm-config-baseline.json`) |
| --- | --- | --- |
| `ask` | `route` | `verbatim-acts` |
| `promptContract` | `abstention` | `evidence-blocks-unsourced` |

The registration is what the 93.40% on LongMemEval-S was read on. LoCoMo was read one
rendering away from it, and `benchmark-locomo.yml` had no input for either variable: the
dispatch surface could not name them at all, so the gap was not a measurement anybody chose.

This is the third and fourth instance of the same shape the tracking report records twice
before: a variable with a reader and no writer. The first two were `relevance` and
`relevance_units`.

## 2. Why it matters, and what it does not mean

It matters for **attribution**, not for score. A corpus whose contract cannot be named cannot
be compared with one whose contract is a dispatch parameter, and no experiment on it can be
attributed to a mechanism rather than to the rendering it was left on.

It does **not** mean the 53.90% was wrong. That number is a correct reading of the arm it was
taken on. What it means is that **it is not the registered arm**, so:

- it may not be placed beside the 93.40%, and
- a dispatch that now leaves the new defaults in place produces a **new baseline**, not a
  reproduction. The first run under this change is a baseline measurement and is reported as
  one.

## 3. What changed

`benchmark-locomo.yml` declares `ask` and `prompt_contract` and forwards them to
`CORTEX_MEMORY_ASK` and `CORTEX_MEMORY_PROMPT_CONTRACT`. Both default to the registration
value, because `arm-config-guard` requires a declared default to name the arm the numbers come
from. `tools/dispatch-locomo.py` sends the same two values, so the dispatch record and the run
record agree without a reader having to know which file won.

## 4. What holds it

`repo-gates.test.ts` pins three properties and each one is mutation-verified:

1. both variables are forwarded from inputs (dropping one fails `reads every input it declares`
   as well),
2. both defaults equal `arm-config-baseline.json`'s dispatch values, read from the baseline
   rather than repeated in the test,
3. the dispatcher sends those same values.

The first draft of property 2 was a false test: its non-greedy tail ran past the input block
and quoted the *next* input's default, so defaulting `ask` to `enumerated` still passed. The
mutation survived and that is how the block-bounded `inputBlock` helper exists. The test beside
it (`declares both inputs with an empty default`) had the same defect for `relevance`, whose
default is `self-index` — it passed by quoting a neighbour.

## 5. Non-goals

This document makes no claim that the registration rendering scores higher on LoCoMo. It has
never been run there. The change makes the next run *able* to answer that question, and makes
the answer attributable; it does not answer it.
