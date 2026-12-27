/**
 * The RDFa 1.1 adapter: probing, host-language detection, anchored triple chunks and refusals.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { detectHost, rdfaAdapter } from '../adapters/structured/rdfa.js';
import { parseXml } from '../text/xml.js';

function entry() {
  if (rdfaAdapter.detector === undefined || rdfaAdapter.decoder === undefined) {
    throw new Error('rdfa adapter fixture is incomplete');
  }
  return { detector: rdfaAdapter.detector, decoder: rdfaAdapter.decoder };
}

const { detector, decoder } = entry();
const utf8 = new TextEncoder();
const URI = 'http://example.org/doc.html';

function blobOf(text: string, uri = URI): SourceBlob {
  return { ref: { uri, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) };
}

function decode(text: string, uri = URI): DecodeOutcome {
  return decoder.decode(blobOf(text, uri), { sourceHash: 'h', graph: 'g' });
}

describe('rdfa probe', () => {
  it('accepts hints, extensions and RDFa-looking content, and refuses the rest', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(utf8.encode('x'), { formatHint: 'RDFA' })).toMatchObject({
      ok: true,
      formatId: 'rdfa',
      confidence: 0.95,
    });
    expect(detector.probe(utf8.encode('x'), { fileName: 'a.xhtml' })).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode('x'), { uri: 'a.svg' })).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode('<p about="x">t</p>'), {})).toMatchObject({
      ok: true,
      formatId: 'rdfa',
      confidence: 0.9,
    });
    expect(detector.probe(utf8.encode('<p property="dc:title">t</p>'), {})).toMatchObject({
      ok: true,
    });
    expect(detector.probe(utf8.encode('<p>plain</p>'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(utf8.encode('about="x"'), {})).toMatchObject({ ok: false });
  });
});

describe('rdfa host detection', () => {
  const root = (markup: string) => parseXml(markup);

  it('reads xhtml extensions and the DOCTYPE or version for XHTML 1', () => {
    expect(
      detectHost(
        '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML+RDFa 1.1//EN">',
        root('<html/>'),
        'a.xhtml',
      ),
    ).toBe('xhtml1');
    expect(
      detectHost(
        '<html xmlns="http://www.w3.org/1999/xhtml" version="XHTML+RDFa 1.1">',
        root('<html version="XHTML+RDFa 1.1"/>'),
        'a.xht',
      ),
    ).toBe('xhtml1');
    expect(detectHost('<html/>', root('<html/>'), 'a.xhtml?v=1#frag')).toBe('xhtml5');
  });

  it('scans doctype declarations linearly and ignores non-RDFa or unclosed ones', () => {
    expect(detectHost('<!DOCTYPE html><html/>', root('<html/>'), 'a.xhtml')).toBe('xhtml5');
    expect(
      detectHost(
        '<!doctype html>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML+RDFa 1.1//EN">',
        root('<html/>'),
        'a.xhtml',
      ),
    ).toBe('xhtml1');
    expect(detectHost('<!DOCTYPE html PUBLIC "XHTML+RDFa 1.1"', root('<html/>'), 'a.xhtml')).toBe(
      'xhtml1',
    );
    expect(detectHost('<!DOCTYPE html', root('<html/>'), 'a.xhtml')).toBe('xhtml5');
  });

  it('reads svg and xml extensions and html4 or html5 from the doctype', () => {
    expect(detectHost('<svg/>', root('<svg/>'), 'a.svg')).toBe('svg');
    expect(detectHost('<root/>', root('<root/>'), 'a.xml')).toBe('xml');
    expect(
      detectHost(
        '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN">',
        root('<html/>'),
        'dir/a.html',
      ),
    ).toBe('html4');
    expect(detectHost('<html>', root('<html/>'), 'a.htm')).toBe('html5');
  });

  it('falls back to the root element when the extension is missing or unknown', () => {
    expect(
      detectHost(
        '<html xmlns="http://www.w3.org/1999/xhtml">',
        root('<html xmlns="http://www.w3.org/1999/xhtml"/>'),
        'doc',
      ),
    ).toBe('xhtml5');
    expect(
      detectHost(
        '<html xmlns="http://www.w3.org/1999/xhtml" version="XHTML+RDFa 1.1">',
        root('<html xmlns="http://www.w3.org/1999/xhtml" version="XHTML+RDFa 1.1"/>'),
        'doc',
      ),
    ).toBe('xhtml1');
    expect(detectHost('<html>', root('<html/>'), 'doc')).toBe('html5');
    expect(detectHost('<svg/>', root('<svg/>'), 'doc')).toBe('svg');
    expect(detectHost('<root/>', root('<root/>'), 'dir.doc')).toBe('xml');
  });
});

describe('rdfa decode', () => {
  it('refuses blank input, malformed XML and documents without triples', () => {
    expect(decode('  ')).toMatchObject({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'rdfa source has no content' }],
    });
    const malformed = decode('<p about="x">');
    expect(malformed.chunks).toEqual([]);
    expect(malformed.refusals[0]?.reason).toBe('decode-failed');
    expect(malformed.refusals[0]?.detail.startsWith('rdfa: ')).toBe(true);
    expect(decode('<p>plain</p>')).toMatchObject({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'rdfa source has no triples' }],
    });
  });

  it('emits one symbol chunk per triple with labels and an anchored slice', () => {
    const markup =
      '<div xmlns:dc="http://purl.org/dc/terms/" about="http://example.org/x">' +
      '<span property="dc:title" xml:lang="en">Caf\u00e9</span>' +
      '<span property="dc:date" datatype="http://www.w3.org/2001/XMLSchema#date">2012-01-02</span>' +
      '</div>';
    const outcome = decode(markup);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['triple-1', 'triple-2']);
    const [first, second] = outcome.chunks;
    expect(first?.kind).toBe('symbol');
    expect(first?.labels).toEqual({
      subject: 'http://example.org/x',
      predicate: 'http://purl.org/dc/terms/title',
      object: 'Caf\u00e9',
      objectKind: 'literal',
      objectLanguage: 'en',
    });
    expect(second?.labels).toMatchObject({
      objectKind: 'literal',
      objectDatatype: 'http://www.w3.org/2001/XMLSchema#date',
    });
    expect(first?.text.startsWith('<span')).toBe(true);
    expect(first?.span.end).toBeGreaterThan(first?.span.start ?? 0);
  });

  it('counts code points for chunk spans around astral characters', () => {
    const markup =
      '<div xmlns:ex="http://example.org/" about="http://example.org/s">\u{1F600}<span property="ex:p">v</span></div>';
    const outcome = decode(markup);
    expect(outcome.refusals).toEqual([]);
    const chunk = outcome.chunks[0];
    const text = new TextDecoder().decode(blobOf(markup).bytes);
    const points = [...text];
    expect(chunk?.text).toBe(points.slice(chunk?.span.start, chunk?.span.end).join(''));
  });

  it('works without an absolute document IRI and skips relative references', () => {
    const relativeRoot = decode(
      '<div property="ex:p" xmlns:ex="http://example.org/">v</div>',
      'not-a-uri',
    );
    expect(relativeRoot.chunks).toEqual([]);
    expect(relativeRoot.refusals).toEqual([
      { reason: 'empty', detail: 'rdfa source has no triples' },
    ]);
    const absoluteAbout = decode(
      '<div about="http://example.org/s" property="ex:p" xmlns:ex="http://example.org/">v</div>',
      'not-a-uri',
    );
    expect(absoluteAbout.chunks[0]?.labels).toEqual({
      subject: 'http://example.org/s',
      predicate: 'http://example.org/p',
      object: 'v',
      objectKind: 'literal',
    });
    expect(
      decode(
        '<div about="relative" property="ex:p" xmlns:ex="http://example.org/">v</div>',
        'not-a-uri',
      ).refusals[0]?.reason,
    ).toBe('empty');
  });
});
