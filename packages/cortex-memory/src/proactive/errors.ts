/**
 * The error the proactive store adapters raise: a missing table, a missing loop, an invalid write.
 *
 * Named so that a caller can tell a storage precondition (the profile was not ensured) from a
 * domain refusal (a transition that does not apply), and so tests can assert the class rather than
 * a message.
 */

export class ProactiveStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProactiveStoreError';
  }
}
