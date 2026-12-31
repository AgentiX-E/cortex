import { describe, expect, it } from 'vitest';
import {
  createCortexTelemetry,
  NOOP_TELEMETRY,
  type LogRecord,
  type MetricRecord,
  type SpanRecord,
} from '@agentix-e/cortex-core/observability';
import type { CitationVerdict } from '../envelope.js';
import { createMemoryObserver, MEMORY_SIGNALS } from '../observe.js';

function harness() {
  const spans: SpanRecord[] = [];
  const metrics: MetricRecord[] = [];
  const logs: LogRecord[] = [];
  const telemetry = createCortexTelemetry({
    sink: {
      span: (record) => void spans.push(record),
      metric: (record) => void metrics.push(record),
      log: (record) => void logs.push(record),
    },
    attributes: { 'tenant.id': 'acme' },
    clock: (() => {
      let tick = 0;
      return () => ++tick;
    })(),
    random: () => 0.5,
  });
  return { spans, metrics, logs, telemetry };
}

describe('createMemoryObserver', () => {
  it('falls back to the shared no-op telemetry when none is given', () => {
    const observer = createMemoryObserver(undefined);
    expect(observer.telemetry).toBe(NOOP_TELEMETRY);
    const span = observer.span(MEMORY_SIGNALS.retrieveSpan, { 'cortex.route': 'flat' });
    observer.metric('m', 'counter', 1, '{call}', { 'cortex.route': 'flat' });
    observer.log('info', 'body', { 'cortex.route': 'flat' });
    expect(span.end()).toBeUndefined();
  });

  it('opens spans with the caller scope when present and without it when absent', () => {
    const { spans, telemetry } = harness();
    const observer = createMemoryObserver(telemetry);
    observer.span(MEMORY_SIGNALS.retrieveSpan, { 'cortex.route': 'flat' }).end();
    observer
      .span(
        MEMORY_SIGNALS.retrieveSpan,
        { 'cortex.route': 'flat' },
        {
          attributes: { 'tenant.id': 'acme' },
        },
      )
      .end();
    expect(spans).toHaveLength(2);
    expect(spans[0]?.attributes['tenant.id']).toBe('acme');
    expect(spans[1]?.attributes['tenant.id']).toBe('acme');
  });

  it('reports whether a live telemetry is attached and links a child span to its parent', () => {
    const { spans, telemetry } = harness();
    expect(createMemoryObserver(undefined).enabled).toBe(false);
    const observer = createMemoryObserver(telemetry);
    expect(observer.enabled).toBe(true);
    const parent = observer.span(MEMORY_SIGNALS.retrieveSpan, { 'cortex.route': 'flat' });
    const child = observer.span(
      MEMORY_SIGNALS.retrieveFilterSpan,
      { 'cortex.candidates.in': 3 },
      { attributes: { 'tenant.id': 'acme' } },
      parent.context,
    );
    parent.end();
    child.end();
    expect(spans[1]?.parentSpanId).toBe(spans[0]?.context.spanId);
    expect(spans[1]?.context.traceId).toBe(spans[0]?.context.traceId);
    expect(spans[1]?.attributes['tenant.id']).toBe('acme');
  });

  it('emits validation failures as a counter and a warn log for each surface and reason', () => {
    const { metrics, logs, telemetry } = harness();
    const observer = createMemoryObserver(telemetry);
    observer.validation('scope', 'out-of-scope');
    observer.validation('citation', 'declined', { attributes: { 'tenant.id': 'acme' } });
    expect(metrics).toHaveLength(2);
    expect(metrics[0]?.name).toBe(MEMORY_SIGNALS.validationFailures);
    expect(metrics[0]?.attributes['cortex.validation.surface']).toBe('scope');
    expect(metrics[0]?.attributes['cortex.validation.reason']).toBe('out-of-scope');
    expect(metrics[1]?.attributes['cortex.validation.surface']).toBe('citation');
    expect(logs).toHaveLength(2);
    expect(logs[0]?.severity).toBe('warn');
    expect(logs[0]?.body).toBe('validation failed: scope');
    expect(logs[1]?.attributes['tenant.id']).toBe('acme');
  });

  it('emits abstentions as a counter and an info log', () => {
    const { metrics, logs, telemetry } = harness();
    const observer = createMemoryObserver(telemetry);
    observer.abstention('no-answer', 'flat');
    expect(metrics[0]?.name).toBe(MEMORY_SIGNALS.abstentions);
    expect(metrics[0]?.attributes['cortex.abstention.reason']).toBe('no-answer');
    expect(metrics[0]?.attributes['cortex.route']).toBe('flat');
    expect(logs[0]?.severity).toBe('info');
    expect(logs[0]?.body).toBe('answer abstained: no-answer');
  });

  it('emits the retrieval funnel as one histogram observation per phase', () => {
    const { metrics, telemetry } = harness();
    const observer = createMemoryObserver(telemetry);
    observer.retrieval(
      'multi-session',
      { candidates: 9, admitted: 5, delivered: 3 },
      {
        attributes: { 'tenant.id': 'acme' },
      },
    );
    expect(metrics.map((row) => row.value)).toEqual([9, 5, 3]);
    expect(metrics.map((row) => row.attributes['cortex.retrieval.phase'])).toEqual([
      'candidate',
      'admitted',
      'delivered',
    ]);
    expect(metrics[0]?.name).toBe(MEMORY_SIGNALS.retrievalItems);
    expect(metrics[0]?.attributes['tenant.id']).toBe('acme');
  });

  it('emits one citation counter observation per verdict, labelled ok or by refusal', () => {
    const { metrics, telemetry } = harness();
    const observer = createMemoryObserver(telemetry);
    const verdicts: CitationVerdict[] = [
      { index: 0, citation: {} as CitationVerdict['citation'], ok: true },
      {
        index: 1,
        citation: {} as CitationVerdict['citation'],
        ok: false,
        refusal: 'quote-absent',
        detail: 'no',
      },
    ];
    observer.citations(verdicts);
    expect(metrics).toHaveLength(2);
    expect(metrics.map((row) => row.attributes['cortex.citation.verdict'])).toEqual([
      'ok',
      'quote-absent',
    ]);
    expect(metrics[0]?.name).toBe(MEMORY_SIGNALS.citations);
  });
});
