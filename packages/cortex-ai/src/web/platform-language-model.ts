/**
 * The platform's own language model: Chrome's built-in Prompt API (`globalThis.LanguageModel`),
 * and whatever else implements the same shape.
 *
 * ## Why this entry exists at all
 *
 * It is the only way to get generation on a device with **no network, no key and no download of our
 * own**: the model is already in the browser. That is the difference between "Cortex can run
 * offline" and "Cortex can run offline if you ship it 90 MB of weights". The trade is that the model
 * belongs to the browser, so its availability is a property of the user's installation, not of this
 * package -- which is why the probe below is part of the public surface rather than an internal
 * detail.
 *
 * ## Three behaviours worth reading before changing anything
 *
 * 1. **A download is never started implicitly.** `availability()` distinguishes `downloadable` (the
 *    model exists but is not on this device) from `available`. `complete()` refuses in the
 *    downloadable case unless the caller passed `allowDownload`. Starting a multi-gigabyte download
 *    because somebody asked a question is not a decision this layer gets to make on their behalf.
 *
 * 2. **Sessions are reused, and rebuilt when the sampling changes.** The platform fixes
 *    temperature and token limits when a session is created, so a call that asks for different
 *    values gets a new session rather than silently keeping the old ones. The key is the resolved
 *    options, not the call count.
 *
 * 3. **A failed prompt discards the session.** A session that threw may still hold partial state;
 *    the next call gets a fresh one. Reusing it would turn one transient error into every
 *    subsequent call returning the same thing.
 *
 * 4. **A replaced session outlives its in-flight prompts.** The platform's `destroy()` aborts a
 *    `prompt()` still running on that session, so rebuilding for a sampling change retires the old
 *    lease and destroys it only after its last caller leaves. Destroying it inline would let one
 *    caller's temperature change cut off another caller's answer.
 *
 * ## What has not been measured
 *
 * No run of this adapter against a real on-device model exists in this repository: the model needs a
 * multi-gigabyte download and a browser flag, and the host that builds this package has neither.
 * What *is* measured is the refusal path -- `availability()` in an environment without the platform
 * object -- because that is the path a user hits on every browser that does not have one, and a
 * wrong answer there is worse than a feature that is simply absent.
 */
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';
import { parseJson } from '../json.js';

/** The states Chrome's Prompt API reports. `downloadable` means "not on this device yet". */
export type PlatformStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable';

/** The session object the platform hands back. Only `prompt` is used. */
export type PlatformSession = {
  prompt(text: string): Promise<string>;
  destroy?(): void;
};

/** The platform entry point, structurally. */
export type PlatformLanguageModel = {
  availability?: () => Promise<PlatformStatus>;
  create?: (options?: Record<string, unknown>) => Promise<PlatformSession>;
};

export type AvailabilityReport = {
  available: boolean;
  /** `absent` is not a platform state: it means the API is not present in this environment. */
  status: PlatformStatus | 'absent';
  reason: string;
};

/**
 * A live session together with the options it was built for and the number of callers still using
 * it. `inFlight` is what lets a replaced lease be destroyed *after* its last prompt settles rather
 * than while a concurrent call is still reading from it: the platform's `destroy()` aborts an
 * in-flight prompt, so an eager destroy turns one caller's sampling change into another caller's
 * thrown error. `retired` marks a lease that has been displaced from the slot and is waiting for
 * `inFlight` to reach zero.
 */
type Lease = {
  session: PlatformSession;
  key: string;
  inFlight: number;
  retired: boolean;
};

export type PlatformLanguageModelOptions = {
  /** Injected platform object; defaults to `globalThis.LanguageModel`. */
  platform?: PlatformLanguageModel;
  /** System prompt for every session. */
  systemPrompt?: string;
  /** Sampling temperature, fixed per session. */
  temperature?: number;
  /** Top-k sampling, fixed per session. */
  topK?: number;
  /** Output token cap, fixed per session. */
  maxOutputTokens?: number;
  /** Allow `create()` to start a model download. Default false; see the module comment. */
  allowDownload?: boolean;
};

/** Read the platform object without assuming it exists. */
export function readPlatform(explicit?: PlatformLanguageModel): PlatformLanguageModel | undefined {
  if (explicit !== undefined) return explicit;
  return (globalThis as { LanguageModel?: PlatformLanguageModel }).LanguageModel;
}

/**
 * Report what this device can do.
 *
 * A platform object without `availability` is reported as `unavailable` rather than assumed usable:
 * guessing `available` would move the failure to the first prompt, where the error is a generic
 * exception instead of a sentence the product can show.
 */
export async function checkAvailability(
  platform: PlatformLanguageModel | undefined = readPlatform(),
): Promise<AvailabilityReport> {
  if (platform === undefined) {
    return {
      available: false,
      status: 'absent',
      reason:
        'this environment has no built-in language model (globalThis.LanguageModel is undefined)',
    };
  }
  if (typeof platform.availability !== 'function') {
    return {
      available: false,
      status: 'unavailable',
      reason: 'the platform object has no availability() probe, so its state cannot be reported',
    };
  }

  let status: PlatformStatus;
  try {
    status = await platform.availability();
  } catch (error) {
    return {
      available: false,
      status: 'unavailable',
      reason: `availability() failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  switch (status) {
    case 'available':
      return { available: true, status, reason: 'the model is on this device' };
    case 'downloadable':
      return {
        available: false,
        status,
        reason: 'the model is not on this device; create() would start a download',
      };
    case 'downloading':
      return { available: false, status, reason: 'the model is being downloaded' };
    default:
      return { available: false, status: 'unavailable', reason: 'the platform reports no model' };
  }
}

/** Reject with the signal's reason when it has fired; a caller's deadline is not a value to ignore. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return;
  // `abort()` without a reason sets `reason` to an `AbortError` DOMException, so a fired signal
  // always has one to rethrow; the caller's own reason travels unchanged.
  throw signal.reason;
}

export class PlatformLanguageModelAdapter implements LLM {
  readonly #options: PlatformLanguageModelOptions;
  /** The live lease, or `null` between sessions. Callers hold the object, not the session, so a
   *  concurrent replacement can be seen and its in-flight count updated on the very lease they
   *  used. */
  #current: Lease | null = null;
  /** An in-flight session creation. Concurrent callers await it before inspecting the slot, so
   *  two calls in the same tick cannot both observe an empty slot and each mint a session. */
  #creating: Promise<Lease> | null = null;

  constructor(options: PlatformLanguageModelOptions = {}) {
    this.#options = options;
  }

  /** What this device can do, before any prompt is attempted. */
  async availability(): Promise<AvailabilityReport> {
    return checkAvailability(readPlatform(this.#options.platform));
  }

  async complete(prompt: string, opts: CompleteOptions = {}): Promise<string> {
    // The platform prompt API exposes no abort hook, so the signal can decide whether the call
    // starts and whether its finished answer is delivered; it cannot interrupt generation already
    // running in the device model. An already-aborted signal therefore creates no session.
    throwIfAborted(opts.signal);
    const lease = await this.#acquire(opts);
    lease.inFlight += 1;
    try {
      const answer = await lease.session.prompt(prompt);
      throwIfAborted(opts.signal);
      return answer;
    } catch (error) {
      // A session that threw may hold partial state, so retire it. But retire *only* this call's
      // lease: a concurrent call with a different sampling config may have replaced it, and
      // destroying that replacement would turn one call's transient error into another call's
      // destroyed session. Deferred release handles the in-flight accounting.
      this.#retire(lease);
      throw error;
    } finally {
      lease.inFlight -= 1;
      this.#release(lease);
    }
  }

  async completeStructured<T>(
    prompt: string,
    schema: JsonSchema,
    opts: CompleteOptions = {},
  ): Promise<T> {
    // There is no JSON mode on the platform API, so the schema goes into the prompt and the parse
    // is the check. Stating that plainly matters: a caller who assumes a grammar constraint would
    // believe the output is valid JSON because it was asked to be.
    const guided = `${prompt}\n\nRespond with JSON matching this schema:\n${JSON.stringify(schema)}`;
    return parseJson<T>(await this.complete(guided, opts));
  }

  /** Release the platform session. Safe to call twice. */
  destroy(): void {
    if (this.#current !== null) {
      this.#retire(this.#current);
      this.#current = null;
    }
  }

  /**
   * Mark a lease as displaced from the slot. If no call is still using it, destroy it now;
   * otherwise the last caller to leave destroys it in `#release`. A retired lease must never be
   * handed out again, so if it is still the live slot the slot is cleared — a failed prompt, for
   * instance, has to make the next call build a fresh session rather than reuse the broken one.
   */
  #retire(lease: Lease): void {
    lease.retired = true;
    if (this.#current === lease) {
      this.#current = null;
    }
    this.#release(lease);
  }

  /**
   * Destroy a lease only once nothing is using it. A live lease (`retired === false`) is kept for
   * reuse; a displaced lease is destroyed the moment its in-flight count reaches zero. The
   * `inFlight <= 0` guard is deliberately below zero-safe: a prompt that rejects in `#complete`
   * still runs its `finally`, so the count is decremented exactly once per acquire.
   */
  #release(lease: Lease): void {
    if (lease.retired && lease.inFlight <= 0) {
      lease.session.destroy?.();
    }
  }

  /**
   * Resolve the session for a call's options.
   *
   * Two hazards are handled here. First, `availability()` and `create()` are both async, so two
   * calls issued in the same tick can interleave at the await and both see an empty slot; awaiting
   * `#creating` first makes the second caller wait and then reuse the session the first installed.
   * Second, callers hold the lease object rather than a bare session, so a late failure can only
   * retire the lease it actually used and a displaced lease's in-flight count is visible to the
   * callers still using it.
   */
  async #acquire(opts: CompleteOptions): Promise<Lease> {
    const report = await this.availability();
    const status = report.status;
    const mayDownload = this.#options.allowDownload === true;

    if (status === 'downloadable' && !mayDownload) {
      throw new Error(
        `the built-in model is not on this device: ${report.reason}. Pass allowDownload: true to ` +
          `start the download, or use a different provider.`,
      );
    }
    if (status !== 'available' && !(status === 'downloadable' && mayDownload)) {
      throw new Error(`the built-in model is not usable here: ${report.reason}`);
    }

    const temperature = opts.temperature ?? this.#options.temperature;
    // The platform fixes the token cap when a session is created, so a caller asking for a different
    // cap must get a new session. Reading only the construction-time value would silently ignore the
    // per-call cap that `CompleteOptions` promises and that the second-look reader relies on.
    const maxOutputTokens = opts.maxTokens ?? this.#options.maxOutputTokens;
    const key = JSON.stringify([
      temperature,
      this.#options.topK,
      maxOutputTokens,
      this.#options.systemPrompt,
    ]);

    // Let any in-flight creation settle before deciding. Two calls in the same tick both pass
    // availability(); without this await they would both see an empty slot and each mint a session,
    // leaking one and leaving one caller holding a session the other immediately destroys. After
    // the wait, the session-reuse check below reuses whatever the first caller installed.
    if (this.#creating !== null) {
      try {
        await this.#creating;
      } catch {
        // The original caller observes its own error; this caller only needs the slot to settle.
      }
    }

    if (this.#current !== null && key === this.#current.key) {
      return this.#current;
    }

    const creation = this.#create(key, temperature, maxOutputTokens);
    this.#creating = creation;
    try {
      const lease = await creation;
      // Displace the live lease BEFORE installing the replacement. The old one may still be
      // serving a prompt (a different caller with a different sampling config); retiring it
      // defers its destroy to that caller's finally, so this create() never aborts their answer.
      if (this.#current !== null) {
        this.#retire(this.#current);
      }
      this.#current = lease;
      return lease;
    } finally {
      // The in-flight await above guarantees no second creation can start while this one is
      // pending, so this is the sole owner and always clears the slot.
      this.#creating = null;
    }
  }

  /** Build a fresh session for a resolved key. Destruction of any displaced lease is the caller's job. */
  async #create(
    key: string,
    temperature: number | undefined,
    maxOutputTokens: number | undefined,
  ): Promise<Lease> {
    const platform = readPlatform(this.#options.platform);
    if (platform === undefined || typeof platform.create !== 'function') {
      throw new Error('the platform object has no create(), so no session can be started');
    }
    const initialPrompts =
      this.#options.systemPrompt === undefined
        ? undefined
        : [{ role: 'system', content: this.#options.systemPrompt }];
    const session = await platform.create({
      ...(initialPrompts === undefined ? {} : { initialPrompts }),
      ...(temperature === undefined ? {} : { temperature }),
      ...(this.#options.topK === undefined ? {} : { topK: this.#options.topK }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    });
    return { session, key, inFlight: 0, retired: false };
  }
}
