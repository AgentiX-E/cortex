# The thinking trace is transport, not an answer

Run `46416614554`, question `c18a7dc8`. The gold is `7`; the reader answered:

```
Step 1 — identify the numbers this question needs, one per line: what each number means, and the
number itself. Identify only the numbers the question compares or combines, ...
EVIDENCE:
Session 1
1. [2023/05/20 (Sat) 01:39] user: Ok let's combine recruit and hire into one section going forward.
...
QUESTION: How many years older am I than when I graduated from college?</think>INSUFFICIENT_EVIDENCE
```

That is 48,257 characters, and 48,440 was the prompt. The model copied its prompt back, closed a
thinking trace, and appended its decision on the same line as the prompt's final `QUESTION:` sentence.

Both answer readers then treated the trace as content, and each failed in its own way:

| reader | what it returned | why |
| --- | --- | --- |
| `cortex-memory` `parseAnswer` | **47,808 characters** | `afterLastStepHeading` found `Step 1 —` on line 1 and returned everything below it |
| `cortex-eval` `parseAggregationAnswer` | `QUESTION: how many?</think>UNANSWERABLE` | `lastNonEmptyLine` returned the prompt's closing line with the token glued on |

Neither returned a decline. `isAbstention` compares the deciding line to the token, and the marker
made that comparison false, so the bare-decline retry -- which exists to repair exactly this -- never
armed.

## Why the marker is transport

`openai-compatible.ts` reads `choices[0].message.content` and nothing else, deliberately: a field no
provider guarantees cannot be the one the parse depends on. Providers that run a reasoning model
therefore differ on where the trace goes. Some return it in a separate `reasoning_content`; others
append it to `content`, closed by `</think>`. The arm that produced this artifact configures
`glm-4.6` with `thinking: enabled` on the `multi-session` and `temporal` routes, and its provider is
of the second kind.

Everything before the marker is the model talking to itself. Only what follows is addressed to the
reader. That is the same distinction `stripWrapper` already draws for quotes and markdown emphasis:
presentation around an answer is not part of it.

## The repair

One rule, in both readers, applied before any line rule runs:

```ts
const THINKING_TRACE_END = '</think>';

function afterThinkingTrace(raw: string): string {
  const end = raw.lastIndexOf(THINKING_TRACE_END);
  return end === -1 ? raw : raw.slice(end + THINKING_TRACE_END.length);
}
```

The **last** marker, because a trace may quote the tag while explaining the protocol; splitting at the
first would return the rest of the trace.

The two readers keep their own contracts. `parseAnswer` distinguishes a blank answer (`''`) from a
decline (`null`), because this package's metrics rest on that difference, and a model that stopped
after reasoning made no decision about the question -- so a trace with nothing after it reads `''`.
`parseAggregationAnswer` renders silence as `null` on both sides and so needs only the unwrap.

## Why this cannot move a published number

It fires only on a marker a provider has to emit. 120 of that run's 121 multi-session records carry
no marker, and neither do the runs published before it. Measured on the artifact:

| | count |
| --- | --- |
| records with the marker | 1 of 121 |
| records whose `rawOutput` exceeds 5,000 characters | 1 of 121 |
| records whose `answer` exceeds 2,000 characters | 1 of 121 |
| `answer` length, median / p99 across the run | 2 / 178 characters |

One record, and it is the record whose answer was a prompt. The scarcity is why the defect survived
five increments of reading the artifact: the run's aggregate numbers are dominated by records that
carry no marker at all.

## What the affected question teaches, and what it does not

With the marker unwrapped, `c18a7dc8` reads as a decline, and a decline is the correct reading: the
reply identified no usable pair of numbers. That does not make the question answerable, and it does
not move accuracy -- it was wrong before and it is wrong now, for a reason the artifact can finally
state.

The same is true of `d905b33f`, whose gold is `20%`. The window carries a `20%`, and it is a **jeans
discount code** three sessions away from the book; the book itself is priced at `$30` in one turn and
bought for `$24` in another, with no sentence naming them as the same book. `AUDIT-NUMERIC-CENSUS.md`
counted that literal as delivery and drew the wrong conclusion from it. The corrected rule -- search
the turns the gold annotation named, not the window -- reads zero quotation questions among the six
refusals, which is what reading each one shows.
