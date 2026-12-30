import { describe, expect, it } from 'vitest';

import {
  applySparqlFunction,
  deterministicSparqlSource,
  isSparqlFunction,
  type SparqlSource,
} from '../sparql-functions.js';
import {
  XSD,
  blankNode,
  dirLangLiteral,
  iri,
  langLiteral,
  literal,
  termKey,
  tripleTerm,
  type Term,
} from '../terms.js';

const int = (value: number): Term => literal(String(value), `${XSD}integer`);
const dec = (value: string): Term => literal(value, `${XSD}decimal`);
const dbl = (value: string): Term => literal(value, `${XSD}double`);
const flt = (value: string): Term => literal(value, `${XSD}float`);
const str = (value: string): Term => literal(value);
const bool = (value: boolean): Term => literal(String(value), `${XSD}boolean`);
const date = (value: string): Term => literal(value, `${XSD}date`);
const dateTime = (value: string): Term => literal(value, `${XSD}dateTime`);
const applyWith = (source: SparqlSource, name: string, ...args: Term[]) =>
  applySparqlFunction(name, args, source);
const apply = (name: string, ...args: Term[]) =>
  applyWith(deterministicSparqlSource(), name, ...args);
const value = (name: string, ...args: Term[]): Term => {
  const outcome = apply(name, ...args);
  if (!outcome.ok) throw new Error(`sparql:${name} failed: ${outcome.reason}`);
  return outcome.term;
};
const valueWith = (source: SparqlSource, name: string, ...args: Term[]): Term => {
  const outcome = applyWith(source, name, ...args);
  if (!outcome.ok) throw new Error(`sparql:${name} failed: ${outcome.reason}`);
  return outcome.term;
};
const failure = (name: string, ...args: Term[]): string => {
  const outcome = apply(name, ...args);
  expect(outcome.ok).toBe(false);
  return outcome.ok ? '' : outcome.reason;
};

describe('SPARQL function dispatch and arity', () => {
  it('recognises the lazy and eager functions and rejects unknown names', () => {
    expect(isSparqlFunction('abs')).toBe(true);
    expect(isSparqlFunction('coalesce')).toBe(true);
    expect(isSparqlFunction('frobnicate')).toBe(false);
    expect(failure('frobnicate', int(1))).toContain('unknown SPARQL function');
    expect(failure('coalesce', str('a'))).toContain('unknown SPARQL function');
    expect(failure('abs')).toContain('expects 1 argument');
    expect(failure('abs', int(1), int(2))).toContain('expects 1 argument');
    expect(failure('concat')).toContain('expects 1..');
    expect(failure('regex', str('a'))).toContain('expects 2..3');
    expect(failure('concat', int(1))).toContain('expects string literals');
  });
});

describe('SPARQL numeric functions', () => {
  it('computes unary numeric functions for integer, decimal and double', () => {
    expect(value('abs', int(-4))).toEqual(int(4));
    expect(value('abs', dec('-3.5'))).toEqual(dec('3.5'));
    expect(value('abs', dbl('-2.5'))).toEqual(dbl('2.5'));
    expect(value('abs', flt('1.5'))).toEqual(dbl('1.5'));
    expect(value('unary-minus', int(5))).toEqual(int(-5));
    expect(value('unary-minus', dec('3.5'))).toEqual(dec('-3.5'));
    expect(value('unary-minus', dbl('2.5'))).toEqual(dbl('-2.5'));
    expect(value('unary-plus', int(5))).toEqual(int(5));
    expect(value('unary-plus', dec('3.5'))).toEqual(dec('3.5'));
    expect(value('unary-plus', dbl('2.5'))).toEqual(dbl('2.5'));
    expect(failure('abs', str('x'))).toContain('numeric argument');
    expect(failure('ceil', str('x'))).toContain('numeric argument');
  });

  it('rounds numeric values with integer, decimal and double semantics', () => {
    expect(value('ceil', int(3))).toEqual(int(3));
    expect(value('ceil', dec('3.2'))).toEqual(dec('4.0'));
    expect(value('ceil', dec('3.0'))).toEqual(dec('3.0'));
    expect(value('ceil', dec('-3.2'))).toEqual(dec('-3.0'));
    expect(value('ceil', dec('-3.0'))).toEqual(dec('-3.0'));
    expect(value('ceil', dbl('2.1'))).toEqual(dbl('3'));

    expect(value('floor', int(3))).toEqual(int(3));
    expect(value('floor', dec('3.8'))).toEqual(dec('3.0'));
    expect(value('floor', dec('3.0'))).toEqual(dec('3.0'));
    expect(value('floor', dec('-3.2'))).toEqual(dec('-4.0'));
    expect(value('floor', dec('-3.0'))).toEqual(dec('-3.0'));
    expect(value('floor', dbl('-2.1'))).toEqual(dbl('-3'));

    expect(value('round', int(3))).toEqual(int(3));
    expect(value('round', dec('2.5'))).toEqual(dec('3.0'));
    expect(value('round', dec('-2.5'))).toEqual(dec('-3.0'));
    expect(value('round', dec('2.4'))).toEqual(dec('2.0'));
    expect(value('round', dec('-2.1'))).toEqual(dec('-2.0'));
    expect(value('round', dec('2.0'))).toEqual(dec('2.0'));
    expect(value('round', dbl('2.5'))).toEqual(dbl('3'));
    expect(value('round', dbl('-2.5'))).toEqual(dbl('-2'));
  });

  it('computes plus, subtract, multiply and divide across numeric promotions', () => {
    expect(value('plus', int(38), int(4))).toEqual(int(42));
    expect(value('subtract', int(42), int(7))).toEqual(int(35));
    expect(value('multiply', int(6), int(7))).toEqual(int(42));
    expect(value('plus', int(1), dec('2.5'))).toEqual(dec('3.5'));
    expect(value('subtract', dec('5.5'), int(2))).toEqual(dec('3.5'));
    expect(value('multiply', dec('1.5'), dec('2.0'))).toEqual(dec('3.00'));
    expect(value('divide', int(84), int(2))).toEqual(dec('42.0'));
    expect(value('divide', int(1), int(3))).toEqual(dec('0.333333333333333333'));
    expect(value('divide', dec('1.5'), dec('0.5'))).toEqual(dec('3.0'));

    expect(value('plus', dbl('1.5'), dbl('2.0'))).toEqual(dbl('3.5'));
    expect(value('subtract', dbl('1.5'), dbl('2.0'))).toEqual(dbl('-0.5'));
    expect(value('multiply', dbl('1.5'), int(2))).toEqual(dbl('3'));
    expect(value('divide', dbl('3'), dbl('2'))).toEqual(dbl('1.5'));

    expect(failure('plus', int(1), str('x'))).toContain('numeric arguments');
    expect(failure('multiply', str('x'), int(1))).toContain('numeric arguments');
    expect(failure('divide', int(1), int(0))).toContain('divide by zero');
    expect(failure('divide', dec('1.0'), dec('0.0'))).toContain('divide by zero');
    expect(failure('plus', literal('not-a-number', `${XSD}integer`), int(1))).toContain(
      'numeric arguments',
    );
    expect(failure('plus', dec('1.x'), int(1))).toContain('numeric arguments');
    expect(failure('plus', dbl('NaN'), int(1))).toContain('numeric arguments');
  });
});

describe('SPARQL comparison functions', () => {
  it('compares numbers, strings, dates and booleans', () => {
    expect(value('equals', int(42), dec('42.0'))).toEqual(bool(true));
    expect(value('equals', int(1), int(2))).toEqual(bool(false));
    expect(value('greater-than', int(10), int(5))).toEqual(bool(true));
    expect(value('greater-than', int(5), int(5))).toEqual(bool(false));
    expect(value('greater-than-or-equal', int(10), int(10))).toEqual(bool(true));
    expect(value('greater-than-or-equal', int(4), int(10))).toEqual(bool(false));
    expect(value('less-than', int(5), int(10))).toEqual(bool(true));
    expect(value('less-than', int(10), int(5))).toEqual(bool(false));
    expect(value('less-than-or-equal', int(5), int(5))).toEqual(bool(true));
    expect(value('less-than-or-equal', int(10), int(5))).toEqual(bool(false));
    expect(value('not-equals', str('hello'), str('world'))).toEqual(bool(true));
    expect(value('not-equals', str('x'), str('x'))).toEqual(bool(false));
    expect(value('sameValue', int(42), int(42))).toEqual(bool(true));
    expect(value('greater-than', str('b'), str('a'))).toEqual(bool(true));
    expect(value('less-than', str('a'), str('b'))).toEqual(bool(true));
    expect(value('greater-than', langLiteral('b', 'en'), langLiteral('a', 'en'))).toEqual(
      bool(true),
    );
    expect(failure('equals', langLiteral('a', 'en'), langLiteral('a', 'fr'))).toContain(
      'cannot compare',
    );
    expect(failure('equals', dirLangLiteral('a', 'en', 'ltr'), langLiteral('a', 'en'))).toContain(
      'cannot compare',
    );
    expect(
      value(
        'less-than',
        dateTime('2023-12-25T10:30:00+02:00'),
        dateTime('2023-12-26T10:30:00+02:00'),
      ),
    ).toEqual(bool(true));
    expect(value('equals', date('2023-12-25'), date('2023-12-25'))).toEqual(bool(true));
    expect(failure('equals', date('2023-13-45T99:99:99Z'), date('2023-12-25'))).toContain(
      'cannot compare',
    );
    expect(value('less-than', bool(false), bool(true))).toEqual(bool(true));
    expect(value('greater-than', bool(true), bool(false))).toEqual(bool(true));
    expect(value('equals', bool(false), bool(false))).toEqual(bool(true));
    expect(value('equals', bool(true), bool(false))).toEqual(bool(false));
    expect(failure('equals', iri('https://example.test/a'), int(1))).toContain('cannot compare');
    expect(failure('greater-than', int(1), str('x'))).toContain('cannot compare');
  });
});

describe('SPARQL string functions', () => {
  it('handles concat, encoding, case and length', () => {
    expect(value('concat', str('hello'), str(' '), str('world'))).toEqual(str('hello world'));
    expect(value('concat', langLiteral('a', 'en'), str('b'))).toEqual(str('ab'));
    expect(value('encode-for-uri', str("hello world!'()*"))).toEqual(
      str('hello%20world%21%27%28%29%2A'),
    );
    expect(value('strlen', str('hello'))).toEqual(int(5));
    expect(value('strlen', str('héllo😀'))).toEqual(int(6));
    expect(value('ucase', str('aé'))).toEqual(str('AÉ'));
    expect(value('lcase', str('AÉ'))).toEqual(str('aé'));
    expect(failure('ucase', int(1))).toContain('expects a string literal');
  });

  it('substrings with and without length and rejects invalid bounds', () => {
    expect(value('substr', str('hello world'), int(2), int(5))).toEqual(str('ello '));
    expect(value('substr', str('hello'), int(2))).toEqual(str('ello'));
    expect(value('substr', str('hello'), int(0))).toEqual(str('hello'));
    expect(value('substr', str('hello'), int(2), int(0))).toEqual(str(''));
    expect(failure('substr', str('hello'), str('x'))).toContain('integer start');
    expect(failure('substr', str('hello'), dec('1.5'))).toContain('integer start');
    expect(failure('substr', str('hello'), int(1), str('x'))).toContain('integer length');
  });

  it('constructs typed, language and directional literals', () => {
    expect(value('strdt', str('42'), iri(`${XSD}integer`))).toEqual(int(42));
    expect(value('strlang', str('hello'), str('en'))).toEqual(langLiteral('hello', 'en'));
    expect(value('strlangdir', str('hello'), str('en'), str('ltr'))).toEqual(
      dirLangLiteral('hello', 'en', 'ltr'),
    );
    expect(value('strlangdir', str('hello'), str('ar'), str('rtl'))).toEqual(
      dirLangLiteral('hello', 'ar', 'rtl'),
    );
    expect(failure('strdt', langLiteral('42', 'en'), iri(`${XSD}integer`))).toContain(
      'plain string literal',
    );
    expect(failure('strdt', str('42'), str('integer'))).toContain('IRI datatype');
    expect(failure('strlang', str('hello'), int(1))).toContain('language tag');
    expect(failure('strlangdir', str('hello'), str('en'), str('up'))).toContain('ltr');
    expect(failure('strlangdir', str('hello'), str('en'))).toContain('expects 3 argument');
  });

  it('matches language tags, contains and affixes', () => {
    expect(value('langMatches', str('en-US'), str('en'))).toEqual(bool(true));
    expect(value('langMatches', str('EN'), str('en'))).toEqual(bool(true));
    expect(value('langMatches', str('fr'), str('en'))).toEqual(bool(false));
    expect(value('langMatches', str('en'), str('*'))).toEqual(bool(true));
    expect(value('langMatches', str(''), str('*'))).toEqual(bool(false));
    expect(failure('langMatches', str('en'), int(1))).toContain('two strings');
    expect(value('contains', str('hello world'), str('lo wo'))).toEqual(bool(true));
    expect(value('contains', str('hello world'), str('xyz'))).toEqual(bool(false));
    expect(value('strstarts', str('hello world'), str('hello'))).toEqual(bool(true));
    expect(value('strstarts', str('hello'), str('world'))).toEqual(bool(false));
    expect(value('strends', str('hello world'), str('world'))).toEqual(bool(true));
    expect(value('strends', str('hello'), str('world'))).toEqual(bool(false));
    expect(failure('contains', str('hello'), int(1))).toContain('expects string literals');
    expect(value('strbefore', str('hello world'), str(' '))).toEqual(str('hello'));
    expect(value('strbefore', str('hello'), str('x'))).toEqual(str(''));
    expect(value('strafter', str('hello world'), str(' '))).toEqual(str('world'));
    expect(value('strafter', str('hello'), str('x'))).toEqual(str(''));
  });

  it('evaluates regex and replace including flags and invalid patterns', () => {
    expect(value('regex', str('hello123'), str('[0-9]+'))).toEqual(bool(true));
    expect(value('regex', str('hello'), str('^x$'))).toEqual(bool(false));
    expect(value('regex', str('HELLO'), str('^hello$'), str('i'))).toEqual(bool(true));
    expect(failure('regex', str('hello'), str('('))).toContain('invalid regular expression');
    expect(failure('regex', str('hello'), int(1))).toContain('expects string literals');
    expect(value('replace', str('hello world'), str('world'), str('universe'))).toEqual(
      str('hello universe'),
    );
    expect(value('replace', str('aaa'), str('a'), str('b'), str('g'))).toEqual(str('bbb'));
    expect(value('replace', str('aA'), str('a'), str('x'), str('gi'))).toEqual(str('xx'));
    expect(failure('replace', str('hello'), str('l'), int(1))).toContain('replacement string');
    expect(failure('replace', str('hello'), str('('), str('x'))).toContain(
      'invalid regular expression',
    );
  });
});

describe('SPARQL date and time functions', () => {
  const stamp = dateTime('2023-12-25T10:30:45.5+02:00');
  const utc = dateTime('2023-12-25T10:30:00Z');
  const offset = dateTime('2023-12-25T10:30:00-05:30');

  it('extracts the components of dateTime and date values', () => {
    expect(value('year', stamp)).toEqual(int(2023));
    expect(value('month', stamp)).toEqual(int(12));
    expect(value('day', stamp)).toEqual(int(25));
    expect(value('hours', stamp)).toEqual(int(10));
    expect(value('minutes', stamp)).toEqual(int(30));
    expect(value('seconds', stamp)).toEqual(dec('45.5'));
    expect(value('year', date('2023-12-25'))).toEqual(int(2023));
    expect(value('month', date('2023-12-25'))).toEqual(int(12));
    expect(value('day', date('2023-12-25'))).toEqual(int(25));
    expect(failure('hours', date('2023-12-25'))).toContain('dateTime');
    expect(failure('minutes', date('2023-12-25'))).toContain('dateTime');
    expect(failure('seconds', date('2023-12-25'))).toContain('dateTime');
    expect(failure('year', str('not a date'))).toContain('date or dateTime');
    expect(failure('day', dateTime('not-a-date'))).toContain('date or dateTime');
    expect(failure('year', date('not-a-date'))).toContain('date or dateTime');
  });

  it('extracts timezones and rejects values without one', () => {
    expect(value('timezone', stamp)).toEqual(literal('PT2H', `${XSD}dayTimeDuration`));
    expect(value('timezone', utc)).toEqual(literal('PT0S', `${XSD}dayTimeDuration`));
    expect(value('timezone', offset)).toEqual(literal('-PT5H30M', `${XSD}dayTimeDuration`));
    expect(value('timezone', dateTime('2023-12-25T10:30:00+00:00'))).toEqual(
      literal('PT0S', `${XSD}dayTimeDuration`),
    );
    expect(value('timezone', dateTime('2023-12-25T10:30:00+05:00'))).toEqual(
      literal('PT5H', `${XSD}dayTimeDuration`),
    );
    expect(value('timezone', dateTime('2023-12-25T10:30:00-00:30'))).toEqual(
      literal('-PT30M', `${XSD}dayTimeDuration`),
    );
    expect(value('timezone', date('2023-12-25Z'))).toEqual(
      literal('PT0S', `${XSD}dayTimeDuration`),
    );
    expect(failure('timezone', dateTime('2023-12-25T10:30:00'))).toContain('timezone');
    expect(failure('timezone', date('2023-12-25'))).toContain('timezone');
    expect(value('tz', stamp)).toEqual(str('+02:00'));
    expect(value('tz', utc)).toEqual(str('Z'));
    expect(value('tz', offset)).toEqual(str('-05:30'));
    expect(value('tz', dateTime('2023-12-25T10:30:00'))).toEqual(str(''));
    expect(value('tz', date('2023-12-25'))).toEqual(str(''));
  });
});

describe('SPARQL term, boolean, hash and nondeterministic functions', () => {
  const triple = tripleTerm(iri('https://example.test/s'), iri('https://example.test/p'), str('o'));

  it('handles logical-not, term predicates and boolean helpers', () => {
    expect(value('logical-not', bool(true))).toEqual(bool(false));
    expect(value('logical-not', bool(false))).toEqual(bool(true));
    expect(failure('logical-not', int(1))).toContain('boolean');
    expect(value('datatype', int(42))).toEqual(iri(`${XSD}integer`));
    expect(failure('datatype', iri('https://example.test/a'))).toContain('literal');
    expect(value('hasLang', langLiteral('a', 'en'))).toEqual(bool(true));
    expect(value('hasLang', str('a'))).toEqual(bool(false));
    expect(value('hasLangdir', dirLangLiteral('a', 'en', 'ltr'))).toEqual(bool(true));
    expect(value('hasLangdir', str('a'))).toEqual(bool(false));
    expect(value('isBlank', blankNode('b'))).toEqual(bool(true));
    expect(value('isBlank', str('a'))).toEqual(bool(false));
    expect(value('isIRI', iri('https://example.test/a'))).toEqual(bool(true));
    expect(value('isIRI', str('a'))).toEqual(bool(false));
    expect(value('isURI', iri('https://example.test/a'))).toEqual(bool(true));
    expect(value('isURI', str('a'))).toEqual(bool(false));
    expect(value('isLiteral', str('a'))).toEqual(bool(true));
    expect(value('isLiteral', iri('https://example.test/a'))).toEqual(bool(false));
    expect(value('isNumeric', int(1))).toEqual(bool(true));
    expect(value('isNumeric', str('a'))).toEqual(bool(false));
    expect(value('isTriple', triple)).toEqual(bool(true));
    expect(value('isTriple', int(1))).toEqual(bool(false));
    expect(value('lang', langLiteral('a', 'en'))).toEqual(str('en'));
    expect(value('lang', str('a'))).toEqual(str(''));
    expect(value('lang', iri('https://example.test/a'))).toEqual(str(''));
    expect(value('langdir', dirLangLiteral('a', 'en', 'rtl'))).toEqual(str('rtl'));
    expect(value('langdir', langLiteral('a', 'en'))).toEqual(str(''));
    expect(value('langdir', iri('https://example.test/a'))).toEqual(str(''));
  });

  it('handles IRI helpers, str, sameTerm and sameValue', () => {
    expect(value('iri', str('https://example.test/a'))).toEqual(iri('https://example.test/a'));
    expect(value('iri', iri('https://example.test/a'))).toEqual(iri('https://example.test/a'));
    expect(value('uri', str('https://example.test/a'))).toEqual(iri('https://example.test/a'));
    expect(failure('iri', int(1))).toContain('string literal or an IRI');
    expect(value('str', int(42))).toEqual(str('42'));
    expect(value('str', iri('https://example.test/a'))).toEqual(str('https://example.test/a'));
    expect(failure('str', blankNode('b'))).toContain('literal or an IRI');
    expect(value('sameTerm', str('hello'), str('hello'))).toEqual(bool(true));
    expect(value('sameTerm', int(42), dec('42.0'))).toEqual(bool(false));
    expect(value('sameValue', int(42), dec('42.0'))).toEqual(bool(true));
  });

  it('extracts triple components and constructs triples', () => {
    expect(value('subject', triple)).toEqual(iri('https://example.test/s'));
    expect(value('predicate', triple)).toEqual(iri('https://example.test/p'));
    expect(value('object', triple)).toEqual(str('o'));
    expect(failure('subject', int(1))).toContain('triple term');
    expect(failure('predicate', int(1))).toContain('triple term');
    expect(failure('object', int(1))).toContain('triple term');
    expect(
      value('triple', iri('https://example.test/s'), iri('https://example.test/p'), str('o')),
    ).toEqual(triple);
    expect(failure('triple', iri('https://example.test/s'), str('p'), str('o'))).toContain(
      'IRI predicate',
    );
  });

  it('hashes strings with every algorithm and rejects non-strings', () => {
    expect(value('md5', str('abc'))).toEqual(str('900150983cd24fb0d6963f7d28e17f72'));
    expect(value('sha1', str('abc'))).toEqual(str('a9993e364706816aba3e25717850c26c9cd0d89d'));
    expect(value('sha256', str('abc'))).toEqual(
      str('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'),
    );
    expect(value('sha384', str('abc'))).toEqual(
      str(
        'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7',
      ),
    );
    expect(value('sha512', str('abc'))).toEqual(
      str(
        'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
      ),
    );
    expect(failure('md5', int(1))).toContain('string literal');
  });

  it('produces dates, random values, UUIDs and blank nodes', () => {
    const now = value('now');
    expect(now.kind === 'literal' && now.datatype === `${XSD}dateTime`).toBe(true);
    if (now.kind === 'literal') expect(Number.isNaN(Date.parse(now.value))).toBe(false);
    const random = value('rand');
    expect(random.kind === 'literal' && random.datatype === `${XSD}double`).toBe(true);
    if (random.kind === 'literal') {
      const parsed = Number(random.value);
      expect(parsed).toBeGreaterThanOrEqual(0);
      expect(parsed).toBeLessThanOrEqual(1);
    }
    const uuid = value('uuid');
    expect(uuid.kind).toBe('iri');
    if (uuid.kind === 'iri') {
      expect(uuid.value).toMatch(
        /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    const struuid = value('struuid');
    expect(struuid.kind === 'literal' && struuid.datatype === `${XSD}string`).toBe(true);
    if (struuid.kind === 'literal') {
      expect(struuid.value).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    const first = applyWith(deterministicSparqlSource(), 'bnode');
    const shared = deterministicSparqlSource();
    const one = applyWith(shared, 'bnode');
    const two = applyWith(shared, 'bnode');
    expect(first.ok && first.term.kind).toBe('blank');
    expect(one.ok && one.term.kind).toBe('blank');
    expect(two.ok && two.term.kind).toBe('blank');
    if (one.ok && two.ok) expect(termKey(one.term)).not.toBe(termKey(two.term));
  });

  it('takes the non-deterministic answers from its source and reproduces a deterministic sequence', () => {
    const injected: SparqlSource = {
      now: '2026-12-30T10:00:00.000Z',
      random: () => 0.25,
      uuid: () => '00000000-0000-4000-8000-000000000000',
      blank: () => 'injected-bnode',
    };
    expect(valueWith(injected, 'now')).toEqual(dateTime('2026-12-30T10:00:00.000Z'));
    expect(valueWith(injected, 'rand')).toEqual(dbl('0.25'));
    expect(valueWith(injected, 'uuid')).toEqual(
      iri('urn:uuid:00000000-0000-4000-8000-000000000000'),
    );
    expect(valueWith(injected, 'struuid')).toEqual(str('00000000-0000-4000-8000-000000000000'));
    expect(valueWith(injected, 'bnode')).toEqual(blankNode('injected-bnode'));

    const twin = deterministicSparqlSource();
    expect(twin.now).toBe('1970-01-01T00:00:00.000Z');
    const firstUuid = twin.uuid();
    expect(firstUuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(twin.uuid()).not.toBe(firstUuid);
    const again = deterministicSparqlSource();
    expect(again.uuid()).toBe(firstUuid);
    const roll = deterministicSparqlSource();
    const draws = [roll.random(), roll.random(), roll.random()];
    expect(new Set(draws).size).toBeGreaterThan(1);
    expect(deterministicSparqlSource().random()).toBe(draws[0]);
    expect(deterministicSparqlSource().blank()).toBe('sparql-bnode-1');
    expect(roll.blank()).toBe('sparql-bnode-1');
    expect(roll.blank()).toBe('sparql-bnode-2');
  });
});
