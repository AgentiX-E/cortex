/**
 * The SKOS concept tree drawing: label ordering, parent precedence over label order, multi-parent
 * and cyclic links, unresolved broader references, deprecated styling, escaping and the concept cap.
 */
import { describe, expect, it } from 'vitest';

import { MAX_TREE_CONCEPTS, vocabularyTreeSvg } from '../index.js';
import type { VocabularyConcept, VocabularyReading } from '../index.js';

type AcceptedReading = Extract<VocabularyReading, { ok: true }>;

function concept(iri: string, extra: Partial<VocabularyConcept> = {}): VocabularyConcept {
  return {
    iri,
    broader: [],
    narrower: [],
    related: [],
    exactMatch: [],
    closeMatch: [],
    broadMatch: [],
    narrowMatch: [],
    relatedMatch: [],
    inScheme: [],
    topConceptOf: [],
    memberOf: [],
    deprecated: false,
    ...extra,
  };
}

function readingOf(concepts: readonly VocabularyConcept[]): AcceptedReading {
  return {
    ok: true,
    fileName: 'vocab.ttl',
    formatId: 'skos',
    schemes: [],
    collections: [],
    concepts,
    otherChunks: 0,
    refusals: [],
  };
}

describe('vocabularyTreeSvg', () => {
  it('draws a child before its parent in label order at its one-step indent with an elbow edge', () => {
    const reading = readingOf([
      concept('http://example.org/b/p1', { prefLabel: 'Parent' }),
      concept('http://example.org/c1', {
        prefLabel: 'Child A',
        broader: ['http://example.org/b/p1'],
      }),
      concept('http://example.org/c2', { notation: 'C-2', broader: ['http://example.org/b/p1'] }),
      concept('http://example.org/c3'),
    ]);
    const view = vocabularyTreeSvg(reading);
    expect(view).toBeDefined();
    if (view === undefined) return;
    // One root ("Parent") with two children ("C-2", "Child A"), plus the unparented "c3" root.
    expect(view.width).toBe(238);
    expect(view.height).toBe(108);
    expect(view.placed).toBe(4);
    expect(view.total).toBe(4);
    expect(view.truncated).toBe(0);
    expect(view.roots).toBe(2);
    expect(view.maxDepth).toBe(1);
    expect(view.skippedLinks).toBe(0);
    expect(view.unresolvedParents).toBe(0);
    expect(view.caption).toBe('Concept tree: 4 of 4 concept(s) placed in 2 root(s), depth 1.');
    expect(view.svg).toContain('viewBox="0 0 238 108" width="238" height="108"');
    expect(view.svg).toContain('aria-labelledby="skos-tree-title skos-tree-desc"');
    expect(view.svg).toContain('<title id="skos-tree-title">SKOS concept tree</title>');
    expect(view.svg).toContain(`<desc id="skos-tree-desc">${view.caption}</desc>`);
    // Parent row at depth 0, both children at depth 1 with an elbow from the parent row, and the
    // label-earlier child is not a root: the parent comes after "C-2" and "Child A" by label.
    expect(view.svg).toContain(
      '<g class="pg-svg-node"><title>http://example.org/b/p1 — Parent</title>' +
        '<rect x="10" y="10" width="200" height="16" rx="3"/>' +
        '<text x="15" y="22">Parent</text></g>',
    );
    expect(view.svg).toContain(
      '<path class="pg-svg-edge" d="M16 26 V40 H28"/>' +
        '<path class="pg-svg-edge" d="M16 26 V62 H28"/>' +
        '<g class="pg-svg-node"><title>http://example.org/b/p1 — Parent</title>',
    );
    expect(view.svg).toContain(
      '<g class="pg-svg-node"><title>http://example.org/c2 — C-2</title>' +
        '<rect x="28" y="32" width="200" height="16" rx="3"/>' +
        '<text x="33" y="44">C-2</text></g>',
    );
    expect(view.svg).toContain(
      '<g class="pg-svg-node"><title>http://example.org/c1 — Child A</title>' +
        '<rect x="28" y="54" width="200" height="16" rx="3"/>' +
        '<text x="33" y="66">Child A</text></g>',
    );
    expect(view.svg).toContain(
      '<g class="pg-svg-node"><title>http://example.org/c3 — c3</title>' +
        '<rect x="10" y="76" width="200" height="16" rx="3"/>' +
        '<text x="15" y="88">c3</text></g>',
    );
    expect(view.svg).not.toContain('<script');
  });

  it('marks deprecated concepts, escapes labels and IRIs, and truncates a long label', () => {
    const long = 'x'.repeat(40);
    const view = vocabularyTreeSvg(
      readingOf([
        concept('http://example.org/d', {
          prefLabel: '<script>alert(1)</script>',
          deprecated: true,
          broader: ['http://example.org/missing'],
        }),
        concept('http://example.org/e', { prefLabel: long }),
      ]),
    );
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.unresolvedParents).toBe(1);
    expect(view.skippedLinks).toBe(0);
    expect(view.roots).toBe(2);
    expect(view.caption).toContain('1 broader reference(s) outside this reading.');
    expect(view.svg).not.toContain('<script>');
    expect(view.svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(view.svg).toContain('<g class="pg-svg-node pg-svg-node-deprecated">');
    expect(view.svg).toContain(`${'x'.repeat(28)}…`);
    expect(view.svg).toContain('http://example.org/e — ' + long);
  });

  it('places a multi-parent concept once and counts the later parent edge as skipped', () => {
    const view = vocabularyTreeSvg(
      readingOf([
        concept('http://example.org/p1', { prefLabel: 'P1' }),
        concept('http://example.org/p2', { prefLabel: 'P2' }),
        concept('http://example.org/x', {
          prefLabel: 'X',
          broader: ['http://example.org/p1', 'http://example.org/p2'],
        }),
      ]),
    );
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placed).toBe(3);
    expect(view.roots).toBe(2);
    expect(view.skippedLinks).toBe(1);
    expect(view.maxDepth).toBe(1);
    expect(view.caption).toContain('1 parent link(s) not drawn.');
    expect(view.svg.match(/<g class="pg-svg-node"/g)).toHaveLength(3);
    expect(view.svg.match(/<path class="pg-svg-edge"/g)).toHaveLength(1);
  });

  it('collapses duplicate broader references, skips self-links and starts a cycle at its first concept', () => {
    const duplicate = vocabularyTreeSvg(
      readingOf([
        concept('http://example.org/p', { prefLabel: 'P' }),
        concept('http://example.org/d', {
          prefLabel: 'D',
          broader: ['http://example.org/p', 'http://example.org/p'],
        }),
        concept('http://example.org/s', { prefLabel: 'S', broader: ['http://example.org/s'] }),
      ]),
    );
    expect(duplicate).toBeDefined();
    if (duplicate !== undefined) {
      expect(duplicate.placed).toBe(3);
      expect(duplicate.skippedLinks).toBe(1);
      expect(duplicate.roots).toBe(2);
      expect(duplicate.svg.match(/<path class="pg-svg-edge"/g)).toHaveLength(1);
    }

    const cycle = vocabularyTreeSvg(
      readingOf([
        concept('http://example.org/a', { prefLabel: 'A', broader: ['http://example.org/b'] }),
        concept('http://example.org/b', { prefLabel: 'B', broader: ['http://example.org/a'] }),
      ]),
    );
    expect(cycle).toBeDefined();
    if (cycle === undefined) return;
    expect(cycle.placed).toBe(2);
    expect(cycle.roots).toBe(1);
    expect(cycle.maxDepth).toBe(1);
    expect(cycle.skippedLinks).toBe(1);
    expect(cycle.svg).toContain('<title>http://example.org/a — A</title>');
    expect(cycle.svg.indexOf('http://example.org/a — A')).toBeLessThan(
      cycle.svg.indexOf('http://example.org/b — B'),
    );
  });

  it('orders concepts with the same label by IRI', () => {
    const view = vocabularyTreeSvg(
      readingOf([
        concept('http://example.org/z', { prefLabel: 'Same' }),
        concept('http://example.org/a', { prefLabel: 'Same' }),
      ]),
    );
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.svg.indexOf('http://example.org/a — Same')).toBeLessThan(
      view.svg.indexOf('http://example.org/z — Same'),
    );
  });

  it('caps the tree and counts both omitted roots and a cut subtree', () => {
    const many = Array.from({ length: MAX_TREE_CONCEPTS + 2 }, (_, index) =>
      concept(`http://example.org/r${String(index).padStart(2, '0')}`, {
        prefLabel: `R${String(index).padStart(2, '0')}`,
      }),
    );
    const flat = vocabularyTreeSvg(readingOf(many));
    expect(flat).toBeDefined();
    if (flat === undefined) return;
    expect(flat.placed).toBe(MAX_TREE_CONCEPTS);
    expect(flat.total).toBe(MAX_TREE_CONCEPTS + 2);
    expect(flat.truncated).toBe(2);
    expect(flat.roots).toBe(MAX_TREE_CONCEPTS);
    expect(flat.caption).toContain(
      `2 concept(s) omitted (the diagram holds ${String(MAX_TREE_CONCEPTS)}).`,
    );

    const root = concept('http://example.org/root', { prefLabel: 'Root' });
    const children = Array.from({ length: MAX_TREE_CONCEPTS + 7 }, (_, index) =>
      concept(`http://example.org/k${String(index).padStart(2, '0')}`, {
        prefLabel: `K${String(index).padStart(2, '0')}`,
        broader: ['http://example.org/root'],
      }),
    );
    const deep = vocabularyTreeSvg(readingOf([root, ...children]));
    expect(deep).toBeDefined();
    if (deep === undefined) return;
    expect(deep.placed).toBe(MAX_TREE_CONCEPTS);
    expect(deep.total).toBe(MAX_TREE_CONCEPTS + 8);
    expect(deep.truncated).toBe(8);
    expect(deep.roots).toBe(1);
    expect(deep.maxDepth).toBe(1);
  });

  it('returns undefined for a refused reading and for a reading without concepts', () => {
    expect(
      vocabularyTreeSvg({
        ok: false,
        fileName: 'bad.ttl',
        refusals: [{ reason: 'empty', detail: 'empty' }],
      }),
    ).toBeUndefined();
    expect(vocabularyTreeSvg(readingOf([]))).toBeUndefined();
  });
});
