/**
 * SQL DDL adapter: one chunk per schema statement, anchored to the statement's raw slice.
 *
 * ## What a DDL file carries as knowledge
 *
 * A schema is the densest prose a database project has: table names, column types, keys, foreign-key
 * edges, enumerations and comments. The unit a reader looks for is the statement — `CREATE TABLE
 * users (…)` is one definition, not forty overlapping column chunks — so each supported statement
 * becomes one chunk whose span is its exact source slice and whose `cells` hold the column
 * declarations (or the view query, index columns, enum values, comment text). Table-level facts
 * (primary key, unique sets, foreign-key edges, inline indexes) are lifted into `labels` so a later
 * stage can read an edge without re-parsing the cell text.
 *
 * ## Why a tokenizer and a hand-written subset rather than a parser dependency
 *
 * The package ships zero runtime dependencies and every decoder is held to 100% statement, branch,
 * function and line coverage, which a general SQL parser's dialect matrix cannot satisfy (its branches
 * are neither reachable from a DDL subset nor ours to test). What DDL needs is a token stream with
 * exact code-point positions — identifiers in three quoting styles, single-quoted strings, line and
 * block comments — and a recursive descent over `CREATE TABLE / VIEW / INDEX / TYPE` and
 * `COMMENT ON`. Everything else is a named refusal (`decode-failed`, `sql: …`) rather than a guess;
 * a statement that fails does not stop the statements after it, so one unsupported statement in a
 * migration file still yields every table around it.
 *
 * ## What is deliberately not read
 *
 * `ALTER TABLE`, `INSERT`, `SELECT`, `DROP` and every other non-DDL statement are refused by name;
 * `CREATE TABLE … AS` and `… LIKE` are refused rather than given an invented column list; CHECK
 * expressions, generated columns, defaults and partition clauses are kept inside the cell's raw text
 * but not interpreted; PostgreSQL array suffixes stay part of the type text. Double-quoted,
 * backtick-quoted and bracket-quoted identifiers are accepted and unquoted, with doubled closing
 * characters as escapes; telephone-case and dollar-quoted bodies are out of scope.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'sql';
const VERSION = '1';
const EXTENSIONS = ['.sql', '.ddl'];

/** Raised inside one statement's parser; turned into a named `decode-failed` refusal for that statement. */
class SqlFailure extends Error {}

type TokenKind = 'word' | 'quoted' | 'string' | 'number' | 'punct' | 'other';

type Token = {
  readonly kind: TokenKind;
  /** Unquoted content for identifiers and strings; the character itself for punctuation. */
  readonly value: string;
  /** Code-point offsets of the token in the decoded text. */
  readonly start: number;
  readonly end: number;
};

type TokenizeResult = { readonly tokens: readonly Token[] } | { readonly failure: string };

const WORD_START = /[A-Za-z_$]/;
const WORD_PART = /[A-Za-z0-9_$]/;
const DIGIT = /[0-9]/;

function isWordStart(character: string): boolean {
  return WORD_START.test(character) || character.codePointAt(0)! > 0x7f;
}

function isWordPart(character: string): boolean {
  return WORD_PART.test(character) || character.codePointAt(0)! > 0x7f;
}

/** Read a delimited run, doubling the closing character as the escape; `undefined` when unclosed. */
function readDelimited(
  chars: readonly string[],
  from: number,
  close: string,
): { value: string; end: number } | undefined {
  let at = from + 1;
  let value = '';
  while (at < chars.length) {
    const character = chars[at] as string;
    if (character === close) {
      if (chars[at + 1] === close) {
        value += close;
        at += 2;
        continue;
      }
      return { value, end: at + 1 };
    }
    value += character;
    at += 1;
  }
  return undefined;
}

/**
 * Split the text into tokens with code-point positions.
 *
 * Whitespace is dropped; `--` comments run to the end of the line and `/* … *\/` comments to their
 * closing pair. An unterminated string, quoted identifier or block comment is a whole-file failure
 * because no later statement can be trusted to start where the text says.
 */
function tokenize(text: string): TokenizeResult {
  const chars = Array.from(text);
  const tokens: Token[] = [];
  let at = 0;
  const push = (kind: TokenKind, value: string, from: number, end: number): void => {
    tokens.push({ kind, value, start: from, end });
  };
  while (at < chars.length) {
    const character = chars[at] as string;
    if (
      character === ' ' ||
      character === '\t' ||
      character === '\n' ||
      character === '\r' ||
      character === '\f'
    ) {
      at += 1;
      continue;
    }
    if (character === '-' && chars[at + 1] === '-') {
      at += 2;
      while (at < chars.length && chars[at] !== '\n') at += 1;
      continue;
    }
    if (character === '/' && chars[at + 1] === '*') {
      const start = at;
      at += 2;
      let closed = false;
      while (at < chars.length) {
        if (chars[at] === '*' && chars[at + 1] === '/') {
          at += 2;
          closed = true;
          break;
        }
        at += 1;
      }
      if (!closed) return { failure: `unterminated block comment at code point ${start}` };
      continue;
    }
    if (character === "'" || character === '"' || character === '`' || character === '[') {
      const close = character === '[' ? ']' : character;
      const start = at;
      const read = readDelimited(chars, at, close);
      if (read === undefined) {
        return {
          failure:
            character === "'"
              ? `unterminated string literal at code point ${start}`
              : `unterminated quoted identifier at code point ${start}`,
        };
      }
      push(character === "'" ? 'string' : 'quoted', read.value, start, read.end);
      at = read.end;
      continue;
    }
    if (isWordStart(character)) {
      const start = at;
      at += 1;
      while (at < chars.length && isWordPart(chars[at] as string)) at += 1;
      push('word', chars.slice(start, at).join(''), start, at);
      continue;
    }
    if (DIGIT.test(character)) {
      const start = at;
      at += 1;
      while (at < chars.length && (DIGIT.test(chars[at] as string) || chars[at] === '.')) at += 1;
      push('number', chars.slice(start, at).join(''), start, at);
      continue;
    }
    if (
      character === '(' ||
      character === ')' ||
      character === ',' ||
      character === ';' ||
      character === '.'
    ) {
      push('punct', character, at, at + 1);
      at += 1;
      continue;
    }
    if (character === ']') {
      // A stray `]` is punctuation, not an identifier start: Postgres `int[]` needs no bracket quoting.
      push('punct', character, at, at + 1);
      at += 1;
      continue;
    }
    push('other', character, at, at + 1);
    at += 1;
  }
  return { tokens };
}

type Statement = { readonly from: number; readonly to: number; readonly endCp: number };

/** Split the token stream on top-level semicolons, keeping the semicolon inside the statement's span. */
function splitStatements(tokens: readonly Token[]): Statement[] {
  const statements: Statement[] = [];
  let from = 0;
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at] as Token;
    if (token.kind === 'punct' && token.value === ';') {
      if (at > from) statements.push({ from, to: at, endCp: token.end });
      from = at + 1;
    }
  }
  if (tokens.length > from) {
    statements.push({ from, to: tokens.length, endCp: (tokens[tokens.length - 1] as Token).end });
  }
  return statements;
}

const TABLE_ITEM_KEYWORDS = new Set([
  'CONSTRAINT',
  'PRIMARY',
  'UNIQUE',
  'FOREIGN',
  'CHECK',
  'KEY',
  'INDEX',
]);
const COLUMN_CONSTRAINT = new Set([
  'NOT',
  'NULL',
  'DEFAULT',
  'PRIMARY',
  'UNIQUE',
  'REFERENCES',
  'CHECK',
  'CONSTRAINT',
  'GENERATED',
  'COLLATE',
  'COMMENT',
  'AUTO_INCREMENT',
  'AUTOINCREMENT',
  'IDENTITY',
  'ON',
  'STORED',
  'VIRTUAL',
  'ALWAYS',
]);

function upperOf(token: Token | undefined): string | undefined {
  return token !== undefined && token.kind === 'word' ? token.value.toUpperCase() : undefined;
}

function isPunct(token: Token | undefined, value: string): boolean {
  return token !== undefined && token.kind === 'punct' && token.value === value;
}

function isName(token: Token | undefined): boolean {
  return token !== undefined && (token.kind === 'word' || token.kind === 'quoted');
}

type ParsedStatement = {
  readonly kind: NormalisedChunk['kind'];
  readonly idBase: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly cells: Readonly<Record<string, string>>;
};

/** One statement's working state: the text, its tokens and a moving cursor. */
type Parser = {
  readonly text: string;
  readonly tokens: readonly Token[];
  at: number;
};

function rawBetween(text: string, from: Token, to: Token): string {
  return sliceCodePoints(text, from.start, to.end);
}

function peek(parser: Parser, offset = 0): Token | undefined {
  return parser.tokens[parser.at + offset];
}

function wordIs(parser: Parser, value: string, offset = 0): boolean {
  return upperOf(peek(parser, offset)) === value;
}

/** Consume a multi-word keyword sequence such as `NOT EXISTS` when all of it is present. */
function eatWords(parser: Parser, words: readonly string[]): boolean {
  if (!words.every((word, index) => wordIs(parser, word, index))) return false;
  parser.at += words.length;
  return true;
}

/** Read `a`, `a.b` or `a.b.c`; returns the parts and advances past them. */
function readDottedName(parser: Parser, what: string): string[] {
  const first = peek(parser);
  if (!isName(first)) {
    throw new SqlFailure(
      `${what} needs a name at code point ${first === undefined ? 'the end' : String(first.start)}`,
    );
  }
  const parts = [(first as Token).value];
  parser.at += 1;
  for (;;) {
    const dot = peek(parser);
    if (!isPunct(dot, '.')) break;
    const next = peek(parser, 1);
    if (!isName(next)) throw new SqlFailure(`${what} has a dot with no name after it`);
    parts.push((next as Token).value);
    parser.at += 2;
  }
  return parts;
}

function qualify(parts: readonly string[]): { name: string; schema: string | undefined } {
  const last = parts[parts.length - 1] as string;
  if (parts.length === 1) return { name: last, schema: undefined };
  return { name: last, schema: parts.slice(0, -1).join('.') };
}

/** Step past one balanced parenthesised group; the item splitter has already balanced it. */
function skipBalanced(parser: Parser, what: string): void {
  if (!isPunct(peek(parser), '(')) throw new SqlFailure(`${what} needs a parenthesised list`);
  let depth = 0;
  for (; parser.at < parser.tokens.length; parser.at += 1) {
    const token = parser.tokens[parser.at] as Token;
    if (isPunct(token, '(')) depth += 1;
    if (isPunct(token, ')')) {
      depth -= 1;
      if (depth === 0) {
        parser.at += 1;
        return;
      }
    }
  }
}

/** Read a parenthesised list, splitting its items on top-level commas. */
function readParenItems(parser: Parser, what: string): Token[][] {
  if (!isPunct(peek(parser), '(')) throw new SqlFailure(`${what} needs a parenthesised list`);
  parser.at += 1;
  const items: Token[][] = [];
  let current: Token[] = [];
  let depth = 0;
  while (parser.at < parser.tokens.length) {
    const token = parser.tokens[parser.at] as Token;
    if (isPunct(token, '(')) depth += 1;
    if (isPunct(token, ')')) {
      if (depth === 0) {
        if (current.length === 0 && items.length > 0)
          throw new SqlFailure(`${what} has a trailing comma`);
        if (current.length > 0) items.push(current);
        parser.at += 1;
        return items;
      }
      depth -= 1;
    }
    if (isPunct(token, ',') && depth === 0) {
      if (current.length === 0) throw new SqlFailure(`${what} has an empty item`);
      items.push(current);
      current = [];
    } else {
      current.push(token);
    }
    parser.at += 1;
  }
  throw new SqlFailure(`${what} has unbalanced parentheses`);
}

/** Render each parenthesised item as its identifier when it is a bare name, else as raw text. */
function itemsToColumns(text: string, items: readonly Token[][]): string[] {
  return items.map((item) => {
    const [only, ...rest] = item as [Token, ...Token[]];
    if (rest.length === 0 && isName(only)) return only.value;
    return rawBetween(text, item[0] as Token, item[item.length - 1] as Token);
  });
}

/** Read a parenthesised column list into column names (bare identifiers) or raw expressions. */
function readColumnList(parser: Parser, what: string): string[] {
  return itemsToColumns(parser.text, readParenItems(parser, what));
}

function parseColumn(
  parser: Parser,
  table: string,
  item: readonly Token[],
  state: { primary: string[]; references: string[] },
): { name: string; cell: string } {
  const first = item[0] as Token;
  if (!isName(first)) {
    throw new SqlFailure(
      `table "${table}" has a column definition starting with "${rawBetween(parser.text, first, first)}"`,
    );
  }
  const name = first.value;
  let typeEnd = 1;
  while (typeEnd < item.length && !COLUMN_CONSTRAINT.has(upperOf(item[typeEnd]) ?? ''))
    typeEnd += 1;
  if (typeEnd === 1) throw new SqlFailure(`column "${name}" in table "${table}" has no type`);
  // Scan the constraints for the two facts that leave the column and describe the table: a primary
  // key membership and a foreign-key edge. Everything else stays in the cell's raw text.
  let at = typeEnd;
  while (at < item.length) {
    const upper = upperOf(item[at]);
    if (upper === 'PRIMARY' && upperOf(item[at + 1]) === 'KEY') {
      state.primary.push(name);
      at += 2;
      continue;
    }
    if (upper === 'REFERENCES') {
      const mark: Parser = { text: parser.text, tokens: item, at: at + 1 };
      const target = readDottedName(mark, `the REFERENCES of column "${name}"`).join('.');
      let columns = '';
      if (isPunct(item[mark.at], '(')) {
        columns = `(${readColumnList(mark, `the REFERENCES of column "${name}"`).join(', ')})`;
      }
      state.references.push(`${name} -> ${target}${columns}`);
      at = mark.at;
      continue;
    }
    if (upper === 'CHECK' && isPunct(item[at + 1], '(')) {
      let depth = 0;
      at += 1;
      while (at < item.length) {
        if (isPunct(item[at], '(')) depth += 1;
        if (isPunct(item[at], ')')) {
          depth -= 1;
          if (depth === 0) break;
        }
        at += 1;
      }
    }
    at += 1;
  }
  const last = item[item.length - 1] as Token;
  return { name, cell: rawBetween(parser.text, first, last) };
}

function parseTableConstraint(
  parser: Parser,
  table: string,
  item: readonly Token[],
  state: { primary: string[]; unique: string[]; references: string[]; indexes: string[] },
): void {
  const local: Parser = { text: parser.text, tokens: item, at: 0 };
  if (wordIs(local, 'CONSTRAINT')) {
    local.at += 1;
    if (!isName(peek(local)))
      throw new SqlFailure(`table "${table}" has a CONSTRAINT with no name`);
    local.at += 1;
  }
  const head = upperOf(peek(local));
  if (head === 'PRIMARY') {
    local.at += 1;
    if (!wordIs(local, 'KEY')) throw new SqlFailure(`table "${table}" has PRIMARY without KEY`);
    local.at += 1;
    state.primary.push(...readColumnList(local, `the primary key of table "${table}"`));
    return;
  }
  if (head === 'UNIQUE') {
    local.at += 1;
    if (wordIs(local, 'KEY') || wordIs(local, 'INDEX')) local.at += 1;
    if (isName(peek(local))) local.at += 1;
    state.unique.push(readColumnList(local, `a unique constraint of table "${table}"`).join(', '));
    return;
  }
  if (head === 'FOREIGN') {
    local.at += 1;
    if (!wordIs(local, 'KEY')) throw new SqlFailure(`table "${table}" has FOREIGN without KEY`);
    local.at += 1;
    if (isName(peek(local))) local.at += 1;
    const columns = readColumnList(local, `a foreign key of table "${table}"`).join(', ');
    if (!wordIs(local, 'REFERENCES')) {
      throw new SqlFailure(`table "${table}" has a foreign key without REFERENCES`);
    }
    local.at += 1;
    const target = readDottedName(local, `the foreign key of table "${table}"`).join('.');
    let refColumns = '';
    if (isPunct(peek(local), '(')) {
      refColumns = `(${readColumnList(local, `the foreign key target of table "${table}"`).join(', ')})`;
    }
    state.references.push(`${columns} -> ${target}${refColumns}`);
    return;
  }
  if (head === 'CHECK') {
    local.at += 1;
    skipBalanced(local, `a CHECK constraint of table "${table}"`);
    return;
  }
  if (head === 'KEY' || head === 'INDEX') {
    local.at += 1;
    let name = '';
    if (isName(peek(local))) {
      name = (peek(local) as Token).value;
      local.at += 1;
    }
    const columns = readColumnList(local, `an inline index of table "${table}"`).join(', ');
    state.indexes.push(`${name === '' ? columns : `${name}(${columns})`}`);
    return;
  }
  throw new SqlFailure(
    `table "${table}" has an unsupported constraint starting with "${rawBetween(
      parser.text,
      item[0] as Token,
      item[0] as Token,
    )}"`,
  );
}

function parseCreateTable(parser: Parser, temporary: boolean): ParsedStatement {
  eatWords(parser, ['IF', 'NOT', 'EXISTS']);
  if (wordIs(parser, 'IF')) throw new SqlFailure('CREATE TABLE IF expects NOT EXISTS');
  const parts = readDottedName(parser, 'CREATE TABLE');
  const { name, schema } = qualify(parts);
  const qualified = parts.join('.');
  const next = peek(parser);
  if (wordIs(parser, 'AS')) {
    throw new SqlFailure(`CREATE TABLE "${qualified}" uses AS, which this decoder does not read`);
  }
  if (wordIs(parser, 'LIKE')) {
    throw new SqlFailure(`CREATE TABLE "${qualified}" uses LIKE, which this decoder does not read`);
  }
  if (!isPunct(next, '(')) throw new SqlFailure(`CREATE TABLE "${qualified}" has no column list`);
  const items = readParenItems(parser, `CREATE TABLE "${qualified}"`);
  const columns: { name: string; cell: string }[] = [];
  const state = {
    primary: [] as string[],
    unique: [] as string[],
    references: [] as string[],
    indexes: [] as string[],
  };
  const seen = new Set<string>();
  for (const item of items) {
    const head = upperOf(item[0]);
    if (head !== undefined && TABLE_ITEM_KEYWORDS.has(head)) {
      parseTableConstraint(parser, qualified, item, state);
      continue;
    }
    const column = parseColumn(parser, qualified, item, state);
    if (seen.has(column.name)) {
      throw new SqlFailure(`table "${qualified}" declares column "${column.name}" twice`);
    }
    seen.add(column.name);
    columns.push(column);
  }
  if (columns.length === 0) throw new SqlFailure(`CREATE TABLE "${qualified}" declares no columns`);
  const labels: Record<string, string> = {
    role: 'table',
    name,
    columns: columns.map((column) => column.name).join(', '),
  };
  if (schema !== undefined) labels.schema = schema;
  if (temporary) labels.temporary = 'true';
  if (state.primary.length > 0) labels.primaryKey = state.primary.join(', ');
  if (state.unique.length > 0) labels.unique = state.unique.join('; ');
  if (state.references.length > 0) labels.references = state.references.join('; ');
  if (state.indexes.length > 0) labels.indexes = state.indexes.join('; ');
  const cells: Record<string, string> = {};
  for (const column of columns) cells[column.name] = column.cell;
  return { kind: 'symbol', idBase: `table-${qualified}`, labels, cells };
}

function parseCreateView(parser: Parser, temporary: boolean): ParsedStatement {
  eatWords(parser, ['IF', 'NOT', 'EXISTS']);
  const parts = readDottedName(parser, 'CREATE VIEW');
  const { name, schema } = qualify(parts);
  const qualified = parts.join('.');
  let columns: string[] | undefined;
  if (isPunct(peek(parser), '(')) {
    columns = readColumnList(parser, `the column list of view "${qualified}"`);
  }
  if (!wordIs(parser, 'AS')) throw new SqlFailure(`CREATE VIEW "${qualified}" has no AS clause`);
  parser.at += 1;
  const queryTokens = parser.tokens.slice(parser.at);
  if (queryTokens.length === 0)
    throw new SqlFailure(`CREATE VIEW "${qualified}" has an empty query`);
  const query = rawBetween(
    parser.text,
    queryTokens[0] as Token,
    queryTokens[queryTokens.length - 1] as Token,
  );
  parser.at = parser.tokens.length;
  const labels: Record<string, string> = { role: 'view', name };
  if (schema !== undefined) labels.schema = schema;
  if (columns !== undefined) labels.columns = columns.join(', ');
  if (temporary) labels.temporary = 'true';
  const cells: Record<string, string> = { name: qualified, query };
  if (columns !== undefined) cells.columns = columns.join(', ');
  return { kind: 'symbol', idBase: `view-${qualified}`, labels, cells };
}

function parseCreateIndex(parser: Parser, unique: boolean): ParsedStatement {
  if (wordIs(parser, 'CONCURRENTLY')) parser.at += 1;
  eatWords(parser, ['IF', 'NOT', 'EXISTS']);
  const parts = readDottedName(parser, 'CREATE INDEX');
  const qualified = parts.join('.');
  const { name, schema } = qualify(parts);
  if (!wordIs(parser, 'ON')) throw new SqlFailure(`CREATE INDEX "${qualified}" has no ON clause`);
  parser.at += 1;
  const tableParts = readDottedName(parser, `the table of index "${qualified}"`);
  const table = tableParts.join('.');
  const columns = readColumnList(parser, `the column list of index "${qualified}"`);
  parser.at = parser.tokens.length;
  const labels: Record<string, string> = {
    role: 'index',
    name,
    table,
    unique: unique ? 'true' : 'false',
  };
  if (schema !== undefined) labels.schema = schema;
  const cells: Record<string, string> = {
    name: qualified,
    table,
    columns: columns.join(', '),
    unique: unique ? 'true' : 'false',
  };
  return { kind: 'symbol', idBase: `index-${qualified}`, labels, cells };
}

function parseCreateType(parser: Parser): ParsedStatement {
  const parts = readDottedName(parser, 'CREATE TYPE');
  const { name, schema } = qualify(parts);
  const qualified = parts.join('.');
  if (!eatWords(parser, ['AS', 'ENUM'])) {
    throw new SqlFailure(
      `CREATE TYPE "${qualified}" uses a form other than AS ENUM, which this decoder does not read`,
    );
  }
  const items = readParenItems(parser, `the enum "${qualified}"`);
  parser.at = parser.tokens.length;
  const values: string[] = [];
  for (const item of items) {
    const [only, ...rest] = item as [Token, ...Token[]];
    if (rest.length !== 0 || only.kind !== 'string') {
      throw new SqlFailure(
        `CREATE TYPE "${qualified}" has an enum value that is not a string literal`,
      );
    }
    values.push(only.value);
  }
  const labels: Record<string, string> = { role: 'enum', name, values: values.join(', ') };
  if (schema !== undefined) labels.schema = schema;
  return {
    kind: 'symbol',
    idBase: `type-${qualified}`,
    labels,
    cells: { name: qualified, values: values.join(', ') },
  };
}

function parseComment(parser: Parser): ParsedStatement {
  if (!wordIs(parser, 'ON')) throw new SqlFailure('COMMENT needs ON after COMMENT');
  parser.at += 1;
  const kind = upperOf(peek(parser));
  if (kind !== 'TABLE' && kind !== 'COLUMN' && kind !== 'VIEW' && kind !== 'INDEX') {
    throw new SqlFailure(`COMMENT ON ${kind ?? 'nothing'} is not read`);
  }
  parser.at += 1;
  const parts = readDottedName(parser, `COMMENT ON ${kind}`);
  if (kind === 'COLUMN' && parts.length < 2) {
    throw new SqlFailure(`COMMENT ON COLUMN "${parts.join('.')}" names no table`);
  }
  const target = `${kind.toLowerCase()}:${parts.join('.')}`;
  if (!wordIs(parser, 'IS')) throw new SqlFailure(`COMMENT ON ${target} has no IS clause`);
  parser.at += 1;
  const value = peek(parser);
  if (value === undefined) throw new SqlFailure(`COMMENT ON ${target} has no comment string`);
  if (upperOf(value) === 'NULL') {
    throw new SqlFailure(`COMMENT ON ${target} IS NULL is not read`);
  }
  if (value.kind !== 'string') {
    throw new SqlFailure(`COMMENT ON ${target} needs a string literal`);
  }
  parser.at += 1;
  return {
    kind: 'block',
    idBase: `comment-${target.replaceAll(':', '-')}`,
    labels: { role: 'comment', target, kind: kind.toLowerCase() },
    cells: { target, comment: value.value },
  };
}

/** Parse one statement's tokens into a chunk shape, throwing {@link SqlFailure} with the reason. */
function parseStatement(text: string, tokens: readonly Token[]): ParsedStatement {
  const parser: Parser = { text, tokens, at: 0 };
  const first = tokens[0] as Token;
  const head = upperOf(first);
  if (head === 'COMMENT') {
    parser.at = 1;
    return parseComment(parser);
  }
  if (head !== 'CREATE') {
    throw new SqlFailure(
      `unsupported statement "${head ?? rawBetween(text, first, first)}" at code point ${first.start}`,
    );
  }
  parser.at = 1;
  if (wordIs(parser, 'OR')) {
    if (!wordIs(parser, 'REPLACE', 1)) throw new SqlFailure('CREATE OR expects REPLACE');
    parser.at += 2;
  }
  let temporary = false;
  if (wordIs(parser, 'TEMP') || wordIs(parser, 'TEMPORARY')) {
    temporary = true;
    parser.at += 1;
  }
  let unique = false;
  if (wordIs(parser, 'UNIQUE')) {
    unique = true;
    parser.at += 1;
  }
  const object = upperOf(peek(parser));
  if (object === 'TABLE') {
    if (unique) throw new SqlFailure('CREATE UNIQUE is only read before INDEX');
    parser.at += 1;
    return parseCreateTable(parser, temporary);
  }
  if (object === 'VIEW') {
    if (unique) throw new SqlFailure('CREATE UNIQUE is only read before INDEX');
    parser.at += 1;
    return parseCreateView(parser, temporary);
  }
  if (object === 'INDEX') {
    parser.at += 1;
    return parseCreateIndex(parser, unique);
  }
  if (object === 'TYPE') {
    if (unique) throw new SqlFailure('CREATE UNIQUE is only read before INDEX');
    parser.at += 1;
    return parseCreateType(parser);
  }
  throw new SqlFailure(
    `unsupported statement "CREATE ${object ?? 'nothing'}" at code point ${first.start}`,
  );
}

/** Content sniff: the first keyword after whitespace and comments is CREATE. */
function looksLikeDdl(text: string): boolean {
  const result = tokenize(text);
  if ('failure' in result) return false;
  return upperOf(result.tokens[0]) === 'CREATE';
}

const detector: FormatDetector = {
  id: 'sql-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeDdl(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.85);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const tokenized = tokenize(text);
    if ('failure' in tokenized) {
      return { chunks: [], refusals: [refuse('decode-failed', `sql: ${tokenized.failure}`)] };
    }
    const statements = splitStatements(tokenized.tokens);
    if (statements.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'sql source has no statements')] };
    }
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    const used = new Map<string, number>();
    const uniqueId = (base: string): string => {
      const seen = used.get(base) ?? 0;
      used.set(base, seen + 1);
      return seen === 0 ? base : `${base}-${String(seen + 1)}`;
    };
    for (const statement of statements) {
      const tokens = tokenized.tokens.slice(statement.from, statement.to);
      const start = (tokens[0] as Token).start;
      const end = statement.endCp;
      const statementText = sliceCodePoints(text, start, end);
      try {
        const parsed = parseStatement(text, tokens);
        chunks.push({
          id: uniqueId(parsed.idBase),
          kind: parsed.kind,
          span: { start, end },
          text: statementText,
          labels: parsed.labels,
          cells: parsed.cells,
        });
      } catch (error) {
        refusals.push(refuse('decode-failed', `sql: ${(error as Error).message}`));
      }
    }
    return { chunks, refusals };
  },
};

/** The sql adapter's entry, as registered in the built-in table. */
export const sqlAdapter: AdapterEntry = { detector, decoder };
