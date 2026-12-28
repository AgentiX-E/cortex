/**
 * SWRL rule readings: the label projection over decoder chunks, every malformed label and atom
 * shape it refuses by name, and the end-to-end reading of XML, RDF and human-readable uploads.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { readSwrl, swrlOf } from '../index.js';
import type { SwrlReading } from '../index.js';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const SWRLB = 'http://www.w3.org/2003/11/swrlb#';

function chunk(labels?: Record<string, string>): NormalisedChunk {
  return {
    id: 'c',
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
  };
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

const V = (n: string) => ({ t: 'v', n });
const I = (v: string) => ({ t: 'i', v });
const D = (v: string, d: string, l?: string) =>
  l === undefined ? { t: 'd', v, d } : { t: 'd', v, d, l };

const HEAD = [
  { a: 'class', c: 'urn:Adult', x: V('x') },
  { a: 'same', args: [V('x'), I('urn:bob')] },
];
const BODY = [
  { a: 'class', c: 'urn:Person', x: V('x') },
  { a: 'range', c: 'urn:Number', x: V('n') },
  { a: 'object', p: 'urn:parentOf', x: V('x'), y: I('urn:bob') },
  { a: 'data', p: 'urn:age', x: V('x'), y: D('42', `${XSD}integer`) },
  { a: 'data', p: 'urn:label', x: V('x'), y: D('Ann', `${RDF}langString`, 'en') },
  { a: 'same', args: [V('x'), V('y')] },
  { a: 'different', args: [V('x'), I('urn:carol')] },
  { a: 'builtin', b: `${SWRLB}greaterThan`, args: [V('n'), D('0', `${XSD}integer`)] },
];

function ruleLabels(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const base: Record<string, string | undefined> = {
    swrlElement: 'rule',
    swrlIndex: '1',
    swrlSyntax: 'xml',
    swrlVariables: 'x n y',
    swrlName: 'urn:rule-one',
    swrlHead: JSON.stringify(HEAD),
    swrlBody: JSON.stringify(BODY),
    ...overrides,
  };
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

function ruleBodyOverride(body: unknown, head: unknown = HEAD): Record<string, string> {
  return ruleLabels({
    swrlHead: typeof head === 'string' ? head : JSON.stringify(head),
    swrlBody: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('swrlOf', () => {
  it('projects every atom kind, the rule fields and foreign chunks', () => {
    const projection = swrlOf([
      chunk(),
      chunk(ruleLabels()),
      chunk(
        ruleLabels({
          swrlIndex: '2',
          swrlSyntax: 'xml',
          swrlVariables: undefined,
          swrlName: undefined,
          swrlHead: JSON.stringify([{ a: 'class', c: 'urn:Thing', x: I('urn:a') }]),
          swrlBody: '[]',
        }),
      ),
    ]);
    expect(projection.syntax).toBe('xml');
    expect(projection.otherChunks).toBe(1);
    expect(projection.rules).toHaveLength(2);
    expect(projection.rules[0]).toEqual({
      index: '1',
      element: 'rule',
      syntax: 'xml',
      variables: ['x', 'n', 'y'],
      name: 'urn:rule-one',
      head: HEAD,
      body: BODY,
    });
    expect(projection.rules[1]).toEqual({
      index: '2',
      element: 'rule',
      syntax: 'xml',
      variables: [],
      head: [{ a: 'class', c: 'urn:Thing', x: I('urn:a') }],
      body: [],
    });
    expect('name' in (projection.rules[1] ?? {})).toBe(false);
    expect(swrlOf([])).toEqual({ rules: [], otherChunks: 0 });
  });

  it('keeps a literal with an empty lexical form', () => {
    const projection = swrlOf([
      chunk(
        ruleLabels({
          swrlHead: JSON.stringify([{ a: 'class', c: 'urn:C', x: V('x') }]),
          swrlBody: JSON.stringify([
            { a: 'data', p: 'urn:p', x: V('x'), y: D('', `${XSD}string`) },
          ]),
        }),
      ),
    ]);
    expect(projection.rules[0]?.body).toEqual([
      { a: 'data', p: 'urn:p', x: V('x'), y: D('', `${XSD}string`) },
    ]);
  });

  it('refuses malformed chunks, syntaxes, indexes and duplicate or mixed rules', () => {
    expect(errorOf(() => swrlOf([chunk({ swrlElement: 'fact' })]))).toBe(
      'swrlOf received unknown swrlElement "fact"',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlIndex: '0' }))]))).toBe(
      'swrlOf received a rule with an invalid swrlIndex',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlIndex: 'x' }))]))).toBe(
      'swrlOf received a rule with an invalid swrlIndex',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlSyntax: undefined }))]))).toBe(
      'swrlOf received a SWRL chunk with an unknown swrlSyntax',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlSyntax: 'turtle' }))]))).toBe(
      'swrlOf received a SWRL chunk with an unknown swrlSyntax',
    );
    expect(
      errorOf(() =>
        swrlOf([chunk(ruleLabels()), chunk(ruleLabels({ swrlIndex: '2', swrlSyntax: 'rdf' }))]),
      ),
    ).toBe('swrlOf received mixed swrlSyntax values');
    expect(errorOf(() => swrlOf([chunk(ruleLabels()), chunk(ruleLabels())]))).toBe(
      'swrlOf received duplicate rule index "1"',
    );
  });

  it('refuses malformed rule fields and atom arrays', () => {
    for (const field of ['swrlHead', 'swrlBody']) {
      expect(errorOf(() => swrlOf([chunk(ruleLabels({ [field]: undefined }))]))).toBe(
        `swrlOf needs every rule to carry a non-blank ${field}`,
      );
      expect(errorOf(() => swrlOf([chunk(ruleLabels({ [field]: '  ' }))]))).toBe(
        `swrlOf needs every rule to carry a non-blank ${field}`,
      );
      expect(errorOf(() => swrlOf([chunk(ruleLabels({ [field]: '[' }))]))).toBe(
        `swrlOf received a malformed ${field}`,
      );
      expect(errorOf(() => swrlOf([chunk(ruleLabels({ [field]: '{}' }))]))).toBe(
        `swrlOf received a malformed ${field}`,
      );
    }
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlHead: '[]' }))]))).toBe(
      'swrlOf received a rule with an empty swrlHead',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlName: ' ' }))]))).toBe(
      'swrlOf received a malformed swrlName',
    );
  });

  it('refuses malformed variable lists', () => {
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlVariables: ' ' }))]))).toBe(
      'swrlOf received a malformed swrlVariables',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlVariables: ' x' }))]))).toBe(
      'swrlOf received a malformed swrlVariables',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlVariables: 'x  y' }))]))).toBe(
      'swrlOf received a malformed swrlVariables',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlVariables: 'x ' }))]))).toBe(
      'swrlOf received a malformed swrlVariables',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlVariables: 'x\ty' }))]))).toBe(
      'swrlOf received a malformed swrlVariables',
    );
    expect(errorOf(() => swrlOf([chunk(ruleLabels({ swrlVariables: 'x x' }))]))).toBe(
      'swrlOf received duplicate variables in swrlVariables',
    );
  });

  it('refuses malformed terms in every argument position', () => {
    const classAtom = (x: unknown) => ruleBodyOverride([{ a: 'class', c: 'urn:C', x }]);
    expect(errorOf(() => swrlOf([chunk(classAtom('x'))]))).toBe(
      'swrlOf received a malformed class atom',
    );
    expect(errorOf(() => swrlOf([chunk(classAtom([]))]))).toBe(
      'swrlOf received a malformed class atom',
    );
    expect(errorOf(() => swrlOf([chunk(classAtom({ t: 'v', n: 'x', extra: '1' }))]))).toBe(
      'swrlOf received a malformed class atom',
    );
    expect(errorOf(() => swrlOf([chunk(classAtom({ t: 'v' }))]))).toBe(
      'swrlOf received a malformed class atom',
    );
    expect(errorOf(() => swrlOf([chunk(classAtom({ t: 'v', n: '' }))]))).toBe(
      'swrlOf received a malformed class atom',
    );
    expect(errorOf(() => swrlOf([chunk(classAtom({ t: 'i', v: 1 }))]))).toBe(
      'swrlOf received a malformed class atom',
    );
    expect(errorOf(() => swrlOf([chunk(classAtom({ t: 'd', v: '1', d: 'urn:int' }))]))).toBe(
      'swrlOf received an object that is neither a variable nor an individual in class atom',
    );
    const rangeAtom = (x: unknown) => ruleBodyOverride([{ a: 'range', c: 'urn:C', x }]);
    expect(errorOf(() => swrlOf([chunk(rangeAtom({ t: 'i', v: 'urn:a' }))]))).toBe(
      'swrlOf received an object that is neither a variable nor a literal in range atom',
    );
    expect(errorOf(() => swrlOf([chunk(rangeAtom({ t: 'd', v: 1, d: 'urn:int' }))]))).toBe(
      'swrlOf received a malformed range atom',
    );
    expect(errorOf(() => swrlOf([chunk(rangeAtom({ t: 'd', v: '1', d: '', l: 'en' }))]))).toBe(
      'swrlOf received a malformed range atom',
    );
    expect(
      errorOf(() => swrlOf([chunk(rangeAtom({ t: 'd', v: '1', d: 'urn:int', l: ' ' }))])),
    ).toBe('swrlOf received a malformed range atom');
    expect(
      errorOf(() => swrlOf([chunk(rangeAtom({ t: 'd', v: '1', d: 'urn:int', x: '1' }))])),
    ).toBe('swrlOf received a malformed range atom');
    const objectAtom = (x: unknown, y: unknown) =>
      ruleBodyOverride([{ a: 'object', p: 'urn:p', x, y }]);
    expect(errorOf(() => swrlOf([chunk(objectAtom(V('x'), D('1', 'urn:int')))]))).toBe(
      'swrlOf received an object that is neither a variable nor an individual in object atom',
    );
    expect(swrlOf([chunk(objectAtom(V('x'), V('y')))]).rules[0]?.body).toEqual([
      { a: 'object', p: 'urn:p', x: V('x'), y: V('y') },
    ]);
    const dataAtom = (x: unknown, y: unknown) =>
      ruleBodyOverride([{ a: 'data', p: 'urn:p', x, y }]);
    expect(errorOf(() => swrlOf([chunk(dataAtom(I('urn:a'), I('urn:b')))]))).toBe(
      'swrlOf received an object that is neither a variable nor a literal in data atom',
    );
  });

  it('refuses malformed atoms and argument counts', () => {
    expect(errorOf(() => swrlOf([chunk(ruleBodyOverride([{ a: 'unknown' }]))]))).toBe(
      'swrlOf received an unknown atom kind "unknown"',
    );
    expect(errorOf(() => swrlOf([chunk(ruleBodyOverride([{ a: 'class', c: 'urn:C' }]))]))).toBe(
      'swrlOf received a malformed class atom',
    );
    expect(
      errorOf(() =>
        swrlOf([chunk(ruleBodyOverride([{ a: 'class', c: 'urn:C', x: V('x'), z: 1 }]))]),
      ),
    ).toBe('swrlOf received a malformed class atom');
    expect(errorOf(() => swrlOf([chunk(ruleBodyOverride([{ a: 'same', args: [V('x')] }]))]))).toBe(
      'swrlOf received a same atom with fewer than two arguments',
    );
    expect(
      errorOf(() => swrlOf([chunk(ruleBodyOverride([{ a: 'different', args: [V('x')] }]))])),
    ).toBe('swrlOf received a different atom with fewer than two arguments');
    expect(
      errorOf(() => swrlOf([chunk(ruleBodyOverride([{ a: 'builtin', b: 'urn:b', args: [] }]))])),
    ).toBe('swrlOf received a builtin atom without arguments');
    expect(
      errorOf(() => swrlOf([chunk(ruleBodyOverride([{ a: 'builtin', b: 'urn:b', args: 'x' }]))])),
    ).toBe('swrlOf received a malformed builtin atom');
    expect(
      errorOf(() => swrlOf([chunk(ruleBodyOverride([{ a: 'builtin', args: [V('x')] }]))])),
    ).toBe('swrlOf received a malformed builtin atom');
  });
});

describe('readSwrl', () => {
  const XML = `<?xml version="1.0"?>
<swrlx:Ontology xmlns:swrlx="http://www.w3.org/2003/11/swrlx"
  xmlns:ruleml="http://www.ruleml.org/0.91/xsd" xmlns:owlx="http://www.w3.org/2003/05/owl-xml">
  <ruleml:imp>
    <ruleml:_rlab ruleml:href="urn:rule-one"/>
    <ruleml:_body>
      <swrlx:classAtom><owlx:Class owlx:name="urn:Person"/><ruleml:var>x</ruleml:var></swrlx:classAtom>
    </ruleml:_body>
    <ruleml:_head>
      <swrlx:classAtom><owlx:Class owlx:name="urn:Adult"/><ruleml:var>x</ruleml:var></swrlx:classAtom>
    </ruleml:_head>
  </ruleml:imp>
</swrlx:Ontology>`;

  it('reads an XML upload into rules, syntax and refusals', async () => {
    const reading: SwrlReading = await readSwrl('rules.swrlx', new TextEncoder().encode(XML));
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.fileName).toBe('rules.swrlx');
      expect(reading.formatId).toBe('swrl');
      expect(reading.syntax).toBe('xml');
      expect(reading.otherChunks).toBe(0);
      expect(reading.rules).toEqual([
        {
          index: '1',
          element: 'rule',
          syntax: 'xml',
          variables: ['x'],
          name: 'urn:rule-one',
          head: [{ a: 'class', c: 'urn:Adult', x: V('x') }],
          body: [{ a: 'class', c: 'urn:Person', x: V('x') }],
        },
      ]);
    }
  });

  it('reads a human-readable upload and a refused upload', async () => {
    const presentation = await readSwrl(
      'rules.swrl',
      new TextEncoder().encode('<urn:Person>(?x) ^ <urn:age>(?x, 42) -> <urn:Adult>(?x)'),
    );
    expect(presentation.ok).toBe(true);
    if (presentation.ok) {
      expect(presentation.syntax).toBe('presentation');
      expect(presentation.rules).toHaveLength(1);
      expect(presentation.rules[0]?.body).toHaveLength(2);
    }

    const refused = await readSwrl('rules.swrl', new TextEncoder().encode('not a swrl document'));
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.fileName).toBe('rules.swrl');
      expect(refused.refusals.length).toBeGreaterThan(0);
    }
  });

  it('reports a refused rule alongside the accepted one as an accepted reading with refusals', async () => {
    const text = '<urn:Person>(?x) -> <urn:Adult>(?y) <urn:Person>(?z) -> <urn:Adult>(?z)';
    const reading = await readSwrl('rules.swrl', new TextEncoder().encode(text));
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.rules).toHaveLength(1);
      expect(reading.refusals).toHaveLength(1);
    }
  });
});
