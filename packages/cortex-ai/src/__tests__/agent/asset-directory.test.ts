/**
 * The asset directory: a pure projection over a published surface, bounded by an explicit ceiling.
 *
 * These tests treat the directory as a value: the same surface always renders the same bytes, the
 * text never exceeds its ceiling, and whatever did not fit is counted rather than hidden. A fake
 * surface is passed on purpose; the directory's contract is structural, so it must hold for any
 * object that exposes `domains` and `list`, not only the shipped `createToolSurface`.
 */
import { describe, expect, it } from 'vitest';

import { planAssetDirectory, type AssetDirectorySurface } from '../../agent/asset-directory.js';

type Listing = ReturnType<AssetDirectorySurface['list']>;

function surfaceOf(
  entries: readonly {
    readonly id: string;
    readonly description?: string;
    readonly tools: readonly string[];
  }[],
): AssetDirectorySurface {
  const listed = new Map<string, Listing>(
    entries.map((entry) => [
      entry.id,
      {
        ok: true as const,
        ...(entry.description === undefined ? {} : { description: entry.description }),
        tools: entry.tools.map((name) => ({ name })),
      },
    ]),
  );
  return {
    // Deliberately the declaration order; the projection must not expose it.
    domains: entries.map((entry) => entry.id),
    list: (domain: string) => listed.get(domain) ?? { ok: false as const },
  };
}

const paragraphs: readonly {
  readonly id: string;
  readonly description?: string;
  readonly tools: readonly string[];
}[] = [
  {
    id: 'research',
    description: 'read-only retrieval',
    tools: ['search', 'lookup'],
  },
  { id: 'billing', description: 'money movement', tools: ['refund', 'credit', 'void'] },
  { id: 'ops', description: 'health checks', tools: ['ping'] },
];

const firstLine = 'billing: money movement [tools: refund, credit, void]';
const secondLine = 'ops: health checks [tools: ping]';
const thirdLine = 'research: read-only retrieval [tools: search, lookup]';

describe('planAssetDirectory', () => {
  it('renders sorted, deterministic lines and reports nothing omitted', () => {
    const directory = planAssetDirectory(surfaceOf(paragraphs), { chars: 1_000 });

    expect(directory.text).toBe([firstLine, secondLine, thirdLine].join('\n'));
    expect(directory.entries.map((entry) => entry.domain)).toEqual(['billing', 'ops', 'research']);
    expect(directory.entries[0]).toEqual({
      domain: 'billing',
      description: 'money movement',
      tools: ['refund', 'credit', 'void'],
    });
    expect(directory.omittedDomains).toBe(0);
    expect(directory.omittedTools).toBe(0);
    expect(Object.isFrozen(directory)).toBe(true);
    expect(Object.isFrozen(directory.entries[0])).toBe(true);
  });

  it('does not depend on the order the host declared its domains in', () => {
    const reversed = [...paragraphs].reverse();
    const forwardText = planAssetDirectory(surfaceOf(paragraphs), { chars: 1_000 }).text;
    const reverseText = planAssetDirectory(surfaceOf(reversed), { chars: 1_000 }).text;
    expect(reverseText).toBe(forwardText);
  });

  it('prints whole lines up to the ceiling and counts the rest as omitted', () => {
    const twoLines = `${firstLine}\n${secondLine}`.length;
    const directory = planAssetDirectory(surfaceOf(paragraphs), { chars: twoLines });

    expect(directory.text).toBe(`${firstLine}\n${secondLine}`);
    expect(directory.entries.map((entry) => entry.domain)).toEqual(['billing', 'ops']);
    expect(directory.omittedDomains).toBe(1);
    expect(directory.omittedTools).toBe(2);
  });

  it('clips the first line that does not fit within its tool list and stops listing', () => {
    const clipping = surfaceOf([
      { id: 'alpha', description: 'first', tools: ['one', 'two', 'three'] },
      { id: 'beta', description: 'second', tools: ['four', 'five'] },
    ]);
    const whole = 'alpha: first [tools: one, two, three]';
    const clipped = 'beta: second [tools: four, …]';
    const budget = whole.length + 1 + clipped.length;
    const directory = planAssetDirectory(clipping, { chars: budget });

    expect(directory.text).toBe(`${whole}\n${clipped}`);
    expect(directory.text.length).toBe(budget);
    // The entry keeps every tool of the domain; only the printed line was clipped.
    expect(directory.entries.map((entry) => entry.domain)).toEqual(['alpha', 'beta']);
    expect(directory.entries[1]?.tools).toEqual(['four', 'five']);
    expect(directory.omittedDomains).toBe(0);
    expect(directory.omittedTools).toBe(1);
  });

  it('leaves a domain out when not even one of its tools fits beside the line head', () => {
    const clipping = surfaceOf([
      { id: 'alpha', description: 'first', tools: ['one', 'two', 'three'] },
      { id: 'beta', description: 'second', tools: ['four', 'five'] },
    ]);
    const directory = planAssetDirectory(clipping, {
      chars: 'alpha: first [tools: one, two, three]\nbeta: second [tools: four, …]'.length - 1,
    });

    expect(directory.text).toBe('alpha: first [tools: one, two, three]');
    expect(directory.entries.map((entry) => entry.domain)).toEqual(['alpha']);
    expect(directory.omittedDomains).toBe(1);
    expect(directory.omittedTools).toBe(2);
  });

  it('returns an empty directory with every domain omitted when nothing fits', () => {
    const directory = planAssetDirectory(surfaceOf(paragraphs), { chars: 5 });
    expect(directory.text).toBe('');
    expect(directory.entries).toEqual([]);
    expect(directory.omittedDomains).toBe(3);
    expect(directory.omittedTools).toBe(6);
  });

  it('omits a domain the surface cannot list and prints the readable ones', () => {
    const directory = planAssetDirectory(
      {
        domains: ['ghost', 'billing'],
        list: (domain: string) =>
          domain === 'billing'
            ? { ok: true, description: 'money movement', tools: [{ name: 'refund' }] }
            : { ok: false },
      },
      { chars: 1_000 },
    );
    expect(directory.text).toBe('billing: money movement [tools: refund]');
    expect(directory.entries).toHaveLength(1);
    expect(directory.omittedDomains).toBe(1);
    expect(directory.omittedTools).toBe(0);
  });

  it('prints a line without a dangling colon when the description is empty', () => {
    const directory = planAssetDirectory(
      surfaceOf([
        { id: 'plain', tools: ['ping'] },
        { id: 'bare', description: '', tools: [] },
      ]),
      { chars: 1_000 },
    );
    expect(directory.text).toBe('bare [tools: ]\nplain [tools: ping]');
  });

  it('clips a long tool list to the exact room available and marks the cut', () => {
    const directory = planAssetDirectory(
      surfaceOf([{ id: 'wide', description: 'many', tools: ['a', 'b', 'c', 'd'] }]),
      { chars: 'wide: many [tools: a, …]'.length },
    );
    expect(directory.text).toBe('wide: many [tools: a, …]');
    expect(directory.omittedTools).toBe(3);
    expect(directory.entries[0]?.tools).toEqual(['a', 'b', 'c', 'd']);
  });

  it('clips a long tool list after several tools and marks the cut', () => {
    const directory = planAssetDirectory(
      surfaceOf([{ id: 'wide', description: 'many', tools: ['a', 'b', 'c', 'd'] }]),
      { chars: 'wide: many [tools: a, b, …]'.length },
    );
    expect(directory.text).toBe('wide: many [tools: a, b, …]');
    expect(directory.omittedTools).toBe(2);
  });

  it('refuses a ceiling that is not a non-negative integer', () => {
    const surface = surfaceOf(paragraphs);
    for (const chars of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => planAssetDirectory(surface, { chars })).toThrow(
        /AssetDirectoryOptions\.chars must be a non-negative integer/,
      );
    }
  });

  it('holds the ceiling and the printed/omitted accounting for every budget', () => {
    const full = planAssetDirectory(surfaceOf(paragraphs), { chars: 1_000 });
    const totalTools = paragraphs.reduce((sum, entry) => sum + entry.tools.length, 0);
    for (let chars = 0; chars <= full.text.length + 2; chars += 1) {
      const directory = planAssetDirectory(surfaceOf(paragraphs), { chars });
      expect(directory.text.length).toBeLessThanOrEqual(chars);
      const lines = directory.text === '' ? [] : directory.text.split('\n');
      expect(lines).toHaveLength(directory.entries.length);
      expect(directory.entries.length + directory.omittedDomains).toBe(paragraphs.length);
      const printedTools = lines.reduce((sum, line) => {
        const inner = line.slice(line.indexOf('[tools: ') + '[tools: '.length, -1);
        if (inner.trim() === '') return sum;
        return sum + inner.replace(', …', '').split(', ').length;
      }, 0);
      expect(printedTools + directory.omittedTools).toBe(totalTools);
    }
  });
});
