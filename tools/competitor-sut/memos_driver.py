#!/usr/bin/env python3
"""MemOS as a system under test: its plaintext memory store read through `GeneralTextMemory.search`.

## What this system is

`MemTensor/MemOS` (Apache-2.0, PyPI `MemoryOS 2.0.33`, import name `memos`) is a memory operating system for LLM
agents: MemCubes hold plaintext, activation and parametric memory, and a scheduler runs consolidation in the
background. The published numbers come from the full stack. The arm this driver measures is the part that can be
built without a model call per turn: `memos.memories.textual.general.GeneralTextMemory`, a vector store over a
Qdrant collection (`qdrant-client` local path mode) whose `add` embeds the text it is given and whose `search`
embeds the query and returns items sorted by similarity.

`build` is `embedding` for the same reason the LangMem arm is: one memory item per turn, content unchanged, no
extraction and no consolidation (`ReflectionExecutor`/scheduler are absent from this path). The constructor
requires an `extractor_llm` config; a placeholder client is built and never called, so its cost is zero and its
presence is not a model step. The driver reports that as a note rather than leaving a reader to infer it.

## Two facts a reader needs before quoting a number from this driver

**1. The score is not exposed by `GeneralTextMemory.search`.** Its `add` stores vectors in Qdrant, `search`
sorts `VecDBItems` by `score` and then returns `TextualMemoryItem`s built from the payload -- the numeric score
is discarded before the caller sees it. The protocol's `score` field is optional, so the driver omits it rather
than reaching into the vector DB for a number the system's own API does not give back. Order is still the
system's ranking, which is what the harness reads; `notes.ranking` states this so a score column reading `—`
is expected rather than a silent hole.

**2. The vector space is the repository's, and the manifest says which one.** Zhipu `embedding-3` at 1024
dimensions -- the registered arm's own space -- through an OpenAI-compatible endpoint. With `openai-cached` the
content-addressed cache (`embed_cache_proxy.py`) sits in front of the endpoint and returns the endpoint's own
vectors unchanged, so the system under test sees the same input either way; `openai` is the control.
`embedding_dims` is passed explicitly to `universal_api`, because `embedding-3` is a variable-dimension model:
the same text at two widths is two different vectors, and an index built at 1024 must not be queried with a
vendor default. The driver's `max_tokens` is set to `None` because MemOS's truncation would otherwise cut every
turn at 8192 characters before embedding, a transformation the other arms do not apply.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import urllib.request
from typing import Any

# This driver's own directory, so `embed_cache_proxy` resolves as a sibling module without installing anything.
sys.path.append(str(__import__("pathlib").Path(__file__).resolve().parent))

# Embedders this process started, for the same lifetime reason the other drivers record: the manifest reads their
# counters at the end of the run, so the object has to outlive configuration.
_CACHES: list[Any] = []


def _dist(name: str) -> str:
    try:
        from importlib.metadata import version as _version

        return _version(name)
    except Exception:  # pragma: no cover - a tree without the package refuses before a manifest is asked
        return "unknown"


VERSION = _dist("MemoryOS")
QDRANT_VERSION = _dist("qdrant-client")


class EmbeddingClient:
    """One OpenAI-compatible `/embeddings` endpoint, one model, one width.

    Kept as a class rather than handed straight to `openai.OpenAI` so the width is checked against the index
    before a vector can enter it: an endpoint that answers its own default width would otherwise surface as a
    store error deep inside the vendor's code, if it surfaced at all.
    """

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        dimensions: int,
        timeout: float = 120.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.dimensions = int(dimensions)
        self.timeout = timeout
        self.requests = 0
        self.texts = 0

    def embed(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        payload: dict[str, Any] = {"model": self.model, "input": list(texts), "dimensions": self.dimensions}
        body = json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(f"{self.base_url}/embeddings", data=body, method="POST")
        request.add_header("content-type", "application/json")
        if self.api_key:
            request.add_header("authorization", f"Bearer {self.api_key}")
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            document = json.loads(response.read())
        self.requests += 1
        self.texts += len(texts)
        data = document.get("data")
        if not isinstance(data, list) or len(data) != len(texts):
            reported = len(data) if isinstance(data, list) else "no"
            raise ValueError(f"response carries {reported} vector(s) for {len(texts)} input(s)")
        ordered = sorted(data, key=lambda row: int(row.get("index", 0)))
        vectors: list[list[float]] = []
        for position, row in enumerate(ordered):
            vector = row.get("embedding") if isinstance(row, dict) else None
            if not isinstance(vector, list) or not vector:
                raise ValueError(f"vector {position} is empty or not a list")
            if len(vector) != self.dimensions:
                raise ValueError(
                    f"vector {position} has width {len(vector)}; the index was built for {self.dimensions}"
                )
            vectors.append([float(value) for value in vector])
        return vectors


def build_embedder() -> dict[str, Any]:
    """Resolve the embedding space from the environment, or refuse with the reason."""
    mode = os.environ.get("MEMOS_EMBEDDER", "openai-cached")
    dimensions = int(
        os.environ.get("MEMOS_EMBEDDING_DIMS")
        or os.environ.get("ZHIPU_EMBED_DIMENSIONS")
        or os.environ.get("EMBEDDING_DIMENSIONS")
        or "1024"
    )
    base_url = (
        os.environ.get("MEMOS_EMBEDDER_BASE_URL")
        or os.environ.get("ZHIPU_BASE_URL")
        or "https://open.bigmodel.cn/api/paas/v4"
    )
    api_key = os.environ.get("ZHIPU_API_KEY") or os.environ.get("OPENAI_API_KEY") or ""
    model = (
        os.environ.get("MEMOS_EMBEDDER_MODEL")
        or os.environ.get("ZHIPU_EMBED_MODEL")
        or os.environ.get("ZHIPU_EMBEDDING_MODEL")
        or "embedding-3"
    )
    batch = int(os.environ.get("MEMOS_EMBED_BATCH", "32"))
    notes: dict[str, Any] = {"mode": mode, "model": model, "dims": dimensions, "base_url": base_url}
    if mode == "openai-cached":
        # The cache sits between this driver and the endpoint because the protocol resets the store per question
        # and the LongMemEval haystack reuses sessions across questions; the vectors are the endpoint's own, so the
        # system under test sees the same input. `docs/03-execution-plan.md` section 14.130 states the criteria.
        import embed_cache_proxy

        cache_path = os.environ.get("MEMOS_EMBED_CACHE_PATH") or "/tmp/memos-embed-cache.sqlite"
        proxy = embed_cache_proxy.CachingEmbeddingProxy(
            upstream=base_url, api_key=api_key, cache_path=cache_path, model=model
        )
        upstream_url = base_url
        base_url = proxy.start()
        _CACHES.append(proxy)
        notes.update(
            {
                "cache": {
                    "path": cache_path,
                    "upstreamBaseUrl": upstream_url,
                    "proxyBaseUrl": base_url,
                }
            }
        )
    elif mode != "openai":
        raise ValueError(f"MEMOS_EMBEDDER {mode!r} is not one of 'openai-cached' or 'openai'")
    return {
        "notes": notes,
        "base_url": base_url,
        "api_key": api_key,
        "model": model,
        "dimensions": dimensions,
        "batch": max(1, int(batch)),
    }


def load_stack() -> tuple[Any, Any, Any, Any]:
    """The pieces this driver needs, imported where a missing package is a named refusal.

    MemOS binds its console log handler to `stdout` at import time (`from sys import stdout` in `memos.log`), not
    to `stderr`; left alone it writes log lines into the newline-delimited JSON channel and the parent refuses the
    first line that is not JSON. The import therefore runs with `sys.stdout` pointing at `stderr` so the handler
    captures the diagnostic stream, and the protocol channel is restored right after.
    """
    original_stdout = sys.stdout
    sys.stdout = sys.stderr
    try:
        from memos.configs.memory import GeneralTextMemoryConfig
        from memos.memories.textual.general import GeneralTextMemory
        from memos.memories.textual.item import TextualMemoryItem, TextualMemoryMetadata
    except Exception as error:  # pragma: no cover - exercised by a dispatch, not by a unit test without the package
        print(f"MemoryOS is not importable: {error}", file=sys.stderr)
        raise SystemExit(3)
    finally:
        sys.stdout = original_stdout
    return GeneralTextMemoryConfig, GeneralTextMemory, TextualMemoryItem, TextualMemoryMetadata


def _proxy_usage() -> dict[str, Any] | None:
    """What this arm's model calls spent, read from the metering proxy when one is in the path.

    The measured arm calls no model: `extractor_llm` is constructed and never invoked. This reports zero calls
    when a proxy is present and `None` when not -- the report prints `—` for an unmeasured arm, and a zero would
    be read as a free one.
    """
    base = os.environ.get("SUT_LLM_BASE_URL") or os.environ.get("DEEPSEEK_API_BASE")
    if not base:
        return None
    root = base.rstrip("/").removesuffix("/v1")
    try:
        with urllib.request.urlopen(f"{root}/stats?prefix=memos", timeout=10) as response:
            stats = json.loads(response.read().decode("utf-8"))
    except Exception:  # noqa: BLE001 - an unreachable proxy is "not measured", not a run failure
        return None
    return {
        "calls": int(stats.get("calls") or 0),
        "prompt_tokens": int(stats.get("prompt_tokens") or 0),
        "completion_tokens": int(stats.get("completion_tokens") or 0),
    }


def hits_from_items(items: list[Any]) -> list[dict[str, Any]]:
    """`GeneralTextMemory.search`'s answer reduced to the protocol's hit list.

    The vendor's reply carries no score (its `search` sorts by score and returns payload items), so a hit carries
    `text` and, when the ingest stored one, the timestamp the parent passed. The order is the system's ranking.
    """
    hits: list[dict[str, Any]] = []
    for item in items:
        text = getattr(item, "memory", None)
        if not isinstance(text, str) or not text:
            continue
        hit: dict[str, Any] = {"text": text}
        metadata = getattr(item, "metadata", None)
        info = getattr(metadata, "info", None)
        if isinstance(info, dict):
            at = info.get("at")
            if isinstance(at, (int, float)) and not isinstance(at, bool):
                hit["at"] = int(at)
        hits.append(hit)
    return hits


class Driver:
    def __init__(self) -> None:
        config = build_embedder()
        self.notes: dict[str, Any] = config["notes"]
        self.base_url: str = config["base_url"]
        self.api_key: str = config["api_key"]
        self.model: str = config["model"]
        self.dimensions: int = config["dimensions"]
        self.batch: int = config["batch"]
        load_stack_result = load_stack()
        self.GeneralTextMemoryConfig = load_stack_result[0]
        self.GeneralTextMemory = load_stack_result[1]
        self.TextualMemoryItem = load_stack_result[2]
        self.TextualMemoryMetadata = load_stack_result[3]
        self.qdrant_path = tempfile.mkdtemp(prefix="memos-qdrant-")
        self.memory: Any = self._build_memory()
        self.sessions = 0
        self.turns = 0
        self.timestamped = 0
        self._items = 0

    def _build_memory(self) -> Any:
        config = self.GeneralTextMemoryConfig(
            # Required by the config class. Constructing the client sends no request, and this arm never calls
            # `extract`, so the model is placeheld rather than wired to a provider.
            extractor_llm={
                "backend": "openai",
                "config": {
                    "model_name_or_path": "not-called",
                    "api_key": "not-used",
                    "api_base": "http://127.0.0.1:1/v1",
                },
            },
            vector_db={
                "backend": "qdrant",
                "config": {
                    "collection_name": "longmemeval",
                    "vector_dimension": self.dimensions,
                    "distance_metric": "cosine",
                    "path": self.qdrant_path,
                },
            },
            embedder={
                "backend": "universal_api",
                "config": {
                    "provider": "openai",
                    # A local proxy may not need a key; the OpenAI client requires a non-empty string.
                    "api_key": self.api_key or "not-used",
                    "base_url": self.base_url,
                    "model_name_or_path": self.model,
                    "embedding_dims": self.dimensions,
                    # `None` disables the vendor's char truncation (its default 8192 `max_tokens` cuts by length).
                    "max_tokens": None,
                },
            },
        )
        return self.GeneralTextMemory(config)

    def manifest(self) -> dict[str, Any]:
        document: dict[str, Any] = {
            "ok": True,
            "name": "memos",
            # No model runs at ingest or at search on this arm: the store is built from vectors and read by the
            # shared reader. Reported from the configuration that decides it rather than asserted.
            "build": "embedding",
            "version": VERSION,
            "notes": json.dumps(
                {
                    **self.notes,
                    "package": {"MemoryOS": VERSION, "qdrant-client": QDRANT_VERSION},
                    "extraction": "none: one memory item per turn, content unchanged",
                    "ranking": "GeneralTextMemory.search order; the vendor API drops the numeric score",
                    "items": self._items,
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
        self.memory.delete_all()
        self.sessions = 0
        self.turns = 0
        self.timestamped = 0
        self._items = 0
        return {"ok": True}

    def ingest(self, sessions: list[dict[str, Any]]) -> dict[str, Any]:
        skipped: list[str] = []
        accepted_sessions = 0
        items: list[tuple[str, str, int | None, Any]] = []
        for session_index, session in enumerate(sessions):
            turns = session.get("turns") or []
            sid = str(session.get("id") or f"session-{session_index}")
            if not turns:
                skipped.append(f"session {sid} had no turns")
                continue
            at = session.get("at")
            stamped = isinstance(at, (int, float)) and not isinstance(at, bool)
            accepted_sessions += 1
            if stamped:
                self.timestamped += 1
            for turn_index, turn in enumerate(turns):
                content = str(turn.get("content", ""))
                if not content:
                    skipped.append(f"session {sid} turn {turn_index} had no content")
                    continue
                metadata_kwargs: dict[str, Any] = {
                    "session_id": sid,
                    "source": "conversation",
                }
                if stamped:
                    metadata_kwargs["info"] = {"at": int(at)}  # type: ignore[arg-type]
                metadata = self.TextualMemoryMetadata(**metadata_kwargs)
                item = self.TextualMemoryItem(memory=content, metadata=metadata)
                items.append((sid, f"{sid}#{turn_index}", int(at) if stamped else None, item))
        # One `add` per batch: `GeneralTextMemory.add` embeds every item in the list in one provider request, and
        # `embedding-3` refuses more than 64 inputs per request, so the batch stays at 32 like the other arms.
        stored = 0
        for start in range(0, len(items), self.batch):
            chunk = items[start : start + self.batch]
            self._add_chunk(chunk, skipped)
            stored += len(chunk)
            self._items += len(chunk)
        self.sessions += accepted_sessions
        self.turns += stored
        if sessions and stored == 0:
            # Nothing was stored, so nothing can be retrieved, and a search over an empty index returns nothing for
            # every question. Reported as a refusal rather than a miss: the parent then prints a failed run instead
            # of a `0.0%` row that reads as "this system retrieves nothing".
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
            "sessions": accepted_sessions,
            "turns": stored,
            "skipped": skipped,
        }
        stats = _proxy_usage()
        if stats is not None:
            response["usage"] = stats
        return response

    def _add_chunk(self, chunk: list[tuple[str, str, int | None, Any]], skipped: list[str]) -> None:
        """Add one batch, falling back per item so one refused item does not lose the batch."""
        try:
            self.memory.add([entry[3] for entry in chunk])
            return
        except Exception as error:  # noqa: BLE001 - a refused batch is retried per item, then reported
            first_error = f"{type(error).__name__}: {error}"
        for sid, key, _at, item in chunk:
            try:
                self.memory.add([item])
            except Exception as error:  # noqa: BLE001 - a refused item is reportable, not fatal
                reason = first_error if len(chunk) > 1 else f"{type(error).__name__}: {error}"
                skipped.append(f"session {sid} item {key}: {reason}")

    def search(self, query: str, limit: int) -> dict[str, Any]:
        items = self.memory.search(query, top_k=int(limit))
        result: dict[str, Any] = {"ok": True, "hits": hits_from_items(list(items))}
        stats = _proxy_usage()
        if stats is not None:
            result["usage"] = stats
        return result


def main() -> int:
    driver = Driver()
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
                response = {"ok": True}
                while _CACHES:
                    cache = _CACHES.pop()
                    response["embedCache"] = cache.stats()
                    try:
                        cache.stop()
                    except Exception:  # noqa: BLE001 - shutdown must not fail because a close did
                        pass
            else:
                response = {"ok": False, "error": f"unknown op {op!r}"}
        except Exception as error:  # noqa: BLE001 - the parent classifies, this reports
            response = {"ok": False, "error": f"{type(error).__name__}: {error}"}
        print(json.dumps(response), flush=True)
        if op == "shutdown" and response.get("ok"):
            return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
