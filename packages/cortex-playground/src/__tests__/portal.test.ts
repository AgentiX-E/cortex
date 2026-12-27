import { describe, expect, it } from 'vitest';

import { renderPortalPage, type CapabilityTile } from '../index.js';

function tile(overrides: Partial<CapabilityTile> = {}): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'write value gate',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: false, d4: true },
    site: 'packages/cortex-core/src/value/value.ts',
    ...overrides,
  };
}

describe('renderPortalPage', () => {
  it('renders a standalone, script-free page with a denying CSP and the validated tile map', () => {
    const html = renderPortalPage({
      title: 'Cortex portal',
      tiles: [tile(), tile({ id: 'cap-5', label: 'inline superseded rendering', gated: true })],
    });
    expect(html.startsWith('<!doctype html>\n')).toBe(true);
    expect(html).toContain(
      "content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"",
    );
    expect(html).toContain('<h1>Cortex portal</h1>');
    expect(html).toContain('Cortex capability map');
    expect(html).toContain('cap-1 write value gate</span>');
    expect(html).toContain('cap-5 inline superseded rendering (gated)</span>');
    expect(html).toContain('<nav class="pg-export"><h2>Export the capability graph</h2>');
    expect(html).toContain('<a href="/api/export?format=turtle">turtle</a>');
    expect(html).toContain('<a href="/api/export?format=rdfxml">rdfxml</a>');
    expect(html).not.toContain('/api/export?format=sparql-json');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<aside');
  });

  it('escapes the title and lists escaped notes when they are supplied', () => {
    const html = renderPortalPage({
      title: `Cortex & "friends"`,
      tiles: [],
      notes: ['<b>note</b> & more'],
    });
    expect(html).toContain('<title>Cortex &amp; &quot;friends&quot;</title>');
    expect(html).toContain('<h1>Cortex &amp; &quot;friends&quot;</h1>');
    expect(html).toContain(
      '<aside class="pg-notes"><ul><li>&lt;b&gt;note&lt;/b&gt; &amp; more</li></ul></aside>',
    );
  });

  it('refuses to print a page around a tile that fails the component catalogue', () => {
    expect(() =>
      renderPortalPage({
        title: 'Cortex portal',
        tiles: [tile({ label: '<img onerror=alert(1)>' })],
      }),
    ).toThrow(/portal refused the capability map: root\.children\[0\]\.props\.text/);
  });
});
