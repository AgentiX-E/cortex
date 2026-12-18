/**
 * A reader fetch whose connection timeouts cannot cut the declared deadline short.
 *
 * ## The failure this exists for
 *
 * Run `50319607146` (`R2`, `zhipu:glm-4.6`, `CORTEX_READER_TIMEOUT_MS=600000`) answered 119 of
 * 121 questions and then lost the remaining one on four consecutive `TypeError: fetch failed`
 * attempts, each ending at ~300.7 s (`attemptsMs=[300857, 300760, 300753, 300749]`) while the retry
 * log printed `deadline=600000ms`. The ceiling that fired was underneath the adapter's.
 *
 * Node's built-in `fetch` is undici, whose `headersTimeout` and `bodyTimeout` default to 300 s. An
 * OpenAI-compatible non-streaming response does not send its headers until the provider has
 * finished generating, so a reasoning reader that takes longer than five minutes is aborted by the
 * transport before `AbortSignal.timeout` can apply the declared 600 s bound -- and the error is
 * `fetch failed`, which reads as a network fault rather than as a cap.
 *
 * ## Why the fix lives here rather than in the adapter
 *
 * `OpenAICompatibleLLM` already accepts a `fetchFn`, and `@agentix-e/cortex-ai` is portable: an
 * import of a Node HTTP agent there would make a browser build resolve `undici`. This package is
 * the Node-side harness (`engines.node >= 22`), so the dispatcher is sized here and injected
 * through the option the adapter already owns. A Node host needs the same ceiling, it can pass its
 * own fetch the same way.
 *
 * ## Why the ceiling is strictly above the deadline
 *
 * The declared per-attempt deadline is the bound the artifact records, the retry log prints and
 * `resolveReaderTransport` checks against the retry budget. If the transport's own timeout were
 * the same number, two timers would race and the loser's error would decide whether the ladder saw
 * a timeout. A margin above the deadline keeps the adapter's `AbortSignal` the bound that fires,
 * so an over-deadline attempt is reported as a timeout and retried with the ladder's backoff
 * instead of dying as an unclassified `fetch failed`.
 */
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';

/** How far above the declared deadline the connection bounds sit. */
const CONNECTION_SLACK_MS = 30_000;

export type ConnectionTimeouts = {
  readonly headersTimeout: number;
  readonly bodyTimeout: number;
};

/** Connection bounds for a declared per-attempt deadline: both above it by the same slack. */
export function connectionTimeoutsFor(deadlineMs: number): ConnectionTimeouts {
  const bound = deadlineMs + CONNECTION_SLACK_MS;
  return { headersTimeout: bound, bodyTimeout: bound };
}

/** The shape of the fetch that is wrapped; narrower than `typeof fetch` only in `init`. */
type BaseFetch = (
  input: RequestInfo | URL,
  init?: RequestInit & { dispatcher?: Dispatcher },
) => Promise<Response>;

/**
 * A `fetch` that applies the deadline to undici's connection bounds.
 *
 * One `Agent` per call so every attempt from one reader shares one connection pool and one
 * ceiling. `base` is injectable so a test can see the dispatcher and the caller's signal reach the
 * request without a real server; the default is undici's fetch, which is the implementation Node's
 * global fetch delegates to.
 */
export function createDeadlineFetch(
  deadlineMs: number,
  base: BaseFetch = undiciFetch as never,
): typeof fetch {
  const dispatcher = new Agent(connectionTimeoutsFor(deadlineMs));
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    base(input, { ...(init ?? {}), dispatcher })) as typeof fetch;
}
