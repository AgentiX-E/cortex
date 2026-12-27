#!/usr/bin/env python3
"""Parquet interop: real files written by pyarrow are read by the built decoder.

The vitest suite builds its files from the format itself (a tiny Thrift Compact writer and page
assemblers) so a refusal can be aimed at one structure at a time. This test crosses the producer
boundary and checks the parser on a foreign writer's bytes: an uncompressed PLAIN table, a default
Snappy + dictionary-encoded table with nulls, a file split into several row groups, and a file
whose footer trailer is missing. The first three come back as one row chunk per row with the cell
values in schema order and no refusals; the truncated file is refused by name and exits 1.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "cortex-ingest.mjs"

COLUMNS = ["id", "score", "name", "flag"]


def ingest(path: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(TOOL), str(path)], cwd=str(REPO), capture_output=True, text=True, timeout=60
    )


def texts(path: Path) -> list[str]:
    script = (
        "import { readFile } from 'node:fs/promises';\n"
        "import { parquetAdapter } from './packages/cortex-ingestion/dist/index.js';\n"
        "const bytes = new Uint8Array(await readFile(process.argv[1]));\n"
        "const outcome = parquetAdapter.decoder.decode(\n"
        "  { ref: { uri: 'table.parquet', tenant: 'T', workspace: 'W' }, bytes },\n"
        "  { sourceHash: 'h', graph: 'g' },\n"
        ");\n"
        "console.log(JSON.stringify(outcome.chunks.map((chunk) => chunk.text)));\n"
    )
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(path)],
        cwd=str(REPO),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def three_rows() -> pa.Table:
    return pa.table(
        {
            "id": pa.array([1, 2, 3], type=pa.int64()),
            "score": pa.array([1.5, None, -0.25], type=pa.float64()),
            "name": pa.array(["alpha", "beta", None], type=pa.string()),
            "flag": pa.array([True, False, True], type=pa.bool_()),
        }
    )


def test_pyarrow_uncompressed_plain_table_ingests_rows(tmp_path: Path) -> None:
    path = tmp_path / "plain.parquet"
    pq.write_table(
        three_rows(), path, compression="none", use_dictionary=False, data_page_version="1.0"
    )
    result = ingest(path)
    assert result.returncode == 0, result.stderr
    summary = json.loads(result.stdout)
    assert summary["ok"] is True
    assert summary["formatId"] == "parquet" and summary["formatVersion"] == "1"
    assert summary["chunks"] == 3 and summary["anchors"] == 3
    assert summary["table"] == sorted(COLUMNS)
    assert summary["refusals"] == []
    assert texts(path) == [
        "id=1\tscore=1.5\tname=alpha\tflag=true",
        "id=2\tscore=null\tname=beta\tflag=false",
        "id=3\tscore=-0.25\tname=null\tflag=true",
    ]


def test_pyarrow_snappy_dictionary_table_with_nulls(tmp_path: Path) -> None:
    path = tmp_path / "snappy.parquet"
    pq.write_table(
        three_rows(), path, compression="snappy", use_dictionary=["name"], data_page_version="1.0"
    )
    result = ingest(path)
    assert result.returncode == 0, result.stderr
    summary = json.loads(result.stdout)
    assert summary["ok"] is True
    assert summary["formatId"] == "parquet"
    assert summary["chunks"] == 3 and summary["anchors"] == 3
    assert summary["refusals"] == []
    assert texts(path) == [
        "id=1\tscore=1.5\tname=alpha\tflag=true",
        "id=2\tscore=null\tname=beta\tflag=false",
        "id=3\tscore=-0.25\tname=null\tflag=true",
    ]


def test_pyarrow_several_row_groups_keep_row_order(tmp_path: Path) -> None:
    path = tmp_path / "groups.parquet"
    table = pa.table(
        {
            "id": pa.array([1, 2, 3, 4, 5], type=pa.int64()),
            "name": pa.array(["one", "two", "three", "four", "five"], type=pa.string()),
        }
    )
    pq.write_table(
        table,
        path,
        row_group_size=2,
        compression="gzip",
        use_dictionary=True,
        data_page_version="1.0",
    )
    result = ingest(path)
    assert result.returncode == 0, result.stderr
    summary = json.loads(result.stdout)
    assert summary["ok"] is True
    assert summary["chunks"] == 5 and summary["anchors"] == 5
    assert summary["table"] == ["id", "name"]
    assert summary["refusals"] == []
    assert texts(path) == [
        "id=1\tname=one",
        "id=2\tname=two",
        "id=3\tname=three",
        "id=4\tname=four",
        "id=5\tname=five",
    ]


def test_parquet_without_its_footer_trailer_is_refused_by_name(tmp_path: Path) -> None:
    whole = tmp_path / "whole.parquet"
    pq.write_table(three_rows(), whole, data_page_version="1.0")
    broken = tmp_path / "broken.parquet"
    broken.write_bytes(whole.read_bytes()[:-4])
    result = ingest(broken)
    assert result.returncode == 1
    summary = json.loads(result.stdout)
    assert summary["ok"] is False
    assert summary["refusals"] == [
        {"reason": "decode-failed", "detail": "parquet: missing the PAR1 header or footer magic"}
    ]
