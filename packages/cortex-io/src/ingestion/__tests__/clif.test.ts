/**
 * The Common Logic reader and adapter: CLIF and KIF tokenisation, the canonical formula tree,
 * text/module/import structure, the named refusals, the chunk contract (text and module headers
 * plus one symbol per sentence, ordered by span) and detection by hint or content.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { clifAdapter } from '../adapters/structured/clif.js';
import { looksLikeClif, readClif, type ClifRead } from '../clauses/common-logic.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'https://example.org/doc.clif'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});

function entry() {
  if (clifAdapter.detector === undefined || clifAdapter.decoder === undefined) {
    throw new Error('clif adapter fixture is incomplete');
  }
  return { detector: clifAdapter.detector, decoder: clifAdapter.decoder };
}

const { detector, decoder } = entry();
const ctx = { sourceHash: 'h', graph: 'g' };
const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

type DocumentRead = Extract<ClifRead, { status: 'document' }>;

function documentOf(text: string, syntax?: 'clif' | 'kif'): DocumentRead {
  const read = readClif(text, syntax);
  if (read.status !== 'document') {
    throw new Error(
      `expected a CLIF document, got ${read.status === 'failure' ? read.failure : 'empty'}`,
    );
  }
  return read;
}

function failureOf(text: string, syntax?: 'clif' | 'kif'): string {
  const read = readClif(text, syntax);
  if (read.status !== 'failure') throw new Error('expected a CLIF failure');
  return read.failure;
}

const name = (v: string) => ({ t: 'n', v });
const variable = (n: string) => ({ t: 'v', n });

describe('looksLikeClif', () => {
  it('accepts the Common Logic envelope and a quantified connective', () => {
    expect(looksLikeClif('(cl-text http://example.org/x.clif (forall (x) (P x)))')).toBe(true);
    expect(looksLikeClif("(cl-comment 'note')")).toBe(true);
    expect(looksLikeClif('(cl-module m (cl-imports http://example.org/m.clif))')).toBe(true);
    expect(looksLikeClif('(cl-imports http://example.org/m.clif)')).toBe(true);
    expect(looksLikeClif('(forall (x) (and (P x) (Q x)))')).toBe(true);
    expect(looksLikeClif('(exists (?x) (=> (P ?x) (Q ?x)))')).toBe(true);
    expect(looksLikeClif('(and (P a) (Q b))')).toBe(false);
  });

  it('rejects documents without both a quantifier and a connective in the CLIF shape', () => {
    expect(looksLikeClif('{"a": 1}')).toBe(false);
    expect(looksLikeClif('(defun add (a b) (+ a b))')).toBe(false);
    expect(looksLikeClif('(forall (x) (P x)) only')).toBe(false);
    expect(looksLikeClif('<root><a>x</a></root>')).toBe(false);
  });

  it('skips leading comments but refuses containers whose values embed formulas', () => {
    expect(looksLikeClif('; note\n/* block */\n(forall (x) (and (P x) (Q x)))')).toBe(true);
    expect(looksLikeClif('{"description": "(forall (x) (iff (P x) (and (Q x) (R x))))"}')).toBe(
      false,
    );
    expect(looksLikeClif('- desc: "(forall (x) (and (P x) (Q x)))"')).toBe(false);
    expect(looksLikeClif('; only a comment')).toBe(false);
    expect(looksLikeClif('/* unterminated')).toBe(false);
    expect(looksLikeClif('// not clif')).toBe(false);
    expect(looksLikeClif('   \n\t')).toBe(false);
  });
});

describe('readClif: tokens and document-level failures', () => {
  it('returns empty for a document with no tokens and skips comments', () => {
    expect(readClif('')).toEqual({ status: 'empty' });
    expect(readClif('  ; line comment\n/* block */\n')).toEqual({ status: 'empty' });
    expect(readClif('\uFEFF')).toEqual({ status: 'empty' });
  });

  it('fails the document on an unterminated comment, string or escape', () => {
    expect(failureOf('/* open')).toBe('unterminated block comment at code point 0');
    expect(failureOf('(P "open)')).toBe('unterminated string at code point 3');
    expect(failureOf("(P 'open)")).toBe('unterminated string at code point 3');
    expect(failureOf('(P "a\\qb")')).toBe('invalid escape "\\q" in string at code point 5');
    expect(failureOf('(P "a\\')).toBe('invalid escape "\\" in string at code point 5');
  });

  it('fails the document on unbalanced parentheses and a top-level atom', () => {
    expect(failureOf('(P a))')).toBe('unexpected ")" at code point 5');
    expect(failureOf('(P a')).toBe('unclosed "(" opened at code point 0');
    expect(failureOf('hello')).toBe('top-level form must be a list, found "hello" at code point 0');
  });

  it('decodes escaped quotes and backslashes and both quote styles', () => {
    const read = documentOf(`(P "a\\"b" 'c\\'d' "e\\\\f\\n\\t\\r")`);
    expect(read.sentences[0]?.formula).toEqual({
      k: 'atom',
      p: name('P'),
      a: [
        { t: 's', v: 'a"b' },
        { t: 's', v: "c'd" },
        { t: 's', v: 'e\\f\n\t\r' },
      ],
    });
  });
});

describe('readClif: formulas', () => {
  it('reads atoms, equalities, connectives and zero-arity forms', () => {
    const read = documentOf(
      '(P a "s" 42 -7 1.5 (f x)) (forall (x) (= x (f x))) (not (P a)) (and) (or (P a) (Q b)) (if (P a) (Q b)) (iff (P a) (Q b))',
    );
    expect(read.failures).toEqual([]);
    expect(read.sentences.length).toBe(7);
    expect(read.sentences[0]?.formula).toEqual({
      k: 'atom',
      p: name('P'),
      a: [
        name('a'),
        { t: 's', v: 's' },
        { t: 'l', v: '42' },
        { t: 'l', v: '-7' },
        name('1.5'),
        { t: 'a', f: name('f'), a: [name('x')] },
      ],
    });
    expect(read.sentences[1]?.formula).toEqual({
      k: 'forall',
      v: [{ n: 'x' }],
      f: { k: 'eq', l: variable('x'), r: { t: 'a', f: name('f'), a: [variable('x')] } },
    });
    expect(read.sentences[2]?.formula).toEqual({
      k: 'not',
      f: { k: 'atom', p: name('P'), a: [name('a')] },
    });
    expect(read.sentences[3]?.formula).toEqual({ k: 'and', f: [] });
    expect(read.sentences[4]?.formula).toEqual({
      k: 'or',
      f: [
        { k: 'atom', p: name('P'), a: [name('a')] },
        { k: 'atom', p: name('Q'), a: [name('b')] },
      ],
    });
    expect(read.sentences[5]?.formula).toEqual({
      k: 'implies',
      a: { k: 'atom', p: name('P'), a: [name('a')] },
      b: { k: 'atom', p: name('Q'), a: [name('b')] },
    });
    expect(read.sentences[6]?.formula).toEqual({
      k: 'iff',
      a: { k: 'atom', p: name('P'), a: [name('a')] },
      b: { k: 'atom', p: name('Q'), a: [name('b')] },
    });
  });

  it('reads a zero-arity application as an atom and a string predicate', () => {
    const read = documentOf('(rain) ("holds" x) (P ("f" x))');
    expect(read.sentences[2]?.formula).toEqual({
      k: 'atom',
      p: name('P'),
      a: [{ t: 'a', f: { t: 's', v: 'f' }, a: [name('x')] }],
    });
    expect(read.sentences[0]?.formula).toEqual({
      k: 'atom',
      p: name('rain'),
      a: [],
    });
    expect(read.sentences[1]?.formula).toEqual({
      k: 'atom',
      p: { t: 's', v: 'holds' },
      a: [name('x')],
    });
  });

  it('reads typed and untyped quantifiers over both variable spellings and sequence markers', () => {
    const read = documentOf(
      '(exists (x ...) (simple_cycle l ... x)) (forall ((x Cat) (?y Dog)) (R x ?y)) (exists (y) (forall (y) (P y)))',
    );
    expect(read.failures).toEqual([]);
    expect(read.sentences[0]?.formula).toEqual({
      k: 'exists',
      v: [{ n: 'x' }],
      f: {
        k: 'atom',
        p: name('simple_cycle'),
        a: [name('l'), name('...'), variable('x')],
      },
    });
    expect(read.sentences[1]?.formula).toEqual({
      k: 'forall',
      v: [
        { n: 'x', c: name('Cat') },
        { n: 'y', c: name('Dog') },
      ],
      f: { k: 'atom', p: name('R'), a: [variable('x'), variable('y')] },
    });
    expect(read.sentences[2]?.formula).toEqual({
      k: 'exists',
      v: [{ n: 'y' }],
      f: { k: 'forall', v: [{ n: 'y' }], f: { k: 'atom', p: name('P'), a: [variable('y')] } },
    });
  });

  it('collects variables from bindings, classes and terms in first-occurrence order', () => {
    const read = documentOf('(forall ((x (C z)) y) (R y ?w x z))');
    expect(read.sentences[0]?.variables).toEqual(['x', 'y', 'w']);
  });

  it('reads KIF conditionals and detects the dialect from => or ? variables', () => {
    const text = '(forall (?x) (=> (P ?x) (Q ?x))) (<=> (A) (B))';
    const auto = documentOf(text);
    expect(auto.syntax).toBe('kif');
    expect(auto.failures).toEqual([]);
    expect(auto.sentences[1]?.formula).toEqual({
      k: 'iff',
      a: { k: 'atom', p: name('A'), a: [] },
      b: { k: 'atom', p: name('B'), a: [] },
    });
    expect(documentOf('(forall (?x) (P ?x))').syntax).toBe('kif');
    expect(documentOf('(P a)', 'kif').syntax).toBe('kif');
    expect(documentOf('(P a)', 'clif').syntax).toBe('clif');
    expect(documentOf('(=> (P a) (Q b))').syntax).toBe('kif');
    expect(documentOf('(<=> (P a) (Q b))').syntax).toBe('kif');
    expect(documentOf('(P ?)').failures).toEqual(['"?" needs a variable name at code point 3']);
  });
});

describe('readClif: refusals by name with the sentence preserved elsewhere', () => {
  it('reports malformed sentences and keeps the others', () => {
    const read = documentOf('(P a) (not a) (Q b)');
    expect(read.sentences.map((sentence) => sentence.ordinal)).toEqual([1, 2]);
    expect(read.failures).toEqual([
      'a sentence must be a parenthesised form, found "a" at code point 11',
    ]);
    expect(read.sentences[1]?.formula).toEqual({ k: 'atom', p: name('Q'), a: [name('b')] });
  });

  it('refuses arity, binding and dialect errors', () => {
    const errors = (text: string, syntax?: 'clif' | 'kif') =>
      documentOf(text, syntax).failures.map((message) =>
        message.replace(/ at code point \d+$/, ''),
      );
    expect(errors('(not a b)')).toEqual(['not needs exactly 1 argument, found 2']);
    expect(errors('(= a)')).toEqual(['= needs exactly 2 arguments, found 1']);
    expect(errors('(if a b c)')).toEqual(['if needs exactly 2 arguments, found 3']);
    expect(errors('(iff a)')).toEqual(['iff needs exactly 2 arguments, found 1']);
    expect(errors('(forall (x))')).toEqual([
      'forall needs a variable list and a body, found 1 arguments',
    ]);
    expect(errors('(forall x (P x))')).toEqual(['quantifier needs a variable list']);
    expect(errors('(forall () (P x))')).toEqual(['quantifier needs at least one variable']);
    expect(errors('(forall (...) (P x))')).toEqual(['quantifier needs at least one variable']);
    expect(errors('(forall ("x") (P x))')).toEqual(['a variable name must be a name']);
    expect(errors('(forall (x x) (P x))')).toEqual([
      'variable "x" is bound twice in one quantifier',
    ]);
    expect(errors('(forall ((x)) (P x))')).toEqual([
      'typed variable needs exactly 2 parts, found 1',
    ]);
    expect(errors('(forall ((() Cat)) (P x))')).toEqual([
      'typed variable needs a name and a class',
    ]);
    expect(errors('(forall (("x" Cat)) (P x))')).toEqual([
      'typed variable needs a name and a class',
    ]);
    expect(errors('(forall ((x Cat Cat)) (P x))')).toEqual([
      'typed variable needs exactly 2 parts, found 3',
    ]);
    expect(errors('(forall ((x Cat) (x Dog)) (P x))')).toEqual([
      'variable "x" is bound twice in one quantifier',
    ]);
    expect(errors('(forall ((?x 1) (x Dog)) (P x))')).toEqual([
      'variable "x" is bound twice in one quantifier',
    ]);
    expect(errors('(P ?)')).toEqual(['"?" needs a variable name']);
    expect(errors('()')).toEqual(['an empty form cannot be a sentence']);
    expect(errors('(P ())')).toEqual(['an empty form cannot be a term']);
    expect(errors('((Q a) b)')).toEqual(['a predicate must be a name or a string, found a form']);
    expect(errors('(P ((a b)))')).toEqual([
      'a function application needs a name in function position',
    ]);
    expect(errors('(P x) (not a) (Q)')).toEqual([
      'a sentence must be a parenthesised form, found "a"',
    ]);
    expect(errors('(=> a b)', 'clif')).toEqual(['operator "=>" is KIF syntax, not CLIF']);
    expect(errors('(if a b)', 'kif')).toEqual(['operator "if" is CLIF syntax, not KIF']);
    expect(errors('(<=> a b)', 'clif')).toEqual(['operator "<=>" is KIF syntax, not CLIF']);
  });
});

describe('readClif: text, modules and imports', () => {
  it('reads a text name, imports, comments and top-level sentences', () => {
    const text =
      '(cl-text http://example.org/t.clif\n' +
      '  (cl-imports http://example.org/a.clif)\n' +
      "  (cl-comment 'note')\n" +
      '  (forall (x) (P x)))\n' +
      '(Q b)';
    const read = documentOf(text);
    expect(read.name).toBe('http://example.org/t.clif');
    expect(read.imports).toEqual([{ href: 'http://example.org/a.clif' }]);
    expect(read.modules).toEqual([]);
    expect(read.failures).toEqual([]);
    expect(read.sentences.map((s) => s.formula.k)).toEqual(['forall', 'atom']);
    expect(read.textSpan).toEqual({ start: 0, end: text.indexOf('\n') });
    expect(text.slice(read.textSpan?.start, read.textSpan?.end)).toBe(
      '(cl-text http://example.org/t.clif',
    );
  });

  it('accepts a text with a quoted name or no name', () => {
    const quoted = documentOf('(cl-text "T" (P a))');
    expect(quoted.name).toBe('T');
    const unnamed = documentOf('(cl-text (P a))');
    expect(unnamed.name).toBeUndefined();
    expect(unnamed.textSpan).toEqual({ start: 0, end: 8 });
    expect(unnamed.sentences).toHaveLength(1);
  });

  it('reads modules with their imports and sentences', () => {
    const text =
      '(cl-text T\n' +
      '  (cl-module ring (cl-imports http://example.org/ring.clif) (P a))\n' +
      "  (cl-module magma (cl-comment 'm')))";
    const read = documentOf(text);
    const ringStart = text.indexOf('(cl-module ring');
    const magmaStart = text.indexOf('(cl-module magma');
    expect(read.modules).toEqual([
      { name: 'ring', span: { start: ringStart, end: ringStart + '(cl-module ring'.length } },
      {
        name: 'magma',
        span: { start: magmaStart, end: magmaStart + '(cl-module magma'.length },
      },
    ]);
    expect(read.imports).toEqual([{ href: 'http://example.org/ring.clif', module: 'ring' }]);
    expect(read.sentences).toHaveLength(1);
    expect(read.sentences[0]?.module).toBe('ring');
    expect(read.failures).toEqual([]);
  });

  it('fails the document on duplicate or nested text and nested modules', () => {
    expect(failureOf('(cl-text A) (cl-text B)')).toBe('document carries more than one cl-text');
    expect(failureOf('(cl-text A (cl-text B))')).toBe('cl-text cannot be nested');
    expect(failureOf('(cl-module a (cl-module b))')).toBe(
      'a cl-module cannot be nested in another cl-module',
    );
    expect(failureOf('(cl-text (cl-text B))')).toBe('cl-text cannot be nested');
  });

  it('reports import, comment and module name errors per form', () => {
    const errors = (text: string) =>
      documentOf(text).failures.map((message) => message.replace(/ at code point \d+$/, ''));
    expect(errors('(cl-imports)')).toEqual(['cl-imports needs exactly 1 argument, found 0']);
    expect(errors('(cl-imports a b)')).toEqual(['cl-imports needs exactly 1 argument, found 2']);
    expect(errors('(cl-imports (a))')).toEqual([
      'cl-imports argument must be a name or a string, found a list',
    ]);
    expect(errors('(cl-imports "")')).toEqual(['cl-imports argument must not be empty']);
    expect(errors('(cl-comment)')).toEqual(['cl-comment needs exactly 1 argument, found 0']);
    expect(errors('(cl-comment "a" "b")')).toEqual([
      'cl-comment needs exactly 1 argument, found 2',
    ]);
    expect(errors('(cl-comment (a))')).toEqual(['cl-comment argument must be a name or a string']);
    expect(errors('(cl-module)')).toEqual(['cl-module needs a name']);
    expect(errors('(cl-module (a))')).toEqual([
      'cl-module name must be a name or a string, found a list',
    ]);
    const stray = documentOf('(cl-text T (P a) orphan)');
    expect(stray.sentences).toHaveLength(1);
    expect(stray.failures).toEqual([
      'a sentence must be a parenthesised form, found "orphan" at code point 17',
    ]);
    const nested = documentOf('(cl-module m (P a) orphan)');
    expect(nested.sentences.map((sentence) => sentence.module)).toEqual(['m']);
    expect(nested.failures).toEqual([
      'a sentence must be a parenthesised form, found "orphan" at code point 19',
    ]);
  });
});

describe('clif adapter', () => {
  it('detects by hint and by content', () => {
    expect(detector.probe(new Uint8Array(), { fileName: 'a.clif' })).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('(P a)'), { fileName: 'a.clif' })).toMatchObject({
      ok: true,
      formatId: 'clif',
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('(P a)'), { fileName: 'a.kif' })).toMatchObject({
      ok: true,
      formatId: 'clif',
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('(P a)'), { formatHint: 'KIF' })).toMatchObject({
      ok: true,
      formatId: 'clif',
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('(cl-text T (P a))'), {})).toMatchObject({
      ok: true,
      formatId: 'clif',
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('(forall (x) (and (P x) (Q x)))'), {})).toMatchObject({
      ok: true,
      formatId: 'clif',
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('{"a": 1}'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('(defun f (x) x)'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });

  it('decodes a CLIF text into the text block, module blocks and sentence symbols by span', () => {
    const text =
      '(cl-text T\n' +
      '  (cl-imports http://example.org/a.clif)\n' +
      '  (cl-module m (cl-imports http://example.org/m.clif) (P ?a))\n' +
      '  (forall (x) (Q x)))';
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'text',
      'module-1',
      'sentence-1',
      'sentence-2',
    ]);
    const [textChunk, moduleChunk, first, second] = outcome.chunks;
    expect(textChunk?.kind).toBe('block');
    expect(textChunk?.labels).toEqual({
      clifElement: 'text',
      clifSyntax: 'clif',
      clifName: 'T',
      clifImports: JSON.stringify(['http://example.org/a.clif']),
    });
    expect(textChunk?.text).toBe('(cl-text T');
    expect(moduleChunk?.labels).toEqual({
      clifElement: 'module',
      clifSyntax: 'clif',
      clifName: 'm',
      clifImports: JSON.stringify(['http://example.org/m.clif']),
    });
    expect(moduleChunk?.text).toBe('(cl-module m');
    expect(first?.kind).toBe('symbol');
    expect(first?.labels?.['clifElement']).toBe('sentence');
    expect(first?.labels?.['clifIndex']).toBe('1');
    expect(first?.labels?.['clifSyntax']).toBe('clif');
    expect(first?.labels?.['clifModule']).toBe('m');
    expect(first?.labels?.['clifFormula']).toBe(
      JSON.stringify({
        k: 'atom',
        p: { t: 'n', v: 'P' },
        a: [{ t: 'v', n: 'a' }],
      }),
    );
    expect(first?.labels?.['clifVariables']).toBe('a');
    expect(first?.text).toBe('(P ?a)');
    expect(second?.labels?.['clifVariables']).toBe('x');
    expect(second?.labels?.['clifModule']).toBeUndefined();
    const points = [...text];
    for (const chunk of outcome.chunks) {
      expect(points.slice(chunk.span.start, chunk.span.end).join('')).toBe(chunk.text);
    }
    expect(outcome.chunks.map((c) => c.span.start)).toEqual(
      [...outcome.chunks.map((c) => c.span.start)].sort((a, b) => (a ?? 0) - (b ?? 0)),
    );
  });

  it('keeps a nameless text and a module without imports', () => {
    const outcome = decode('(cl-text (cl-module m (P a)))');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['text', 'module-1', 'sentence-1']);
    expect(outcome.chunks[0]?.labels).toEqual({ clifElement: 'text', clifSyntax: 'clif' });
    expect(outcome.chunks[1]?.labels).toEqual({
      clifElement: 'module',
      clifSyntax: 'clif',
      clifName: 'm',
    });
    expect(outcome.chunks[2]?.labels?.['clifModule']).toBe('m');
  });

  it('labels a KIF document with the kif dialect and reads => / <=>', () => {
    const outcome = decode('(forall (?x) (=> (P ?x) (Q ?x)))');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.labels?.['clifSyntax']).toBe('kif');
    expect(JSON.parse(outcome.chunks[0]?.labels?.['clifFormula'] ?? 'null')).toEqual({
      k: 'forall',
      v: [{ n: 'x' }],
      f: {
        k: 'implies',
        a: { k: 'atom', p: { t: 'n', v: 'P' }, a: [{ t: 'v', n: 'x' }] },
        b: { k: 'atom', p: { t: 'n', v: 'Q' }, a: [{ t: 'v', n: 'x' }] },
      },
    });
  });

  it('refuses a failed, empty or contentless document by name', () => {
    const broken = decode('(P');
    expect(broken.chunks).toEqual([]);
    expect(broken.refusals).toEqual([
      { reason: 'decode-failed', detail: 'clif: unclosed "(" opened at code point 0' },
    ]);
    const empty = decode('; only a comment\n');
    expect(empty.refusals).toEqual([{ reason: 'empty', detail: 'clif source has no content' }]);
    const comments = decode("(cl-comment 'only a comment')");
    expect(comments.chunks).toEqual([]);
    expect(comments.refusals).toEqual([
      { reason: 'empty', detail: 'clif source declares no sentences' },
    ]);
  });

  it('keeps the accepted sentences of a partially refused document', () => {
    const outcome = decode('(P a) (not a b) (Q c)');
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['sentence-1', 'sentence-2']);
    expect(outcome.refusals).toHaveLength(1);
    expect(outcome.refusals[0]?.reason).toBe('decode-failed');
    expect(outcome.refusals[0]?.detail).toBe(
      'clif: not needs exactly 1 argument, found 2 at code point 6',
    );
  });

  it('registers as the thirty-eighth format and is selected by ingest', async () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('clif', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'clif')).toEqual({
      formatId: 'clif',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.capabilities()).toHaveLength(42);
    expect(registry.detectors().map((row) => row.id)).toContain('clif-detector');

    const clif = '(cl-text T (forall (x) (if (Cat x) (Animal x))))';
    const named = await ingest(
      { uri: 'doc.clif', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(clif) },
    );
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(named.bundle.formatId).toBe('clif');
      expect(named.bundle.chunks.map((chunk) => chunk.id)).toEqual(['text', 'sentence-1']);
    }
    const sniffed = await ingest(
      { uri: 'upload.bin', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('(forall (x) (and (Cat x) (Animal x)))') },
    );
    expect(sniffed.ok).toBe(true);
    if (sniffed.ok) expect(sniffed.bundle.formatId).toBe('clif');
    const kif = await ingest(
      { uri: 'doc.kif', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('(forall (?x) (=> (P ?x) (Q ?x)))') },
    );
    expect(kif.ok).toBe(true);
    if (kif.ok) expect(kif.bundle.formatId).toBe('clif');
    const unrelated = await ingest(
      { uri: 'doc.bin', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('(defun f (x) x)') },
    );
    expect(unrelated.ok).toBe(false);
  });
});
