/**
 * The error the session continuity and skill provenance adapters raise.
 *
 * Named so a caller can tell a storage precondition (a table that was never ensured) or a refused
 * input (an ordinal that is not strictly increasing, a malformed environment key) from an ordinary
 * failure. An ordinal conflict is a client error: the session's turn identity is `(sessionId,
 * ordinal)` and a second write under the same ordinal would silently rewrite history.
 */

export class SessionStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionStoreError';
  }
}
