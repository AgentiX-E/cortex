import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { emptyCardReplica, putCard, serialiseCardReplica } from '../cards.js';
import { openCardFile } from '../node/index.js';

const roots: string[] = [];

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'cortex-cards-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

describe('openCardFile', () => {
  it('refuses a blank file path', () => {
    expect(() => openCardFile('')).toThrow('openCardFile needs a non-blank file path');
    expect(() => openCardFile('   ')).toThrow('openCardFile needs a non-blank file path');
  });

  it('reads a missing file as an empty replica named after the store', () => {
    const file = join(scratch(), 'nested', 'cards.json');
    const store = openCardFile(file, 'browser');
    expect(store.file).toBe(file);
    expect(store.read()).toEqual(emptyCardReplica('browser'));
    expect(openCardFile(join(scratch(), 'cards.json')).read().replica).toBe('portal');
  });

  it('writes atomically through a temporary file and creates parent directories', () => {
    const dir = scratch();
    const file = join(dir, 'nested', 'deeper', 'cards.json');
    const store = openCardFile(file, 'server');
    let replica = emptyCardReplica('server');
    const written = putCard(
      replica,
      { id: 'c1', text: 'remember this', tags: ['t'] },
      '2026-12-26T00:00:00Z',
    );
    if (!written.ok) throw new Error('fixture write failed');
    replica = written.replica;
    store.write(replica);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(`${file}.tmp`)).toBe(false);
    expect(store.read()).toEqual(replica);
    expect(readFileSync(file, 'utf8')).toBe(serialiseCardReplica(replica));
  });

  it('overwrites an existing card file with the next snapshot', () => {
    const store = openCardFile(join(scratch(), 'cards.json'), 'server');
    let replica = emptyCardReplica('server');
    const first = putCard(replica, { id: 'c1', text: 'one', tags: [] }, '2026-12-26T00:00:00Z');
    if (!first.ok) throw new Error('fixture write failed');
    replica = first.replica;
    store.write(replica);
    const second = putCard(replica, { id: 'c2', text: 'two', tags: [] }, '2026-12-26T00:01:00Z');
    if (!second.ok) throw new Error('fixture write failed');
    store.write(second.replica);
    expect(store.read().cards.map((card) => card.id)).toEqual(['c1', 'c2']);
  });

  it('throws by name when the card file is malformed rather than reading it as empty', () => {
    const file = join(scratch(), 'cards.json');
    writeFileSync(file, '{not json', 'utf8');
    expect(() => openCardFile(file).read()).toThrow('card replica is not valid JSON');
  });

  it('keeps each tenant in its own card file and reuses the base file for the portal tenant', () => {
    const file = join(scratch(), 'cards.json');
    const base = openCardFile(file, 'server');
    expect(base.forTenant('portal').file).toBe(file);
    const acme = base.forTenant('acme');
    expect(acme.file).toBe(`${file}.${Buffer.from('acme', 'utf8').toString('base64url')}.json`);
    const written = putCard(
      emptyCardReplica('server'),
      { id: 'c1', text: 'acme note', tags: [] },
      '2026-12-26T00:00:00Z',
    );
    if (!written.ok) throw new Error('fixture write failed');
    acme.write(written.replica);
    expect(base.read()).toEqual(emptyCardReplica('server'));
    expect(acme.read()).toEqual(written.replica);
    expect(existsSync(acme.file)).toBe(true);
  });
});
