/**
 * Raw DEFLATE decompression (RFC 1951), pure and dependency-free.
 *
 * ## Why this exists
 *
 * The formats the declared widening path names after PDF -- DOCX, XLSX, PPTX, ODF -- are ZIP
 * containers whose parts are DEFLATE streams. `cortex-ingestion` is pure: its decoders take bytes
 * and return chunks with no I/O and no Node builtins, so the platform's `zlib` is not available to
 * them and a host cannot be asked for an async decompressor without changing the SPI's synchronous
 * shape. A small inflater keeps that boundary intact and makes the decoder run identically in a
 * browser and in Node.
 *
 * ## What is guaranteed
 *
 * - Stored, fixed-Huffman and dynamic-Huffman blocks (BTYPE 0, 1, 2) decode; BTYPE 3 is refused.
 * - A Huffman tree that is over-subscribed is refused, and a bit pattern with no code in an
 *   incomplete tree is refused as an invalid code rather than read as zero.
 * - Stored blocks are checked against the one's-complement length field.
 * - Truncated input, a length code above 285, a distance code above 29 and a distance reaching
 *   before the output start are each refused with the reason named.
 * - Output is capped at {@link MAX_INFLATED_BYTES}; a decompression bomb stops there instead of
 *   exhausting memory. The cap is a named constant so a caller can see the bound.
 *
 * A malformed stream is a `{ ok: false, detail }` value, never an exception: the SPI's rule is
 * that a data problem is a value. `take` returning at most 16 bits at a time is bounded by the
 * longest Huffman code (15) and the stored-block header (16).
 */

/** The largest output one call may produce; a stream that asks for more is refused. */
export const MAX_INFLATED_BYTES = 16 * 1024 * 1024;

/** What one decompression produced: the bytes, or why the stream was refused. */
export type InflateOutcome =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly detail: string };

/** Internal refusal; caught once at the public boundary and turned into a value. */
class InflateFailure extends Error {}

const MAX_BITS = 15;

/** Base lengths for length symbols 257..285. */
const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
];

/** Extra bits for length symbols 257..285. */
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];

/** Base distances for distance symbols 0..29. */
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
];

/** Extra bits for distance symbols 0..29. */
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];

/** The order in which the code-length alphabet's lengths are stored in the stream. */
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** A canonical Huffman tree: code counts per bit length and symbols sorted by (length, value). */
type Huffman = {
  readonly counts: readonly number[];
  readonly symbols: readonly number[];
};

/** The output buffer: a doubling byte array with the declared ceiling enforced on growth. */
class Output {
  #buffer = new Uint8Array(1024);
  #length = 0;

  get length(): number {
    return this.#length;
  }

  push(byte: number): void {
    if (this.#length === this.#buffer.length) {
      const size = this.#length * 2;
      if (size > MAX_INFLATED_BYTES) {
        throw new InflateFailure(`inflated output exceeds ${MAX_INFLATED_BYTES} bytes`);
      }
      const next = new Uint8Array(size);
      next.set(this.#buffer);
      this.#buffer = next;
    }
    this.#buffer[this.#length] = byte;
    this.#length += 1;
  }

  /** One byte at an absolute index; used by length/distance copies that overlap themselves. */
  at(index: number): number {
    return this.#buffer[index] as number;
  }

  finish(): Uint8Array {
    return this.#buffer.slice(0, this.#length);
  }
}

/** The bit reader: least-significant bit first, refilling a byte at a time. */
class Reader {
  #position = 0;
  #buffer = 0;
  #bits = 0;

  constructor(private readonly data: Uint8Array) {}

  /** Read `count` bits (0..16) as an unsigned integer. */
  take(count: number): number {
    while (this.#bits < count) {
      if (this.#position >= this.data.length) {
        throw new InflateFailure('unexpected end of deflate stream');
      }
      this.#buffer |= (this.data[this.#position] as number) << this.#bits;
      this.#position += 1;
      this.#bits += 8;
    }
    const value = this.#buffer & ((1 << count) - 1);
    this.#buffer = this.#buffer >>> count;
    this.#bits -= count;
    return value;
  }

  /** Discard the rest of the current byte so the next read is byte-aligned. */
  align(): void {
    this.#buffer = 0;
    this.#bits = 0;
  }

  /** Read one whole byte; only valid after `align`. */
  byte(): number {
    if (this.#position >= this.data.length) {
      throw new InflateFailure('unexpected end of deflate stream');
    }
    const value = this.data[this.#position] as number;
    this.#position += 1;
    return value;
  }
}

/**
 * Build a canonical Huffman tree from code lengths.
 *
 * Over-subscription is refused; an incomplete tree is kept (a stream may declare a single
 * distance code with a one-bit code), and a bit pattern that matches no code is refused at decode.
 */
function construct(lengths: readonly number[]): Huffman {
  const counts = new Array<number>(MAX_BITS + 1).fill(0);
  for (const length of lengths) {
    if (length > 0) counts[length] = (counts[length] as number) + 1;
  }
  let left = 1;
  for (let length = 1; length <= MAX_BITS; length += 1) {
    left <<= 1;
    left -= counts[length] as number;
    if (left < 0) throw new InflateFailure('over-subscribed Huffman code');
  }
  const offsets = new Array<number>(MAX_BITS + 1).fill(0);
  let total = 0;
  for (let length = 1; length <= MAX_BITS; length += 1) {
    offsets[length] = total;
    total += counts[length] as number;
  }
  const symbols = new Array<number>(total).fill(0);
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol] as number;
    if (length > 0) {
      const index = offsets[length] as number;
      symbols[index] = symbol;
      offsets[length] = index + 1;
    }
  }
  return { counts, symbols };
}

/** Decode one symbol by walking bit lengths; throws when no code matches. */
function decode(reader: Reader, tree: Huffman): number {
  let code = 0;
  let first = 0;
  let index = 0;
  for (let length = 1; length <= MAX_BITS; length += 1) {
    code |= reader.take(1);
    const count = tree.counts[length] as number;
    if (code - count < first) {
      return tree.symbols[index + (code - first)] as number;
    }
    index += count;
    first += count;
    first <<= 1;
    code <<= 1;
  }
  throw new InflateFailure('invalid Huffman code');
}

function fixedLiteralTree(): Huffman {
  const lengths: number[] = [];
  for (let symbol = 0; symbol < 144; symbol += 1) lengths.push(8);
  for (let symbol = 144; symbol < 256; symbol += 1) lengths.push(9);
  for (let symbol = 256; symbol < 280; symbol += 1) lengths.push(7);
  for (let symbol = 280; symbol < 288; symbol += 1) lengths.push(8);
  return construct(lengths);
}

const FIXED_LITERAL = fixedLiteralTree();
const FIXED_DISTANCE = construct(new Array<number>(32).fill(5));

function dynamicTrees(reader: Reader): { literal: Huffman; distance: Huffman } {
  const literalCount = reader.take(5) + 257;
  if (literalCount > 286) throw new InflateFailure('too many literal/length codes');
  const distanceCount = reader.take(5) + 1;
  if (distanceCount > 30) throw new InflateFailure('too many distance codes');
  const codeLengthCount = reader.take(4) + 4;
  const codeLengths = new Array<number>(19).fill(0);
  for (let index = 0; index < codeLengthCount; index += 1) {
    codeLengths[CODE_LENGTH_ORDER[index] as number] = reader.take(3);
  }
  const codeTree = construct(codeLengths);
  const lengths: number[] = [];
  const total = literalCount + distanceCount;
  while (lengths.length < total) {
    const symbol = decode(reader, codeTree);
    if (symbol < 16) {
      lengths.push(symbol);
      continue;
    }
    let value: number;
    let repeat: number;
    if (symbol === 16) {
      if (lengths.length === 0) {
        throw new InflateFailure('repeat code with no previous length');
      }
      value = lengths[lengths.length - 1] as number;
      repeat = reader.take(2) + 3;
    } else if (symbol === 17) {
      value = 0;
      repeat = reader.take(3) + 3;
    } else {
      value = 0;
      repeat = reader.take(7) + 11;
    }
    if (lengths.length + repeat > total) {
      throw new InflateFailure('code lengths overflow the alphabet');
    }
    for (let index = 0; index < repeat; index += 1) lengths.push(value);
  }
  const literal = lengths.slice(0, literalCount);
  if (literal[256] === 0) throw new InflateFailure('missing end-of-block code');
  return { literal: construct(literal), distance: construct(lengths.slice(literalCount)) };
}

function storedBlock(reader: Reader, out: Output): void {
  reader.align();
  const length = reader.take(16);
  const complement = reader.take(16);
  if ((length ^ 0xffff) !== complement) throw new InflateFailure('stored length check failed');
  for (let index = 0; index < length; index += 1) out.push(reader.byte());
}

function huffmanBlock(reader: Reader, out: Output, literal: Huffman, distance: Huffman): void {
  for (;;) {
    const symbol = decode(reader, literal);
    if (symbol < 256) {
      out.push(symbol);
      continue;
    }
    if (symbol === 256) return;
    if (symbol > 285) throw new InflateFailure('invalid length code');
    const lengthIndex = symbol - 257;
    const length =
      (LENGTH_BASE[lengthIndex] as number) + reader.take(LENGTH_EXTRA[lengthIndex] as number);
    const distanceSymbol = decode(reader, distance);
    if (distanceSymbol > 29) throw new InflateFailure('invalid distance code');
    const back =
      (DIST_BASE[distanceSymbol] as number) + reader.take(DIST_EXTRA[distanceSymbol] as number);
    if (back > out.length) throw new InflateFailure('distance beyond start of output');
    for (let index = 0; index < length; index += 1) {
      out.push(out.at(out.length - back));
    }
  }
}

function blocks(reader: Reader): Output {
  const out = new Output();
  let last = 0;
  do {
    last = reader.take(1);
    const type = reader.take(2);
    if (type === 0) storedBlock(reader, out);
    else if (type === 1) huffmanBlock(reader, out, FIXED_LITERAL, FIXED_DISTANCE);
    else if (type === 2) {
      const trees = dynamicTrees(reader);
      huffmanBlock(reader, out, trees.literal, trees.distance);
    } else throw new InflateFailure('invalid block type 3');
  } while (last === 0);
  return out;
}

/** Decompress one raw DEFLATE stream (no zlib or gzip wrapper). */
export function inflateRaw(bytes: Uint8Array): InflateOutcome {
  try {
    const reader = new Reader(bytes);
    return { ok: true, bytes: blocks(reader).finish() };
  } catch (error) {
    return { ok: false, detail: (error as Error).message };
  }
}
