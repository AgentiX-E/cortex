#!/usr/bin/env python3
"""A deterministic driver for the system-under-test protocol.

## Why this exists beside `mem0_driver.py`

Two reasons, and the second is the one that pays.

**It is the protocol's executable specification.** A protocol document is a claim about a conversation, and the
only way to find out whether it is a *possible* conversation is to hold both ends. This driver is the smallest
one that is honest about all five operations, so every parent-side test runs with no competitor, no network, no
key and no cost.

**It is the floor arm.** Its ranking is lexical overlap over the turns it was given, which is the same idea as
`LexicalProvider` — so a run that includes both should produce the same recall *order* and different numbers only
where the driver's protocol round-trip loses something. When they disagree, the disagreement is about this
protocol rather than about anyone's memory system, which is exactly what a floor is for.

## What it deliberately does not do

No stemming, no IDF, no embeddings, no LLM. Every one of those would make this driver a competitor, and a
competitor that exists only to be beaten is not a measurement. It reports `build: "none"` and says in its notes
that it is a reference implementation.
"""

from __future__ import annotations

import json
import math
import os
import re
import sys
from typing import Any

NAME = "reference/lexical"
VERSION = "1.0.0"

_TOKEN = re.compile(r"[a-z0-9]+")


def terms(text: str) -> set[str]:
    """The token set the ranking is over.

    Lower-cased and split on anything that is not alphanumeric. No stemming: the point of the floor is that a
    reader can reproduce it by hand.
    """
    return {token for token in _TOKEN.findall(text.lower()) if len(token) > 1}


class Store:
    """Every turn this driver has been given, in arrival order."""

    def __init__(self) -> None:
        self.entries: list[tuple[str, int | None]] = []

    def reset(self) -> None:
        self.entries = []

    def ingest(self, sessions: list[dict[str, Any]]) -> dict[str, Any]:
        turns = 0
        skipped: list[str] = []
        # Deliberate loss, off by default, so that the parent's handling of a partial ingest is testable without
        # corrupting a fixture. Nothing in a real comparison sets this; the test that does is
        # `test_the_report_names_what_ingest_could_not_take`, which exists because a run scored `0.0%` while its
        # ingest was failing on every session and the number carried none of that.
        refuse_first = int(os.environ.get("STUB_SKIP_FIRST", "0") or "0")
        for position, session in enumerate(sessions):
            content = session.get("turns") or []
            if position < refuse_first:
                skipped.append(f"session {session.get('id', '?')} was refused by STUB_SKIP_FIRST")
                continue
            if not content:
                # An empty session is not an error, but it is not silent either: a corpus whose sessions arrive
                # empty is a parsing failure upstream and the count is the only place it shows.
                skipped.append(f"session {session.get('id', '?')} had no turns")
                continue
            at = session.get("at")
            for turn in content:
                self.entries.append((str(turn.get("content", "")), at))
                turns += 1
        return {"sessions": len(sessions) - len(skipped), "turns": turns, "skipped": skipped}

    def search(self, query: str, limit: int) -> dict[str, Any]:
        wanted = terms(query)
        scored: list[tuple[float, int, str, int | None]] = []
        for position, (text, at) in enumerate(self.entries):
            overlap = wanted & terms(text)
            if not overlap:
                continue
            # Length-normalised so a long turn cannot win by containing more words, which is the difference
            # between a lexical baseline and a bag of text.
            score = len(overlap) / math.sqrt(max(len(terms(text)), 1))
            # `-position` keeps the sort total: two turns with the same score stay in arrival order, so two runs
            # over one corpus produce one order.
            scored.append((score, -position, text, at))
        scored.sort(reverse=True)
        return {
            "hits": [
                {"text": text, "score": round(score, 6), **({"at": at} if at is not None else {})}
                for score, _, text, at in scored[:limit]
            ]
        }


# `STUB_ANSWERS=1` turns this driver into the reference implementation of the **other** half of the protocol: a
# system that writes its own answer. It exists because `answer` is an optional operation, and an optional operation
# with no executable example is a paragraph rather than a contract -- the parent's branch would be tested only by
# the two real drivers, each of which needs a vendor package, a key and a bill.
#
# The answer is deterministic text, not a model call: a reference implementation that called a model would be a
# competitor, and the point of this one is that its output can be predicted from its input by hand.
ANSWERS = os.environ.get("STUB_ANSWERS", "0") not in ("", "0", "false", "False")

# A refused answer still spends a model call. Real self-answering drivers (Mem0/MemCog/Mastra) carry
# usage on their `ok: false` response, so the parent must price a failed question too. This switch lets
# the reference driver reproduce that shape without a vendor key or a bill: it returns a refusal that
# still reports usage, so the parent-side cost column can be tested for the case it used to drop.
REFUSE_ANSWERS = os.environ.get("STUB_REFUSE_ANSWERS", "0") not in ("", "0", "false", "False")

# The same fact for `search`: a retrieval system can spend a model call to rewrite a query and then refuse it,
# and it carries that usage on its `ok: false` response. The parent's `search()` used to push the refusal and
# return an empty list without calling `noteUsage`, so a run whose searches were all refused printed a free
# arm for billed work. This switch reproduces that response shape with no vendor key or bill.
REFUSE_SEARCH = os.environ.get("STUB_REFUSE_SEARCH", "0") not in ("", "0", "false", "False")

# A driver whose embedder cache reports its counters on `shutdown` (every real embedding driver does): the parent
# has to keep that response or the reuse rate and the billed embedding tokens never reach the artifact. Fixed
# numbers so the assertion can be exact and no endpoint is involved.
EMBED_CACHE = os.environ.get("STUB_EMBED_CACHE", "0") not in ("", "0", "false", "False")
STUB_EMBED_CACHE = {
    "cacheHits": 7,
    "embedderCalls": 3,
    "served": 10,
    "reuseRate": 0.7,
    "stored": 3,
    "upstreamCalls": 3,
    "promptTokens": 1234,
    "unpricedCalls": 0,
}


def handle(store: Store, request: dict[str, Any]) -> dict[str, Any]:
    op = request.get("op")
    if op == "manifest":
        return {
            "ok": True,
            "name": NAME,
            "build": "llm" if ANSWERS else "none",
            "version": VERSION,
            **({"answers": True} if ANSWERS else {}),
            "notes": (
                "reference implementation of the SUT protocol with a self-answering generator; deterministic text, "
                "no model"
                if ANSWERS
                else "reference implementation of the SUT protocol; lexical overlap, no model, no vectors"
            ),
        }
    if op == "reset":
        store.reset()
        return {"ok": True}
    if op == "ingest":
        return {"ok": True, **store.ingest(list(request.get("sessions") or []))}
    if op == "search":
        limit = int(request.get("limit") or 0)
        if limit <= 0:
            return {"ok": False, "error": "search needs a positive limit"}
        if REFUSE_SEARCH:
            query = str(request.get("query") or "")
            usage = {
                "calls": 1,
                "prompt_tokens": len(query) // 4,
                "completion_tokens": 8,
            }
            return {"ok": False, "error": "the reference driver refused this search", "usage": usage}
        return {"ok": True, **store.search(str(request.get("query") or ""), limit)}
    if op == "answer":
        # Deliberately *not* the gold answer: this driver must be able to be wrong, or the judge path it exercises
        # would only ever be seen accepting.
        query = str(request.get("query") or "")
        usage = {
            "calls": 1,
            "prompt_tokens": len(query) // 4 + len(store.entries),
            "completion_tokens": 12,
        }
        if REFUSE_ANSWERS:
            return {"ok": False, "error": "the reference driver refused this question", "usage": usage}
        return {
            "ok": True,
            "answer": f"the reference driver read {len(store.entries)} turns and answers {query!r} with nothing",
            # A counter that moves with the work, so the parent's usage passthrough has something real to carry.
            "usage": usage,
        }
    if op == "shutdown":
        return {"ok": True, **({"embedCache": dict(STUB_EMBED_CACHE)} if EMBED_CACHE else {})}
    return {"ok": False, "error": f"unknown op {op!r}"}


def main() -> int:
    store = Store()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError as error:
            print(json.dumps({"ok": False, "error": f"request is not JSON: {error}"}), flush=True)
            continue
        response = handle(store, request)
        print(json.dumps(response), flush=True)
        if request.get("op") == "shutdown" and response.get("ok"):
            return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
