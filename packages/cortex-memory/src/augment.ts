/**
 * `ContextAugmenter` — a generic host port for bounded, auditable context blocks.
 *
 * A host may want an external provider (a rule library, a ticket knowledge base, a tenant SOP
 * store, a learned-experience service) to contribute a short block to the prompt for one question.
 * The port is deliberately provider-agnostic: nothing here names any third-party system, and the
 * block never becomes evidence, never receives a citation number and never changes admission or
 * ranking.
 *
 * The invariants are enforced here, not trusted to the provider:
 *
 * - the block is bounded by the caller's character budget and is refused rather than truncated;
 * - its digest is recomputed and compared, so a provider cannot claim a text it did not return;
 * - a throw, a timeout, an over-budget block or a malformed result becomes a closed outcome and
 *   the answer proceeds without augmentation;
 * - every attempt emits one span and one counter, with lengths and digests only — never the text.
 */

import {
  NOOP_TELEMETRY,
  type CortexTelemetry,
  type TelemetryScope,
  type TelemetryValue,
} from '@agentix-e/cortex-core/observability';
import { digestOfText } from './envelope.js';
import type { TurnCapRoute } from './types.js';
import type { QaScope } from './scope.js';

/** What an augmenter is told about one answering call. It never receives evidence text. */
export type AugmentRequest = {
  readonly question: string;
  readonly route: TurnCapRoute;
  readonly scope?: QaScope;
  /** Available characters for the injected block. Over-budget blocks are refused, not truncated. */
  readonly budgetChars: number;
  /** Correlation and host dimensions for the emitted span and metrics. */
  readonly telemetry?: TelemetryScope;
  /** Cancellation signal; aborted when the provider declares a timeout that fires. */
  readonly signal?: AbortSignal;
};

export type Augmentation = {
  /** Stable provider identifier, lowercase identifier characters only. */
  readonly provider: string;
  readonly text: string;
  /** Digest of `text`, verified by the caller (`digestOfText`). */
  readonly digest: string;
  /** Only the stable prefix placement is supported; the block never enters evidence. */
  readonly placement: 'stable';
  readonly version?: string;
};

export interface ContextAugmenter {
  readonly id: string;
  /** Optional timeout in milliseconds, enforced by the caller. */
  readonly timeoutMs?: number;
  augment(request: AugmentRequest): Promise<Augmentation | undefined> | Augmentation | undefined;
}

/** Metadata recorded on the answer envelope and on the span; never the block text. */
export type AugmentationReading = {
  readonly provider: string;
  readonly digest: string;
  readonly chars: number;
  readonly version?: string;
};

export type AugmentOutcome = 'ok' | 'empty' | 'refused' | 'error' | 'timeout';

export type AugmentAttempt = {
  readonly provider: string;
  readonly outcome: AugmentOutcome;
  readonly reason?: string;
};

export type AugmentContextOptions = {
  readonly augmenters: readonly ContextAugmenter[];
  readonly request: AugmentRequest;
  readonly telemetry?: CortexTelemetry;
};

export type AugmentContextResult = {
  /** The joined stable block, or `''` when no provider contributed. */
  readonly text: string;
  readonly readings: readonly AugmentationReading[];
  readonly attempts: readonly AugmentAttempt[];
};

const PROVIDER_ID = /^[a-z][a-z0-9_-]*$/;

type RawOutcome =
  | { readonly timedOut: true }
  | { readonly timedOut: false; readonly value: Augmentation | undefined };

function attemptOne(augmenter: ContextAugmenter, request: AugmentRequest): Promise<RawOutcome> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutMs = augmenter.timeoutMs;
  const guarded = new Promise<RawOutcome>((resolve, reject) => {
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ timedOut: true });
      }, timeoutMs);
    }
    Promise.resolve()
      .then(() => augmenter.augment({ ...request, signal: controller.signal }))
      .then(
        (value) => resolve({ timedOut: false, value }),
        (error: unknown) => reject(error instanceof Error ? error : new Error(String(error))),
      );
  });
  return guarded.finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function classify(
  augmenter: ContextAugmenter,
  budgetChars: number,
  raw: RawOutcome,
):
  | { readonly outcome: 'ok'; readonly text: string; readonly reading: AugmentationReading }
  | { readonly outcome: 'empty' }
  | { readonly outcome: 'refused'; readonly reason: string; readonly chars: number }
  | { readonly outcome: 'timeout' }
  | { readonly outcome: 'error' } {
  if (raw.timedOut) return { outcome: 'timeout' };
  const value = raw.value;
  if (value === undefined) return { outcome: 'empty' };
  if (typeof value !== 'object' || value === null) {
    return { outcome: 'refused', reason: 'invalid-shape', chars: 0 };
  }
  if (typeof value.text !== 'string' || typeof value.digest !== 'string') {
    return { outcome: 'refused', reason: 'invalid-shape', chars: 0 };
  }
  if (typeof value.provider !== 'string' || !PROVIDER_ID.test(value.provider)) {
    return { outcome: 'refused', reason: 'invalid-provider', chars: 0 };
  }
  if (value.provider !== augmenter.id) {
    return { outcome: 'refused', reason: 'provider-mismatch', chars: 0 };
  }
  if (value.placement !== 'stable') {
    return { outcome: 'refused', reason: 'invalid-placement', chars: 0 };
  }
  if (value.text.length === 0) return { outcome: 'empty' };
  if (digestOfText(value.text) !== value.digest) {
    return { outcome: 'refused', reason: 'digest-mismatch', chars: value.text.length };
  }
  if (value.text.length > budgetChars) {
    return { outcome: 'refused', reason: 'over-budget', chars: value.text.length };
  }
  const reading: AugmentationReading = {
    provider: value.provider,
    digest: value.digest,
    chars: value.text.length,
    ...(value.version === undefined ? {} : { version: value.version }),
  };
  return { outcome: 'ok', text: value.text, reading };
}

/**
 * Runs the augmenters in order and returns the joined stable block plus its audit metadata.
 *
 * One failing provider never prevents a later one from contributing: each attempt is isolated and
 * gets its own outcome, and the caller decides what to do with a partial result (the memory
 * pipeline prepends whatever succeeded).
 */
export async function augmentContext(
  options: AugmentContextOptions,
): Promise<AugmentContextResult> {
  const telemetry: CortexTelemetry = options.telemetry ?? NOOP_TELEMETRY;
  const scope = options.request.telemetry;
  const texts: string[] = [];
  const readings: AugmentationReading[] = [];
  const attempts: AugmentAttempt[] = [];
  for (const augmenter of options.augmenters) {
    const provider = augmenter.id;
    const baseAttributes: Record<string, TelemetryValue> = { 'cortex.augment.provider': provider };
    const span = telemetry.startSpan({
      name: 'cortex.context.augment',
      kind: 'internal',
      attributes: baseAttributes,
      ...(scope === undefined ? {} : { scope }),
    });
    const record = (
      outcome: AugmentOutcome,
      chars: number,
      reason: string | undefined,
    ): AugmentAttempt => {
      const labels: Record<string, TelemetryValue> = {
        'cortex.augment.provider': provider,
        'cortex.augment.outcome': outcome,
      };
      if (reason !== undefined) labels['cortex.augment.reason'] = reason;
      span.setAttribute('cortex.augment.outcome', outcome);
      if (reason !== undefined) span.setAttribute('cortex.augment.reason', reason);
      if (outcome === 'ok' || outcome === 'empty') span.setStatus('ok');
      else span.setStatus('error', reason ?? outcome);
      telemetry.recordMetric({
        name: 'cortex.context.augment.calls',
        instrument: 'counter',
        value: 1,
        unit: '{call}',
        attributes: labels,
        ...(scope === undefined ? {} : { scope }),
      });
      telemetry.recordMetric({
        name: 'cortex.context.augment.chars',
        instrument: 'histogram',
        value: chars,
        unit: '{char}',
        attributes: baseAttributes,
        ...(scope === undefined ? {} : { scope }),
      });
      if (outcome === 'refused' || outcome === 'error' || outcome === 'timeout') {
        telemetry.recordLog({
          severity: 'warn',
          body: `context augmentation ${outcome}`,
          attributes: labels,
          ...(scope === undefined ? {} : { scope }),
        });
      }
      return {
        provider,
        outcome,
        ...(reason === undefined ? {} : { reason }),
      };
    };

    if (!PROVIDER_ID.test(provider)) {
      attempts.push(record('refused', 0, 'invalid-provider'));
      span.end();
      continue;
    }
    try {
      const raw = await attemptOne(augmenter, options.request);
      const verdict = classify(augmenter, options.request.budgetChars, raw);
      if (verdict.outcome === 'ok') {
        texts.push(verdict.text);
        readings.push(verdict.reading);
        span.setAttribute('cortex.augment.chars', verdict.reading.chars);
        span.setAttribute('cortex.augment.digest', verdict.reading.digest);
        if (verdict.reading.version !== undefined) {
          span.setAttribute('cortex.augment.version', verdict.reading.version);
        }
        attempts.push(record('ok', verdict.reading.chars, undefined));
      } else if (verdict.outcome === 'empty') {
        attempts.push(record('empty', 0, undefined));
      } else if (verdict.outcome === 'refused') {
        attempts.push(record('refused', verdict.chars, verdict.reason));
      } else {
        attempts.push(record(verdict.outcome, 0, undefined));
      }
    } catch {
      attempts.push(record('error', 0, 'threw'));
    } finally {
      span.end();
    }
  }
  return { text: texts.join('\n\n'), readings, attempts };
}
