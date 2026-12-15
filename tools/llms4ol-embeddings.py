#!/usr/bin/env python3
"""Build the LLMs4OL semantic embedding table for one task from a dataset and its predictions.

The official 2026 scorer calls `SentenceTransformer("nomic-ai/nomic-embed-text-v1.5",
trust_remote_code=True)` and encodes every term of the gold and predicted triples of a case with
`normalize_embeddings=True`. The vectors are a pure function of the normalised term, so encoding the
sorted union once and scoring offline is the same arithmetic at zero model calls. This tool owns the
term collection (normalisation must match the scorer's `normalize`), the deterministic table layout
(`{model, terms, vectors}`) and the file hash the harness records; it never calls a model unless the
collection is complete and no `--collect-only` flag was given.

The union deliberately includes dataset fields (`terms`, `types`) and every prediction term: the
official scorer builds embeddings from the gold and predicted triples of each case, so a table that
omitted a predicted term would fail the scorer's lookup instead of reproducing the official run.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path


def normalise(term: str) -> str:
    return " ".join(term.strip().split()).lower()


def triples_of(raw: object, field: str, case_id: str) -> list[list[str]]:
    value = raw.get(field, []) if isinstance(raw, dict) else None
    if not isinstance(value, list):
        raise ValueError(f"case {case_id}: {field} is not a list")
    for entry in value:
        if (
            not isinstance(entry, list)
            or len(entry) != 3
            or not all(isinstance(part, str) and part.strip() for part in entry)
        ):
            raise ValueError(f"case {case_id}: {field} holds a malformed triple {entry!r}")
    return value


def strings_of(raw: dict, field: str, case_id: str) -> list[str]:
    value = raw.get(field, [])
    if not isinstance(value, list) or not all(isinstance(part, str) for part in value):
        raise ValueError(f"case {case_id}: {field} is not a list of strings")
    for part in value:
        if part.strip() == "":
            raise ValueError(f"case {case_id}: {field} holds a blank term")
    return value


def collect_terms(
    task: str,
    records: list[dict],
    predictions: dict[str, list[list[str]]],
) -> list[str]:
    """Every normalised term the official scorer would encode for this task and prediction set."""
    terms: set[str] = set()

    def add_triples(triples: list[list[str]]) -> None:
        for triple in triples:
            for part in triple:
                key = normalise(part)
                if key == "":
                    raise ValueError(f"triple holds a blank term: {triple!r}")
                terms.add(key)

    for index, raw in enumerate(records):
        if not isinstance(raw, dict):
            raise ValueError(f"record {index}: expected an object")
        case_id = raw.get("id", f"record {index}")
        if not isinstance(case_id, str) or case_id == "":
            raise ValueError(f"record {index}: expected a string id")
        for field in ("terms", "types"):
            for part in strings_of(raw, field, case_id):
                terms.add(normalise(part))
        if task == "A":
            add_triples(triples_of(raw, "primitive-ontology-triples", case_id))
        else:
            add_triples(triples_of(raw, "initial-primitive-ontology-triples", case_id))
            add_triples(triples_of(raw, "extended-primitive-ontology-triples", case_id))
    if not isinstance(predictions, dict):
        raise ValueError("predictions must be an object mapping case id to triples")
    for case_id, triples in predictions.items():
        if not isinstance(case_id, str) or case_id == "":
            raise ValueError("predictions: expected a non-empty case id")
        if not isinstance(triples, list):
            raise ValueError(f"predictions[{case_id}]: expected a list of triples")
        for entry in triples:
            if (
                not isinstance(entry, list)
                or len(entry) != 3
                or not all(isinstance(part, str) and part.strip() for part in entry)
            ):
                raise ValueError(f"predictions[{case_id}]: malformed triple {entry!r}")
        add_triples(triples)
    if not terms:
        raise ValueError("no terms collected from the dataset or predictions")
    return sorted(terms)


def encode(model_name: str, terms: list[str], batch_size: int):
    # Lazy import: --collect-only works offline with the standard library alone.
    from sentence_transformers import SentenceTransformer  # type: ignore[import-not-found]

    model = SentenceTransformer(model_name, trust_remote_code=True)
    return model.encode(
        terms,
        batch_size=batch_size,
        normalize_embeddings=True,
        convert_to_numpy=True,
        show_progress_bar=False,
    )


def write_table(path: Path, model_name: str, terms: list[str], vectors, digits: int) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        handle.write(
            f'{{"model": {json.dumps(model_name)}, "terms": {len(terms)}, "vectors": {{'
        )
        for index, term in enumerate(terms):
            row = vectors[index]
            values = ",".join(f"{float(value):.{digits}f}" for value in row)
            if index:
                handle.write(",")
            handle.write(f"{json.dumps(term)}:[{values}]")
        handle.write("}}\n")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return digest


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task", required=True, choices=["a", "b"])
    parser.add_argument("--dataset", required=True, help="LLMs4OL 2026 test_task_*.json")
    parser.add_argument("--predictions", required=False, help="predictions map JSON from a report")
    parser.add_argument("--model", default="nomic-ai/nomic-embed-text-v1.5")
    parser.add_argument("--out", required=True, help="output table or collected-term list")
    parser.add_argument("--batch-size", type=int, default=64)
    parser.add_argument("--digits", type=int, default=6)
    parser.add_argument(
        "--collect-only",
        action="store_true",
        help="write the collected terms JSON and exit without loading a model",
    )
    args = parser.parse_args(argv)
    try:
        records = json.loads(Path(args.dataset).read_text(encoding="utf-8"))
        if not isinstance(records, list) or not records:
            raise ValueError("dataset must be a non-empty list")
        predictions: dict[str, list[list[str]]] = {}
        if args.predictions is not None:
            predictions = json.loads(Path(args.predictions).read_text(encoding="utf-8"))
            if not isinstance(predictions, dict):
                raise ValueError("predictions must be an object mapping case id to triples")
        terms = collect_terms(args.task.upper(), records, predictions)
        if args.batch_size < 1 or args.digits < 0:
            raise ValueError("--batch-size must be positive and --digits non-negative")
        if args.collect_only:
            Path(args.out).parent.mkdir(parents=True, exist_ok=True)
            Path(args.out).write_text(
                json.dumps({"model": args.model, "terms": len(terms), "termList": terms}, indent=2)
                + "\n",
                encoding="utf-8",
            )
            print(f"collected {len(terms)} terms -> {args.out}")
            return 0
        vectors = encode(args.model, terms, args.batch_size)
        if len(vectors) != len(terms):
            raise ValueError(f"encoder returned {len(vectors)} vectors for {len(terms)} terms")
        digest = write_table(Path(args.out), args.model, terms, vectors, args.digits)
        print(f"wrote {len(terms)} x {len(vectors[0])} vectors -> {args.out}")
        print(f"sha256 {digest}")
        return 0
    except (ValueError, OSError, json.JSONDecodeError) as error:
        print(f"llms4ol-embeddings: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
