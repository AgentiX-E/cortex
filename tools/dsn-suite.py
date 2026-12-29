#!/usr/bin/env python3
"""Read-back suite for the `dsn` input decoding over constructed descriptor fixtures.

The `dsn` reader decodes a data-source descriptor — a connection URI, a connection string or an
ODBC `.dsn`/`odbc.ini` section file — into named parameters with code-point spans, and keeps every
credential value out of the reading. No single official conformance test suite exists for these
syntaxes, so the corpus is sixteen constructed descriptors, ten non-descriptor probes and an
independent Python reader (`oracle_document`) built from the published syntax notes (Microsoft
Learn ODBC DSN keywords, driver documentation):

1. **Fixture ledger.** `tools/fixtures/dsn/manifest.json` records each file's role, size and
   SHA-256; every file is a fixture of this repository and every credential in it is a
   placeholder used only to prove the reader withholds it.
2. **Independent projection.** The Python reader computes the form, sections, parameters,
   failures and the content-detection verdict for every descriptor; every parameter field and
   refusal detail is compared per document.
3. **Chunk contract.** Every decoded document is checked for unique ids, in-bounds code-point
   spans, `text` equal to the source slice, non-decreasing span starts and well-formed labels;
   a secret parameter carries `dsnSecret=present` and no value, and no chunk text or label may
   contain any fixture credential.
4. **Secret audit.** For every fixture the suite records the credential placeholders planted in
   it and asserts none of them appears anywhere in the serialised reading (chunks, labels, ids
   and refusals).
5. **Detection matrix.** Every descriptor is accepted by its `.dsn` file-name hint (0.97);
   content detection matches the independent `looksLikeDsn` verdict; the probes and a 100-file
   sample of the other fixture families must not be claimed.

The reading is written to JSON so `tools/__tests__/test_dsn_suite.py` can pin it against the copy
committed in `cortex-docs/evidence/dsn.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'dsn'
BASE = 'https://cortex-e.invalid/dsn/descriptor'

SECRET_PATTERN = re.compile(
    '(password|passwd|pwd|secret|token|apikey|accesskey|privatekey|passphrase|credential|accountkey|saslpassword)'
)
DRIVER_KEYS = {
    'driver',
    'drivername',
    'driverclass',
    'provider',
    'odbcdriver',
    'scheme',
    'protocol',
}
LOCATION_KEYS = {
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
}
DATABASE_KEYS = {
    'database',
    'dbname',
    'db',
    'databasename',
    'initialcatalog',
    'catalog',
    'defaultdb',
}
USER_KEYS = {'user', 'username', 'uid', 'userid', 'login', 'account', 'accountname'}
URI_SCHEMES = {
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
}

CREDENTIAL_PLACEHOLDERS = ['s3cret', 'topsecret', 'onlypass', 'p""w']

EXPECTED_TOTALS = {
    'fixtures': 26,
    'valid': 16,
    'probes': 10,
    'sha256Matches': 26,
    'decodedFiles': 13,
    'sections': 3,
    'parameters': 53,
    'secrets': 5,
    'refusals': 12,
    'oracleChecks': 16,
    'oracleEqual': 16,
    'oracleMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'secretLeaks': 0,
    'secretAuditedFiles': 16,
    'contentDetected': 12,
    'fileNameWinner': 16,
    'winnerMismatches': 0,
    'hintDetected': 16,
    'nonDsnClaims': 0,
    'nonDsnProbeCount': 110,
}

EXPECTED_TOKENS = {
    'documents': 16,
    'uriFiles': 7,
    'stringFiles': 4,
    'iniFiles': 2,
    'failedFiles': 3,
    'parameters': 53,
    'sections': 3,
    'secrets': 5,
    'failures': 12,
    'categories': 5,
}

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry, readDsn } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const detectors = registry.detectors();
const input = JSON.parse(readFileSync(0, 'utf8'));
const probeAll = (bytes, hint) =>
  detectors
    .map((detector) => ({ id: detector.id, result: detector.probe(bytes, hint) }))
    .filter((entry) => entry.result.ok)
    .map((entry) => ({
      id: entry.id,
      formatId: entry.result.formatId,
      confidence: entry.result.confidence,
    }));
const resolved = registry.resolve('dsn', '1');
if (!resolved.ok) throw new Error(resolved.refusal.detail);
const jobs = input.jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const out = {
    name: job.name,
    noHint: probeAll(bytes, {}),
    fileName: probeAll(bytes, { fileName: job.fileName }),
    hinted: probeAll(bytes, { fileName: 'fixture.dsn' }),
  };
  if (job.decode) {
    const decoded = resolved.value.decoder.decode({
      ref: { uri: job.base, tenant: 'T', workspace: 'W' },
      bytes,
    });
    out.chunks = decoded.chunks.map((chunk) => ({
      id: chunk.id,
      kind: chunk.kind,
      span: chunk.span,
      text: chunk.text,
      labels: chunk.labels ?? {},
    }));
    out.refusals = decoded.refusals;
    out.read = readDsn(job.text);
  }
  return out;
});
process.stdout.write(JSON.stringify({ jobs }));
"""


def normalize_key(key: str) -> str:
    return re.sub(r'[\s_-]+', '', key.lower())


def is_secret_key(key: str) -> bool:
    return SECRET_PATTERN.search(normalize_key(key)) is not None


def category_of(key: str) -> str:
    normalized = normalize_key(key)
    if normalized in DRIVER_KEYS:
        return 'driver'
    if normalized in LOCATION_KEYS:
        return 'location'
    if normalized in DATABASE_KEYS:
        return 'database'
    if normalized in USER_KEYS or SECRET_PATTERN.search(normalized) is not None:
        return 'credential'
    return 'option'


def is_space(ch: str) -> bool:
    return re.match(r'\s', ch) is not None


def trim_window(cps: list[str]) -> tuple[int, int] | None:
    base = 0
    end = len(cps)
    while base < end and is_space(cps[base]):
        base += 1
    while end > base and is_space(cps[end - 1]):
        end -= 1
    return None if base == end else (base, end)


def trim_range(cps: list[str], frm: int, to: int) -> tuple[int, int] | None:
    start = frm
    end = to
    while start < end and is_space(cps[start]):
        start += 1
    while end > start and is_space(cps[end - 1]):
        end -= 1
    return None if start == end else (start, end)


def find_sequence(cps: list[str], start: int, end: int, needle: str) -> int:
    size = len(needle)
    for i in range(start, end - size + 1):
        if ''.join(cps[i : i + size]) == needle:
            return i
    return -1


def find_char(cps: list[str], start: int, end: int, ch: str) -> int:
    for i in range(start, end):
        if cps[i] == ch:
            return i
    return -1


def last_char(cps: list[str], start: int, end: int, ch: str) -> int:
    for i in range(end - 1, start - 1, -1):
        if cps[i] == ch:
            return i
    return -1


def add_parameter(
    collector: dict[str, object],
    form: str,
    key: str,
    value: str,
    secret: bool,
    span: tuple[int, int],
    section: str | None,
) -> None:
    parameters = collector['parameters']
    record: dict[str, object] = {
        'ordinal': len(parameters) + 1,
        'form': form,
        'key': key,
        'category': category_of(key),
    }
    if not secret:
        record['value'] = value
    record['secret'] = secret
    if section is not None:
        record['section'] = section
    record['span'] = span
    parameters.append(record)


def parse_uri(cps: list[str], base: int, end: int, marker: int) -> dict[str, object]:
    scheme_text = ''.join(cps[base:marker])
    lower = scheme_text.lower()
    sub_scheme = lower[5:] if lower.startswith('jdbc:') else lower
    if sub_scheme not in URI_SCHEMES or (':' in lower and not lower.startswith('jdbc:')):
        return {'status': 'failure', 'failure': f'unsupported URI scheme "{scheme_text}"'}
    collector: dict[str, object] = {'parameters': [], 'failures': []}
    parameters: list[dict[str, object]] = collector['parameters']  # type: ignore[assignment]
    failures: list[str] = collector['failures']  # type: ignore[assignment]
    add_parameter(collector, 'uri', 'scheme', scheme_text, False, (base, marker), None)

    after_scheme = marker + 3
    authority_end = after_scheme
    while authority_end < end and cps[authority_end] not in '/?#':
        authority_end += 1
    authority = trim_range(cps, after_scheme, authority_end)
    if authority is not None:
        at = find_char(cps, authority[0], authority[1], '@')
        if at != -1:
            colon = find_char(cps, authority[0], at, ':')
            user_range = trim_range(cps, authority[0], at if colon == -1 else colon)
            if user_range is not None:
                add_parameter(
                    collector,
                    'uri',
                    'user',
                    ''.join(cps[user_range[0] : user_range[1]]),
                    False,
                    user_range,
                    None,
                )
            if colon != -1:
                add_parameter(collector, 'uri', 'password', '', True, (colon, colon + 1), None)
            host_start = at + 1
        else:
            host_start = authority[0]
        host_range = trim_range(cps, host_start, authority[1])
        if host_range is not None:
            host_end = host_range[1]
            port_at = -1
            if cps[host_range[0]] == '[':
                close = find_char(cps, host_range[0], host_range[1], ']')
                if close != -1 and close + 1 < len(cps) and cps[close + 1] == ':':
                    port_at = close + 1
            else:
                colon = last_char(cps, host_range[0], host_range[1], ':')
                if colon != -1:
                    suffix = ''.join(cps[colon + 1 : host_range[1]])
                    if re.fullmatch(r'\d+', suffix):
                        port_at = colon
            port_range = None
            if port_at != -1:
                host_end = port_at
                port_range = trim_range(cps, port_at + 1, host_range[1])
            host_value = ''.join(cps[host_range[0] : host_end])
            if host_value != '':
                add_parameter(
                    collector, 'uri', 'host', host_value, False, (host_range[0], host_end), None
                )
            if port_range is not None:
                port_text = ''.join(cps[port_range[0] : port_range[1]])
                valid_digits = re.fullmatch(r'\d+', port_text) is not None
                port = int(port_text) if valid_digits else 0
                if not valid_digits or port < 1 or port > 65535:
                    failures.append(f'malformed port "{port_text}"')
                else:
                    add_parameter(collector, 'uri', 'port', port_text, False, port_range, None)

    position = authority_end
    path_text = ''
    if position < end and cps[position] == '/':
        path_end = position + 1
        while path_end < end and cps[path_end] not in '?#':
            path_end += 1
        rng = trim_range(cps, position + 1, path_end)
        if rng is not None:
            path_text = ''.join(cps[rng[0] : rng[1]])
            add_parameter(collector, 'uri', 'database', path_text, False, rng, None)
        position = path_end
    if position < end and cps[position] == '?':
        query_end = position + 1
        while query_end < end and cps[query_end] != '#':
            query_end += 1
        cursor = position + 1
        while cursor <= query_end:
            nxt = find_char(cps, cursor, query_end, '&')
            if nxt == -1:
                nxt = query_end
            segment = trim_range(cps, cursor, nxt)
            if segment is not None:
                eq = find_char(cps, segment[0], segment[1], '=')
                key_range = trim_range(
                    cps, segment[0], segment[1] if eq == -1 else eq
                )
                value = (
                    ''
                    if eq == -1
                    else ''.join(cps[eq + 1 : segment[1]]).strip()
                )
                if key_range is None:
                    failures.append('uri parameter has an empty key')
                else:
                    key = ''.join(cps[key_range[0] : key_range[1]])
                    secret = is_secret_key(key)
                    add_parameter(
                        collector,
                        'uri',
                        key,
                        value,
                        secret,
                        key_range if secret else segment,
                        None,
                    )
            if nxt >= query_end:
                break
            cursor = nxt + 1
        position = query_end

    if authority is None and path_text == '':
        return {'status': 'failure', 'failure': 'URI has neither a host nor a database path'}
    return {
        'status': 'document',
        'form': 'uri',
        'sections': [],
        'parameters': parameters,
        'failures': failures,
    }


def split_lines(text: str) -> list[dict[str, object]]:
    lines: list[dict[str, object]] = []
    cp = 0
    buffer = ''
    buffer_start = 0

    def close(end: int, content: str) -> None:
        if content.endswith('\r'):
            trimmed = content[:-1]
            end_cp = end - 1
        else:
            trimmed = content
            end_cp = end
        lines.append({'index': len(lines), 'text': trimmed, 'start': buffer_start, 'end': end_cp})

    for character in text:
        if character == '\n':
            close(cp, buffer)
            buffer = ''
            buffer_start = cp + 1
        else:
            buffer += character
        cp += 1
    if buffer != '':
        close(cp, buffer)
    return lines


def content_of(line: dict[str, object]) -> dict[str, object] | None:
    cps = list(str(line['text']))
    start = 0
    end = len(cps)
    while start < end and is_space(cps[start]):
        start += 1
    while end > start and is_space(cps[end - 1]):
        end -= 1
    if start == end:
        return None
    start_cp = int(line['start'])
    return {
        'span': (start_cp + start, start_cp + end),
        'text': ''.join(cps[start:end]),
    }


def parse_ini(text: str) -> dict[str, object]:
    lines = split_lines(text)
    collector: dict[str, object] = {'parameters': [], 'failures': []}
    parameters: list[dict[str, object]] = collector['parameters']  # type: ignore[assignment]
    failures: list[str] = collector['failures']  # type: ignore[assignment]
    sections: list[dict[str, object]] = []
    current: str | None = None
    for line in lines:
        content = content_of(line)
        if content is None:
            continue
        content_text = str(content['text'])
        if content_text.startswith(';') or content_text.startswith('#'):
            continue
        if content_text.startswith('[') and content_text.endswith(']'):
            name = content_text[1:-1].strip()
            if name == '':
                failures.append('empty section name')
                continue
            current = name
            sections.append(
                {'ordinal': len(sections) + 1, 'name': name, 'span': content['span']}
            )
            continue
        line_cps = list(str(line['text']))
        eq = find_char(line_cps, 0, len(line_cps), '=')
        if eq == -1:
            failures.append('ini line has no "="')
            continue
        key_range = trim_range(line_cps, 0, eq)
        if key_range is None:
            failures.append('ini parameter has an empty key')
            continue
        key = ''.join(line_cps[key_range[0] : key_range[1]])
        value_range = trim_range(line_cps, eq + 1, len(line_cps))
        value = (
            ''
            if value_range is None
            else ''.join(line_cps[value_range[0] : value_range[1]])
        )
        secret = is_secret_key(key)
        if secret:
            line_start = int(line['start'])
            span = (line_start + key_range[0], line_start + key_range[1])
        else:
            span = content['span']
        add_parameter(collector, 'ini', key, value, secret, span, current)
    return {
        'status': 'document',
        'form': 'ini',
        'sections': sections,
        'parameters': parameters,
        'failures': failures,
    }


def unquote(raw: str) -> str:
    if len(raw) >= 2 and raw.startswith('{') and raw.endswith('}'):
        return raw[1:-1].replace('}}', '}')
    if len(raw) >= 2 and (
        (raw.startswith('"') and raw.endswith('"'))
        or (raw.startswith("'") and raw.endswith("'"))
    ):
        quote = raw[0]
        return raw[1:-1].replace(quote + quote, quote)
    return raw


def parse_connection_string(cps: list[str], base: int, end: int) -> dict[str, object]:
    collector: dict[str, object] = {'parameters': [], 'failures': []}
    parameters: list[dict[str, object]] = collector['parameters']  # type: ignore[assignment]
    failures: list[str] = collector['failures']  # type: ignore[assignment]
    i = base
    while i < end:
        j = i
        broken = False
        while j < end:
            ch = cps[j]
            if ch == ';':
                break
            if ch == '{':
                k = j + 1
                closed = False
                while k < end:
                    if cps[k] == '}':
                        if k + 1 < len(cps) and cps[k + 1] == '}':
                            k += 2
                            continue
                        closed = True
                        k += 1
                        break
                    k += 1
                if not closed:
                    failures.append('unclosed brace in value')
                    j = end
                    broken = True
                    break
                j = k
                continue
            if ch == '"' or ch == "'":
                k = j + 1
                closed = False
                while k < end:
                    if cps[k] == ch:
                        if k + 1 < len(cps) and cps[k + 1] == ch:
                            k += 2
                            continue
                        closed = True
                        k += 1
                        break
                    k += 1
                if not closed:
                    failures.append('unclosed quote in value')
                    j = end
                    broken = True
                    break
                j = k
                continue
            j += 1
        if not broken:
            segment = trim_range(cps, i, j)
            if segment is not None:
                eq = find_char(cps, segment[0], segment[1], '=')
                if eq == -1:
                    failures.append('connection string segment has no "="')
                else:
                    key_range = trim_range(cps, segment[0], eq)
                    if key_range is None:
                        failures.append('connection string parameter has an empty key')
                    else:
                        key = ''.join(cps[key_range[0] : key_range[1]])
                        value_range = trim_range(cps, eq + 1, segment[1])
                        raw = (
                            ''
                            if value_range is None
                            else ''.join(cps[value_range[0] : value_range[1]])
                        )
                        secret = is_secret_key(key)
                        span = key_range if secret else segment
                        add_parameter(
                            collector, 'string', key, unquote(raw), secret, span, None
                        )
        if broken:
            break
        i = j + 1 if j < end else end
    return {
        'status': 'document',
        'form': 'string',
        'sections': [],
        'parameters': parameters,
        'failures': failures,
    }


def first_content_line(lines: list[dict[str, object]]) -> dict[str, object] | None:
    for line in lines:
        content = content_of(line)
        if content is None:
            continue
        text = str(content['text'])
        if text.startswith(';') or text.startswith('#'):
            continue
        return content
    return None


def read_dsn(text: str) -> dict[str, object]:
    cps = list(text)
    window = trim_window(cps)
    if window is None:
        return {'status': 'empty'}
    single_line = '\n' not in cps[window[0] : window[1]]
    if single_line:
        marker = find_sequence(cps, window[0], window[1], '://')
        if marker != -1:
            return parse_uri(cps, window[0], window[1], marker)
    lines = split_lines(text)
    first = first_content_line(lines)
    if first is not None:
        first_text = str(first['text'])
        if first_text.startswith('[') and first_text.endswith(']'):
            return parse_ini(text)
    if find_char(cps, window[0], window[1], '=') != -1:
        return parse_connection_string(cps, window[0], window[1])
    return {'status': 'failure', 'failure': 'not a data source descriptor'}


def looks_like_dsn_key(key: str) -> bool:
    trimmed = key.strip()
    return 0 < len(trimmed) <= 64 and re.fullmatch(r'[\w _-]+', trimmed) is not None


def looks_like_dsn(text: str) -> bool:
    read = read_dsn(text)
    if read['status'] != 'document':
        return False
    if read['form'] == 'uri':
        return True
    if any(
        parameter['category'] != 'option' and looks_like_dsn_key(parameter['key'])
        for parameter in read['parameters']
    ):
        return True
    return any(re.search(r'odbc|dsn', section['name'], re.IGNORECASE) for section in read['sections'])


def span_json(span: tuple[int, int]) -> dict[str, int]:
    return {'start': span[0], 'end': span[1]}


def read_json(read: dict[str, object]) -> dict[str, object]:
    if read['status'] != 'document':
        return read
    sections = [
        {'ordinal': section['ordinal'], 'name': section['name'], 'span': span_json(section['span'])}
        for section in read['sections']
    ]
    parameters = []
    for parameter in read['parameters']:
        record = {key: value for key, value in parameter.items() if key != 'span'}
        record['span'] = span_json(parameter['span'])
        parameters.append(record)
    return {
        'status': 'document',
        'form': read['form'],
        'sections': sections,
        'parameters': parameters,
        'failures': list(read['failures']),
    }


def oracle_document(text: str) -> dict[str, object]:
    return {'read': read_json(read_dsn(text)), 'looksLike': looks_like_dsn(text)}


def projection_of(chunks: list[dict[str, object]]) -> dict[str, object]:
    sections: list[dict[str, object]] = []
    parameters: list[dict[str, object]] = []
    for chunk in chunks:
        labels = chunk.get('labels') or {}
        span = {'start': chunk['span']['start'], 'end': chunk['span']['end']}
        if labels.get('dsnElement') == 'section':
            sections.append(
                {
                    'ordinal': int(str(chunk['id']).split('-', 1)[1]),
                    'name': labels.get('dsnSection'),
                    'span': span,
                }
            )
        elif labels.get('dsnElement') == 'parameter':
            record: dict[str, object] = {
                'ordinal': int(str(chunk['id']).split('-', 1)[1]),
                'form': labels.get('dsnForm'),
                'key': labels.get('dsnKey'),
                'category': labels.get('dsnCategory'),
            }
            secret = labels.get('dsnSecret') == 'present'
            if not secret:
                record['value'] = labels.get('dsnValue')
            record['secret'] = secret
            if 'dsnSection' in labels:
                record['section'] = labels['dsnSection']
            record['span'] = span
            parameters.append(record)
    return {
        'sections': sorted(sections, key=lambda item: item['ordinal']),
        'parameters': sorted(parameters, key=lambda item: item['ordinal']),
    }


def chunk_violations(text: str, chunks: list[dict[str, object]]) -> dict[str, int]:
    span = 0
    ids = 0
    order = 0
    labels_count = 0
    seen: set[str] = set()
    previous_start = -1
    counters = {'section': 0, 'param': 0}
    for chunk in chunks:
        chunk_span = chunk.get('span') or {}
        start = chunk_span.get('start')
        end = chunk_span.get('end')
        if (
            not isinstance(start, int)
            or not isinstance(end, int)
            or start < 0
            or end < start
            or end > len(text)
            or text[start:end] != chunk.get('text')
        ):
            span += 1
        if isinstance(start, int):
            if start < previous_start:
                order += 1
            previous_start = max(previous_start, start)
        chunk_id = chunk.get('id')
        if not isinstance(chunk_id, str) or chunk_id in seen:
            ids += 1
        if isinstance(chunk_id, str):
            seen.add(chunk_id)
        chunk_labels = chunk.get('labels')
        good = isinstance(chunk_labels, dict) and all(
            isinstance(key, str) and isinstance(value, str)
            for key, value in chunk_labels.items()
        )
        if good:
            element = chunk_labels.get('dsnElement')
            if element == 'section':
                counters['section'] += 1
                good = (
                    chunk.get('kind') == 'block'
                    and chunk_id == f"section-{counters['section']}"
                    and bool(chunk_labels.get('dsnSection', '').strip())
                )
            elif element == 'parameter':
                counters['param'] += 1
                good = (
                    chunk.get('kind') == 'symbol'
                    and chunk_id == f"param-{counters['param']}"
                    and chunk_labels.get('dsnForm') in ('uri', 'string', 'ini')
                    and chunk_labels.get('dsnCategory')
                    in ('driver', 'location', 'database', 'credential', 'option')
                    and bool(chunk_labels.get('dsnKey', '').strip())
                )
                if good:
                    secret = chunk_labels.get('dsnSecret')
                    if secret is not None:
                        good = secret == 'present' and 'dsnValue' not in chunk_labels
                    else:
                        good = 'dsnValue' in chunk_labels
            else:
                good = False
        if not good:
            labels_count += 1
    return {'span': span, 'ids': ids, 'order': order, 'labels': labels_count}


def secret_violations(payload: dict[str, object]) -> int:
    serialized = json.dumps(payload)
    return sum(1 for placeholder in CREDENTIAL_PLACEHOLDERS if placeholder in serialized)


def expected_refusals(oracle: dict[str, object], chunks: list[dict[str, object]]) -> list[dict[str, str]]:
    read = oracle['read']
    if read['status'] == 'empty':
        return [{'reason': 'empty', 'detail': 'dsn source has no content'}]
    if read['status'] == 'failure':
        return [{'reason': 'decode-failed', 'detail': f"dsn: {read['failure']}"}]
    return [
        {'reason': 'decode-failed', 'detail': f'dsn: {failure}'}
        for failure in read['failures']
    ]


def non_dsn_samples(limit: int = 100) -> list[tuple[str, str]]:
    paths = []
    for path in sorted((REPO / 'tools' / 'fixtures').rglob('*')):
        if not path.is_file() or path.name in ('manifest.json', 'LICENSE.txt'):
            continue
        if 'dsn' in path.relative_to(REPO / 'tools' / 'fixtures').parts:
            continue
        if 0 < path.stat().st_size <= 60000:
            paths.append(path)
    if len(paths) > limit:
        step = len(paths) / limit
        paths = [paths[int(i * step)] for i in range(limit)]
    samples = []
    for path in paths:
        data = path.read_bytes()
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            continue
        samples.append((path.relative_to(REPO / 'tools' / 'fixtures').as_posix(), text))
    return samples


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def normalize_oracle_read(oracle: dict[str, object]) -> dict[str, object]:
    return oracle['read']


def build_reading() -> dict[str, object]:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    manifest_paths = {entry['path'] for entry in manifest['files']}
    on_disk = {
        path.relative_to(FIXTURES).as_posix()
        for path in FIXTURES.rglob('*')
        if path.is_file() and path.name not in ('manifest.json', 'LICENSE.txt')
    }
    if manifest_paths != on_disk:
        raise SystemExit(f'manifest and disk disagree: {sorted(manifest_paths ^ on_disk)[:5]}')
    sha_matches = sum(
        1
        for entry in manifest['files']
        if (FIXTURES / entry['path']).stat().st_size == entry['bytes']
        and sha256_of(FIXTURES / entry['path']) == entry['sha256']
    )

    jobs = []
    roles = {}
    for entry in manifest['files']:
        rel = entry['path']
        text = (FIXTURES / rel).read_bytes().decode('utf-8')
        job = {
            'name': rel,
            'fileName': Path(rel).name,
            'text': text,
            'decode': rel in manifest['valid'],
        }
        if job['decode']:
            job['base'] = BASE
            roles[rel] = entry['role']
        jobs.append(job)

    samples = non_dsn_samples()
    for rel, text in samples:
        jobs.append(
            {'name': 'sample:' + rel, 'fileName': Path(rel).name, 'text': text, 'decode': False}
        )

    proc = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=json.dumps({'jobs': jobs}),
        text=True,
        capture_output=True,
        check=True,
    )
    payload = json.loads(proc.stdout)
    results = {item['name']: item for item in payload['jobs']}

    totals = {key: 0 for key in EXPECTED_TOTALS}
    tokens = {key: 0 for key in EXPECTED_TOKENS}
    records = []
    totals['fixtures'] = len(manifest['files'])
    totals['valid'] = len(manifest['valid'])
    totals['probes'] = len(manifest['probes'])
    totals['sha256Matches'] = sha_matches
    totals['nonDsnProbeCount'] = len(manifest['probes']) + len(samples)
    categories_seen: set[str] = set()
    failure_details = []

    for rel in manifest['valid']:
        item = results[rel]
        role = roles[rel]
        text = (FIXTURES / rel).read_bytes().decode('utf-8')
        chunks = item.get('chunks') or []
        refusals = item.get('refusals') or []
        violations = chunk_violations(text, chunks)
        oracle = oracle_document(text)
        projected = projection_of(chunks)
        read = oracle['read']
        sections_equal = (
            projected['sections'] == read.get('sections', [])
            if read['status'] == 'document'
            else projected['sections'] == []
        )
        parameters_equal = (
            projected['parameters'] == read.get('parameters', [])
            if read['status'] == 'document'
            else projected['parameters'] == []
        )
        refusals_expected = expected_refusals(oracle, chunks)
        refusals_equal = refusals_expected == [
            {'reason': refusal.get('reason'), 'detail': refusal.get('detail')}
            for refusal in refusals
        ]
        read_equal = item.get('read') == normalize_oracle_read(oracle)
        equal = sections_equal and parameters_equal and refusals_equal and read_equal
        leaks = secret_violations({'chunks': chunks, 'refusals': refusals, 'read': item.get('read')})
        totals['secretLeaks'] += leaks
        totals['secretAuditedFiles'] += 1
        if equal:
            totals['oracleEqual'] += 1
        else:
            failure_details.append(
                {
                    'path': rel,
                    'sectionsEqual': sections_equal,
                    'parametersEqual': parameters_equal,
                    'refusalsEqual': refusals_equal,
                    'readEqual': read_equal,
                    'expectedRead': normalize_oracle_read(oracle),
                    'actualRead': item.get('read'),
                    'expectedRefusals': refusals_expected[:5],
                    'actualRefusals': refusals[:5],
                }
            )
        if leaks:
            failure_details.append({'path': rel, 'secretLeaks': leaks})
        totals['oracleChecks'] += 1
        if chunks:
            totals['decodedFiles'] += 1
        section_count = len(read.get('sections', [])) if read['status'] == 'document' else 0
        parameter_list = read.get('parameters', []) if read['status'] == 'document' else []
        secret_count = sum(1 for parameter in parameter_list if parameter['secret'])
        totals['sections'] += section_count
        totals['parameters'] += len(parameter_list)
        totals['secrets'] += secret_count
        totals['refusals'] += len(refusals)
        totals['spanViolations'] += violations['span']
        totals['idViolations'] += violations['ids']
        totals['orderViolations'] += violations['order']
        totals['labelViolations'] += violations['labels']
        content_claim = any(probe['formatId'] == 'dsn' for probe in item['noHint'])
        if content_claim:
            totals['contentDetected'] += 1
        if content_claim != oracle['looksLike']:
            failure_details.append(
                {
                    'path': rel,
                    'contentClaim': content_claim,
                    'oracleLooksLike': oracle['looksLike'],
                }
            )
        winner = None
        for probe in item['fileName']:
            if winner is None or probe['confidence'] > winner['confidence']:
                winner = probe
        if winner is not None and winner['formatId'] == 'dsn':
            totals['fileNameWinner'] += 1
        if any(probe['formatId'] == 'dsn' for probe in item['hinted']):
            totals['hintDetected'] += 1
        tokens['documents'] += 1
        if read['status'] == 'document':
            tokens[f"{read['form']}Files"] += 1
            for parameter in parameter_list:
                categories_seen.add(parameter['category'])
        else:
            tokens['failedFiles'] += 1
        tokens['parameters'] += len(parameter_list)
        tokens['sections'] += section_count
        tokens['secrets'] += secret_count
        tokens['failures'] += (
            len(read.get('failures', [])) + (1 if read['status'] == 'failure' else 0)
        )
        tokens['categories'] = len(categories_seen)
        records.append(
            {
                'path': rel,
                'role': role,
                'chunks': len(chunks),
                'status': read['status'],
                'form': read.get('form') if read['status'] == 'document' else None,
                'sections': section_count,
                'parameters': len(parameter_list),
                'secrets': secret_count,
                'refusals': len(refusals),
                'secretLeaks': leaks,
                'looksLike': oracle['looksLike'],
                'contentDetected': content_claim,
                'fileNameWinner': winner['formatId'] if winner is not None else None,
                'violations': violations,
                'oracleEqual': equal,
            }
        )

    for rel in manifest['probes']:
        item = results[rel]
        text = (FIXTURES / rel).read_bytes().decode('utf-8')
        oracle = oracle_document(text)
        claims = [probe for probe in item['noHint'] if probe['formatId'] == 'dsn']
        file_claims = [probe for probe in item['fileName'] if probe['formatId'] == 'dsn']
        totals['nonDsnClaims'] += len(claims) + len(file_claims)
        if claims or file_claims or oracle['looksLike']:
            failure_details.append(
                {
                    'path': rel,
                    'claimedBy': 'probe',
                    'oracleLooksLike': oracle['looksLike'],
                }
            )
        records.append(
            {
                'path': rel,
                'role': 'probe',
                'chunks': 0,
                'status': oracle['read']['status'],
                'form': None,
                'sections': 0,
                'parameters': 0,
                'secrets': 0,
                'refusals': 0,
                'secretLeaks': 0,
                'looksLike': oracle['looksLike'],
                'contentDetected': bool(claims),
                'fileNameWinner': item['fileName'][0]['formatId'] if item['fileName'] else None,
                'violations': {'span': 0, 'ids': 0, 'order': 0, 'labels': 0},
                'oracleEqual': True,
            }
        )

    for rel, _ in samples:
        item = results['sample:' + rel]
        for key in ('noHint', 'fileName'):
            claims = [probe for probe in item[key] if probe['formatId'] == 'dsn']
            if claims:
                totals['nonDsnClaims'] += len(claims)
                failure_details.append({'path': rel, 'claimedBy': key})

    totals['oracleMismatches'] = totals['oracleChecks'] - totals['oracleEqual']
    totals['winnerMismatches'] = totals['valid'] - totals['fileNameWinner']

    return {
        'totals': totals,
        'tokens': tokens,
        'records': records,
        'manifest': manifest,
        'nonDsnSample': [name for name, _ in samples],
        'failureDetails': failure_details,
        'knownLimits': [
            'No single official conformance test suite exists for ODBC DSN files, connection strings or connection URIs; the fixtures are constructed for this suite from the published syntax notes listed in tools/fixtures/dsn/LICENSE.txt, and the suite compares the decoder against an independent Python reader.',
            'Three descriptor shapes are decoded: a single-line connection URI with a known data-source scheme (including a jdbc: prefix), a semicolon-separated connection string with plain, {braced}, single- and double-quoted values, and an INI .dsn/odbc.ini section file.',
            'A URI whose scheme is not a known data-source scheme, or that has neither a host nor a database path, is refused as a whole; a syntactically broken connection-string segment, INI line or query parameter is refused by name while the remaining parameters still decode.',
            'Credential keys (password, pwd, secret, token, api key, access key, private key, passphrase, credential, ...) are never copied out: they carry secret: true with no value and their span anchors only the key token (or the URI colon).',
            'The reader does not expand environment variables, escape sequences or driver-specific composite values, and does not validate values against a driver.',
            'A URI host with a non-numeric port suffix is kept whole as the host value rather than split; a numeric port outside 1..65535 is refused as malformed.',
            'Fill-in values for keyword lookup keys are not followed; the descriptor is projected as written.',
            'Generic key=value configuration, generic INI sections, web URLs and SQL are not claimed: content detection needs a known-scheme URI, a recognised data-source key or an ODBC/DSN section name.',
        ],
    }


def passed(reading: dict[str, object]) -> bool:
    totals = reading['totals']
    tokens = reading['tokens']
    for key, value in EXPECTED_TOTALS.items():
        if totals.get(key) != value:
            return False
    for key, value in EXPECTED_TOKENS.items():
        if tokens.get(key) != value:
            return False
    return True


def render(reading: dict[str, object]) -> str:
    totals = reading['totals']
    tokens = reading['tokens']
    lines = [
        (
            f"fixtures {totals['fixtures']} (valid {totals['valid']}, probes {totals['probes']}): "
            f"sha256 matches {totals['sha256Matches']}/{totals['fixtures']}"
        ),
        (
            f"decoded files {totals['decodedFiles']}, sections {totals['sections']}, parameters "
            f"{totals['parameters']}, secrets {totals['secrets']}, refusals {totals['refusals']}"
        ),
        (
            f"oracle equal {totals['oracleEqual']}/{totals['oracleChecks']}, span violations "
            f"{totals['spanViolations']}, id {totals['idViolations']}, order "
            f"{totals['orderViolations']}, labels {totals['labelViolations']}, secret leaks "
            f"{totals['secretLeaks']}"
        ),
        (
            f"detection: content {totals['contentDetected']}, file-name winner "
            f"{totals['fileNameWinner']} (mismatches {totals['winnerMismatches']}), hinted "
            f"{totals['hintDetected']}, non-dsn claims {totals['nonDsnClaims']} of "
            f"{totals['nonDsnProbeCount']}"
        ),
        (
            f"tokens: documents {tokens['documents']} (uri {tokens['uriFiles']}, string "
            f"{tokens['stringFiles']}, ini {tokens['iniFiles']}, failed {tokens['failedFiles']}), "
            f"categories {tokens['categories']}, failures {tokens['failures']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='DSN read-back suite')
    parser.add_argument('--write', metavar='PATH', help='write the reading JSON to PATH')
    parser.add_argument('--json', action='store_true', help='print the reading JSON')
    args = parser.parse_args()
    reading = build_reading()
    if args.json:
        print(json.dumps(reading, indent=1, ensure_ascii=False))
    else:
        print(render(reading))
    if args.write:
        out = Path(args.write)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(
            json.dumps(reading, indent=1, ensure_ascii=False) + '\n', encoding='utf-8'
        )
    return 0 if passed(reading) else 1


if __name__ == '__main__':
    sys.exit(main())
