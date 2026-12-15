/**
 * Benchmark domains registered beside the kernel's own inventory, without rewriting it.
 *
 * `capabilities.ts` carries a closed ledger of the kernel's benchmarks (`BENCHMARKS`, 19 ids) and
 * its capabilities (101 rows), each validated against the other. A host with its own authoritative
 * suites needs to register them for dispatch and for comparability records, and doing that by
 * appending to the kernel's ledger would change the denominator every validation multiplies
 * against. The two registries answer different questions: the kernel's inventory says what *this
 * kernel* is measured on; a domain sidecar says what a *host* measures with the kernel linked in.
 *
 * So this is a typed registration, not an extension of the ledger. It reads no `BENCHMARKS` row,
 * touches no `ONTOLOGY_CAPABILITIES` row and computes no capability census; the rows are frozen
 * copies sorted by id so the same entries in any order produce the same value.
 *
 * Duplicate ids are not silently collapsed: the rows are registered as given, and a duplicate is
 * visible as two rows with one id. Detecting that is `rows.length - new Set(rows.map(r => r.id)).size`,
 * which a host's gate can assert is zero without this function hiding the input it was given.
 */

import { codePointCompare } from './terms.js';

/** The dispatch tier a suite runs in. Offline means the declared property suite runs in-process. */
export type DomainTier = 'offline' | 'runner';

/** One benchmark a domain registers. The six-tuple's remaining fields are recorded elsewhere. */
export type DomainEntry = {
  readonly id: string;
  readonly domain: string;
  readonly metric: string;
  readonly tier: DomainTier;
};

/** A registered row. A row is the entry it was declared from, frozen. */
export type DomainRow = DomainEntry;

/** The sidecar reading: sorted rows, the distinct domain names, and the per-tier census. */
export type BenchmarkDomains = Readonly<{
  rows: readonly DomainRow[];
  domains: readonly string[];
  byTier: Readonly<Record<DomainTier, number>>;
}>;

function compareRows(a: DomainEntry, b: DomainEntry): number {
  return (
    codePointCompare(a.id, b.id) ||
    codePointCompare(a.domain, b.domain) ||
    codePointCompare(a.metric, b.metric) ||
    codePointCompare(a.tier, b.tier)
  );
}

/**
 * Register a domain's benchmark entries as a frozen sidecar.
 *
 * Rows are copied and sorted by `(id, domain, metric, tier)` under `codePointCompare`; `domains`
 * is the distinct domain set in that same order; `byTier` always carries both keys, so a domain
 * with no offline suites reads `{ runner: n, offline: 0 }` rather than a missing property.
 */
export function declareBenchmarkDomain(entries: readonly DomainEntry[]): BenchmarkDomains {
  const rows = Object.freeze(
    [...entries].sort(compareRows).map((entry) =>
      Object.freeze({
        id: entry.id,
        domain: entry.domain,
        metric: entry.metric,
        tier: entry.tier,
      }),
    ),
  ) as readonly DomainRow[];

  const domains = Object.freeze([...new Set(rows.map((row) => row.domain))].sort(codePointCompare));

  let runner = 0;
  let offline = 0;
  for (const row of rows) {
    if (row.tier === 'runner') runner += 1;
    else offline += 1;
  }

  return Object.freeze({
    rows,
    domains,
    byTier: Object.freeze({ runner, offline }),
  });
}
