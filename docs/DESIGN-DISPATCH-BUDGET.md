# Dispatch budget — what a run costs, before it is dispatched

**Status:** implemented. `tools/dispatch-price.mjs` reads `tools/prices/deepseek.json` and the archived
unit cost, and prints the bill for a population before it is paid. `pnpm price:check` is in the gate
chain.

## 0. Why this exists

Every cost figure this repository has produced was computed **after** the fact, from an artifact, by
hand. That is the right way to record a bill and the wrong way to decide whether to pay one.

The failure it repairs is concrete. A plan for closing a measured accuracy gap was priced at
**CNY 250–450** and the price was never checked against anything, because nothing in the repository
turned `questions × runs` into money. The tool that exists now prices the same work at **CNY 5.61–11.75**
off-peak and **11.21–23.50** at peak — an over-estimate by a factor of twenty to eighty, in the direction
that stops work from happening. A budget nobody re-derives is a budget that drifts, and this one had drifted
until it was arguing against its own plan.

## 1. The bill has three factors, and only two of them are in any artifact

| factor                             | source                                                                  | certainty  |
| ---------------------------------- | ----------------------------------------------------------------------- | ---------- |
| prompt tokens per question per run | `cortex-docs/evidence/longmemeval/cost.json`, measured on `48098500569` | **exact**  |
| the cached share of those tokens   | same file, same arm — 11,320,569 of 14,652,345                          | **exact**  |
| completion tokens                  | **no artifact records it per call**                                     | a **band** |

So the tool prints the first two as a figure and the third as a range, and never as a midpoint. Three
unit values (256 / 512 / 1024 tokens per call) are priced and reported side by side. A point estimate
of the one unknown term is how a budget acquires three significant figures and no authority.

The unit cost is read from the archived evidence rather than typed into the tool, for the reason every
threshold in this repository has a denominator: a number with no run id behind it cannot be checked, so
it cannot be corrected. The tool prints the run id beside the unit it used.

## 2. Why the tier is not optional

The provider bills **peak hours at exactly twice the off-peak rate**, and the peak windows are Beijing
weekday 09:00–12:00 and 14:00–18:00. On this campaign's measured unit cost that is a swing of roughly
CNY twelve on a single four-repetition run — larger than every token-side optimisation the repository
has measured, and larger than the price of any single experiment still on its list.

A tool that quotes one number is therefore wrong by either half or double, and which one depends on the
hour, not on the arm. `--at` takes an instant and the tier is derived from it; the default is now.

Two details are decisions rather than implementation:

- **The calendar is read in its own zone.** The weekday and the wall clock both come from one
  `Intl.DateTimeFormat` over the billing timezone, not from `getUTCDay()` and a fixed offset. Deriving
  the weekday from the run's instant would answer about a different day whenever the instant and the
  billing calendar differ by a few hours, and a fixed offset is wrong twice a year in every zone that
  observes daylight saving.
- **Holidays are a flag, not a table.** The provider's rule excludes Chinese statutory holidays, whose
  dates move with the lunar calendar. A list encoded here would be right this year and silently wrong
  next year, and a price table that expires without saying so is worse than one that over-states.
  `--holiday` lets a caller who knows state it; the default applies the weekday rule alone, which prices
  a holiday as peak — too high, never too low. That is the direction the repository's other price table
  already argues for, in the same words: _a ceiling that under-states the bill certifies an unaffordable
  run_.

## 3. What `--check` asserts, and why it is in the gate chain

A price table fails loudly when it is missing and **silently when it is wrong**. `checkTable` refuses
four shapes, each a typo with no symptom except a wrong number:

1. a cached rate not below the uncached one — the two differ by two orders of magnitude, so a swap makes
   every projection off by that factor;
2. an uncached rate not below the output one;
3. **peak not exactly double off-peak** — the one check that reads the product's own statement rather
   than a copy of itself, which is what makes it a check and not a restatement;
4. peak windows that are empty, inverted, outside a day, or overlapping.

`pnpm price:check` runs it, beside `token:check` in the chain, because the two read the same class of
fact — what a unit of work costs — and a chain that guards one and not the other would be guarding the
half that does not drift.

## 4. The prompt half is split, not blended

Cached and uncached tokens are billed 50× apart on this table. They are projected separately rather than
multiplied by a blended rate, because a blended figure moves with the cache share — which is a property
of the prompt prefix, not of the work — so two arms with identical traffic would read as different
costs. `projectPrompt` returns both components and the sum, and the human-readable output prints all
three.

The cached share itself is measured, not assumed: on `48098500569` it is **77.26%**, and the test that
pins it asserts the ratio against the artifact, so a re-recorded arm turns the gate red rather than
moving the projection silently.

## 5. What this does not do

- **It does not price embeddings.** The Zhipu embedding call is a separate account with its own rate
  card (`tools/prices/zhipu-glm-4-6.json`) and its own failure mode (the quota valve). Merging them
  would produce one number that cannot be attributed to either.
- **It does not price wall clock.** `tools/job-budget.py` owns that axis, and its argument — that the
  two ceilings were measured on different scales — is unchanged by anything here.
- **It does not predict accuracy.** A cheap run that answers nothing is the cheapest run of all. The
  pairing between this tool and the acceptance matrix is deliberate: cost is read here, capability is
  read there, and neither substitutes for the other.
