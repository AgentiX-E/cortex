/**
 * The number the manual prints is the number the record holds.
 *
 * ## The defect this file exists for
 *
 * `docs/USER-MANUAL.md` §6.6 tells an integrator what each `assembleMemory` profile scores, and that table
 * quoted **91.25% at 7,448 tokens** for `reader` for as long as the profile rendered `'raw'`. The product
 * then adopted `'layered'` (`tools/arm-adoptions.json`, dispatch `45543010618`) and re-recorded the arm at
 * **93.05% at 7,326** (`tools/arm-config-baseline.json`, run `48098500569`) — and the profile table kept
 * quoting the old rendering's reading, under an arm whose own record named the new one. Two numbers for one
 * shipping configuration, one of them 1.8 points low.
 *
 * That is the mirror image of the defect `registered-arm.test.ts` guards: there the *product* could ship a
 * different arm than the one a number was published for, and the gate compares the constant against the
 * record. Here the *documentation* could describe a different arm than the one the record holds, and no test
 * read the manual at all. The prose in `assemble.ts` and the manual are the only place a caller learns what
 * a profile is worth, so a number there that nothing checks is a number that drifts by default — this
 * repository has already paid for that in `S11`'s 39.6% and in the room table's `+temporal` revert.
 *
 * ## Why the expected string is derived rather than written twice
 *
 * A test that asserts `'93.05%'` is a third copy of the number: the record, the manual, and the assertion.
 * Then a re-recorded arm makes the manual and the test agree on a stale figure. The values below are read
 * from `tools/arm-config-baseline.json`, formatted the way the table formats them, and looked up in the
 * manual — so the manual has to say what the record says, whatever the record says.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../../../', import.meta.url);

interface Baseline {
  /** The accuracy of the dispatch this record was projected from, as a ratio. */
  readonly accuracy?: number;
  /** The reader prompt tokens per question that dispatch delivered, one repetition. */
  readonly promptTokensPerQuestion?: number;
  readonly memoryArmConfig: Record<string, unknown>;
  readonly run?: string;
}

function baseline(): Baseline {
  return JSON.parse(
    readFileSync(new URL('tools/arm-config-baseline.json', ROOT), 'utf8'),
  ) as Baseline;
}

function manual(): string {
  return readFileSync(new URL('docs/USER-MANUAL.md', ROOT), 'utf8');
}

/** The §6.6 table row that describes the profile a bare call gets. */
function readerRow(): string {
  const row = manual()
    .split('\n')
    .find((line) => line.startsWith('| `reader`  |'));
  expect(row, 'USER-MANUAL.md has no `reader` row in §6.6').toBeDefined();
  return row as string;
}

describe('the manual’s `reader` row', () => {
  it('quotes the reading the arm record holds', () => {
    const record = baseline();
    expect(
      record.accuracy,
      'the arm record carries no accuracy to check the manual against',
    ).toBeDefined();
    expect(record.promptTokensPerQuestion).toBeDefined();
    const percent = (100 * (record.accuracy as number)).toFixed(2);
    const tokens = (record.promptTokensPerQuestion as number).toLocaleString('en-US');
    const row = readerRow();
    // The **first** bolded figure in the row, not "somewhere in the row". The row also carries the archived
    // rendering's 91.25% in a labelled cell, so a `toContain` would pass on the stale number after a
    // re-record -- which the mutation check found, and which is the whole defect this file is about.
    const boldedPercents = [...row.matchAll(/\*\*([0-9]+\.[0-9]{2})%\*\*/g)].map(
      (match) => match[1],
    );
    const boldedTokens = [...row.matchAll(/\*\*([0-9]{1,3}(?:,[0-9]{3})+)\*\*/g)].map(
      (match) => match[1],
    );
    expect(boldedPercents[0], `the manual must lead with ${percent}% for the shipped arm`).toBe(
      percent,
    );
    expect(boldedTokens[0], `the manual must quote ${tokens} prompt tokens per question`).toBe(
      String((record.promptTokensPerQuestion as number).toLocaleString('en-US')),
    );
    expect(row, 'the row must name the run the number came from').toContain(record.run as string);
  });

  it('keeps the archived rendering’s number, labelled as the archived rendering', () => {
    // The room table's rows are still the measurement that chose the room, and three of the cells in this
    // row were taken at `'raw'`. Dropping them would delete the only reading that priced the room; keeping
    // them unlabelled is what put two numbers for one configuration in one table.
    const row = readerRow();
    expect(row).toContain('91.25%');
    expect(row.toLowerCase()).toContain('archived');
  });

  it('says the default resolves the layered rendering, so the row is not read as `raw`', () => {
    // The row is the manual's answer to "what do I get if I name nothing", and the arm record is `layered`.
    // A reader who sees `resolution: 'raw'` documented as the class default (§6.12) will otherwise assume
    // the number belongs to that rendering, which is exactly the confusion this file was written for.
    expect(baseline().memoryArmConfig.resolution).toBe('layered');
    // Derived from the record rather than written twice: the row has to contain the shipped reading by
    // value, not merely contain some percentage that happened to belong to an earlier record.
    expect(readerRow()).toContain(`${(100 * (baseline().accuracy as number)).toFixed(2)}%`);
  });
});
