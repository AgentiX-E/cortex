/**
 * Request rate limiting for the portal: a per-caller fixed window over the whole route surface.
 *
 * The portal is script-free and its gate is HTTP Basic, so "who is calling" is the credential's
 * user name when a gate is configured and the anonymous bucket when it is not. A fixed window is
 * the smallest rule a person can predict: `requests` requests inside each `windowMs` slice are
 * admitted, the next one is refused with a `Retry-After` value in whole seconds until the slice
 * ends. The window starts with the caller's first request, not on a wall-clock boundary, so a
 * burst near a minute boundary is not charged against two slices.
 *
 * `now` is injectable so a test can step through a window without sleeping. A limit that is not a
 * positive integer count and a positive finite window is a configuration mistake and throws at
 * construction time rather than silently admitting or refusing everything.
 */

/** One caller's budget: `requests` admitted per `windowMs` milliseconds. */
export type PortalLimits = {
  readonly requests: number;
  readonly windowMs: number;
};

/** What a limiter answers for one request. */
export type RateLimitVerdict = {
  readonly allowed: boolean;
  /** Requests still admitted in the current window after this one (0 once refused). */
  readonly remaining: number;
  /** Whole seconds a refused caller waits before retrying (0 when admitted). */
  readonly retryAfterSeconds: number;
};

/** One limiter: ask with the caller's key, get a verdict and record the admission. */
export type RateLimiter = (key: string) => RateLimitVerdict;

type Window = { start: number; count: number };

/**
 * Build a per-key fixed-window limiter.
 *
 * Throws `portal limits need a positive integer request count` or
 * `portal limits need a positive window in milliseconds` for a configuration that could never
 * admit a request.
 */
export function createRateLimiter(limits: PortalLimits, now: () => number = Date.now): RateLimiter {
  if (!Number.isInteger(limits.requests) || limits.requests < 1) {
    throw new Error('portal limits need a positive integer request count');
  }
  if (!Number.isFinite(limits.windowMs) || limits.windowMs < 1) {
    throw new Error('portal limits need a positive window in milliseconds');
  }
  const windows = new Map<string, Window>();
  return (key: string): RateLimitVerdict => {
    const at = now();
    const current = windows.get(key);
    const window: Window =
      current === undefined || at - current.start >= limits.windowMs
        ? { start: at, count: 0 }
        : current;
    if (window.count >= limits.requests) {
      const remainingMs = window.start + limits.windowMs - at;
      return Object.freeze({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      });
    }
    window.count += 1;
    windows.set(key, window);
    return Object.freeze({
      allowed: true,
      remaining: limits.requests - window.count,
      retryAfterSeconds: 0,
    });
  };
}
