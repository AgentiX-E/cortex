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
 * A live session together with the options it was built for and a monotonic token. The token is what
 * lets a call discard *its own* session on failure without destroying a session a concurrent call
 * has since installed in the same slot.
 */
type Lease = {
  session: PlatformSession;
  key: string;
  generation: number;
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

export class PlatformLanguageModelAdapter implements LLM {
  readonly #options: PlatformLanguageModelOptions;
  #session: PlatformSession | null = null;
  #sessionKey = '';
  /** Monotonic token: increment every time the live session changes, so a call can tell whether
   *  the lease it holds is still the one installed in the slot. */
  #generation = 0;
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
    const lease = await this.#acquire(opts);
    try {
      return await lease.session.prompt(prompt);
    } catch (error) {
      // A session that threw may hold partial state, so the next call starts clean. But discard
      // *only* if this call's lease is still the live one: a concurrent call with a different
      // sampling config may have replaced it, and destroying that replacement would turn one
      // call's transient error into another call's destroyed session.
      if (this.#session === lease.session && this.#sessionKey === lease.key) {
        this.#discard();
      }
      throw error;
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
    this.#discard();
  }

  #discard(): void {
    this.#session?.destroy?.();
    this.#session = null;
    this.#sessionKey = '';
    this.#generation += 1;
  }

  /**
   * Resolve the session for a call's options.
   *
   * Two hazards are handled here. First, `availability()` and `create()` are both async, so two
   * calls issued in the same tick can interleave at the await and both see an empty slot; awaiting
   * `#creating` first makes the second caller wait and then reuse the session the first installed.
   * Second, callers hold a generation-stamped lease rather than a bare session, so a late failure
   * can only discard the lease it actually used.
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

    if (this.#session !== null && key === this.#sessionKey) {
      return { session: this.#session, key, generation: this.#generation };
    }

    const creation = this.#create(key, temperature, maxOutputTokens);
    this.#creating = creation;
    try {
      const lease = await creation;
      this.#session = lease.session;
      this.#sessionKey = lease.key;
      this.#generation = lease.generation;
      return lease;
    } finally {
      // The in-flight await above guarantees no second creation can start while this one is
      // pending, so this is the sole owner and always clears the slot.
      this.#creating = null;
    }
  }

  /** Build a fresh session for a resolved key; bump the generation exactly once on success. */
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
    // The session being replaced belongs to a different resolved key (same-key callers returned
    // the shared lease above), so it is safe to release it here.
    this.#session?.destroy?.();
    return { session, key, generation: this.#generation + 1 };
  }
}
