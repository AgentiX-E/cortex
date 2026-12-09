"""The bridge that lets a competitor's harness read this store: five ops, and the failure that must not be silent.

## Why this file exists

`tools/competitor-sut/PROTOCOL.md` defines the protocol in one direction: a competitor's store as *our* child.
`tools/competitor-adapter/bridge.mjs` is the same protocol in the other direction — this store as *their* child —
and a second implementation of one document is exactly how two protocols drift apart. So the assertions here are
the document's own rows: the five ops, the `{"ok": false}` envelope, and the ceiling on `search`.

## What is deliberately not asserted

The **retrieval quality**. That needs the 500-question corpus and is the run's job, not a unit test's. What is
asserted is that a wrong retrieval cannot be confused with a broken channel: a refusal is `ok: false` with one
line, an empty result is `ok: true` with `hits: []`, and a crash is neither.

## The one structural check on the Python side

Their `Provider` is an ABC, and a subclass missing a method cannot be instantiated — which would be a run that
fails after ingestion. The five names are read out of the AST rather than imported, because importing needs their
tree, and a test that silently skips when their tree is absent is a test that never runs.
"""

from __future__ import annotations

import ast
import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
BRIDGE = REPO / "tools" / "competitor-adapter" / "bridge.mjs"
ADAPTER = REPO / "tools" / "competitor-adapter" / "cortex_adapter.py"


def session(session_id: str, text: str, at: int = 1_685_000_000_000) -> dict:
    return {
        "id": session_id,
        "at": at,
        "turns": [{"role": "user", "content": f"[2023/05/20 (Sat) 03:51] user: {text}"}],
    }


def converse(requests: list[dict | str]) -> list[dict]:
    """Send each request as one line and read one response per line, which is the protocol."""
    payload = "".join(
        (request if isinstance(request, str) else json.dumps(request)) + "\n" for request in requests
    )
    completed = subprocess.run(
        ["node", str(BRIDGE)],
        input=payload,
        capture_output=True,
        text=True,
        timeout=180,
        cwd=REPO,
    )
    assert completed.returncode == 0, completed.stderr
    lines = [line for line in completed.stdout.splitlines() if line.strip()]
    assert len(lines) == len(requests), f"{len(requests)} requests, {len(lines)} responses: {lines}"
    return [json.loads(line) for line in lines]


def test_manifest_names_the_arm_and_its_cost_class() -> None:
    (manifest,) = converse([{"op": "manifest"}])
    assert manifest["ok"] is True
    for field in ("name", "build", "version", "notes"):
        assert isinstance(manifest[field], str) and manifest[field] != "", field
    # `none`, because the ranking signal is term overlap. A wrong cost class is the one field that makes two rows
    # look like they came from the same kind of machine when they did not.
    assert manifest["build"] == "none"
    assert manifest["name"] == "cortex-session"


def test_ingest_reports_what_it_took() -> None:
    responses = converse(
        [
            {"op": "ingest", "sessions": [session("s1", "I adopted a golden retriever named Biscuit.")]},
            {"op": "search", "query": "golden retriever", "limit": 5},
        ]
    )
    ingest, search = responses
    # Five keys, not four: `accepted` is what this call took and `sessions` is what the store holds. They agree
    # here because the store was empty, and they diverge on the second call -- which is the defect that cost
    # four dispatches, documented in `tools/__tests__/test_bridge_ingest_contract.py`.
    assert ingest == {"ok": True, "sessions": 1, "turns": 1, "accepted": 1, "skipped": []}
    assert search["ok"] is True
    assert len(search["hits"]) == 1
    # The timestamp prefix is what the ingest was given, byte for byte: the adapter's job is transport, and a
    # renderer that rewrote the turn would be a second rendering of the corpus.
    assert search["hits"][0]["text"].startswith("[2023/05/20 (Sat) 03:51] user: ")


def test_reset_empties_the_store() -> None:
    responses = converse(
        [
            {"op": "ingest", "sessions": [session("s1", "I adopted a golden retriever named Biscuit.")]},
            {"op": "search", "query": "biscuit", "limit": 5},
            {"op": "reset"},
            {"op": "search", "query": "biscuit", "limit": 5},
        ]
    )
    assert len(responses[1]["hits"]) == 1
    assert responses[2] == {"ok": True}
    # The defect this guards: a store that kept its sessions across containers answers every question from every
    # corpus it has ever seen, which scores well and measures nothing.
    assert responses[3]["hits"] == []


def test_search_honours_the_ceiling_the_protocol_makes_the_caller_s_contract() -> None:
    sessions = [session(f"s{index}", f"the running log of week {index}") for index in range(4)]
    responses = converse(
        [
            {"op": "ingest", "sessions": sessions},
            {"op": "search", "query": "running log", "limit": 2},
        ]
    )
    assert len(responses[1]["hits"]) <= 2


def test_search_drops_only_the_hits_that_match_nothing_when_a_floor_is_set() -> None:
    """Their harness sends a cosine floor; this store's score is term overlap, so only the floor's sign survives.

    `Provider.search` in MemoryBench takes `SearchOptions.threshold` and passes `0.3`, hard-coded. That number is
    a **cosine** similarity, because the providers it was written for return cosine. This store's `score` is
    `lexicalRelevance`: term overlap whose correct answer on LoCoMo sits around `0.3` rather than around `0.9`.

    Comparing the magnitude across the two units erased five of twenty questions on the one scored dispatch that
    has been read: every session of those five scored below `0.3`, and the lowest surviving score anywhere in the
    run was `0.313`. The reader was then handed an empty memory and the run scored `0.65`.

    What is asserted here is the repair: a positive floor means "do not hand me hits that match none of my
    query", which is true in any unit, and a hit that matched *anything* keeps its own score and the caller's
    judgement. So the first case is a floor with no matches (an empty result, not a refusal), the second is a
    floor with a real match, and the third is the case the old magnitude test failed: a hit scoring below the
    floor but above zero survives.

    The floor is not the product's own admission gate either -- `CORTEX_ADAPTER_THRESHOLD` reaches a value gate
    whose maximum is 0.5, and reading one as the other is the same unit error that once made this adapter score
    25.4% recall against a lexical index's 93.6%.
    """
    responses = converse(
        [
            {
                "op": "ingest",
                "sessions": [
                    session("s1", "I adopted a golden retriever named Biscuit."),
                    session("s2", "The boiler was serviced on a Tuesday."),
                    session("s3", "My relationship ended and I am single now."),
                ],
            },
            # No term of this query appears in any session: with no floor, all three come back and all score 0.
            {"op": "search", "query": "capital of Portugal", "limit": 5},
            # The same query under a floor: every hit matches nothing, so the answer is an empty result, not a
            # refusal -- `ok: true` with `hits: []` is how this protocol says "I have nothing".
            {"op": "search", "query": "capital of Portugal", "limit": 5, "threshold": 0.01},
            # And the floor must not be so eager that a real hit disappears with it.
            {"op": "search", "query": "golden retriever", "limit": 5, "threshold": 0.01},
            # The measured case: "relationship status" matches one session weakly (well under a cosine 0.3) and
            # nothing else. Under the old comparison this returned no hits at all, and the question could not be
            # answered from an empty memory.
            {"op": "search", "query": "What is your relationship status today?", "limit": 5, "threshold": 0.3},
        ]
    )
    assert len(responses[1]["hits"]) == 3
    assert [hit["score"] for hit in responses[1]["hits"]] == [0, 0, 0]
    assert responses[2] == {"ok": True, "hits": []}
    assert len(responses[3]["hits"]) == 1
    assert "Biscuit" in responses[3]["hits"][0]["text"]
    assert len(responses[4]["hits"]) == 1
    assert "single" in responses[4]["hits"][0]["text"]
    assert 0 < responses[4]["hits"][0]["score"] < 0.3


def test_a_refusal_is_a_response_and_not_a_broken_pipe() -> None:
    responses = converse(
        [
            {"op": "nonsense"},
            {"op": "ingest", "sessions": [{"turns": []}]},
            "{not json",
            {"op": "manifest"},
        ]
    )
    for refusal in responses[:3]:
        assert refusal["ok"] is False
        assert isinstance(refusal["error"], str) and refusal["error"] != ""
        # One line, because the parent reads one line per response and a second line would desynchronise it.
        assert "\n" not in refusal["error"]
    # The channel survived all three: the fourth response is the manifest again.
    assert responses[3]["ok"] is True


def test_shutdown_answers_and_then_stops() -> None:
    responses = converse([{"op": "shutdown"}])
    assert responses[0] == {"ok": True}


def test_shutdown_ends_the_process_while_the_parent_still_holds_its_pipe() -> None:
    """`break` leaves the loop; it does not end the process, and the difference is a hang with a clean transcript.

    Measured: the MemoryBench adapter's `close()` sent `shutdown`, the bridge answered, and both processes stayed
    alive until they were killed -- because the parent still held the write end of this child's stdin and readline
    kept it referenced. `converse` cannot see this: it closes stdin by construction, so the child exits from EOF
    and the test passes for the wrong reason. This one holds the pipe open on purpose.
    """
    process = subprocess.Popen(
        ["node", str(BRIDGE)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        cwd=REPO,
    )
    try:
        assert process.stdin is not None and process.stdout is not None
        process.stdin.write(json.dumps({"op": "shutdown"}) + "\n")
        process.stdin.flush()
        assert json.loads(process.stdout.readline())["ok"] is True
        # Ten seconds is generous for a process that is already idle; the failure this guards is permanent.
        process.wait(timeout=10)
    finally:
        if process.poll() is None:
            process.kill()
    assert process.returncode == 0


def test_the_python_adapter_defines_every_method_their_abc_requires() -> None:
    tree = ast.parse(ADAPTER.read_text(encoding="utf-8"))
    provider = next(
        node
        for node in tree.body
        if isinstance(node, ast.ClassDef) and node.name == "CortexProvider"
    )
    defined = {
        node.name
        for node in provider.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
    }
    # `runner/types.Provider`'s abstract set, plus the lifecycle this side adds.
    assert {"initialize", "ingest", "await_indexing", "search", "clear", "close"} <= defined
    # `name` and `build` are read by their report: a provider without them is a row with no label.
    assert provider.bases and provider.bases[0].id == "Provider"
