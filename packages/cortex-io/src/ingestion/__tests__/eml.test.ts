/**
 * The eml adapter: probing, header/body chunks, MIME multipart parts and named refusals.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { emlAdapter } from '../adapters/structured/eml.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.eml', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (emlAdapter.detector === undefined || emlAdapter.decoder === undefined) {
    throw new Error('eml adapter fixture is incomplete');
  }
  return { detector: emlAdapter.detector, decoder: emlAdapter.decoder };
}

describe('eml adapter probe', () => {
  it('recognises by hint, extension and a header block with at least two known fields', () => {
    const { detector } = entry();
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'EML' })).toMatchObject({
      ok: true,
      formatId: 'eml',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'note.EML' })).toMatchObject({ ok: true });
    expect(
      detector.probe(
        bytesOf('From: a@b\nSubject: folded\n  line\nX-Custom: 1\nDate: now\n\nbody'),
        {},
      ),
    ).toMatchObject({ ok: true, confidence: 0.78 });
    expect(detector.probe(bytesOf('From: a@b\n\nbody'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('From: a@b\nTo: c@d\ngarbage line\n\nbody'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf('\nFrom: a@b\nTo: c@d\n'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({ ok: false });
  });
});

describe('eml adapter decode', () => {
  const { decoder } = entry();

  it('emits the folded header block and one raw body chunk with exact spans', () => {
    const text =
      'From: Alice <alice@example.com>\n' +
      'To: Bob <bob@example.com>\n' +
      'Subject: Quarterly\n' +
      '  report\n' +
      'X-Note: one\n' +
      'X-Note: two\n' +
      '\n' +
      'Hello team,\n' +
      '\n' +
      'Line two.\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(2);
    const [headers, body] = outcome.chunks;
    expect(headers).toMatchObject({ id: 'headers', kind: 'block', labels: { role: 'headers' } });
    expect(headers?.text).toBe(
      'From: Alice <alice@example.com>\n' +
        'To: Bob <bob@example.com>\n' +
        'Subject: Quarterly\n' +
        '  report\n' +
        'X-Note: one\n' +
        'X-Note: two',
    );
    expect(body).toMatchObject({
      id: 'body-1',
      kind: 'block',
      labels: { role: 'body', contentType: 'text/plain' },
    });
    expect(body?.text).toBe('Hello team,\n\nLine two.');
    for (const chunk of outcome.chunks) {
      expect(sliceCodePoints(text, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
  });

  it('decodes a header-only message and an html body, and defaults a blank media type', () => {
    const headerOnly = decoder.decode(blobOf('From: a@b\nTo: c@d\nSubject: only headers\n'), ctx);
    expect(headerOnly.refusals).toEqual([]);
    expect(headerOnly.chunks.map((chunk) => chunk.id)).toEqual(['headers']);

    const html = decoder.decode(
      blobOf('From: a@b\nContent-Type: text/html; charset=utf-8\n\n<p>Hi</p>\n'),
      ctx,
    );
    expect(html.refusals).toEqual([]);
    expect(html.chunks[1]).toMatchObject({
      id: 'body-1',
      text: '<p>Hi</p>',
      labels: { role: 'body', contentType: 'text/html' },
    });

    const blankType = decoder.decode(
      blobOf('From: a@b\nContent-Type: ; charset=utf-8\n\nplain words\n'),
      ctx,
    );
    expect(blankType.refusals).toEqual([]);
    expect(blankType.chunks[1]?.labels).toEqual({ role: 'body', contentType: 'text/plain' });

    const blankBody = decoder.decode(blobOf('From: a@b\nTo: c@d\n\n\n'), ctx);
    expect(blankBody.refusals).toEqual([]);
    expect(blankBody.chunks.map((chunk) => chunk.id)).toEqual(['headers']);
  });

  it('accepts an identity transfer encoding and refuses quoted-printable and non-text media', () => {
    const identity = decoder.decode(
      blobOf('From: a@b\nContent-Transfer-Encoding: 8Bit\n\nraw words\n'),
      ctx,
    );
    expect(identity.refusals).toEqual([]);
    expect(identity.chunks[1]?.text).toBe('raw words');

    const encoded = decoder.decode(
      blobOf('From: a@b\nContent-Transfer-Encoding: quoted-printable\n\ncaf=C3=A9\n'),
      ctx,
    );
    expect(encoded.chunks.map((chunk) => chunk.id)).toEqual(['headers']);
    expect(encoded.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'message body: content-transfer-encoding quoted-printable is not decoded',
      },
    ]);

    const binary = decoder.decode(
      blobOf('From: a@b\nContent-Type: application/pdf\n\n%PDF-1.7\n'),
      ctx,
    );
    expect(binary.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'message body: content-type application/pdf is not decoded',
      },
    ]);
  });

  it('splits a multipart message on its boundary, decoding text parts and refusing others', () => {
    const text =
      'From: a@b\n' +
      'To: c@d\n' +
      'MIME-Version: 1.0\n' +
      'Content-Type: multipart/mixed; charset=utf-8; brokenparam; boundary="bnd"\n' +
      '\n' +
      'preamble ignored\n' +
      '--bnd\n' +
      'Content-Type: text/plain; charset=utf-8\n' +
      '\n' +
      'First part text.\n' +
      '\n' +
      '--bnd\n' +
      'Content-Type: text/plain\n' +
      '\n' +
      'Second part\n' +
      'on two lines.\n' +
      '--bnd\n' +
      'Content-Type: application/pdf; name="x.pdf"\n' +
      'Content-Transfer-Encoding: base64\n' +
      '\n' +
      'JVBERi0xLjQ=\n' +
      '--bnd\n' +
      'Content-Type: text/html\n' +
      '\n' +
      '<p>HTML part</p>\n' +
      '--bnd\n' +
      'Content-Type: text/plain\n' +
      '--bnd--\n' +
      'epilogue ignored\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'headers',
      'body-1',
      'body-2',
      'body-4',
    ]);
    expect(outcome.chunks[1]).toMatchObject({
      text: 'First part text.',
      labels: { role: 'body', contentType: 'text/plain', part: '1' },
    });
    expect(outcome.chunks[2]?.text).toBe('Second part\non two lines.');
    expect(outcome.chunks[3]).toMatchObject({
      text: '<p>HTML part</p>',
      labels: { role: 'body', contentType: 'text/html', part: '4' },
    });
    expect(outcome.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'part 3: content-transfer-encoding base64 is not decoded',
      },
    ]);
    for (const chunk of outcome.chunks) {
      expect(sliceCodePoints(text, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
  });

  it('reads an unquoted boundary and refuses a part with a malformed header block', () => {
    const text =
      'From: a@b\n' +
      'Content-Type: multipart/mixed; boundary=b\n' +
      '\n' +
      '--b\n' +
      'Bad line\n' +
      '\n' +
      'body\n' +
      '--b--\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['headers']);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'part 1: line 5: not a header field' },
    ]);
  });

  it('names malformed multipart structure and malformed top-level headers', () => {
    const cases: [string, string][] = [
      [
        'From: a@b\nContent-Type: multipart/mixed; charset=x\n\n--b\n\nx\n--b--\n',
        'multipart content-type has no boundary parameter',
      ],
      [
        'From: a@b\nContent-Type: multipart/mixed; boundary=""\n\n--b\n\nx\n--b--\n',
        'multipart content-type has no boundary parameter',
      ],
      [
        'From: a@b\nContent-Type: multipart/mixed; boundary=b\n\njust text\n',
        'multipart body has no --b opening boundary',
      ],
      [
        'From: a@b\nContent-Type: multipart/mixed; boundary=b\n\n--b--\n',
        'multipart body has no --b opening boundary',
      ],
      [
        'From: a@b\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/plain\n\nhi\n',
        'multipart body has no closing --b-- boundary',
      ],
      [
        '  folded\nFrom: a@b\nTo: c@d\n\nbody\n',
        'line 1: continuation line before any header field',
      ],
      ['From: a@b\nnot a header\n\nbody\n', 'line 2: not a header field'],
      ['\nFrom: a@b\n', 'eml message has no header fields'],
    ];
    for (const [text, detail] of cases) {
      const outcome = decoder.decode(blobOf(text), ctx);
      expect(outcome.refusals).toEqual([{ reason: 'decode-failed', detail }]);
    }
    expect(decoder.decode(blobOf('   \n'), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'eml source has no content' }],
    });
  });
});
