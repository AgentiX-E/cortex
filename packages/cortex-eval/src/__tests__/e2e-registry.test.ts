import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const TOOL = fileURLToPath(new URL('../../../../tools/audit-e2e-registry.mjs', import.meta.url));
const REGISTRY = fileURLToPath(new URL('../e2e-registry.json', import.meta.url));
const COMMAND = /^pnpm --filter (@agentix-e\/[a-z0-9-]+) exec vitest run (\S+)$/;

function runCli(args: readonly string[]) {
  return spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
}

function runAudit(path: string) {
  return runCli(['--registry', path]);
}

type RegistryShape = {
  schema: string;
  entries: Record<string, unknown>[];
};

function readRegistry(): RegistryShape {
  return JSON.parse(readFileSync(REGISTRY, 'utf8')) as RegistryShape;
}

describe('e2e registry audit tool', () => {
  it('accepts the committed registry and reports its layers', () => {
    const result = runAudit(REGISTRY);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const match = /^e2e-registry: (\d+) entries across L0 L1 L2 L3 L4 L5\n$/.exec(result.stdout);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThanOrEqual(20);
  });

  it('declares the schema, unique ids and every layer', () => {
    const registry = readRegistry();
    expect(registry.schema).toBe('cortex.e2e.registry/1');
    const entries = registry.entries;
    expect(entries.length).toBeGreaterThanOrEqual(20);
    const ids = entries.map((entry) => entry['id']);
    expect(new Set(ids).size).toBe(entries.length);
    const layers = new Set(entries.map((entry) => entry['layer']));
    expect([...layers].sort()).toEqual(['L0', 'L1', 'L2', 'L3', 'L4', 'L5']);
    for (const entry of entries) {
      expect(typeof entry['id']).toBe('string');
      expect(typeof entry['feature']).toBe('string');
      expect(Array.isArray(entry['asserts'])).toBe(true);
      expect((entry['asserts'] as unknown[]).length).toBeGreaterThan(0);
      expect(typeof entry['command']).toBe('string');
    }
  });

  it('points every command at an existing package and test file', () => {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    for (const entry of readRegistry().entries) {
      const match = COMMAND.exec(entry['command'] as string);
      expect(match, String(entry['id'])).not.toBeNull();
      const packageDir = join(root, 'packages', String(match?.[1]).slice('@agentix-e/'.length));
      expect(existsSync(packageDir), String(entry['id'])).toBe(true);
      expect(existsSync(join(packageDir, String(match?.[2]))), String(entry['id'])).toBe(true);
    }
  });

  it('refuses malformed registries with named problems', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cortex-e2e-registry-'));
    const write = (name: string, value: unknown): string => {
      const path = join(dir, name);
      writeFileSync(path, JSON.stringify(value), 'utf8');
      return path;
    };
    try {
      const base = readRegistry();
      const first = base.entries[0] as Record<string, unknown>;
      const cases: [unknown, string][] = [
        [[], 'registry must be an object'],
        [{ schema: 'other', entries: [first] }, 'registry schema must be cortex.e2e.registry/1'],
        [{ schema: base.schema, entries: [] }, 'registry entries must be a non-empty array'],
        [{ schema: base.schema, entries: [1] }, 'entry 0 must be an object'],
        [
          { schema: base.schema, entries: [{ ...first, id: '' }] },
          'entry 0 id must be a non-empty string',
        ],
        [{ schema: base.schema, entries: [first, { ...first }] }, 'duplicates id'],
        [{ schema: base.schema, entries: [{ ...first, layer: 'L9' }] }, 'layer must be one of'],
        [
          { schema: base.schema, entries: [{ ...first, feature: ' ' }] },
          'feature must be a non-empty string',
        ],
        [
          { schema: base.schema, entries: [{ ...first, asserts: [] }] },
          'asserts must be a non-empty array',
        ],
        [
          { schema: base.schema, entries: [{ ...first, command: 'vitest run x' }] },
          'command must match',
        ],
        [
          {
            schema: base.schema,
            entries: [
              { ...first, command: 'pnpm --filter @agentix-e/missing exec vitest run x.test.ts' },
            ],
          },
          'package @agentix-e/missing does not exist',
        ],
        [
          {
            schema: base.schema,
            entries: [
              {
                ...first,
                command: 'pnpm --filter @agentix-e/cortex-core exec vitest run nope.test.ts',
              },
            ],
          },
          'test file nope.test.ts does not exist in @agentix-e/cortex-core',
        ],
      ];
      cases.forEach(([value, expected], index) => {
        const result = runAudit(write(`bad-${String(index)}.json`, value));
        expect(result.status, String(index)).toBe(1);
        expect(result.stderr, String(index)).toContain(expected);
      });
      const incomplete = runAudit(
        write('incomplete.json', {
          schema: base.schema,
          entries: base.entries.filter((entry) => entry['layer'] !== 'L5'),
        }),
      );
      expect(incomplete.status).toBe(1);
      expect(incomplete.stderr).toContain('layer L5 has no entries');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports missing files, unparsable JSON and a missing flag value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cortex-e2e-registry-'));
    try {
      const missing = runAudit(join(dir, 'nope.json'));
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('does not exist');

      const broken = join(dir, 'broken.json');
      writeFileSync(broken, '{', 'utf8');
      const parsed = runAudit(broken);
      expect(parsed.status).toBe(1);
      expect(parsed.stderr).toContain('could not parse');

      const noValue = runCli(['--registry']);
      expect(noValue.status).toBe(1);
      expect(noValue.stderr).toContain('--registry needs a path');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
