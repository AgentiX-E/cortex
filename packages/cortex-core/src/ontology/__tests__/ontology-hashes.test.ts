import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { md5Hex, sha1Hex, sha384Hex, sha512Hex } from '../hashes.js';
import { sha256Hex } from '../../cache/sha256.js';

/**
 * The four digests against the published vectors and against `node:crypto`.
 *
 * A written-out hash is only right when it agrees with the platform on inputs that break an
 * encoder and sit on the padding boundaries, which is what the differential arm is for; the
 * fixed vectors are RFC 1321 and the NIST examples, so a wrong constant fails with a citation.
 */
const CASES: readonly { readonly label: string; readonly text: string }[] = [
  { label: 'empty', text: '' },
  { label: 'abc', text: 'abc' },
  { label: 'hello', text: 'hello' },
  { label: '55 bytes', text: 'a'.repeat(55) },
  { label: '56 bytes', text: 'a'.repeat(56) },
  { label: '63 bytes', text: 'a'.repeat(63) },
  { label: '64 bytes', text: 'a'.repeat(64) },
  { label: '111 bytes', text: 'a'.repeat(111) },
  { label: '112 bytes', text: 'a'.repeat(112) },
  { label: '127 bytes', text: 'a'.repeat(127) },
  { label: '128 bytes', text: 'a'.repeat(128) },
  { label: '129 bytes', text: 'a'.repeat(129) },
  { label: 'astral', text: 'the 😀 emoji and 𝄞 clef' },
  { label: 'lone surrogate', text: 'bad \ud800 surrogate' },
  { label: 'nul', text: 'a\0b' },
];

const ALGORITHMS = [
  { name: 'md5', digest: md5Hex },
  { name: 'sha1', digest: sha1Hex },
  { name: 'sha384', digest: sha384Hex },
  { name: 'sha512', digest: sha512Hex },
] as const;

describe('the digests the SPARQL library uses', () => {
  it('matches the published vectors', () => {
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(sha1Hex('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(sha1Hex('')).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
    expect(sha512Hex('abc')).toBe(
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a' +
        '2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    );
    expect(sha384Hex('abc')).toBe(
      'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed' +
        '8086072ba1e7cc2358baeca134c825a7',
    );
    expect(sha512Hex('')).toBe(
      'cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce' +
        '47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e',
    );
    expect(sha384Hex('')).toBe(
      '38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da' +
        '274edebfe76f65fbd51ad2f14898b95b',
    );
  });

  it('agrees with node:crypto over the boundary and encoder corpus', () => {
    for (const { text } of CASES) {
      for (const { name, digest } of ALGORITHMS) {
        expect(digest(text), `${name} of ${JSON.stringify(text)}`).toBe(
          createHash(name).update(text, 'utf8').digest('hex'),
        );
      }
      expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    }
  });

  it('emits lowercase hex of the length the algorithm defines', () => {
    for (const { digest } of ALGORITHMS) {
      expect(digest('x')).toMatch(/^[0-9a-f]+$/);
    }
    expect(md5Hex('x')).toHaveLength(32);
    expect(sha1Hex('x')).toHaveLength(40);
    expect(sha384Hex('x')).toHaveLength(96);
    expect(sha512Hex('x')).toHaveLength(128);
  });
});
