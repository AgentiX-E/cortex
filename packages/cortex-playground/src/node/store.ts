/**
 * The Node side of the approval queue: one JSON file, read through `parseQueue`, written through a
 * temporary file and a rename.
 *
 * ## Why the write is a rename
 *
 * A queue file is the record of what a person approved. A direct `writeFileSync` that is interrupted
 * leaves a truncated JSON document, and the next open cannot tell it from a corrupted queue. A
 * write to `<file>.tmp` followed by `renameSync` is atomic on the same filesystem, so a reader sees
 * either the previous complete queue or the next complete queue, never half of one. The temporary
 * name is fixed rather than random because two writers to the same queue file is a deployment
 * mistake the caller prevents (one portal process owns its queue), and a fixed name makes the
 * leftover file easy to recognise.
 */

import { existsSync, readFileSync } from 'node:fs';

import { emptyQueue, parseQueue, serialiseQueue } from '../queue.js';
import type { ApprovalQueue } from '../queue.js';
import { writeTextAtomic } from './io.js';
import { tenantFile } from './tenant-file.js';

/** The persistence port `createPlaygroundHandler` reads and writes. */
export type QueueStore = {
  readonly file: string;
  /** Read the queue; a file that does not exist yet is an empty queue, a malformed file throws. */
  read(): ApprovalQueue;
  /** Write the queue atomically: temporary file, then rename over the target. */
  write(queue: ApprovalQueue): void;
  /** The store for one tenant: the base file for `portal`, a sibling file named after the label otherwise. */
  forTenant(tenant: string): QueueStore;
};

/** Open one queue file as a store. Creates parent directories on the first write. */
export function openQueueFile(file: string): QueueStore {
  if (typeof file !== 'string' || file.trim() === '') {
    throw new Error('openQueueFile needs a non-blank file path');
  }
  return {
    file,
    read() {
      if (!existsSync(file)) return emptyQueue();
      return parseQueue(readFileSync(file, 'utf8'));
    },
    write(queue) {
      writeTextAtomic(file, serialiseQueue(queue));
    },
    forTenant(tenant) {
      return openQueueFile(tenantFile(file, tenant));
    },
  };
}
