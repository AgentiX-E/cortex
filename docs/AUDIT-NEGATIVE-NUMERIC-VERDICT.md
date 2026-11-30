# Audit: a negative answer must be graded by the number it states, sign included

## 1. The defect

`numericAnswerVerdict` answers counting questions arithmetically before deferring to the LLM
judge. It has two readers of a number:

- `extractLeadingNumber` decides **whether** the gate applies, with the pattern
  `/^\$?\s*(-?\d[\d,]*(?:\.\d+)?)/` — the leading minus is optional, so `-5` is read as `-5`.
- `statedNumbers` decides **what the answer is compared by**, and its docblock promises it takes
  "the same shape `extractLeadingNumber` accepts." Its pattern was `/\d[\d,]*(?:\.\d+)?/g` — no
  minus.

The two disagreed. `numericAnswerVerdict` returns `statedNumbers(predicted).includes(e)`. For a
negative gold and an identical negative answer:

```
extractLeadingNumber('-5') === -5        // gate applies
statedNumbers('-5')        === [5]       // sign lost
[5].includes(-5)           === false     // identical answer scored WRONG
```

A local probe confirmed it: `numericAnswerVerdict('How much below zero?', '-5', '-5')` returned
`false`, while the same call with `5` against `5` returned `true`. This violates the gate's own
invariant, already pinned by the test `is a no-op for an answer whose leading number is its only
number`: for a single-number answer, the verdict must equal
`extractLeadingNumber(predicted) === extractLeadingNumber(expected)`. It was false for every
negative number.

## 2. Why nothing published moved

No gold in the current LongMemEval or LoCoMo distributions is a negative counting answer (scanned
both datasets: zero negative `answer` values among the counting questions). So the defect was
latent — it changed zero archived verdicts and no published accuracy. It would surface on the
first counting question whose answer is signed (temperature change, a negative balance, a
below-zero reading). Fixing it now is cheap and carries no regression to any published number.

## 3. The repair, under strict TDD

1. Added a red test `grades a negative answer by the number it states, sign included`, asserting
   identical negatives are correct, distinct negatives are wrong, a negative total among its own
   operands is accepted, and a wrong signed total is rejected. It failed with
   `expected false to be true`.
2. Changed `statedNumbers` to `/-?\d[\d,]*(?:\.\d+)?/g`, aligning it with
   `extractLeadingNumber`'s grammar and with its own docblock.
3. Added a boundary guard: a subtraction written with spaces (`440 ... - 250 ... = 190`) must
   still read `190` as the total and `690` as wrong — the minus is adjacent-only, so `- 250`
   (with a space) yields the operand `250`, not a phantom `-250`. This keeps the archived ledger
   from run `38985220145` byte-identical.
4. Reverse mutation: restoring the old no-minus pattern made the red test fail again; restoring
   the fix returned the full file to 63/63 green. Prettier clean.

The widening is monotone in the same sense as the earlier ledger repair: it only ever accepts
answers that state the gold, and it cannot reject anything the old rule accepted. Deferral is
untouched — an answer that does not lead with a number still reaches the judge.
