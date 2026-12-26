import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  CAPABILITY_STATES,
  capabilityMapComponent,
  capabilityTile,
  capabilityTiles,
  renderComponent,
  type CapabilityTile,
  type LedgerRow,
} from '../index.js';

const LEDGER = readFileSync(
  new URL('../../../../docs/PRODUCT-CAPABILITY-LEDGER.md', import.meta.url),
  'utf8',
);

/** Parse the committed capability ledger table, one row per numbered ledger line. */
function ledgerRows(): LedgerRow[] {
  const rows: LedgerRow[] = [];
  const lines = LEDGER.split('\n');
  for (let line = 0; line < lines.length; line += 1) {
    const text = lines[line] ?? '';
    if (!/^\|\s*\d+\s*\|/.test(text)) continue;
    const cells = text
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 10) continue;
    const [index, capability, claim, state, d1, d2, d3, d4, callers, site] = cells as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    rows.push({
      index: Number(index),
      capability,
      claim,
      state,
      d1,
      d2,
      d3,
      d4,
      callers,
      site,
    });
  }
  return rows;
}

describe('the capability map over the committed ledger', () => {
  it('parses 44 ledger rows with ten columns each', () => {
    expect(ledgerRows()).toHaveLength(44);
  });

  it('projects every ledger row to one tile whose fields equal the row', () => {
    const rows = ledgerRows();
    const tiles = capabilityTiles(rows);
    expect(tiles).toHaveLength(rows.length);
    rows.forEach((row, index) => {
      const projected = tiles[index] as CapabilityTile;
      expect(projected.id).toBe(`cap-${String(row.index)}`);
      expect(projected.label).toBe(row.capability);
      const expectedState = row.state.includes('product')
        ? 'product'
        : row.state.includes('instrument')
          ? 'instrument'
          : row.state.includes('blocked')
            ? 'blocked'
            : 'gap';
      expect(projected.state).toBe(expectedState);
      expect(CAPABILITY_STATES).toContain(projected.state);
      expect(projected.gated).toBe(row.state.includes('(gated)'));
      expect(projected.checks).toEqual({
        d1: row.d1 === '\u2713',
        d2: row.d2 === '\u2713',
        d3: row.d3 === '\u2713',
        d4: row.d4 === '\u2713',
      });
      expect(projected.site).toBe(row.site);
    });
  });

  it('covers both a gated and an ungated ledger row', () => {
    const tiles = capabilityTiles(ledgerRows());
    expect(tiles.some((entry) => entry.gated)).toBe(true);
    expect(tiles.some((entry) => !entry.gated)).toBe(true);
    expect(tiles.some((entry) => entry.state === 'instrument')).toBe(true);
  });

  it('renders the map as a panel of badges through the component catalogue', () => {
    const tiles = capabilityTiles(ledgerRows());
    const tree = capabilityMapComponent(tiles.slice(0, 6));
    expect(tree.kind).toBe('panel');
    expect(tree.props).toEqual({ title: 'Cortex capability map' });
    expect(tree.children).toHaveLength(6);
    const rendered = renderComponent(tree);
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    const gatedRow = tiles.find((entry) => entry.gated) as CapabilityTile;
    expect(rendered.html).toContain(`${gatedRow.id} ${gatedRow.label} (gated)`);
    const plainRow = tiles.find((entry) => !entry.gated) as CapabilityTile;
    expect(rendered.html).toContain(`${plainRow.id} ${plainRow.label}<`);
  });
});

describe('capabilityTile refusals and states', () => {
  it('normalises every ledger state label and refuses an unrecognised one', () => {
    expect(capabilityTile({ ...ledgerRowFor('product'), state: '**product**' }).state).toBe(
      'product',
    );
    expect(capabilityTile({ ...ledgerRowFor('product'), state: '**product (gated)**' }).gated).toBe(
      true,
    );
    expect(capabilityTile({ ...ledgerRowFor('product'), state: '**instrument**' }).state).toBe(
      'instrument',
    );
    expect(capabilityTile({ ...ledgerRowFor('product'), state: '**blocked**' }).state).toBe(
      'blocked',
    );
    expect(capabilityTile({ ...ledgerRowFor('product'), state: '**gap**' }).state).toBe('gap');
    expect(() => capabilityTile({ ...ledgerRowFor('product'), state: '**unknown**' })).toThrow(
      'unrecognised ledger state cell: "**unknown**"',
    );
  });

  it('treats a cell that is not the tick as false', () => {
    const projected = capabilityTile({
      ...ledgerRowFor('product'),
      d1: '\u2717',
      d2: '\u2014',
      d3: 'declared: x',
      d4: '',
    });
    expect(projected.checks).toEqual({ d1: false, d2: false, d3: false, d4: false });
  });
});

function ledgerRowFor(state: string): LedgerRow {
  return {
    index: 1,
    capability: 'write value gate',
    claim: 'product',
    state,
    d1: '\u2713',
    d2: '\u2713',
    d3: 'declared: x',
    d4: '\u2713',
    callers: '`packages/cortex-memory/src/admission.ts`',
    site: '`packages/cortex-core/src/value/value.ts`',
  };
}
