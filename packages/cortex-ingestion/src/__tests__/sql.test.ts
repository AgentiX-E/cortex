/**
 * The sql adapter over DDL text: probing, tokenizer refusals, statement splitting, every supported
 * `CREATE` / `COMMENT` form, id de-duplication and every named refusal.
 *
 * The fixtures are DDL strings rather than a SQL engine's output, because a refusal is aimed at one
 * statement at a time; `tools/__tests__/test_sql_interop.py` crosses the producer boundary by running
 * the same dialect through SQLite and comparing the tables, columns and indexes SQLite reports.
 */
import { describe, expect, it } from 'vitest';

import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { sqlAdapter } from '../adapters/structured/sql.js';

function entry() {
  if (sqlAdapter.detector === undefined || sqlAdapter.decoder === undefined) {
    throw new Error('sql adapter fixture is incomplete');
  }
  return { detector: sqlAdapter.detector, decoder: sqlAdapter.decoder };
}

const { detector, decoder } = entry();
const utf8 = new TextEncoder();

function blobOf(text: string, fileName?: string): SourceBlob {
  return {
    ref: { uri: fileName ?? 'schema.sql', tenant: 'T', workspace: 'W' },
    bytes: utf8.encode(text),
  };
}

function decode(text: string): DecodeOutcome {
  return decoder.decode(blobOf(text), { sourceHash: 'h', graph: 'g' });
}

function failureOf(text: string): string {
  const outcome = decode(text);
  expect(outcome.chunks).toHaveLength(0);
  expect(outcome.refusals).toHaveLength(1);
  return `${outcome.refusals[0]?.reason}: ${outcome.refusals[0]?.detail}`;
}

function sliceCp(text: string, start: number, end: number): string {
  return [...text].slice(start, end).join('');
}

function expectSpans(text: string): void {
  for (const chunk of decode(text).chunks) {
    expect(chunk.text).toBe(sliceCp(text, chunk.span.start, chunk.span.end));
  }
}

describe('sql probe', () => {
  it('accepts a hint, an extension or a leading CREATE and refuses other content', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(
      detector.probe(utf8.encode('CREATE TABLE t (a int);'), { formatHint: 'sql' }),
    ).toMatchObject({ ok: true, formatId: 'sql', confidence: 0.95 });
    expect(detector.probe(utf8.encode('SELECT 1'), { fileName: 'schema.ddl' })).toMatchObject({
      ok: true,
      formatId: 'sql',
      confidence: 0.95,
    });
    expect(
      detector.probe(utf8.encode('-- note\n/* block */\ncreate table t (a int)'), {}),
    ).toMatchObject({ ok: true, formatId: 'sql', confidence: 0.85 });
    expect(detector.probe(utf8.encode('SELECT 1;'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(utf8.encode("CREATE TABLE t (a text default 'oops)"), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });
});

describe('sql tokenizer refusals', () => {
  it('names an unterminated string, quoted identifier or block comment with its code point', () => {
    expect(failureOf("CREATE TABLE t (a text default 'oops);")).toBe(
      'decode-failed: sql: unterminated string literal at code point 31',
    );
    expect(failureOf('CREATE TABLE "oops (a int);')).toBe(
      'decode-failed: sql: unterminated quoted identifier at code point 13',
    );
    expect(failureOf('CREATE TABLE `oops (a int);')).toBe(
      'decode-failed: sql: unterminated quoted identifier at code point 13',
    );
    expect(failureOf('CREATE TABLE [oops (a int);')).toBe(
      'decode-failed: sql: unterminated quoted identifier at code point 13',
    );
    expect(failureOf('CREATE TABLE t (a int); /* oops')).toBe(
      'decode-failed: sql: unterminated block comment at code point 24',
    );
  });

  it('unquotes doubled closing characters in strings and all three identifier styles', () => {
    const text = 'CREATE TABLE "t""1" (`c``1` INT, [b]]1] VARCHAR(10) DEFAULT \'it\'\'s\');';
    const [chunk] = decode(text).chunks;
    expect(chunk?.labels).toMatchObject({ name: 't"1', columns: 'c`1, b]1' });
    expect(chunk?.cells).toEqual({
      'c`1': '`c``1` INT',
      'b]1': "[b]]1] VARCHAR(10) DEFAULT 'it''s'",
    });
    expectSpans(text);
  });

  it('treats stray closing brackets and punctuation as punctuation, not identifier starts', () => {
    const text = 'CREATE TABLE t (scores INT[], tags INT[3], odd INT DEFAULT x])';
    const [chunk] = decode(text).chunks;
    expect(chunk?.cells).toEqual({
      scores: 'scores INT[]',
      tags: 'tags INT[3]',
      odd: 'odd INT DEFAULT x]',
    });
  });
});

describe('sql statements', () => {
  it('reports an empty source, a semicolon-only source and a comment-only source as empty', () => {
    expect(failureOf('')).toBe('empty: sql source has no statements');
    expect(failureOf(' ; ; \n ;')).toBe('empty: sql source has no statements');
    expect(failureOf('-- just a note\n/* and another */\n')).toBe(
      'empty: sql source has no statements',
    );
  });

  it('splits statements on semicolons, keeps the last without one and anchors each span', () => {
    const text = ';;\nCREATE TABLE a (id INT);\n\n  CREATE TABLE b (id INT)';
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['table-a', 'table-b']);
    expect(outcome.chunks[0]?.text).toBe('CREATE TABLE a (id INT);');
    expect(outcome.chunks[1]?.text).toBe('CREATE TABLE b (id INT)');
    expect(outcome.chunks.every((chunk) => chunk.kind === 'symbol')).toBe(true);
    expectSpans(text);
  });

  it('refuses one statement by name and still decodes the statements around it', () => {
    const text =
      'CREATE TABLE kept (id INT);\nINSERT INTO kept VALUES (1);\nSELECT * FROM kept;\nCREATE TABLE after (x TEXT);';
    const outcome = decode(text);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['table-kept', 'table-after']);
    expect(outcome.refusals.map((refusal) => refusal.detail)).toEqual([
      'sql: unsupported statement "INSERT" at code point 28',
      'sql: unsupported statement "SELECT" at code point 57',
    ]);
    expectSpans(text);
  });

  it('de-duplicates chunk ids for a repeated definition', () => {
    const text =
      'CREATE TABLE dup (a INT); CREATE TABLE dup (a INT); CREATE TABLE dup (a INT); CREATE VIEW dup AS SELECT 1;';
    expect(decode(text).chunks.map((chunk) => chunk.id)).toEqual([
      'table-dup',
      'table-dup-2',
      'table-dup-3',
      'view-dup',
    ]);
  });

  it('keeps code-point spans exact around astral characters', () => {
    const text = '-- 🚀 note\nCREATE TABLE "naïve" ("café" TEXT DEFAULT \'🎉\');';
    const [chunk] = decode(text).chunks;
    expect(chunk?.text).toBe('CREATE TABLE "naïve" ("café" TEXT DEFAULT \'🎉\');');
    expect(chunk?.labels).toMatchObject({ name: 'naïve', columns: 'café' });
    expectSpans(text);
  });
});

describe('sql CREATE TABLE', () => {
  it('reads a flat table into one symbol chunk with column cells and lifted labels', () => {
    const text =
      'CREATE TABLE users (id BIGINT PRIMARY KEY, email VARCHAR(255) NOT NULL UNIQUE, score NUMERIC(10, 2) DEFAULT 0);';
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toEqual([
      {
        id: 'table-users',
        kind: 'symbol',
        span: { start: 0, end: text.length },
        text,
        labels: {
          role: 'table',
          name: 'users',
          columns: 'id, email, score',
          primaryKey: 'id',
        },
        cells: {
          id: 'id BIGINT PRIMARY KEY',
          email: 'email VARCHAR(255) NOT NULL UNIQUE',
          score: 'score NUMERIC(10, 2) DEFAULT 0',
        },
      },
    ]);
    expectSpans(text);
  });

  it('records schema, temporary, unique sets, foreign keys and inline indexes in labels', () => {
    const text =
      'CREATE OR REPLACE TEMPORARY TABLE app.items (\n' +
      '  id INT,\n' +
      '  sku VARCHAR(32),\n' +
      '  org_id INT REFERENCES orgs (id) ON DELETE CASCADE NOT NULL,\n' +
      '  CONSTRAINT items_pk PRIMARY KEY (id, sku),\n' +
      '  CONSTRAINT items_sku_uq UNIQUE KEY sku_uq (sku),\n' +
      '  UNIQUE (org_id),\n' +
      '  CONSTRAINT items_org_fk FOREIGN KEY (org_id) REFERENCES orgs (id) ON UPDATE RESTRICT,\n' +
      '  FOREIGN KEY (org_id) REFERENCES orgs,\n' +
      '  CHECK (id > 0 AND (sku IS NOT NULL)),\n' +
      '  KEY idx_sku (sku),\n' +
      '  KEY (org_id),\n' +
      '  INDEX idx_pair (org_id, sku)\n' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;';
    const [chunk] = decode(text).chunks;
    expect(chunk?.id).toBe('table-app.items');
    expect(chunk?.labels).toEqual({
      role: 'table',
      name: 'items',
      schema: 'app',
      temporary: 'true',
      columns: 'id, sku, org_id',
      primaryKey: 'id, sku',
      unique: 'sku; org_id',
      references: 'org_id -> orgs(id); org_id -> orgs(id); org_id -> orgs',
      indexes: 'idx_sku(sku); org_id; idx_pair(org_id, sku)',
    });
    expect(chunk?.cells?.['org_id']).toBe(
      'org_id INT REFERENCES orgs (id) ON DELETE CASCADE NOT NULL',
    );
    expectSpans(text);
  });

  it('keeps quoted names, multi-part schemas and IF NOT EXISTS', () => {
    const text =
      'CREATE TABLE IF NOT EXISTS catalog."public"."Order Lines" ("Line Id" INT, "SKU" TEXT, PRIMARY KEY ("Line Id"));';
    const [chunk] = decode(text).chunks;
    expect(chunk?.labels).toEqual({
      role: 'table',
      name: 'Order Lines',
      schema: 'catalog.public',
      columns: 'Line Id, SKU',
      primaryKey: 'Line Id',
    });
    expect(chunk?.cells?.['Line Id']).toBe('"Line Id" INT');
  });

  it('reads TEMP as temporary and scans column constraints past CHECK groups and extra words', () => {
    const text =
      'CREATE TEMP TABLE t (a INT CHECK ((a > 0) AND a < 10) COMMENT \'kept\' COLLATE "C", b TEXT GENERATED ALWAYS AS (expr) STORED);';
    const [chunk] = decode(text).chunks;
    expect(chunk?.labels).toEqual({
      role: 'table',
      name: 't',
      temporary: 'true',
      columns: 'a, b',
    });
    expect(chunk?.cells?.['a']).toBe(
      'a INT CHECK ((a > 0) AND a < 10) COMMENT \'kept\' COLLATE "C"',
    );
  });

  it('handles column-level REFERENCES with and without a column list and a named foreign key', () => {
    const text = 'CREATE TABLE t (org INT REFERENCES "Org" ("Id"), ref INT REFERENCES orgs);';
    const [chunk] = decode(text).chunks;
    expect(chunk?.labels?.references).toBe('org -> Org(Id); ref -> orgs');

    const named = decode('CREATE TABLE t (a INT, b INT, FOREIGN KEY fk_ab (a) REFERENCES o (b));')
      .chunks[0];
    expect(named?.labels?.references).toBe('a -> o(b)');
  });

  it('reads a table whose only items are constraints and a single complex column as one column', () => {
    const simple = decode('CREATE TABLE only (id INT, PRIMARY KEY (id));').chunks[0];
    expect(simple?.labels).toMatchObject({ columns: 'id', primaryKey: 'id' });

    const expression = decode('CREATE TABLE t (lower(email) TEXT);').chunks[0];
    expect(expression?.labels).toMatchObject({ name: 't', columns: 'lower' });
    expect(expression?.cells).toEqual({ lower: 'lower(email) TEXT' });
  });

  it('refuses CREATE TABLE names and clauses that cannot be read', () => {
    expect(failureOf('CREATE TABLE (a INT);')).toBe(
      'decode-failed: sql: CREATE TABLE needs a name at code point 13',
    );
    expect(failureOf('CREATE TABLE app. (a INT);')).toBe(
      'decode-failed: sql: CREATE TABLE has a dot with no name after it',
    );
    expect(failureOf('CREATE TABLE IF EXISTS t (a INT);')).toBe(
      'decode-failed: sql: CREATE TABLE IF expects NOT EXISTS',
    );
    expect(failureOf('CREATE TABLE t AS SELECT 1;')).toBe(
      'decode-failed: sql: CREATE TABLE "t" uses AS, which this decoder does not read',
    );
    expect(failureOf('CREATE TABLE t LIKE other;')).toBe(
      'decode-failed: sql: CREATE TABLE "t" uses LIKE, which this decoder does not read',
    );
    expect(failureOf('CREATE TABLE t;')).toBe(
      'decode-failed: sql: CREATE TABLE "t" has no column list',
    );
    expect(failureOf('CREATE TABLE t (a INT')).toBe(
      'decode-failed: sql: CREATE TABLE "t" has unbalanced parentheses',
    );
    expect(failureOf('CREATE TABLE t (a INT,);')).toBe(
      'decode-failed: sql: CREATE TABLE "t" has a trailing comma',
    );
    expect(failureOf('CREATE TABLE t (, a INT);')).toBe(
      'decode-failed: sql: CREATE TABLE "t" has an empty item',
    );
    expect(failureOf('CREATE TABLE t ();')).toBe(
      'decode-failed: sql: CREATE TABLE "t" declares no columns',
    );
    expect(failureOf('CREATE TABLE t (a INT, a TEXT);')).toBe(
      'decode-failed: sql: table "t" declares column "a" twice',
    );
    expect(failureOf('CREATE TABLE t (113 INT);')).toBe(
      'decode-failed: sql: table "t" has a column definition starting with "113"',
    );
    expect(failureOf('CREATE TABLE t (a NOT NULL);')).toBe(
      'decode-failed: sql: column "a" in table "t" has no type',
    );
  });

  it('refuses malformed table constraints by name', () => {
    expect(failureOf('CREATE TABLE t (a INT, CONSTRAINT c EXCLUDE (a));')).toBe(
      'decode-failed: sql: table "t" has an unsupported constraint starting with "CONSTRAINT"',
    );
    expect(failureOf('CREATE TABLE t (a INT, CONSTRAINT (a));')).toBe(
      'decode-failed: sql: table "t" has a CONSTRAINT with no name',
    );
    expect(failureOf('CREATE TABLE t (a INT, PRIMARY (a));')).toBe(
      'decode-failed: sql: table "t" has PRIMARY without KEY',
    );
    expect(failureOf('CREATE TABLE t (a INT, FOREIGN (a) REFERENCES o (a));')).toBe(
      'decode-failed: sql: table "t" has FOREIGN without KEY',
    );
    expect(failureOf('CREATE TABLE t (a INT, FOREIGN KEY (a) (b));')).toBe(
      'decode-failed: sql: table "t" has a foreign key without REFERENCES',
    );
    expect(failureOf('CREATE TABLE;')).toBe(
      'decode-failed: sql: CREATE TABLE needs a name at code point the end',
    );
    expect(failureOf('CREATE TABLE t (a INT, CHECK a > 0);')).toBe(
      'decode-failed: sql: a CHECK constraint of table "t" needs a parenthesised list',
    );
  });

  it('allows an extra constraint name and column-level primary key in both spellings', () => {
    const text = 'CREATE TABLE t (a INT PRIMARY KEY, b INT, CONSTRAINT t_key UNIQUE (a, b));';
    const [chunk] = decode(text).chunks;
    expect(chunk?.labels).toMatchObject({ primaryKey: 'a', unique: 'a, b' });
  });
});

describe('sql CREATE VIEW, INDEX and TYPE', () => {
  it('reads a view with a column list, a query and an optional schema', () => {
    const text =
      'CREATE OR REPLACE VIEW sales.open_orders (id, total) AS SELECT id, total FROM orders WHERE total > 0;';
    const [chunk] = decode(text).chunks;
    expect(chunk?.id).toBe('view-sales.open_orders');
    expect(chunk?.kind).toBe('symbol');
    expect(chunk?.labels).toEqual({
      role: 'view',
      name: 'open_orders',
      schema: 'sales',
      columns: 'id, total',
    });
    expect(chunk?.cells).toEqual({
      name: 'sales.open_orders',
      columns: 'id, total',
      query: 'SELECT id, total FROM orders WHERE total > 0',
    });
    expectSpans(text);
  });

  it('reads a temporary view without a column list and refuses a missing AS or query', () => {
    const temp = decode('CREATE TEMPORARY VIEW plain AS SELECT 1;').chunks[0];
    expect(temp?.labels).toEqual({
      role: 'view',
      name: 'plain',
      temporary: 'true',
    });
    expect(temp?.cells).toEqual({ name: 'plain', query: 'SELECT 1' });

    expect(failureOf('CREATE VIEW v SELECT 1;')).toBe(
      'decode-failed: sql: CREATE VIEW "v" has no AS clause',
    );
    expect(failureOf('CREATE VIEW v AS')).toBe(
      'decode-failed: sql: CREATE VIEW "v" has an empty query',
    );
  });

  it('reads unique and plain indexes, with CONCURRENTLY, IF NOT EXISTS and expression columns', () => {
    const text =
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS sales.by_email ON sales.users (lower(email), id DESC) WHERE active;';
    const [chunk] = decode(text).chunks;
    expect(chunk?.id).toBe('index-sales.by_email');
    expect(chunk?.labels).toEqual({
      role: 'index',
      name: 'by_email',
      schema: 'sales',
      table: 'sales.users',
      unique: 'true',
    });
    expect(chunk?.cells).toEqual({
      name: 'sales.by_email',
      table: 'sales.users',
      columns: 'lower(email), id DESC',
      unique: 'true',
    });
    expectSpans(text);

    const plain = decode('CREATE INDEX ix ON t (a);').chunks[0];
    expect(plain?.labels).toEqual({
      role: 'index',
      name: 'ix',
      table: 't',
      unique: 'false',
    });
    expect(plain?.cells?.unique).toBe('false');
  });

  it('refuses an index without ON, without a table or without a column list', () => {
    expect(failureOf('CREATE INDEX ix t (a);')).toBe(
      'decode-failed: sql: CREATE INDEX "ix" has no ON clause',
    );
    expect(failureOf('CREATE INDEX ix ON (a);')).toBe(
      'decode-failed: sql: the table of index "ix" needs a name at code point 19',
    );
    expect(failureOf('CREATE INDEX ix ON t;')).toBe(
      'decode-failed: sql: the column list of index "ix" needs a parenthesised list',
    );
  });

  it('reads an enum type and refuses other type forms, non-literal values and missing lists', () => {
    const text = "CREATE TYPE app.mood AS ENUM ('happy', 'it''s fine');";
    const [chunk] = decode(text).chunks;
    expect(chunk?.id).toBe('type-app.mood');
    expect(chunk?.kind).toBe('symbol');
    expect(chunk?.labels).toEqual({
      role: 'enum',
      name: 'mood',
      schema: 'app',
      values: "happy, it's fine",
    });
    expect(chunk?.cells).toEqual({ name: 'app.mood', values: "happy, it's fine" });

    const empty = decode('CREATE TYPE nothing AS ENUM ();').chunks[0];
    expect(empty?.labels).toEqual({ role: 'enum', name: 'nothing', values: '' });

    expect(failureOf('CREATE TYPE pair AS (a INT, b INT);')).toBe(
      'decode-failed: sql: CREATE TYPE "pair" uses a form other than AS ENUM, which this decoder does not read',
    );
    expect(failureOf('CREATE TYPE mood AS ENUM;')).toBe(
      'decode-failed: sql: the enum "mood" needs a parenthesised list',
    );
    expect(failureOf('CREATE TYPE mood AS ENUM (1);')).toBe(
      'decode-failed: sql: CREATE TYPE "mood" has an enum value that is not a string literal',
    );
    expect(failureOf("CREATE TYPE mood AS ENUM ('a' 'b');")).toBe(
      'decode-failed: sql: CREATE TYPE "mood" has an enum value that is not a string literal',
    );
  });
});

describe('sql COMMENT ON', () => {
  it('reads comments on tables, columns, views and indexes with an unescaped string value', () => {
    const text =
      "COMMENT ON TABLE app.users IS 'people';\n" +
      "COMMENT ON COLUMN app.users.email IS 'login''s address';\n" +
      "COMMENT ON VIEW app.active IS 'live rows';\n" +
      "COMMENT ON INDEX app.by_email IS 'lookup';";
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toEqual([
      {
        id: 'comment-table-app.users',
        kind: 'block',
        span: { start: 0, end: text.split('\n')[0]?.length },
        text: "COMMENT ON TABLE app.users IS 'people';",
        labels: { role: 'comment', target: 'table:app.users', kind: 'table' },
        cells: { target: 'table:app.users', comment: 'people' },
      },
      {
        id: 'comment-column-app.users.email',
        kind: 'block',
        span: {
          start: (text.split('\n')[0]?.length ?? 0) + 1,
          end: (text.split('\n')[0]?.length ?? 0) + 1 + (text.split('\n')[1]?.length ?? 0),
        },
        text: "COMMENT ON COLUMN app.users.email IS 'login''s address';",
        labels: { role: 'comment', target: 'column:app.users.email', kind: 'column' },
        cells: { target: 'column:app.users.email', comment: "login's address" },
      },
      {
        id: 'comment-view-app.active',
        kind: 'block',
        span: {
          start: (text.split('\n')[0]?.length ?? 0) + 1 + (text.split('\n')[1]?.length ?? 0) + 1,
          end:
            (text.split('\n')[0]?.length ?? 0) +
            1 +
            (text.split('\n')[1]?.length ?? 0) +
            1 +
            (text.split('\n')[2]?.length ?? 0),
        },
        text: "COMMENT ON VIEW app.active IS 'live rows';",
        labels: { role: 'comment', target: 'view:app.active', kind: 'view' },
        cells: { target: 'view:app.active', comment: 'live rows' },
      },
      {
        id: 'comment-index-app.by_email',
        kind: 'block',
        span: {
          start:
            (text.split('\n')[0]?.length ?? 0) +
            (text.split('\n')[1]?.length ?? 0) +
            (text.split('\n')[2]?.length ?? 0) +
            3,
          end: text.length,
        },
        text: "COMMENT ON INDEX app.by_email IS 'lookup';",
        labels: { role: 'comment', target: 'index:app.by_email', kind: 'index' },
        cells: { target: 'index:app.by_email', comment: 'lookup' },
      },
    ]);
    expectSpans(text);
  });

  it('refuses malformed COMMENT statements by name', () => {
    expect(failureOf("COMMENT TABLE t IS 'x';")).toBe(
      'decode-failed: sql: COMMENT needs ON after COMMENT',
    );
    expect(failureOf("COMMENT ON SCHEMA s IS 'x';")).toBe(
      'decode-failed: sql: COMMENT ON SCHEMA is not read',
    );
    expect(failureOf('COMMENT ON')).toBe('decode-failed: sql: COMMENT ON nothing is not read');
    expect(failureOf("COMMENT ON COLUMN email IS 'x';")).toBe(
      'decode-failed: sql: COMMENT ON COLUMN "email" names no table',
    );
    expect(failureOf("COMMENT ON TABLE t 'x';")).toBe(
      'decode-failed: sql: COMMENT ON table:t has no IS clause',
    );
    expect(failureOf('COMMENT ON TABLE t IS')).toBe(
      'decode-failed: sql: COMMENT ON table:t has no comment string',
    );
    expect(failureOf('COMMENT ON TABLE t IS NULL;')).toBe(
      'decode-failed: sql: COMMENT ON table:t IS NULL is not read',
    );
    expect(failureOf('COMMENT ON TABLE t IS 123;')).toBe(
      'decode-failed: sql: COMMENT ON table:t needs a string literal',
    );
  });
});

describe('sql CREATE dispatch', () => {
  it('refuses unsupported statements, bare CREATE and unknown CREATE objects', () => {
    expect(failureOf('(a int);')).toBe(
      'decode-failed: sql: unsupported statement "(" at code point 0',
    );
    expect(failureOf('DROP TABLE t;')).toBe(
      'decode-failed: sql: unsupported statement "DROP" at code point 0',
    );
    expect(failureOf('CREATE FUNCTION f() RETURNS int;')).toBe(
      'decode-failed: sql: unsupported statement "CREATE FUNCTION" at code point 0',
    );
    expect(failureOf('CREATE;')).toBe(
      'decode-failed: sql: unsupported statement "CREATE nothing" at code point 0',
    );
    expect(failureOf('CREATE OR TABLE t (a INT);')).toBe(
      'decode-failed: sql: CREATE OR expects REPLACE',
    );
    expect(failureOf('CREATE UNIQUE TABLE t (a INT);')).toBe(
      'decode-failed: sql: CREATE UNIQUE is only read before INDEX',
    );
    expect(failureOf('CREATE UNIQUE VIEW v AS SELECT 1;')).toBe(
      'decode-failed: sql: CREATE UNIQUE is only read before INDEX',
    );
    expect(failureOf('CREATE UNIQUE TYPE t AS ENUM ();')).toBe(
      'decode-failed: sql: CREATE UNIQUE is only read before INDEX',
    );
  });

  it('keeps refusals independent: a bad statement does not hide a good one after it', () => {
    const text = 'CREATE TABLE bad (x);\nCREATE TABLE good (y INT);';
    const outcome = decode(text);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['table-good']);
    expect(outcome.refusals.map((refusal) => refusal.detail)).toEqual([
      'sql: column "x" in table "bad" has no type',
    ]);
  });
});
