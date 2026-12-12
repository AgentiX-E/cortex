"""One dispatch is one run: a retried request must not spend the money twice.

`req()` retries any failure six times, and one of the six dispatch calls it makes is a **POST to
`/actions/workflows/{id}/dispatches`** -- not idempotent. A read timeout after GitHub has already
accepted the request is indistinguishable, from this side, from a request that never arrived; the
retry then creates a second run. The repository met this on 2026-12-12: one `gh api` call and one
script call became **two** 500-question x 4-repetition arms each, about fifteen CNY of work spent on
a configuration nobody asked for twice, and -- worse for the record -- the extra arms were mistaken
for replications until their timestamps were read.

The repair is reconciliation rather than a wider retry. Before the POST the dispatcher records the
newest run id; after an ambiguous failure it asks whether a run newer than that exists, and if one
does it was dispatched and this call is finished. A retry only happens when the answer is no, which
is the only case in which nothing was spent.
"""

from __future__ import annotations

import importlib.util
import pathlib
import sys
import types

import pytest

REPO = pathlib.Path(__file__).resolve().parents[2]


def _load():
    spec = importlib.util.spec_from_file_location(
        "dispatch_idempotency", REPO / "tools" / "dispatch-cortex-memory-ab.py"
    )
    module = importlib.util.module_from_spec(spec)
    sys.modules["dispatch_idempotency"] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture()
def dispatch():
    module = _load()
    # A local shim rather than a patch on the real `time`: the retry ladder sleeps 2, 4, 6 ... seconds
    # and the reconciliation test deliberately walks it to exhaustion, which made this file a minute
    # long. Replacing the module's own `time` keeps the patch local to this loaded copy.
    module.time = types.SimpleNamespace(sleep=lambda _seconds: None)
    return module


class FakeApi:
    """A stand-in for `req` that answers GETs from a list and records every POST."""

    def __init__(self, runs, *, post_outcomes):
        self.runs = list(runs)
        self.post_outcomes = list(post_outcomes)
        self.posts = 0

    def __call__(self, method, path, payload=None, allow_empty=False, retry=True):
        if method == "GET":
            return {"workflow_runs": list(self.runs)}
        self.posts += 1
        outcome = self.post_outcomes.pop(0)
        if outcome == "timeout-after-create":
            # The run exists on the server; this side never saw the answer.
            self.runs.insert(0, {"id": 9000 + self.posts, "status": "queued"})
            raise TimeoutError("read timed out")
        if outcome == "timeout-before-create":
            raise TimeoutError("connection reset before the request left")
        return None


def test_a_run_that_appeared_despite_a_timeout_is_not_dispatched_again(dispatch, monkeypatch):
    api = FakeApi([{"id": 100, "status": "completed"}], post_outcomes=["timeout-after-create"])
    monkeypatch.setattr(dispatch, "req", api)
    result = dispatch.dispatch_workflow({"limit": "500"}, ref="master")
    assert api.posts == 1, (
        "the tool posted twice for one dispatch: the retry loop cannot tell a lost answer from a "
        "lost request, and this is the case where it spends the money twice"
    )
    assert result is not None and result["id"] == 9001, (
        "the run that exists was not returned, so the operator cannot be told which run is theirs"
    )


def test_a_timeout_with_no_run_is_retried(dispatch, monkeypatch):
    api = FakeApi([{"id": 100, "status": "completed"}], post_outcomes=["timeout-before-create", "ok"])
    monkeypatch.setattr(dispatch, "req", api)
    dispatch.dispatch_workflow({"limit": "500"}, ref="master")
    assert api.posts == 2, "a dispatch that provably created nothing must be retried, not dropped"


def test_a_successful_post_is_not_followed_by_a_second_one(dispatch, monkeypatch):
    api = FakeApi([{"id": 100, "status": "completed"}], post_outcomes=["ok"])
    monkeypatch.setattr(dispatch, "req", api)
    dispatch.dispatch_workflow({"limit": "500"}, ref="master")
    assert api.posts == 1


def test_the_refusal_to_retry_a_live_run_names_the_run(dispatch, monkeypatch):
    # The operator's next question is "did I already pay for this?", and the answer has to be an id.
    api = FakeApi([{"id": 100, "status": "completed"}], post_outcomes=["timeout-after-create"])
    monkeypatch.setattr(dispatch, "req", api)
    result = dispatch.dispatch_workflow({"limit": "500"}, ref="master")
    assert str(result["id"]) == "9001"


class TestTheRetryLoopItself:
    """The reconciliation above is only load-bearing if `req` can be told not to retry.

    The fake in the tests above replaces `req` entirely, so it cannot see whether the real one
    honours `retry=False`. These two tests drive `urlopen` instead, which is the layer that decides
    how many times one POST reaches the network.
    """

    def _patch(self, dispatch, monkeypatch, outcomes):
        seen = []
        queue = list(outcomes)

        def fake_urlopen(request, timeout=None):
            seen.append(request.method)
            outcome = queue.pop(0)
            if outcome == "timeout":
                raise TimeoutError("read timed out")
            class Response:
                def __enter__(self):
                    return self

                def __exit__(self, *rest):
                    return False

                def read(self):
                    return b'{"ok": true}'

            return Response()

        monkeypatch.setattr(dispatch.urllib.request, "urlopen", fake_urlopen)
        monkeypatch.setattr(dispatch, "token", lambda: "not-a-token")
        monkeypatch.setattr(dispatch.time, "sleep", lambda _seconds: None)
        return seen

    def test_a_post_that_may_not_be_retried_reaches_the_network_once(self, dispatch, monkeypatch):
        seen = self._patch(dispatch, monkeypatch, ["timeout", "ok"])
        with pytest.raises(Exception):
            dispatch.req("POST", "/x", {}, allow_empty=True, retry=False)
        assert len(seen) == 1, (
            "a request marked not-idempotent was sent twice: the retry loop is what duplicates a "
            "dispatch, and the reconciler cannot undo it"
        )

    def test_a_get_is_still_retried(self, dispatch, monkeypatch):
        seen = self._patch(dispatch, monkeypatch, ["timeout", "ok"])
        assert dispatch.req("GET", "/x") == {"ok": True}
        assert len(seen) == 2, "the retry that every read depends on was removed along with the one it must not do"
