/**
 * The no-script observation page: what a host's telemetry recorded, filtered and aggregated.
 *
 * The page is one static document like every other playground page: no script runs under the
 * studio's Content Security Policy, an ordinary GET form submits the filter back to
 * `/observability`, and the server re-renders the tables from the bounded buffer's snapshot. The
 * three sections mirror the contract's three signals; dimensions travel as `key=value` columns so
 * a reader can see which host tags a record carried.
 */

import type {
  CortexAttributes,
  LogRecord,
  MetricRecord,
  SpanRecord,
} from '@agentix-e/cortex-core/observability';
import { escapeHtml } from './components.js';
import { PORTAL_STYLE } from './portal.js';
import { STUDIO_CSP } from './studio.js';
import {
  aggregateMetrics,
  type AggregationRow,
  type ObservabilityFilter,
  type ObservabilitySignal,
  type ObservabilitySnapshot,
} from './observability.js';

/** What the page's GET form accepts; strings are kept raw so a bad value is echoed, not thrown. */
export type ObservabilityQuery = {
  readonly signal?: string | undefined;
  readonly name?: string | undefined;
  readonly key?: string | undefined;
  readonly value?: string | undefined;
  readonly status?: string | undefined;
  /** Metric name to aggregate by `group`; absent lists one summary row per metric. */
  readonly agg?: string | undefined;
  /** Attribute key whose values group the aggregated metric rows. */
  readonly group?: string | undefined;
};

/** Parses a query string into {@link ObservabilityQuery}; unknown parameters are ignored. */
export function observabilityQueryOf(params: URLSearchParams): ObservabilityQuery {
  const read = (name: string): string | undefined => {
    const value = params.get(name);
    return value === null || value === '' ? undefined : value;
  };
  return {
    ...(read('signal') === undefined ? {} : { signal: read('signal') }),
    ...(read('name') === undefined ? {} : { name: read('name') }),
    ...(read('key') === undefined ? {} : { key: read('key') }),
    ...(read('value') === undefined ? {} : { value: read('value') }),
    ...(read('status') === undefined ? {} : { status: read('status') }),
    ...(read('agg') === undefined ? {} : { agg: read('agg') }),
    ...(read('group') === undefined ? {} : { group: read('group') }),
  };
}

function signalOf(raw: string | undefined): ObservabilitySignal | undefined {
  return raw === 'spans' || raw === 'metrics' || raw === 'logs' ? raw : undefined;
}

/** The form filter derived from a query: unknown signal names are ignored rather than echoed. */
export function observabilityFilterOf(query: ObservabilityQuery): ObservabilityFilter {
  return {
    ...(signalOf(query.signal) === undefined ? {} : { signal: signalOf(query.signal) }),
    ...(query.name === undefined ? {} : { name: query.name }),
    ...(query.key === undefined ? {} : { key: query.key }),
    ...(query.value === undefined ? {} : { value: query.value }),
    ...(query.status === undefined ? {} : { status: query.status }),
  };
}

/** Sorted `key=value` pairs of an attribute bag, escaped for HTML. */
function attributesText(attributes: CortexAttributes): string {
  const keys = Object.keys(attributes).sort();
  if (keys.length === 0) return '—';
  return keys.map((key) => `${escapeHtml(key)}=${escapeHtml(String(attributes[key]))}`).join(' ');
}

function durationOf(span: SpanRecord): string {
  return `${span.endAt - span.startAt} ms`;
}

function spansTable(spans: readonly SpanRecord[]): string {
  if (spans.length === 0) return '<p class="pg-empty">No spans recorded.</p>';
  const rows = spans
    .map(
      (span) =>
        '<tr>' +
        `<td>${escapeHtml(span.name)}</td>` +
        `<td>${escapeHtml(span.status)}</td>` +
        `<td>${escapeHtml(durationOf(span))}</td>` +
        `<td><code>${escapeHtml(span.context.traceId)}</code></td>` +
        `<td>${attributesText(span.attributes)}</td>` +
        '</tr>',
    )
    .join('');
  return (
    '<table class="pg-table"><thead><tr><th>Name</th><th>Status</th><th>Duration</th>' +
    `<th>Trace</th><th>Attributes</th></tr></thead><tbody>${rows}</tbody></table>`
  );
}

function aggregationTable(metrics: readonly MetricRecord[], query: ObservabilityQuery): string {
  // An explicit `agg` names one metric and optional `group` key; without it every metric name
  // gets its own one-row summary so the table is still informative on a bare visit.
  if (query.agg !== undefined) {
    const rows = aggregateMetrics(metrics, {
      name: query.agg,
      ...(query.group === undefined ? {} : { key: query.group }),
    });
    if (rows.length === 0) return '<p class="pg-empty">No metric matches that aggregation.</p>';
    const body = rows
      .map(
        (row) =>
          '<tr>' +
          `<td>${escapeHtml(row.group)}</td>` +
          `<td>${String(row.count)}</td>` +
          `<td>${String(row.sum)}</td>` +
          `<td>${String(row.min)}</td>` +
          `<td>${String(row.max)}</td>` +
          '</tr>',
      )
      .join('');
    return (
      '<table class="pg-table"><thead><tr><th>Group</th><th>Count</th><th>Sum</th>' +
      `<th>Min</th><th>Max</th></tr></thead><tbody>${body}</tbody></table>`
    );
  }
  const names = [...new Set(metrics.map((row) => row.name))].sort();
  if (names.length === 0) return '<p class="pg-empty">No metrics recorded.</p>';
  const body = names
    .map((name) => {
      // `names` came from `metrics`, so the aggregation of one present name has exactly one row.
      const row = aggregateMetrics(metrics, { name })[0] as AggregationRow;
      return (
        '<tr>' +
        `<td>${escapeHtml(name)}</td>` +
        `<td>${String(row.count)}</td>` +
        `<td>${String(row.sum)}</td>` +
        `<td>${String(row.min)}</td>` +
        `<td>${String(row.max)}</td>` +
        '</tr>'
      );
    })
    .join('');
  return (
    '<table class="pg-table"><thead><tr><th>Metric</th><th>Count</th><th>Sum</th>' +
    `<th>Min</th><th>Max</th></tr></thead><tbody>${body}</tbody></table>`
  );
}

function metricsTable(metrics: readonly MetricRecord[]): string {
  if (metrics.length === 0) return '<p class="pg-empty">No metric observations.</p>';
  const rows = metrics
    .map(
      (metric) =>
        '<tr>' +
        `<td>${escapeHtml(metric.name)}</td>` +
        `<td>${escapeHtml(metric.instrument)}</td>` +
        `<td>${String(metric.value)} ${escapeHtml(metric.unit)}</td>` +
        `<td>${attributesText(metric.attributes)}</td>` +
        `<td>${metric.scope?.attributes === undefined ? '—' : attributesText(metric.scope.attributes)}</td>` +
        '</tr>',
    )
    .join('');
  return (
    '<table class="pg-table"><thead><tr><th>Name</th><th>Instrument</th><th>Value</th>' +
    `<th>Attributes</th><th>Host dimensions</th></tr></thead><tbody>${rows}</tbody></table>`
  );
}

function logsTable(logs: readonly LogRecord[]): string {
  if (logs.length === 0) return '<p class="pg-empty">No log records.</p>';
  const rows = logs
    .map(
      (record) =>
        '<tr>' +
        `<td>${escapeHtml(record.severity)}</td>` +
        `<td>${escapeHtml(record.body)}</td>` +
        `<td>${attributesText(record.attributes)}</td>` +
        `<td>${record.scope?.attributes === undefined ? '—' : attributesText(record.scope.attributes)}</td>` +
        '</tr>',
    )
    .join('');
  return (
    '<table class="pg-table"><thead><tr><th>Severity</th><th>Body</th><th>Attributes</th>' +
    `<th>Host dimensions</th></tr></thead><tbody>${rows}</tbody></table>`
  );
}

function option(value: string, label: string, selected: string | undefined): string {
  const mark = selected === value ? ' selected' : '';
  return `<option value="${escapeHtml(value)}"${mark}>${escapeHtml(label)}</option>`;
}

/**
 * Renders the observation page for one snapshot and query.
 *
 * `filtered` is the snapshot after `observabilityFilterOf(query)` was applied; passing it in keeps
 * the filter semantics in one place (`observability.ts`) and this function purely presentational.
 */
export function renderObservabilityPage(
  snapshot: ObservabilitySnapshot,
  filtered: ObservabilitySnapshot,
  query: ObservabilityQuery = {},
): string {
  const form =
    '<section class="pg-panel">' +
    '<h2>Filter</h2>' +
    '<form method="get" action="/observability">' +
    '<p><label>Signal <select name="signal">' +
    option('', 'all', query.signal) +
    option('spans', 'spans', query.signal) +
    option('metrics', 'metrics', query.signal) +
    option('logs', 'logs', query.signal) +
    '</select></label> ' +
    `<label>Name <input type="text" name="name" value="${escapeHtml(query.name ?? '')}"></label> ` +
    `<label>Dimension key <input type="text" name="key" value="${escapeHtml(query.key ?? '')}"></label> ` +
    `<label>Dimension value <input type="text" name="value" value="${escapeHtml(query.value ?? '')}"></label> ` +
    `<label>Span status <input type="text" name="status" value="${escapeHtml(query.status ?? '')}"></label> ` +
    `<label>Aggregate metric <input type="text" name="agg" value="${escapeHtml(query.agg ?? '')}"></label> ` +
    `<label>Group by <input type="text" name="group" value="${escapeHtml(query.group ?? '')}"></label> ` +
    '<button type="submit">Apply</button></p>' +
    '<p><a href="/observability">Reset</a></p>' +
    '</form>' +
    '</section>';
  const summary =
    '<section class="pg-panel">' +
    '<h2>Buffer</h2>' +
    `<p>Capacity per signal: ${String(snapshot.capacity)}. ` +
    `Recorded: ${String(snapshot.spans.length)} span(s), ${String(snapshot.metrics.length)} metric(s), ` +
    `${String(snapshot.logs.length)} log(s). ` +
    `Dropped: ${String(snapshot.dropped.spans)} span(s), ${String(snapshot.dropped.metrics)} metric(s), ` +
    `${String(snapshot.dropped.logs)} log(s).</p>` +
    `<p>Matching filter: ${String(filtered.spans.length)} span(s), ` +
    `${String(filtered.metrics.length)} metric(s), ${String(filtered.logs.length)} log(s).</p>` +
    '</section>';
  const body =
    '<main class="pg-portal">' +
    '<h1>Observability</h1>' +
    '<p class="pg-notes">Spans, metrics and log records recorded by the telemetry injected into this ' +
    'playground, bounded per signal. Filter by signal name, span status or host dimension; aggregate ' +
    'one metric by a dimension key. No script runs on this page.</p>' +
    summary +
    form +
    '<section class="pg-panel"><h2>Aggregated metrics</h2>' +
    aggregationTable(filtered.metrics, query) +
    '</section>' +
    '<section class="pg-panel"><h2>Metric observations</h2>' +
    metricsTable(filtered.metrics) +
    '</section>' +
    '<section class="pg-panel"><h2>Spans</h2>' +
    spansTable(filtered.spans) +
    '</section>' +
    '<section class="pg-panel"><h2>Logs</h2>' +
    logsTable(filtered.logs) +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a> · ' +
    '<a href="/api/observability">JSON snapshot</a></p></nav>' +
    '</main>';
  return (
    '<!doctype html>\n' +
    '<html lang="en">\n' +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    `<meta http-equiv="Content-Security-Policy" content="${STUDIO_CSP}">\n` +
    '<title>Cortex playground — observability</title>\n' +
    `<style>${PORTAL_STYLE}</style>\n` +
    '</head>\n' +
    '<body>\n' +
    body +
    '\n</body>\n' +
    '</html>\n'
  );
}
