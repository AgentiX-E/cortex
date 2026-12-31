/**
 * Structured observation for the memory pipeline.
 *
 * One small emitter, called from the orchestration methods (`retrieve`, `answerEnvelope`) where
 * the readings already exist. The pure kernels stay pure: nothing in `cortex-core` knows a span
 * exists. Every signal is derived from the same readings the caller receives, so a host cannot
 * observe a failure the call did not report.
 *
 * The emitter takes a `TelemetryScope` per call rather than storing one on the instance: one
 * `CortexMemory` serves concurrent requests for different tenants, and a per-call scope keeps each
 * request's dimensions on its own signals.
 */

import {
  NOOP_TELEMETRY,
  type CortexAttributes,
  type CortexSpan,
  type CortexTelemetry,
  type TelemetryScope,
  type TraceContext,
} from '@agentix-e/cortex-core/observability';
import type { CitationVerdict, RetrievalCensus } from './envelope.js';

/** The closed validation surfaces the memory pipeline can report. */
export type MemoryValidationSurface = 'scope' | 'citation' | 'reply' | 'learning' | 'shacl';

export type MemoryObserver = {
  readonly telemetry: CortexTelemetry;
  /** False when backed by the shared no-op, so hot loops can skip per-item span allocation. */
  readonly enabled: boolean;
  span(
    name: string,
    attributes: CortexAttributes,
    scope?: TelemetryScope,
    parent?: TraceContext,
  ): CortexSpan;
  metric(
    name: string,
    instrument: 'counter' | 'histogram' | 'gauge',
    value: number,
    unit: string,
    attributes: CortexAttributes,
    scope?: TelemetryScope,
  ): void;
  log(
    severity: 'info' | 'warn' | 'error',
    body: string,
    attributes: CortexAttributes,
    scope?: TelemetryScope,
  ): void;
  validation(surface: MemoryValidationSurface, reason: string, scope?: TelemetryScope): void;
  abstention(reason: string, route: string, scope?: TelemetryScope): void;
  retrieval(route: string, census: RetrievalCensus, scope?: TelemetryScope): void;
  citations(verdicts: readonly CitationVerdict[], scope?: TelemetryScope): void;
};

/**
 * The telemetry-safe name of a thrown value: an `Error` contributes its class name, anything else
 * the closed fallback `unknown`, so an arbitrary thrown value never reaches an attribute.
 */
export function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/** Builds an emitter bound to one telemetry instance (or the shared no-op). */
export function createMemoryObserver(telemetry: CortexTelemetry | undefined): MemoryObserver {
  const bound: CortexTelemetry = telemetry ?? NOOP_TELEMETRY;
  const span = (
    name: string,
    attributes: CortexAttributes,
    scope?: TelemetryScope,
    parent?: TraceContext,
  ): CortexSpan => {
    return bound.startSpan({
      name,
      kind: 'internal',
      attributes,
      ...(scope === undefined ? {} : { scope }),
      ...(parent === undefined ? {} : { parent }),
    });
  };
  const metric: MemoryObserver['metric'] = (
    name,
    instrument,
    value,
    unit,
    attributes,
    scope,
  ): void => {
    bound.recordMetric({
      name,
      instrument,
      value,
      unit,
      attributes,
      ...(scope === undefined ? {} : { scope }),
    });
  };
  const log: MemoryObserver['log'] = (severity, body, attributes, scope): void => {
    bound.recordLog({
      severity,
      body,
      attributes,
      ...(scope === undefined ? {} : { scope }),
    });
  };
  return {
    telemetry: bound,
    enabled: bound !== NOOP_TELEMETRY,
    span,
    metric,
    log,
    validation(surface, reason, scope): void {
      metric(
        'cortex.validation.failures',
        'counter',
        1,
        '{failure}',
        { 'cortex.validation.surface': surface, 'cortex.validation.reason': reason },
        scope,
      );
      log(
        'warn',
        `validation failed: ${surface}`,
        {
          'cortex.validation.surface': surface,
          'cortex.validation.reason': reason,
        },
        scope,
      );
    },
    abstention(reason, route, scope): void {
      metric(
        'cortex.abstentions',
        'counter',
        1,
        '{abstention}',
        { 'cortex.abstention.reason': reason, 'cortex.route': route },
        scope,
      );
      log(
        'info',
        `answer abstained: ${reason}`,
        {
          'cortex.abstention.reason': reason,
          'cortex.route': route,
        },
        scope,
      );
    },
    retrieval(route, census, scope): void {
      const phases: readonly (readonly [string, number])[] = [
        ['candidate', census.candidates],
        ['admitted', census.admitted],
        ['delivered', census.delivered],
      ];
      for (const [phase, value] of phases) {
        metric(
          'cortex.retrieval.items',
          'histogram',
          value,
          '{item}',
          { 'cortex.retrieval.phase': phase, 'cortex.route': route },
          scope,
        );
      }
    },
    citations(verdicts, scope): void {
      for (const verdict of verdicts) {
        const label = verdict.ok ? 'ok' : verdict.refusal;
        metric(
          'cortex.citations',
          'counter',
          1,
          '{citation}',
          { 'cortex.citation.verdict': label },
          scope,
        );
      }
    },
  };
}

/** Signal names this module emits, exported so tests and adapters can name them without strings. */
export const MEMORY_SIGNALS: Readonly<{
  answerSpan: string;
  retrieveSpan: string;
  retrieveFilterSpan: string;
  retrieveRerankSpan: string;
  promptBuildSpan: string;
  admitSpan: string;
  writeGateSpan: string;
  consolidateSpan: string;
  shaclSpan: string;
  rememberSpan: string;
  disclosureSpan: string;
  writesMetric: string;
  validationFailures: string;
  abstentions: string;
  citations: string;
  retrievalItems: string;
}> = Object.freeze({
  answerSpan: 'cortex.memory.answer',
  retrieveSpan: 'cortex.memory.retrieve',
  retrieveFilterSpan: 'cortex.memory.retrieve.filter',
  retrieveRerankSpan: 'cortex.memory.retrieve.rerank',
  promptBuildSpan: 'cortex.memory.prompt.build',
  admitSpan: 'cortex.memory.admit',
  writeGateSpan: 'cortex.memory.write.gate',
  consolidateSpan: 'cortex.memory.consolidate',
  shaclSpan: 'cortex.shacl.validate',
  rememberSpan: 'cortex.memory.remember',
  disclosureSpan: 'cortex.memory.disclosure',
  writesMetric: 'cortex.memory.writes',
  validationFailures: 'cortex.validation.failures',
  abstentions: 'cortex.abstentions',
  citations: 'cortex.citations',
  retrievalItems: 'cortex.retrieval.items',
});
