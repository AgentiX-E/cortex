# @agentix-e/cortex-otel

Optional OpenTelemetry adapter for the Cortex telemetry contract. It maps
`@agentix-e/cortex-core/observability` spans, metrics and log records onto the OpenTelemetry
API (`@opentelemetry/api`), so a host already running an OTel SDK can route Cortex signals
through its existing tracer, meter and logger providers.

The core contract has no runtime dependency and no OTel import: this package is the only place
that names the OpenTelemetry API, and it is an optional peer. A deployment that does not install
`@opentelemetry/api` can still use `@agentix-e/cortex-core/observability` directly.

## Install

```bash
pnpm add @agentix-e/cortex-otel @opentelemetry/api
```

## Usage

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { createOtelTelemetry } from '@agentix-e/cortex-otel';
import { CortexMemory } from '@agentix-e/cortex-memory';

// With a provider registered on the global OpenTelemetry API, the adapter maps Cortex spans,
// metrics and log records onto it. The optional `tracer`, `meter` and `logger` overrides accept
// any structurally compatible instance.
const telemetry = createOtelTelemetry({
  // Host dimensions are cleaned by the core contract: reserved `cortex.`/`gen_ai.`/`error.`/`otel.`
  // prefixes are refused, keys and values are capped, and at most 64 keys travel on one signal.
  resource: { 'service.name': 'ticket-assistant', 'app.request.id': 'req-123' },
  // Optional projection allowlist for metric dimensions; resource attributes always stay.
  metricKeys: ['app.request.id'],
  onLog: (record) => console.log(record.severity, record.body),
  onError: (error) => console.warn('cortex telemetry sink failed', error),
});

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  telemetry,
});
```

## Mapping

| Cortex signal | OpenTelemetry        | Notes                                                                 |
| ------------- | -------------------- | --------------------------------------------------------------------- |
| span          | `tracer.startSpan`   | Parent context is rebuilt from the explicit `TraceContext`; no globals. |
| counter/histogram/gauge | `meter.create*` | Instruments are cached per `instrument:name:unit`.                 |
| log           | `logger.emit`        | `info`/`warn`/`error` map to severities 9/13/17; `onLog` receives the frozen record. |
| host dimensions | span/metric attributes | Sanitized by the core contract; metric dimensions honour `metricKeys`. |

Every SDK call is guarded: a throwing tracer, meter or logger never breaks the call path, and the
adapter reports the failure through `onError` and continues. The telemetry contract carries
dimensions and counts only — never prompt, evidence or answer text.

## Documentation

- [Design: observability hooks and host ports](https://github.com/AgentiX-E/cortex/blob/master/docs/DESIGN-OBSERVABILITY-AND-HOST-PORTS.md)
- [User manual](https://github.com/AgentiX-E/cortex/blob/master/docs/USER-MANUAL.md)
- [Source and issues](https://github.com/AgentiX-E/cortex)

## License

MIT
