# @agentix-e/cortex-playground

The portal over `cortex-ingestion` and the kernel: a closed component catalogue, the capability map
and idempotent human approvals.

Cortex reads an extraction as evidence, judges it in pure kernel functions and seals the result in a
certificate. This package is the human-facing side of that pipeline. It does not judge anything: it
validates what a generated view is allowed to draw, copies each capability ledger row into one
tile, and records a human approval exactly once.

## What it does not do

It does not choose components, compute scores or decide approvals. The portal never certifies, never
recomputes a ledger verdict and never hides a refused input behind a silent fallback: an unknown
component kind, an undeclared prop, markup characters in a text prop and an approval replayed under a
different payload are all refused by name.

## Install and use

```bash
pnpm add @agentix-e/cortex-playground @agentix-e/cortex-core
```

```ts
import {
  EMPTY_APPROVAL_STATE,
  applyApproval,
  capabilityTiles,
  renderComponent,
  signApproval,
} from '@agentix-e/cortex-playground';

const tiles = capabilityTiles([
  {
    index: 1,
    capability: 'write value gate',
    claim: 'product',
    state: '**product**',
    d1: '✓',
    d2: '✓',
    d3: 'declared: reads the memory own admitted facts',
    d4: '✓',
    callers: '`packages/cortex-memory/src/admission.ts`',
    site: '`packages/cortex-core/src/value/value.ts`',
  },
]);

const rendered = renderComponent({
  kind: 'panel',
  props: { title: 'Cortex capability map' },
  children: tiles.map((tile) => ({
    kind: 'badge',
    props: { text: `${tile.id} ${tile.label}`, tone: tile.state },
  })),
});

const token = signApproval(
  {
    id: 'approval-1',
    changeSetHash: 'a'.repeat(64),
    actor: 'reviewer@example.com',
    at: '2026-12-26T10:00:00Z',
    reason: 'reviewed the certificate bindings',
    decision: 'approve',
  },
  'host-held-key',
);
const first = applyApproval(EMPTY_APPROVAL_STATE, token, 'host-held-key');
const replay = applyApproval(first.ok ? first.state : EMPTY_APPROVAL_STATE, token, 'host-held-key');
void rendered;
void replay;
```

## The component catalogue

| kind | props (all required) | children |
| --- | --- | --- |
| `panel` | `title: string` | many |
| `metric` | `label: string`, `value: string` | none |
| `badge` | `text: string`, `tone: product \| instrument \| blocked \| gap` | none |
| `action` | `id: string`, `label: string`, `enabled: boolean` | none |

`validateComponent` collects every refusal in one verdict; `renderComponent` returns those refusals
and no HTML when the tree fails, and otherwise emits script-free HTML with every interpolation
escaped. Nodes may not nest deeper than four levels and a tree may not carry more than 64 nodes.

## The capability map and the approval queue

`capabilityTile` copies one `docs/PRODUCT-CAPABILITY-LEDGER.md` row into one tile: `id` is
`cap-<index>`, `label` is the row's capability, `state`/`gated` come from the state cell, `checks`
are the four tick cells and `site` is the row's site. `capabilityMapComponent` turns tiles into the
`panel` + `badge` tree, so the rendered HTML and the ledger row are the same fact.
`renderPortalPage` prints a standalone page with a denying Content Security Policy and no script.

`signApproval` seals an `approval`-tagged payload with `signEvidence` (HMAC-SHA256 over canonical
JSON); `verifyApprovalToken` checks shape, kind and signature with named problems; `applyApproval`
returns a new frozen state and treats an identical re-application as `replay: true` with the same
state object, while a second payload under an already-recorded id is refused as `conflict`.
