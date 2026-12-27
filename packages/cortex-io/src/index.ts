/**
 * `@agentix-e/cortex-io` — the exchange layer of Cortex: extraction in, serialisation out.
 *
 * Two directions share one package because they share one contract. The ingestion side decodes
 * bytes into code-point-anchored chunks, rows and symbols, binds every unit to a physical anchor
 * and refuses what it cannot read with a named reason; the export side writes Cortex values into
 * the exchange syntaxes other tools read and negotiates which syntax an HTTP `Accept` header asks
 * for. Neither side judges semantics — every semantic verdict belongs to `@agentix-e/cortex-core`.
 *
 * The two barrels stay separate (`./ingestion/index.js`, `./export/index.js`) so a caller can see
 * which direction a symbol belongs to; this root barrel re-exports both for convenience.
 */

export * from './ingestion/index.js';
export * from './export/index.js';
