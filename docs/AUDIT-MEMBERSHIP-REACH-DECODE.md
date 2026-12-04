# Two decode defects in the membership-reach instrument

**Found 2026-12-04** by auditing `tools/membership-reach.mjs` before spending a runner on the
membership-adjudication axis. Both reproduce on the current tree with no mocks and are fixed with
tests that fail when each fix is removed. Both live in the same place: the tool reads an archived
report's `rawOutput`, decides which enumerated rows a membership adjudicator would merge or drop,
and prices each decision by `magnitude`. A decode slip there does not lose an answer — it changes a
reach census, which is the evidence used to decide whether a paid experiment is worth dispatching.

## Why this instrument is the one to audit before a dispatch

`docs/AUDIT-NUMERIC-MEMBERSHIP.md` prices a membership adjudicator on the adopted arm at a ceiling
of ten questions (8.26 points) against a paired floor of 4.96, then narrows the population to eight
after the period axis is ruled out. `membership-reach.mjs` is the instrument that computes how many
of those eight are reachable at *ideal* execution from the rows the reader already wrote down. If it
mis-decodes a row, the ceiling it reports is not a ceiling and the "priced out" verdict is unsound.
The predicates are deliberately a lower bound, so over-permissive decoding is the dangerous
direction: it would manufacture reach this mechanism cannot buy.

## Bug A — a money delta was priced by a number inside the item name

`magnitude(row, monetary)` took the first number anywhere on the row:

```js
const match = /\$?\s?(\d[\d,]*(?:\.\d+)?)/.exec(String(row));
```

The `$` was optional and not bound to the number that followed it. A row such as

```
3-bedroom townhouse in Brookside | event raised over $5,000; user helped organize | 2023/05/20
```

starts with a room count and ends with a date. A left-to-right scan returned `3`, so a `$5,000`
attribution delta was priced as `−3`. The archived `d851d5ba` did not expose this because its amount
is the first number on the row; the defect is latent until a monetary row carries a leading count.

The fix reads the number attached to the currency sign when one is present and falls back to the
first number only when the row carries no currency:

```js
const money = /\$\s*(\d[\d,]*(?:\.\d+)?)/.exec(text);
const match = money ?? /(\d[\d,]*(?:\.\d+)?)/.exec(text);
```

## Bug B — a diacritic turned one proper noun into two

`contentTokens` filtered to ASCII before comparing item strings:

```js
.replace(/[^a-z0-9$£€.,\s-]/g, ' ')
```

`Zoë's wedding` lost the `ë` to whitespace and became tokens `{zo, wedding}`, while
`Zoe's wedding in Paris` produced `{zoe, wedding, paris}`. The `identity` predicate, which merges a
relation named twice, could not see that these are one wedding, so reach was understated for any
gold whose name carries an accent. The fix normalises to NFD and drops combining marks before the
existing ASCII filter:

```js
.normalize('NFD')
.replace(/[\u0300-\u036f]/g, '')
```

## Verification

Three assertions were added to the tool's `--self-test`: the money row reads `5000`, a currency-less
row still reads its first number (`3`), and `Zoë's wedding` yields the token `zoe`. Before the fixes,
`--self-test` reported exactly two `FAIL` lines and one `ok`; after, all 19 checks pass. Two reverse
mutations — restoring each old expression in turn — failed exactly the one assertion belonging to
that fix while the other stayed green, then restoration returned to green. `test_membership_reach_args.py`
(3 tests) still passes. The archived `d851d5ba`-shaped monetary row decodes to the same value before
and after, so the §201 pricing verdict is unchanged.

Two further audit findings were recorded rather than changed: the `boundary` anchor `[^?.]+` can
swallow `and after ...` in a "before and after" question, and `ACT`'s `{1,80}?` bound can fall back to
a date field on an over-long act. Both depend on specific wording and both sit inside the deliberately
conservative lower-bound predicates on an axis already priced out in §201; widening or truncating
them without a paired reading would change a settled census, which this campaign does not do without
evidence.

No scorer, prompt, workflow or export changed. R2 path A stays frozen.
