# System-under-test protocol

A competitor's memory system is not a library this repository can import: it has its own language, its own
dependencies and its own idea of what a store is. What it has in common with ours is three operations. This
protocol is those three, and it exists so that "run their code" is a configuration rather than a rewrite.

## Why a subprocess and not an import

Every competitor worth measuring ships a Python package with pinned transitive dependencies, and two of them
in one environment is a weekend. A process boundary keeps each system in its own interpreter, lets one be a
different Python version from another, and makes a crash a *reported failure* instead of a stack trace that
aborts the whole comparison. The cost is serialisation, and the payloads here are text.

## Transport

Newline-delimited JSON over **stdio**. The parent writes one request object per line to the child's stdin; the
child writes exactly one response object per line to stdout. Anything the system wants to log goes to **stderr**,
which the parent captures and keeps — a system that prints progress to stdout cannot corrupt the channel, and a
system that prints it to stderr does not lose it.

One request, one response, in order. No batch, no pipelining, no request ids: the parent is single-threaded and
the only thing an id would buy is the ability to get the ordering wrong.

## Requests

```jsonc
{"op": "manifest"}
{"op": "reset"}
{"op": "ingest", "sessions": [{"id": "...", "at": 1685000000000, "turns": [{"role": "user", "content": "..."}]}]}
{"op": "search", "query": "...", "limit": 10, "asOf": 1685000000000}
{"op": "shutdown"}
```

## Responses

Success is `{"ok": true, ...}`; failure is `{"ok": false, "error": "<one line>"}`. **A failure is a valid
response**, not a broken pipe: the parent has to be able to record "the system refused this question" separately
from "the system returned nothing", because those are different claims about it.

| op | success payload |
| --- | --- |
| `manifest` | `{"name": "...", "build": "llm" \| "embedding" \| "none", "version": "...", "notes": "..."}` |
| `reset` | `{}` |
| `ingest` | `{"sessions": <int>, "turns": <int>, "accepted": <int>, "skipped": ["<reason>", ...]}` |
| `search` | `{"hits": [{"text": "...", "score": <number?>, "at": <epoch ms?>}]}` |
| `shutdown` | `{}` — the child then exits 0 |

`manifest` is required and is asked once, before anything else. It is what makes a result quotable: the report
prints `name`, `build` and `version` beside the score, so a number never again leaves its system — the failure
this repository has recorded three times.

`ingest` reports what it could not take. An ingest that silently drops a tenth of the corpus produces a score
that reads as a retrieval failure, and the first question anyone asks is whether the history was even loaded.

`sessions` and `accepted` are two numbers because a caller can ask two questions. `sessions` is what the store
holds **now** -- one per distinct id, never one per call. `accepted` is what **this call** took, which is the
number a caller needs when it sends a batch and gets back ids. They agree only on a store nobody has written
to; a caller that reads the first as the second agrees on its first batch and is short on every batch after
it. That is not hypothetical -- it is the second session of every MemoryBench question, and it read as
slowness for two rounds.

`search` must return **at most** `limit` hits, best first, and must not generate an answer. Generation belongs to
the one reader every system shares; a system that answers inside `search` would be measured on its prompt as
well as its retrieval and the two would be inseparable.

## Failure semantics the parent enforces

| condition | parent's verdict |
| --- | --- |
| exit code ≠ 0 | the run fails, naming the exit code and the tail of stderr |
| no response within the timeout | the run fails, naming the op and the timeout |
| a line that is not JSON, or has no `ok` | the run fails, quoting the first 200 bytes |
| `{"ok": false}` | recorded per question; **not** a run failure |
| `search` returns more than `limit` hits | the run fails — the contract is the ceiling |

The third row is the one that matters: a driver that prints a banner to stdout is a common shape, and the
parent must say so rather than silently skipping its first line.

## Cost classes, and why they are in the manifest

`build` is `llm` when the store itself is built by a model (extraction, consolidation), `embedding` when only
vectors are computed, `none` when the index is lexical. It is not a quality ranking — it is the cost side of the
ledger, and it is what lets a run be refused before it starts: a `llm` system on 500 questions x ~550 turns is
~275,000 model calls, which is not a comparison, it is a bill.

The driver decides its own class and says so. A parent that guessed would be guessing about someone else's
architecture.

## Resolution: the name is not the product

A competitor's name is a search key, not an address. Two of the four runners in the availability census cannot be
installed by name, and one of them installs something else entirely:

| what you ask for | what you get, 2026-11-07 | the consequence |
| --- | --- | --- |
| `pip install letta` | **Letta Code** 0.34.12 — module `letta_code`, a terminal agent from `letta-ai/letta-code` | a run of the wrong product, reported under the name of the one MemStrata measured at 438/500 |
| `pip install letta-nightly` | the V1 memory server (0.11.5 on PyPI), which is not `main` either | a second, different shipped state |
| `github.com/letta-ai/letta` @ `main` | 15 files of documentation pointing at `letta-code` | nothing to build |
| `github.com/letta-ai/letta` @ tag `0.16.8` | the retired V1 API server (`letta/server/rest_api/…`) | **the only tree that contains what the published arm ran** |

So every driver names an artifact rather than a package: a tag, a commit or a version pin, in the manifest's
`notes`. `letta_driver.py` additionally refuses at startup when the endpoint has no `/v1/archives/` route, because
that is the successor product's shape and a number from it is not comparable with a number from the archived one.
Refusing to run is the correct outcome: a run of the wrong system is worse than no run, since the number survives
the mistake and the confession does not.

The same rule caught `frdel/agent-zero` earlier — a general agent framework that a search for "Agent Zero Memory"
returns, and that is not the system reporting 95.60%. Two name collisions in one census is not bad luck; it is
what a field with no registry looks like, and it is why `manifest` is mandatory and why its `version` is quoted
beside every score.

## The optional fourth operation, for systems where retrieval and reasoning are one act

Three of the systems in this census return a ranked list. Two do not: **MemCog** navigates a store with tool calls
until it can answer, and **Mastra's observational memory** compresses a window and replies from the compression.
Neither has a retrieval endpoint to hand to a shared reader.

Forcing them into `search` would fail in one of two ways, and both are worse than a refused comparison:

* discarding the multi-step behaviour and returning the pages the agent happened to read, which measures a system
  nobody ships;
* running the shared reader over those pages as well, which bills the system for a reader it does not use and
  measures **two** models' worth of behaviour while attributing the result to one.

So the protocol grew one optional operation. It is optional in the manifest and in the parent: a driver that does not
declare it is read by the shared reader exactly as before, and the byte-identity of that path is asserted in
`harness.test.ts` rather than assumed.

```jsonc
{"op": "answer", "query": "...", "askedAt": "2023/05/25 (Thu) 06:13"}
```

| op | success payload |
| --- | --- |
| `answer` | `{"answer": "...", "usage": {"calls": 12, "prompt_tokens": 48120, "completion_tokens": 903}}` |

`askedAt` is the question's date **as the corpus spells it**, not a rendering of an epoch: MemCog's generation prompt
is `Current Date: {date}` taken verbatim from the instance, and reformatting it would change the prompt the authors'
own harness produces.

A manifest that declares `answers: true` must also declare `build: "llm"`. The parent refuses the pair otherwise,
because a self-answering system spends a model call per question and `embedding` is the cost class a budget sweep
reads as cheap.

### What a number from this operation may be compared with

The judge is still shared, so accuracy stays a measurement of answer correctness. The **reader** is not shared, so
the comparison has a different shape, and `ProviderScore.answerer` records which one it is:

| `answerer` | what a row may be subtracted from |
| --- | --- |
| `shared` | any other `shared` row in the same run |
| `self` | nothing, without stating that the gap is *reader plus memory* |
| `none` | nothing — the arm was not read |

This is the whole reason the field exists. Mastra publishes the same memory system at **84.23 with `gpt-4o`** and
**94.87 with `gpt-5-mini`**; a table that put a `self` row one line above a `shared` row and printed both totals
would invite exactly the subtraction those 10.64 points forbid.
