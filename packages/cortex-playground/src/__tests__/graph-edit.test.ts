/**
 * Stateless graph editing: canonical diff, row validation, N-Triples additions, text carrier,
 * decode refusals and the closed component view.
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_GRAPH_HISTORY,
  MAX_GRAPH_ROWS,
  graphEditComponent,
  graphEditHistoryOf,
  graphEditOf,
  graphEditTextOf,
  readGraphEdit,
} from '../graph-edit.js';
import type { GraphEditStep } from '../graph-edit.js';

const encoder = new TextEncoder();

const TURTLE = [
  '@prefix ex: <http://example.org/> .',
  'ex:a ex:name "A" .',
  'ex:b ex:name "B" .',
  '',
].join('\n');

function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

function metricValue(
  tree: ReturnType<typeof graphEditComponent>,
  label: string,
): string | undefined {
  const row = tree.children?.find(
    (child) => child.kind === 'metric' && child.props?.label === label,
  );
  return row?.props?.['value'] as string | undefined;
}

function badgeTexts(tree: ReturnType<typeof graphEditComponent>): readonly string[] {
  return (tree.children ?? [])
    .filter((child) => child.kind === 'badge')
    .map((child) => String(child.props?.['text']));
}

describe('readGraphEdit', () => {
  it('removes a numbered row and adds an N-Triples line, reporting the canonical diff', async () => {
    const reading = await readGraphEdit(
      { fileName: 'people.ttl', bytes: bytesOf(TURTLE) },
      {
        removeRows: [1],
        addTriples: ['<http://example.org/c> <http://example.org/name> "C" .'],
      },
      'acme',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tenant).toBe('acme');
    expect(reading.fileName).toBe('people.ttl');
    expect(reading.formatId).toBe('turtle');
    expect(reading.before).toBe(2);
    expect(reading.after).toBe(2);
    expect(reading.unchanged).toBe(1);
    expect(reading.removed).toEqual([
      {
        subject: 'http://example.org/a',
        predicate: 'http://example.org/name',
        object: '"A"',
      },
    ]);
    expect(reading.added).toEqual([
      {
        subject: 'http://example.org/c',
        predicate: 'http://example.org/name',
        object: '"C"',
      },
    ]);
    expect(reading.rows.map((row) => row.row)).toEqual([1, 2]);
    expect(reading.rows[0]?.subject).toBe('http://example.org/b');
    expect(reading.resultText).toContain('<http://example.org/c>');
    expect(reading.resultText).not.toContain('<http://example.org/a>');
  });

  it('reports no change when the edit removes and adds nothing', async () => {
    const reading = await readGraphEdit(
      { fileName: 'people.ttl', bytes: bytesOf(TURTLE) },
      { removeRows: [], addTriples: [] },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tenant).toBe('portal');
    expect(reading.before).toBe(2);
    expect(reading.after).toBe(2);
    expect(reading.unchanged).toBe(2);
    expect(reading.removed).toEqual([]);
    expect(reading.added).toEqual([]);
    expect(badgeTexts(graphEditComponent(reading))).toContain('no change');
  });

  it('does not report an added triple that is already present as a change', async () => {
    const reading = await readGraphEdit(
      { fileName: 'people.ttl', bytes: bytesOf(TURTLE) },
      {
        removeRows: [],
        addTriples: ['<http://example.org/a> <http://example.org/name> "A" .'],
      },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.after).toBe(2);
    expect(reading.added).toEqual([]);
    expect(reading.unchanged).toBe(2);
  });

  it('refuses a row number outside the graph and a non-integer row', async () => {
    for (const row of [0, 3, 1.5]) {
      const reading = await readGraphEdit(
        { fileName: 'people.ttl', bytes: bytesOf(TURTLE) },
        { removeRows: [row], addTriples: [] },
      );
      expect(reading.ok).toBe(false);
      if (reading.ok) continue;
      expect(reading.refusals).toEqual([
        { reason: 'row-out-of-range', detail: `row ${String(row)} is outside 1..2` },
      ]);
    }
  });

  it('refuses an added line that does not parse as N-Triples', async () => {
    const reading = await readGraphEdit(
      { fileName: 'people.ttl', bytes: bytesOf(TURTLE) },
      { removeRows: [], addTriples: ['"literal" <http://example.org/p> "o" .'] },
    );
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusals[0]?.reason).toBe('add-triple-invalid');
    expect(reading.refusals[0]?.detail).toContain('line 1');
  });

  it('refuses an upload the syntax table refuses, naming the file', async () => {
    const reading = await readGraphEdit(
      { fileName: 'bad.ttl', bytes: bytesOf('@@ not turtle @@@') },
      { removeRows: [], addTriples: [] },
    );
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusals.length).toBeGreaterThan(0);
    expect(reading.refusals[0]?.detail).toContain('bad.ttl');
  });

  it('throws on a blank name and on a non-byte body', async () => {
    await expect(
      readGraphEdit({ fileName: '  ', bytes: bytesOf(TURTLE) }, { removeRows: [], addTriples: [] }),
    ).rejects.toThrow('readGraphEdit needs a non-blank file name');
    await expect(
      readGraphEdit(
        { fileName: 'x.ttl', bytes: 'text' as unknown as Uint8Array },
        { removeRows: [], addTriples: [] },
      ),
    ).rejects.toThrow('readGraphEdit needs the file bytes as a Uint8Array');
  });
});

describe('graphEditOf', () => {
  it('refuses chunks that do not fold to a graph', () => {
    const reading = graphEditOf(
      { fileName: 'notes.txt', formatId: 'text', chunks: [] },
      { removeRows: [], addTriples: [] },
    );
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusals).toEqual([
      {
        reason: 'graph-not-a-graph',
        detail: 'notes.txt decoded as text chunks that are not RDF triples',
      },
    ]);
  });
});

describe('graphEditTextOf', () => {
  it('applies an edit to the N-Triples carrier text', () => {
    const text = '<http://example.org/a> <http://example.org/p> "1" .\n';
    const reading = graphEditTextOf(
      text,
      {
        removeRows: [],
        addTriples: ['<http://example.org/b> <http://example.org/p> "2" .'],
      },
      'globex',
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tenant).toBe('globex');
    expect(reading.fileName).toBe('graph');
    expect(reading.formatId).toBe('ntriples');
    expect(reading.before).toBe(1);
    expect(reading.after).toBe(2);
    expect(reading.added.length).toBe(1);
  });

  it('refuses carrier text that does not parse', () => {
    const reading = graphEditTextOf('<http://example.org/a> <http://example.org/p> "1"', {
      removeRows: [],
      addTriples: [],
    });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusals[0]?.reason).toBe('graph-invalid');
    expect(reading.refusals[0]?.detail).toContain('line 1');
  });
});

describe('graphEditComponent', () => {
  it('reports the counts and an edited badge without any triple text', async () => {
    const reading = await readGraphEdit(
      { fileName: 'people.ttl', bytes: bytesOf(TURTLE) },
      {
        removeRows: [1],
        addTriples: ['<http://example.org/c> <http://example.org/name> "C" .'],
      },
    );
    const tree = graphEditComponent(reading);
    expect(tree.kind).toBe('panel');
    expect(metricValue(tree, 'format')).toBe('turtle');
    expect(metricValue(tree, 'before')).toBe('2');
    expect(metricValue(tree, 'after')).toBe('2');
    expect(metricValue(tree, 'removed')).toBe('1');
    expect(metricValue(tree, 'added')).toBe('1');
    expect(metricValue(tree, 'unchanged')).toBe('1');
    expect(badgeTexts(tree)).toEqual(['edited', 'no refusals']);
    expect(JSON.stringify(tree)).not.toContain('example.org');
  });

  it('reports a refused reading with one badge per refusal', () => {
    const tree = graphEditComponent({
      ok: false,
      fileName: 'x.ttl',
      refusals: [{ reason: 'row-out-of-range', detail: 'row 3 is outside 1..2' }],
    });
    expect(badgeTexts(tree)).toEqual(['refused', 'refused: row-out-of-range']);
    expect(metricValue(tree, 'before')).toBeUndefined();
  });

  it('pins the row display cap', () => {
    expect(MAX_GRAPH_ROWS).toBe(200);
  });
});

describe('graphEditHistoryOf', () => {
  const step = {
    before: 2,
    after: 2,
    removed: [{ subject: 's', predicate: 'p', object: 'o' }],
    added: [{ subject: 's2', predicate: 'p2', object: 'o2' }],
  };

  it('treats blank text as an empty history and numbers decoded steps', () => {
    expect(graphEditHistoryOf('')).toEqual([]);
    expect(graphEditHistoryOf('  ')).toEqual([]);
    const decoded = graphEditHistoryOf(JSON.stringify([step, { ...step, step: 9 }]));
    expect(decoded).toEqual([
      { step: 1, ...step },
      { step: 2, ...step },
    ]);
  });

  it('refuses malformed JSON, non-lists, oversized histories and bad step records', () => {
    expect(() => graphEditHistoryOf('{')).toThrow('graph edit history is not valid JSON');
    expect(() => graphEditHistoryOf('{}')).toThrow('graph edit history must be a JSON list');
    const many = Array.from({ length: MAX_GRAPH_HISTORY + 1 }, () => step);
    expect(() => graphEditHistoryOf(JSON.stringify(many))).toThrow(
      `holds more than ${String(MAX_GRAPH_HISTORY)} step(s)`,
    );
    expect(() => graphEditHistoryOf('[null]')).toThrow('step 1 is not an object');
    expect(() => graphEditHistoryOf('[[]]')).toThrow('step 1 is not an object');
    expect(() => graphEditHistoryOf('[{}]')).toThrow('step 1 has invalid sizes');
    expect(() => graphEditHistoryOf(JSON.stringify([{ ...step, before: -1 }]))).toThrow(
      'step 1 has invalid sizes',
    );
    expect(() => graphEditHistoryOf(JSON.stringify([{ ...step, after: 1.5 }]))).toThrow(
      'step 1 has invalid sizes',
    );
    expect(() => graphEditHistoryOf(JSON.stringify([{ ...step, removed: 'x' }]))).toThrow(
      'step 1 removed must be a list of triples',
    );
    expect(() =>
      graphEditHistoryOf(JSON.stringify([{ ...step, added: [{ subject: 1 }] }])),
    ).toThrow('step 1 added must be a list of triples');
    expect(() => graphEditHistoryOf(JSON.stringify([{ ...step, removed: [null] }]))).toThrow(
      'step 1 removed must be a list of triples',
    );
  });
});

describe('graph edit history', () => {
  const carrier = '<http://example.org/a> <http://example.org/p> "1" .\n';

  it('appends a step only when the edit changed the graph and numbers steps in order', () => {
    const first = graphEditTextOf(carrier, {
      removeRows: [],
      addTriples: ['<http://example.org/b> <http://example.org/p> "2" .'],
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.history).toEqual([
      {
        step: 1,
        before: 1,
        after: 2,
        removed: [],
        added: [
          { subject: 'http://example.org/b', predicate: 'http://example.org/p', object: '"2"' },
        ],
      },
    ]);
    const unchanged = graphEditTextOf(
      first.resultText,
      { removeRows: [], addTriples: [] },
      undefined,
      first.history,
    );
    expect(unchanged.ok).toBe(true);
    if (!unchanged.ok) return;
    expect(unchanged.history).toEqual(first.history);
    const second = graphEditTextOf(
      first.resultText,
      { removeRows: [1], addTriples: [] },
      undefined,
      first.history,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.history.map((entry) => entry.step)).toEqual([1, 2]);
    expect(second.history[1]?.before).toBe(2);
    expect(second.history[1]?.after).toBe(1);
    expect(second.history[1]?.removed.length).toBe(1);
    expect(metricValue(graphEditComponent(second), 'history steps')).toBe('2');
  });

  it('refuses a changed edit once the history is full and still accepts a no-op edit', () => {
    const prior: readonly GraphEditStep[] = Array.from(
      { length: MAX_GRAPH_HISTORY },
      (_, index) => ({
        step: index + 1,
        before: 1,
        after: 1,
        removed: [],
        added: [{ subject: 's', predicate: 'p', object: 'o' }],
      }),
    );
    const full = graphEditTextOf(
      carrier,
      { removeRows: [], addTriples: ['<http://example.org/b> <http://example.org/p> "2" .'] },
      undefined,
      prior,
    );
    expect(full.ok).toBe(false);
    if (full.ok) return;
    expect(full.refusals[0]?.reason).toBe('history-full');
    const noop = graphEditTextOf(carrier, { removeRows: [], addTriples: [] }, undefined, prior);
    expect(noop.ok).toBe(true);
    if (!noop.ok) return;
    expect(noop.history.length).toBe(MAX_GRAPH_HISTORY);
  });

  it('carries the history through readGraphEdit as well', async () => {
    const first = await readGraphEdit(
      { fileName: 'people.ttl', bytes: bytesOf(TURTLE) },
      { removeRows: [1], addTriples: [] },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await readGraphEdit(
      { fileName: 'people.ttl', bytes: bytesOf(TURTLE) },
      { removeRows: [], addTriples: ['<http://example.org/c> <http://example.org/name> "C" .'] },
      undefined,
      first.history,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.history.length).toBe(2);
    expect(second.history[0]?.removed.length).toBe(1);
    expect(second.history[1]?.added.length).toBe(1);
  });
});
