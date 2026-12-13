/**
 * The governed read, tested as five refusals and one signature that cannot be forged by reordering.
 *
 * `O-51`..`O-55` are one story told five ways: a read served from a governed answer must never fall
 * back to a paid probe, and the evidence it returns must be checkable. Each case below is a way that
 * story breaks -- a port that is half-bound, an answer to a different question, an answer that fails
 * its own port's check, an unsigned answer, a signature that changes when the payload's keys move.
 *
 * Two properties are asserted that no row names:
 *
 * * **the census is zero on every path.** Its type is `0`, not `number`, so a future edit that
 *   increments it does not compile; the test then checks the value anyway, because a type assertion
 *   and a runtime assertion fail in different places and this module is where the cost argument lives.
 * * **the signature agrees with the platform.** `node:crypto` is the reference in the test only; the
 *   product cannot import it (`tools/ontology-independence.mjs` forbids `node:` in this layer), so a
 *   differential test is the only way the hand-written HMAC can be wrong loudly rather than quietly.
 */

import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../canonical.js';
import {
  bindPort,
  governedRead,
  signEvidence,
  verifyEvidence,
  type GovernancePort,
  type GovernedAnswer,
} from '../compliance.js';

function answer(overrides: Partial<GovernedAnswer> = {}): GovernedAnswer {
  return { question: 'how many hosts', value: '3', source: 'metric:hosts.count', ...overrides };
}

/** A port is three functions; every test that needs a good one starts from a good one. */
function port(overrides: Partial<GovernancePort> = {}): GovernancePort {
  return {
    decide: () => answer(),
    verify: () => true,
    sign: (given) => `sig:${given.value}`,
    ...overrides,
  };
}

const ZERO = { runnerCalls: 0, probes: 0, timers: 0 } as const;

describe('binding (O-51)', () => {
  it('accepts a port with all three functions', () => {
    const binding = bindPort(port());
    expect(binding.ok).toBe(true);
  });

  it('names every missing function, in a fixed order', () => {
    expect(bindPort({ decide: () => null })).toEqual({ ok: false, missing: ['verify', 'sign'] });
    expect(bindPort({ sign: () => 'x' })).toEqual({ ok: false, missing: ['decide', 'verify'] });
  });

  it('is fail-closed for anything that is not a port at all', () => {
    for (const candidate of [null, undefined, 42, 'port', [], {}]) {
      expect(bindPort(candidate)).toEqual({ ok: false, missing: ['decide', 'verify', 'sign'] });
    }
  });

  it('refuses a field that is present but not callable, which is the half-bound case', () => {
    // `{decide: 'yes'}` is the shape a JSON configuration produces, and a truthiness check would
    // accept it and then throw inside a read.
    expect(bindPort({ decide: 'yes', verify: () => true, sign: () => 'x' })).toEqual({
      ok: false,
      missing: ['decide'],
    });
  });
});

describe('the read that refuses (O-52, O-54)', () => {
  it('refuses an unbound port and reports the zero census', () => {
    expect(governedRead({ decide: () => answer() }, 'how many hosts')).toEqual({
      served: 'refused',
      reason: 'unbound-port',
      missing: ['verify', 'sign'],
      census: ZERO,
    });
  });

  it('refuses when the port has no governed answer, rather than degrading to a probe', () => {
    const read = governedRead(port({ decide: () => null }), 'how many hosts');
    expect(read).toEqual({
      served: 'refused',
      reason: 'no-governed-answer',
      missing: [],
      census: ZERO,
    });
  });

  it('refuses an answer to a different question', () => {
    // The failure this prevents is real and quiet: a port that keys its answers by a normalised
    // question and returns the neighbour's value for a near miss.
    const read = governedRead(
      port({ decide: () => answer({ question: 'how many tenants' }) }),
      'how many hosts',
    );
    expect(read).toMatchObject({ served: 'refused', reason: 'answer-mismatch' });
  });

  it('refuses an answer its own port rejects', () => {
    const read = governedRead(port({ verify: () => false }), 'how many hosts');
    expect(read).toMatchObject({ served: 'refused', reason: 'verification-failed' });
  });

  it('refuses a blank signature, because an empty signature is not one', () => {
    const read = governedRead(port({ sign: () => '   ' }), 'how many hosts');
    expect(read).toMatchObject({ served: 'refused', reason: 'unsigned' });
  });

  it('serves a governed answer with its signature and a zero census', () => {
    expect(governedRead(port(), 'how many hosts')).toEqual({
      served: 'governed',
      answer: answer(),
      signature: 'sig:3',
      census: ZERO,
    });
  });

  it('never mutates the answer it was given', () => {
    const given = answer();
    const frozen = JSON.stringify(given);
    governedRead(port({ decide: () => given }), 'how many hosts');
    expect(JSON.stringify(given)).toBe(frozen);
  });
});

describe('HMAC (O-53, O-55)', () => {
  it('reproduces a published RFC 4231 vector, through the public signing path', () => {
    // RFC 4231 §4.3 test case 2 is the only case in that document whose key and data are both ASCII,
    // so it is the only one a text-level API can be held to. The expected digest is HMAC-SHA256 of
    // the *canonical* form of the quoted payload -- computed once by `node:crypto` and pasted here,
    // which is what makes it an independent ground truth rather than a transcript of this module:
    // `6e5c2a18...` is the platform's answer to `HMAC("Jefe", "\"what do ya want for nothing?\"")`.
    expect(signEvidence('what do ya want for nothing?', 'Jefe')).toBe(
      '6e5c2a18febccaca669ac5f4415342714850e76ba86824a3371270e6dd69956f',
    );
  });

  it('signs a nested payload to a digest the platform also produces', () => {
    // The second pinned vector: HMAC-SHA256 over `{"answer":"3","evidence":[{"id":"e1","value":3}]}`,
    // the canonical form of the payload two cases below, taken from `node:crypto` rather than from
    // this implementation.
    expect(signEvidence({ answer: '3', evidence: [{ id: 'e1', value: 3 }] }, 'k-1')).toBe(
      '07ebcac6ed06100a81b342d00ce7361c62207e578a644542615f45ce5294c12c',
    );
  });

  it('agrees with node:crypto over keys on both sides of the block size', () => {
    // The block size is 64 bytes: below it the key is zero-padded, at and above it the key is hashed
    // first. An implementation that only ever sees short keys never runs the second branch.
    const keys = [
      '',
      'k',
      'a'.repeat(63),
      'a'.repeat(64),
      'a'.repeat(65),
      'ä'.repeat(40),
      '😀'.repeat(20),
    ];
    const payloads: readonly unknown[] = [
      '',
      'x',
      { a: 1 },
      'a'.repeat(200),
      '😀💥',
      { note: 'line\nbreak' },
      [1, [2, [3]]],
    ];
    for (const key of keys) {
      for (const payload of payloads) {
        const reference = createHmac('sha256', Buffer.from(key, 'utf8'))
          .update(Buffer.from(canonicalJson(payload), 'utf8'))
          .digest('hex');
        expect(signEvidence(payload, key), `${key.length}/${String(payload).length}`).toBe(
          reference,
        );
      }
    }
  });

  it('signs the canonical form, so key order cannot change a signature', () => {
    const key = 'k-1';
    expect(signEvidence({ b: 1, a: { d: 2, c: 3 } }, key)).toBe(
      signEvidence({ a: { c: 3, d: 2 }, b: 1 }, key),
    );
  });

  it('verifies what it signed and refuses a tampered payload', () => {
    const key = 'k-1';
    const payload = { answer: '3', evidence: [{ id: 'e1', value: 3 }] };
    const signature = signEvidence(payload, key);
    expect(verifyEvidence(payload, key, signature)).toBe(true);
    expect(verifyEvidence({ ...payload, answer: '4' }, key, signature)).toBe(false);
    expect(
      verifyEvidence({ answer: '3', evidence: [{ id: 'e1', value: 4 }] }, key, signature),
    ).toBe(false);
  });

  it('refuses the right payload under the wrong key', () => {
    const signature = signEvidence({ a: 1 }, 'k-1');
    expect(verifyEvidence({ a: 1 }, 'k-2', signature)).toBe(false);
  });

  it('refuses a signature of the wrong length without throwing', () => {
    // A `timingSafeEqual`-shaped comparison throws on a length mismatch, so a verifier built on it
    // and called with an attacker-sized string is a crash rather than a refusal.
    for (const candidate of ['', 'ab', 'f'.repeat(63), 'f'.repeat(65), 'zz'.repeat(32)]) {
      expect(verifyEvidence({ a: 1 }, 'k', candidate)).toBe(false);
    }
  });

  it('refuses to sign a payload the canonicaliser will not represent', () => {
    expect(() => signEvidence({ at: Number.NaN }, 'k')).toThrow(/non-finite/);
  });
});
