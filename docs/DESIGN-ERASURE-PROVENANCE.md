# Erasure through layers, provenance, and the layer trace/quota contract

**Status:** implemented (T4 of `PLAN-TENCENTDB-AGENT-MEMORY-ADOPTION` in `cortex-docs`). Packages:
`@agentix-e/cortex-core` (`triage/erasure.ts`, `triage/card.ts`), `@agentix-e/cortex-memory`
(`layers.ts`, `layer-model.ts`, `layer-store.ts`, `layer-trace.ts`, `disclosure/session.ts`). No paid reading exists
for this document.

## 1. What this contract decides

1. **A derived layer is erased by the same command as the turn it came from.** L2 summaries and L3
   profiles are surfaces of `DisclosureSession`'s erasure census; `forget()` reports how many of
   each it removed, and `verifyErasure` asks the same surfaces how many copies remain.
2. **Every derived record carries provenance and no source snapshot.** A record names the L0 turn
   ids it came from, the atom ids an L3 slot printed, its producer version, the digest of the
   producer prompt, and the tokenizer identity that selected its bytes — never a copy of the turns.
3. **Observability is a contract, not an exporter.** A layer call reports a content-free event
   (layer, producer, outcome, duration, characters, retryability) to a sink a deployment may hand to
   OTel or any other collector, and the product ships no vendor binding.
4. **A quota refuses before the call.** A call over a declared ceiling gets a structured
   `LayerError { kind: 'budget', retryable: false }` and never reaches the producer.

## 2. Provenance on a derived record

```ts
export interface DerivedRecord {
  readonly layer: 'l1' | 'l2' | 'l3';
  readonly key: string;                    // session id (L2) or atom kind (L3)
  readonly text: string;
  readonly sourceTurnIds: readonly string[]; // non-empty; checked against the request (L2)
  readonly promptVersion: string | null;   // part of the memo key
  readonly promptDigest: string;           // FNV-1a of the producer prompt, never the text
  readonly isolation: IsolationContext;    // full scope; assertIsolation on construction
  readonly tokenizerId: string;
  readonly tokenizerVersion: string;
}
```

- `promptDigest` hashes the producer prompt or selection rule (`extractive-v1:turn-order-until-char-ceiling`,
  `${profileVersion}:${kinds.join(',')}` for the fold, or `${promptVersion}:${systemPrompt}` for the
  model producer, whose default version names the model). An artifact can tell two producer prompts
  apart without storing either.
- `createLazySessionSummaries` refuses a producer record whose `promptDigest` is blank, whose
  `isolation` does not equal the request scope field-for-field, or whose provenance names a turn the
  request did not supply.
- `isolation` is the single tenancy predicate every storage backend uses (`rowMatchesIsolation`);
  the in-memory surfaces call `assertIsolation` on `put` and `assertIsolationFilter` on `get`/`list`.

## 3. Erasure through the census

`ErasureRecord.removed` now has eleven surfaces; the last two are the layered ones:

| surface | owner | matched by |
| --- | --- | --- |
| `summaries` | `createLayeredSummaryStore` (`TextEraser`) | text substring, provenance turn id, session key |
| `profiles` | `createLayeredProfileStore` (`TextEraser`) | text substring, provenance turn id, profile slot key |

`DisclosureSessionOptions` accepts `summaries` and `profiles`; the constructor forwards them to
`CardQueue`, which asks each `held(texts)` in the consent prompt (`erasureWarning` names both) and
each `forget(texts)` in the erasure itself, beside `vectors`, `turns` and `atoms`. `verifyErasure`
asks every attached eraser again after the fact, so a surface the boundary was not handed is reported
as unreachable rather than assumed empty. Both counts are zero for a session that was handed neither.

Why both measures match provenance ids and keys as well as wording: a record keeps turn ids and never
the turns, so an erasure naming a turn id reaches the summary derived from it even when the summary
paraphrased or compressed the text.

## 4. The trace and quota contract

```ts
export type LayerTraceEvent = {
  readonly layer: MemoryLayer;
  readonly producer: string;
  readonly outcome: 'ok' | 'timeout' | 'budget' | 'provider' | 'refused';
  readonly durationMs: number;
  readonly chars: number;
  readonly retryable: boolean | null;   // null on success
};

export type LayerQuotaLimits = {
  readonly maxCalls: number;
  readonly maxChars: number;
  readonly maxCostCny?: number;
};
```

`createLayerTrace({ quota?, onEvent? })` returns `admit`, `complete`, `usage` and `events`:

- `admit({ layer, producer, chars, costCny? })` reserves one call **before** the producer runs and
  returns `null` when admitted or a `LayerError` (`kind: 'budget'`, `retryable: false`, detail naming
  the ceiling) when the call would cross `maxCalls`, `maxChars` or `maxCostCny`. A refused admission
  does not count as a call.
- `complete({ layer, producer, outcome, durationMs, chars })` records and freezes the event and hands
  it to `onEvent`. Events carry no text, no id and no key: they describe what a call did, not what it
  read.
- `createLazySessionSummaries({ ..., trace })` admits the request (input characters of the turns)
  before calling the producer and completes with the delivered summary's characters on success, or
  with the failure kind (`timeout`, `budget`, `provider`, `refused`) and zero characters.

The quota is the same class of object as `SpendCap`: a declared ceiling whose refusal is data. A
deployment that wants a cost ceiling passes its own `costCny` estimate; the product carries no rate
constant of its own.

## 5. Browser axis

Every module here is pure TypeScript with no Node builtin: `layers.ts`, `layer-store.ts`,
`layer-trace.ts` and `tokenizer.ts` import only types and pure functions, so the browser entry guard
and bundle guards see them through the existing `@agentix-e/cortex-memory` and
`@agentix-e/cortex-core` entries. The `./isolation` sub-path added for T1 remains the import used by
the storage packages; the layered modules import isolation types from that sub-path.

## 6. What this document refuses

| refusal | reason |
| --- | --- |
| storing a copy of the turns or a body snapshot in a derived record | provenance ids are enough to erase and audit; a snapshot is a second copy the census must then chase |
| a content-bearing trace event | an event log that carries wording is a third store outside the erasure protocol |
| a quota checked after the call | a ceiling that cannot refuse the crossing call is a report, not a quota |
| an exporter dependency in the core packages | the sink is a caller-supplied function; vendoring OTel would put I/O and a version axis in a zero-I/O package |
| registering the surface only in the store's own tests | the boundary is what erases; a store that erases itself proves nothing about `DisclosureSession` |
