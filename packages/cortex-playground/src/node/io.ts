/**
 * One atomic text write, shared by the two file stores.
 *
 * The write goes to `<file>.tmp` first and is then renamed over the target: a reader on the same
 * filesystem sees either the previous complete document or the next complete document, never a
 * truncated one. The temporary name is fixed because one portal process owns each file; a leftover
 * `.tmp` beside a store file is therefore a crash marker, not a race to guess about.
 */

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Write `text` to `file` atomically, creating parent directories as needed. */
export function writeTextAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, text, 'utf8');
  renameSync(temporary, file);
}
