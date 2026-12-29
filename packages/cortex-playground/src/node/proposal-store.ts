/**
 * The Node side of the proposal book: one JSON file, read through `parseProposalBook`, written
 * through the shared atomic `writeTextAtomic`.
 *
 * A missing file is an empty book; a malformed file throws by name rather than being read as
 * empty, because "no proposals yet" and "the proposal file is corrupt" call for different repairs
 * and only the second one must not silently overwrite a person's recorded decisions. Per-tenant
 * isolation goes through `tenantFile`, the same mapping the queue and the card replica use, so a
 * tenant's proposals live in their own file rather than behind a filter.
 */

import { existsSync, readFileSync } from 'node:fs';

import { emptyProposalBook, parseProposalBook, serialiseProposalBook } from '../proposal.js';
import type { ProposalBook } from '../proposal.js';
import { writeTextAtomic } from './io.js';
import { tenantFile } from './tenant-file.js';

/** The persistence port the proposal routes of `createPlaygroundHandler` read and write. */
export type ProposalStore = {
  readonly file: string;
  /** Read the book; a file that does not exist yet is an empty book, a malformed file throws. */
  read(): ProposalBook;
  /** Write the book atomically: temporary file, then rename over the target. */
  write(book: ProposalBook): void;
  /** The store for one tenant: the base file for `portal`, a sibling file named after the label otherwise. */
  forTenant(tenant: string): ProposalStore;
};

/** Open one proposal file as a store. Creates parent directories on the first write. */
export function openProposalFile(file: string): ProposalStore {
  if (typeof file !== 'string' || file.trim() === '') {
    throw new Error('openProposalFile needs a non-blank file path');
  }
  return {
    file,
    read() {
      if (!existsSync(file)) return emptyProposalBook();
      return parseProposalBook(readFileSync(file, 'utf8'));
    },
    write(book) {
      writeTextAtomic(file, serialiseProposalBook(book));
    },
    forTenant(tenant) {
      return openProposalFile(tenantFile(file, tenant));
    },
  };
}
