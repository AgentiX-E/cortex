/**
 * The Node probe of the proposal file store: a blank path is refused, a missing file reads as an
 * empty book, a write lands through the atomic rename creating parent directories, and `forTenant`
 * opens a sibling file per tenant so one tenant's decisions never touch another's.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { emptyProposalBook, proposalOf, putProposal } from '../index.js';
import { openProposalFile } from '../node/index.js';

const roots: string[] = [];

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'cortex-proposals-store-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

function bookWithOne(): ReturnType<typeof emptyProposalBook> {
  const outcome = proposalOf('who owns books', { answer: 'alice', citations: ['passage-1'] }, [
    'passage-1',
  ]);
  if (!outcome.ok) throw new Error('fixture refused');
  const admitted = putProposal(emptyProposalBook(), outcome.proposal);
  if (!admitted.ok) throw new Error('fixture refused');
  return admitted.book;
}

describe('openProposalFile', () => {
  it('refuses a blank path', () => {
    expect(() => openProposalFile('')).toThrow('openProposalFile needs a non-blank file path');
    expect(() => openProposalFile('   ')).toThrow('openProposalFile needs a non-blank file path');
  });

  it('reads a missing file as an empty book and writes through a rename into nested directories', () => {
    const file = join(scratch(), 'nested', 'proposals.json');
    const store = openProposalFile(file);
    expect(store.file).toBe(file);
    expect(store.read()).toEqual(emptyProposalBook());
    store.write(bookWithOne());
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8')).proposals).toHaveLength(1);
    expect(store.read()).toEqual(bookWithOne());
  });

  it('opens a sibling file per tenant', () => {
    const file = join(scratch(), 'proposals.json');
    const store = openProposalFile(file);
    store.write(bookWithOne());
    const other = store.forTenant('acme');
    expect(other.file).not.toBe(file);
    expect(other.read()).toEqual(emptyProposalBook());
    other.write(emptyProposalBook());
    expect(store.read()).toEqual(bookWithOne());
    expect(store.forTenant('portal').file).toBe(file);
  });
});
