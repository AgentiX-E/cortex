/**
 * The RDF 1.2 workbench reading: an upload through the production ingestion path, the triple terms
 * and directional literals it carries, the minimum version and the six exports.
 */
import { describe, expect, it } from 'vitest';

import { rdf12ReadingOf } from '../rdf12.js';
import type { Rdf12Accepted } from '../rdf12.js';

const utf8 = new TextEncoder();

const TTL_12 = [
  '@version "1.2" .',
  '@prefix ex: <http://example.org/> .',
  'ex:s ex:claims <<( ex:a ex:p "chat"@en--ltr )>> .',
  'ex:s ex:note "bonjour"@fr--rtl .',
  '',
].join('\n');

function accepted(reading: Awaited<ReturnType<typeof rdf12ReadingOf>>): Rdf12Accepted {
  if (!reading.ok) throw new Error('expected an accepted reading');
  return reading;
}

describe('rdf12ReadingOf', () => {
  it('reads triple terms, directional strings, the version and six exports from a 1.2 Turtle', async () => {
    const reading = accepted(await rdf12ReadingOf('sample.ttl', utf8.encode(TTL_12)));
    expect(reading.formatId).toBe('turtle');
    expect(reading.statements).toBe(2);
    expect(reading.version).toBe('1.2');
    expect(reading.tripleTerms).toEqual([
      '<<( <http://example.org/a> <http://example.org/p> "chat"@en--ltr )>>',
    ]);
    expect(reading.directionals).toEqual(['"bonjour"@fr--rtl', '"chat"@en--ltr']);
    expect(reading.tripleOccurrences).toBe(1);
    expect(reading.directionalOccurrences).toBe(2);
    expect(reading.exports.map((row) => row.id)).toEqual([
      'turtle',
      'trig',
      'ntriples',
      'nquads',
      'canonical-ntriples',
      'canonical-nquads',
    ]);
    const byId = new Map(reading.exports.map((row) => [row.id, row]));
    expect(byId.get('turtle')?.text).toContain('@version "1.2" .');
    expect(byId.get('turtle')?.text).toContain(
      '<<( <http://example.org/a> <http://example.org/p> "chat"@en--ltr )>>',
    );
    expect(byId.get('ntriples')?.text).toContain('VERSION "1.2"');
    expect(byId.get('canonical-ntriples')?.variant).toBe('canonical');
    expect(byId.get('canonical-ntriples')?.text).not.toContain('VERSION');
    expect(byId.get('canonical-ntriples')?.text).toContain('"chat"@en--ltr');
    expect(byId.get('canonical-nquads')?.text).not.toContain('VERSION');
  });

  it('diffs the standard and canonical spellings line by line', async () => {
    const reading = accepted(
      await rdf12ReadingOf(
        'diff.ttl',
        utf8.encode(
          [
            '@version "1.2" .',
            '@prefix ex: <http://example.org/> .',
            'ex:s ex:claims <<( ex:a ex:p "chat"@en--ltr )>> .',
            'ex:s ex:note "same" .',
            'ex:s ex:note "same" .',
            '',
          ].join('\n'),
        ),
      ),
    );
    expect(reading.diffs.map((diff) => diff.format)).toEqual(['ntriples', 'nquads']);
    const [ntriples, nquads] = reading.diffs;
    // The standard spelling carries the VERSION line; the canonical spelling keeps the
    // duplicate statement the standard form collapses.
    expect(ntriples?.onlyStandard.sample).toContain('VERSION "1.2"');
    expect(ntriples?.onlyCanonical.sample).toEqual([
      '<http://example.org/s> <http://example.org/note> "same" .',
    ]);
    expect(ntriples?.onlyCanonical.count).toBe(1);
    expect(ntriples?.sharedLines).toBe(2);
    expect(ntriples?.standardLines).toBe(3);
    expect(ntriples?.canonicalLines).toBe(3);
    // A graph with only the default graph has the same line counts in both pairings.
    expect(nquads?.standardLines).toBe(ntriples?.standardLines);
    expect(nquads?.canonicalLines).toBe(ntriples?.canonicalLines);
  });

  it('caps each diff side at five sample lines while keeping the full count', async () => {
    const lines = ['@prefix ex: <http://example.org/> .'];
    const tags = ['AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG'];
    tags.forEach((tag, index) => {
      lines.push(`ex:s ex:p${String(index)} "v${String(index)}"@${tag} .`);
    });
    lines.push('');
    const reading = accepted(await rdf12ReadingOf('wide.ttl', utf8.encode(lines.join('\n'))));
    const ntriples = reading.diffs[0];
    // Upper-case language tags are spelled as written by the standard form and lower-cased by
    // the canonical form, so every one of the seven lines differs in both directions.
    expect(ntriples?.onlyStandard.count).toBe(7);
    expect(ntriples?.onlyStandard.sample).toHaveLength(5);
    expect(ntriples?.onlyCanonical.count).toBe(7);
    expect(ntriples?.onlyCanonical.sample).toHaveLength(5);
    expect(ntriples?.sharedLines).toBe(0);
  });

  it('reports zero diffs for a plain RDF 1.1 graph the two spellings agree on', async () => {
    const reading = accepted(
      await rdf12ReadingOf('plain.ttl', utf8.encode('<http://x/s> <http://x/p> "c" .\n')),
    );
    for (const diff of reading.diffs) {
      expect(diff.onlyStandard).toEqual({ count: 0, sample: [] });
      expect(diff.onlyCanonical).toEqual({ count: 0, sample: [] });
      expect(diff.sharedLines).toBe(1);
    }
  });

  it('reports an RDF 1.1 graph with no RDF 1.2 terms and exports it without a version', async () => {
    const reading = accepted(
      await rdf12ReadingOf(
        'plain.ttl',
        utf8.encode('@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n'),
      ),
    );
    expect(reading.version).toBeUndefined();
    expect(reading.tripleTerms).toEqual([]);
    expect(reading.directionals).toEqual([]);
    expect(reading.tripleOccurrences).toBe(0);
    expect(reading.directionalOccurrences).toBe(0);
    const byId = new Map(reading.exports.map((row) => [row.id, row]));
    expect(byId.get('ntriples')?.text).toBe(
      '<http://example.org/a> <http://example.org/b> "c" .\n',
    );
    expect(byId.get('canonical-ntriples')?.text).toBe(
      '<http://example.org/a> <http://example.org/b> "c" .\n',
    );
  });

  it('counts nested triple terms and statements across named graphs', async () => {
    const nq =
      '<http://x/s> <http://x/p> <<( <http://x/a> <http://x/q> <<( <http://x/b> <http://x/r> "o" )>> )>> <http://x/g> .\n';
    const reading = accepted(await rdf12ReadingOf('nested.nq', utf8.encode(nq)));
    expect(reading.formatId).toBe('nquads');
    expect(reading.statements).toBe(1);
    expect(reading.version).toBe('1.2');
    expect(reading.tripleOccurrences).toBe(2);
    expect(reading.tripleTerms).toEqual([
      '<<( <http://x/a> <http://x/q> <<( <http://x/b> <http://x/r> "o" )>> )>>',
      '<<( <http://x/b> <http://x/r> "o" )>>',
    ]);
    expect(reading.directionals).toEqual([]);
  });

  it('reports the directional-only version and counts repeated spellings once', async () => {
    const ttl = [
      '@version "1.2-basic" .',
      '@prefix ex: <http://example.org/> .',
      'ex:s ex:p "chat"@en--ltr .',
      'ex:s ex:q "chat"@en--ltr .',
      '',
    ].join('\n');
    const reading = accepted(await rdf12ReadingOf('directed.ttl', utf8.encode(ttl)));
    expect(reading.version).toBe('1.2-basic');
    expect(reading.directionalOccurrences).toBe(2);
    expect(reading.directionals).toEqual(['"chat"@en--ltr']);
    expect(reading.tripleOccurrences).toBe(0);
  });

  it('returns the upload refusals for an undecodable file and names a non-graph upload', async () => {
    const refused = await rdf12ReadingOf(
      'broken.ttl',
      utf8.encode('@prefix ex: <http://x/> .\nex:a ex:b <<( ex:a )>> .\n'),
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.refusals.length).toBeGreaterThan(0);
      expect(refused.refusals.every((row) => row.reason.length > 0 && row.detail.length > 0)).toBe(
        true,
      );
    }
    const table = await rdf12ReadingOf('rows.csv', utf8.encode('a,b\n1,2\n'));
    expect(table.ok).toBe(false);
    if (!table.ok) {
      expect(table.refusals).toHaveLength(1);
      expect(table.refusals[0]?.reason).toBe('not-graph');
      expect(table.refusals[0]?.detail).toContain('the RDF 1.2 workbench reads a graph');
    }
  });

  it('throws on a blank file name and on a non-Uint8Array body', async () => {
    await expect(rdf12ReadingOf('  ', utf8.encode('x'))).rejects.toThrow(
      'convertUpload needs a non-blank file name',
    );
    await expect(rdf12ReadingOf('a.ttl', 'not bytes' as unknown as Uint8Array)).rejects.toThrow(
      'convertUpload needs the file bytes as a Uint8Array',
    );
  });
});
