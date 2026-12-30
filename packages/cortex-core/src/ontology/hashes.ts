/**
 * MD5, SHA-1, SHA-384 and SHA-512 over a string's UTF-8 bytes, in the package, without a platform.
 *
 * These exist for the SHACL SPARQL function library: `sparql:md5`, `sparql:sha1`, `sparql:sha256`
 * (which lives in `cache/sha256.ts`), `sparql:sha384` and `sparql:sha512` hash the lexical form of a
 * string. The reasons `cache/sha256.ts` gives for not importing `node:crypto` apply here word for
 * word: this module is inside the `cortex-core/ontology` browser bundle, and `tools/entry-guard.mjs`
 * makes a Node built-in in that closure a build failure rather than a runtime surprise.
 *
 * The algorithms are therefore written out. That is code that should normally be borrowed, and the
 * answer to "is it right" is not a careful reading: the unit suite runs the published NIST and
 * RFC 1321 vectors and a differential comparison against `node:crypto` over strings chosen to break
 * an encoder (astral planes, lone surrogates, the padding boundaries at 55/56/64/111/112/128 bytes).
 * If this module ever disagrees with the platform, the platform is the one that is right.
 */

import { hexOf, utf8Of } from '../cache/sha256.js';

const K64_MASK = (1n << 64n) - 1n;

function padFor(bytes: Uint8Array, block: number, lengthSize: number): Uint8Array {
  const total = Math.ceil((bytes.length + 1 + lengthSize) / block) * block;
  const padded = new Uint8Array(total);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  return padded;
}

// MD5 shift amounts, grouped by round (RFC 1321 section 3.4).
const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

// floor(2^32 * abs(sin(i + 1))) for i in 0..63.
const MD5_TABLE = [
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

/** RFC 1321 MD5, 32 hex digits. */
export function md5Hex(text: string): string {
  const bytes = utf8Of(text);
  const padded = padFor(bytes, 64, 8);
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  view.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n, true);
  let h0 = 0x67_45_23_01;
  let h1 = 0xef_cd_ab_89;
  let h2 = 0x98_ba_dc_fe;
  let h3 = 0x10_32_54_76;
  const words = new Uint32Array(16);
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i += 1) words[i] = view.getUint32(at + i * 4, true);
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    for (let i = 0; i < 64; i += 1) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (f + a + (MD5_TABLE[i] as number) + (words[g] as number)) >>> 0;
      const shift = MD5_SHIFTS[i] as number;
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
  }
  const digest = new Uint8Array(16);
  const out = new DataView(digest.buffer);
  out.setUint32(0, h0, true);
  out.setUint32(4, h1, true);
  out.setUint32(8, h2, true);
  out.setUint32(12, h3, true);
  return hexOf(digest);
}

function rotateLeft(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

/** FIPS 180-4 SHA-1, 40 hex digits. */
export function sha1Hex(text: string): string {
  const bytes = utf8Of(text);
  const padded = padFor(bytes, 64, 8);
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const bitLength = bytes.length * 8;
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x1_00_00_00_00), false);
  view.setUint32(padded.length - 4, bitLength >>> 0, false);
  let h0 = 0x67_45_23_01;
  let h1 = 0xef_cd_ab_89;
  let h2 = 0x98_ba_dc_fe;
  let h3 = 0x10_32_54_76;
  let h4 = 0xc3_d2_e1_f0;
  const words = new Uint32Array(80);
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i += 1) words[i] = view.getUint32(at + i * 4, false);
    for (let i = 16; i < 80; i += 1) {
      words[i] = rotateLeft(
        (words[i - 3] as number) ^
          (words[i - 8] as number) ^
          (words[i - 14] as number) ^
          (words[i - 16] as number),
        1,
      );
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a_82_79_99;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6e_d9_eb_a1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f_1b_bc_dc;
      } else {
        f = b ^ c ^ d;
        k = 0xca_62_c1_d6;
      }
      const temp = (rotateLeft(a, 5) + f + e + k + (words[i] as number)) >>> 0;
      e = d;
      d = c;
      c = rotateLeft(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const digest = new Uint8Array(20);
  const out = new DataView(digest.buffer);
  out.setUint32(0, h0, false);
  out.setUint32(4, h1, false);
  out.setUint32(8, h2, false);
  out.setUint32(12, h3, false);
  out.setUint32(16, h4, false);
  return hexOf(digest);
}

// SHA-512 and SHA-384 share one compression; only the IV and the output length differ.
// The constants are the first 64 bits of the fractional parts of the cube roots of the first 80
// primes; the IVs are the same for the square roots of the first eight (SHA-512) or next eight
// (SHA-384) primes.
const SHA512_K: readonly bigint[] = [
  0x428a2f98d728ae22n,
  0x7137449123ef65cdn,
  0xb5c0fbcfec4d3b2fn,
  0xe9b5dba58189dbbcn,
  0x3956c25bf348b538n,
  0x59f111f1b605d019n,
  0x923f82a4af194f9bn,
  0xab1c5ed5da6d8118n,
  0xd807aa98a3030242n,
  0x12835b0145706fben,
  0x243185be4ee4b28cn,
  0x550c7dc3d5ffb4e2n,
  0x72be5d74f27b896fn,
  0x80deb1fe3b1696b1n,
  0x9bdc06a725c71235n,
  0xc19bf174cf692694n,
  0xe49b69c19ef14ad2n,
  0xefbe4786384f25e3n,
  0x0fc19dc68b8cd5b5n,
  0x240ca1cc77ac9c65n,
  0x2de92c6f592b0275n,
  0x4a7484aa6ea6e483n,
  0x5cb0a9dcbd41fbd4n,
  0x76f988da831153b5n,
  0x983e5152ee66dfabn,
  0xa831c66d2db43210n,
  0xb00327c898fb213fn,
  0xbf597fc7beef0ee4n,
  0xc6e00bf33da88fc2n,
  0xd5a79147930aa725n,
  0x06ca6351e003826fn,
  0x142929670a0e6e70n,
  0x27b70a8546d22ffcn,
  0x2e1b21385c26c926n,
  0x4d2c6dfc5ac42aedn,
  0x53380d139d95b3dfn,
  0x650a73548baf63den,
  0x766a0abb3c77b2a8n,
  0x81c2c92e47edaee6n,
  0x92722c851482353bn,
  0xa2bfe8a14cf10364n,
  0xa81a664bbc423001n,
  0xc24b8b70d0f89791n,
  0xc76c51a30654be30n,
  0xd192e819d6ef5218n,
  0xd69906245565a910n,
  0xf40e35855771202an,
  0x106aa07032bbd1b8n,
  0x19a4c116b8d2d0c8n,
  0x1e376c085141ab53n,
  0x2748774cdf8eeb99n,
  0x34b0bcb5e19b48a8n,
  0x391c0cb3c5c95a63n,
  0x4ed8aa4ae3418acbn,
  0x5b9cca4f7763e373n,
  0x682e6ff3d6b2b8a3n,
  0x748f82ee5defb2fcn,
  0x78a5636f43172f60n,
  0x84c87814a1f0ab72n,
  0x8cc702081a6439ecn,
  0x90befffa23631e28n,
  0xa4506cebde82bde9n,
  0xbef9a3f7b2c67915n,
  0xc67178f2e372532bn,
  0xca273eceea26619cn,
  0xd186b8c721c0c207n,
  0xeada7dd6cde0eb1en,
  0xf57d4f7fee6ed178n,
  0x06f067aa72176fban,
  0x0a637dc5a2c898a6n,
  0x113f9804bef90daen,
  0x1b710b35131c471bn,
  0x28db77f523047d84n,
  0x32caab7b40c72493n,
  0x3c9ebe0a15c9bebcn,
  0x431d67c49c100d4cn,
  0x4cc5d4becb3e42b6n,
  0x597f299cfc657e2an,
  0x5fcb6fab3ad6faecn,
  0x6c44198c4a475817n,
];

const SHA512_IV: readonly bigint[] = [
  0x6a09e667f3bcc908n,
  0xbb67ae8584caa73bn,
  0x3c6ef372fe94f82bn,
  0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n,
  0x9b05688c2b3e6c1fn,
  0x1f83d9abfb41bd6bn,
  0x5be0cd19137e2179n,
];

const SHA384_IV: readonly bigint[] = [
  0xcbbb9d5dc1059ed8n,
  0x629a292a367cd507n,
  0x9159015a3070dd17n,
  0x152fecd8f70e5939n,
  0x67332667ffc00b31n,
  0x8eb44a8768581511n,
  0xdb0c2e0d64f98fa7n,
  0x47b5481dbefa4fa4n,
];

function rotateRight64(value: bigint, bits: bigint): bigint {
  return ((value >> bits) | (value << (64n - bits))) & K64_MASK;
}

function sha512Digest(text: string, iv: readonly bigint[]): readonly bigint[] {
  const bytes = utf8Of(text);
  const padded = padFor(bytes, 128, 16);
  // The high 64 bits of the 128-bit length are zero for any string a JavaScript runtime can hold.
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  view.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n, false);
  const h = [...iv];
  const words = new Array<bigint>(80).fill(0n);
  for (let at = 0; at < padded.length; at += 128) {
    for (let i = 0; i < 16; i += 1) words[i] = view.getBigUint64(at + i * 8, false);
    for (let i = 16; i < 80; i += 1) {
      const s0 =
        rotateRight64(words[i - 15] as bigint, 1n) ^
        rotateRight64(words[i - 15] as bigint, 8n) ^
        ((words[i - 15] as bigint) >> 7n);
      const s1 =
        rotateRight64(words[i - 2] as bigint, 19n) ^
        rotateRight64(words[i - 2] as bigint, 61n) ^
        ((words[i - 2] as bigint) >> 6n);
      words[i] = ((words[i - 16] as bigint) + s0 + (words[i - 7] as bigint) + s1) & K64_MASK;
    }
    let a = h[0] as bigint;
    let b = h[1] as bigint;
    let c = h[2] as bigint;
    let d = h[3] as bigint;
    let e = h[4] as bigint;
    let f = h[5] as bigint;
    let g = h[6] as bigint;
    let hh = h[7] as bigint;
    for (let i = 0; i < 80; i += 1) {
      const sum1 = rotateRight64(e, 14n) ^ rotateRight64(e, 18n) ^ rotateRight64(e, 41n);
      const choose = (e & f) ^ (~e & g);
      const t1 = (hh + sum1 + choose + (SHA512_K[i] as bigint) + (words[i] as bigint)) & K64_MASK;
      const sum0 = rotateRight64(a, 28n) ^ rotateRight64(a, 34n) ^ rotateRight64(a, 39n);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (sum0 + majority) & K64_MASK;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) & K64_MASK;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) & K64_MASK;
    }
    h[0] = ((h[0] as bigint) + a) & K64_MASK;
    h[1] = ((h[1] as bigint) + b) & K64_MASK;
    h[2] = ((h[2] as bigint) + c) & K64_MASK;
    h[3] = ((h[3] as bigint) + d) & K64_MASK;
    h[4] = ((h[4] as bigint) + e) & K64_MASK;
    h[5] = ((h[5] as bigint) + f) & K64_MASK;
    h[6] = ((h[6] as bigint) + g) & K64_MASK;
    h[7] = ((h[7] as bigint) + hh) & K64_MASK;
  }
  return h;
}

/** FIPS 180-4 SHA-512, 128 hex digits. */
export function sha512Hex(text: string): string {
  return sha512Digest(text, SHA512_IV)
    .map((word) => word.toString(16).padStart(16, '0'))
    .join('');
}

/** FIPS 180-4 SHA-384, 96 hex digits: the SHA-512 compression over the SHA-384 IV, truncated. */
export function sha384Hex(text: string): string {
  return sha512Digest(text, SHA384_IV)
    .slice(0, 6)
    .map((word) => word.toString(16).padStart(16, '0'))
    .join('');
}
