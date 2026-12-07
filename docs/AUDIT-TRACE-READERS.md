# One reply, three readers, and the trace only one of them unwrapped

`AUDIT-THINKING-TRACE.md` fixed `parseAnswer` and `parseAggregationAnswer` so that a provider-inlined
reasoning trace is unwrapped before either parser's line rules run. The fix was applied to the two
functions that **produce an answer**. It was not applied to the two functions that **classify a
reply**, and they read the same string.

## What each reader returns on the same reply

The reply is the shape `46416614554` produced on `c18a7dc8`: a trace, the marker, then a decision.

| input                                  | `parseAnswer`    | `isBareDecline` | `classifyReply`   |
| -------------------------------------- | ---------------- | --------------- | ----------------- |
| `INSUFFICIENT_EVIDENCE`                | `null` (decline) | `true`          | `'bare-decline'`  |
| `…trace…</think>INSUFFICIENT_EVIDENCE` | `null` (decline) | **`false`**     | **`'committed'`** |

The second row is transport, not a different reply: the model declined in both. Two readers disagree
about it, and the disagreement is not academic. `bare-decline-retry.test.ts` measures the population
the retry exists for (**30 of 45 wrong declines** on the shipped arm are that bare token), and the
retry is armed by `isBareDecline`. On a run whose provider inlines its trace, **every one of those
declines is invisible to the retry**, and nothing in the artifact says so.

## Why this is a defect in a doctrine, not in a rule

`abstention-recovery.ts` states the doctrine itself, above the predicate that broke it:

> `parse.ts` already owns the answer to "which part of a reply is presentation", and two
> implementations of that question is how the two layers came to disagree — so this imports the
> function instead of restating the pattern.

The import was real and the doctrine was met on **one axis**: labels and wrappers, through
`stripDecoration`. `afterThinkingTrace` is the second axis, and it existed in `parse.ts` as a
module-private function, so no other reader could apply it. The sentence was true of the file it was
written in and false of the file it described.

That is why the repair is an export rather than a second implementation. `afterThinkingTrace` is now
public, `isBareDecline` calls it, and `classifyReply` calls it once at the top so that all four of its
kinds read one reply rather than one reply and one transport. The function is idempotent — a second
call finds no marker — so the nested call inside `parseAnswer` costs nothing and no caller has to know
which of the three already unwrapped.

## The third reader, on the eval side

`cortex-eval`'s `detectBareAbstention` arms the same retry from the harness side, and it had the same
hole: it read `raw.trim()` while `parseAggregationAnswer` beside it unwrapped first. A traced bare
decline therefore parsed as a decline and classified as _not_ bare — the harness asking "is this a
skip?" of a reply its own parser had already called a refusal.

## What the fix changes, in bytes and in behaviour

| surface                                                   | before            | after                                    |
| --------------------------------------------------------- | ----------------- | ---------------------------------------- |
| `parseAnswer` / `parseAggregationAnswer`                  | already unwrapped | unchanged                                |
| `isBareDecline` on an untraced reply                      | unchanged         | unchanged — no marker, nothing to unwrap |
| `isBareDecline` on a traced bare decline                  | `false`           | `true`                                   |
| `classifyReply` on a traced refusal longer than 120 chars | `'committed'`     | `'prose-decline'`                        |
| any archived number                                       | —                 | **unchanged**                            |

The last row is the one that matters for the record. The repair changes **which repairs arm**, not
which answers were scored: an archived artifact's `answer` field was written by `parseAnswer`, which
already unwrapped, and the retry's decision is not in the artifact. The 121-question reading of
`46416614554` (82.64%) and the 500-question reading (91.25%) both stand. What changes is the next run:
on `c18a7dc8` the bare retry now arms, which is one consultation on one question.

The `prose-decline` row is the same defect read from the other side. `MAX_REFUSAL_CHARS` is 120 on
purpose — a refusal is a sentence, not an essay — and a trace in front of the sentence spends that
bound on transport, so a traced `Cannot be determined` was 600 characters, never matched
`REFUSAL_OPENER`, and classified as an answer. The bound is right and the input was wrong.

## Tests

`packages/cortex-memory/src/__tests__/thinking-trace-classification.test.ts` — 7 assertions:

1. a plain and a traced bare decline are both bare, and `parseAnswer` agrees about both;
2. `classifyReply` calls both `'bare-decline'` — the kind `reviewBareDecline` exists for;
3. a traced `**Answer: INSUFFICIENT_EVIDENCE**` is bare, which is both axes at once;
4. a traced answer is not bare, and the parser returns the answer;
5. a trace with nothing after it is an **answer**, not a decline (the package's rule);
6. a trace that quotes the marker is read from the **last** marker, as `parseAnswer` reads it;
7. a traced refusal longer than the refusal bound is a `prose-decline`.

`packages/cortex-eval/src/__tests__/natural-language-memory.test.ts` — 2 assertions: the traced
abstention is null to the parser and bare to the predicate, and a trace that goes on to answer is
still cleared.

Three reverse mutations, each killing the assertions it should: removing the unwrap from
`isBareDecline` (3 failures), from `classifyReply` (1), and from `detectBareAbstention` (1).

## What this does not do

It does not detect a prompt echo. `classifyReply` has an `'evidence-echo'` kind for a reply that is a
transcript, and it fires on the dump itself rather than on the instruction block above it; the
`c18a7dc8` reply contains both, and what makes it readable at all is the marker. A provider that
inlines a trace **and** echoes the prompt with no marker would still be classified on its first line.
That shape has not been observed, and inventing a rule for it before it appears is the defect
`PREREGISTRATION-CORTEX-MEMORY-ARM.md` §7.3 records four times.
