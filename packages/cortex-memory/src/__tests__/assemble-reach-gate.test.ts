/**
 * A capability the ledger calls *"a customer can reach it"* must be nameable at the composition root.
 *
 * ## The defect this is a gate for, found by writing the test beside it
 *
 * `assemble-options.test.ts` was written to prove four options reach the product. It failed on `semanticCarry`,
 * and the failure was not a wrong expectation: the field had never been added to `AssembleOptions` at all. The
 * `factTimeline` forward that *was* added would therefore have shipped inert -- `memory.ts` renders no interval
 * for a fact `semanticCarry` did not put in the prompt -- so the release would have carried a configuration line
 * naming a treatment no run administered, which is the defect class every guard in `assemble.ts` exists for.
 *
 * That is the third time this repository has found the same asymmetry (requirement ⑯): a mechanism reachable from
 * `CortexMemory` and not from the one function an installer calls. Each time it was found by reading, and reading
 * is what let it through the two times before. This file makes it derivable instead.
 *
 * ## Why the gate reads declarations rather than the ledger's table
 *
 * `docs/PRODUCT-CAPABILITY-LEDGER.md` derives `product` from **reachability from `memory.ts`**, which every gated
 * capability satisfies by being an option on the class. Its own prose says the state means *"a customer can reach
 * it"*, and the two disagree exactly when an option is not forwarded. The declarations are the source both are
 * generated from, and their `gate` column is a literal from the product source, so the option's name is already
 * written down once -- parsing `#options.<name>` out of it is reading a fact the repository already asserts.
 *
 * ## What this deliberately does not check
 *
 * Whether the option *works*. `assemble-options.test.ts` drives behaviour for the reachable ones; this file only
 * refuses the state "reachable in the class, unnameable in the package". A test that claimed more would be
 * asserting a reading it cannot take.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const DECLARATIONS = new URL(
  '../../../../tools/product-capability-declarations.json',
  import.meta.url,
);
const ASSEMBLE = new URL('../assemble.ts', import.meta.url);

interface Declaration {
  readonly id?: number | string;
  readonly capability?: string;
  readonly gate?: string;
}

function declarations(): Declaration[] {
  const raw = JSON.parse(readFileSync(DECLARATIONS, 'utf8')) as unknown;
  const rows = Array.isArray(raw)
    ? raw
    : ((raw as { capabilities?: unknown; rows?: unknown }).capabilities ??
      (raw as { rows?: unknown }).rows);
  if (!Array.isArray(rows)) throw new Error('the declarations file has no rows array');
  return rows as Declaration[];
}

/**
 * The option name a gate string is about, or `null` when the gate is not an option.
 *
 * Both spellings the source uses are accepted: `this.#options.x` inside the class and `options.x` where an
 * assembly passes a bag. A gate naming something that is not an option -- `this.#semanticUpdates.push(` -- is
 * `null` rather than a parse failure, because the file is allowed to gate on state the caller cannot name.
 */
function gateOption(gate: string): string | null {
  const match = /(?:#)?options\.([A-Za-z][A-Za-z0-9]*)/u.exec(gate);
  return match === null ? null : (match[1] as string);
}

/**
 * The gated rows whose literal does not name an option, each with the reason it is not one.
 *
 * This exists because the three assertions below all `continue` on `gateOption(...) === null`, and a gate that
 * silently skips is the defect it is looking for. On the day it was written the set was one row: the inline
 * superseded rendering is gated on a *local* -- `memory.ts` binds `const rendering = this.#options.
 * supersededRendering` one line above the test, so the literal says `rendering === 'off'` and the option's
 * name appears in the line before it.
 *
 * The list is checked in both directions. A new gated row that is not about an option fails here until it is
 * explained, and an entry whose row is gone fails too -- an exemption that outlives its row is how a gate
 * quietly narrows.
 */
const NOT_AN_OPTION = new Map<string, string>([
  [
    'inline superseded rendering',
    'gated on a local bound from the option one line earlier (`const rendering = this.#options.supersededRendering`), so the literal names the local rather than `options.`',
  ],
]);

describe('every gated capability names an option the composition root accepts', () => {
  it('has the declarations and the composition root to compare', () => {
    // Both inputs asserted rather than assumed: a moved file would otherwise make every loop below iterate an
    // empty list and pass, which is the failure mode of every gate that reads by path.
    const rows = declarations();
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.filter((row) => typeof row.gate === 'string').length).toBeGreaterThan(4);
    expect(readFileSync(ASSEMBLE, 'utf8')).toContain('export type AssembleOptions');
  });

  it('examines every gated row, or says why one is not about an option', () => {
    // The denominator. Without this the other two assertions answer "no gated row was wrong" for a population
    // they chose themselves, and a row added with a literal nobody can parse would be skipped in silence.
    const skipped = declarations()
      .filter((row) => typeof row.gate === 'string' && gateOption(row.gate) === null)
      .map((row) => String(row.capability));
    expect(skipped.sort()).toEqual([...NOT_AN_OPTION.keys()].sort());
    for (const reason of NOT_AN_OPTION.values()) {
      expect(reason.length).toBeGreaterThan(80);
    }
  });

  it('accepts the field at `AssembleOptions` for every option a gate names', () => {
    const source = readFileSync(ASSEMBLE, 'utf8');
    const typeStart = source.indexOf('export type AssembleOptions');
    const typeEnd = source.indexOf('/** What a profile wires up', typeStart);
    expect(typeStart).toBeGreaterThan(-1);
    expect(typeEnd).toBeGreaterThan(typeStart);
    const block = source.slice(typeStart, typeEnd);

    const missing: string[] = [];
    for (const row of declarations()) {
      if (typeof row.gate !== 'string') continue;
      const option = gateOption(row.gate);
      if (option === null) continue;
      // A field of the type block, with `?:` so it can stay absent -- the property every forwarded option
      // states, because `undefined` is what reproduces an archived artifact's bytes.
      if (!new RegExp(`readonly ${option}\\?:`, 'u').test(block)) {
        missing.push(`row ${String(row.id ?? row.capability)} gates on \`${option}\``);
      }
    }
    expect(missing).toEqual([]);
  });

  it('forwards the field to the memory rather than only declaring it', () => {
    // Declaring and not forwarding is the state `sessionClock` shipped in for a round: the type accepted it, the
    // constructor ignored it, and every test that read the option back passed. The forward is a conditional
    // spread, so the assertion is that the name appears on the right-hand side of one.
    //
    // Two shapes count, and the second was added when row 34 caught the first being too narrow. A forward is
    // either the bag passed through (`{ semanticCarry: options.semanticCarry }`) or the bag **resolved** before
    // it travels (`{ readerSearch: readerSearchOptions(options.readerSearch) }`), and only the first matched
    // here. The cost of the gap is the one this file exists for, in the other direction: a real forward read as
    // missing teaches whoever hits it to write an exemption rather than to read the pattern.
    const source = readFileSync(ASSEMBLE, 'utf8');
    const forwarded = new Set(
      [...source.matchAll(/\{\s*([A-Za-z][A-Za-z0-9]*):\s*[^}]*\boptions\.\1\b[^}]*\}/gu)].map(
        (match) => match[1] as string,
      ),
    );
    // A third shape, added when row 38 caught this file being too narrow again: the field is **resolved into a
    // local** and the local is forwarded by shorthand.
    //
    //     const extraction = options.extraction === undefined ? undefined : resolveExtraction(options.extraction);
    //     ...(extraction === undefined ? {} : { extraction }),
    //
    // This is the same widening as the second shape one level out, and it exists for the same reason: the
    // object that travels is the pipeline, not the options, because two objects have to share one memo. A gate
    // that only recognised `{ x: <anything> options.x }` would report a real forward as missing, and the lesson
    // this file already carries is that a false negative here teaches exemptions rather than reading.
    const resolved = new Set(
      [...source.matchAll(/const\s+([A-Za-z][A-Za-z0-9]*)\s*=[^;]*?\boptions\.\1\b/gsu)].map(
        (match) => match[1] as string,
      ),
    );
    const shorthand = new Set(
      [
        ...source.matchAll(
          /\.\.\.\(\s*([A-Za-z][A-Za-z0-9]*)\s*===\s*undefined\s*\?\s*\{\}\s*:\s*\{\s*\1\s*\}\s*\)/gu,
        ),
      ].map((match) => match[1] as string),
    );
    for (const name of shorthand) if (resolved.has(name)) forwarded.add(name);
    const unforwarded: string[] = [];
    for (const row of declarations()) {
      if (typeof row.gate !== 'string') continue;
      const option = gateOption(row.gate);
      if (option === null) continue;
      if (!forwarded.has(option)) unforwarded.push(`row ${String(row.id)}: \`${option}\``);
    }
    expect(unforwarded).toEqual([]);
  });
});
