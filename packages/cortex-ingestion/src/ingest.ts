/**
 * `ingest`: read one source, detect its format, decode it into anchored chunks, and profile a table
 * when the rows carry cells. This is the only place in the package that awaits a host port, and the
 * only place that decides the order of the steps below.
 *
 * ## What an outcome means
 *
 * `ok: true` means a bundle exists with at least one chunk, which may still carry per-chunk refusals
 * (a CSV with one broken row is a bundle with a refusal, not a failed bundle). `ok: false` means no
 * chunk survived, and the refusals say why — a caller that treats the two the same will certify an
 * empty bundle, and one that treats every refusal as fatal will discard a table over one bad line.
 *
 * ## Why the highest-confidence probe wins
 *
 * Two detectors can accept the same bytes: a two-line `user: …` transcript also parses as a
 * two-column CSV. Registration order would then decide the format by accident. Confidence is the
 * declaration each detector makes about its own evidence, so the pick is by that number — and a tie
 * goes to the earlier registration, which is at least a rule the caller can read off the registry.
 */

import type {
  AdapterRegistryLike,
  FormatDetector,
  IngestionPorts,
  NormalisedChunk,
  PhysicalAnchor,
  ProbeResult,
  Refusal,
  SourceHint,
  SourceRef,
  TelemetryEvent,
} from './spi/contracts.js';
import { refuse } from './adapters/shared.js';
import { anchorFor, checkSpanText, sourceHash } from './anchors/anchor.js';
import { profileTable, type TableCatalog } from './catalog/catalog.js';
import { createBuiltinRegistry } from './registry/builtin.js';

/** What a successful ingestion produces: chunks, the anchors that bind them, and any brought refusals. */
export type IngestionBundle = {
  readonly ref: SourceRef;
  readonly sourceHash: string;
  readonly formatId: string;
  readonly formatVersion: string;
  readonly chunks: readonly NormalisedChunk[];
  readonly anchors: readonly PhysicalAnchor[];
  readonly table?: TableCatalog;
  readonly refusals: readonly Refusal[];
};

/** The outcome of one ingestion: a bundle, or the refusals that left nothing to bundle. */
export type IngestionOutcome =
  | { readonly ok: true; readonly bundle: IngestionBundle }
  | { readonly ok: false; readonly refusals: readonly Refusal[] };

type Picked =
  | { readonly ok: true; readonly formatId: string; readonly version: string }
  | { readonly ok: false; readonly refusal: Refusal };

type Accepted = Extract<ProbeResult, { ok: true }>;

function record(ports: IngestionPorts, event: TelemetryEvent): void {
  ports.telemetry?.record(event);
}

function fail(ports: IngestionPorts, refusals: readonly Refusal[]): IngestionOutcome {
  record(ports, {
    kind: 'refusal',
    refusals: refusals.length,
    detail: refusals.map((one) => one.reason).join(','),
  });
  return { ok: false, refusals };
}

/** Probe every detector and pick the highest-confidence acceptance; ties keep registration order. */
function pickDetector(
  detectors: readonly FormatDetector[],
  bytes: Uint8Array,
  hint: SourceHint,
  uri: string,
): Picked {
  let best: Accepted | undefined;
  for (const detector of detectors) {
    const probed = detector.probe(bytes, hint);
    if (!probed.ok) continue;
    if (best === undefined || probed.confidence > best.confidence) best = probed;
  }
  if (best === undefined) {
    return {
      ok: false,
      refusal: refuse(
        'no-detector',
        `${uri} was not recognised by any of ${detectors.length} detectors`,
      ),
    };
  }
  return { ok: true, formatId: best.formatId, version: best.version };
}

/** Ingest one source through the host's read boundary and the registry's decoders. */
export async function ingest(ref: SourceRef, ports: IngestionPorts): Promise<IngestionOutcome> {
  let bytes: Uint8Array;
  try {
    bytes = await ports.readSource(ref);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail(ports, [refuse('read-failed', `cannot read ${ref.uri}: ${detail}`)]);
  }
  if (bytes.length === 0) {
    return fail(ports, [refuse('empty', `${ref.uri} has no bytes`)]);
  }
  const hash = sourceHash(bytes);
  const registry: AdapterRegistryLike = ports.adapters ?? createBuiltinRegistry();
  const fileName = ref.uri.split('/').pop() as string;
  const hint: SourceHint = { uri: ref.uri, fileName };
  const picked = pickDetector(registry.detectors(), bytes, hint, ref.uri);
  if (!picked.ok) return fail(ports, [picked.refusal]);
  record(ports, { kind: 'probe', formatId: picked.formatId });
  const resolved = registry.resolve(picked.formatId, picked.version);
  if (!resolved.ok) return fail(ports, [resolved.refusal]);

  const decoded = resolved.value.decoder.decode(
    { ref, bytes },
    { sourceHash: hash, graph: ref.uri, fileName },
  );
  const refusals: Refusal[] = [...decoded.refusals];
  const chunks: NormalisedChunk[] = [];
  const anchors: PhysicalAnchor[] = [];
  const seen = new Set<string>();
  for (const chunk of decoded.chunks) {
    if (seen.has(chunk.id)) {
      refusals.push(refuse('duplicate-chunk-id', `chunk id ${chunk.id} appears more than once`));
      continue;
    }
    const problem = checkSpanText(chunk);
    if (problem !== undefined) {
      refusals.push(problem);
      continue;
    }
    seen.add(chunk.id);
    chunks.push(chunk);
    anchors.push(anchorFor(hash, ref.uri, chunk.span, ref.uri));
  }

  const rowChunks = chunks.filter(
    (chunk): chunk is NormalisedChunk & { readonly cells: Readonly<Record<string, string>> } =>
      chunk.kind === 'row' && chunk.cells !== undefined,
  );
  const table =
    rowChunks.length === 0
      ? undefined
      : profileTable(
          fileName,
          hash,
          rowChunks.map((chunk) => chunk.cells),
        );

  record(ports, {
    kind: 'decode',
    formatId: picked.formatId,
    chunks: chunks.length,
    refusals: refusals.length,
  });
  if (chunks.length === 0) {
    return fail(
      ports,
      refusals.length > 0
        ? refusals
        : [refuse('decode-failed', `${fileName}: decoder produced no chunks`)],
    );
  }
  const bundle: IngestionBundle = {
    ref,
    sourceHash: hash,
    formatId: resolved.value.formatId,
    formatVersion: resolved.value.version,
    chunks,
    anchors,
    ...(table === undefined ? {} : { table }),
    refusals,
  };
  return { ok: true, bundle };
}
