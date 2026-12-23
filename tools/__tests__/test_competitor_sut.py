"""The system-under-test channel: five operations, three verdicts, and the errors that must not be silent.

## What is tested, and what is deliberately not

The reference driver is tested exhaustively because it is the protocol's executable specification: every
parent-side property here holds for any driver, so a competitor added to `DRIVERS` inherits the guarantees.

The Mem0 driver is **not** exercised for correctness of its numbers here — that needs a vendor key and 500
questions, which is the workflow's job. What is asserted is the property that makes a *failed* runner run
diagnosable: a driver that cannot start must produce a `SutFailure` naming the missing package, not a zero.

## Why the error classification is the point

Three things look identical in a score and mean different things:

| what happened | what it means |
| --- | --- |
| the process died | the comparison did not happen |
| the driver answered `ok: false` | the system refused this question |
| the driver answered `hits: []` | the system found nothing |

The first must abort. The second and third must be counted separately. A harness that collapses them produces a
number that reads as "the system retrieved nothing", which is a claim about the system made from a fact about the
plumbing — the exact defect this repository has now recorded four times.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
ADAPTER = REPO / "tools" / "competitor-sut.mjs"
SUT_DIR = REPO / "tools" / "competitor-sut"


def node(script: str) -> dict:
    """Run the adapter's self-test and return what it printed."""
    completed = subprocess.run(
        ["node", str(ADAPTER), script],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert completed.returncode == 0, completed.stderr
    return json.loads(completed.stdout)


def drive(*requests: dict, env: dict[str, str] | None = None) -> list[dict]:
    """Speak the protocol directly, which is how a new driver is expected to be built and debugged."""
    payload = "".join(f"{json.dumps(request)}\n" for request in requests)
    completed = subprocess.run(
        [sys.executable, str(SUT_DIR / "stub_driver.py")],
        input=payload,
        capture_output=True,
        text=True,
        timeout=120,
        env={**({"PATH": "/usr/bin:/bin"} if env is None else env)},
    )
    assert completed.returncode == 0, completed.stderr
    return [json.loads(line) for line in completed.stdout.splitlines() if line.strip()]


def test_round_trip_through_the_adapter() -> None:
    """The five operations over a real process, asserted through the parent a harness would use."""
    result = node("")
    assert result["manifest"]["name"] == "reference/lexical"
    assert result["manifest"]["build"] == "none"
    assert result["hits"] >= 1
    assert "golden retriever" in result["firstHit"]
    # The assertion that matters most: a driver that survives `reset` would make every isolated-mode question
    # after the first one retrieve its predecessor's history, and nothing in the output would say so.
    assert result["afterReset"] == 0
    assert result["refusals"] == 0


def test_manifest_is_the_first_answer_and_carries_a_cost_class() -> None:
    [manifest] = drive({"op": "manifest"})
    assert manifest["ok"] is True
    for field in ("name", "build", "version", "notes"):
        assert isinstance(manifest[field], str) and manifest[field], field
    assert manifest["build"] in {"llm", "embedding", "none"}


def test_ingest_reports_what_it_could_not_take() -> None:
    """An ingest that silently drops sessions produces a score that reads as a retrieval failure."""
    [response] = drive(
        {
            "op": "ingest",
            "sessions": [
                {"id": "s1", "at": 1, "turns": [{"role": "user", "content": "hello there"}]},
                {"id": "s2", "at": 2, "turns": []},
            ],
        }
    )
    assert response["ok"] is True
    assert response["sessions"] == 1
    assert response["turns"] == 1
    assert len(response["skipped"]) == 1 and "s2" in response["skipped"][0]


def test_search_returns_at_most_the_limit_and_orders_by_score() -> None:
    _, response = drive(
        {
            "op": "ingest",
            "sessions": [
                {
                    "id": "s1",
                    "at": 1,
                    "turns": [
                        {"role": "user", "content": "golden retriever named Biscuit"},
                        {"role": "user", "content": "a golden retriever"},
                        {"role": "user", "content": "nothing relevant at all"},
                    ],
                }
            ],
        },
        {"op": "search", "query": "golden retriever Biscuit", "limit": 2},
    )
    hits = response["hits"]
    assert len(hits) == 2
    assert hits[0]["score"] >= hits[1]["score"]
    # The ceiling is a contract: a driver that ignores `limit` is not being compared on the same budget.
    assert all("score" in hit for hit in hits)


def test_a_zero_limit_is_a_refusal_rather_than_an_empty_answer() -> None:
    [response] = drive({"op": "search", "query": "anything", "limit": 0})
    assert response["ok"] is False
    assert "limit" in response["error"]


def test_an_unknown_operation_is_a_named_refusal() -> None:
    [response] = drive({"op": "summarise"})
    assert response["ok"] is False
    assert "summarise" in response["error"]


def test_a_line_that_is_not_json_is_answered_not_ignored() -> None:
    """A driver that prints a banner to stdout must be caught, not silently skipped."""
    completed = subprocess.run(
        [sys.executable, str(SUT_DIR / "stub_driver.py")],
        input="not json at all\n",
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert completed.returncode == 0
    response = json.loads(completed.stdout.strip())
    assert response["ok"] is False
    assert "JSON" in response["error"]


def test_the_adapter_refuses_an_unknown_system_before_spawning_anything() -> None:
    """Naming a competitor that is not wired is an error about configuration, not a run that scored zero."""
    completed = subprocess.run(
        [
            "node",
            "-e",
            "import('./tools/competitor-sut.mjs')"
            ".then(async (m) => { try { await m.createSutProvider({ driver: 'nope' }); }"
            " catch (error) { console.log(error.name + ': ' + error.message); process.exit(0); }"
            " process.exit(1); })",
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert completed.returncode == 0, completed.stderr
    assert "SutFailure" in completed.stdout
    assert "known:" in completed.stdout


def test_a_driver_that_cannot_start_names_its_missing_package() -> None:
    """The property that makes a red runner job readable instead of mysterious.

    `mem0_driver.py` needs a vendor key and, for some embedders, a package. When it cannot start, the parent has
    to say *what* was missing, quoting the driver's own stderr — because "the comparison did not happen" and
    "Mem0 scored nothing" must never be the same output.
    """
    if subprocess.run(
        [sys.executable, "-c", "import mem0"], capture_output=True
    ).returncode != 0:
        pytest.skip("mem0 is not installed in this environment")

    completed = subprocess.run(
        [
            "node",
            "-e",
            "import('./tools/competitor-sut.mjs')"
            ".then(async (m) => { try { await m.createSutProvider({ driver: 'mem0',"
            " env: { MEM0_EMBEDDER: 'fastembed' } }); }"
            " catch (error) { console.log(error.name); console.log(error.message); process.exit(0); }"
            " process.exit(1); })",
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert completed.returncode == 0, completed.stderr
    assert "SutFailure" in completed.stdout
    # Either the manifest could not be produced (no key) or the fastembed module is missing; both are named.
    assert any(token in completed.stdout.lower() for token in ("fastembed", "key", "could not describe itself"))


def test_harness_runs_the_sut_as_one_more_arm() -> None:
    """The wiring that makes requirement 7 a configuration rather than a fork of the harness.

    Three things have to be visible in the printed table for the row to be quotable, and this asserts all three:
    the arm appears with its own name, its `build` cost class travels with the row, and the manifest — which says
    *which* configuration produced it — is printed before any number.
    """
    completed = subprocess.run(
        ["node", str(REPO / "tools" / "competitor-harness.mjs"), "--sut", "reference", "--limit", "3"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert completed.returncode == 0, completed.stderr
    out = completed.stdout
    assert "system under test: reference/lexical" in out
    assert "build=none" in out
    # The row itself, in the provider table: a manifest without a row would mean the arm was described and never
    # run, which is the failure mode a print-only "supported competitor" would have.
    rows = [line for line in out.splitlines() if line.startswith("reference/lexical")]
    assert rows, out
    assert "100.0%" in rows[0]
    # And the two counts that a score cannot carry.
    assert "0 refusal(s)" in out


# ---------------------------------------------------------------------------------------------------------------
# The instrument defects found on run 40519523383, asserted so they cannot return.
#
# That run printed `mem0  embedding  0.0%  0.0%  0.000  0`. It looked like a retrieval result and it was not one:
# mem0's FAISS store built a 1536-dimension index (its default) and received 1024-dimension vectors from the
# embedder this driver configured, so `faiss.SearchParametersIVF`'s `assert d == self.d` failed on every
# `add` — inside `ingest`, where the driver caught it per session and reported it as `skipped`, which nothing
# read. The store stayed empty; every `search` then failed on the same assertion and was counted as a refusal.
# Two independent defects had to line up to turn "misconfigured index width" into "the competitor retrieves
# nothing", and both are pinned below.
# ---------------------------------------------------------------------------------------------------------------


def load_mem0_driver(monkeypatch: pytest.MonkeyPatch, fake_memory: object | None = None):
    """Import `mem0_driver` against a stand-in `mem0` package.

    The real package is a 350 kB wheel plus faiss, and importing it would test pip rather than this driver. The
    driver's own logic — which dimension it declares, what it does when every session is refused — is what the
    two tests below are about, and that logic does not need the vendor's vectors.
    """
    import importlib.util
    import types

    stub = types.ModuleType("mem0")
    stub.Memory = fake_memory if fake_memory is not None else type("Memory", (), {})
    monkeypatch.setitem(sys.modules, "mem0", stub)

    path = SUT_DIR / "mem0_driver.py"
    spec = importlib.util.spec_from_file_location("mem0_driver_under_test", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize(
    ("declared", "store"),
    [("1024", "faiss"), ("256", "faiss"), ("768", "qdrant")],
)
def test_mem0_tells_the_vector_store_the_width_it_will_receive(
    monkeypatch: pytest.MonkeyPatch, declared: str, store: str
) -> None:
    """A store left at its own default silently rejects every vector of a different width.

    The width is a fact about the embedder, and the store is the only other party that needs it, so the assertion
    is that the two agree for whatever the environment declared — not that some particular number is hard-coded.
    """
    driver = load_mem0_driver(monkeypatch)
    monkeypatch.setenv("MEM0_EMBEDDER", "openai")
    monkeypatch.setenv("MEM0_VECTOR_STORE", store)
    monkeypatch.setenv("MEM0_EMBEDDING_DIMS", declared)
    monkeypatch.setenv("ZHIPU_API_KEY", "not-a-real-key")

    config, notes = driver.build_config()

    assert config["vector_store"]["config"]["embedding_model_dims"] == int(declared), config
    assert config["embedder"]["config"]["embedding_dims"] == int(declared), config
    assert notes["embedder"]["dims"] == int(declared)


def test_mem0_refuses_a_run_whose_ingest_took_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    """Zero sessions stored is a broken comparison, and a broken comparison is not a score of zero.

    Per-session skipping is right — one malformed session should not lose the other four hundred — but when
    *every* session is refused the run has measured nothing, and the parent has to be told so it can abort instead
    of printing a row.
    """

    class Refusing:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        @classmethod
        def from_config(cls, _config):
            return cls()

        def add(self, *_args, **_kwargs):
            raise AssertionError  # the exact exception faiss raised, message and all

        def reset(self) -> None:
            pass

    driver = load_mem0_driver(monkeypatch, fake_memory=Refusing)
    monkeypatch.setenv("MEM0_EMBEDDER", "openai")
    monkeypatch.setenv("MEM0_EMBEDDING_DIMS", "1024")
    monkeypatch.setenv("ZHIPU_API_KEY", "not-a-real-key")
    instance = driver.Driver()

    response = instance.ingest(
        [
            {"id": "s1", "turns": [{"role": "user", "content": "one"}]},
            {"id": "s2", "turns": [{"role": "user", "content": "two"}]},
        ]
    )

    assert response["ok"] is False, response
    assert response["sessions"] == 0
    # The reason travels, because "0.0%" without it is what the defective run printed.
    assert "AssertionError" in response["error"]
    assert len(response["skipped"]) == 2


def test_mem0_keeps_going_when_only_some_sessions_are_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """The other half of the same rule: partial loss is reported and survived, total loss aborts."""

    class HalfRefusing:
        def __init__(self, *_args, **_kwargs) -> None:
            self.calls = 0

        @classmethod
        def from_config(cls, _config):
            return cls()

        def add(self, messages, **_kwargs):
            self.calls += 1
            if self.calls == 1:
                raise ValueError("this session is malformed")
            return {"results": []}

        def reset(self) -> None:
            pass

    driver = load_mem0_driver(monkeypatch, fake_memory=HalfRefusing)
    monkeypatch.setenv("MEM0_EMBEDDER", "openai")
    monkeypatch.setenv("MEM0_EMBEDDING_DIMS", "1024")
    monkeypatch.setenv("ZHIPU_API_KEY", "not-a-real-key")
    instance = driver.Driver()

    response = instance.ingest(
        [
            {"id": "s1", "turns": [{"role": "user", "content": "one"}]},
            {"id": "s2", "turns": [{"role": "user", "content": "two"}]},
        ]
    )

    assert response["ok"] is True, response
    assert response["sessions"] == 1
    assert len(response["skipped"]) == 1 and "s1" in response["skipped"][0]


def test_the_report_names_what_ingest_could_not_take() -> None:
    """A score is only quotable alongside the corpus that reached the store.

    The run that motivated this printed `0.0%` for a competitor whose every `add` had failed; the number was
    produced from an empty index and nothing in the report said so. The stub driver refuses sessions on request
    (`STUB_SKIP_FIRST`), which is how the report path is exercised without a vendor key or a corrupt corpus.
    """
    completed = subprocess.run(
        ["node", str(REPO / "tools" / "competitor-harness.mjs"), "--sut", "reference", "--limit", "3"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        env={**os.environ, "STUB_SKIP_FIRST": "2"},
    )
    assert completed.returncode == 0, completed.stderr
    out = completed.stdout
    # Counts stored and offered, not just the skips: "3 refused" against 960 is a different report from the same
    # sentence against 6, and the reader cannot tell them apart without both numbers.
    assert "ingest: " in out, out
    stored = re.search(r"ingest: (\d+) of (\d+) session\(s\) stored, (\d+) refused", out)
    assert stored is not None, out
    kept, offered, refused = (int(group) for group in stored.groups())
    assert offered > kept > 0
    assert kept + refused == offered
    # And a reason, because a count without one sends the reader to the driver's source.
    assert "STUB_SKIP_FIRST" in out


def test_a_run_that_stored_nothing_aborts_instead_of_scoring_zero() -> None:
    """The parent side of the same rule: total ingest loss is a failed comparison, not a result."""
    completed = subprocess.run(
        ["node", str(REPO / "tools" / "competitor-harness.mjs"), "--sut", "reference", "--limit", "3"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        env={**os.environ, "STUB_SKIP_FIRST": "100000"},
    )
    assert completed.returncode != 0, completed.stdout
    assert "SutFailure" in (completed.stdout + completed.stderr)
    # The row must not exist: a table with a `0.0%` line for this arm would be read as a retrieval result.
    assert not any(line.startswith("reference/lexical") for line in completed.stdout.splitlines()), (
        completed.stdout
    )


def test_the_ingest_line_is_printed_when_nothing_was_refused() -> None:
    """A good run has to be able to say so.

    The first version printed the ingest line only when the refusal count was non-zero, which made "all
    sessions stored" and "ingest was never called" the same output. That is the collapse the three verdicts
    exist to prevent, one level down: an absent line cannot distinguish a clean ingest from a stage that did
    not run. Run `40614772262` — mem0, 100 questions, zero refusals — is the case: a good run whose log could
    not state it.
    """
    completed = subprocess.run(
        ["node", str(REPO / "tools" / "competitor-harness.mjs"), "--sut", "reference", "--limit", "3"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        env={key: value for key, value in os.environ.items() if key != "STUB_SKIP_FIRST"},
    )
    assert completed.returncode == 0, completed.stderr
    stored = re.search(r"ingest: (\d+) of (\d+) session\(s\) stored, (\d+) refused", completed.stdout)
    assert stored is not None, completed.stdout
    kept, offered, refused = (int(group) for group in stored.groups())
    assert refused == 0
    assert kept == offered > 0


def test_the_self_answering_branch_is_an_executable_contract():
    """`answer` is optional, so it needs a driver that implements it and one that does not.

    Without this, the branch is exercised only by MemCog and Mastra -- each of which needs a vendor package, a key
    and a bill -- so the failure mode it protects against would first appear on a runner that cost money. The two
    assertions that matter are the pair: a driver without `answers` must not expose the method (or Mem0 answers
    five hundred unknown-op refusals), and a driver with it must deliver a non-empty string plus its usage.
    """
    result = node('answer')
    assert result['answers'] is True
    assert result['build'] == 'llm'
    assert isinstance(result['answer'], str) and result['answer'] != ''
    assert result['usage'] is not None
    assert result['usage']['calls'] >= 1
    assert result['usage']['promptTokens'] >= 0


def test_a_proxied_run_needs_no_vendor_key_and_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    """The credential a proxied run does not use must not be able to stop it.

    Run 45015350567 died at import with `Missing credentials`: the retrieval stage does not carry
    `DEEPSEEK_API_KEY`, `Mem0`'s DeepSeek factory builds an `OpenAI` client regardless, and the driver passed it an
    empty string. Nothing in that path reads the client's credential -- `sut_llm_proxy.py` replaces `Authorization`
    with its own upstream key -- so the run was lost to a requirement that did not exist.

    The second half is the one that keeps the first honest: with no proxy in the path an inferring run still refuses
    to invent a credential, because a placeholder sent to the vendor's endpoint would be a 401 reported as a result
    about Mem0.
    """
    driver = load_mem0_driver(monkeypatch)
    monkeypatch.setenv("MEM0_EMBEDDER", "openai")
    monkeypatch.setenv("MEM0_INFER", "1")
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("MEM0_LLM_API_KEY", raising=False)
    monkeypatch.delenv("DEEPSEEK_API_BASE", raising=False)

    monkeypatch.setenv("MEM0_LLM_BASE_URL", "http://127.0.0.1:8399/v1")
    config, notes = driver.build_config()
    assert config["llm"]["config"]["api_key"] == "proxied"
    assert notes["llm"]["api_key"] == "proxied"

    monkeypatch.setenv("MEM0_LLM_BASE_URL", "https://api.deepseek.com")
    config, notes = driver.build_config()
    assert config["llm"]["config"]["api_key"] == ""
    assert "api_key" not in notes["llm"]


# ---------------------------------------------------------------------------------------------------------------
# Cost attribution: one arm's row must carry one arm's spend.
#
# Run 45011905117 printed `memcog ... 2,799,803 tok/q ... ¥13.91` and both numbers described **two** arms. The
# proxy's counter is scoped to the job, one job runs four arms of the same system under the same label, and every
# driver reports that counter verbatim -- which is correct for a driver to report and wrong to attribute to a row.
# `5,148,346`, exactly the retrieval arm plus the `con` arm, is what the row had recorded; segmenting
# `sut-llm-calls.jsonl` at each return to `q1` gave ¥3.36 / 3.60 / 3.51 / 3.45 per question, so one question of one
# arm cost ¥3.48. The arithmetic closed to the token, which is why this is a defect and not a rounding argument.
# ---------------------------------------------------------------------------------------------------------------


def test_the_cost_of_an_arm_is_what_the_arm_spent() -> None:
    """Three cases, because the subtraction has three outcomes and only one of them is a number.

    | the proxy before the arm | the arm | because |
    | --- | --- | --- |
    | `0` | reports its own calls | nothing to subtract |
    | `900` | **fails** | the driver's counter is not the proxy's; the cost is unattributable |
    | nothing | **fails before spending** | a job-scoped counter with no baseline prices the job |

    The third case is the one that has to happen at construction rather than at the end: a run that learns at
    minute forty that it cannot price itself has already spent the money.
    """
    result = node("usage-scope")

    assert result["pure"] == {"calls": 2, "promptTokens": 2000, "completionTokens": 200}, result["pure"]
    # A clean proxy: nothing to subtract, and the arm's own numbers survive the round trip.
    assert result["fresh"]["baseline"]["calls"] == 0, result["fresh"]
    assert result["fresh"]["usage"]["calls"] >= 1, result["fresh"]
    # A counter that is already ahead of the arm: the arm cannot be priced, and saying so is the only correct
    # answer -- a clamped zero would print as "free".
    assert "cannot be attributed" in result["misattributed"], result
    # And a proxy with no ledger at all must stop the arm before it spends.
    assert "without a baseline" in result["unreadable"], result


def test_a_row_is_priced_per_question_not_per_run(tmp_path: Path) -> None:
    """`own ¥` sat in a table whose every other money column is per question, and a total there is a 30x error.

    At n=30 the two readings differ by a factor of thirty, which is the size of gap that starts arguments about
    which system is cheaper. The header says `/q` so that the number under it cannot be read as a run.
    """
    payload = {
        "scores": [
            {
                "provider": "mastra",
                "build": "llm",
                "measured": 30,
                "read": 30,
                "answerer": "self",
                "accuracy": 0.7,
                "meanContextChars": 0,
                "usage": {"calls": 60, "promptTokens": 3_600_000, "completionTokens": 300_000},
            }
        ]
    }
    path = tmp_path / "competitor-read.json"
    path.write_text(json.dumps(payload), encoding="utf-8")

    completed = subprocess.run(
        ["node", str(REPO / "tools" / "sut-cost-report.mjs"), "--read", str(path)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert completed.returncode == 0, completed.stderr
    out = completed.stdout

    assert "own ¥/q" in out
    row = next(line for line in out.splitlines() if line.startswith("mastra"))
    # 3.6M prompt at ¥2/M plus 0.3M completion at ¥8/M is ¥9.60 for the arm: ¥0.320 a question, not ¥9.60.
    assert "0.320" in row, row
    assert "9.600" not in row, row


# ---------------------------------------------------------------------------------------------------------------
# The normalised column: accuracy per million tokens the system caused to be read.
#
# A `shared` arm pays twice -- what the reader read, and what the system spent producing it -- and the two halves can
# differ by three orders of magnitude. Mem0 hands the reader 359 tokens per question and spends 603,503 of its own
# turning sessions into facts, so a denominator built from the reader alone ranks the most expensive arm this
# repository has measured as the most efficient one. That is also the number a vendor's "context per question"
# publishes, which is why the flattery has to be made impossible in the tool rather than noticed in a review.
# ---------------------------------------------------------------------------------------------------------------


def cost_report(directory: Path, payload: dict, *args: str) -> subprocess.CompletedProcess:
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "competitor-read.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return subprocess.run(
        ["node", str(REPO / "tools" / "sut-cost-report.mjs"), "--read", str(path), *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_the_normalised_column_charges_the_ingest_not_only_the_reader(tmp_path: Path) -> None:
    """Two rows, one of which looks 20,000x cheaper if you count only what the reader was handed."""
    payload = {
        "scores": [
            {
                "provider": "cortex-session",
                "answerer": "shared",
                "accuracy": 0.633,
                "measured": 30,
                "read": 30,
                "meanContextChars": 133_080,  # 33,270 tokens
                "usage": None,
            },
            {
                "provider": "mem0",
                "answerer": "shared",
                "accuracy": 0.5,
                "measured": 2,
                "read": 2,
                "meanContextChars": 1_436,  # 359 tokens: the facts it hands the reader
                "usage": {"calls": 103, "promptTokens": 1_153_543, "completionTokens": 53_462},
            },
        ]
    }
    completed = cost_report(tmp_path, payload, "--reference", "cortex-session")
    assert completed.returncode == 0, completed.stderr
    out = completed.stdout

    # The leader must be the arm that read the fewest tokens *in total*, not the one that handed the reader the
    # smallest context: 33,270 against 359 + 576,772.
    leader = next(line for line in out.splitlines() if "(leader)" in line)
    assert leader.startswith("cortex-session"), out
    # And the facts row cannot draw with it at any accuracy: 0.633 x (577,131 / 33,270) = 1,098%.
    assert "mem0 cannot (1098%)" in out, out


def test_a_named_reference_prices_every_other_row_against_it(tmp_path: Path) -> None:
    """The verdict a copy/don't-copy decision needs, and the warning when the name is not a row."""
    payload = {
        "scores": [
            {"provider": "ours", "answerer": "shared", "accuracy": 0.5, "measured": 10, "read": 10, "meanContextChars": 40_000},
            {"provider": "theirs", "answerer": "self", "accuracy": 0.7, "measured": 10, "read": 10, "meanContextChars": 0,
             "usage": {"calls": 20, "promptTokens": 1_200_000, "completionTokens": 90_000}},
        ]
    }
    completed = cost_report(tmp_path, payload, "--reference", "ours")
    assert completed.returncode == 0, completed.stderr
    # 0.5 x (120,000 / 10,000) = 600% -- a self-answering arm at twelve times the tokens cannot draw with half the
    # accuracy, whatever the sample size.
    assert "theirs cannot (600%)" in completed.stdout, completed.stdout

    missing = cost_report(tmp_path / "second", payload, "--reference", "nobody")
    assert missing.returncode == 0, missing.stderr
    assert "nobody is not a row with an accuracy" in missing.stderr
    assert "to draw with" not in missing.stdout


# ---------------------------------------------------------------------------------------------------------------
# The manifest must describe the configuration that was actually built.
#
# A competitor arm whose manifest says `deepseek-reasoner` while mem0ai received no `model` at all is not a
# matched-model comparison: the client fell back to its own default (`deepseek-chat`) and the proxy's `by_model`
# recorded a different model than the report claimed. Two defects had this shape: the LLM model was written only
# into `notes`, never into `config["llm"]["config"]`, and the embedder read environment names the workflow never
# sets (`ZHIPU_EMBEDDING_MODEL`/`EMBEDDING_DIMENSIONS` against the workflow's `ZHIPU_EMBED_MODEL`/
# `ZHIPU_EMBED_DIMENSIONS`). Both were silent because a `Memory` stand-in ignores the config entirely.


class TestManifestNamesTheConfigThatWasBuilt:
    @staticmethod
    def _clean_llm_env(monkeypatch: pytest.MonkeyPatch) -> None:
        for name in (
            "MEM0_LLM", "MEM0_LLM_MODEL", "SUT_LLM_MODEL", "MEM0_LLM_BASE_URL",
            "MEM0_LLM_API_KEY", "DEEPSEEK_API_BASE", "DEEPSEEK_API_KEY",
        ):
            monkeypatch.delenv(name, raising=False)

    def test_the_declared_llm_model_is_injected_into_the_client_config(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """The model in the manifest must be the one mem0ai is told to call.

        With no `model` in `config["llm"]["config"]`, `DeepSeekLLM` substitutes its own `deepseek-chat` default,
        so a `deepseek-reasoner` run was priced and scored as a different model than the one it named.
        """
        driver = load_mem0_driver(monkeypatch)
        self._clean_llm_env(monkeypatch)
        monkeypatch.setenv("MEM0_LLM", "deepseek")
        monkeypatch.setenv("MEM0_INFER", "1")
        monkeypatch.setenv("SUT_LLM_MODEL", "deepseek-reasoner")
        monkeypatch.setenv("MEM0_EMBEDDER", "openai")
        monkeypatch.setenv("MEM0_EMBEDDING_DIMS", "1024")
        monkeypatch.setenv("ZHIPU_API_KEY", "not-a-real-key")

        config, notes = driver.build_config()

        assert notes["llm"]["model"] == "deepseek-reasoner"
        assert config["llm"]["config"]["model"] == notes["llm"]["model"], config["llm"]["config"]

    def test_the_llm_base_url_is_injected_for_any_provider(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """A loopback proxy must be injected whatever the provider, not only when it is named `deepseek`.

        Otherwise an `openai` arm keeps its vendor endpoint while the manifest claims it went through the proxy,
        and every question is a 401 reported as a refusal about Mem0.
        """
        driver = load_mem0_driver(monkeypatch)
        self._clean_llm_env(monkeypatch)
        monkeypatch.setenv("MEM0_LLM", "openai")
        monkeypatch.setenv("MEM0_INFER", "1")
        monkeypatch.setenv("MEM0_LLM_BASE_URL", "http://127.0.0.1:8399/v1")
        monkeypatch.setenv("MEM0_EMBEDDER", "openai")
        monkeypatch.setenv("MEM0_EMBEDDING_DIMS", "1024")
        monkeypatch.setenv("ZHIPU_API_KEY", "not-a-real-key")

        config, notes = driver.build_config()

        assert notes["llm"]["base_url"] == "http://127.0.0.1:8399/v1"
        assert config["llm"]["config"]["openai_base_url"] == notes["llm"]["base_url"], config["llm"]["config"]

    def test_the_embedder_reads_the_names_the_workflow_sets(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """The workflow's `ZHIPU_EMBED_*` names must drive the build, not just be declared beside it."""
        driver = load_mem0_driver(monkeypatch)
        for name in (
            "MEM0_EMBEDDER", "MEM0_EMBEDDER_MODEL", "MEM0_EMBEDDING_DIMS",
            "ZHIPU_EMBEDDING_MODEL", "EMBEDDING_DIMENSIONS", "ZHIPU_API_KEY", "OPENAI_API_KEY",
        ):
            monkeypatch.delenv(name, raising=False)
        monkeypatch.setenv("MEM0_EMBEDDER", "openai")
        monkeypatch.setenv("ZHIPU_EMBED_MODEL", "custom-embed-v9")
        monkeypatch.setenv("ZHIPU_EMBED_DIMENSIONS", "777")
        monkeypatch.setenv("ZHIPU_API_KEY", "not-a-real-key")

        config, notes = driver.build_config()

        assert notes["embedder"]["model"] == "custom-embed-v9"
        assert notes["embedder"]["dims"] == 777
        assert config["embedder"]["config"]["model"] == "custom-embed-v9"
        assert config["embedder"]["config"]["embedding_dims"] == 777
        assert config["vector_store"]["config"]["embedding_model_dims"] == 777


def test_mem0_normalise_hits_filters_before_truncating(monkeypatch: pytest.MonkeyPatch) -> None:
    # `normalise_hits` used to slice `[:limit]` first and filter non-memory items afterwards.
    # A wrapper envelope with a metadata item ahead of the real memories let that item eat
    # the budget: a limit of 2 over [score-only, memory a, memory b] returned just [a],
    # silently losing a legitimate hit. Filtering is compatibility with envelope renames,
    # so it must happen before truncation, or the budget is spent on items that are not hits.
    driver = load_mem0_driver(monkeypatch)
    payload = {"results": [{"score": 0.5}, {"memory": "a"}, {"memory": "b"}]}
    hits = driver.normalise_hits(payload, 2)
    assert [hit["text"] for hit in hits] == ["a", "b"]


def test_a_refused_answer_still_reports_the_calls_it_spent() -> None:
    """A driver that refuses a question still spent a model call to decide to refuse it.

    Mem0/MemCog/Mastra carry `usage` on their `ok: false` answer response. The parent's `answer()`
    used to push the refusal and return an empty string without calling `noteUsage`, so a run whose
    answers were all refused printed a cost of zero for work that was actually billed. The reference
    driver can reproduce that response shape with STUB_REFUSE_ANSWERS, so this is a real channel round
    trip with no vendor key and no bill.
    """
    completed = subprocess.run(
        [
            "node",
            "-e",
            "import('./tools/competitor-sut.mjs')"
            ".then(async (m) => {"
            " const p = await m.createSutProvider({ driver: 'reference',"
            "   env: { STUB_ANSWERS: '1', STUB_REFUSE_ANSWERS: '1' } });"
            " await p.ingest([{ id: 's1', at: 1, turns: [{ role: 'user', content: 'I live in London.' }] }]);"
            " const answer = await p.answer('where does the user live');"
            " console.log(JSON.stringify({ answer, usage: p.usage, refusals: p.refusals.length }));"
            " await p.close();"
            "})",
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert completed.returncode == 0, completed.stderr
    result = json.loads(completed.stdout.strip().splitlines()[-1])
    assert result["answer"] == ""
    assert result["refusals"] == 1
    # The refusal still carried usage; the parent must attribute those calls, not report a free arm.
    assert result["usage"] is not None, "a refused answer that spent calls was priced as free"
    assert result["usage"]["calls"] >= 1


def test_a_refused_search_still_reports_the_calls_it_spent() -> None:
    """A driver that refuses a retrieval still spent a model call to decide to refuse it.

    Query-rewriting retrievers carry `usage` on their `ok: false` search response. The parent's
    `search()` used to push the refusal and return an empty list without calling `noteUsage`, while
    the sibling `answer()` was fixed to price its refusal — so the cost column charged the answer arm
    for its refusal but reported the search arm's identical refusal as free. The reference driver
    reproduces the shape with STUB_REFUSE_SEARCH, so this is a real channel round trip with no key
    and no bill.
    """
    completed = subprocess.run(
        [
            "node",
            "-e",
            "import('./tools/competitor-sut.mjs')"
            ".then(async (m) => {"
            " const p = await m.createSutProvider({ driver: 'reference',"
            "   env: { STUB_REFUSE_SEARCH: '1' } });"
            " await p.ingest([{ id: 's1', at: 1, turns: [{ role: 'user', content: 'I live in London.' }] }]);"
            " const hits = await p.search('where does the user live', { limit: 2 });"
            " console.log(JSON.stringify({ hits, usage: p.usage, refusals: p.refusals.length }));"
            " await p.close();"
            "})",
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert completed.returncode == 0, completed.stderr
    result = json.loads(completed.stdout.strip().splitlines()[-1])
    assert result["hits"] == []
    assert result["refusals"] == 1
    # The refusal still carried usage; the parent must attribute those calls, not report a free arm.
    assert result["usage"] is not None, "a refused search that spent calls was priced as free"
    assert result["usage"]["calls"] >= 1


def test_the_shutdown_embed_cache_lands_in_the_artifact(tmp_path: Path) -> None:
    """The cache counters are reported at shutdown, so the parent has to keep that response.

    A driver stops its embedder cache in `shutdown` and returns its counters on that response (a closed cache
    cannot answer `stats()` afterwards). The parent's `channel.close()` discarded the response, so the counters
    never reached `competitor-read.json`: the reuse rate 14.130 criterion 4 asks a report to carry, and — once
    the cache counted them from the endpoint's `usage` block — the tokens the embedding provider billed, were
    absent from every artifact. This drives a real SUT arm through the harness and reads the file back.
    """
    json_out = tmp_path / "competitor-read.json"
    completed = subprocess.run(
        [
            "node",
            str(REPO / "tools" / "competitor-harness.mjs"),
            "--sut",
            "reference",
            "--limit",
            "3",
            "--json-out",
            str(json_out),
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        env={**os.environ, "STUB_EMBED_CACHE": "1"},
    )
    assert completed.returncode == 0, completed.stderr
    payload = json.loads(json_out.read_text(encoding="utf-8"))
    row = next(entry for entry in payload["scores"] if entry["provider"] == "reference/lexical")
    assert row["embedCache"]["promptTokens"] == 1234
    assert row["embedCache"]["upstreamCalls"] == 3
    assert row["embedCache"]["cacheHits"] == 7
    assert "embed cache: 7 hit(s) of 10 served" in completed.stdout


def test_an_arm_without_an_embed_cache_records_none(tmp_path: Path) -> None:
    json_out = tmp_path / "competitor-read.json"
    completed = subprocess.run(
        [
            "node",
            str(REPO / "tools" / "competitor-harness.mjs"),
            "--sut",
            "reference",
            "--limit",
            "3",
            "--json-out",
            str(json_out),
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert completed.returncode == 0, completed.stderr
    payload = json.loads(json_out.read_text(encoding="utf-8"))
    row = next(entry for entry in payload["scores"] if entry["provider"] == "reference/lexical")
    assert "embedCache" not in row
    assert "embed cache:" not in completed.stdout
