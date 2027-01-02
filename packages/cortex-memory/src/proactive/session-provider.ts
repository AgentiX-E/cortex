/**
 * The proactive session provider: the same retrieval surface as `CortexSessionProvider`.
 *
 * ## Why a thin factory instead of a second selector
 *
 * `CortexSessionProvider` already owns the selection rules the product uses — admission per
 * session, budget in turns or characters, optional turn-level trim, lexical relevance. A second
 * provider that re-implemented any of them would drift on the first edit and publish two different
 * orderings under resembling names. This factory therefore constructs the same provider and
 * re-exposes its members under the proactive name, so a host wiring the proactive profile gets an
 * object with the identical shape, the identical ordering and the identical budget behaviour.
 */

import {
  CortexSessionProvider,
  type CortexSessionProviderOptions,
  type ProviderHit,
  type ProviderIngestReport,
  type ProviderSession,
  type ProviderSearchOptions,
} from '../provider.js';

export interface ProactiveSessionProvider {
  readonly name: string;
  readonly build: 'none';
  ingest(sessions: readonly ProviderSession[]): Promise<ProviderIngestReport>;
  search(query: string, options: ProviderSearchOptions): Promise<readonly ProviderHit[]>;
  reset(): Promise<void>;
}

/** Create the proactive session provider with the shape of `CortexSessionProvider`. */
export function createProactiveSessionProvider(
  options: CortexSessionProviderOptions,
): ProactiveSessionProvider {
  const inner = new CortexSessionProvider(options);
  return {
    name: inner.name,
    build: inner.build,
    ingest: (sessions) => inner.ingest(sessions),
    search: (query, searchOptions) => inner.search(query, searchOptions),
    reset: () => inner.reset(),
  };
}
