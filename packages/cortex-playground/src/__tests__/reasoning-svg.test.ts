/**
 * The ontology class hierarchy drawing: cover parents from the closure, multi-parent links,
 * undeclared ancestors, contradicted marking, definitions on the tooltip, cycles, escaping and
 * the class cap, plus the figure the reasoning page prints.
 */
import { describe, expect, it } from 'vitest';

import { reasonOntology, reasoningDiagramOf, renderReasoningPage } from '../index.js';
import type { OntologyReasoning } from '../index.js';
import { MAX_HIERARCHY_CLASSES } from '../reasoning-svg.js';

const chain: OntologyReasoning = reasonOntology({
  id: 'chain',
  classes: [{ id: 'Top' }, { id: 'A', subClassOf: ['Top'] }, { id: 'B', subClassOf: ['A'] }],
  properties: [],
});

describe('reasoningDiagramOf', () => {
  it('places a class one indent below its direct parent with an elbow edge', () => {
    const view = reasoningDiagramOf(chain);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placed).toBe(3);
    expect(view.total).toBe(3);
    expect(view.truncated).toBe(0);
    expect(view.roots).toBe(1);
    expect(view.maxDepth).toBe(2);
    expect(view.skippedLinks).toBe(0);
    expect(view.undeclaredAncestors).toBe(0);
    expect(view.contradicted).toBe(0);
    expect(view.width).toBe(256);
    expect(view.height).toBe(86);
    expect(view.svg).toContain('viewBox="0 0 256 86"');
    expect(view.svg).toContain(
      'aria-labelledby="reasoning-hierarchy-title reasoning-hierarchy-desc"',
    );
    expect(view.svg).toContain(
      '<title id="reasoning-hierarchy-title">Ontology class hierarchy</title>',
    );
    expect(view.svg).toContain('<path class="pg-svg-edge"');
    expect(view.svg).toContain('>Top</text>');
    expect(view.svg.indexOf('>Top</text>')).toBeLessThan(view.svg.indexOf('>A</text>'));
    expect(view.svg.indexOf('>A</text>')).toBeLessThan(view.svg.indexOf('>B</text>'));
    expect(view.caption).toBe('Class hierarchy: 3 of 3 class(es) placed in 1 root(s), depth 2.');
  });

  it('derives cover parents for a diamond and its deeper class and counts the extra link', () => {
    const reasoning = reasonOntology({
      id: 'diamond',
      classes: [
        { id: 'A' },
        { id: 'B' },
        { id: 'C', subClassOf: ['A', 'B'] },
        { id: 'D', subClassOf: ['C'] },
        { id: 'E', subClassOf: ['A'] },
      ],
      properties: [],
    });
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    // C has two direct parents and D one; C is drawn under A, and the A/B link to it is skipped.
    expect(view.placed).toBe(5);
    expect(view.roots).toBe(2);
    expect(view.maxDepth).toBe(2);
    expect(view.skippedLinks).toBe(1);
    expect(view.width).toBe(256);
    expect(view.height).toBe(130);
    expect(view.svg.indexOf('>C</text>')).toBeLessThan(view.svg.indexOf('>E</text>'));
    expect(view.caption).toContain('1 parent link(s) not drawn.');
  });

  it('leaves an undeclared ancestor off the picture and counts the reference', () => {
    const reasoning = reasonOntology({
      id: 'undeclared',
      classes: [
        { id: 'X', subClassOf: ['Ghost'] },
        { id: 'Y', subClassOf: ['X'] },
      ],
      properties: [],
    });
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placed).toBe(2);
    expect(view.roots).toBe(1);
    expect(view.maxDepth).toBe(1);
    expect(view.undeclaredAncestors).toBe(2);
    expect(view.width).toBe(238);
    expect(view.height).toBe(64);
    expect(view.svg).not.toContain('Ghost');
    expect(view.caption).toContain('2 ancestor reference(s) outside this reading.');
  });

  it('marks a contradicted class on its node', () => {
    const reasoning = reasonOntology({
      id: 'contradicted',
      classes: [{ id: 'P', disjointWith: ['Q'] }, { id: 'Q' }, { id: 'H', subClassOf: ['P', 'Q'] }],
      properties: [],
    });
    expect(reasoning.contradictions).toEqual([{ class: 'H', disjoint: ['P', 'Q'] }]);
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.contradicted).toBe(1);
    expect(view.svg).toContain('class="pg-svg-node pg-svg-node-contradicted"');
    expect(view.svg.match(/pg-svg-node-contradicted/g)).toHaveLength(1);
    expect(view.caption).toContain('1 contradicted class(es) marked.');
  });

  it('keeps a rendered definition on the node tooltip', () => {
    const reasoning = reasonOntology({
      id: 'definition',
      classes: [{ id: 'A' }, { id: 'B' }, { id: 'Pet', equivalentClass: ['e'] }],
      properties: [],
      expressions: [{ id: 'e', kind: 'intersection', of: ['B', 'A'] }],
    });
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placed).toBe(3);
    expect(view.roots).toBe(2);
    expect(view.maxDepth).toBe(1);
    expect(view.skippedLinks).toBe(1);
    expect(view.svg).toContain('<title>Pet — (A ⊓ B)</title>');
  });

  it('starts a tree at the first class of a cycle and counts the closing link', () => {
    const reasoning = reasonOntology({
      id: 'cycle',
      classes: [
        { id: 'A', subClassOf: ['B'] },
        { id: 'B', subClassOf: ['A'] },
      ],
      properties: [],
    });
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placed).toBe(2);
    expect(view.roots).toBe(1);
    expect(view.maxDepth).toBe(1);
    expect(view.skippedLinks).toBe(1);
    expect(view.caption).toContain('1 parent link(s) not drawn.');
  });

  it('orders two classes with the same local name by their ids', () => {
    const reasoning = reasonOntology({
      id: 'tie',
      classes: [{ id: 'http://b.example/Foo' }, { id: 'http://a.example/Foo' }],
      properties: [],
    });
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placed).toBe(2);
    expect(view.svg.indexOf('<title>http://a.example/Foo</title>')).toBeLessThan(
      view.svg.indexOf('<title>http://b.example/Foo</title>'),
    );
  });

  it('escapes a class name that carries markup', () => {
    const reasoning = reasonOntology({
      id: 'escaping',
      classes: [{ id: 'http://example.org/a<script>' }],
      properties: [],
    });
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.svg).toContain('a&lt;script&gt;');
    expect(view.svg).not.toContain('<script>');
  });

  it('caps the drawing and states what it omitted', () => {
    const classes: { id: string; subClassOf?: string[] }[] = [
      { id: 'R1' },
      { id: 'A', subClassOf: ['R1'] },
    ];
    let previous = 'A';
    let index = 1;
    // R1, A and this chain make MAX_HIERARCHY_CLASSES rows; Z sorts after R1 and is the one cut.
    while (index <= MAX_HIERARCHY_CLASSES - 2) {
      const id = `A${String(index).padStart(2, '0')}`;
      classes.push({ id, subClassOf: [previous] });
      previous = id;
      index += 1;
    }
    classes.push({ id: 'Z' });
    const reasoning = reasonOntology({ id: 'cap', classes, properties: [] });
    expect(reasoning.classes).toHaveLength(MAX_HIERARCHY_CLASSES + 1);
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placed).toBe(MAX_HIERARCHY_CLASSES);
    expect(view.truncated).toBe(1);
    expect(view.roots).toBe(1);
    expect(view.maxDepth).toBe(MAX_HIERARCHY_CLASSES - 1);
    expect(view.caption).toContain(
      `1 class(es) omitted (the diagram holds ${String(MAX_HIERARCHY_CLASSES)}).`,
    );
    expect(view.svg).not.toContain('>Z</text>');
  });

  it('starts a fresh tree for each cycle and stops at the cap in the second pass', () => {
    const classes: { id: string; subClassOf?: string[] }[] = [];
    const pairs = Math.ceil((MAX_HIERARCHY_CLASSES + 2) / 2);
    for (let pair = 0; pair < pairs; pair += 1) {
      const left = `C${String(pair * 2).padStart(3, '0')}`;
      const right = `C${String(pair * 2 + 1).padStart(3, '0')}`;
      classes.push({ id: left, subClassOf: [right] }, { id: right, subClassOf: [left] });
    }
    const reasoning = reasonOntology({ id: 'cycles', classes, properties: [] });
    const view = reasoningDiagramOf(reasoning);
    expect(view).toBeDefined();
    if (view === undefined) return;
    expect(view.placed).toBe(MAX_HIERARCHY_CLASSES);
    expect(view.roots).toBe(MAX_HIERARCHY_CLASSES / 2);
    expect(view.truncated).toBe(reasoning.classes.length - MAX_HIERARCHY_CLASSES);
    // The last placed tree stops at the second member of its cycle, so the closing link is not
    // reached; the 23 placed cycles each count theirs.
    expect(view.skippedLinks).toBe(MAX_HIERARCHY_CLASSES / 2 - 1);
  });

  it('draws nothing for a reading with no classes', () => {
    expect(
      reasoningDiagramOf(reasonOntology({ id: 'empty', classes: [], properties: [] })),
    ).toBeUndefined();
  });

  it('prints the diagram as a figure on the reasoning page and omits it when empty', () => {
    const html = renderReasoningPage(chain);
    expect(html).toContain('<figure class="pg-figure"><svg');
    expect(html).toContain('reasoning-hierarchy');
    expect(html).toContain(
      '<figcaption>Class hierarchy: 3 of 3 class(es) placed in 1 root(s), depth 2.</figcaption>',
    );
    expect(html).toContain('.pg-svg-node-contradicted rect{fill:#ffebe9;stroke:#cf222e}');
    const empty = renderReasoningPage(reasonOntology({ id: 'empty', classes: [], properties: [] }));
    expect(empty).not.toContain('<figure');
    expect(empty).toContain('No classes declared.');
  });
});
