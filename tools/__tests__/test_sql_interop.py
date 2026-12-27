#!/usr/bin/env python3
"""SQL DDL interop: a schema SQLite accepts is the same schema the decoder reports.

The vitest suite builds its expectations from literal DDL strings, one statement per refusal. This
test crosses the producer boundary the other way: it hands one schema to Python's `sqlite3`, lets
SQLite parse and create it, and compares what `sqlite_master` and `PRAGMA table_info` say with the
chunks `sqlAdapter` returns for the same text. A column the decoder misses, invents or orders
differently fails here without any hand-written expectation to drift.
"""

from __future__ import annotations

import json
import sqlite3
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / "tools" / "cortex-ingest.mjs"

SCHEMA = """-- a small schema SQLite accepts as written
CREATE TABLE orgs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE users (
  id INTEGER NOT NULL,
  org_id INTEGER NOT NULL REFERENCES orgs (id),
  email TEXT NOT NULL,
  score REAL DEFAULT 0,
  CONSTRAINT users_pk PRIMARY KEY (id),
  UNIQUE (org_id, email),
  CHECK (score >= 0)
);
CREATE UNIQUE INDEX users_email_idx ON users (email);
CREATE VIEW active_users AS SELECT id, email FROM users WHERE score > 0;
"""


def ingest(path: Path) -> tuple[int, dict]:
    result = subprocess.run(
        ["node", str(TOOL), str(path)], cwd=str(REPO), capture_output=True, text=True, timeout=60
    )
    return result.returncode, json.loads(result.stdout)


def decode(text: str) -> dict:
    script = (
        "import { sqlAdapter } from './packages/cortex-ingestion/dist/index.js';\n"
        "const bytes = new TextEncoder().encode(process.argv[1]);\n"
        "const outcome = sqlAdapter.decoder.decode(\n"
        "  { ref: { uri: 'schema.sql', tenant: 'T', workspace: 'W' }, bytes },\n"
        "  { sourceHash: 'h', graph: 'g' },\n"
        ");\n"
        "console.log(JSON.stringify({ chunks: outcome.chunks, refusals: outcome.refusals }));\n"
    )
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script, "--", text],
        cwd=str(REPO),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_sqlite_and_the_decoder_agree_on_tables_columns_indexes_and_views(tmp_path: Path) -> None:
    connection = sqlite3.connect(":memory:")
    connection.executescript(SCHEMA)
    objects = dict(
        connection.execute("SELECT name, type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
    )
    assert objects == {
        "orgs": "table",
        "users": "table",
        "users_email_idx": "index",
        "active_users": "view",
    }
    columns = {
        table: [row[1] for row in connection.execute(f"PRAGMA table_info({table})")]
        for table in ("orgs", "users")
    }
    assert columns == {
        "orgs": ["id", "name"],
        "users": ["id", "org_id", "email", "score"],
    }
    connection.close()

    outcome = decode(SCHEMA)
    assert outcome["refusals"] == []
    by_id = {chunk["id"]: chunk for chunk in outcome["chunks"]}
    assert list(by_id) == ["table-orgs", "table-users", "index-users_email_idx", "view-active_users"]

    for table, expected in columns.items():
        chunk = by_id[f"table-{table}"]
        assert list(chunk["cells"]) == expected
        assert chunk["labels"]["columns"] == ", ".join(expected)
        assert chunk["text"] in SCHEMA
        assert chunk["kind"] == "symbol"

    assert by_id["table-users"]["labels"]["primaryKey"] == "id"
    assert by_id["table-users"]["labels"]["unique"] == "org_id, email"
    assert by_id["table-users"]["labels"]["references"] == "org_id -> orgs(id)"
    assert by_id["index-users_email_idx"]["cells"] == {
        "name": "users_email_idx",
        "table": "users",
        "columns": "email",
        "unique": "true",
    }
    assert by_id["view-active_users"]["cells"]["query"] == (
        "SELECT id, email FROM users WHERE score > 0"
    )


def test_cli_ingests_a_sql_file_with_comments_and_comments_on(tmp_path: Path) -> None:
    path = tmp_path / "schema.sql"
    path.write_text(
        SCHEMA
        + "CREATE TYPE mood AS ENUM ('happy', 'sad');\n"
        + "COMMENT ON TABLE users IS 'people who signed in';\n"
        + "COMMENT ON COLUMN users.email IS 'login''s address';\n",
        encoding="utf-8",
    )
    code, summary = ingest(path)
    assert code == 0
    assert summary["ok"] is True
    assert summary["formatId"] == "sql"
    assert summary["formatVersion"] == "1"
    assert summary["chunks"] == 7
    assert summary["anchors"] == 7
    assert summary["refusals"] == []


def test_unsupported_statement_is_refused_by_name_without_hiding_the_table(tmp_path: Path) -> None:
    path = tmp_path / "one.sql"
    path.write_text("CREATE TABLE kept (id INT);\nINSERT INTO kept VALUES (1);\n", encoding="utf-8")
    code, summary = ingest(path)
    assert code == 0
    assert summary["chunks"] == 1
    assert summary["refusals"] == [
        {"reason": "decode-failed", "detail": 'sql: unsupported statement "INSERT" at code point 28'}
    ]


def test_malformed_table_constraint_is_refused_by_name(tmp_path: Path) -> None:
    path = tmp_path / "broken.sql"
    path.write_text("CREATE TABLE broken (id INT, PRIMARY (id));\n", encoding="utf-8")
    code, summary = ingest(path)
    assert code == 1
    assert summary == {
        "ok": False,
        "refusals": [
            {"reason": "decode-failed", "detail": 'sql: table "broken" has PRIMARY without KEY'}
        ],
    }
