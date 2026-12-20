#!/usr/bin/env python3
"""Export the MemoryAgentBench Conflict_Resolution split to the JSON rows the L4 tool reads.

Usage:
  python3 tools/mab-prepare.py --parquet Conflict_Resolution.parquet --out conflict-resolution.json

The parquet file is the `ai-hyz/MemoryAgentBench` Conflict_Resolution split downloaded from
HuggingFace. Only the four columns the instrument uses are carried: source, context, questions,
answers. No data file is committed to the repository; this script reproduces the export from the
public dataset.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def rows_from_frame(frame) -> list[dict]:
    rows: list[dict] = []
    for _, record in frame.iterrows():
        metadata = record["metadata"]
        rows.append(
            {
                "source": str(metadata["source"]),
                "context": str(record["context"]),
                "questions": [str(question) for question in record["questions"]],
                "answers": [
                    [str(answer) for answer in answers]
                    if isinstance(answers, (list, tuple))
                    else [str(answers)]
                    for answers in record["answers"]
                ],
            }
        )
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--parquet", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    import pandas as pd  # imported lazily so --help works without the optional dependency

    frame = pd.read_parquet(args.parquet)
    rows = rows_from_frame(frame)
    Path(args.out).write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {len(rows)} rows to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
