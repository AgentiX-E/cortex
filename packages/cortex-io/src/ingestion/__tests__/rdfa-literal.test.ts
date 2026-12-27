/**
 * RDFa literal construction: text content, XML/HTML serialisation and HTML datetime inference.
 */
import { describe, expect, it } from 'vitest';
import { htmlLiteral, inferDatetimeDatatype, textContent, xmlLiteral } from '../rdfa/literal.js';
import { parseXml } from '../text/xml.js';

const XSD = 'http://www.w3.org/2001/XMLSchema#';

describe('rdfa text content', () => {
  it('concatenates every descendant text node in document order', () => {
    const root = parseXml('<p>a<b>x</b>c<i>y<i>z</i></i></p>');
    expect(textContent(root)).toBe('axcyz');
    expect(textContent(parseXml('<p/>'))).toBe('');
  });
});

describe('rdfa XML literal', () => {
  it('injects active declarations on every top-level element and sorts attributes', () => {
    const root = parseXml('<div><span z="1" a="2">x &amp; y</span><b>z</b></div>');
    const declarations = new Map([
      ['', 'http://www.w3.org/1999/xhtml'],
      ['dc', 'http://purl.org/dc/terms/'],
      ['empty', ''],
    ]);
    expect(xmlLiteral(root, declarations)).toBe(
      '<span a="2" xmlns="http://www.w3.org/1999/xhtml" xmlns:dc="http://purl.org/dc/terms/" z="1">x &amp; y</span>' +
        '<b xmlns="http://www.w3.org/1999/xhtml" xmlns:dc="http://purl.org/dc/terms/">z</b>',
    );
  });

  it('sorts ascending, descending and duplicate attribute names', () => {
    const root = parseXml('<p><a a="1" z="2"/><b z="1" a="2"/><c m="1" m="2"/></p>');
    expect(xmlLiteral(root, new Map())).toBe(
      '<a a="1" z="2"></a><b a="2" z="1"></b><c m="1" m="2"></c>',
    );
  });

  it('keeps a declaration already present and escapes text and attributes', () => {
    const root = parseXml(
      '<p><em title="a&quot;b&lt;c" xmlns="local"><b>t</b></em>plain &lt;text&gt;</p>',
    );
    const out = xmlLiteral(root, new Map([['', 'outer']]));
    expect(out).toBe('<em title="a&quot;b&lt;c" xmlns="local"><b>t</b></em>plain &lt;text&gt;');
    const nested = parseXml('<p><em><b c="&quot;">x</b></em></p>');
    expect(xmlLiteral(nested, new Map())).toBe('<em><b c="&quot;">x</b></em>');
  });

  it('serialises nested elements without repeating declarations', () => {
    const root = parseXml('<p><a><i>t</i></a></p>');
    expect(xmlLiteral(root, new Map([['', 'ns']]))).toBe('<a xmlns="ns"><i>t</i></a>');
  });
});

describe('rdfa HTML literal', () => {
  it('serialises tags in source order without namespace injection', () => {
    const root = parseXml('<div><span z="1" a="2">a &amp; b</span><br/></div>');
    expect(htmlLiteral(root)).toBe('<span z="1" a="2">a &amp; b</span><br></br>');
    expect(htmlLiteral(parseXml('<div>t &lt;x&gt;</div>'))).toBe('t &lt;x&gt;');
  });
});

describe('rdfa datetime datatype inference', () => {
  it('recognises each XSD lexical form in the documented order', () => {
    expect(inferDatetimeDatatype('P2011Y06M28DT00H00M00S')).toBe(`${XSD}duration`);
    expect(inferDatetimeDatatype('-P1D')).toBe(`${XSD}duration`);
    expect(inferDatetimeDatatype('2012-03-18T00:00:00Z')).toBe(`${XSD}dateTime`);
    expect(inferDatetimeDatatype('2012-03-18T00:00:00.5-08:00')).toBe(`${XSD}dateTime`);
    expect(inferDatetimeDatatype('2012-03-18')).toBe(`${XSD}date`);
    expect(inferDatetimeDatatype('2012-03-18Z')).toBe(`${XSD}date`);
    expect(inferDatetimeDatatype('00:00:00+00:00')).toBe(`${XSD}time`);
    expect(inferDatetimeDatatype('12:34:56')).toBe(`${XSD}time`);
    expect(inferDatetimeDatatype('2012-03')).toBe(`${XSD}gYearMonth`);
    expect(inferDatetimeDatatype('2012')).toBe(`${XSD}gYear`);
    expect(inferDatetimeDatatype('12000')).toBe(`${XSD}gYear`);
  });

  it('rejects bare durations and non-datetime text', () => {
    expect(inferDatetimeDatatype('P')).toBeUndefined();
    expect(inferDatetimeDatatype('PT')).toBeUndefined();
    expect(inferDatetimeDatatype('-P')).toBeUndefined();
    expect(inferDatetimeDatatype('D-Day')).toBeUndefined();
    expect(inferDatetimeDatatype(' 2012-03-18Z')).toBeUndefined();
    expect(inferDatetimeDatatype('')).toBeUndefined();
    expect(inferDatetimeDatatype('2012-3-18')).toBeUndefined();
  });
});
