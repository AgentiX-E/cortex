/**
 * The multipart/form-data reader behind the studio's no-script forms: parts, headers, binary
 * payloads, quoted parameters, and every named refusal.
 */
import { describe, expect, it } from 'vitest';
import { parseMultipart } from '../node/multipart.js';

const enc = new TextEncoder();
const B = 'cortex-boundary';
const CT = `multipart/form-data; boundary=${B}`;

function textOf(value: string): Uint8Array {
  return enc.encode(value);
}

function part(headers: readonly string[], content: string): string {
  return `--${B}\r\n${headers.join('\r\n')}\r\n\r\n${content}\r\n`;
}

function closing(epilogue = '\r\n'): string {
  return `--${B}--${epilogue}`;
}

function multipart(...pieces: string[]): { ct: string; body: Uint8Array } {
  return { ct: CT, body: textOf(pieces.join('') + closing()) };
}

function refusalOf(contentType: string | undefined, body: Uint8Array): string {
  const reading = parseMultipart(contentType, body);
  expect(reading.ok).toBe(false);
  return reading.ok ? '' : reading.detail;
}

describe('parseMultipart', () => {
  it('reads one file part with its name, filename, content type and bytes', () => {
    const { ct, body } = multipart(
      part(
        [
          'Content-Disposition: form-data; name="file"; filename="data.ttl"',
          'Content-Type: text/turtle',
          'X-Note: ignored',
        ],
        '@prefix ex: <http://x/> .\nex:s ex:p "o" .\n',
      ),
    );
    const reading = parseMultipart(ct, body);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.parts).toHaveLength(1);
    expect(reading.parts[0]?.name).toBe('file');
    expect(reading.parts[0]?.fileName).toBe('data.ttl');
    expect(reading.parts[0]?.contentType).toBe('text/turtle');
    expect(new TextDecoder().decode(reading.parts[0]?.bytes)).toBe(
      '@prefix ex: <http://x/> .\nex:s ex:p "o" .\n',
    );
  });

  it('reads several parts and a bare text field without a file name or content type', () => {
    const { ct, body } = multipart(
      part(['Content-Disposition: form-data; name="file"; filename="a.csv"'], 'a,b\n1,2\n'),
      part(['Content-Disposition: form-data; name="format"'], 'csv'),
      part(['Content-Disposition: form-data; name="variant"; filename="x"'], 'full'),
    );
    const reading = parseMultipart(ct, body);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.parts.map((one) => [one.name, one.fileName, one.contentType])).toEqual([
      ['file', 'a.csv', undefined],
      ['format', undefined, undefined],
      ['variant', 'x', undefined],
    ]);
    expect(new TextDecoder().decode(reading.parts[1]?.bytes)).toBe('csv');
  });

  it('reads quoted boundaries, extra parameters and mixed-case headers', () => {
    const body = textOf(
      `--cortex-boundary\r\ncontent-disposition: form-data; name="file"; filename="a.txt"\r\n\r\nhi\r\n--cortex-boundary--\r\n`,
    );
    for (const ct of [
      'multipart/form-data; boundary="cortex-boundary"',
      'MULTIPART/FORM-DATA; charset=utf-8; BOUNDARY=cortex-boundary',
      'multipart/form-data; boundary=cortex-boundary; charset=utf-8',
    ]) {
      const reading = parseMultipart(ct, body);
      expect(reading.ok, ct).toBe(true);
      if (reading.ok) expect(reading.parts[0]?.fileName).toBe('a.txt');
    }
  });

  it('accepts a body with no parts and an epilogue of whitespace only', () => {
    const empty = parseMultipart(CT, textOf(`--${B}--`));
    expect(empty).toEqual({ ok: true, parts: [] });
    const spaced = parseMultipart(CT, textOf(`--${B}--\r\n`));
    expect(spaced).toEqual({ ok: true, parts: [] });
  });

  it('keeps binary payload bytes exactly, including NUL, CRLF and high bytes', () => {
    const binary = new Uint8Array([0x00, 0x0d, 0x0a, 0xff, 0x80, 0x41]);
    const prefix = textOf(
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="blob.bin"\r\n\r\n`,
    );
    const suffix = textOf(`\r\n--${B}--\r\n`);
    const body = new Uint8Array(prefix.length + binary.length + suffix.length);
    body.set(prefix, 0);
    body.set(binary, prefix.length);
    body.set(suffix, prefix.length + binary.length);
    const reading = parseMultipart(CT, body);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect([...(reading.parts[0]?.bytes ?? [])]).toEqual([...binary]);
  });

  it('unescapes quoted parameter values', () => {
    const { ct, body } = multipart(
      part(['Content-Disposition: form-data; name="we\\"ird"; filename="dir\\\\a\\"b.txt"'], 'x'),
    );
    const reading = parseMultipart(ct, body);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.parts[0]?.name).toBe('we"ird');
    expect(reading.parts[0]?.fileName).toBe('dir\\a"b.txt');
  });

  it('refuses a content type that is not multipart/form-data with a boundary', () => {
    const body = textOf(`--${B}--`);
    expect(refusalOf(undefined, body)).toBe('content type must be multipart/form-data');
    expect(refusalOf('', body)).toBe('content type must be multipart/form-data');
    expect(refusalOf('  ', body)).toBe('content type must be multipart/form-data');
    expect(refusalOf('application/json', body)).toBe(
      'content type is not multipart/form-data with a boundary',
    );
    expect(refusalOf('multipart/form-data', body)).toBe(
      'content type is not multipart/form-data with a boundary',
    );
    expect(refusalOf('multipart/form-data; charset=utf-8', body)).toBe(
      'content type is not multipart/form-data with a boundary',
    );
    expect(refusalOf(`multipart/form-data; boundary="${'a'.repeat(71)}"`, body)).toBe(
      'boundary is longer than 70 characters',
    );
  });

  it('refuses a body that does not open with the boundary and one without a closing boundary', () => {
    const good = textOf(part(['Content-Disposition: form-data; name="a"'], 'x') + closing());
    expect(refusalOf(CT, textOf(`preamble${new TextDecoder().decode(good)}`))).toBe(
      'body does not start with the boundary',
    );
    expect(refusalOf(CT, textOf(part(['Content-Disposition: form-data; name="a"'], 'x')))).toBe(
      'closing boundary is missing',
    );
    expect(refusalOf(CT, textOf(`--${B}--\r\nextra`))).toBe('content after the closing boundary');
    expect(refusalOf(CT, textOf(`--${B}--extra`))).toBe('content after the closing boundary');
  });

  it('refuses parts whose delimiters or headers are malformed', () => {
    const disposition = 'Content-Disposition: form-data; name="a"';
    expect(refusalOf(CT, textOf(`--${B}${disposition}\r\n\r\nx\r\n--${B}--\r\n`))).toBe(
      'a part is not preceded by CRLF',
    );
    expect(refusalOf(CT, textOf(`--${B}\r\n${disposition}\r\n\r\nx--${B}--\r\n`))).toBe(
      'a part is not followed by CRLF',
    );
    expect(refusalOf(CT, textOf(part(['no colon here'], 'x') + closing()))).toBe(
      'a part header is malformed',
    );
    expect(refusalOf(CT, textOf(part([''], 'x') + closing()))).toBe('a part header is malformed');
    expect(refusalOf(CT, textOf(`--${B}\r\njust text\r\n--${B}--\r\n`))).toBe(
      'a part has no header block',
    );
    expect(refusalOf(CT, textOf(part(['Content-Type: text/plain'], 'x') + closing()))).toBe(
      'a part has no content-disposition header',
    );
    expect(
      refusalOf(CT, textOf(part(['Content-Disposition: attachment; name="a"'], 'x') + closing())),
    ).toBe('a part content-disposition is not form-data');
    expect(
      refusalOf(
        CT,
        textOf(part(['Content-Disposition: form-data; filename="a"'], 'x') + closing()),
      ),
    ).toBe('a part has no form-data name');
    expect(
      refusalOf(CT, textOf(part(['Content-Disposition: form-data; name=""'], 'x') + closing())),
    ).toBe('a part has no form-data name');
  });
});
