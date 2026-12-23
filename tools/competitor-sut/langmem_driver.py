#!/usr/bin/env python3
"""LangMem as a system under test: its long-term memory store, read through its own search tool.

## What this system is

`langchain-ai/langmem` (MIT) is LangChain's memory toolkit rather than a service. Its long-term memory has two
halves: a pair of tools over a LangGraph `BaseStore` (`create_manage_memory_tool`, `create_search_memory_tool`)
and a background manager (`ReflectionExecutor`) that extracts and consolidates memories with a model. The
second half spends a model call per session -- `build: llm` in the protocol's cost classes, and on a 500-question
corpus that is a bill rather than a comparison -- so the arm this driver measures is the first half: the store
and its own search tool, `build: embedding`.

## The three facts a reader needs before quoting a number from this driver

**1. The search is LangMem's own, called through its own tool.** `search` invokes the `StructuredTool` returned by
`create_search_memory_tool(namespace=..., store=...)` and parses the JSON list it answers with. The ranking is
LangGraph's `InMemoryStore` vector index over the `content` field, in the embedding space every other arm in this
repository reads the corpus in.

**2. A memory is a turn, and nothing is rewritten.** `ingest` stores one item per turn under a key built from the
session id and the turn index, with the turn's text unchanged. No extraction runs, no model decides what to keep:
the row is the toolkit's retrieval with nothing between the corpus and the index. That is what makes it comparable
to the other retrieval arms here, and it is also what separates it from MRAgent's `LangMem 3.26M` token arm, which
is a different configuration of the same package (see `docs/PLAN-COMPETITOR-HARNESS.md`).

**3. The vector space is the repository's, and the manifest says which one.** Zhipu `embedding-3` at 1024
dimensions -- the registered arm's own space -- through its OpenAI-compatible endpoint. `openai-cached` puts the
content-addressed cache in front of the endpoint (`embed_cache_proxy.py`); the vectors come back unchanged, so the
system under test sees the same input either way, and `openai` is the control for it.

## Why the embedding request is written here rather than borrowed

`embedding-3` is a variable-dimension model: the same text at 1024 and at 256 widths is two different vectors, and
the cache proxy treats the width as part of a vector's identity. `langchain-openai`'s `OpenAIEmbeddings` sends
`dimensions` only for models it recognises as variable-dimension, so a wrapper around it would silently fall back to
the vendor's default width against an index built for the configured one. Sending the field explicitly is three
lines and removes the class of failure rather than documenting it.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from typing import Any

# This driver's own directory, so `embed_cache_proxy` resolves as a sibling module without installing anything.
sys.path.append(str(__import__("pathlib").Path(__file__).resolve().parent))

NAMESPACE = ("longmemeval",)

# Embedders this process started, for the same lifetime reason the other drivers record: the manifest reads their
# counters at the end of the run, so the object has to outlive configuration.
_CACHES: list[Any] = []


def _dist(name: str) -> str:
    try:
        from importlib.metadata import version as _version

        return _version(name)
    except Exception:  # pragma: no cover - a tree without the package refuses before a manifest is asked
        return "unknown"


VERSION = _dist("langmem")
LANGGRAPH_VERSION = _dist("langgraph")


class EmbeddingClient:
    """One OpenAI-compatible `/embeddings` endpoint, one model, one width."""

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


class BatchEmbedder:
    """The callable LangGraph's store accepts, with a memo and a batched prefill.

    `InMemoryStore.put` embeds one item per call, so ingesting a five-hundred-turn haystack would be five hundred
    requests if the callable went to the network each time. `prefetch` embeds the question's texts in batches
    before the puts, and the callable is a dict lookup during them. The memo dies with the store on `reset`, so one
    question's vectors can never answer another's lookup.
    """

    def __init__(self, client: EmbeddingClient, batch: int = 32) -> None:
        self.client = client
        self.batch = max(1, int(batch))
        self.memo: dict[str, list[float]] = {}
        self.batched = 0
        self.single = 0

    def prefetch(self, texts: list[str]) -> None:
        unique = list(dict.fromkeys(texts))
        missing = [text for text in unique if text not in self.memo]
        for start in range(0, len(missing), self.batch):
            chunk = missing[start : start + self.batch]
            vectors = self.client.embed(chunk)
            self.batched += len(chunk)
            for text, vector in zip(chunk, vectors):
                self.memo[text] = vector

    def __call__(self, texts: list[str]) -> list[list[float]]:
        missing = [text for text in texts if text not in self.memo]
        if missing:
            vectors = self.client.embed(missing)
            self.single += len(missing)
            for text, vector in zip(missing, vectors):
                self.memo[text] = vector
        return [self.memo[text] for text in texts]


def build_embedder() -> tuple[dict[str, Any], EmbeddingClient, BatchEmbedder]:
    """Resolve the embedding space from the environment, or refuse with the reason."""
    mode = os.environ.get("LANGMEM_EMBEDDER", "openai-cached")
    dimensions = int(
        os.environ.get("LANGMEM_EMBEDDING_DIMS")
        or os.environ.get("ZHIPU_EMBED_DIMENSIONS")
        or os.environ.get("EMBEDDING_DIMENSIONS")
        or "1024"
    )
    # Names the workflow actually sets win; the driver-specific names take precedence over them, and the older
    # `*_EMBEDDING_*` spellings remain as fallbacks for dispatches that still set them.
    base_url = (
        os.environ.get("LANGMEM_EMBEDDER_BASE_URL")
        or os.environ.get("ZHIPU_BASE_URL")
        or "https://open.bigmodel.cn/api/paas/v4"
    )
    api_key = os.environ.get("ZHIPU_API_KEY") or os.environ.get("OPENAI_API_KEY") or ""
    model = (
        os.environ.get("LANGMEM_EMBEDDER_MODEL")
        or os.environ.get("ZHIPU_EMBED_MODEL")
        or os.environ.get("ZHIPU_EMBEDDING_MODEL")
        or "embedding-3"
    )
    batch = int(os.environ.get("LANGMEM_EMBED_BATCH", "32"))
    notes: dict[str, Any] = {"mode": mode, "model": model, "dims": dimensions, "base_url": base_url}
    if mode == "openai-cached":
        # The cache sits between this driver and the endpoint because the protocol resets the store per question
        # and the LongMemEval haystack reuses sessions across questions; the vectors are the endpoint's own, so the
        # system under test sees the same input. `docs/03-execution-plan.md` section 14.130 states the criteria.
        import embed_cache_proxy

        cache_path = os.environ.get("LANGMEM_EMBED_CACHE_PATH") or "/tmp/langmem-embed-cache.sqlite"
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
        raise ValueError(f"LANGMEM_EMBEDDER {mode!r} is not one of 'openai-cached' or 'openai'")
    client = EmbeddingClient(base_url, api_key, model, dimensions)
    return notes, client, BatchEmbedder(client, batch)


def load_stack() -> tuple[Any, Any]:
    """The two packages this driver needs, imported where a missing one is a named refusal."""
    try:
        from langgraph.store.memory import InMemoryStore
        from langmem import create_search_memory_tool
    except Exception as error:  # pragma: no cover - exercised by a dispatch, not by a unit test without the packages
        print(f"langmem is not importable: {error}", file=sys.stderr)
        raise SystemExit(3)
    return InMemoryStore, create_search_memory_tool


def _proxy_usage() -> dict[str, Any] | None:
    """What this arm's model calls spent, read from the metering proxy when one is in the path.

    LangMem's measured arm calls no model, so this is zero calls when a proxy is present and `None` when not: the
    report prints `—` for an unmeasured arm, and a zero would be read as a free one.
    """
    base = os.environ.get("SUT_LLM_BASE_URL") or os.environ.get("DEEPSEEK_API_BASE")
    if not base:
        return None
    root = base.rstrip("/").removesuffix("/v1")
    try:
        with urllib.request.urlopen(f"{root}/stats?prefix=langmem", timeout=10) as response:
            stats = json.loads(response.read().decode("utf-8"))
    except Exception:  # noqa: BLE001 - an unreachable proxy is "not measured", not a run failure
        return None
    return {
        "calls": int(stats.get("calls") or 0),
        "prompt_tokens": int(stats.get("prompt_tokens") or 0),
        "completion_tokens": int(stats.get("completion_tokens") or 0),
    }


def normalise_hits(payload: Any) -> list[dict[str, Any]]:
    """The search tool's answer, reduced to the protocol's hit list.

    `create_search_memory_tool` returns `utils.dumps([m.dict() for m in memories])`: a JSON list of item dicts
    whose `value` is what `ingest` stored and whose `score` is the store's similarity. A payload that is not a list
    is a refusal rather than an empty answer -- an empty list is the claim "nothing matched", and a wrong shape is a
    broken tool. Nothing is truncated here: the parent fails a run that returned more than `limit`, and a driver
    that trimmed would hide that behind a plausible order.
    """
    if isinstance(payload, str):
        payload = json.loads(payload)
    if not isinstance(payload, list):
        raise ValueError(f"search tool answered {type(payload).__name__}, not a list")
    hits: list[dict[str, Any]] = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        value = item.get("value") if isinstance(item.get("value"), dict) else {}
        text = value.get("content")
        if not isinstance(text, str) or not text:
            continue
        hit: dict[str, Any] = {"text": text}
        score = item.get("score")
        if isinstance(score, (int, float)) and not isinstance(score, bool):
            hit["score"] = float(score)
        at = value.get("at")
        if isinstance(at, (int, float)) and not isinstance(at, bool):
            hit["at"] = int(at)
        hits.append(hit)
    return hits


class Driver:
    def __init__(self) -> None:
        self.notes, self.client, self.embedder = build_embedder()
        self.InMemoryStore, self.create_search_memory_tool = load_stack()
        self.store: Any = None
        self.tool: Any = None
        self._fresh_store()
        self.sessions = 0
        self.turns = 0
        self.timestamped = 0
        self._items = 0

    def _fresh_store(self) -> None:
        """One empty store and one search tool over it.

        LangGraph's `InMemoryStore` has no clear operation, and a store rebound is cleaner than reaching into its
        private dicts: `reset` between questions then costs one allocation and cannot leave a vector behind.
        """
        self.store = self.InMemoryStore(
            index={"dims": int(self.notes["dims"]), "embed": self.embedder, "fields": ["content"]}
        )
        # The namespace is a plain tuple with no `{...}` placeholder: this driver serves one user (the question
        # being asked), and the parent `reset`s the store between questions, which is what makes one namespace
        # correct rather than a shared store across questions.
        self.tool = self.create_search_memory_tool(namespace=NAMESPACE, store=self.store)

    def manifest(self) -> dict[str, Any]:
        document: dict[str, Any] = {
            "ok": True,
            "name": "langmem",
            # No model runs at ingest or at search on this arm: the store is built from vectors and read by the
            # shared reader. Reported from the configuration that decides it rather than asserted.
            "build": "embedding",
            "version": VERSION,
            "notes": json.dumps(
                {
                    **self.notes,
                    "package": {"langmem": VERSION, "langgraph": LANGGRAPH_VERSION},
                    "namespace": list(NAMESPACE),
                    "items": self._items,
                    "timestamped_sessions": self.timestamped,
                    "extraction": "none: one memory item per turn, content unchanged",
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
        self.embedder.memo.clear()
        self._fresh_store()
        self.sessions = 0
        self.turns = 0
        self.timestamped = 0
        self._items = 0
        return {"ok": True}

    def ingest(self, sessions: list[dict[str, Any]]) -> dict[str, Any]:
        skipped: list[str] = []
        accepted_sessions = 0
        items: list[tuple[str, str, str, dict[str, Any]]] = []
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
                value: dict[str, Any] = {
                    "content": content,
                    "role": str(turn.get("role", "")),
                    "session": sid,
                }
                if stamped:
                    value["at"] = int(at)  # type: ignore[arg-type]
                items.append((sid, f"{sid}#{turn_index}", content, value))
        # Embed the question's texts in batches before the puts: `store.put` embeds one item per call, and the
        # batched prefill keeps the endpoint's request count at ceil(turns / batch) rather than one per turn.
        self.embedder.prefetch([content for _, _, content, _ in items])
        stored = 0
        for sid, key, _content, value in items:
            try:
                self.store.put(NAMESPACE, key, value)
            except Exception as error:  # noqa: BLE001 - a refused item is reportable, not fatal
                skipped.append(f"session {sid} item {key}: {type(error).__name__}: {error}")
                continue
            stored += 1
        self.sessions += accepted_sessions
        self.turns += stored
        self._items += stored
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

    def search(self, query: str, limit: int) -> dict[str, Any]:
        raw = self.tool.invoke({"query": query, "limit": int(limit)})
        result: dict[str, Any] = {"ok": True, "hits": normalise_hits(raw)}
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
