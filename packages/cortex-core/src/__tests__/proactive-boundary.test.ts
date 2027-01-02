import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function sources(dir: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(path));
    else if (entry.name.endsWith('.ts')) out.push({ file: path, text: readFileSync(path, 'utf8') });
  }
  return out;
}

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('proactive and session boundary', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = [...sources(join(root, 'proactive')), ...sources(join(root, 'session'))];

  it('ships code in both modules', () => {
    expect(files.some(({ file }) => file.includes('proactive'))).toBe(true);
    expect(
      files.filter(({ file }) => file.includes(`${join('src', 'session')}`)).length,
    ).toBeGreaterThan(2);
  });

  it('is zero-I/O: no node imports, environment reads, clocks or randomness', () => {
    const forbidden =
      /\bnode:|\bprocess\.env\b|\bDate\.now\b|\bMath\.random\b|\brequire\(|\bfetch\(/;
    for (const { file, text } of files) {
      expect(withoutComments(text), file).not.toMatch(forbidden);
      expect(text, file).not.toMatch(/from\s+['"]node:/);
    }
  });

  it('keeps storage and memory out of the core modules', () => {
    for (const { file, text } of files) {
      expect(withoutComments(text), file).not.toMatch(
        /cortex-memory|cortex-eval|cortex-playground|\bStorage\b/,
      );
    }
  });
});
