/**
 * DSN reader: reads a data-source descriptor — a connection URI, a connection string or an ODBC
 * `.dsn`/`odbc.ini` section file — into one flat list of named parameters with the code-point
 * span that stated each one, and keeps every credential value out of the reading.
 *
 * ## What a DSN carries as knowledge
 *
 * A data-source descriptor answers one question: where is a database and how does a client reach
 * it? It comes in three shapes this reader accepts:
 *
 * - a **connection URI** (`postgresql://user:secret@db.example.com:5432/analytics?sslmode=require`,
 *   `jdbc:postgresql://…`, `redis://…`, `mysql://…`, `mongodb+srv://…`, `sqlite:///…`, …), whose
 *   components are the scheme, optional user, optional password, host, optional port, database path
 *   and query parameters;
 * - a **connection string** (`Server=…;Database=…;Uid=…;Pwd=…;`, the ADO.NET/ODBC keyword syntax,
 *   with `{braced}`, `'single-quoted'` and `"double-quoted"` values that may contain separators);
 * - an **INI section file** (`[ODBC Data Sources]`, `[MyDSN]` sections of `key=value` lines with
 *   `;` or `#` comment lines, the Microsoft ODBC / unixODBC `.dsn` and `odbc.ini` layout).
 *
 * Every parameter is normalised to `{ key, category, value?, secret, section? }`: the key as
 * written (trimmed), a fixed category (`driver`, `location`, `database`, `credential`, `option`),
 * the value (absent when secret) and the section it appeared in.
 *
 * ## Secrets never enter a chunk
 *
 * A credential key (`password`, `pwd`, `passwd`, `secret`, `token`, `api key`, `access key`,
 * `private key`, `passphrase`, `credential`, …) is never copied out: the parameter carries
 * `secret: true` and no value, and its span anchors the *key token* only (for a URI userinfo
 * password, the `:` separator that introduced it). The adapter never emits a chunk whose text or
 * labels contain the secret, so a descriptor uploaded for inspection does not leak its credential
 * into the chunk stream, the search index or the portal page.
 *
 * ## Refusals
 *
 * A malformed construct is refused by name while the remaining parameters still decode:
 * `connection string segment has no "="`, `connection string parameter has an empty key`,
 * `unclosed brace in value`, `unclosed quote in value`, `ini line has no "="`,
 * `ini parameter has an empty key`, `empty section name`, `malformed port "…"`. A document that is
 * not a descriptor at all (no `://`, no section header and no `=`) or whose URI scheme is not a
 * data-source scheme is a named failure. There is no document-level block chunk: the document may
 * carry a credential in its own text, and a chunk must not.
 */

import type { Span } from '../spi/contracts.js';
import type { Line } from './codepoints.js';
import { splitLines } from './codepoints.js';

/** The three descriptor shapes the reader accepts. */
export type DsnForm = 'uri' | 'string' | 'ini';

/** What a parameter says about a data source; `option` catches everything else. */
export type DsnCategory = 'driver' | 'location' | 'database' | 'credential' | 'option';

/** One named parameter of a descriptor. `value` is absent whenever `secret` is true. */
export type DsnParameter = {
  readonly ordinal: number;
  readonly form: DsnForm;
  readonly key: string;
  readonly category: DsnCategory;
  readonly value?: string;
  readonly secret: boolean;
  readonly section?: string;
  readonly span: Span;
};

/** One INI section header, anchored on its `[name]` line. */
export type DsnSection = {
  readonly ordinal: number;
  readonly name: string;
  readonly span: Span;
};

/** What one read of a DSN produced. */
export type DsnRead =
  | { readonly status: 'empty' }
  | { readonly status: 'failure'; readonly failure: string }
  | {
      readonly status: 'document';
      readonly form: DsnForm;
      readonly sections: readonly DsnSection[];
      readonly parameters: readonly DsnParameter[];
      readonly failures: readonly string[];
    };

const SECRET_PATTERN =
  /(password|passwd|pwd|secret|token|apikey|accesskey|privatekey|passphrase|credential|accountkey|saslpassword)/u;

const DRIVER_KEYS = new Set([
  'driver',
  'drivername',
  'driverclass',
  'provider',
  'odbcdriver',
  'scheme',
  'protocol',
]);
const LOCATION_KEYS = new Set([
  'server',
  'host',
  'hostname',
  'hostaddr',
  'address',
  'addr',
  'datasource',
  'networkaddress',
  'dbhost',
  'port',
]);
const DATABASE_KEYS = new Set([
  'database',
  'dbname',
  'db',
  'databasename',
  'initialcatalog',
  'catalog',
  'defaultdb',
]);
const USER_KEYS = new Set(['user', 'username', 'uid', 'userid', 'login', 'account', 'accountname']);

const URI_SCHEMES = new Set([
  'postgres',
  'postgresql',
  'mysql',
  'mariadb',
  'redis',
  'rediss',
  'mongodb',
  'mongodb+srv',
  'amqp',
  'amqps',
  'kafka',
  'clickhouse',
  'cassandra',
  'sqlite',
  'file',
  'odbc',
  'cockroachdb',
  'mssql',
  'sqlserver',
  'oracle',
  'db2',
  'snowflake',
  'bigquery',
  'elasticsearch',
  'opensearch',
  'nats',
  'nsq',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[\s_-]+/gu, '');
}

/** Whether a parameter name carries a credential value that must never be read into a chunk. */
export function isSecretKey(key: string): boolean {
  return SECRET_PATTERN.test(normalizeKey(key));
}

/** The fixed category of a parameter name; a secret name is always `credential`. */
export function categoryOf(key: string): DsnCategory {
  const normalized = normalizeKey(key);
  if (DRIVER_KEYS.has(normalized)) return 'driver';
  if (LOCATION_KEYS.has(normalized)) return 'location';
  if (DATABASE_KEYS.has(normalized)) return 'database';
  if (USER_KEYS.has(normalized) || SECRET_PATTERN.test(normalized)) return 'credential';
  return 'option';
}

type Window = { readonly base: number; readonly end: number };

function isSpace(ch: string): boolean {
  return /\s/u.test(ch);
}

function trimWindow(cps: readonly string[]): Window | undefined {
  let base = 0;
  let end = cps.length;
  while (base < end && isSpace(cps[base] as string)) base += 1;
  while (end > base && isSpace(cps[end - 1] as string)) end -= 1;
  return base === end ? undefined : { base, end };
}

function trimRange(
  cps: readonly string[],
  from: number,
  to: number,
): { readonly start: number; readonly end: number } | undefined {
  let start = from;
  let end = to;
  while (start < end && isSpace(cps[start] as string)) start += 1;
  while (end > start && isSpace(cps[end - 1] as string)) end -= 1;
  return start === end ? undefined : { start, end };
}

function findSequence(cps: readonly string[], from: number, to: number, needle: string): number {
  const chars = Array.from(needle);
  const last = to - chars.length;
  for (let i = from; i <= last; i += 1) {
    let ok = true;
    for (let j = 0; j < chars.length; j += 1) {
      if (cps[i + j] !== chars[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

function findChar(cps: readonly string[], from: number, to: number, ch: string): number {
  for (let i = from; i < to; i += 1) if (cps[i] === ch) return i;
  return -1;
}

function lastChar(cps: readonly string[], from: number, to: number, ch: string): number {
  for (let i = to - 1; i >= from; i -= 1) if (cps[i] === ch) return i;
  return -1;
}

type Collector = {
  readonly parameters: DsnParameter[];
  readonly failures: string[];
};

function addParameter(
  collector: Collector,
  form: DsnForm,
  key: string,
  value: string,
  secret: boolean,
  span: Span,
  section: string | undefined,
): void {
  collector.parameters.push({
    ordinal: collector.parameters.length + 1,
    form,
    key,
    category: categoryOf(key),
    ...(secret ? {} : { value }),
    secret,
    ...(section === undefined ? {} : { section }),
    span,
  });
}

function parseUri(cps: readonly string[], base: number, end: number, marker: number): DsnRead {
  const schemeText = cps.slice(base, marker).join('');
  const lower = schemeText.toLowerCase();
  const subScheme = lower.startsWith('jdbc:') ? lower.slice(5) : lower;
  if (!URI_SCHEMES.has(subScheme) || (lower.includes(':') && !lower.startsWith('jdbc:'))) {
    return { status: 'failure', failure: `unsupported URI scheme "${schemeText}"` };
  }
  const collector: Collector = { parameters: [], failures: [] };
  addParameter(
    collector,
    'uri',
    'scheme',
    schemeText,
    false,
    { start: base, end: marker },
    undefined,
  );

  const afterScheme = marker + 3;
  let authorityEnd = afterScheme;
  while (authorityEnd < end && !'/?#'.includes(cps[authorityEnd] as string)) authorityEnd += 1;
  const authority = trimRange(cps, afterScheme, authorityEnd);
  let hostStart = afterScheme;
  if (authority !== undefined) {
    const at = findChar(cps, authority.start, authority.end, '@');
    if (at !== -1) {
      const colon = findChar(cps, authority.start, at, ':');
      const userRange = trimRange(cps, authority.start, colon === -1 ? at : colon);
      if (userRange !== undefined) {
        addParameter(
          collector,
          'uri',
          'user',
          cps.slice(userRange.start, userRange.end).join(''),
          false,
          { start: userRange.start, end: userRange.end },
          undefined,
        );
      }
      if (colon !== -1) {
        addParameter(
          collector,
          'uri',
          'password',
          '',
          true,
          { start: colon, end: colon + 1 },
          undefined,
        );
      }
      hostStart = at + 1;
    } else {
      hostStart = authority.start;
    }
    const hostRange = trimRange(cps, hostStart, authority.end);
    if (hostRange !== undefined) {
      let hostEnd = hostRange.end;
      let portAt = -1;
      if (cps[hostRange.start] === '[') {
        const close = findChar(cps, hostRange.start, hostRange.end, ']');
        if (close !== -1 && cps[close + 1] === ':') portAt = close + 1;
      } else {
        const colon = lastChar(cps, hostRange.start, hostRange.end, ':');
        if (colon !== -1) {
          const suffix = cps.slice(colon + 1, hostRange.end).join('');
          if (/^\d+$/u.test(suffix)) portAt = colon;
        }
      }
      let portRange: { start: number; end: number } | undefined;
      if (portAt !== -1) {
        hostEnd = portAt;
        portRange = trimRange(cps, portAt + 1, hostRange.end);
      }
      const hostValue = cps.slice(hostRange.start, hostEnd).join('');
      if (hostValue !== '') {
        addParameter(
          collector,
          'uri',
          'host',
          hostValue,
          false,
          { start: hostRange.start, end: hostEnd },
          undefined,
        );
      }
      if (portRange !== undefined) {
        const portText = cps.slice(portRange.start, portRange.end).join('');
        const port = Number(portText);
        if (!/^\d+$/u.test(portText) || port < 1 || port > 65535) {
          collector.failures.push(`malformed port "${portText}"`);
        } else {
          addParameter(collector, 'uri', 'port', portText, false, portRange, undefined);
        }
      }
    }
  }

  let position = authorityEnd;
  let pathText = '';
  if (position < end && cps[position] === '/') {
    let pathEnd = position + 1;
    while (pathEnd < end && !'?#'.includes(cps[pathEnd] as string)) pathEnd += 1;
    const range = trimRange(cps, position + 1, pathEnd);
    if (range !== undefined) {
      pathText = cps.slice(range.start, range.end).join('');
      addParameter(collector, 'uri', 'database', pathText, false, range, undefined);
    }
    position = pathEnd;
  }
  if (position < end && cps[position] === '?') {
    let queryEnd = position + 1;
    while (queryEnd < end && cps[queryEnd] !== '#') queryEnd += 1;
    let cursor = position + 1;
    while (cursor <= queryEnd) {
      let next = findChar(cps, cursor, queryEnd, '&');
      if (next === -1) next = queryEnd;
      const segment = trimRange(cps, cursor, next);
      if (segment !== undefined) {
        const eq = findChar(cps, segment.start, segment.end, '=');
        const keyRange = trimRange(cps, segment.start, eq === -1 ? segment.end : eq);
        const value =
          eq === -1
            ? ''
            : cps
                .slice(eq + 1, segment.end)
                .join('')
                .trim();
        if (keyRange === undefined) {
          collector.failures.push('uri parameter has an empty key');
        } else {
          const key = cps.slice(keyRange.start, keyRange.end).join('');
          addParameter(
            collector,
            'uri',
            key,
            value,
            isSecretKey(key),
            isSecretKey(key) ? keyRange : segment,
            undefined,
          );
        }
      }
      if (next >= queryEnd) break;
      cursor = next + 1;
    }
    position = queryEnd;
  }

  const authorityEmpty = authority === undefined;
  if (authorityEmpty && pathText === '') {
    return { status: 'failure', failure: 'URI has neither a host nor a database path' };
  }
  return {
    status: 'document',
    form: 'uri',
    sections: [],
    parameters: collector.parameters,
    failures: collector.failures,
  };
}

type ContentLine = { readonly span: Span; readonly text: string };

function contentOf(line: Line): ContentLine | undefined {
  const cps = Array.from(line.text);
  let start = 0;
  let end = cps.length;
  while (start < end && isSpace(cps[start] as string)) start += 1;
  while (end > start && isSpace(cps[end - 1] as string)) end -= 1;
  if (start === end) return undefined;
  return {
    span: { start: line.startCp + start, end: line.startCp + end },
    text: cps.slice(start, end).join(''),
  };
}

function parseIni(text: string): DsnRead {
  const lines = splitLines(text);
  const collector: Collector = { parameters: [], failures: [] };
  const sections: DsnSection[] = [];
  let current: string | undefined;
  for (const line of lines) {
    const content = contentOf(line);
    if (content === undefined) continue;
    if (content.text.startsWith(';') || content.text.startsWith('#')) continue;
    if (content.text.startsWith('[') && content.text.endsWith(']')) {
      const name = content.text.slice(1, -1).trim();
      if (name === '') {
        collector.failures.push('empty section name');
        continue;
      }
      current = name;
      sections.push({ ordinal: sections.length + 1, name, span: content.span });
      continue;
    }
    const lineCps = Array.from(line.text);
    const eq = findChar(lineCps, 0, lineCps.length, '=');
    if (eq === -1) {
      collector.failures.push('ini line has no "="');
      continue;
    }
    const keyRange = trimRange(lineCps, 0, eq);
    if (keyRange === undefined) {
      collector.failures.push('ini parameter has an empty key');
      continue;
    }
    const key = lineCps.slice(keyRange.start, keyRange.end).join('');
    const valueRange = trimRange(lineCps, eq + 1, lineCps.length);
    const value =
      valueRange === undefined ? '' : lineCps.slice(valueRange.start, valueRange.end).join('');
    const secret = isSecretKey(key);
    const span: Span = secret
      ? { start: line.startCp + keyRange.start, end: line.startCp + keyRange.end }
      : { start: content.span.start, end: content.span.end };
    addParameter(collector, 'ini', key, value, secret, span, current);
  }
  return {
    status: 'document',
    form: 'ini',
    sections,
    parameters: collector.parameters,
    failures: collector.failures,
  };
}

function unquote(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('{') && raw.endsWith('}')) {
    return raw.slice(1, -1).replace(/\}\}/gu, '}');
  }
  if (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    const quote = raw.charAt(0);
    return raw
      .slice(1, -1)
      .split(quote + quote)
      .join(quote);
  }
  return raw;
}

function parseConnectionString(cps: readonly string[], base: number, end: number): DsnRead {
  const collector: Collector = { parameters: [], failures: [] };
  let i = base;
  while (i < end) {
    let j = i;
    let broken = false;
    while (j < end) {
      const ch = cps[j];
      if (ch === ';') break;
      if (ch === '{') {
        let k = j + 1;
        let closed = false;
        while (k < end) {
          if (cps[k] === '}') {
            if (cps[k + 1] === '}') {
              k += 2;
              continue;
            }
            closed = true;
            k += 1;
            break;
          }
          k += 1;
        }
        if (!closed) {
          collector.failures.push('unclosed brace in value');
          j = end;
          broken = true;
          break;
        }
        j = k;
        continue;
      }
      if (ch === '"' || ch === "'") {
        let k = j + 1;
        let closed = false;
        while (k < end) {
          if (cps[k] === ch) {
            if (cps[k + 1] === ch) {
              k += 2;
              continue;
            }
            closed = true;
            k += 1;
            break;
          }
          k += 1;
        }
        if (!closed) {
          collector.failures.push('unclosed quote in value');
          j = end;
          broken = true;
          break;
        }
        j = k;
        continue;
      }
      j += 1;
    }
    if (!broken) {
      const segment = trimRange(cps, i, j);
      if (segment !== undefined) {
        const eq = findChar(cps, segment.start, segment.end, '=');
        if (eq === -1) {
          collector.failures.push('connection string segment has no "="');
        } else {
          const keyRange = trimRange(cps, segment.start, eq);
          if (keyRange === undefined) {
            collector.failures.push('connection string parameter has an empty key');
          } else {
            const key = cps.slice(keyRange.start, keyRange.end).join('');
            const valueRange = trimRange(cps, eq + 1, segment.end);
            const raw =
              valueRange === undefined ? '' : cps.slice(valueRange.start, valueRange.end).join('');
            const secret = isSecretKey(key);
            const span: Span = secret
              ? { start: keyRange.start, end: keyRange.end }
              : { start: segment.start, end: segment.end };
            addParameter(collector, 'string', key, unquote(raw), secret, span, undefined);
          }
        }
      }
    }
    if (broken) break;
    i = j < end ? j + 1 : end;
  }
  return {
    status: 'document',
    form: 'string',
    sections: [],
    parameters: collector.parameters,
    failures: collector.failures,
  };
}

function firstContentLine(lines: readonly Line[]): ContentLine | undefined {
  for (const line of lines) {
    const content = contentOf(line);
    if (content === undefined) continue;
    if (content.text.startsWith(';') || content.text.startsWith('#')) continue;
    return content;
  }
  return undefined;
}

/** Read a data-source descriptor; dispatches on its shape, in the order URI, INI, string. */
export function readDsn(text: string): DsnRead {
  const cps = Array.from(text);
  const window = trimWindow(cps);
  if (window === undefined) return { status: 'empty' };
  const singleLine = !cps.slice(window.base, window.end).includes('\n');
  if (singleLine) {
    const marker = findSequence(cps, window.base, window.end, '://');
    if (marker !== -1) return parseUri(cps, window.base, window.end, marker);
  }
  const lines = splitLines(text);
  const first = firstContentLine(lines);
  if (first !== undefined && first.text.startsWith('[') && first.text.endsWith(']')) {
    return parseIni(text);
  }
  if (findChar(cps, window.base, window.end, '=') !== -1) {
    return parseConnectionString(cps, window.base, window.end);
  }
  return { status: 'failure', failure: 'not a data source descriptor' };
}

/**
 * Whether a key can serve as evidence that a document is a descriptor: a short identifier-like
 * name (letters, digits, spaces, `_` or `-`, at most 64 code points). A parameter key that spans
 * prose or markup -- a YAML sentence containing `=`, for example -- is not a DSN key even when
 * a credential word happens to appear inside it.
 */
function looksLikeDsnKey(key: string): boolean {
  const trimmed = key.trim();
  return trimmed.length > 0 && trimmed.length <= 64 && /^[\p{L}\p{N} _-]+$/u.test(trimmed);
}

/**
 * Whether a document is a data-source descriptor: a known-scheme URI, an INI file that either
 * carries an ODBC/DSN section or at least one recognised identifier-shaped key, or a connection
 * string with at least one recognised identifier-shaped key. Generic `key=value` config and
 * generic INI sections are not claimed.
 */
export function looksLikeDsn(text: string): boolean {
  const read = readDsn(text);
  if (read.status !== 'document') return false;
  if (read.form === 'uri') return true;
  if (
    read.parameters.some(
      (parameter) => parameter.category !== 'option' && looksLikeDsnKey(parameter.key),
    )
  ) {
    return true;
  }
  return read.sections.some((section) => /odbc|dsn/iu.test(section.name));
}
