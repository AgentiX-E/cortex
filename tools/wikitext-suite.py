#!/usr/bin/env python3
"""Read-back suite for the `wikitext` input decoding over official MediaWiki parser test inputs.

The `wikitext` reader projects a MediaWiki page's structural knowledge — heading-delimited
sections, `[[links]]`, external links and bare URLs, `{{template}}` invocations, `{|tables|}`
and a list-item count — with a code-point span for each element and named refusals for malformed
constructs. The corpus is sixteen `!! wikitext` input bodies copied byte-for-byte from MediaWiki
`tests/parser/parserTests.txt` (tag 1.43.0), twelve constructed pages and nine non-wikitext probes.
This suite implements an independent Python reader (`oracle_document`) with the same projection
rules so the decoder is checked against a separate implementation rather than against itself:

1. **Reference corpus.** `tools/fixtures/wikitext/manifest.json` records each file's role, size,
   SHA-256 and, for official files, the upstream test name; official inputs are untouched bytes.
2. **Independent projection.** The Python reader computes sections, links, templates, tables,
   list-item count, named failures and the content-detection verdict for every valid fixture;
   every list is compared field-by-field and every refusal detail compared per document.
3. **Chunk contract.** Every decoded document is checked for unique ids, in-bounds code-point
   spans, `text` equal to the source slice, non-decreasing span starts and well-formed labels.
4. **Detection matrix.** Every valid fixture is accepted by its `.wiki` file-name hint (0.97);
   content detection matches the independent `looksLikeWikitext` verdict; the probes and a
   100-file sample of the other fixture families must not be claimed.

The reading is written to JSON so `tools/__tests__/test_wikitext_suite.py` can pin it against the
copy committed in `cortex-docs/evidence/wikitext.json`.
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
FIXTURES = REPO / 'tools' / 'fixtures' / 'wikitext'
BASE = 'https://cortex-e.invalid/wikitext/page'
LITERAL_TAGS = ('nowiki', 'pre', 'code')
URL_PREFIXES = ('http://', 'https://', 'ftp://')
URL_TERMINATORS = set(' \t\n\r<>"][{}|')
URL_TRAILING = set('.,;:!?')

EXPECTED_TOTALS = {
    'fixtures': 38,
    'valid': 29,
    'probes': 9,
    'sha256Matches': 38,
    'decodedFiles': 28,
    'sections': 40,
    'links': 22,
    'templates': 11,
    'tables': 7,
    'refusals': 8,
    'oracleChecks': 29,
    'oracleEqual': 29,
    'oracleMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'contentDetected': 8,
    'fileNameWinner': 29,
    'winnerMismatches': 0,
    'hintDetected': 29,
    'nonWikitextClaims': 0,
    'nonWikitextProbeCount': 109,
}

EXPECTED_TOKENS = {
    'documents': 29,
    'officialFiles': 16,
    'constructedFiles': 13,
    'officialChunks': 30,
    'constructedChunks': 50,
    'sections': 40,
    'links': 22,
    'templates': 11,
    'tables': 7,
    'listItems': 16,
    'failures': 7,
}

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry, readWikitext } from './packages/cortex-io/dist/index.js';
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
const resolved = registry.resolve('wikitext', '1');
if (!resolved.ok) throw new Error(resolved.refusal.detail);
const jobs = input.jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const out = {
    name: job.name,
    noHint: probeAll(bytes, {}),
    fileName: probeAll(bytes, { fileName: job.fileName }),
    hinted: probeAll(bytes, { fileName: 'fixture.wiki' }),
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
    const read = readWikitext(job.text);
    out.listItems = read.status === 'document' ? read.listItems : null;
    out.failures = read.status === 'document' ? [...read.failures] : null;
  }
  return out;
});
process.stdout.write(JSON.stringify({ jobs }));
"""


def matches_at(cps: list[str], at: int, text: str) -> bool:
    lower = text.lower()
    if at + len(lower) > len(cps):
        return False
    for index, char in enumerate(lower):
        if cps[at + index].lower() != char:
            return False
    return True


def find_sequence(cps: list[str], start: int, needle: str, end: int | None = None) -> int:
    if end is None:
        end = len(cps)
    size = len(needle)
    last = end - size
    for i in range(start, last + 1):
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


def mask_regions(cps: list[str]) -> tuple[list[str], list[str]]:
    chars = list(cps)
    failures: list[str] = []

    def blank(start: int, end: int) -> None:
        for index in range(start, end):
            if chars[index] != '\n':
                chars[index] = ' '

    i = 0
    while i < len(cps):
        if matches_at(cps, i, '<!--'):
            close = find_sequence(cps, i + 4, '-->')
            if close == -1:
                failures.append('unclosed comment')
                blank(i, len(cps))
                break
            blank(i, close + 3)
            i = close + 3
            continue
        if cps[i] == '<':
            tag = None
            for name in LITERAL_TAGS:
                if matches_at(cps, i, f'<{name}>') or matches_at(cps, i, f'<{name} '):
                    tag = name
                    break
            if tag is not None:
                open_end = find_sequence(cps, i, '>')
                close = -1 if open_end == -1 else find_sequence(cps, open_end + 1, f'</{tag}>')
                if close == -1:
                    failures.append(f'unclosed {tag}')
                    blank(i, len(cps))
                    break
                close_end = close + len(tag) + 3
                blank(i, close_end)
                i = close_end
                continue
        i += 1
    return chars, failures


def heading_of(line: str) -> dict[str, object] | None:
    trimmed = re.sub(r'\s+$', '', line)
    lead = 0
    while lead < len(trimmed) and trimmed[lead] == '=':
        lead += 1
    if lead < 2 or lead > 6:
        return None
    trail = 0
    last = len(trimmed) - 1
    while last >= 0 and trimmed[last] == '=':
        trail += 1
        last -= 1
    if trail != lead:
        return None
    title = trimmed[lead : len(trimmed) - trail].strip()
    if title == '':
        return None
    return {'level': lead, 'title': title}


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
        lines.append(
            {'index': len(lines), 'text': trimmed, 'start': buffer_start, 'end': end_cp}
        )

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


def sections_of(masked_lines: list[dict[str, object]]) -> list[dict[str, object]]:
    out: list[dict[str, object]] = []
    open_draft: dict[str, object] | None = None

    def close(draft: dict[str, object]) -> None:
        last = draft.get('last')
        if last is None:
            return
        span = (draft['first']['start'], last['end'])
        if draft.get('heading') is None:
            out.append({'ordinal': draft['ordinal'], 'span': span})
        else:
            out.append(
                {
                    'ordinal': draft['ordinal'],
                    'heading': draft['heading'],
                    'level': draft['level'],
                    'span': span,
                }
            )

    headings = 0
    for line in masked_lines:
        heading = heading_of(str(line['text']))
        if heading is not None:
            if open_draft is not None:
                close(open_draft)
            headings += 1
            open_draft = {
                'ordinal': headings,
                'heading': heading['title'],
                'level': heading['level'],
                'first': line,
                'last': line,
            }
            continue
        if open_draft is None:
            open_draft = {'ordinal': 0, 'first': line, 'last': None}
        if str(line['text']).strip() != '':
            open_draft['last'] = line
    assert open_draft is not None
    close(open_draft)
    return out


def split_top_level(cps: list[str], start: int, end: int) -> list[tuple[int, int]]:
    ranges: list[tuple[int, int]] = []
    depth = 0
    current = start
    i = start
    while i < end:
        nxt = cps[i + 1] if i + 1 < len(cps) else ''
        if (cps[i] == '{' and nxt == '{') or (cps[i] == '[' and nxt == '['):
            depth += 1
            i += 2
            continue
        if (cps[i] == '}' and nxt == '}') or (cps[i] == ']' and nxt == ']'):
            depth = max(0, depth - 1)
            i += 2
            continue
        if depth == 0 and cps[i] == '|':
            ranges.append((current, i))
            current = i + 1
        i += 1
    ranges.append((current, end))
    return ranges


def top_level_index_of(cps: list[str], start: int, end: int, target: str) -> int:
    depth = 0
    i = start
    while i < end:
        nxt = cps[i + 1] if i + 1 < len(cps) else ''
        if (cps[i] == '{' and nxt == '{') or (cps[i] == '[' and nxt == '['):
            depth += 1
            i += 2
            continue
        if (cps[i] == '}' and nxt == '}') or (cps[i] == ']' and nxt == ']'):
            depth = max(0, depth - 1)
            i += 2
            continue
        if depth == 0 and cps[i] == target:
            return i
        i += 1
    return -1


def argument_of(cps: list[str], start: int, end: int) -> dict[str, object]:
    eq = top_level_index_of(cps, start, end, '=')
    if eq == -1:
        return {'value': ''.join(cps[start:end]).strip()}
    return {
        'key': ''.join(cps[start:eq]).strip(),
        'value': ''.join(cps[eq + 1 : end]).strip(),
    }


def templates_of(cps: list[str], failures: list[str]) -> list[dict[str, object]]:
    out: list[dict[str, object]] = []
    i = 0
    while i < len(cps):
        nxt = cps[i + 1] if i + 1 < len(cps) else ''
        if not (cps[i] == '{' and nxt == '{'):
            i += 1
            continue
        depth = 0
        j = i
        close = -1
        while j < len(cps):
            nxt_j = cps[j + 1] if j + 1 < len(cps) else ''
            if cps[j] == '{' and nxt_j == '{':
                depth += 1
                j += 2
                continue
            if cps[j] == '}' and nxt_j == '}':
                depth -= 1
                j += 2
                if depth == 0:
                    close = j
                    break
                continue
            j += 1
        if close == -1:
            failures.append('unclosed template')
            break
        ranges = split_top_level(cps, i + 2, close - 2)
        first_start, first_end = ranges[0]
        name = ''.join(cps[first_start:first_end]).strip()
        if name == '':
            failures.append('empty template name')
        else:
            out.append(
                {
                    'ordinal': len(out) + 1,
                    'name': name,
                    'args': [argument_of(cps, s, e) for s, e in ranges[1:]],
                    'span': (i, close),
                }
            )
        i += 2
    return out


def url_prefix_at(cps: list[str], at: int) -> bool:
    return any(matches_at(cps, at, prefix) for prefix in URL_PREFIXES)


def links_of(cps: list[str], failures: list[str]) -> list[dict[str, object]]:
    out: list[dict[str, object]] = []

    def add(
        kind: str,
        target: str,
        label: str,
        fragment: str | None,
        start: int,
        end: int,
    ) -> None:
        record: dict[str, object] = {'ordinal': len(out) + 1, 'kind': kind, 'target': target}
        if label != '':
            record['label'] = label
        if kind == 'internal' and fragment is not None:
            record['fragment'] = fragment
        record['span'] = (start, end)
        out.append(record)

    i = 0
    while i < len(cps):
        nxt = cps[i + 1] if i + 1 < len(cps) else ''
        if cps[i] == '[' and nxt == '[':
            close = find_sequence(cps, i + 2, ']]')
            if close == -1:
                failures.append('unclosed link')
                break
            pipe_at = find_sequence(cps, i + 2, '|')
            has_pipe = pipe_at != -1 and pipe_at < close
            target_raw = ''.join(cps[i + 2 : pipe_at if has_pipe else close]).strip()
            label_raw = ''.join(cps[pipe_at + 1 : close]).strip() if has_pipe else ''
            hash_at = target_raw.find('#')
            target = target_raw if hash_at == -1 else target_raw[:hash_at]
            fragment = None if hash_at == -1 else target_raw[hash_at + 1 :]
            if target == '' and (fragment is None or fragment == ''):
                failures.append('empty link target')
            else:
                add('internal', target, label_raw, fragment, i, close + 2)
            i = close + 2
            continue
        if cps[i] == '[' and url_prefix_at(cps, i + 1):
            close = find_sequence(cps, i + 1, ']')
            if close == -1:
                failures.append('unclosed link')
                break
            inner = ''.join(cps[i + 1 : close]).strip()
            space = re.search(r'\s', inner)
            if space is None:
                target = inner
                label = ''
            else:
                target = inner[: space.start()]
                label = inner[space.start() :].strip()
            add('external', target, label, None, i, close + 1)
            i = close + 1
            continue
        if cps[i] == '<' and url_prefix_at(cps, i + 1):
            close = find_sequence(cps, i + 1, '>')
            if close != -1:
                target = ''.join(cps[i + 1 : close])
                if re.search(r'\s', target) is None:
                    add('external', target, '', None, i, close + 1)
                    i = close + 1
                    continue
        if url_prefix_at(cps, i):
            before = cps[i - 1] if i > 0 else ''
            if before != '' and re.match(r'[A-Za-z0-9]', before):
                i += 1
                continue
            end = i
            while end < len(cps) and cps[end] not in URL_TERMINATORS:
                end += 1
            while end > i and cps[end - 1] in URL_TRAILING:
                end -= 1
            while end > i and cps[end - 1] == ')':
                body = ''.join(cps[i:end])
                opens = body.count('(')
                closes = body.count(')')
                if closes > opens:
                    end -= 1
                else:
                    break
            add('external', ''.join(cps[i:end]), '', None, i, end)
            i = end
            continue
        i += 1
    return out


def table_separators(text: str) -> int:
    return len(re.findall(r'\|\||!!', text))


def tables_of(
    masked_lines: list[dict[str, object]], failures: list[str]
) -> list[dict[str, object]]:
    out: list[dict[str, object]] = []
    i = 0
    while i < len(masked_lines):
        line = masked_lines[i]
        if not str(line['text']).lstrip().startswith('{|'):
            i += 1
            continue
        j = i + 1
        while j < len(masked_lines) and not str(masked_lines[j]['text']).lstrip().startswith(
            '|}'
        ):
            j += 1
        if j >= len(masked_lines):
            failures.append('unclosed table')
            i += 1
            continue
        rows = 0
        cells = 0
        caption: str | None = None
        for k in range(i + 1, j):
            text = str(masked_lines[k]['text']).lstrip()
            if text.startswith('|-'):
                rows += 1
            elif text.startswith('|+'):
                if caption is None:
                    value = text[2:].strip()
                    if value != '':
                        caption = value
            elif text.startswith('|') or text.startswith('!'):
                cells += 1 + table_separators(text[1:])
        if rows == 0 and cells > 0:
            rows = 1
        record: dict[str, object] = {'ordinal': len(out) + 1, 'rows': rows, 'cells': cells}
        if caption is not None:
            record['caption'] = caption
        record['span'] = (line['start'], masked_lines[j]['end'])
        out.append(record)
        i = j + 1
    return out


def list_items_of(masked_lines: list[dict[str, object]]) -> int:
    return sum(1 for line in masked_lines if re.match(r'[*#:;]', str(line['text'])))


def looks_like_wikitext(text: str) -> bool:
    trimmed = text.lstrip()
    if trimmed == '':
        return False
    if trimmed.startswith('<?xml') or trimmed.startswith('<!DOCTYPE'):
        return False
    if re.match(r'<[A-Za-z][A-Za-z0-9-]*(\s|>|/)', trimmed):
        return False
    if trimmed.startswith('{') and not trimmed.startswith('{{'):
        return False
    if trimmed.startswith('[') and not trimmed.startswith('[['):
        return False
    chars, _ = mask_regions(list(text))
    masked = ''.join(chars)
    lines = masked.split('\n')
    if any(heading_of(line) is not None for line in lines):
        return True
    signals = 0
    if '[[' in masked and ']]' in masked:
        signals += 1
    if '{{' in masked and '}}' in masked:
        signals += 1
    if any(line.lstrip().startswith('{|') for line in lines) and any(
        line.lstrip().startswith('|}') for line in lines
    ):
        signals += 1
    return signals >= 2


def oracle_document(text: str) -> dict[str, object]:
    if text.strip() == '':
        return {
            'status': 'empty',
            'sections': [],
            'links': [],
            'templates': [],
            'tables': [],
            'listItems': 0,
            'failures': [],
            'looksLike': False,
        }
    cps = list(text)
    masked_chars, mask_failures = mask_regions(cps)
    masked_lines = split_lines(''.join(masked_chars))
    failures = list(mask_failures)
    sections = sections_of(masked_lines)
    tables = tables_of(masked_lines, failures)
    templates = templates_of(masked_chars, failures)
    links = links_of(masked_chars, failures)
    return {
        'status': 'document',
        'sections': sections,
        'links': links,
        'templates': templates,
        'tables': tables,
        'listItems': list_items_of(masked_lines),
        'failures': failures,
        'looksLike': looks_like_wikitext(text),
    }


def projection_of(chunks: list[dict[str, object]]) -> dict[str, object]:
    sections: list[dict[str, object]] = []
    links: list[dict[str, object]] = []
    templates: list[dict[str, object]] = []
    tables: list[dict[str, object]] = []
    for chunk in chunks:
        labels = chunk.get('labels') or {}
        element = labels.get('wikitextElement')
        if element == 'link':
            record: dict[str, object] = {
                'ordinal': int(str(chunk['id']).split('-', 1)[1]),
                'kind': labels.get('wikitextLinkKind'),
                'target': labels.get('wikitextTarget'),
                'span': (chunk['span']['start'], chunk['span']['end']),
            }
            if 'wikitextLabel' in labels:
                record['label'] = labels['wikitextLabel']
            if 'wikitextFragment' in labels:
                record['fragment'] = labels['wikitextFragment']
            links.append(record)
        elif element == 'template':
            templates.append(
                {
                    'ordinal': int(str(chunk['id']).split('-', 1)[1]),
                    'name': labels.get('wikitextTemplate'),
                    'args': json.loads(str(labels.get('wikitextArguments'))),
                    'span': (chunk['span']['start'], chunk['span']['end']),
                }
            )
        elif element == 'table':
            record = {
                'ordinal': int(str(chunk['id']).split('-', 1)[1]),
                'rows': int(str(labels.get('wikitextRows'))),
                'cells': int(str(labels.get('wikitextCells'))),
                'span': (chunk['span']['start'], chunk['span']['end']),
            }
            if 'wikitextCaption' in labels:
                record['caption'] = labels['wikitextCaption']
            tables.append(record)
        elif 'region' in labels or 'heading' in labels:
            if chunk['id'] == 'preamble':
                sections.append(
                    {'ordinal': 0, 'span': (chunk['span']['start'], chunk['span']['end'])}
                )
            else:
                sections.append(
                    {
                        'ordinal': int(str(chunk['id']).split('-', 1)[1]),
                        'heading': labels.get('heading'),
                        'level': int(str(labels.get('level'))),
                        'span': (chunk['span']['start'], chunk['span']['end']),
                    }
                )
    return {
        'sections': sorted(sections, key=lambda item: item['ordinal']),
        'links': sorted(links, key=lambda item: item['ordinal']),
        'templates': sorted(templates, key=lambda item: item['ordinal']),
        'tables': sorted(tables, key=lambda item: item['ordinal']),
    }


def chunk_violations(text: str, chunks: list[dict[str, object]]) -> dict[str, int]:
    span = 0
    ids = 0
    order = 0
    labels_count = 0
    seen: set[str] = set()
    previous_start = -1
    counters = {'link': 0, 'template': 0, 'table': 0, 'section': 0}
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
            element = chunk_labels.get('wikitextElement')
            if element in ('link', 'template', 'table'):
                counters[element] += 1
                good = (
                    chunk.get('kind') == 'symbol'
                    and chunk_id == f'{element}-{counters[element]}'
                )
                if good and element == 'link':
                    good = chunk_labels.get('wikitextLinkKind') in ('internal', 'external')
                if good and element == 'template':
                    try:
                        args = json.loads(chunk_labels.get('wikitextArguments', ''))
                        good = (
                            isinstance(args, list)
                            and chunk_labels.get('wikitextArgumentCount') == str(len(args))
                        )
                    except json.JSONDecodeError:
                        good = False
            elif chunk_labels.get('region') == 'preamble':
                good = chunk.get('kind') == 'block' and chunk_id == 'preamble'
            elif 'heading' in chunk_labels:
                counters['section'] += 1
                good = (
                    chunk.get('kind') == 'block'
                    and chunk_id == f"section-{counters['section']}"
                    and chunk_labels.get('level') in ('2', '3', '4', '5', '6')
                )
            else:
                good = False
        if not good:
            labels_count += 1
    return {'span': span, 'ids': ids, 'order': order, 'labels': labels_count}


def non_wikitext_samples(limit: int = 100) -> list[tuple[str, str]]:
    paths = []
    for path in sorted((REPO / 'tools' / 'fixtures').rglob('*')):
        if not path.is_file() or path.name in ('manifest.json', 'LICENSE.txt'):
            continue
        if 'wikitext' in path.relative_to(REPO / 'tools' / 'fixtures').parts:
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


def expected_refusals(oracle: dict[str, object], chunks: list[dict[str, object]]) -> list[dict[str, str]]:
    if oracle['status'] == 'empty':
        return [{'reason': 'empty', 'detail': 'wikitext source has no content'}]
    failures = [f'wikitext: {message}' for message in oracle['failures']]
    refusals = [{'reason': 'decode-failed', 'detail': failure} for failure in failures]
    if not chunks and not refusals:
        refusals.append({'reason': 'empty', 'detail': 'wikitext source declares no structure'})
    return refusals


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

    samples = non_wikitext_samples()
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
    totals['nonWikitextProbeCount'] = len(manifest['probes']) + len(samples)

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
        sections_equal = oracle['sections'] == projected['sections']
        links_equal = oracle['links'] == projected['links']
        templates_equal = oracle['templates'] == projected['templates']
        tables_equal = oracle['tables'] == projected['tables']
        refusals_expected = expected_refusals(oracle, chunks)
        refusals_equal = refusals_expected == [
            {'reason': refusal.get('reason'), 'detail': refusal.get('detail')}
            for refusal in refusals
        ]
        read_equal = (
            item.get('listItems') == oracle['listItems']
            and item.get('failures') == oracle['failures']
        )
        equal = (
            sections_equal
            and links_equal
            and templates_equal
            and tables_equal
            and refusals_equal
            and read_equal
        )
        if equal:
            totals['oracleEqual'] += 1
        else:
            failure_details.append(
                {
                    'path': rel,
                    'sectionsEqual': sections_equal,
                    'linksEqual': links_equal,
                    'templatesEqual': templates_equal,
                    'tablesEqual': tables_equal,
                    'refusalsEqual': refusals_equal,
                    'readEqual': read_equal,
                    'expected': {
                        'sections': oracle['sections'][:4],
                        'links': oracle['links'][:4],
                        'templates': oracle['templates'][:3],
                        'tables': oracle['tables'][:3],
                        'listItems': oracle['listItems'],
                        'failures': oracle['failures'][:6],
                        'refusals': refusals_expected[:6],
                    },
                    'actual': {
                        'sections': projected['sections'][:4],
                        'links': projected['links'][:4],
                        'templates': projected['templates'][:3],
                        'tables': projected['tables'][:3],
                        'listItems': item.get('listItems'),
                        'failures': item.get('failures'),
                        'refusals': refusals[:6],
                    },
                }
            )
        totals['oracleChecks'] += 1
        if chunks:
            totals['decodedFiles'] += 1
        totals['sections'] += len(projected['sections'])
        totals['links'] += len(projected['links'])
        totals['templates'] += len(projected['templates'])
        totals['tables'] += len(projected['tables'])
        totals['refusals'] += len(refusals)
        totals['spanViolations'] += violations['span']
        totals['idViolations'] += violations['ids']
        totals['orderViolations'] += violations['order']
        totals['labelViolations'] += violations['labels']
        content_claim = any(probe['formatId'] == 'wikitext' for probe in item['noHint'])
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
        if winner is not None and winner['formatId'] == 'wikitext':
            totals['fileNameWinner'] += 1
        if any(probe['formatId'] == 'wikitext' for probe in item['hinted']):
            totals['hintDetected'] += 1
        tokens['documents'] += 1
        tokens['officialFiles' if role == 'official' else 'constructedFiles'] += 1
        tokens['officialChunks' if role == 'official' else 'constructedChunks'] += len(chunks)
        tokens['sections'] += len(oracle['sections'])
        tokens['links'] += len(oracle['links'])
        tokens['templates'] += len(oracle['templates'])
        tokens['tables'] += len(oracle['tables'])
        tokens['listItems'] += oracle['listItems']
        tokens['failures'] += len(oracle['failures'])
        records.append(
            {
                'path': rel,
                'role': role,
                'chunks': len(chunks),
                'sections': len(oracle['sections']),
                'links': len(oracle['links']),
                'templates': len(oracle['templates']),
                'tables': len(oracle['tables']),
                'listItems': oracle['listItems'],
                'refusals': len(refusals),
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
        claims = [probe for probe in item['noHint'] if probe['formatId'] == 'wikitext']
        file_claims = [probe for probe in item['fileName'] if probe['formatId'] == 'wikitext']
        totals['nonWikitextClaims'] += len(claims) + len(file_claims)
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
                'sections': 0,
                'links': 0,
                'templates': 0,
                'tables': 0,
                'listItems': 0,
                'refusals': 0,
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
            claims = [probe for probe in item[key] if probe['formatId'] == 'wikitext']
            if claims:
                totals['nonWikitextClaims'] += len(claims)
                failure_details.append({'path': rel, 'claimedBy': key})

    totals['oracleMismatches'] = totals['oracleChecks'] - totals['oracleEqual']
    totals['winnerMismatches'] = totals['valid'] - totals['fileNameWinner']

    return {
        'totals': totals,
        'tokens': tokens,
        'records': records,
        'manifest': manifest,
        'nonWikitextSample': [name for name, _ in samples],
        'failureDetails': failure_details,
        'knownLimits': [
            'MediaWiki publishes parserTests.txt as a wikitext-to-HTML parser test corpus, not a structural projection suite; the official fixtures are sixteen !! wikitext input bodies copied byte-for-byte from tag 1.43.0 and this suite checks the structural projection against an independent Python reader, not HTML equivalence.',
            'parserTests.txt is distributed under the GPL (header: "All (C) their respective authors and released under the GPL"); see tools/fixtures/wikitext/LICENSE.txt.',
            'Only headings, list-item counts, internal and external links, template invocations and table row/cell counts are projected; templates are never expanded and parser functions, magic words and transclusion semantics are not interpreted.',
            'Literal masking covers HTML comments and the nowiki, pre and code tags; other extension tags (ref, gallery, math, syntaxhighlight) and MediaWiki strip markers are not recognised.',
            'Table projection counts |- rows and | ! lines plus || and !! separators; cell attributes, rowspan/colspan and nested tables in cells are counted by that same rule rather than laid out.',
            'Links are read syntactically: HTML entities, percent-encoding, interwiki and namespace prefixes and link trails are kept as written rather than resolved.',
            'Content detection requires a heading line or two of the three MediaWiki-only signals (wikilink, template, table); list-only pages such as the official Simple list are accepted by their .wiki file-name hint, not by content.',
            'A page that masks to no structure and declares no failure is refused with the empty reason wikitext source declares no structure (the official nowiki unordered list fixture exercises this).',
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
            f"decoded files {totals['decodedFiles']}, sections {totals['sections']}, links "
            f"{totals['links']}, templates {totals['templates']}, tables {totals['tables']}, "
            f"refusals {totals['refusals']}"
        ),
        (
            f"oracle equal {totals['oracleEqual']}/{totals['oracleChecks']}, span violations "
            f"{totals['spanViolations']}, id {totals['idViolations']}, order "
            f"{totals['orderViolations']}, labels {totals['labelViolations']}"
        ),
        (
            f"detection: content {totals['contentDetected']}, file-name winner "
            f"{totals['fileNameWinner']} (mismatches {totals['winnerMismatches']}), hinted "
            f"{totals['hintDetected']}, non-wikitext claims {totals['nonWikitextClaims']} of "
            f"{totals['nonWikitextProbeCount']}"
        ),
        (
            f"tokens: official/constructed files {tokens['officialFiles']}/"
            f"{tokens['constructedFiles']}, chunks {tokens['officialChunks']}/"
            f"{tokens['constructedChunks']}, list items {tokens['listItems']}, failures "
            f"{tokens['failures']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='Wikitext read-back suite')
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
