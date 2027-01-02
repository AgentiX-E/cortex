import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';
import type { SkillProvenanceKind } from '@agentix-e/cortex-core';
import { createSkillProvenanceStore } from '../index.js';
import type { SkillArtifactInput, SkillProvenanceStore } from '../index.js';

const ENV_KEY_A = 'a'.repeat(64);
const ENV_KEY_B = 'b'.repeat(64);

async function setup(options: { withoutTables?: boolean } = {}) {
  const storage = new MemoryStorage();
  const clock = [500];
  const provenance: SkillProvenanceStore = createSkillProvenanceStore({
    store: storage,
    now: () => clock[0] as number,
  });
  if (options.withoutTables !== true) await provenance.ensureTables();
  return { storage, provenance, clock };
}

function artifact(overrides: Partial<SkillArtifactInput> = {}): SkillArtifactInput {
  return {
    artifactId: 'art-1',
    kind: 'resource2skill',
    skillId: 'skill-a',
    sessionIds: ['s1'],
    text: 'the distilled skill',
    digest: 'digest-1',
    ...overrides,
  };
}

describe('createSkillProvenanceStore artifacts', () => {
  it('refuses every operation until the tables are ensured', async () => {
    const { provenance } = await setup({ withoutTables: true });
    const missing = 'table skill.provenance is missing; call ensureTables() before use';
    await expect(provenance.rememberArtifact(artifact())).rejects.toThrow(missing);
    await expect(
      provenance.recordSkillOutcome({ skillId: 'skill-a', sessionId: 's1', outcome: 'ok', at: 1 }),
    ).rejects.toThrow(missing);
    await expect(provenance.skillTraces({ skillId: 'skill-a' })).rejects.toThrow(missing);
    await expect(provenance.artifacts()).rejects.toThrow(missing);
  });

  it('remembers an artifact with full provenance and lists it sorted by id', async () => {
    const { provenance } = await setup();
    const record = await provenance.rememberArtifact(
      artifact({ artifactId: 'b', environmentKey: ENV_KEY_A }),
    );
    await provenance.rememberArtifact(artifact({ artifactId: 'a' }));
    expect(record).toEqual({
      record: 'artifact',
      artifactId: 'b',
      kind: 'resource2skill',
      sessionIds: ['s1'],
      text: 'the distilled skill',
      digest: 'digest-1',
      recordedAt: 500,
      skillId: 'skill-a',
      environmentKey: ENV_KEY_A,
    });
    expect((await provenance.artifacts()).map((entry) => entry.artifactId)).toEqual(['a', 'b']);
  });

  it('omits absent optional fields from the stored record', async () => {
    const { provenance } = await setup();
    const record = await provenance.rememberArtifact({
      artifactId: 'art-1',
      kind: 'skillopt',
      sessionIds: ['s1', 's2'],
      text: 'text',
      digest: 'digest',
    });
    expect(record).not.toHaveProperty('skillId');
    expect(record).not.toHaveProperty('environmentKey');
    expect(record.sessionIds).toEqual(['s1', 's2']);
    const [stored] = await provenance.artifacts();
    expect(stored).toEqual(record);
  });

  it('overwrites an artifact remembered again under the same id', async () => {
    const { provenance } = await setup();
    await provenance.rememberArtifact(artifact({ digest: 'digest-1' }));
    await provenance.rememberArtifact(artifact({ digest: 'digest-2', text: 'updated' }));
    const rows = await provenance.artifacts();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.digest).toBe('digest-2');
  });

  it('refuses blank ids, an unknown kind, empty sessions and a blank digest', async () => {
    const { provenance } = await setup();
    await expect(provenance.rememberArtifact(artifact({ artifactId: '  ' }))).rejects.toThrow(
      'skill artifact id must not be blank',
    );
    await expect(
      provenance.rememberArtifact(artifact({ kind: 'unknown' as SkillProvenanceKind })),
    ).rejects.toThrow(
      'skill artifact kind "unknown" is not one of resource2skill|skill2skills|skillopt',
    );
    await expect(provenance.rememberArtifact(artifact({ sessionIds: [] }))).rejects.toThrow(
      'skill artifact needs at least one non-blank session id',
    );
    await expect(
      provenance.rememberArtifact(artifact({ sessionIds: ['s1', ' '] })),
    ).rejects.toThrow('skill artifact needs at least one non-blank session id');
    await expect(provenance.rememberArtifact(artifact({ digest: ' ' }))).rejects.toThrow(
      'skill artifact digest must not be blank',
    );
  });

  it('accepts only a 64 character lowercase hex environmentKey', async () => {
    const { provenance } = await setup();
    for (const bad of ['abc', 'A'.repeat(64), `${'a'.repeat(63)}g`, 'a'.repeat(65)]) {
      await expect(provenance.rememberArtifact(artifact({ environmentKey: bad }))).rejects.toThrow(
        `skill provenance environmentKey must be 64 lowercase hex characters, got "${bad}"`,
      );
    }
    const ok = await provenance.rememberArtifact(artifact({ environmentKey: ENV_KEY_B }));
    expect(ok.environmentKey).toBe(ENV_KEY_B);
  });

  it('filters artifacts by skill and environment key', async () => {
    const { provenance } = await setup();
    await provenance.rememberArtifact(
      artifact({ artifactId: 'a1', skillId: 'skill-a', environmentKey: ENV_KEY_A }),
    );
    await provenance.rememberArtifact(
      artifact({ artifactId: 'a2', skillId: 'skill-b', environmentKey: ENV_KEY_A }),
    );
    await provenance.rememberArtifact(
      artifact({ artifactId: 'a3', skillId: 'skill-a', environmentKey: ENV_KEY_B }),
    );
    await provenance.rememberArtifact({
      artifactId: 'a4',
      kind: 'skill2skills',
      sessionIds: ['s1'],
      text: 'x',
      digest: 'd',
    });
    expect(
      (await provenance.artifacts({ skillId: 'skill-a' })).map((entry) => entry.artifactId),
    ).toEqual(['a1', 'a3']);
    expect(
      (await provenance.artifacts({ environmentKey: ENV_KEY_A })).map((entry) => entry.artifactId),
    ).toEqual(['a1', 'a2']);
    expect(
      (await provenance.artifacts({ skillId: 'skill-a', environmentKey: ENV_KEY_A })).map(
        (entry) => entry.artifactId,
      ),
    ).toEqual(['a1']);
    expect(await provenance.artifacts({ skillId: 'missing' })).toEqual([]);
  });

  it('lists only artifact rows and skips outcome rows', async () => {
    const { provenance } = await setup();
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's1',
      outcome: 'ok',
      at: 1,
    });
    await provenance.rememberArtifact(artifact({ artifactId: 'a1' }));
    expect((await provenance.artifacts()).map((entry) => entry.artifactId)).toEqual(['a1']);
  });
});

describe('createSkillProvenanceStore outcomes', () => {
  it('aggregates outcomes into traces per session in time order', async () => {
    const { provenance } = await setup();
    await provenance.rememberArtifact(artifact());
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's2',
      outcome: 'partial',
      at: 10,
    });
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's2',
      outcome: 'failed',
      at: 30,
    });
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's1',
      outcome: 'ok',
      at: 20,
    });
    await provenance.recordSkillOutcome({
      skillId: 'skill-b',
      sessionId: 's1',
      outcome: 'ok',
      at: 5,
    });
    const traces = await provenance.skillTraces({ skillId: 'skill-a' });
    expect(traces).toEqual([
      { skillId: 'skill-a', sessionId: 's1', outcomes: ['ok'], firstAt: 20, lastAt: 20 },
      {
        skillId: 'skill-a',
        sessionId: 's2',
        outcomes: ['partial', 'failed'],
        firstAt: 10,
        lastAt: 30,
      },
    ]);
    expect(await provenance.skillTraces({ skillId: 'skill-b' })).toEqual([
      { skillId: 'skill-b', sessionId: 's1', outcomes: ['ok'], firstAt: 5, lastAt: 5 },
    ]);
  });

  it('orders outcomes with the same timestamp by session id', async () => {
    const { provenance } = await setup();
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's2',
      outcome: 'failed',
      at: 10,
    });
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's1',
      outcome: 'ok',
      at: 10,
    });
    const traces = await provenance.skillTraces({ skillId: 'skill-a' });
    expect(traces.map((trace) => trace.sessionId)).toEqual(['s1', 's2']);
  });

  it('filters traces from the given time onward', async () => {
    const { provenance } = await setup();
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's1',
      outcome: 'ok',
      at: 10,
    });
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's2',
      outcome: 'partial',
      at: 20,
    });
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's2',
      outcome: 'failed',
      at: 30,
    });
    const traces = await provenance.skillTraces({ skillId: 'skill-a', since: 20 });
    expect(traces).toEqual([
      {
        skillId: 'skill-a',
        sessionId: 's2',
        outcomes: ['partial', 'failed'],
        firstAt: 20,
        lastAt: 30,
      },
    ]);
    expect(await provenance.skillTraces({ skillId: 'skill-a', since: 99 })).toEqual([]);
  });

  it('refuses an unknown outcome or a blank skill or session id', async () => {
    const { provenance } = await setup();
    await expect(
      provenance.recordSkillOutcome({
        skillId: 'skill-a',
        sessionId: 's1',
        outcome: 'great' as 'ok',
        at: 1,
      }),
    ).rejects.toThrow('skill outcome "great" is not one of ok|failed|partial');
    await expect(
      provenance.recordSkillOutcome({ skillId: ' ', sessionId: 's1', outcome: 'ok', at: 1 }),
    ).rejects.toThrow('skill outcome needs a non-blank skillId and sessionId');
    await expect(
      provenance.recordSkillOutcome({ skillId: 'skill-a', sessionId: '', outcome: 'ok', at: 1 }),
    ).rejects.toThrow('skill outcome needs a non-blank skillId and sessionId');
  });

  it('records an outcome once per skill, session and timestamp', async () => {
    const { provenance } = await setup();
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's1',
      outcome: 'ok',
      at: 10,
    });
    await provenance.recordSkillOutcome({
      skillId: 'skill-a',
      sessionId: 's1',
      outcome: 'failed',
      at: 10,
    });
    const traces = await provenance.skillTraces({ skillId: 'skill-a' });
    expect(traces).toHaveLength(1);
    expect(traces[0]?.outcomes).toEqual(['failed']);
  });
});

describe('skill provenance boundary', () => {
  function sources(dir: string): { file: string; text: string }[] {
    const out: { file: string; text: string }[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...sources(path));
      else if (entry.name.endsWith('.ts'))
        out.push({ file: path, text: readFileSync(path, 'utf8') });
    }
    return out;
  }

  it('never reads a lockfile or references a package manager', () => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const files = [...sources(join(root, 'proactive')), ...sources(join(root, 'session'))];
    expect(files.length).toBeGreaterThan(5);
    const forbidden =
      /lockfile|package-lock|pnpm-lock|yarn\.lock|node_modules|\bnpm\s|\bpnpm\s|\byarn\s/i;
    for (const { file, text } of files) {
      expect(text, file).not.toMatch(forbidden);
    }
  });
});

describe('session id normalisation', () => {
  it('refuses email- and credential-shaped session ids', async () => {
    const { provenance } = await setup();
    await expect(
      provenance.rememberArtifact(artifact({ sessionIds: ['ghp_abcdef'] })),
    ).rejects.toThrow('session id must not look like a credential or key');
    await expect(
      provenance.recordSkillOutcome({
        skillId: 'skill-a',
        sessionId: 'alice@example.com',
        outcome: 'ok',
        at: 1,
      }),
    ).rejects.toThrow('session id must not look like an email address');
  });
});
