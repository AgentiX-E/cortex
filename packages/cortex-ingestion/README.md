# @agentix-e/cortex-ingestion

Anchored, format-agnostic extraction into `cortex-core`'s pure knowledge and ontology kernels.

Cortex separates two things that most pipelines fuse: deciding what a source _means_, and getting a
source into a shape a decision can be made about. This package is the second half. It decodes a
source's bytes into chunks with code-point spans, binds each chunk to a physical anchor (the source
digest, the graph, the file, the span), profiles tables from decoded row cells, and refuses — by
name — anything it will not hand on.

## What it does not do

It does not judge. No licensing, no admissibility, no contradiction resolution, no shape validation
happens here; those are pure functions in `@agentix-e/cortex-core` and `@agentix-e/cortex-core/ontology`.
A decoder that "cleans up" a value before anchoring it would make the evidence unreproducible, so
no decoder does.

## Install and use

```bash
pnpm add @agentix-e/cortex-ingestion @agentix-e/cortex-core
```

```ts
import { ingest } from '@agentix-e/cortex-ingestion';

declare function readBytes(uri: string): Promise<Uint8Array>;

const outcome = await ingest(
  { uri: 'lake/orders.csv', tenant: 'T', workspace: 'W' },
  { readSource: async (ref) => readBytes(ref.uri) },
);
if (outcome.ok) {
  const bundle = outcome.bundle; // chunks, anchors, table profile, refusals
  // hand bundle.chunks to cortex-core's kernels; every chunk carries { span, text, cells }
} else {
  console.error(outcome.refusals); // named reasons, never a throw
}
```

## Handing a bundle to the ontology kernels

`assembleLearning(bundle, config)` runs gate 1's document declaration and the ontology learning
chain in one call: `declareDocuments` → `extractCandidates` → `declareTypeSpace` / `typeClaims` →
`discoverEdges` → `cueProposal` → `admitLearning`. Every declaration is the caller's — stopwords,
the type space, the edge rules, and an optional external `proposal` — and a refusal names the stage
that produced it (`documents`, `candidates`, `types`, `rules`, `admission`) with the kernel's own
problem list or reason.

```ts
import { assembleLearning, ingest } from '@agentix-e/cortex-ingestion';
import type { EdgeRule, TermType } from '@agentix-e/cortex-core/ontology';

declare function readBytes(uri: string): Promise<Uint8Array>;

const types: readonly TermType[] = [
  { id: 'enzyme', label: 'Enzyme', cues: [{ kind: 'suffix', text: 'ase' }] },
];
const rules: readonly EdgeRule[] = [
  { id: 'is-kind-of', kind: 'subsumption', relation: 'rdfs:subClassOf', cues: ['is a kind of'] },
];

const outcome = await ingest(
  { uri: 'lake/enzymes.md', tenant: 'T', workspace: 'W' },
  { readSource: async (ref) => readBytes(ref.uri) },
);
if (outcome.ok) {
  const learned = assembleLearning(outcome.bundle, {
    candidates: { stopwords: ['is', 'a', 'kind', 'of'] },
    types,
    rules,
  });
  if (learned.ok) {
    // learned.learning.report.terms / .subsumption / .relations; fabricated is the literal 0
  } else {
    console.error(learned.refusal.stage, learned.refusal); // named stage, kernel reason
  }
}
```

The stopword list is a declaration, not a convenience: with `of` and `kind` left out, `kind of
protease` becomes a typed multi-word key that consumes the `is a kind of` cue, and the edge
silently disappears. Declare the vocabulary your corpus should be read with.

## Built-in formats

| format       | chunk unit                                | cells                                    | notes                                                   |
| ------------ | ----------------------------------------- | ---------------------------------------- | ------------------------------------------------------- |
| `markdown`   | heading-delimited section (preamble kept) | —                                        | heading and level are labels                            |
| `csv`        | header + one per row                      | header → value                           | a row with the wrong field count is refused, not padded |
| `jsonl`      | one per object line                       | flat scalars; nested values as JSON text | an invalid line is refused by line number               |
| `transcript` | one per `role: text` turn                 | —                                        | role from the closed vocabulary is a label              |

## Adapters as a contract

`createRegistry()` holds adapters by `(formatId, version)`; `register` refuses a collision, `override`
replaces a named entry, `resolve` refuses an unknown or ambiguous request. A host adapter goes
through the same validation and the same `ingest` path as a built-in one.

## Refusals

Data problems never throw. Every non-value exit is `{ reason, detail }` with `reason` from a closed
vocabulary (`empty`, `no-detector`, `signature-mismatch`, `decode-failed`, `duplicate-chunk-id`,
`span-text-mismatch`, `read-failed`, `invalid-entry`, `duplicate-format`, `ambiguous-format`,
`unknown-format`).
