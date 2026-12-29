import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { emptyQueue, enqueueApproval } from '../index.js';
import { openQueueFile } from '../node/index.js';

const roots: string[] = [];

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'cortex-queue-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

describe('openQueueFile', () => {
  it('refuses a blank path', () => {
    expect(() => openQueueFile('')).toThrow('openQueueFile needs a non-blank file path');
    expect(() => openQueueFile('   ')).toThrow('openQueueFile needs a non-blank file path');
  });

  it('reads a missing file as the empty queue and keeps the path it was opened with', () => {
    const file = join(scratch(), 'missing.json');
    const store = openQueueFile(file);
    expect(store.file).toBe(file);
    expect(store.read()).toEqual(emptyQueue());
  });

  it('writes through a temporary file and a rename, creating parent directories', () => {
    const file = join(scratch(), 'nested', 'deeper', 'queue.json');
    const store = openQueueFile(file);
    const asked = enqueueApproval(emptyQueue(), {
      interruptId: 'ask-1',
      threadId: 'thread-1',
      runId: 'run-1',
      changeSetHash: 'a'.repeat(64),
      reason: 'merge',
      openedAt: '2026-12-26T00:00:00Z',
    });
    if (!asked.ok) throw new Error('fixture ask refused');
    store.write(asked.queue);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(`${file}.tmp`)).toBe(false);
    expect(JSON.parse(readFileSync(file, 'utf8')).entries).toHaveLength(1);
    expect(store.read()).toEqual(asked.queue);
  });

  it('replaces an existing queue on the next write', () => {
    const file = join(scratch(), 'queue.json');
    const store = openQueueFile(file);
    store.write(emptyQueue());
    expect(store.read()).toEqual(emptyQueue());
    const asked = enqueueApproval(emptyQueue(), {
      interruptId: 'ask-1',
      threadId: 'thread-1',
      runId: 'run-1',
      changeSetHash: 'a'.repeat(64),
      reason: 'merge',
      openedAt: '2026-12-26T00:00:00Z',
    });
    if (!asked.ok) throw new Error('fixture ask refused');
    store.write(asked.queue);
    expect(store.read().entries).toHaveLength(1);
  });

  it('refuses a malformed file rather than reading it as empty', () => {
    const file = join(scratch(), 'queue.json');
    writeFileSync(file, '{not json', 'utf8');
    const store = openQueueFile(file);
    expect(() => store.read()).toThrow('approval queue is not valid JSON');
  });

  it('keeps each tenant in its own file and reuses the base file for the portal tenant', () => {
    const file = join(scratch(), 'queue.json');
    const base = openQueueFile(file);
    expect(base.forTenant('portal').file).toBe(file);
    expect(base.forTenant('   ').file).toBe(file);
    const acme = base.forTenant('acme');
    expect(acme.file).toBe(`${file}.${Buffer.from('acme', 'utf8').toString('base64url')}.json`);
    const asked = enqueueApproval(emptyQueue(), {
      interruptId: 'ask-1',
      threadId: 'thread-1',
      runId: 'run-1',
      changeSetHash: 'a'.repeat(64),
      reason: 'merge',
      openedAt: '2026-12-26T00:00:00Z',
    });
    if (!asked.ok) throw new Error('fixture ask refused');
    acme.write(asked.queue);
    expect(base.read()).toEqual(emptyQueue());
    expect(acme.read()).toEqual(asked.queue);
    expect(existsSync(acme.file)).toBe(true);
  });
});
