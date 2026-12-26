/**
 * The adapter registry: one table keyed by `(formatId, version)`, with refusal-driven registration.
 *
 * ## Why `override` is a separate verb from `register`
 *
 * A host replacing a built-in decoder is a deliberate act with a different failure mode from a
 * first registration. `register` on a key that already exists is a *collision* — two callers who
 * both believed they were adding a format — and gets refused as `duplicate-format` rather than
 * silently winning by import order. `override` names the replacement, and is refused when there is
 * nothing to replace.
 *
 * ## Why resolving without a version can refuse
 *
 * "Give me the csv adapter" is unambiguous while one version of `csv` is registered and ambiguous
 * the moment a second one lands. Picking the newest would be a guess about which the caller meant,
 * and the caller cannot see the guess in its output. `ambiguous-format` makes the caller name the
 * version it wants instead of inheriting whichever one happened to sort last.
 */

import type {
  AdapterEntry,
  AdapterRegistryLike,
  Decoder,
  FormatDetector,
  FormatId,
  Refusal,
  ResolvedAdapter,
} from '../spi/contracts.js';

type Stored = {
  readonly key: string;
  readonly formatId: FormatId;
  readonly version: string;
  readonly detector?: FormatDetector;
  readonly decoder: Decoder;
  readonly connector?: AdapterEntry['connector'];
  readonly binding?: AdapterEntry['binding'];
};

function keyOf(formatId: FormatId, version: string): string {
  return `${formatId}@${version}`;
}

/** Runtime guard: an entry is only storable when a decoder with a format and a version is present. */
function validate(entry: unknown): Refusal | undefined {
  if (typeof entry !== 'object' || entry === null) {
    return { reason: 'invalid-entry', detail: 'adapter entry is not an object' };
  }
  const candidate = entry as Partial<AdapterEntry>;
  const decoder = candidate.decoder;
  if (decoder === undefined) {
    return { reason: 'invalid-entry', detail: 'adapter entry carries no decoder' };
  }
  if (typeof decoder.formatId !== 'string' || decoder.formatId.trim() === '') {
    return { reason: 'invalid-entry', detail: 'decoder.formatId must be a non-empty string' };
  }
  if (typeof decoder.version !== 'string' || decoder.version.trim() === '') {
    return { reason: 'invalid-entry', detail: 'decoder.version must be a non-empty string' };
  }
  const detector = candidate.detector;
  if (detector !== undefined) {
    if (
      typeof detector.id !== 'string' ||
      detector.id.trim() === '' ||
      typeof detector.version !== 'string' ||
      detector.version.trim() === ''
    ) {
      return {
        reason: 'invalid-entry',
        detail: 'detector.id and detector.version must be non-empty strings',
      };
    }
  }
  return undefined;
}

function store(entry: AdapterEntry): Stored {
  const decoder = entry.decoder as Decoder;
  return {
    key: keyOf(decoder.formatId, decoder.version),
    formatId: decoder.formatId,
    version: decoder.version,
    decoder,
    ...(entry.detector === undefined ? {} : { detector: entry.detector }),
    ...(entry.connector === undefined ? {} : { connector: entry.connector }),
    ...(entry.binding === undefined ? {} : { binding: entry.binding }),
  };
}

/** Create a registry from optional entries, in order; a refused entry throws with its reason. */
export function createRegistry(entries: readonly AdapterEntry[] = []): AdapterRegistryLike {
  const table = new Map<string, Stored>();
  const registry: AdapterRegistryLike = {
    register(entry) {
      const problem = validate(entry);
      if (problem !== undefined) return { ok: false, refusal: problem };
      const decoder = entry.decoder as Decoder;
      const key = keyOf(decoder.formatId, decoder.version);
      if (table.has(key)) {
        return {
          ok: false,
          refusal: {
            reason: 'duplicate-format',
            detail: `format ${key} is already registered; use override to replace it`,
          },
        };
      }
      table.set(key, store(entry));
      return { ok: true, value: entry };
    },
    override(entry) {
      const problem = validate(entry);
      if (problem !== undefined) return { ok: false, refusal: problem };
      const decoder = entry.decoder as Decoder;
      const key = keyOf(decoder.formatId, decoder.version);
      if (!table.has(key)) {
        return {
          ok: false,
          refusal: {
            reason: 'unknown-format',
            detail: `format ${key} is not registered; there is nothing to override`,
          },
        };
      }
      table.set(key, store(entry));
      return { ok: true, value: entry };
    },
    resolve(formatId, version) {
      if (version !== undefined) {
        const found = table.get(keyOf(formatId, version));
        if (found === undefined) {
          return {
            ok: false,
            refusal: {
              reason: 'unknown-format',
              detail: `format ${formatId}@${version} is not registered`,
            },
          };
        }
        return { ok: true, value: resolved(found) };
      }
      const candidates = [...table.values()].filter((stored) => stored.formatId === formatId);
      if (candidates.length === 0) {
        return {
          ok: false,
          refusal: { reason: 'unknown-format', detail: `format ${formatId} is not registered` },
        };
      }
      const only = candidates.length === 1 ? candidates[0] : undefined;
      if (only === undefined) {
        const versions = candidates
          .map((stored) => stored.version)
          .sort()
          .join(', ');
        return {
          ok: false,
          refusal: {
            reason: 'ambiguous-format',
            detail: `format ${formatId} has several versions registered (${versions}); name one`,
          },
        };
      }
      return { ok: true, value: resolved(only) };
    },
    detectors() {
      const found: FormatDetector[] = [];
      for (const stored of sortedRows(table)) {
        if (stored.detector !== undefined) found.push(stored.detector);
      }
      return found;
    },
    capabilities() {
      return sortedRows(table).map((stored) => ({
        formatId: stored.formatId,
        version: stored.version,
        capabilities: [...stored.decoder.capabilities],
        hasDetector: stored.detector !== undefined,
        hasConnector: stored.connector !== undefined,
        hasBinding: stored.binding !== undefined,
      }));
    },
  };

  for (const entry of entries) {
    const outcome = registry.register(entry);
    if (!outcome.ok) {
      throw new Error(
        `cortex-ingestion registry: ${outcome.refusal.reason}: ${outcome.refusal.detail}`,
      );
    }
  }
  return registry;
}

/** Stored entries in a deterministic order: format identifier, then version. */
function sortedRows(table: Map<string, Stored>): Stored[] {
  return [...table.values()].sort(compareRows);
}

/**
 * Order two registrations by format identifier, then version, using code-unit order.
 *
 * There is no equality arm: the table is keyed by `formatId@version`, so two entries that compare
 * here are never the same pair. A `return 0` for that case would be a branch no input reaches.
 */
function compareRows(left: Stored, right: Stored): number {
  if (left.formatId !== right.formatId) return left.formatId < right.formatId ? -1 : 1;
  return left.version < right.version ? -1 : 1;
}

function resolved(stored: Stored): ResolvedAdapter {
  return {
    formatId: stored.formatId,
    version: stored.version,
    decoder: stored.decoder,
    ...(stored.detector === undefined ? {} : { detector: stored.detector }),
    ...(stored.connector === undefined ? {} : { connector: stored.connector }),
    ...(stored.binding === undefined ? {} : { binding: stored.binding }),
  };
}
