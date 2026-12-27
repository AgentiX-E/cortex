/**
 * The OBO Flat File 1.4 adapter: probing, header and stanza frames, tag parsing, quoted values,
 * comment stripping, spans and every named refusal.
 */
import { describe, expect, it } from 'vitest';

import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { oboAdapter } from '../adapters/structured/obo.js';

function entry() {
  if (oboAdapter.detector === undefined || oboAdapter.decoder === undefined) {
    throw new Error('obo adapter fixture is incomplete');
  }
  return { detector: oboAdapter.detector, decoder: oboAdapter.decoder };
}

const { detector, decoder } = entry();
const utf8 = new TextEncoder();

function blobOf(text: string, fileName?: string): SourceBlob {
  return {
    ref: { uri: fileName ?? 'ontology.obo', tenant: 'T', workspace: 'W' },
    bytes: utf8.encode(text),
  };
}

function decode(text: string): DecodeOutcome {
  return decoder.decode(blobOf(text), { sourceHash: 'h', graph: 'g' });
}

function sliceCp(text: string, start: number, end: number): string {
  return [...text].slice(start, end).join('');
}

const SAMPLE = [
  'format-version: 1.4',
  'data-version: 2026-12-27',
  'ontology: go',
  '',
  '[Term]',
  'id: GO:0000001',
  'name: mitochondrion inheritance',
  'namespace: biological_process',
  'def: "The distribution of \\"mitochondria\\" and a ! mark." [GOC:mah]',
  'synonym: "mitochondrial inheritance" EXACT []',
  'synonym: "mito inheritance" RELATED []',
  'is_a: GO:0048308 ! organelle inheritance',
  'relationship: part_of GO:0007005 ! mitochondrion',
  'is_obsolete: false',
  'alt_id: GO:0000001',
  'xref: PMID:1',
  '',
  '[Typedef]',
  'id: part_of',
  'name: part of',
  'is_obsolete: true',
  '',
  '[Instance]',
  'id: INST:1',
  '',
].join('\n');

describe('obo probe', () => {
  it('accepts a hint, an extension and OBO-looking content', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(utf8.encode(SAMPLE), { formatHint: 'obo' })).toMatchObject({
      ok: true,
      formatId: 'obo',
      confidence: 0.95,
    });
    expect(detector.probe(utf8.encode(SAMPLE), { fileName: 'go.obo' })).toMatchObject({
      ok: true,
      formatId: 'obo',
      confidence: 0.95,
    });
    for (const head of [
      'format-version: 1.4\n',
      'data-version: x\n',
      'ontology: go\n',
      '[Term]\nid: X\n',
      '! comment\n',
    ]) {
      expect(detector.probe(utf8.encode(head), {})).toMatchObject({
        ok: true,
        formatId: 'obo',
        confidence: 0.85,
      });
    }
  });

  it('refuses unrelated content', () => {
    expect(detector.probe(utf8.encode('a,b,c\n1,2,3\n'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });
});

describe('obo decode', () => {
  it('decodes the header and every stanza kind with labels, cells and spans', () => {
    const outcome = decode(SAMPLE);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'header',
      'term-GO:0000001',
      'typedef-part_of',
      'instance-INST:1',
    ]);
    const header = outcome.chunks[0];
    expect(header?.kind).toBe('block');
    expect(header?.labels).toEqual({
      ontology: 'go',
      formatVersion: '1.4',
      dataVersion: '2026-12-27',
    });
    expect(header?.text).toBe('format-version: 1.4\ndata-version: 2026-12-27\nontology: go');
    const term = outcome.chunks[1];
    expect(term?.kind).toBe('symbol');
    expect(term?.labels).toEqual({
      role: 'term',
      id: 'GO:0000001',
      name: 'mitochondrion inheritance',
      namespace: 'biological_process',
      definition: 'The distribution of "mitochondria" and a ! mark.',
      synonyms: 'mitochondrial inheritance ; mito inheritance',
      isA: 'GO:0048308',
      relationships: 'part_of GO:0007005',
    });
    expect(term?.cells?.['synonym']).toBe(
      '"mitochondrial inheritance" EXACT [] ; "mito inheritance" RELATED []',
    );
    expect(term?.cells?.['def']).toBe(
      '"The distribution of \\"mitochondria\\" and a ! mark." [GOC:mah]',
    );
    expect(term?.cells?.['is_a']).toBe('GO:0048308');
    expect(term?.cells?.['is_obsolete']).toBe('false');
    expect(outcome.chunks[2]?.labels).toEqual({
      role: 'typedef',
      id: 'part_of',
      name: 'part of',
      obsolete: 'true',
    });
    expect(outcome.chunks[3]?.labels).toEqual({ role: 'instance', id: 'INST:1' });
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(sliceCp(SAMPLE, chunk.span.start, chunk.span.end));
    }
  });

  it('handles adjacent stanzas, missing blank lines and a header without known tags', () => {
    const text =
      'default-namespace: x\n\n[Term]\nid: A\nis_a: B\n[Term]\nid: B\nname: bee\nrelationship: part_of C\n';
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['header', 'term-A', 'term-B']);
    expect(outcome.chunks[0]?.labels).toEqual({});
    expect(outcome.chunks[1]?.labels).toEqual({ role: 'term', id: 'A', isA: 'B' });
    expect(outcome.chunks[2]?.labels).toEqual({
      role: 'term',
      id: 'B',
      name: 'bee',
      relationships: 'part_of C',
    });
  });

  it('unescapes backslashes inside quoted values', () => {
    const outcome = decode('[Term]\nid: A\ndef: "a\\\\b" []\n');
    expect(outcome.chunks[0]?.labels?.['definition']).toBe('a\\b');
  });

  it('refuses malformed lines and stanzas without hiding the good ones', () => {
    const text = [
      '[Term]',
      'id: A',
      'this line has no colon',
      ': empty tag',
      'bad tag: value',
      'name:',
      '',
      '[Foo]',
      'id: F',
      '',
      '[Term]',
      'name: missing id',
      '',
      '[Term]',
      'id: B',
      'def: not quoted',
      '',
      '[Term]',
      'id: B',
      '',
      '[Term]',
      'id: C',
      'relationship: onlytype',
      '',
    ].join('\n');
    const outcome = decode(text);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['term-A', 'term-B']);
    expect(outcome.refusals.map((refusal) => refusal.reason)).toEqual(
      Array.from({ length: outcome.refusals.length }, () => 'decode-failed'),
    );
    const details = outcome.refusals.map((refusal) => refusal.detail);
    expect(details).toContain('obo: expected "tag: value" at line 3');
    expect(details).toContain('obo: "" is not a tag name at line 4');
    expect(details).toContain('obo: "bad tag" is not a tag name at line 5');
    expect(details).toContain('obo: tag "name" has no value at line 6');
    expect(details).toContain('obo: unsupported stanza "[Foo]" at line 8');
    expect(details).toContain('obo: stanza has no id at line 11');
    expect(details).toContain('obo: the value of "def" is not a quoted string at line 16');
    expect(details).toContain(
      'obo: "relationship" needs a type and a target at line 23: "onlytype"',
    );
  });

  it('refuses duplicate ids, unquoted synonyms and unterminated quotes', () => {
    expect(decode('[Term\nid: A\n').refusals[0]?.detail).toBe(
      'obo: unsupported stanza "[Term" at line 1',
    );
    expect(decode('[Term]\nid: B\n\n[Term]\nid: B\n').refusals[0]?.detail).toBe(
      'obo: duplicate id "B" at line 4 (first at line 1)',
    );
    expect(decode('[Term]\nid: A\nsynonym: plain\n').refusals[0]?.detail).toContain(
      'the value of "synonym" is not a quoted string at line 3',
    );
    expect(decode('[Term]\nid: A\ndef: "abc\\\n').refusals[0]?.detail).toContain(
      'the value of "def" has an unterminated quote at line 3',
    );
    expect(decode('[Term]\nid: A\nsynonym: "abc\n').refusals[0]?.detail).toContain(
      'the value of "synonym" has an unterminated quote at line 3',
    );
  });

  it('reports empty for blank and comment-only sources', () => {
    expect(decode('').refusals).toEqual([{ reason: 'empty', detail: 'obo source has no content' }]);
    expect(decode('! only a comment\n').refusals).toEqual([
      { reason: 'empty', detail: 'obo source has no stanzas' },
    ]);
  });
});
