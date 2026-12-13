/**
 * One canonical serialisation, so a fingerprint, a signature and a byte-identity check cannot disagree.
 *
 * ## Why `JSON.stringify` is not enough, in one example each
 *
 * | input | `JSON.stringify` | why that is a defect here |
 * | --- | --- | --- |
 * | `{b:1, a:2}` versus `{a:2, b:1}` | two different strings | the same document has one fingerprint, so the bytes must be one |
 * | `{a: undefined, b: 1}` | `{"b":1}` | a payload that *has* the field and one that omits it get one signature |
 * | `{at: NaN}` | `{"at":null}` | `NaN` and `null` are indistinguishable, so a corrupted timestamp verifies |
 * | `new Date(0)` | `"1970-01-01T00:00:00.000Z"` | the value is silently replaced by a rendering of it; a different field named `when` would sign the same |
 * | `{ä:1, z:2}` sorted with `localeCompare` | order depends on the machine's collation | two hosts sign the same document differently, and neither is wrong |
 *
 * ## What this module refuses, and why refusing is the point
 *
 * A canonicaliser that coerces is worse than one that throws: the coercion lands inside a comparison
 * that is supposed to detect tampering. So every value JSON cannot represent exactly is a **thrown
 * error** naming the path (`$.a[0].b`), not a substituted `null`. The caller that wants a timestamp
 * signs its string form explicitly, which is a decision made once and visible in the payload, rather
 * than a coercion made invisibly by the serialiser.
 *
 * ## The order that is used
 *
 * Object keys are ordered by `codePointCompare` -- the same comparison `terms.ts` uses for quads and
 * `approval.ts` uses for actors. Sharing the comparator matters: a signature over a document whose
 * key order came from one function and whose quad order came from another would be reproducible only
 * by accident, and the accident would surface as "the fingerprint changed but nothing changed".
 */

import { codePointCompare } from './terms.js';

/*
 * There is deliberately no exported `JsonValue` type here. The parameter is `unknown`, and the
 * runtime checks are what make a payload signable: a caller whose type already said "JSON" would have
 * pre-approved a `NaN` that this module then has to refuse. A type that the caller cannot satisfy
 * wrongly is better than one that documents an intention the runtime still checks.
 */

/** Where the offending value sits, in a form a reader of the error can act on. */
function child(path: string, key: string): string {
  return /^[0-9]+$/.test(key) ? `${path}[${key}]` : `${path}.${key}`;
}

function render(value: unknown, path: string, open: Set<object>): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        // `NaN` and both infinities are the three numbers that `JSON.stringify` turns into `null`.
        throw new Error(
          `canonicalJson: non-finite number at ${path}; JSON cannot represent it and a substituted null would verify`,
        );
      }
      // JSON has one zero; `Object.is(-0, 0)` is false but `-0 === 0` is true, so this is the only
      // place the distinction could survive, and it must not.
      return Object.is(value, -0) ? '0' : JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'bigint':
      throw new Error(
        `canonicalJson: bigint at ${path}; write the digits as a string so the payload says what it is`,
      );
    case 'undefined':
      throw new Error(
        `canonicalJson: undefined at ${path}; an omitted field and an absent one would sign the same`,
      );
    case 'function':
    case 'symbol':
      throw new Error(`canonicalJson: ${typeof value} at ${path}; only JSON values can be signed`);
    default:
      break;
  }
  const asObject = value as object;
  if (asObject instanceof Date) {
    throw new Error(
      `canonicalJson: Date at ${path}; sign its toISOString() so the payload stores the instant it means`,
    );
  }
  if (open.has(asObject)) throw new Error(`canonicalJson: cycle at ${path}`);
  open.add(asObject);
  try {
    if (Array.isArray(asObject)) {
      const parts = asObject.map((entry, index) => render(entry, child(path, String(index)), open));
      return `[${parts.join(',')}]`;
    }
    const record = asObject as Record<string, unknown>;
    const keys = Object.keys(record).sort(codePointCompare);
    const parts = keys.map(
      (key) => `${JSON.stringify(key)}:${render(record[key], child(path, key), open)}`,
    );
    return `{${parts.join(',')}}`;
  } finally {
    // Removed on the way out, so the same object appearing twice in *sibling* positions is allowed:
    // a shared reference is not a cycle, and refusing it would reject a document that is a tree.
    open.delete(asObject);
  }
}

/**
 * The canonical string of a JSON value. Deterministic across engines, key orders and locales.
 *
 * Throws rather than coercing; see the table at the top of this file for the five coercions that
 * would otherwise be invisible. The path in the error is rooted at `$`.
 */
export function canonicalJson(value: unknown): string {
  return render(value, '$', new Set<object>());
}
