/**
 * Raw DEFLATE: real zlib streams for the three block types and hand-built streams for every
 * named refusal.
 */
import { describe, expect, it } from 'vitest';
import { constants, deflateRawSync } from 'node:zlib';

import { MAX_INFLATED_BYTES, inflateRaw } from '../archive/inflate.js';

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Emit bits in transmission order (LSB-first inside each byte). */
class BitWriter {
  private readonly out: number[] = [];
  private current = 0;
  private bits = 0;

  write(value: number, count: number): this {
    for (let index = 0; index < count; index += 1) {
      this.current |= ((value >> index) & 1) << this.bits;
      this.bits += 1;
      if (this.bits === 8) {
        this.out.push(this.current);
        this.current = 0;
        this.bits = 0;
      }
    }
    return this;
  }

  /** Bits in an explicit order, the first argument being the first bit transmitted. */
  writeBits(...values: number[]): this {
    for (const bit of values) this.write(bit, 1);
    return this;
  }

  finish(): Uint8Array {
    if (this.bits > 0) this.out.push(this.current);
    return Uint8Array.from(this.out);
  }
}

describe('inflateRaw', () => {
  it('round-trips stored, fixed-Huffman and dynamic-Huffman streams produced by zlib', () => {
    const small = bytesOf('hello, deflate');
    expect(inflateRaw(new Uint8Array(deflateRawSync(small, { level: 0 })))).toEqual({
      ok: true,
      bytes: small,
    });
    expect(
      inflateRaw(new Uint8Array(deflateRawSync(small, { strategy: constants.Z_FIXED }))),
    ).toEqual({ ok: true, bytes: small });
    const text = 'the quick brown fox jumps over the lazy dog. '.repeat(120);
    const big = bytesOf(`${text}ünïcode 😀`);
    const stream = new Uint8Array(deflateRawSync(big));
    const out = inflateRaw(stream);
    expect(out.ok).toBe(true);
    if (out.ok) expect(new TextDecoder().decode(out.bytes)).toBe(`${text}ünïcode 😀`);
  });

  it('reproduces overlapping length/distance copies', () => {
    const repeated = bytesOf('a'.repeat(1000) + 'ab'.repeat(400));
    const out = inflateRaw(
      new Uint8Array(deflateRawSync(repeated, { strategy: constants.Z_FIXED })),
    );
    expect(out).toEqual({ ok: true, bytes: repeated });
  });

  it('refuses an empty stream, a truncated block header and a truncated payload', () => {
    expect(inflateRaw(new Uint8Array())).toEqual({
      ok: false,
      detail: 'unexpected end of deflate stream',
    });
    expect(inflateRaw(Uint8Array.from([0b00000010]))).toEqual({
      ok: false,
      detail: 'unexpected end of deflate stream',
    });
    for (let cut = 1; cut < 8; cut += 1) {
      const stream = new Uint8Array(deflateRawSync(bytesOf('some payload for truncation'))).slice(
        0,
        cut,
      );
      const out = inflateRaw(stream);
      expect(out.ok).toBe(false);
    }
  });

  it('refuses block type 3', () => {
    expect(inflateRaw(Uint8Array.from([0b00000111]))).toEqual({
      ok: false,
      detail: 'invalid block type 3',
    });
  });

  it('refuses a stored block whose complement length does not match', () => {
    const bytes = new Uint8Array([0b00000001, 0x01, 0x00, 0x00, 0x00, 0x61]);
    expect(inflateRaw(bytes)).toEqual({ ok: false, detail: 'stored length check failed' });
  });

  it('decodes a stored block and refuses a stored payload that ends early', () => {
    const stored = new Uint8Array([0b00000001, 0x03, 0x00, 0xfc, 0xff, 0x61, 0x62, 0x63]);
    expect(inflateRaw(stored)).toEqual({ ok: true, bytes: bytesOf('abc') });
    expect(inflateRaw(stored.slice(0, 7))).toEqual({
      ok: false,
      detail: 'unexpected end of deflate stream',
    });
  });

  it('refuses an over-subscribed code-length tree and an invalid code in an incomplete tree', () => {
    // BFINAL=1, BTYPE=2 (dynamic), HLIT=0 (257), HDIST=0 (1), HCLEN=0 (4), four code lengths all 1.
    const over = new BitWriter()
      .write(1, 1)
      .write(2, 2)
      .write(0, 5)
      .write(0, 5)
      .write(0, 4)
      .write(1, 3)
      .write(1, 3)
      .write(1, 3)
      .write(1, 3)
      .finish();
    expect(inflateRaw(over)).toEqual({ ok: false, detail: 'over-subscribed Huffman code' });

    // The same header with only symbol 0 present (length 1), then a one bit that matches no code.
    const incomplete = new BitWriter()
      .write(1, 1)
      .write(2, 2)
      .write(0, 5)
      .write(0, 5)
      .write(0, 4)
      .write(0, 3)
      .write(0, 3)
      .write(0, 3)
      .write(1, 3)
      .write(0xffff, 16)
      .finish();
    expect(inflateRaw(incomplete)).toEqual({ ok: false, detail: 'invalid Huffman code' });
  });

  it('refuses too many literal, length or distance codes', () => {
    const tooManyLiterals = new BitWriter().write(1, 1).write(2, 2).write(31, 5).finish();
    expect(inflateRaw(tooManyLiterals)).toEqual({
      ok: false,
      detail: 'too many literal/length codes',
    });
    const tooManyDistances = new BitWriter()
      .write(1, 1)
      .write(2, 2)
      .write(0, 5)
      .write(30, 5)
      .finish();
    expect(inflateRaw(tooManyDistances)).toEqual({
      ok: false,
      detail: 'too many distance codes',
    });
  });

  it('refuses malformed dynamic code-length tables', () => {
    // Code-length tree: symbol 16 at length 1, symbols 17 and 18 at length 2.
    const header = (extra: BitWriter): BitWriter =>
      extra
        .write(1, 1)
        .write(2, 2)
        .write(0, 5)
        .write(0, 5)
        .write(0, 4)
        .write(1, 3)
        .write(2, 3)
        .write(2, 3)
        .write(0, 3);
    // Symbol 16 as the first symbol: no previous length to repeat.
    expect(inflateRaw(header(new BitWriter()).writeBits(0).finish())).toEqual({
      ok: false,
      detail: 'repeat code with no previous length',
    });
    // Symbol 18 twice: 138 + 138 zeros, more than 257 + 1 lengths.
    const overflow = header(new BitWriter())
      .writeBits(1, 1)
      .write(127, 7)
      .writeBits(1, 1)
      .write(127, 7)
      .finish();
    expect(inflateRaw(overflow)).toEqual({
      ok: false,
      detail: 'code lengths overflow the alphabet',
    });
  });

  it('refuses a dynamic block whose literal tree has no end-of-block code', () => {
    // Code-length tree: symbols 0 and 18 at length 1 (canonical: 0 -> bit 0, 18 -> bit 1).
    const writer = new BitWriter()
      .write(1, 1)
      .write(2, 2)
      .write(0, 5)
      .write(0, 5)
      .write(0, 4)
      .write(0, 3)
      .write(0, 3)
      .write(1, 3)
      .write(1, 3);
    // 258 zero lengths as 138 + 120: symbol 18 is code bit 1, 138 -> extra 127, 120 -> extra 109.
    writer.writeBits(1).write(127, 7).writeBits(1).write(109, 7);
    expect(inflateRaw(writer.finish())).toEqual({
      ok: false,
      detail: 'missing end-of-block code',
    });
  });

  it('refuses a fixed block naming length symbol 286', () => {
    // BFINAL=1, BTYPE=1 (fixed); symbol 286 is the eight-bit canonical code 11000110 (MSB first).
    const bytes = new BitWriter()
      .write(1, 1)
      .write(1, 2)
      .writeBits(1, 1, 0, 0, 0, 1, 1, 0)
      .finish();
    expect(inflateRaw(bytes)).toEqual({ ok: false, detail: 'invalid length code' });
  });

  it('refuses a fixed block naming distance symbol 30 and a distance before the output start', () => {
    // Symbol 257 (length 3) in the fixed literal tree is the seven-bit code 0000001.
    const withDistance30 = new BitWriter()
      .write(1, 1)
      .write(1, 2)
      .writeBits(0, 0, 0, 0, 0, 0, 1)
      .writeBits(1, 1, 1, 1, 0)
      .finish();
    expect(inflateRaw(withDistance30)).toEqual({ ok: false, detail: 'invalid distance code' });
    // Distance symbol 0 with no output yet.
    const beforeStart = new BitWriter()
      .write(1, 1)
      .write(1, 2)
      .writeBits(0, 0, 0, 0, 0, 0, 1)
      .writeBits(0, 0, 0, 0, 0)
      .finish();
    expect(inflateRaw(beforeStart)).toEqual({
      ok: false,
      detail: 'distance beyond start of output',
    });
  });

  it('stops at the declared output ceiling instead of inflating a bomb without bound', () => {
    const zeros = new Uint8Array(MAX_INFLATED_BYTES + 1);
    const stream = new Uint8Array(deflateRawSync(zeros));
    const out = inflateRaw(stream);
    expect(out).toEqual({
      ok: false,
      detail: `inflated output exceeds ${MAX_INFLATED_BYTES} bytes`,
    });
  });
});
