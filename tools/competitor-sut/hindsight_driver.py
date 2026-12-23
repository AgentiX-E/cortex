#!/usr/bin/env python3
"""Hindsight (Vectorize) as a system under test: its verbatim chunk store read through `POST .../memories/recall`.

## What this system is

`vectorize-io/hindsight` (MIT, PyPI `hindsight-api-slim 1.4.1`, import name `hindsight_api`) is a memory layer
whose full product runs a model at retain (fact extraction, entity resolution, consolidation) and at reflect
(agentic reasoning). The published LongMemEval-S number (94.6% with Gemini 3.1 Pro) comes from that full stack.
The arm this driver measures is the part that needs no model call per turn: `retain_extraction_mode=chunks`,
documented by the vendor as "the absence of extraction -- the retain path returns before any LLM queue or lock
is touched", over embedded Postgres + pgvector (`pg0`), read by `/memories/recall` (semantic + BM25 + graph RRF
merge, recency boost).

`build` is `embedding` for the same reason the LangMem and MemOS arms are: one memory item per turn, chunked
verbatim, no extraction and no consolidation. `HINDSIGHT_API_ENABLE_AUTO_CONSOLIDATION=false` and
`HINDSIGHT_API_WORKER_ENABLED=false` keep the background model paths off, and the LLM client is pointed at an
unreachable placeholder because construction requires one while this arm never invokes it. The retain response's
`usage` block is `0` in the smoke run and the driver reports the metering-proxy counter as `usage` when one is
present (zero calls), matching the other embedding arms.

## Two facts a reader needs before quoting a number from this driver

**1. The embedding space is the repository's, and the manifest says which one.** Zhipu `embedding-3` at 1024
dimensions through Hindsight's `openai` embeddings provider with `HINDSIGHT_API_EMBEDDINGS_OPENAI_DIMENSIONS`
set explicitly, because `embedding-3` is a variable-dimension model and an index built at 1024 must not be
queried with a vendor default. With `openai-cached` the content-addressed cache (`embed_cache_proxy.py`) sits
in front of the endpoint and returns the endpoint's own vectors unchanged; `openai` is the control.

**2. The vendor's server needs an unprivileged user.** `pg0` runs `initdb`, which refuses to run as root. GitHub's
runner user is unprivileged so the workflow path is unaffected, and a local run as root fails at startup with
that message rather than producing a row; the driver surfaces the server's log tail in the refusal.

The bank is deleted on `reset`, because the harness runs `mode: isolated` and a store that kept an earlier
question's haystack would answer from it. Recency scoring uses the turn's timestamp when the parent supplies
one (`at` epoch ms), the same timestamp the other arms receive.
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# This driver's own directory, so `embed_cache_proxy` resolves as a sibling module without installing anything.
sys.path.append(str(Path(__file__).resolve().parent))

# Embedders and the server process this driver started, for the same lifetime reason the other drivers record:
# the manifest reads the embedder's counters at the end of the run, so the objects outlive configuration.
_CACHES: list[Any] = []

READY_TIMEOUT_SECONDS = 180.0


def _dist(name: str) -> str:
    try:
        from importlib.metadata import version as _version

        return _version(name)
    except Exception:  # pragma: no cover - a tree without the package refuses before a manifest is asked
        return "unknown"


def _version() -> str:
    version = _dist("hindsight-api-slim")
    return version if version != "unknown" else _dist("hindsight-api")


VERSION = _version()


def build_embedder() -> dict[str, Any]:
    """Resolve the embedding space from the environment, or refuse with the reason."""
    mode = os.environ.get("HINDSIGHT_EMBEDDER", "openai-cached")
    dimensions = int(
        os.environ.get("HINDSIGHT_EMBEDDING_DIMS")
        or os.environ.get("ZHIPU_EMBED_DIMENSIONS")
        or os.environ.get("EMBEDDING_DIMENSIONS")
        or "1024"
    )
    base_url = (
        os.environ.get("HINDSIGHT_EMBEDDER_BASE_URL")
        or os.environ.get("ZHIPU_BASE_URL")
        or "https://open.bigmodel.cn/api/paas/v4"
    )
    api_key = os.environ.get("ZHIPU_API_KEY") or os.environ.get("OPENAI_API_KEY") or ""
    model = (
        os.environ.get("HINDSIGHT_EMBEDDER_MODEL")
        or os.environ.get("ZHIPU_EMBED_MODEL")
        or os.environ.get("ZHIPU_EMBEDDING_MODEL")
        or "embedding-3"
    )
    notes: dict[str, Any] = {"mode": mode, "model": model, "dims": dimensions, "base_url": base_url}
    if mode == "openai-cached":
        # The cache sits between the server and the endpoint because the protocol resets the store per question
        # and the LongMemEval haystack reuses sessions across questions; the vectors are the endpoint's own, so
        # the system under test sees the same input. `docs/03-execution-plan.md` section 14.130 states the
        # criteria.
        import embed_cache_proxy

        cache_path = os.environ.get("HINDSIGHT_EMBED_CACHE_PATH") or "/tmp/hindsight-embed-cache.sqlite"
        proxy = embed_cache_proxy.CachingEmbeddingProxy(
            upstream=base_url, api_key=api_key, cache_path=cache_path, model=model
        )
        upstream_url = base_url
        base_url = proxy.start()
        _CACHES.append(proxy)
        notes.update({"cache": {"path": cache_path, "upstreamBaseUrl": upstream_url, "proxyBaseUrl": base_url}})
    elif mode != "openai":
        raise ValueError(f"HINDSIGHT_EMBEDDER {mode!r} is not one of 'openai-cached' or 'openai'")
    return {
        "notes": notes,
        "base_url": base_url,
        "api_key": api_key,
        "model": model,
        "dimensions": dimensions,
    }


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _proxy_usage() -> dict[str, Any] | None:
    """What this arm's model calls spent, read from the metering proxy when one is in the path.

    The measured arm calls no model (`chunks` mode returns before any LLM call). This reports zero calls when a
    proxy is present and `None` when not -- the report prints `—` for an unmeasured arm, and a zero would be read
    as a free one.
    """
    base = os.environ.get("SUT_LLM_BASE_URL") or os.environ.get("DEEPSEEK_API_BASE")
    if not base:
        return None
    root = base.rstrip("/").removesuffix("/v1")
    try:
        with urllib.request.urlopen(f"{root}/stats?prefix=hindsight", timeout=10) as response:
            stats = json.loads(response.read().decode("utf-8"))
    except Exception:  # noqa: BLE001 - an unreachable proxy is "not measured", not a run failure
        return None
    return {
        "calls": int(stats.get("calls") or 0),
        "prompt_tokens": int(stats.get("prompt_tokens") or 0),
        "completion_tokens": int(stats.get("completion_tokens") or 0),
    }


def hits_from_results(results: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    """`recall`'s answer reduced to the protocol's hit list.

    The vendor ranks results itself and returns `scores.final` beside each text; order is the ranking and the
    caller receives at most `limit`. `mentioned_at` is converted to the epoch-millisecond `at` the parent passed
    in, when it parses.
    """
    hits: list[dict[str, Any]] = []
    for item in results[:limit]:
        if not isinstance(item, dict):
            continue
        text = item.get("text")
        if not isinstance(text, str) or not text:
            continue
        hit: dict[str, Any] = {"text": text}
        scores = item.get("scores")
        if isinstance(scores, dict):
            score = scores.get("final")
            if isinstance(score, (int, float)) and not isinstance(score, bool):
                hit["score"] = float(score)
        mentioned_at = item.get("mentioned_at")
        if isinstance(mentioned_at, str):
            try:
                stamp = datetime.fromisoformat(mentioned_at.replace("Z", "+00:00"))
                if stamp.tzinfo is None:
                    stamp = stamp.replace(tzinfo=timezone.utc)
                hit["at"] = int(stamp.timestamp() * 1000)
            except ValueError:
                pass
        hits.append(hit)
    return hits


class Driver:
    def __init__(self) -> None:
        self.embedder = build_embedder()
        self.notes: dict[str, Any] = self.embedder["notes"]
        self.embed_base_url: str = self.embedder["base_url"]
        self.embed_api_key: str = self.embedder["api_key"]
        self.embed_model: str = self.embedder["model"]
        self.embed_dimensions: int = self.embedder["dimensions"]
        # A bank id unique to this process: the embedded Postgres survives restarts (its data lives under the
        # home directory), so a fixed name would carry a previous run's haystack into this one until the first
        # delete -- which `reset` issues only against a running server.
        self.bank = f"longmemeval-{os.getpid()}-{int(time.time() * 1000)}"
        self.bin = os.environ.get("HINDSIGHT_API_BIN") or shutil.which("hindsight-api")
        self.port: int | None = None
        self.process: subprocess.Popen[bytes] | None = None
        self.log_path: str | None = None
        self.sessions = 0
        self.turns = 0
        self.timestamped = 0
        self.items_total = 0
        self.batch = max(1, int(os.environ.get("HINDSIGHT_RETAIN_BATCH", "50")))
        self.recall_max_tokens = int(os.environ.get("HINDSIGHT_RECALL_MAX_TOKENS", "16384"))

    # ---- server lifecycle ----------------------------------------------------------------------------------

    def _server_env(self) -> dict[str, str]:
        # `SUT_LLM_BASE_URL` is the metering proxy when one is in the path; the arm makes no LLM calls, and
        # pointing the client there means a stray call would be recorded rather than hidden. A dead placeholder
        # otherwise, because the server constructs an LLM client at startup and never uses it in `chunks` mode.
        llm_base = os.environ.get("SUT_LLM_BASE_URL") or os.environ.get("HINDSIGHT_LLM_BASE_URL") or "http://127.0.0.1:1/v1"
        return {
            **os.environ,
            "HINDSIGHT_API_PORT": str(self.port),
            "HINDSIGHT_API_LOG_LEVEL": "warning",
            "HINDSIGHT_API_DATABASE_URL": "pg0",
            "HINDSIGHT_API_RETAIN_EXTRACTION_MODE": "chunks",
            "HINDSIGHT_API_EMBEDDINGS_PROVIDER": "openai",
            "HINDSIGHT_API_EMBEDDINGS_OPENAI_BASE_URL": self.embed_base_url,
            "HINDSIGHT_API_EMBEDDINGS_OPENAI_API_KEY": self.embed_api_key or "not-used",
            "HINDSIGHT_API_EMBEDDINGS_OPENAI_MODEL": self.embed_model,
            "HINDSIGHT_API_EMBEDDINGS_OPENAI_DIMENSIONS": str(self.embed_dimensions),
            "HINDSIGHT_API_RERANKER_PROVIDER": "rrf",
            "HINDSIGHT_API_LLM_PROVIDER": "openai",
            "HINDSIGHT_API_LLM_BASE_URL": llm_base,
            "HINDSIGHT_API_LLM_API_KEY": os.environ.get("DEEPSEEK_API_KEY") or "not-used",
            "HINDSIGHT_API_LLM_MODEL": os.environ.get("SUT_LLM_MODEL") or "deepseek-chat",
            # The config parser reads booleans as `== "true"`; "1" leaves verification on and makes one
            # LLM call at startup that this arm otherwise never makes.
            "HINDSIGHT_API_SKIP_LLM_VERIFICATION": "true",
            "HINDSIGHT_API_ENABLE_AUTO_CONSOLIDATION": "false",
            "HINDSIGHT_API_WORKER_ENABLED": "false",
            "HINDSIGHT_API_MCP_ENABLED": "false",
        }

    def _ensure_server(self) -> None:
        if self.process is not None:
            return
        if not self.bin:
            raise RuntimeError("hindsight-api is not on PATH; install hindsight-api-slim[embedded-db]")
        self.port = _free_port()
        log = tempfile.NamedTemporaryFile(prefix="hindsight-", suffix=".log", delete=False)
        self.log_path = log.name
        self.process = subprocess.Popen(
            [self.bin, "--host", "127.0.0.1", "--port", str(self.port), "--log-level", "warning"],
            env=self._server_env(),
            stdout=log,
            stderr=log,
        )
        log.close()
        deadline = time.monotonic() + READY_TIMEOUT_SECONDS
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                raise RuntimeError(
                    f"hindsight-api exited {self.process.returncode} before /health was ready: {self._log_tail()}"
                )
            try:
                status, _ = self._http("GET", "/health", timeout=3.0)
                if status == 200:
                    return
            except Exception:  # noqa: BLE001 - connection refused while the server binds is expected
                pass
            time.sleep(0.5)
        raise RuntimeError(f"hindsight-api did not answer /health within {READY_TIMEOUT_SECONDS:.0f}s: {self._log_tail()}")

    def _log_tail(self, limit: int = 600) -> str:
        if self.log_path is None:
            return ""
        try:
            return Path(self.log_path).read_text(encoding="utf-8", errors="replace")[-limit:].strip()
        except OSError:
            return ""

    def _http(self, method: str, path: str, body: dict[str, Any] | None = None, timeout: float = 120.0) -> tuple[int, Any]:
        assert self.port is not None
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method)
        request.add_header("content-type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read()
                return response.status, json.loads(raw) if raw else {}
        except urllib.error.HTTPError as error:
            raw = error.read()
            try:
                return error.code, json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                return error.code, {"error": raw.decode("utf-8", "replace")[:300]}

    # ---- protocol operations -------------------------------------------------------------------------------

    def manifest(self) -> dict[str, Any]:
        document: dict[str, Any] = {
            "ok": True,
            "name": "hindsight",
            # No model runs at ingest or at search on this arm: the store holds verbatim chunks (`chunks` mode
            # returns before any LLM call) and is read through recall; the shared reader answers.
            "build": "embedding",
            "version": VERSION,
            "notes": json.dumps(
                {
                    **self.notes,
                    "package": {"hindsight-api-slim": VERSION},
                    "extraction": "chunks: one verbatim chunk per turn, no LLM (retain usage 0 tokens)",
                    "ranking": "recall order (semantic + BM25 + graph RRF, recency boost); score = scores.final",
                    "storage": "embedded Postgres (pg0) + pgvector",
                    "items_in_store": self.turns,
                    "items_ingested": self.items_total,
                    "timestamped_sessions": self.timestamped,
                },
                sort_keys=True,
            ),
        }
        stats = _proxy_usage()
        if stats is not None:
            document["usage"] = stats
        if _CACHES:
            document["embedCache"] = _CACHES[0].stats()
        return document

    def reset(self) -> dict[str, Any]:
        if self.process is not None:
            status, _ = self._http("DELETE", f"/v1/default/banks/{self.bank}", timeout=60.0)
            if status not in (200, 204, 404):
                raise RuntimeError(f"bank delete answered HTTP {status}")
        self.sessions = 0
        self.turns = 0
        self.timestamped = 0
        return {"ok": True}

    def ingest(self, sessions: list[dict[str, Any]]) -> dict[str, Any]:
        skipped: list[str] = []
        accepted_sessions = 0
        items: list[dict[str, Any]] = []
        for session_index, session in enumerate(sessions):
            turns = session.get("turns") or []
            sid = str(session.get("id") or f"session-{session_index}")
            if not turns:
                skipped.append(f"session {sid} had no turns")
                continue
            at = session.get("at")
            stamped = isinstance(at, (int, float)) and not isinstance(at, bool)
            has_content = False
            for turn_index, turn in enumerate(turns):
                content = str(turn.get("content", ""))
                if not content:
                    skipped.append(f"session {sid} turn {turn_index} had no content")
                    continue
                item: dict[str, Any] = {"content": content, "document_id": sid}
                if stamped:
                    item["timestamp"] = datetime.fromtimestamp(int(at) / 1000, tz=timezone.utc).isoformat()
                items.append(item)
                has_content = True
            if has_content:
                accepted_sessions += 1
                if stamped:
                    self.timestamped += 1
        stored = 0
        if items:
            self._ensure_server()
            for start in range(0, len(items), self.batch):
                chunk = items[start : start + self.batch]
                chunk_stored = self._retain_chunk(chunk, skipped)
                stored += chunk_stored
                self.items_total += chunk_stored
        self.sessions += accepted_sessions
        self.turns += stored
        if sessions and stored == 0:
            # Nothing was stored, so nothing can be retrieved, and a search over an empty index returns nothing
            # for every question. Reported as a refusal rather than a miss: the parent then prints a failed run
            # instead of a `0.0%` row that reads as "this system retrieves nothing".
            return {
                "ok": False,
                "error": f"every one of {len(items)} turn(s) was refused; first: "
                + (skipped[0] if skipped else "unknown"),
                "sessions": 0,
                "turns": 0,
                "skipped": skipped,
            }
        response: dict[str, Any] = {
            "ok": True,
            "sessions": self.sessions,
            "turns": stored,
            "skipped": skipped,
        }
        stats = _proxy_usage()
        if stats is not None:
            response["usage"] = stats
        return response

    def _retain_chunk(self, chunk: list[dict[str, Any]], skipped: list[str]) -> int:
        """Retain one batch, falling back per item so one refused item does not lose the batch."""
        try:
            status, body = self._http(
                "POST", f"/v1/default/banks/{self.bank}/memories", {"items": chunk, "async": False}
            )
            if status == 200 and isinstance(body, dict) and body.get("success"):
                count = body.get("items_count")
                if isinstance(count, int) and count == len(chunk):
                    return count
            first_error = f"HTTP {status}: {str(body)[:200]}"
        except Exception as error:  # noqa: BLE001 - a refused batch is retried per item, then reported
            first_error = f"{type(error).__name__}: {error}"
        stored = 0
        for item in chunk:
            try:
                status, body = self._http(
                    "POST", f"/v1/default/banks/{self.bank}/memories", {"items": [item], "async": False}
                )
                if status == 200 and isinstance(body, dict) and body.get("success"):
                    stored += 1
                else:
                    skipped.append(f"session {item['document_id']}: HTTP {status}: {str(body)[:200]}")
            except Exception as error:  # noqa: BLE001 - a refused item is reportable, not fatal
                reason = first_error if len(chunk) > 1 else f"{type(error).__name__}: {error}"
                skipped.append(f"session {item['document_id']}: {reason}")
        return stored

    def search(self, query: str, limit: int) -> dict[str, Any]:
        self._ensure_server()
        status, body = self._http(
            "POST",
            f"/v1/default/banks/{self.bank}/memories/recall",
            {"query": query, "max_tokens": self.recall_max_tokens},
        )
        if status != 200 or not isinstance(body, dict):
            raise RuntimeError(f"recall answered HTTP {status}: {str(body)[:200]}")
        results = body.get("results")
        hits = hits_from_results(results if isinstance(results, list) else [], limit)
        response: dict[str, Any] = {"ok": True, "hits": hits}
        stats = _proxy_usage()
        if stats is not None:
            response["usage"] = stats
        return response

    def shutdown(self) -> dict[str, Any]:
        response: dict[str, Any] = {"ok": True}
        if self.process is not None:
            self.process.terminate()
            try:
                self.process.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.process.kill()
            self.process = None
        while _CACHES:
            cache = _CACHES.pop()
            response["embedCache"] = cache.stats()
            try:
                cache.stop()
            except Exception:  # noqa: BLE001 - shutdown must not fail because a close did
                pass
        if self.log_path is not None:
            try:
                os.unlink(self.log_path)
            except OSError:
                pass
        return response


def main() -> int:
    driver = Driver()
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                request = json.loads(line)
            except json.JSONDecodeError as error:
                print(json.dumps({"ok": False, "error": f"request is not JSON: {error}"}), flush=True)
                continue
            op = request.get("op")
            try:
                if op == "manifest":
                    response = driver.manifest()
                elif op == "reset":
                    response = driver.reset()
                elif op == "ingest":
                    response = driver.ingest(list(request.get("sessions") or []))
                elif op == "search":
                    limit = int(request.get("limit") or 0)
                    if limit <= 0:
                        response = {"ok": False, "error": "search needs a positive limit"}
                    else:
                        response = driver.search(str(request.get("query") or ""), limit)
                elif op == "shutdown":
                    response = driver.shutdown()
                else:
                    response = {"ok": False, "error": f"unknown op {op!r}"}
            except Exception as error:  # noqa: BLE001 - the parent classifies, this reports
                response = {"ok": False, "error": f"{type(error).__name__}: {error}"}
            print(json.dumps(response), flush=True)
            if op == "shutdown" and response.get("ok"):
                return 0
    finally:
        # A parent that closes stdin without a shutdown must not leave a server or a proxy thread behind.
        if driver.process is not None or _CACHES:
            try:
                driver.shutdown()
            except Exception:  # noqa: BLE001 - cleanup on the way out must not mask the run's own error
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
