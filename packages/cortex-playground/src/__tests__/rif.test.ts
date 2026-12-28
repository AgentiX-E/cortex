/**
 * RIF rule readings: the label projection over decoder chunks, every malformed label and formula
 * shape it refuses by name, and the end-to-end reading of Presentation Syntax and RIF/XML uploads.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { readRif, rifOf } from '../index.js';
import type { RifReading } from '../index.js';

const RIF = 'http://www.w3.org/2007/rif#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const FUNC = 'http://www.w3.org/2007/rif-builtin-function#';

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

const CONST = (v: string, d: string) => ({ t: 'c', v, d });
const VAR = (n: string) => ({ t: 'v', n });

const FULL_BODY = {
  k: 'and',
  p: [
    { k: 'atom', op: CONST('http://example.org/#q', `${RIF}iri`), a: [VAR('x')] },
    {
      k: 'frame',
      o: VAR('x'),
      s: [[CONST('p', `${RIF}local`), CONST('1', `${XSD}integer`)]],
    },
    {
      k: 'ext',
      op: CONST('http://www.w3.org/2007/rif-builtin-predicate#iri-string', `${RIF}iri`),
      a: [VAR('x'), CONST('http://example.org/', `${RIF}iri`)],
    },
    { k: 'eq', l: VAR('y'), r: CONST('a', `${XSD}string`) },
    {
      k: 'member',
      o: CONST('c', `${RIF}local`),
      c: {
        t: 'call',
        op: CONST('list', FUNC),
        a: [{ t: 'l', i: [CONST('b', `${XSD}string`)] }],
      },
    },
    { k: 'or', p: [{ k: 'atom', op: CONST('r', `${RIF}local`), a: [] }] },
    {
      k: 'implies',
      h: { k: 'atom', op: CONST('h', `${RIF}local`), a: [] },
      b: { k: 'atom', op: CONST('b', `${RIF}local`), a: [] },
    },
    {
      k: 'forall',
      v: ['z'],
      f: {
        k: 'exists',
        v: ['w'],
        f: { k: 'atom', op: CONST('n', `${RIF}local`), a: [VAR('z'), VAR('w')] },
      },
    },
  ],
};

const HEAD = { k: 'atom', op: CONST('http://example.org/#ok', `${RIF}iri`), a: [] };

const DIRECTIVES = {
  rifElement: 'directives',
  rifSyntax: 'presentation',
  rifPrefixes: JSON.stringify([{ name: 'ex', iri: 'http://example.org/#' }]),
  rifBase: 'http://example.org/',
  rifImports: JSON.stringify([
    { location: 'http://example.org/a' },
    { location: 'http://example.org/b', profile: 'http://example.org/p' },
  ]),
};

const RULE = {
  rifElement: 'rule',
  rifIndex: '1',
  rifQuantifier: 'forall',
  rifVariables: 'x y',
  rifSyntax: 'presentation',
  rifHead: JSON.stringify(HEAD),
  rifBody: JSON.stringify(FULL_BODY),
};

const FACT = {
  rifElement: 'fact',
  rifIndex: '2',
  rifQuantifier: 'none',
  rifSyntax: 'presentation',
  rifFormula: JSON.stringify({ k: 'eq', l: VAR('x'), r: CONST('1', `${XSD}decimal`) }),
};

function factWith(formulaJson: string): NormalisedChunk {
  return chunk({
    rifElement: 'fact',
    rifIndex: '1',
    rifQuantifier: 'none',
    rifSyntax: 'xml',
    rifFormula: formulaJson,
  });
}

describe('rifOf', () => {
  it('projects directives, rules and facts in chunk order', () => {
    const projection = rifOf([chunk(DIRECTIVES), chunk(RULE), chunk(FACT)]);
    expect(projection).toEqual({
      syntax: 'presentation',
      prefixes: [{ name: 'ex', iri: 'http://example.org/#' }],
      base: 'http://example.org/',
      imports: [
        { location: 'http://example.org/a' },
        { location: 'http://example.org/b', profile: 'http://example.org/p' },
      ],
      sentences: [
        {
          index: '1',
          element: 'rule',
          quantifier: 'forall',
          variables: ['x', 'y'],
          head: HEAD,
          body: FULL_BODY,
        },
        {
          index: '2',
          element: 'fact',
          quantifier: 'none',
          variables: [],
          formula: { k: 'eq', l: VAR('x'), r: CONST('1', `${XSD}decimal`) },
        },
      ],
      otherChunks: 0,
    });
  });

  it('counts chunks without rifElement and accepts an empty or directive-only chunk list', () => {
    const foreign = chunk({ turtleSubject: 'http://example.org/s' });
    expect(rifOf([])).toEqual({
      prefixes: [],
      imports: [],
      sentences: [],
      otherChunks: 0,
    });
    expect(rifOf([foreign, chunk(), chunk()])).toEqual({
      prefixes: [],
      imports: [],
      sentences: [],
      otherChunks: 3,
    });
    const bareDirectives = rifOf([chunk({ rifElement: 'directives', rifSyntax: 'xml' }), foreign]);
    expect(bareDirectives).toEqual({
      syntax: 'xml',
      prefixes: [],
      imports: [],
      sentences: [],
      otherChunks: 1,
    });
    expect('base' in bareDirectives).toBe(false);
  });

  it('accepts a quantified fact and the binary built-ins as xml syntax', () => {
    const quantified = rifOf([
      chunk({
        rifElement: 'fact',
        rifIndex: '7',
        rifQuantifier: 'exists',
        rifVariables: 'y',
        rifSyntax: 'xml',
        rifFormula: JSON.stringify({ k: 'atom', op: CONST('p', `${RIF}local`), a: [VAR('y')] }),
      }),
    ]);
    expect(quantified.syntax).toBe('xml');
    expect(quantified.sentences).toEqual([
      {
        index: '7',
        element: 'fact',
        quantifier: 'exists',
        variables: ['y'],
        formula: { k: 'atom', op: CONST('p', `${RIF}local`), a: [VAR('y')] },
      },
    ]);
  });

  it('refuses malformed directive labels by name', () => {
    const directive = (overrides: Record<string, string>) =>
      chunk({ rifElement: 'directives', rifSyntax: 'presentation', ...overrides });

    const cases: [Record<string, string>, string][] = [
      [{ rifPrefixes: 'nope' }, 'rifOf received a malformed rifPrefixes'],
      [{ rifPrefixes: '{}' }, 'rifOf received a malformed rifPrefixes'],
      [{ rifPrefixes: '["ex"]' }, 'rifOf received a malformed rifPrefixes'],
      [{ rifPrefixes: '[{"name":"ex"}]' }, 'rifOf received a malformed rifPrefixes'],
      [
        { rifPrefixes: '[{"name":"ex","iri":"http://ex/","x":"y"}]' },
        'rifOf received a malformed rifPrefixes',
      ],
      [
        { rifPrefixes: '[{"name":" ","iri":"http://ex/"}]' },
        'rifOf received a malformed rifPrefixes',
      ],
      [{ rifImports: 'nope' }, 'rifOf received a malformed rifImports'],
      [{ rifImports: '{}' }, 'rifOf received a malformed rifImports'],
      [{ rifImports: '["ex"]' }, 'rifOf received a malformed rifImports'],
      [{ rifImports: '[{"profile":"http://p"}]' }, 'rifOf received a malformed rifImports'],
      [
        { rifImports: '[{"location":"http://a","profile":" "}]' },
        'rifOf received a malformed rifImports',
      ],
      [{ rifImports: '[{"location":"http://a","x":1}]' }, 'rifOf received a malformed rifImports'],
      [{ rifBase: ' ' }, 'rifOf received a malformed rifBase'],
    ];
    for (const [overrides, message] of cases) {
      expect(errorOf(() => rifOf([directive(overrides)]))).toBe(message);
    }

    expect(errorOf(() => rifOf([chunk({ rifElement: 'directives' })]))).toBe(
      'rifOf received a RIF chunk with an unknown rifSyntax',
    );
    expect(errorOf(() => rifOf([chunk({ rifElement: 'directives', rifSyntax: 'turtle' })]))).toBe(
      'rifOf received a RIF chunk with an unknown rifSyntax',
    );
    expect(errorOf(() => rifOf([chunk(DIRECTIVES), chunk({ ...DIRECTIVES })]))).toBe(
      'rifOf received a duplicate directives chunk',
    );
    expect(
      errorOf(() =>
        rifOf([
          chunk({ rifElement: 'directives', rifSyntax: 'xml' }),
          chunk({ ...FACT, rifSyntax: 'presentation', rifIndex: '1' }),
        ]),
      ),
    ).toBe('rifOf received mixed rifSyntax values');
    expect(errorOf(() => rifOf([chunk({ rifElement: 'sentinel', rifSyntax: 'xml' })]))).toBe(
      'rifOf received unknown rifElement "sentinel"',
    );
  });

  it('refuses malformed sentence labels by name', () => {
    const fact = (overrides: Record<string, string>) =>
      chunk({
        rifElement: 'fact',
        rifIndex: '1',
        rifQuantifier: 'none',
        rifSyntax: 'xml',
        rifFormula: JSON.stringify({ k: 'atom', op: CONST('p', `${RIF}local`), a: [] }),
        ...overrides,
      });
    const rule = (overrides: Record<string, string>) =>
      chunk({
        rifElement: 'rule',
        rifIndex: '1',
        rifQuantifier: 'none',
        rifSyntax: 'xml',
        rifHead: JSON.stringify(HEAD),
        rifBody: JSON.stringify(FULL_BODY),
        ...overrides,
      });

    const factCases: [Record<string, string>, string][] = [
      [{ rifIndex: '' }, 'rifOf received a sentence with an invalid rifIndex'],
      [{ rifIndex: '0' }, 'rifOf received a sentence with an invalid rifIndex'],
      [{ rifIndex: '01' }, 'rifOf received a sentence with an invalid rifIndex'],
      [{ rifIndex: 'a' }, 'rifOf received a sentence with an invalid rifIndex'],
      [{ rifQuantifier: 'every' }, 'rifOf received an unknown rifQuantifier "every"'],
      [{ rifVariables: 'x  y' }, 'rifOf received a malformed rifVariables'],
      [{ rifVariables: ' x' }, 'rifOf received a malformed rifVariables'],
      [{ rifVariables: 'x ' }, 'rifOf received a malformed rifVariables'],
      [{ rifVariables: 'x\ty' }, 'rifOf received a malformed rifVariables'],
      [{ rifVariables: 'x x' }, 'rifOf received duplicate variables in rifVariables'],
      [{ rifFormula: 'nope' }, 'rifOf received a malformed rifFormula'],
      [{ rifFormula: ' ' }, 'rifOf needs every fact to carry a non-blank rifFormula'],
      [
        { rifHead: JSON.stringify(HEAD) },
        'rifOf received a fact chunk carrying a rule formula label',
      ],
      [
        { rifBody: JSON.stringify(HEAD) },
        'rifOf received a fact chunk carrying a rule formula label',
      ],
    ];
    for (const [overrides, message] of factCases) {
      expect(errorOf(() => rifOf([fact(overrides)]))).toBe(message);
    }

    const ruleCases: [Record<string, string>, string][] = [
      [{ rifHead: '{' }, 'rifOf received a malformed rifHead'],
      [{ rifHead: '' }, 'rifOf needs every rule to carry a non-blank rifHead'],
      [{ rifHead: '[]' }, 'rifOf received a malformed rifHead'],
      [{ rifBody: '' }, 'rifOf needs every rule to carry a non-blank rifBody'],
      [{ rifBody: ' ' }, 'rifOf needs every rule to carry a non-blank rifBody'],
      [{ rifBody: '[]' }, 'rifOf received a malformed rifBody'],
      [{ rifBody: '{}' }, 'rifOf received an unknown formula kind "undefined"'],
    ];
    for (const [overrides, message] of ruleCases) {
      expect(errorOf(() => rifOf([rule(overrides)]))).toBe(message);
    }
    const ruleWithoutHead = { ...RULE };
    delete (ruleWithoutHead as Record<string, string>)['rifHead'];
    expect(errorOf(() => rifOf([chunk(ruleWithoutHead)]))).toBe(
      'rifOf needs every rule to carry a non-blank rifHead',
    );
    const ruleWithFormula = { ...RULE, rifFormula: '{}' };
    expect(errorOf(() => rifOf([chunk(ruleWithFormula)]))).toBe(
      'rifOf received a rule chunk carrying a rifFormula label',
    );
    const missingIndex = {
      rifElement: 'fact',
      rifQuantifier: 'none',
      rifSyntax: 'xml',
      rifFormula: '{}',
    };
    expect(errorOf(() => rifOf([chunk(missingIndex)]))).toBe(
      'rifOf received a sentence with an invalid rifIndex',
    );
    const missingQuantifier = {
      rifElement: 'fact',
      rifIndex: '1',
      rifSyntax: 'xml',
      rifFormula: '{}',
    };
    expect(errorOf(() => rifOf([chunk(missingQuantifier)]))).toBe(
      'rifOf received an unknown rifQuantifier "undefined"',
    );
    expect(errorOf(() => rifOf([chunk(FACT), chunk({ ...FACT })]))).toBe(
      'rifOf received duplicate sentence index "2"',
    );
  });

  it('refuses malformed term trees by name', () => {
    const cases: [string, string][] = [
      ['[]', 'rifOf received a malformed rifFormula'],
      ['null', 'rifOf received a malformed rifFormula'],
      ['{"k":"atom","op":{"t":"v","n":"x"},"a":"no"}', 'rifOf received a malformed rifFormula'],
      ['{"k":"atom","op":{"t":"w","n":"x"},"a":[]}', 'rifOf received an unknown term kind "w"'],
      ['{"k":"atom","op":{"t":"v","n":" "},"a":[]}', 'rifOf received a malformed rifFormula'],
      ['{"k":"atom","op":{"t":"v","n":"x","z":1},"a":[]}', 'rifOf received a malformed rifFormula'],
      ['{"k":"atom","op":{"t":"v"},"a":[]}', 'rifOf received a malformed rifFormula'],
      [
        '{"k":"atom","op":{"t":"c","v":1,"d":"http://d/"},"a":[]}',
        'rifOf received a malformed rifFormula',
      ],
      ['{"k":"atom","op":{"t":"c","v":"x"},"a":[]}', 'rifOf received a malformed rifFormula'],
      [
        '{"k":"atom","op":{"t":"c","v":"x","d":"http://d/","z":1},"a":[]}',
        'rifOf received a malformed rifFormula',
      ],
      [
        '{"k":"atom","op":{"t":"l","i":[{"t":"v","n":"x"}],"x":1},"a":[]}',
        'rifOf received a malformed rifFormula',
      ],
      ['{"k":"atom","op":{"t":"l","i":"x"},"a":[]}', 'rifOf received a malformed rifFormula'],
      [
        '{"k":"atom","op":{"t":"l","i":[{"t":"v"}]},"a":[]}',
        'rifOf received a malformed rifFormula',
      ],
      [
        '{"k":"atom","op":{"t":"call","op":{"t":"v","n":"f"},"a":[{"t":"v"}]},"a":[]}',
        'rifOf received a malformed rifFormula',
      ],
      [
        '{"k":"frame","o":{"t":"v","n":"x"},"s":[[{"t":"v","n":"a"}]]}',
        'rifOf received a malformed rifFormula',
      ],
      ['{"k":"frame","o":{"t":"v","n":"x"},"s":["no"]}', 'rifOf received a malformed rifFormula'],
      ['{"k":"frame","o":{"t":"v","n":"x"},"s":"no"}', 'rifOf received a malformed rifFormula'],
      ['{"k":"frame","o":"x","s":[]}', 'rifOf received a malformed rifFormula'],
      ['{"k":"eq","l":{"t":"v","n":"x"}}', 'rifOf received a malformed rifFormula'],
      ['{"k":"member","o":{"t":"v","n":"x"}}', 'rifOf received a malformed rifFormula'],
      ['{"k":"and","p":{}}', 'rifOf received a malformed rifFormula'],
      ['{"k":"or"}', 'rifOf received a malformed rifFormula'],
      [
        '{"k":"implies","h":{"k":"atom","op":{"t":"v","n":"p"},"a":[]}}',
        'rifOf received a malformed rifFormula',
      ],
      [
        '{"k":"forall","v":"x","f":{"k":"atom","op":{"t":"v","n":"p"},"a":[]}}',
        'rifOf received a malformed rifFormula',
      ],
      [
        '{"k":"forall","v":["x","x"],"f":{"k":"atom","op":{"t":"v","n":"p"},"a":[]}}',
        'rifOf received duplicate quantified variables in rifFormula',
      ],
      [
        '{"k":"forall","v":[""],"f":{"k":"atom","op":{"t":"v","n":"p"},"a":[]}}',
        'rifOf received a malformed rifFormula',
      ],
      ['{"k":"exists","v":["x"],"f":null}', 'rifOf received a malformed rifFormula'],
      ['{"k":"weird"}', 'rifOf received an unknown formula kind "weird"'],
      ['{}', 'rifOf received an unknown formula kind "undefined"'],
    ];
    for (const [formula, message] of cases) {
      expect(errorOf(() => rifOf([factWith(formula)]))).toBe(message);
    }
    expect(
      rifOf([factWith('{"k":"atom","op":{"t":"call","op":{"t":"v","n":"f"},"a":[]},"a":[]}')])
        .sentences[0],
    ).toMatchObject({
      element: 'fact',
    });
  });
});

const PRESENTATION = [
  'Document(',
  '  Prefix(ex <http://example.org/#>)',
  '  Import(<http://example.org/import> <http://www.w3.org/ns/entailment/Simple>)',
  '  Group(',
  '    Forall ?x (ex:ok(?x) :- And(ex:q(?x) Exists ?y (ex:r(?x ?y))))',
  '    External(func:concat("a" "b")) = "ab"',
  '  )',
  ')',
].join('\n');

const XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE Document [',
  '  <!ENTITY rif "http://www.w3.org/2007/rif#">',
  '  <!ENTITY xs "http://www.w3.org/2001/XMLSchema#">',
  ']>',
  '<Document xmlns="&rif;">',
  '  <payload><Group>',
  '    <sentence><Forall>',
  '      <declare><Var>x</Var></declare>',
  '      <formula><Implies>',
  '        <if><Atom><op><Const type="&rif;local">q</Const></op>',
  '          <args><Var>x</Var></args></Atom></if>',
  '        <then><Atom><op><Const type="&rif;local">p</Const></op>',
  '          <args><Var>x</Var></args></Atom></then>',
  '      </Implies></formula>',
  '    </Forall></sentence>',
  '  </Group></payload>',
  '</Document>',
].join('\n');

describe('readRif', () => {
  it('reads a Presentation Syntax upload with prefixes, imports, a rule and a fact', async () => {
    const reading = await readRif('rules.rifps', new TextEncoder().encode(PRESENTATION));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('rif');
    expect(reading.fileName).toBe('rules.rifps');
    expect(reading.syntax).toBe('presentation');
    expect(reading.prefixes).toEqual([{ name: 'ex', iri: 'http://example.org/#' }]);
    expect(reading.base).toBeUndefined();
    expect(reading.imports).toEqual([
      { location: 'http://example.org/import', profile: 'http://www.w3.org/ns/entailment/Simple' },
    ]);
    expect(reading.sentences).toHaveLength(2);
    expect(reading.sentences[0]).toMatchObject({
      index: '1',
      element: 'rule',
      quantifier: 'forall',
      variables: ['x'],
    });
    expect(reading.sentences[1]).toMatchObject({
      index: '2',
      element: 'fact',
      quantifier: 'none',
      variables: [],
    });
    expect(reading.refusals).toEqual([]);
    expect(reading.otherChunks).toBe(0);
  });

  it('reads a RIF/XML upload and keeps its syntax label', async () => {
    const reading = await readRif('rules.rif', new TextEncoder().encode(XML));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('rif');
    expect(reading.syntax).toBe('xml');
    expect(reading.sentences).toEqual([
      {
        index: '1',
        element: 'rule',
        quantifier: 'forall',
        variables: ['x'],
        head: { k: 'atom', op: CONST('p', `${RIF}local`), a: [VAR('x')] },
        body: { k: 'atom', op: CONST('q', `${RIF}local`), a: [VAR('x')] },
      },
    ]);
    expect(reading.refusals).toEqual([]);
  });

  it('reports a decoder refusal for a malformed document and an empty upload', async () => {
    const malformed = await readRif('broken.rifps', new TextEncoder().encode('Document(Group('));
    expect(malformed.ok).toBe(false);
    if (malformed.ok) return;
    expect(malformed.refusals.length).toBeGreaterThan(0);
    expect(malformed.refusals[0]?.reason).toBe('decode-failed');

    const empty = await readRif('empty.rifps', new Uint8Array());
    expect(empty.ok).toBe(false);

    const unsafe = await readRif(
      'unsafe.rifps',
      new TextEncoder().encode('Document(Group(<http://example.org/p>(?x)))'),
    );
    expect(unsafe.ok).toBe(false);
    if (unsafe.ok) return;
    expect(unsafe.refusals.length).toBeGreaterThan(0);
    expect(unsafe.refusals[0]?.detail).toContain('free variable ?x');
  });

  it('rejects a foreign upload and invalid arguments by name', async () => {
    const foreign = await readRif('notes.txt', new TextEncoder().encode('hello world'));
    expect(foreign.ok).toBe(false);

    await expect(readRif('  ', new Uint8Array())).rejects.toThrow(
      'readRif needs a non-blank file name',
    );
    await expect(readRif('a.rifps', 'text' as unknown as Uint8Array)).rejects.toThrow(
      'readRif needs the file bytes as a Uint8Array',
    );

    const typed: RifReading = await readRif('rules.rifps', new TextEncoder().encode(PRESENTATION));
    expect(typed.ok).toBe(true);
  });
});
