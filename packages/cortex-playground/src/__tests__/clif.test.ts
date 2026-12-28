/**
 * Common Logic readings: the label projection over decoder chunks, every malformed label and
 * formula shape it refuses by name, and the end-to-end reading of a Common Logic upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { clifOf, readClif } from '../index.js';

function chunk(labels?: Record<string, string>): NormalisedChunk {
  return {
    id: 'c',
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
  };
}

function labelsOf(base: Record<string, string | undefined>): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

const VAR = { t: 'v', n: 'x' };
const NAME = { t: 'n', v: 'Cat' };
const STR = { t: 's', v: '' };
const LIT = { t: 'l', v: '42' };
const APP = { t: 'a', f: { t: 'n', v: 'f' }, a: [VAR, NAME] };
const ATOM = { k: 'atom', p: { t: 'n', v: 'P' }, a: [VAR] };
const ATOM0 = { k: 'atom', p: APP, a: [] };
const EQ = { k: 'eq', l: VAR, r: LIT };
const NOT = { k: 'not', f: ATOM };
const AND = { k: 'and', f: [ATOM, ATOM0] };
const OR = { k: 'or', f: [] };
const IMPLIES = { k: 'implies', a: ATOM, b: EQ };
const IFF = { k: 'iff', a: ATOM, b: NOT };
const FORALL = { k: 'forall', v: [{ n: 'x' }, { n: 'y', c: NAME }], f: ATOM };
const EXISTS = { k: 'exists', v: [{ n: 'x' }], f: ATOM0 };

function sentenceLabels(
  formula: unknown = ATOM,
  extra: Record<string, string | undefined> = {},
): Record<string, string> {
  return labelsOf({
    clifElement: 'sentence',
    clifIndex: '1',
    clifSyntax: 'clif',
    clifFormula: typeof formula === 'string' ? formula : JSON.stringify(formula),
    ...extra,
  });
}

function rawSentence(withFormula: unknown, extra: Record<string, string | undefined> = {}) {
  return clifOf([chunk(sentenceLabels(withFormula, extra))]);
}

function sentenceError(formula: unknown, extra: Record<string, string | undefined> = {}): string {
  return errorOf(() => rawSentence(formula, extra));
}

describe('clifOf', () => {
  it('projects the text header, modules, sentences and foreign chunks', () => {
    const projection = clifOf([
      chunk(
        labelsOf({
          clifElement: 'text',
          clifSyntax: 'clif',
          clifName: 'shapes',
          clifImports: JSON.stringify(['urn:base', 'urn:extra']),
        }),
      ),
      chunk(
        labelsOf({
          clifElement: 'module',
          clifSyntax: 'clif',
          clifName: 'ring',
          clifImports: JSON.stringify(['urn:ring']),
        }),
      ),
      chunk(labelsOf({ clifElement: 'module', clifSyntax: 'clif', clifName: 'magma' })),
      chunk(
        sentenceLabels(ATOM, {
          clifIndex: '1',
          clifVariables: 'x y',
          clifModule: 'ring',
        }),
      ),
      chunk(sentenceLabels(FORALL, { clifIndex: '2' })),
      chunk(),
    ]);
    expect(projection).toEqual({
      syntax: 'clif',
      name: 'shapes',
      imports: ['urn:base', 'urn:extra'],
      modules: [
        { element: 'module', name: 'ring', imports: ['urn:ring'] },
        { element: 'module', name: 'magma', imports: [] },
      ],
      sentences: [
        {
          ordinal: 1,
          element: 'sentence',
          module: 'ring',
          variables: ['x', 'y'],
          formula: ATOM,
        },
        { ordinal: 2, element: 'sentence', variables: [], formula: FORALL },
      ],
      otherChunks: 1,
    });
    expect(Object.isFrozen(projection)).toBe(true);
    expect(Object.isFrozen(projection.modules)).toBe(true);
    expect(Object.isFrozen(projection.sentences)).toBe(true);
    expect(Object.isFrozen(projection.sentences[0])).toBe(true);
    expect(Object.isFrozen(projection.sentences[1]?.formula)).toBe(true);
  });

  it('accepts every term and formula constructor and leaves optional labels absent', () => {
    const projection = clifOf([
      chunk(rawText('kif')),
      chunk(
        sentenceLabels(ATOM0, {
          clifIndex: '1',
          clifSyntax: 'kif',
          clifFormula: JSON.stringify(ATOM0),
        }),
      ),
      chunk(sentenceLabels(AND, { clifIndex: '2', clifSyntax: 'kif' })),
      chunk(sentenceLabels(OR, { clifIndex: '3', clifSyntax: 'kif' })),
      chunk(sentenceLabels(IMPLIES, { clifIndex: '4', clifSyntax: 'kif' })),
      chunk(sentenceLabels(IFF, { clifIndex: '5', clifSyntax: 'kif' })),
      chunk(sentenceLabels(EXISTS, { clifIndex: '6', clifSyntax: 'kif' })),
      chunk(
        sentenceLabels(
          {
            k: 'atom',
            p: { t: 's', v: 'holds' },
            a: [{ t: 'l', v: '-7' }, STR],
          },
          { clifIndex: '7', clifSyntax: 'kif' },
        ),
      ),
    ]);
    expect(projection).toEqual({
      syntax: 'kif',
      imports: [],
      modules: [],
      sentences: [
        {
          ordinal: 1,
          element: 'sentence',
          variables: [],
          formula: { k: 'atom', p: APP, a: [] },
        },
        { ordinal: 2, element: 'sentence', variables: [], formula: AND },
        { ordinal: 3, element: 'sentence', variables: [], formula: OR },
        { ordinal: 4, element: 'sentence', variables: [], formula: IMPLIES },
        { ordinal: 5, element: 'sentence', variables: [], formula: IFF },
        { ordinal: 6, element: 'sentence', variables: [], formula: EXISTS },
        {
          ordinal: 7,
          element: 'sentence',
          variables: [],
          formula: {
            k: 'atom',
            p: { t: 's', v: 'holds' },
            a: [{ t: 'l', v: '-7' }, STR],
          },
        },
      ],
      otherChunks: 0,
    });
  });

  it('reports the first malformed shape by name', () => {
    expect(errorOf(() => clifOf([chunk(labelsOf({ clifElement: 'text' }))]))).toBe(
      'clifOf received a construct with an unknown clifSyntax',
    );
    expect(errorOf(() => clifOf([chunk(sentenceLabels(ATOM, { clifSyntax: 'owl' }))]))).toBe(
      'clifOf received a construct with an unknown clifSyntax',
    );
    expect(
      errorOf(() => clifOf([chunk(labelsOf({ clifElement: 'bogus', clifSyntax: 'clif' }))])),
    ).toBe('clifOf received unknown clifElement "bogus"');
    expect(
      errorOf(() =>
        clifOf([
          chunk(
            labelsOf({
              clifElement: 'text',
              clifSyntax: 'clif',
              clifImports: 'not json',
            }),
          ),
        ]),
      ),
    ).toBe('clifOf received a malformed clifImports');
    expect(
      errorOf(() =>
        clifOf([
          chunk(
            labelsOf({
              clifElement: 'text',
              clifSyntax: 'clif',
              clifImports: '{}',
            }),
          ),
        ]),
      ),
    ).toBe('clifOf received a malformed clifImports');
    expect(
      errorOf(() =>
        clifOf([
          chunk(
            labelsOf({
              clifElement: 'text',
              clifSyntax: 'clif',
              clifImports: JSON.stringify(['']),
            }),
          ),
        ]),
      ),
    ).toBe('clifOf received a malformed clifImports');
    expect(errorOf(() => rawSentence(ATOM, { clifFormula: undefined }))).toBe(
      'clifOf needs every construct to carry a non-blank clifFormula',
    );
    expect(errorOf(() => rawSentence(undefined, { clifFormula: '' }))).toBe(
      'clifOf needs every construct to carry a non-blank clifFormula',
    );
    expect(errorOf(() => rawSentence(undefined, { clifFormula: '{' }))).toBe(
      'clifOf received a malformed clifFormula',
    );
    expect(errorOf(() => rawSentence('[]'))).toBe('clifOf received a malformed formula');
    expect(errorOf(() => rawSentence({ k: 1 }))).toBe('clifOf received a malformed formula');
    expect(errorOf(() => rawSentence({ k: 'bogus' }))).toBe(
      'clifOf received an unknown formula constructor "bogus"',
    );
    expect(errorOf(() => rawSentence(ATOM, { clifIndex: undefined }))).toBe(
      'clifOf received a sentence with an invalid clifIndex',
    );
    for (const bad of ['0', '01', '1.5', 'x']) {
      expect(errorOf(() => rawSentence(ATOM, { clifIndex: bad }))).toBe(
        'clifOf received a sentence with an invalid clifIndex',
      );
    }
    expect(errorOf(() => rawSentence(ATOM, { clifModule: ' ' }))).toBe(
      'clifOf received a malformed clifModule',
    );
    expect(errorOf(() => rawSentence(ATOM, { clifVariables: ' ' }))).toBe(
      'clifOf received a blank clifVariables label',
    );
  });

  it('refuses malformed terms, bindings and formula keys by name', () => {
    const atomWith = (term: unknown) => ({ k: 'atom', p: { t: 'n', v: 'P' }, a: [term] });
    expect(sentenceError(atomWith('x'))).toBe('clifOf received a malformed term');
    expect(sentenceError(atomWith({ t: 1, v: 'x' }))).toBe('clifOf received a malformed term');
    expect(sentenceError(atomWith({ t: 'v' }))).toBe('clifOf received a malformed term');
    expect(sentenceError(atomWith({ t: 'v', n: 'x', z: '1' }))).toBe(
      'clifOf received a malformed term',
    );
    expect(sentenceError(atomWith({ t: 'v', n: ' ' }))).toBe('clifOf received a malformed term');
    expect(sentenceError(atomWith({ t: 'n', v: '' }))).toBe('clifOf received a malformed term');
    expect(sentenceError(atomWith({ t: 'l', v: ' ' }))).toBe('clifOf received a malformed term');
    expect(sentenceError(atomWith({ t: 's', v: 1 }))).toBe('clifOf received a malformed term');
    expect(sentenceError(atomWith({ t: 'q', v: 'x' }))).toBe(
      'clifOf received an unknown term kind "q"',
    );
    expect(sentenceError(atomWith({ t: 'a', f: NAME, a: 'x' }))).toBe(
      'clifOf received a malformed term',
    );
    expect(sentenceError(atomWith({ t: 'a', f: NAME, a: ['x'] }))).toBe(
      'clifOf received a malformed term',
    );
    expect(sentenceError({ k: 'atom', p: { t: 'n', v: 'P' }, a: 'x' })).toBe(
      'clifOf received a malformed terms',
    );
    expect(sentenceError({ k: 'atom', p: { t: 'n', v: 'P' } })).toBe(
      'clifOf received a malformed formula',
    );
    expect(sentenceError({ k: 'atom', p: { t: 'n', v: 'P' }, a: [], z: 1 })).toBe(
      'clifOf received a malformed formula',
    );
    expect(sentenceError({ k: 'eq', l: VAR })).toBe('clifOf received a malformed formula');
    expect(sentenceError({ k: 'not' })).toBe('clifOf received a malformed formula');
    expect(sentenceError({ k: 'and', f: 'x' })).toBe('clifOf received a malformed formula');
    expect(sentenceError({ k: 'or', f: [{}] })).toBe('clifOf received a malformed formula');
    expect(sentenceError({ k: 'implies', a: ATOM })).toBe('clifOf received a malformed formula');
    expect(sentenceError({ k: 'iff', a: ATOM, b: 'x' })).toBe(
      'clifOf received a malformed formula',
    );
    expect(sentenceError({ k: 'forall', v: [], f: ATOM })).toBe(
      'clifOf received a quantifier with no bindings',
    );
    expect(sentenceError({ k: 'exists', v: 'x', f: ATOM })).toBe(
      'clifOf received a malformed bindings',
    );
    expect(sentenceError({ k: 'forall', v: [{ n: 'x' }] })).toBe(
      'clifOf received a malformed formula',
    );
    expect(sentenceError({ k: 'forall', v: ['x'], f: ATOM })).toBe(
      'clifOf received a malformed binding',
    );
    expect(sentenceError({ k: 'forall', v: [{ n: 1 }], f: ATOM })).toBe(
      'clifOf received a malformed binding',
    );
    expect(sentenceError({ k: 'forall', v: [{ n: 'x', c: 'x' }], f: ATOM })).toBe(
      'clifOf received a malformed term',
    );
    expect(sentenceError({ k: 'forall', v: [{ n: 'x', z: 1 }], f: ATOM })).toBe(
      'clifOf received a malformed binding',
    );
  });

  it('refuses duplicate headers, duplicate modules, duplicate sentences and mixed dialects', () => {
    const text = labelsOf({ clifElement: 'text', clifSyntax: 'clif' });
    const module = labelsOf({ clifElement: 'module', clifSyntax: 'clif', clifName: 'm' });
    expect(errorOf(() => clifOf([chunk(text), chunk(text)]))).toBe(
      'clifOf received a duplicate text header',
    );
    expect(errorOf(() => clifOf([chunk(text), chunk(module), chunk(module)]))).toBe(
      'clifOf received duplicate module "m"',
    );
    expect(
      errorOf(() =>
        clifOf([
          chunk(text),
          chunk(sentenceLabels(ATOM, { clifIndex: '2' })),
          chunk(sentenceLabels(ATOM, { clifIndex: '2' })),
        ]),
      ),
    ).toBe('clifOf received duplicate sentence index "2"');
    expect(
      errorOf(() =>
        clifOf([chunk(text), chunk(sentenceLabels(ATOM, { clifIndex: '3', clifSyntax: 'kif' }))]),
      ),
    ).toBe('clifOf received constructs that disagree on clifSyntax');
    expect(
      errorOf(() =>
        clifOf([
          chunk(labelsOf({ clifElement: 'module', clifSyntax: 'clif', clifName: 'm' })),
          chunk(sentenceLabels(ATOM, { clifIndex: '1', clifSyntax: 'kif' })),
        ]),
      ),
    ).toBe('clifOf received constructs that disagree on clifSyntax');
    expect(
      errorOf(() =>
        clifOf([
          chunk(sentenceLabels(ATOM, { clifIndex: '1' })),
          chunk(labelsOf({ clifElement: 'module', clifSyntax: 'kif', clifName: 'm' })),
        ]),
      ),
    ).toBe('clifOf received constructs that disagree on clifSyntax');
    expect(
      errorOf(() => clifOf([chunk(labelsOf({ clifElement: 'module', clifSyntax: 'clif' }))])),
    ).toBe('clifOf received a malformed clifName');
    expect(
      errorOf(() =>
        clifOf([chunk(labelsOf({ clifElement: 'module', clifSyntax: 'clif', clifName: ' ' }))]),
      ),
    ).toBe('clifOf received a malformed clifName');
    expect(
      errorOf(() =>
        clifOf([chunk(labelsOf({ clifElement: 'text', clifSyntax: 'clif', clifName: '' }))]),
      ),
    ).toBe('clifOf received a malformed clifName');
    expect(
      errorOf(() =>
        clifOf([chunk(labelsOf({ clifElement: 'text', clifSyntax: 'clif', clifImports: '[1]' }))]),
      ),
    ).toBe('clifOf received a malformed clifImports');
  });
});

function rawText(syntax: string): Record<string, string> {
  return labelsOf({ clifElement: 'text', clifSyntax: syntax });
}

describe('readClif', () => {
  it('reads a Common Logic upload end to end', async () => {
    const doc = '(cl-text T (cl-module ring (forall (x) (if (Cat x) (Animal x)))))';
    const reading = await readClif('rules.clif', new TextEncoder().encode(doc));
    expect(reading.ok).toBe(true);
    if (!reading.ok) throw new Error('expected an accepted reading');
    expect(reading.fileName).toBe('rules.clif');
    expect(reading.formatId).toBe('clif');
    expect(reading.syntax).toBe('clif');
    expect(reading.name).toBe('T');
    expect(reading.modules).toEqual([{ element: 'module', name: 'ring', imports: [] }]);
    expect(reading.sentences).toHaveLength(1);
    expect(reading.sentences[0]?.module).toBe('ring');
    expect(reading.refusals).toEqual([]);
  });

  it('keeps a refused upload as a refusal-only reading', async () => {
    const reading = await readClif('bad.clif', new TextEncoder().encode('(cl-text T (P ?))'));
    expect(reading.ok).toBe(true);
    if (!reading.ok) throw new Error('expected an accepted reading');
    expect(reading.sentences).toEqual([]);
    expect(reading.refusals[0]?.reason).toBe('decode-failed');
    const broken = await readClif('broken.clif', new TextEncoder().encode('(cl-text'));
    expect(broken.ok).toBe(false);
    expect(broken.refusals[0]?.reason).toBe('decode-failed');
  });

  it('counts foreign chunks of another format and rejects a blank name', async () => {
    const turtle = '@prefix ex: <http://x/> .\nex:s ex:p "o" .\n';
    const reading = await readClif('plain.ttl', new TextEncoder().encode(turtle));
    expect(reading.ok).toBe(true);
    if (!reading.ok) throw new Error('expected an accepted reading');
    expect(reading.sentences).toEqual([]);
    expect(reading.otherChunks).toBeGreaterThan(0);
    await expect(readClif(' ', new Uint8Array())).rejects.toThrow(
      'readClif needs a non-blank file name',
    );
  });
});
