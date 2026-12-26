/**
 * The capability map: the portal's projection of the product capability ledger.
 *
 * The ledger (`docs/PRODUCT-CAPABILITY-LEDGER.md`) is the single record of what the repository can
 * sell, what exists only to be measured, and what neither has. The portal does not recompute any
 * verdict — it reads one ledger row per tile and copies the row's own fields, so a tile cannot
 * disagree with the row it came from. Every mapping decision here is therefore structural: the id is
 * derived from the row number, the state is the ledger's state cell normalised from Markdown, the
 * gate flag is whether that cell says `(gated)`, and the four checks are whether each check cell is
 * the tick the ledger prints.
 */

import type { TreeNode } from './components.js';

/** The four states a ledger row can carry. Mirrors the four ledger states by name. */
export const CAPABILITY_STATES = ['product', 'instrument', 'blocked', 'gap'] as const;

/** One capability state. */
export type CapabilityState = (typeof CAPABILITY_STATES)[number];

/** One parsed ledger row, field for field as the committed table prints it. */
export type LedgerRow = {
  readonly index: number;
  readonly capability: string;
  readonly claim: string;
  readonly state: string;
  readonly d1: string;
  readonly d2: string;
  readonly d3: string;
  readonly d4: string;
  readonly callers: string;
  readonly site: string;
};

/** One tile of the capability map. Every field is copied from, or derived from, one ledger row. */
export type CapabilityTile = {
  readonly id: string;
  readonly label: string;
  readonly state: CapabilityState;
  readonly gated: boolean;
  readonly checks: {
    readonly d1: boolean;
    readonly d2: boolean;
    readonly d3: boolean;
    readonly d4: boolean;
  };
  readonly site: string;
};

const GATED = /\(gated\)/;
const CHECK = '\u2713';

const STATE_BY_LABEL: Readonly<Record<string, CapabilityState>> = Object.freeze({
  product: 'product',
  instrument: 'instrument',
  blocked: 'blocked',
  gap: 'gap',
});

function capabilityStateOf(cell: string): CapabilityState {
  const label = cell.replaceAll('*', '').replace(GATED, '').trim();
  const state = STATE_BY_LABEL[label];
  if (state === undefined) {
    throw new Error(`unrecognised ledger state cell: "${cell}"`);
  }
  return state;
}

function isCheck(cell: string): boolean {
  return cell.trim() === CHECK;
}

/** Project one ledger row to one tile without changing what the row says. */
export function capabilityTile(row: LedgerRow): CapabilityTile {
  return Object.freeze({
    id: `cap-${String(row.index)}`,
    label: row.capability,
    state: capabilityStateOf(row.state),
    gated: GATED.test(row.state),
    checks: Object.freeze({
      d1: isCheck(row.d1),
      d2: isCheck(row.d2),
      d3: isCheck(row.d3),
      d4: isCheck(row.d4),
    }),
    site: row.site,
  });
}

/** Project every ledger row, in ledger order. */
export function capabilityTiles(rows: readonly LedgerRow[]): readonly CapabilityTile[] {
  return Object.freeze(rows.map(capabilityTile));
}

/**
 * The tree that displays the map, rendered through the closed component catalogue.
 *
 * One badge per tile, its tone the ledger state, carries the derived id and label. Composing the map
 * as a component tree is what makes the rendered tile and the ledger row the same fact: the HTML the
 * portal prints for a tile is `renderComponent` over this tree, not a second template.
 */
export function capabilityMapComponent(tiles: readonly CapabilityTile[]): TreeNode {
  return {
    kind: 'panel',
    props: { title: 'Cortex capability map' },
    children: tiles.map((tile) => ({
      kind: 'badge',
      props: {
        text: `${tile.id} ${tile.label}${tile.gated ? ' (gated)' : ''}`,
        tone: tile.state,
      },
    })),
  };
}
