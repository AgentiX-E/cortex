/**
 * The guarded RL closure: report keeps the closure, refuse names the truncation, and the
 * denominators and fingerprint are those of `materializeRl`.
 *
 * A truncated closure is a prefix of the quadratic `dt-diff` comparison. The guard exists so a
 * caller can choose to see that boolean or to receive a refusal by name; it must not change which
 * rules run, how many are declared, or what the closure fingerprints to.
 */

import { describe, expect, it } from 'vitest';

import {
  OWL2_RL_DECLARED_RULES,
  OWL2_RL_FALSE_HEADED,
  RL_TRUNCATION_REFUSAL_REASON,
  materializeRl,
  materializeRlGuarded,
  type RlClosure,
  type RlGuardRefusal,
} from '../index.js';
import { XSD, iri, literal, type Quad } from '../terms.js';

const EX = 'https://example.test/';
const OWL_SAME_AS = iri('http://www.w3.org/2002/07/owl#sameAs');
const A = iri(`${EX}a`);
const B = iri(`${EX}b`);

/** Four same-datatype literals produce six unordered pairs: enough to cross a limit of eight? */
function literalQuads(count: number): readonly Quad[] {
  const quads: Quad[] = [];
  for (let i = 0; i < count; i += 1) {
    quads.push({ s: A, p: OWL_SAME_AS, o: B });
    quads.push({
      s: iri(`${EX}node${i}`),
      p: iri(`${EX}value`),
      o: literal(String(i), `${XSD}integer`),
    });
  }
  return quads;
}

function isRefusal(value: RlClosure | RlGuardRefusal): value is RlGuardRefusal {
  return 'refused' in value;
}

describe('materializeRlGuarded', () => {
  it('returns the closure with truncated set under report', () => {
    const quads = literalQuads(8);
    const guarded = materializeRlGuarded(quads, {
      datatypePairLimit: 8,
      onTruncated: 'report',
    });
    expect(isRefusal(guarded)).toBe(false);
    if (isRefusal(guarded)) return;
    expect(guarded.datatypePairs).toEqual({ compared: 8, limit: 8, truncated: true });
    expect(guarded.coverage.implemented).toBe(OWL2_RL_DECLARED_RULES);
    expect(guarded.coverage.declared).toBe(OWL2_RL_DECLARED_RULES);
    expect(guarded.coverage.falseHeadedImplemented).toBe(OWL2_RL_FALSE_HEADED);
    expect(guarded.coverage.falseHeadedDeclared).toBe(OWL2_RL_FALSE_HEADED);
    expect(guarded.fingerprint).toBe(materializeRl(quads, { datatypePairLimit: 8 }).fingerprint);
  });

  it('refuses by name when truncated under refuse', () => {
    const refused = materializeRlGuarded(literalQuads(8), {
      datatypePairLimit: 8,
      onTruncated: 'refuse',
    });
    expect(isRefusal(refused)).toBe(true);
    if (!isRefusal(refused)) return;
    expect(refused).toEqual({
      refused: true,
      reason: RL_TRUNCATION_REFUSAL_REASON,
    });
    expect(Object.isFrozen(refused)).toBe(true);
  });

  it('returns the closure under refuse when nothing was truncated', () => {
    const quads = literalQuads(2);
    const guarded = materializeRlGuarded(quads, {
      datatypePairLimit: 512,
      onTruncated: 'refuse',
    });
    expect(isRefusal(guarded)).toBe(false);
    if (isRefusal(guarded)) return;
    expect(guarded.datatypePairs.truncated).toBe(false);
    expect(guarded.reachedFixpoint).toBe(true);
    expect(guarded.fingerprint).toBe(materializeRl(quads).fingerprint);
  });

  it('defaults to report when onTruncated is absent and leaves the denominator fixed', () => {
    const guarded = materializeRlGuarded(literalQuads(8), { datatypePairLimit: 8 });
    expect(isRefusal(guarded)).toBe(false);
    if (isRefusal(guarded)) return;
    expect(guarded.datatypePairs.truncated).toBe(true);
    expect(guarded.coverage.implemented).toBe(78);
    expect(guarded.coverage.declared).toBe(78);
    expect(guarded.coverage.falseHeadedImplemented).toBe(17);
    expect(guarded.coverage.falseHeadedDeclared).toBe(17);
  });
});
