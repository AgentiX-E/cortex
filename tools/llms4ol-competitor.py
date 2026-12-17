#!/usr/bin/env python3
"""Run the LLMs4OL 2026 champion Task A or Task B pipeline with DeepSeek as its generator.

## Why this script exists

Constraint 18 of the campaign asks for the open-source competitors to be measured on a GitHub
Runner with the same LLM cortex uses, not quoted from a paper whose model and harness differ. The
2026 champion (pro-team) published its pipeline at commit `7c43bf7c4bad9d160552b23cdfedf17845cc6e94`
(see `.github/workflows/ontology-competitor.yml` for the pinned revision). Task B is a few-shot
prompt built from the two most similar training contexts retrieved with `all-MiniLM-L6-v2`, a
robust JSON triple parser, a pattern-based term-typing pass, and a deterministic closed-vocabulary
filter. Task A (`task_a_flagship_v2.py`, the module `main.py` dispatches) is the improved flagship
pipeline: five retrieved training contexts, its own sharpened system prompt, `MAX_NEW_TOKENS=900`,
its robust parser and order-preserving deduplication; the repository's own `run()` intentionally
does not merge the regex pattern extractor for Task A, so neither does this driver.

This driver keeps every one of those steps identical and replaces only the generation backend: the
competitor's `build_prompt_b` / `pattern_type_terms` / `constrain_b` (Task B) or
`build_prompt_improved` (Task A) and parsers are imported from the downloaded repository, while the
Qwen2.5-14B-Instruct completion is requested from DeepSeek's OpenAI-compatible endpoint. The
retrieval code is the same `all-MiniLM-L6-v2` model with the same normalised dot-product ranking,
instantiated on CPU because a GitHub Runner has no GPU.

## Reproducibility and budget

Cases are read from the public 2026 test file and ordered by `id`, the same deterministic subset
`tools/llms4ol-bench.mjs` selects with `--limit N`. Every call is guarded against a worst-case
CNY ceiling at the declared Flash rates before it is sent, and the returned `usage` is accumulated
into the same token-and-cost ledger the cortex arm prints. A run that stops at the ceiling reports
`complete: false` and the number of cases actually attempted, so a partial reading cannot be
mistaken for a full one.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

RATES_CNY_PER_MILLION = {
    "deepseek-chat": (2.0, 8.0),
    "deepseek-flash": (2.0, 8.0),
    "deepseek-v4-flash": (2.0, 8.0),
}


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task", choices=["a", "b"], default="b", help="LLMs4OL task whose champion pipeline to mirror")
    parser.add_argument("--input", required=True, help="public test_task_{a,b}.json")
    parser.add_argument("--train", required=True, help="public train_task_{a,b}.json")
    parser.add_argument("--competitor-dir", required=True, help="directory holding START_HERE.py and the task module")
    parser.add_argument("--model", default=os.environ.get("DEEPSEEK_MODEL", "deepseek-chat"))
    parser.add_argument("--limit", type=int, default=100)
    parser.add_argument("--budget-cny", type=float, default=1.0)
    parser.add_argument("--label", default="competitor-pro-team-task-b")
    parser.add_argument("--out", required=True, help="predictions map: case id to triples")
    parser.add_argument("--meta-out", required=True, help="run ledger: tokens, cost, completeness")
    return parser.parse_args(argv)


def rates_for(model: str) -> tuple[float, float]:
    if model not in RATES_CNY_PER_MILLION:
        raise SystemExit(f"unknown model {model!r}; add its rates before running it")
    return RATES_CNY_PER_MILLION[model]


def worst_case_cost_cny(messages: list[dict], max_tokens: int, rates: tuple[float, float]) -> float:
    """Upper bound for one call: prompt characters cannot need fewer than one token per three."""
    text = json.dumps(messages, ensure_ascii=False)
    prompt_tokens = math.ceil(len(text) / 3)
    return (prompt_tokens * rates[0] + max_tokens * rates[1]) / 1_000_000


def call_deepseek(
    endpoint: str,
    api_key: str,
    model: str,
    messages: list[dict],
    max_tokens: int,
) -> tuple[str, int, int]:
    payload = json.dumps(
        {
            "model": model,
            "messages": messages,
            "max_tokens": max_tokens,
            "temperature": 0,
            "stream": False,
        }
    ).encode()
    request = urllib.request.Request(
        endpoint,
        data=payload,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                body = json.loads(response.read().decode())
            choices = body.get("choices")
            usage = body.get("usage")
            if not isinstance(choices, list) or not choices or not isinstance(usage, dict):
                raise ValueError("response carries no choices or usage")
            content = choices[0].get("message", {}).get("content")
            if not isinstance(content, str):
                raise ValueError("response message has no string content")
            return (
                content,
                int(usage.get("prompt_tokens", 0)),
                int(usage.get("completion_tokens", 0)),
            )
        except urllib.error.HTTPError as error:
            last_error = error
            if error.code not in (429, 500, 502, 503, 504):
                break
            time.sleep(2 * (attempt + 1))
        except (urllib.error.URLError, TimeoutError) as error:
            last_error = error
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"DeepSeek call failed: {last_error}")


def retrieve_examples(train: list[dict], queries: list[str], top_k: int) -> list[list[dict]]:
    """The competitor's normalised dot-product retrieval, on CPU with the same MiniLM model.

    The arithmetic is written over plain Python sequences (the model's `tolist()` output) rather
    than importing numpy here: the repository's CI Python has no scientific stack, and the driver
    tests must exercise this exact function without one. Dot products, normalisation by the model
    and the top-k order are identical to the competitor's `argpartition`/`argsort` path.
    """
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2", device="cpu")

    def encode(texts: list[str]) -> list[list[float]]:
        raw = model.encode(
            texts,
            batch_size=256,
            normalize_embeddings=True,
            convert_to_numpy=True,
        )
        return [[float(value) for value in row] for row in raw]

    train_embeddings = encode([item["context"] for item in train])
    query_embeddings = encode(queries)
    results: list[list[dict]] = []
    for query in query_embeddings:
        scored = [
            (sum(left * right for left, right in zip(query, row)), index)
            for index, row in enumerate(train_embeddings)
        ]
        scored.sort(key=lambda pair: (-pair[0], pair[1]))
        results.append([train[index] for _, index in scored[:top_k]])
    return results


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    competitor = Path(args.competitor_dir).resolve()
    sys.path.insert(0, str(competitor))
    import START_HERE  # type: ignore[import-not-found]

    if args.task == "a":
        import task_a_flagship_v2  # type: ignore[import-not-found]

        pipeline = task_a_flagship_v2
        top_k = int(getattr(pipeline, "TOP_K_EXAMPLES", 5))
    else:
        import task_b_reuse  # type: ignore[import-not-found]

        pipeline = task_b_reuse
        top_k = 2

    api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if api_key == "":
        raise SystemExit("DEEPSEEK_API_KEY is required for the competitor run")
    raw_cases = json.loads(Path(args.input).read_text())
    if not isinstance(raw_cases, list) or not raw_cases:
        raise SystemExit(f"{args.input} is not a non-empty JSON array")
    train = json.loads(Path(args.train).read_text())
    ordered = sorted(raw_cases, key=lambda case: str(case["id"]))
    selected = ordered if args.limit == 0 else ordered[: args.limit]

    examples = retrieve_examples(train, [case["context"] for case in selected], top_k=top_k)
    if args.task == "a":
        messages_list = [
            pipeline.build_prompt_improved(case["context"], retrieved)
            for case, retrieved in zip(selected, examples)
        ]
    else:
        messages_list = [
            pipeline.build_prompt_b(case, retrieved)
            for case, retrieved in zip(selected, examples)
        ]
    base_url = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com/v1").rstrip("/")
    endpoint = f"{base_url}/chat/completions"
    rates = rates_for(args.model)
    max_tokens = int(getattr(pipeline, "MAX_NEW_TOKENS", 200))

    predictions: dict[str, list[list[str]]] = {}
    prompt_tokens = 0
    completion_tokens = 0
    spent_cny = 0.0
    attempted = 0
    budget_stopped = 0
    for index, (case, messages) in enumerate(zip(selected, messages_list)):
        worst = worst_case_cost_cny(messages, max_tokens, rates)
        if spent_cny + worst > args.budget_cny:
            budget_stopped = len(selected) - index
            break
        content, prompt_used, completion_used = call_deepseek(
            endpoint, api_key, args.model, messages, max_tokens
        )
        prompt_tokens += prompt_used
        completion_tokens += completion_used
        spent_cny += (prompt_used * rates[0] + completion_used * rates[1]) / 1_000_000
        if args.task == "a":
            # The champion's Task A run keeps the LLM triples only (its own comment: the regex
            # pattern extractor produced sentence fragments that hurt precision) and dedupes in
            # emission order before writing the submission.
            seen: set[tuple[str, ...]] = set()
            final = []
            for triple in pipeline.parse_triples(content):
                key = tuple(triple)
                if key in seen:
                    continue
                seen.add(key)
                final.append(list(triple))
        else:
            llm_triples = START_HERE.parse_triples(content)
            pattern_triples = pipeline.pattern_type_terms(case)
            merged = {tuple(t) for t in llm_triples} | {tuple(t) for t in pattern_triples}
            final = START_HERE.constrain_b([list(t) for t in sorted(merged)], case)
        predictions[str(case["id"])] = final
        attempted += 1

    meta = {
        "tool": "tools/llms4ol-competitor.py",
        "competitor": "team-pro-integration_OntoLearner_Submission",
        "task": args.task.upper(),
        "model": args.model,
        "label": args.label,
        "requested": len(selected),
        "attempted": attempted,
        "budgetStopped": budget_stopped,
        "budgetCny": args.budget_cny,
        "complete": attempted == len(selected) and budget_stopped == 0,
        "spent": {
            "promptTokens": prompt_tokens,
            "completionTokens": completion_tokens,
            "cny": round(spent_cny, 6),
            "rates": {"promptPerMillionCny": rates[0], "completionPerMillionCny": rates[1]},
        },
        "maxTokens": max_tokens,
        "examplesPerCase": top_k,
    }
    Path(args.out).write_text(json.dumps(predictions, indent=2) + "\n")
    Path(args.meta_out).write_text(json.dumps(meta, indent=2) + "\n")
    print(json.dumps(meta, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
