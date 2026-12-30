/**
 * Ingestion-side observation helpers.
 *
 * The legacy `TelemetrySink` (three event kinds, free-text detail) stays supported and unchanged;
 * this module adds the structured side: refusals are counted by closed reason, per format, so a
 * dashboard can separate "one broken row" from "every decoder refused the file".
 */

import type { CortexTelemetry, TelemetryValue } from '@agentix-e/cortex-core/observability';
import type { Refusal } from './spi/contracts.js';

/**
 * Records one counter observation per distinct refusal reason, with the number of refusals carrying
 * that reason. Free-text `detail` never becomes a label: only the closed `reason` does.
 */
export function recordRefusals(
  observer: CortexTelemetry,
  formatId: string | undefined,
  refusals: readonly Refusal[],
): void {
  if (refusals.length === 0) return;
  const counts = new Map<string, number>();
  for (const refusal of refusals) {
    counts.set(refusal.reason, (counts.get(refusal.reason) ?? 0) + 1);
  }
  for (const [reason, count] of counts) {
    const attributes: Record<string, TelemetryValue> = { 'cortex.refusal.reason': reason };
    if (formatId !== undefined) attributes['format.id'] = formatId;
    observer.recordMetric({
      name: 'cortex.ingestion.refusals',
      instrument: 'counter',
      value: count,
      unit: '{refusal}',
      attributes,
    });
  }
}
