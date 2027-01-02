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
        { kind: 'metric', props: { label: 'expressions', value: '0' } },
        { kind: 'metric', props: { label: 'restrictions', value: '0' } },
        { kind: 'metric', props: { label: 'individuals', value: '0' } },
        { kind: 'metric', props: { label: 'properties', value: '2' } },
        { kind: 'metric', props: { label: 'links', value: '3' } },
        { kind: 'metric', props: { label: 'undeclared', value: '2' } },
        { kind: 'metric', props: { label: 'equivalents', value: '0' } },
        { kind: 'metric', props: { label: 'contradictions', value: '0' } },
        { kind: 'metric', props: { label: 'clashes', value: '0' } },
        { kind: 'metric', props: { label: 'equalities', value: '0' } },
        { kind: 'metric', props: { label: 'property clashes', value: '0' } },
        { kind: 'metric', props: { label: 'property violations', value: '0' } },
        { kind: 'metric', props: { label: 'literal facts', value: '0' } },
        { kind: 'metric', props: { label: 'literal violations', value: '0' } },
        { kind: 'metric', props: { label: 'cardinality clashes', value: '0' } },
        { kind: 'metric', props: { label: 'negative assertions', value: '0' } },
        { kind: 'metric', props: { label: 'negative literal assertions', value: '0' } },
        { kind: 'badge', props: { text: 'closed', tone: 'product' } },
        { kind: 'badge', props: { text: 'consistent', tone: 'product' } },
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
        { kind: 'metric', props: { label: 'expressions', value: '0' } },
        { kind: 'metric', props: { label: 'restrictions', value: '0' } },
        { kind: 'metric', props: { label: 'individuals', value: '0' } },
        { kind: 'metric', props: { label: 'properties', value: '0' } },
        { kind: 'metric', props: { label: 'links', value: '2' } },
        { kind: 'metric', props: { label: 'undeclared', value: '0' } },
        { kind: 'metric', props: { label: 'equivalents', value: '0' } },
        { kind: 'metric', props: { label: 'contradictions', value: '0' } },
        { kind: 'metric', props: { label: 'clashes', value: '0' } },
        { kind: 'metric', props: { label: 'equalities', value: '0' } },
        { kind: 'metric', props: { label: 'property clashes', value: '0' } },
        { kind: 'metric', props: { label: 'property violations', value: '0' } },
        { kind: 'metric', props: { label: 'literal facts', value: '0' } },
        { kind: 'metric', props: { label: 'literal violations', value: '0' } },
        { kind: 'metric', props: { label: 'cardinality clashes', value: '0' } },
        { kind: 'metric', props: { label: 'negative assertions', value: '0' } },
        { kind: 'metric', props: { label: 'negative literal assertions', value: '0' } },
        { kind: 'badge', props: { text: 'cyclic', tone: 'gap' } },
        { kind: 'badge', props: { text: 'consistent', tone: 'product' } },
      ],
    });
  });

  it('counts equivalent pairs once and marks a contradicted model with the gap badge', () => {
    const reasoning = reasonOntology({
      id: 'conflict',
      classes: [{ id: 'A', equivalentClass: ['B'], disjointWith: ['B'] }, { id: 'B' }],
      properties: [],
    });
    const tree = reasoningComponent(reasoning);
    expect(tree.children).toEqual(
      expect.arrayContaining([
        { kind: 'metric', props: { label: 'equivalents', value: '1' } },
        { kind: 'metric', props: { label: 'contradictions', value: '2' } },
        { kind: 'badge', props: { text: 'closed', tone: 'product' } },
        { kind: 'badge', props: { text: 'contradicted', tone: 'gap' } },
      ]),
    );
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

  it('draws the import summary before the reasoning panel when the document came from a file', () => {
    const html = renderReasoningPage(model(), {
      formatId: 'turtle',
      triples: 14,
      ignored: 2,
      droppedProperties: 1,
      expressions: 0,
      restrictions: 0,
      individuals: 0,
    });
    const sourceAt = html.indexOf('<section class="pg-source">');
    const panelAt = html.indexOf('class="pg-panel"');
    expect(sourceAt).toBeGreaterThan(-1);
    expect(panelAt).toBeGreaterThan(sourceAt);
    expect(html).toContain('<h2>Imported ontology</h2>');
    expect(html).toContain(
      '<span class="pg-metric-label">format</span><strong class="pg-metric-value">turtle</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">triples</span><strong class="pg-metric-value">14</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">ignored</span><strong class="pg-metric-value">2</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">dropped properties</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">expressions</span><strong class="pg-metric-value">0</strong>',
    );
  });

  it('prints class expression counts and definitions with escaped operand text', () => {
    const reasoning = reasonOntology({
      id: 'defs',
      classes: [
        { id: 'A' },
        { id: 'B' },
        { id: 'Pet', equivalentClass: ['e'] },
        { id: 'X<y>', equivalentClass: ['e2'] },
      ],
      properties: [],
      expressions: [
        { id: 'e', kind: 'intersection', of: ['B', 'A'] },
        { id: 'e2', kind: 'complement', of: ['<tag>'] },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(html).toContain(
      '<span class="pg-metric-label">expressions</span><strong class="pg-metric-value">2</strong>',
    );
    expect(html).toContain('<span class="pg-definition">(A ⊓ B)</span>');
    expect(html).toContain('<span class="pg-definition">¬&lt;tag&gt;</span>');
    expect(html).toContain('<code>X&lt;y&gt;</code>');
    expect(html).not.toContain('<tag>');
  });

  it('prints cardinality clashes, derived equalities and enumerations with escaped ids', () => {
    const reasoning = reasonOntology({
      id: 'cards',
      classes: [
        { id: 'Top' },
        { id: 'Tgt' },
        { id: 'None', equivalentClass: ['r0'] },
        { id: 'NoTgt', equivalentClass: ['r1'] },
        { id: 'Pair', equivalentClass: ['r2'] },
        { id: 'Color', oneOf: ['a<', 'b'] },
      ],
      properties: [{ id: 'p<', kind: 'object', domain: 'Top', range: 'Top' }],
      individuals: [
        { id: 'u<', types: ['None'], facts: [{ property: 'p<', object: 'v' }] },
        {
          id: 'u2',
          types: ['NoTgt'],
          facts: [
            { property: 'p<', object: 'v' },
            { property: 'p<', object: 'w' },
          ],
        },
        {
          id: 'u3',
          types: ['Pair'],
          facts: [
            { property: 'p<', object: 'a<' },
            { property: 'p<', object: 'b' },
          ],
        },
        { id: 'v', types: ['Tgt'] },
        { id: 'w' },
        { id: 'a<' },
        { id: 'b' },
      ],
      restrictions: [
        { id: 'r0', kind: 'maxCardinality', onProperty: 'p<', cardinality: 0 },
        {
          id: 'r1',
          kind: 'maxQualifiedCardinality',
          onProperty: 'p<',
          onClass: 'Tgt',
          cardinality: 0,
        },
        { id: 'r2', kind: 'maxCardinality', onProperty: 'p<', cardinality: 1 },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(html).toContain(
      '<span class="pg-metric-label">cardinality clashes</span><strong class="pg-metric-value">2</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">equalities</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain('pg-badge-gap">contradicted');
    expect(html).toContain(
      '<li class="pg-cardinality-clash"><code>u&lt;</code> belongs to <code>r0</code>, which allows no <code>p&lt;</code> value, yet has <code>v</code></li>',
    );
    expect(html).toContain(
      '<li class="pg-cardinality-clash"><code>u2</code> belongs to <code>r1</code>, which allows no <code>p&lt;</code> value in its filler class, yet has <code>v</code></li>',
    );
    expect(html).toContain(
      '<li class="pg-inferred-equality"><code>a&lt;</code> and <code>b</code> are the same by <code>cls-maxc2</code> on <code>r2</code></li>',
    );
    expect(html).toContain('<span class="pg-definition">≤1 p&lt;</span>');
    expect(html).toContain('<span class="pg-definition">{a&lt;, b}</span>');
  });

  it('counts restrictions and prints their definitions with escaped ids', () => {
    const reasoning = reasonOntology({
      id: 'restricted',
      classes: [
        { id: 'Fixed', equivalentClass: ['r1'] },
        { id: 'Safe', equivalentClass: ['r2'] },
        { id: 'Parent', equivalentClass: ['r3'] },
      ],
      properties: [{ id: 'p<', kind: 'object', domain: 'Parent', range: 'Parent' }],
      individuals: [{ id: 'a<' }],
      restrictions: [
        { id: 'r1', kind: 'hasValue', onProperty: 'p<', value: 'a<' },
        { id: 'r2', kind: 'allValuesFrom', onProperty: 'p<', onClass: '<tag>' },
        { id: 'r3', kind: 'someValuesFrom', onProperty: 'p<', onClass: 'r2' },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(html).toContain(
      '<span class="pg-metric-label">restrictions</span><strong class="pg-metric-value">3</strong>',
    );
    expect(html).toContain('<span class="pg-definition">∃p&lt;.{a&lt;}</span>');
    expect(html).toContain('<span class="pg-definition">∀p&lt;.&lt;tag&gt;</span>');
    expect(html).not.toContain('<tag>');
  });

  it('refuses to print an import summary the catalogue refuses', () => {
    expect(() =>
      renderReasoningPage(model(), {
        formatId: 'bad<x>',
        triples: 1,
        ignored: 0,
        droppedProperties: 0,
        expressions: 0,
        restrictions: 0,
        individuals: 0,
      }),
    ).toThrow(/portal refused the ontology source view/);
  });

  it('renders equivalents, super-properties and contradiction lines with escaped text', () => {
    const reasoning = reasonOntology({
      id: 'extra',
      classes: [
        { id: 'A', equivalentClass: ['B'] },
        { id: 'B' },
        { id: 'C', disjointWith: ['A'] },
        { id: 'D', subClassOf: ['A', 'C'] },
        { id: 'E', disjointWith: ['E'] },
      ],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'B', subPropertyOf: ['q'] },
        { id: 'q', kind: 'object', domain: 'A', range: 'B' },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(html).toContain('<span class="pg-equivalents">≡ B</span>');
    expect(html).toContain('<span class="pg-super-properties">⊑ q</span>');
    expect(html).toContain(
      '<li class="pg-contradiction"><code>D</code> is both <code>A</code> and <code>C</code></li>',
    );
    expect(html).toContain(
      '<li class="pg-contradiction"><code>E</code> is disjoint with itself</li>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">equivalents</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">contradictions</span><strong class="pg-metric-value">2</strong>',
    );
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe = reasonOntology({ id: 'bad<x>', classes: [], properties: [] });
    expect(() => renderReasoningPage(unsafe)).toThrow(
      /portal refused the reasoning view: root\.children\[0\]\.props\.value/,
    );
  });
});

describe('renderReasoningPage individuals', () => {
  it('prints asserted and inferred types and facts for each individual', () => {
    const reasoning = reasonOntology({
      id: 'abox',
      classes: [{ id: 'A', subClassOf: ['C'] }, { id: 'C' }],
      properties: [
        { id: 'p', kind: 'object', domain: 'A', range: 'A' },
        { id: 'q', kind: 'object', domain: 'A', range: 'A', chain: ['p', 'p'] },
      ],
      individuals: [
        { id: 'x', types: ['A'], facts: [{ property: 'p', object: 'y' }] },
        { id: 'y', facts: [{ property: 'p', object: 'z' }] },
        { id: 'z' },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(html).toContain(
      '<span class="pg-metric-label">individuals</span><strong class="pg-metric-value">3</strong>',
    );
    expect(html).toContain(
      '<li class="pg-individual"><code>x</code> <span class="pg-types">A</span> ' +
        '<span class="pg-inferred-types">⊨ C</span> <span class="pg-facts">p → y</span> ' +
        '<span class="pg-inferred-facts">⊨ q → z</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-individual"><code>y</code> <span class="pg-inferred-types">⊨ A, C</span> ' +
        '<span class="pg-facts">p → z</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-individual"><code>z</code> <span class="pg-inferred-types">⊨ A, C</span></li>',
    );
  });

  it('prints individual contradictions, the chain and a contradicted badge with escaped ids', () => {
    const reasoning = reasonOntology({
      id: 'clash',
      classes: [{ id: 'A', disjointWith: ['B'] }, { id: 'B' }, { id: 'S', disjointWith: ['S'] }],
      properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'A', chain: ['p', 'p'] }],
      individuals: [
        { id: 'a<b>', types: ['A', 'B'] },
        { id: 's', types: ['S', 'A'] },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(html).toContain(
      '<li class="pg-individual-contradiction"><code>a&lt;b&gt;</code> is both <code>A</code> and <code>B</code></li>',
    );
    expect(html).toContain(
      '<li class="pg-individual-contradiction"><code>s</code> is disjoint with itself</li>',
    );
    expect(html).toContain('<span class="pg-chain">∘ p p</span>');
    expect(html).not.toContain('<b>');
    expect(reasoningComponent(reasoning).children).toEqual(
      expect.arrayContaining([{ kind: 'badge', props: { text: 'contradicted', tone: 'gap' } }]),
    );
  });

  it('prints an individual that is disjoint with itself once and keeps the page free of an empty list', () => {
    const selfClash = renderReasoningPage(
      reasonOntology({
        id: 'self',
        classes: [{ id: 'S', disjointWith: ['S'] }],
        properties: [],
        individuals: [{ id: 'only', types: ['S'] }],
      }),
    );
    expect(selfClash).toContain(
      '<li class="pg-individual-contradiction"><code>only</code> is disjoint with itself</li>',
    );
    const noIndividuals = renderReasoningPage(model());
    expect(noIndividuals).not.toContain('pg-individuals');
    expect(noIndividuals).not.toContain('pg-individual-contradiction');
  });

  it('reports the imported individual count in the source panel', () => {
    const html = renderReasoningPage(model(), {
      formatId: 'turtle',
      triples: 20,
      ignored: 0,
      droppedProperties: 0,
      expressions: 0,
      restrictions: 0,
      individuals: 3,
    });
    expect(html).toContain(
      '<span class="pg-metric-label">individuals</span><strong class="pg-metric-value">3</strong>',
    );
  });

  it('prints sameAs groups, differentFrom links and equality clashes with escaped ids', () => {
    const reasoning = reasonOntology({
      id: 'equality',
      classes: [{ id: 'A' }],
      properties: [],
      individuals: [
        { id: 'a<b>', sameAs: ['c'], differentFrom: ['d'] },
        { id: 'c' },
        { id: 'd', differentFrom: ['d'] },
        { id: 'e', sameAs: ['f'], differentFrom: ['f'] },
        { id: 'f' },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(html).toContain(
      '<span class="pg-metric-label">clashes</span><strong class="pg-metric-value">2</strong>',
    );
    expect(reasoningComponent(reasoning).children).toEqual(
      expect.arrayContaining([
        { kind: 'metric', props: { label: 'clashes', value: '2' } },
        { kind: 'metric', props: { label: 'equalities', value: '0' } },
        { kind: 'metric', props: { label: 'property clashes', value: '0' } },
        { kind: 'metric', props: { label: 'property violations', value: '0' } },
        { kind: 'badge', props: { text: 'contradicted', tone: 'gap' } },
      ]),
    );
    expect(html).toContain(
      '<li class="pg-individual"><code>a&lt;b&gt;</code> ' +
        '<span class="pg-same-as">≡ c</span> <span class="pg-different-from">≠ d</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-equality-clash"><code>d</code> is different from itself</li>',
    );
    expect(html).toContain(
      '<li class="pg-equality-clash"><code>e</code> and <code>f</code> are stated both the same and different</li>',
    );
    expect(html).not.toContain('<b>');
  });
  it('prints functional flags, a class key and derived equalities with escaped text', () => {
    const reasoning = reasonOntology({
      id: 'characteristics',
      classes: [{ id: 'Person', hasKey: ['email'] }, { id: 'Mail' }],
      properties: [
        { id: 'email', kind: 'object', domain: 'Person', range: 'Mail', inverseFunctional: true },
        { id: 'owns', kind: 'object', domain: 'Person', range: 'Mail', functional: true },
      ],
      individuals: [
        {
          id: 'a<x>',
          types: ['Person'],
          facts: [
            { property: 'owns', object: 'm1' },
            { property: 'owns', object: 'm2' },
          ],
        },
        { id: 'm1' },
        { id: 'm2' },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(reasoning.inferredEqualities).toEqual([
      { rule: 'prp-fp', via: 'owns', individuals: ['m1', 'm2'] },
    ]);
    expect(reasoningComponent(reasoning).children).toEqual(
      expect.arrayContaining([
        { kind: 'metric', props: { label: 'equalities', value: '1' } },
        { kind: 'badge', props: { text: 'consistent', tone: 'product' } },
      ]),
    );
    expect(html).toContain('<span class="pg-has-key">key email</span>');
    expect(html).toContain('<span class="pg-functional">functional</span>');
    expect(html).toContain('<span class="pg-inverse-functional">inverse functional</span>');
    expect(html).toContain(
      '<li class="pg-inferred-equality"><code>m1</code> and <code>m2</code> are the same by <code>prp-fp</code> on <code>owns</code></li>',
    );
    expect(html).toContain('<code>a&lt;x&gt;</code>');
    expect(html).not.toContain('<x>');
  });

  it('prints inverse and disjoint property links and both property clash forms with escaped text', () => {
    const reasoning = reasonOntology({
      id: 'links',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'i', kind: 'object', domain: 'A', range: 'A', inverseOf: ['q'] },
        {
          id: 'p<x>',
          kind: 'object',
          domain: 'A',
          range: 'A',
          disjointWith: ['q'],
        },
        { id: 'q', kind: 'object', domain: 'A', range: 'A' },
        { id: 's', kind: 'object', domain: 'A', range: 'A', disjointWith: ['s'] },
      ],
      individuals: [
        {
          id: 'a<x>',
          facts: [
            { property: 'i', object: 'b' },
            { property: 'p<x>', object: 'b' },
            { property: 'q', object: 'b' },
          ],
        },
        { id: 'b', facts: [{ property: 's', object: 'b' }] },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(reasoning.propertyClashes).toEqual([
      { properties: ['p<x>', 'q'], individuals: ['a<x>', 'b'] },
      { properties: ['s', 's'], individuals: ['b', 'b'] },
    ]);
    expect(reasoningComponent(reasoning).children).toEqual(
      expect.arrayContaining([
        { kind: 'metric', props: { label: 'property clashes', value: '2' } },
        { kind: 'badge', props: { text: 'contradicted', tone: 'gap' } },
      ]),
    );
    expect(html).toContain('<span class="pg-inverse-of">inverse q</span>');
    expect(html).toContain('<span class="pg-disjoint-with">disjoint q</span>');
    expect(html).toContain('<span class="pg-disjoint-with">disjoint p&lt;x&gt;</span>');
    expect(html).toContain('<span class="pg-disjoint-with">disjoint s</span>');
    expect(html).toContain(
      '<li class="pg-property-clash"><code>a&lt;x&gt;</code> and <code>b</code> are related by both <code>p&lt;x&gt;</code> and <code>q</code>, which are disjoint properties</li>',
    );
    expect(html).toContain(
      '<li class="pg-property-clash"><code>b</code> and <code>b</code> are related by <code>s</code>, which is disjoint with itself</li>',
    );
  });

  it('prints symmetric, transitive, asymmetric and irreflexive flags and both violation sentences', () => {
    const reasoning = reasonOntology({
      id: 'characteristics',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'asym', kind: 'object', domain: 'A', range: 'A', asymmetric: true },
        { id: 'irr', kind: 'object', domain: 'A', range: 'A', irreflexive: true },
        { id: 'sym', kind: 'object', domain: 'A', range: 'A', symmetric: true },
        { id: 'tr', kind: 'object', domain: 'A', range: 'A', transitive: true },
      ],
      individuals: [
        {
          id: 'a<x>',
          facts: [
            { property: 'asym', object: 'b' },
            { property: 'irr', object: 'a<x>' },
          ],
        },
        { id: 'b', facts: [{ property: 'asym', object: 'a<x>' }] },
      ],
    });
    const html = renderReasoningPage(reasoning);
    expect(reasoning.propertyViolations).toEqual([
      { property: 'asym', rule: 'prp-asyp', individuals: ['a<x>', 'b'] },
      { property: 'irr', rule: 'prp-irp', individuals: ['a<x>', 'a<x>'] },
    ]);
    expect(reasoningComponent(reasoning).children).toEqual(
      expect.arrayContaining([
        { kind: 'metric', props: { label: 'property violations', value: '2' } },
        { kind: 'badge', props: { text: 'contradicted', tone: 'gap' } },
      ]),
    );
    expect(html).toContain('<span class="pg-asymmetric">asymmetric</span>');
    expect(html).toContain('<span class="pg-irreflexive">irreflexive</span>');
    expect(html).toContain('<span class="pg-symmetric">symmetric</span>');
    expect(html).toContain('<span class="pg-transitive">transitive</span>');
    expect(html).toContain(
      '<li class="pg-property-violation"><code>a&lt;x&gt;</code> and <code>b</code> are related by <code>asym</code> in both directions, which is asymmetric</li>',
    );
    expect(html).toContain(
      '<li class="pg-property-violation"><code>a&lt;x&gt;</code> and <code>a&lt;x&gt;</code> are related by <code>irr</code>, which is irreflexive</li>',
    );
  });
});

describe('equivalent properties and negative assertions rendering', () => {
  it('counts negative assertions, flags a denial as contradicted and escapes ids', () => {
    const reasoning = reasonOntology({
      id: 'denied',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'p<', kind: 'object', domain: 'A', range: 'A', equivalentProperty: ['q'] },
        { id: 'q', kind: 'object', domain: 'A', range: 'A' },
      ],
      individuals: [
        { id: 'a<', facts: [{ property: 'q', object: 'b' }] },
        { id: 'b' },
        { id: 'c' },
      ],
      negativeAssertions: [
        { source: 'a<', property: 'p<', target: 'b' },
        { source: 'a<', property: 'p<', target: 'c' },
      ],
    });
    expect(reasoning.propertyViolations).toEqual([
      { property: 'p<', rule: 'prp-npa1', individuals: ['a<', 'b'] },
    ]);
    expect(reasoningComponent(reasoning).children).toEqual(
      expect.arrayContaining([
        { kind: 'metric', props: { label: 'negative assertions', value: '2' } },
        { kind: 'metric', props: { label: 'property violations', value: '1' } },
        { kind: 'badge', props: { text: 'contradicted', tone: 'gap' } },
      ]),
    );
    const html = renderReasoningPage(reasoning);
    expect(html).toContain('<span class="pg-equivalent-property">equivalent q</span>');
    expect(html).toContain(
      '<li class="pg-property-violation"><code>a&lt;</code> and <code>b</code> are related by <code>p&lt;</code>, which a negative property assertion denies</li>',
    );
    expect(html).toContain(
      '<li class="pg-negative-assertion"><code>a&lt;</code> <code>p&lt;</code> <code>b</code> is denied</li>',
    );
    expect(html).toContain(
      '<li class="pg-negative-assertion"><code>a&lt;</code> <code>p&lt;</code> <code>c</code> is denied</li>',
    );
  });
});

describe('datatype literal rendering', () => {
  it('prints literal facts, inferred literal facts, literal denials and their contradictions', () => {
    const reasoning = reasonOntology({
      id: 'literal-render',
      classes: [{ id: 'A' }],
      properties: [
        { id: 'age', kind: 'datatype', domain: 'A', range: 'xsd:integer' },
        { id: 'label', kind: 'datatype', domain: 'A', range: 'xsd:string' },
        {
          id: 'name',
          kind: 'datatype',
          domain: 'A',
          range: 'xsd:string',
          subPropertyOf: ['label'],
        },
      ],
      individuals: [
        {
          id: 'a<',
          literalFacts: [
            { property: 'name', value: '<b>x</b>' },
            { property: 'name', value: 'Bob', language: 'en' },
            {
              property: 'age',
              value: '15',
              datatype: 'http://www.w3.org/2001/XMLSchema#integer',
            },
          ],
        },
        { id: 'z' },
      ],
      negativeLiteralAssertions: [
        { source: 'a<', property: 'name', value: '<b>x</b>' },
        { source: 'z', property: 'age', value: '15' },
      ],
    });
    expect(reasoning.literalViolations).toEqual([
      { source: 'a<', property: 'name', literal: '"<b>x</b>"' },
    ]);
    expect(reasoningComponent(reasoning).children).toEqual(
      expect.arrayContaining([
        { kind: 'metric', props: { label: 'literal facts', value: '5' } },
        { kind: 'metric', props: { label: 'literal violations', value: '1' } },
        { kind: 'metric', props: { label: 'negative literal assertions', value: '2' } },
        { kind: 'badge', props: { text: 'contradicted', tone: 'gap' } },
      ]),
    );
    const html = renderReasoningPage(reasoning);
    expect(html).toContain(
      '<span class="pg-literal-facts">age → &quot;15&quot;^^http://www.w3.org/2001/XMLSchema#integer, ' +
        'name → &quot;&lt;b&gt;x&lt;/b&gt;&quot;, name → &quot;Bob&quot;@en</span>',
    );
    expect(html).toContain(
      '<span class="pg-inferred-literal-facts">⊨ label → &quot;&lt;b&gt;x&lt;/b&gt;&quot;, ' +
        'label → &quot;Bob&quot;@en</span>',
    );
    expect(html).toContain(
      '<li class="pg-literal-violation"><code>a&lt;</code> is related to ' +
        '<code>&quot;&lt;b&gt;x&lt;/b&gt;&quot;</code> by <code>name</code>, ' +
        'which a negative literal assertion denies</li>',
    );
    expect(html).toContain(
      '<li class="pg-negative-literal-assertion"><code>a&lt;</code> <code>name</code> ' +
        '<code>&quot;&lt;b&gt;x&lt;/b&gt;&quot;</code> is denied</li>',
    );
    expect(html).toContain(
      '<li class="pg-negative-literal-assertion"><code>z</code> <code>age</code> ' +
        '<code>&quot;15&quot;</code> is denied</li>',
    );
  });
});
