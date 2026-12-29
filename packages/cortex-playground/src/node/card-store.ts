/**
 * The Node side of the card replica: one JSON file, parsed through `parseCardReplicaText` and
 * written atomically through the shared `writeTextAtomic`.
 *
 * A missing file is an empty replica for the server's own replica name; a malformed file throws by
 * name rather than being read as empty, because "no cards yet" and "the card file is corrupt" call
 * for different repairs and only the second one must not silently overwrite user data.
 */

import { existsSync, readFileSync } from 'node:fs';

import { emptyCardReplica, parseCardReplicaText, serialiseCardReplica } from '../cards.js';
import type { CardReplica } from '../cards.js';
import { writeTextAtomic } from './io.js';
import { tenantFile } from './tenant-file.js';

/** The persistence port the card routes of `createPlaygroundHandler` read and write. */
export type CardStore = {
  readonly file: string;
  /** Read the replica; a file that does not exist yet is an empty replica, a malformed one throws. */
  read(): CardReplica;
  /** Write the replica atomically: temporary file, then rename over the target. */
  write(replica: CardReplica): void;
  /** The store for one tenant: the base file for `portal`, a sibling file named after the label otherwise. */
  forTenant(tenant: string): CardStore;
};

/** Open one card file as a store. The replica name is what this server's edits are stamped with. */
export function openCardFile(file: string, replica = 'portal'): CardStore {
  if (typeof file !== 'string' || file.trim() === '') {
    throw new Error('openCardFile needs a non-blank file path');
  }
  return {
    file,
    read() {
      if (!existsSync(file)) return emptyCardReplica(replica);
      return parseCardReplicaText(readFileSync(file, 'utf8'));
    },
    write(next) {
      writeTextAtomic(file, serialiseCardReplica(next));
    },
    forTenant(tenant) {
      return openCardFile(tenantFile(file, tenant), replica);
    },
  };
}
