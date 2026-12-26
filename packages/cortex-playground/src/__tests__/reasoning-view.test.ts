import { describe, expect, it } from 'vitest';

import { reasonOntology, reasoningComponent, renderReasoningPage } from '../index.js';

function model() {
  return reasonOntology({
    id: 'animals',
    classes: [
      { id: 'Agent', subClassOf: ['Thing'] },
      { id: 'Customer', subClassOf: ['Agent'] },
      { id: 'hidden-class-marker' },
    ],
    properties: [
      { id: 'name', kind: 'datatype', domain: 'Agent', range: 'xsd:string' },
      { id: 'places', kind: 'object', domain: 'Customer', range: 'Order' },
    ],
  });
}

describe('reasoningComponent', () => {
  it('summarises ids, counts and a closed badge without class text', () => {
    const tree = reasoningComponent(model());
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Ontology reasoning' },
      children: [
        { kind: 'metric', props: { label: 'ontology', value: 'animals' } },
        { kind: 'metric', props: { label: 'classes', value: '3' } },
        { kind: 'metric', props: { label: 'properties', value: '2' } },
        { kind: 'metric', props: { label: 'links', value: '3' } },
        { kind: 'metric', props: { label: 'undeclared', value: '2' } },
        { kind: 'badge', props: { text: 'closed', tone: 'product' } },
      ],
    });
    expect(JSON.stringify(tree)).not.toContain('hidden-class-marker');
  });

  it('marks a cyclic model with the gap badge', () => {
    const reasoning = reasonOntology({
      id: 'loop',
      classes: [
        { id: 'A', subClassOf: ['B'] },
        { id: 'B', subClassOf: ['A'] },
      ],
      properties: [],
    });
    expect(reasoningComponent(reasoning)).toMatchObject({
      children: [
        { kind: 'metric', props: { label: 'ontology', value: 'loop' } },
        { kind: 'metric', props: { label: 'classes', value: '2' } },
        { kind: 'metric', props: { label: 'properties', value: '0' } },
        { kind: 'metric', props: { label: 'links', value: '2' } },
        { kind: 'metric', props: { label: 'undeclared', value: '0' } },
        { kind: 'badge', props: { text: 'cyclic', tone: 'gap' } },
      ],
    });
  });
});

describe('renderReasoningPage', () => {
  it('renders the panel, the ancestor chains, the inherited properties and the property table', () => {
    const html = renderReasoningPage(model());
    expect(html).toContain('<h1>Ontology reasoning</h1>');
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain('<li class="pg-class"><code>Agent</code>');
    expect(html).toContain('<span class="pg-ancestors">Thing</span>');
    expect(html).toContain('<span class="pg-inherited">name</span>');
    expect(html).toContain(
      '<li class="pg-class"><code>Customer</code> <span class="pg-ancestors">Agent → Thing</span>',
    );
    expect(html).toContain('<span class="pg-inherited">name, places</span>');
    expect(html).toContain(
      '<li class="pg-property"><code>places</code> <span class="pg-kind">object</span> ' +
        '<span class="pg-domain">Customer</span> → <span class="pg-range">Order</span></li>',
    );
    expect(html).toContain('Undeclared references: Order, Thing');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain('<script');
  });

  it('escapes markup in class ids, ancestors, properties and warnings', () => {
    const reasoning = reasonOntology({
      id: 'esc-model',
      classes: [{ id: 'a<b>', subClassOf: ['p&q'] }],
      properties: [{ id: 'r"s', kind: 'object', domain: 'a<b>', range: 'x<y>' }],
    });
    const html = renderReasoningPage(reasoning);
    expect(html).toContain('<code>a&lt;b&gt;</code>');
    expect(html).toContain('<span class="pg-ancestors">p&amp;q</span>');
    expect(html).toContain('Undeclared references: p&amp;q, x&lt;y&gt;');
    expect(html).toContain('<code>r&quot;s</code>');
    expect(html).toContain('<span class="pg-range">x&lt;y&gt;</span>');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<y>');
  });

  it('reports a subclass cycle and shows an empty model without lists', () => {
    const cyclic = renderReasoningPage(
      reasonOntology({
        id: 'loop',
        classes: [
          { id: 'A', subClassOf: ['B'] },
          { id: 'B', subClassOf: ['A'] },
        ],
        properties: [],
      }),
    );
    expect(cyclic).toContain('Subclass cycle: A, B');
    expect(cyclic).not.toContain('Undeclared references');
    expect(cyclic).not.toContain('<ul class="pg-properties">');

    const empty = renderReasoningPage(reasonOntology({ id: 'empty', classes: [], properties: [] }));
    expect(empty).toContain('No classes declared.');
    expect(empty).not.toContain('<ul class="pg-classes">');
    expect(empty).not.toContain('<p class="pg-warning">');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe = reasonOntology({ id: 'bad<x>', classes: [], properties: [] });
    expect(() => renderReasoningPage(unsafe)).toThrow(
      /portal refused the reasoning view: root\.children\[0\]\.props\.value/,
    );
  });
});
