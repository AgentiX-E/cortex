/**
 * The minimal trace and quota contract for derived layers (T4 of `PLAN-TENCENTDB-AGENT-MEMORY-ADOPTION`).
 *
 * ## Why a contract rather than an exporter
 *
 * `DESIGN-ERASURE-PROVENANCE.md` §3 asks for observability and quotas before a layer is wired into a
 * prompt, not a vendor binding. A trace event therefore carries what a layer call *did* in the shapes
 * an exporter (OTel or otherwise) already knows how to turn into a span -- layer, producer, outcome,
 * duration, characters, retryability -- and nothing that could reconstruct the text. A quota is the
 * same kind of object as `SpendCap`: a declared ceiling that refuses a call with a structured budget
 * error instead of letting a session discover it after the bill.
 *
 * ## Why `admit` is the only mutation
 *
 * Usage is reserved before the call, not observed after it: a quota that learns about a call only
 * once it finished cannot refuse the call that crosses the ceiling, which is the one call a quota
 * exists to refuse. A refused admission leaves usage untouched, so a caller that retries after
 * raising the ceiling does not pay twice for the refusal.
 */
import type { LayerError, LayerErrorKind, MemoryLayer } from './layers.js';

/** The ceilings a layer call is admitted against. Every declared limit is inclusive. */
export type LayerQuotaLimits = {
  /** Calls admitted in total. */
  readonly maxCalls: number;
  /** Input characters admitted in total. */
  readonly maxChars: number;
  /** Optional spend ceiling in CNY; absent means no cost ceiling is applied. */
  readonly maxCostCny?: number;
};

/** What a trace has admitted so far. */
export type LayerUsage = {
  readonly calls: number;
  readonly chars: number;
  readonly costCny: number;
};

/** One finished call, content-free: nothing here can reconstruct a sentence. */
export type LayerTraceEvent = {
  readonly layer: MemoryLayer;
  readonly producer: string;
  readonly outcome: 'ok' | LayerErrorKind;
  readonly durationMs: number;
  readonly chars: number;
  readonly retryable: boolean | null;
};

/** What an admission asks the quota about. */
export type LayerAdmission = {
  readonly layer: MemoryLayer;
  readonly producer: string;
  readonly chars: number;
  /** Declared cost estimate in CNY; `0` when the producer makes no paid call. */
  readonly costCny?: number;
};

/** What a completion records beside the outcome. */
export type LayerCompletion = {
  readonly layer: MemoryLayer;
  readonly producer: string;
  readonly outcome: LayerTraceEvent['outcome'];
  readonly durationMs: number;
  readonly chars: number;
};

export type LayerTraceOptions = {
  /** Ceilings; an absent field is not limited, an empty object limits nothing. */
  readonly quota?: Partial<LayerQuotaLimits>;
  /** Called once per completed call, in completion order. */
  readonly onEvent?: (event: LayerTraceEvent) => void;
};

/** The object a layer holds to ask "may I pay for this?" and to report what happened. */
export type LayerTrace = {
  /** Every event recorded so far, in completion order. */
  readonly events: () => readonly LayerTraceEvent[];
  /** Usage admitted so far. */
  readonly usage: () => LayerUsage;
  /**
   * Reserve one call against the quota, or return the structured budget error that refused it.
   * Returns `null` when the call is admitted.
   */
  admit(admission: LayerAdmission): LayerError | null;
  /** Record one completed call and hand its event to the sink. */
  complete(completion: LayerCompletion): LayerTraceEvent;
};

function requireLimit(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return value;
}

function requireChars(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error('chars must be a non-negative integer');
  }
  return value;
}

/** Construct a trace with optional quota ceilings and an optional event sink. */
export function createLayerTrace(options: LayerTraceOptions = {}): LayerTrace {
  const maxCalls =
    options.quota?.maxCalls === undefined
      ? undefined
      : requireLimit(options.quota.maxCalls, 'quota.maxCalls');
  const maxChars =
    options.quota?.maxChars === undefined
      ? undefined
      : requireLimit(options.quota.maxChars, 'quota.maxChars');
  const maxCostCny =
    options.quota?.maxCostCny === undefined
      ? undefined
      : requireLimit(options.quota.maxCostCny, 'quota.maxCostCny');

  const events: LayerTraceEvent[] = [];
  const usage: { calls: number; chars: number; costCny: number } = {
    calls: 0,
    chars: 0,
    costCny: 0,
  };

  const budget = (layer: MemoryLayer, detail: string): LayerError => ({
    kind: 'budget',
    layer,
    retryable: false,
    detail,
  });

  return {
    events: () => Object.freeze([...events]),
    usage: () => Object.freeze({ ...usage }),
    admit(admission) {
      const chars = requireChars(admission.chars);
      const cost = admission.costCny ?? 0;
      if (!Number.isFinite(cost) || cost < 0) {
        throw new Error('costCny must be a non-negative finite number');
      }
      if (maxCalls !== undefined && usage.calls + 1 > maxCalls) {
        return budget(admission.layer, `call quota reached (${maxCalls})`);
      }
      if (maxChars !== undefined && usage.chars + chars > maxChars) {
        return budget(admission.layer, `character quota reached (${maxChars})`);
      }
      if (maxCostCny !== undefined && usage.costCny + cost > maxCostCny) {
        return budget(admission.layer, `cost quota reached (${maxCostCny} CNY)`);
      }
      usage.calls += 1;
      usage.chars += chars;
      usage.costCny += cost;
      return null;
    },
    complete(completion) {
      const event: LayerTraceEvent = Object.freeze({
        layer: completion.layer,
        producer: completion.producer,
        outcome: completion.outcome,
        durationMs: completion.durationMs,
        chars: completion.chars,
        retryable:
          completion.outcome === 'ok'
            ? null
            : completion.outcome === 'timeout' || completion.outcome === 'provider',
      });
      events.push(event);
      options.onEvent?.(event);
      return event;
    },
  };
}
