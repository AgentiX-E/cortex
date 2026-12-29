/**
 * The RIF reader and adapter: Presentation Syntax and RIF/XML projection onto one canonical
 * formula tree, Prefix/Base/Import directives, the implicit RIF-DTB prefixes, safeness and free
 * variable refusals, XML element and wrapper handling, detection by hint or root element, and
 * registry selection.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { rifAdapter } from '../adapters/text/rif.js';
import { readRif, startsRifPresentation, startsRifXml } from '../rules/rif.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const RIF = 'http://www.w3.org/2007/rif#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const IR = { d: `${RIF}iri` } as const;
const LOCAL = { d: `${RIF}local` } as const;
const PLAIN = { d: `${RDF}PlainLiteral` } as const;

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'http://example.org/rules.rifps'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (rifAdapter.detector === undefined || rifAdapter.decoder === undefined) {
    throw new Error('rif adapter fixture is incomplete');
  }
  return { detector: rifAdapter.detector, decoder: rifAdapter.decoder };
}

const { detector, decoder } = entry();

const PS = `Document(
  Prefix(ex <http://example.org/#>)
  Prefix(xsd <${XSD}>)
  Base(<http://example.org/doc/>)
  Import(<http://example.org/other> <http://www.w3.org/ns/entailment/Simple>)
  Group(
    _rule1[ex:name -> "r"@en]
    Forall ?x ?y (?y[ex:p -> ?x] :- And(?x[ex:q -> ?y] ?x = ?y))
    Exists ?z (ex:a # ex:B)
    Forall ?x (ex:ok() :- And(ex:q(?x) External(pred:iri-string(?x "http://example.org/"))))
    External(func:concat("a" "b")) = "ab"
    External(pred:contains("abc" List("b")))
  )
)`;

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE Document [
  <!ENTITY rif  "${RIF}">
  <!ENTITY xs   "${XSD}">
  <!ENTITY rdf  "${RDF}">
]>
<Document xmlns="&rif;">
  <directive>
    <Import>
      <location>http://example.org/other</location>
      <profile>http://www.w3.org/ns/entailment/Simple</profile>
    </Import>
  </directive>
  <payload>
    <Group>
      <sentence>
        <Frame>
          <object><Const type="&rif;local">rule1</Const></object>
          <slot ordered="yes">
            <Const type="&rif;iri">http://example.org/#name</Const>
            <Const type="&rdf;PlainLiteral">r@en</Const>
          </slot>
        </Frame>
      </sentence>
      <sentence>
        <Forall>
          <declare><Var>x</Var></declare>
          <declare><Var>y</Var></declare>
          <formula>
            <Implies>
              <then>
                <Frame>
                  <object><Var>y</Var></object>
                  <slot ordered="yes">
                    <Const type="&rif;iri">http://example.org/#p</Const>
                    <Var>x</Var>
                  </slot>
                </Frame>
              </then>
              <if>
                <And>
                  <formula>
                    <Frame>
                      <object><Var>x</Var></object>
                      <slot ordered="yes">
                        <Const type="&rif;iri">http://example.org/#q</Const>
                        <Var>y</Var>
                      </slot>
                    </Frame>
                  </formula>
                  <formula>
                    <Equal>
                      <left><Var>x</Var></left>
                      <right><Var>y</Var></right>
                    </Equal>
                  </formula>
                </And>
              </if>
            </Implies>
          </formula>
        </Forall>
      </sentence>
      <sentence>
        <Exists>
          <declare><Var>z</Var></declare>
          <formula>
            <Member>
              <instance><Const type="&rif;iri">http://example.org/#a</Const></instance>
              <class><Const type="&rif;iri">http://example.org/#B</Const></class>
            </Member>
          </formula>
        </Exists>
      </sentence>
      <sentence>
        <Forall>
          <declare><Var>x</Var></declare>
          <formula>
            <Implies>
              <then>
                <Atom>
                  <op><Const type="&rif;iri">http://example.org/#ok</Const></op>
                  <args ordered="yes"/>
                </Atom>
              </then>
              <if>
                <And>
                  <formula>
                    <Atom>
                      <op><Const type="&rif;iri">http://example.org/#q</Const></op>
                      <args ordered="yes"><Var>x</Var></args>
                    </Atom>
                  </formula>
                  <formula>
                    <External>
                      <content>
                        <Atom>
                          <op>
                            <Const type="&rif;iri">http://www.w3.org/2007/rif-builtin-predicate#iri-string</Const>
                          </op>
                          <args ordered="yes">
                            <Var>x</Var>
                            <Const type="&xs;string">http://example.org/</Const>
                          </args>
                        </Atom>
                      </content>
                    </External>
                  </formula>
                </And>
              </if>
            </Implies>
          </formula>
        </Forall>
      </sentence>
      <sentence>
        <Equal>
          <left>
            <External>
              <content>
                <Expr>
                  <op><Const type="&rif;iri">http://www.w3.org/2007/rif-builtin-function#concat</Const></op>
                  <args ordered="yes">
                    <Const type="&xs;string">a</Const>
                    <Const type="&xs;string">b</Const>
                  </args>
                </Expr>
              </content>
            </External>
          </left>
          <right><Const type="&xs;string">ab</Const></right>
        </Equal>
      </sentence>
      <sentence>
        <External>
          <content>
            <Atom>
              <op><Const type="&rif;iri">http://www.w3.org/2007/rif-builtin-predicate#contains</Const></op>
              <args ordered="yes">
                <Const type="&xs;string">abc</Const>
                <List>
                  <items ordered="yes">
                    <Const type="&xs;string">b</Const>
                  </items>
                </List>
              </args>
            </Atom>
          </content>
        </External>
      </sentence>
    </Group>
  </payload>
</Document>`;

describe('rif presentation reader', () => {
  it('projects directives and sentences with spans that slice the source', () => {
    const read = readRif(PS);
    expect(read.failure).toBeUndefined();
    expect(read.failures).toEqual([]);
    expect(read.empty).toBe(false);
    expect(read.syntax).toBe('presentation');
    expect(read.prefixes).toEqual([
      { name: 'ex', iri: 'http://example.org/#' },
      { name: 'xsd', iri: XSD },
    ]);
    expect(read.base).toBe('http://example.org/doc/');
    expect(read.imports).toEqual([
      {
        location: 'http://example.org/other',
        profile: 'http://www.w3.org/ns/entailment/Simple',
      },
    ]);
    expect(read.directiveSpan).toBeDefined();
    expect(
      sliceCodePoints(PS, read.directiveSpan?.start as number, read.directiveSpan?.end as number),
    ).toBe(
      `Prefix(ex <http://example.org/#>)\n` +
        `  Prefix(xsd <${XSD}>)\n` +
        `  Base(<http://example.org/doc/>)\n` +
        `  Import(<http://example.org/other> <http://www.w3.org/ns/entailment/Simple>)`,
    );
    expect(read.sentences).toHaveLength(6);
    for (const sentence of read.sentences) {
      expect(sentence.ordinal).toBeGreaterThan(0);
      const text = sliceCodePoints(PS, sentence.span.start, sentence.span.end);
      expect(text.length).toBeGreaterThan(0);
      expect(text).toBe(PS.slice(sentence.span.start, sentence.span.end));
    }

    const fact = read.sentences[0];
    expect(fact).toMatchObject({ ordinal: 1, element: 'fact', quantifier: 'none', variables: [] });
    expect(fact?.formula).toEqual({
      k: 'frame',
      o: { t: 'c', v: 'rule1', ...LOCAL },
      s: [
        [
          { t: 'c', v: 'http://example.org/#name', ...IR },
          { t: 'c', v: 'r@en', ...PLAIN },
        ],
      ],
    });

    const rule = read.sentences[1];
    expect(rule).toMatchObject({
      ordinal: 2,
      element: 'rule',
      quantifier: 'forall',
      variables: ['x', 'y'],
    });
    expect(rule?.head).toEqual({
      k: 'frame',
      o: { t: 'v', n: 'y' },
      s: [
        [
          { t: 'c', v: 'http://example.org/#p', ...IR },
          { t: 'v', n: 'x' },
        ],
      ],
    });
    expect(rule?.body).toEqual({
      k: 'and',
      p: [
        {
          k: 'frame',
          o: { t: 'v', n: 'x' },
          s: [
            [
              { t: 'c', v: 'http://example.org/#q', ...IR },
              { t: 'v', n: 'y' },
            ],
          ],
        },
        { k: 'eq', l: { t: 'v', n: 'x' }, r: { t: 'v', n: 'y' } },
      ],
    });

    expect(read.sentences[2]).toMatchObject({
      element: 'fact',
      quantifier: 'exists',
      variables: ['z'],
      formula: {
        k: 'member',
        o: { t: 'c', v: 'http://example.org/#a', ...IR },
        c: { t: 'c', v: 'http://example.org/#B', ...IR },
      },
    });

    const iriRule = read.sentences[3];
    expect(iriRule?.quantifier).toBe('forall');
    expect(iriRule?.variables).toEqual(['x']);
    expect(iriRule?.body).toEqual({
      k: 'and',
      p: [
        {
          k: 'atom',
          op: { t: 'c', v: 'http://example.org/#q', ...IR },
          a: [{ t: 'v', n: 'x' }],
        },
        {
          k: 'ext',
          op: {
            t: 'c',
            v: 'http://www.w3.org/2007/rif-builtin-predicate#iri-string',
            ...IR,
          },
          a: [
            { t: 'v', n: 'x' },
            { t: 'c', v: 'http://example.org/', d: `${XSD}string` },
          ],
        },
      ],
    });

    expect(read.sentences[4]).toMatchObject({
      element: 'fact',
      formula: {
        k: 'eq',
        l: {
          t: 'call',
          op: { t: 'c', v: 'http://www.w3.org/2007/rif-builtin-function#concat', ...IR },
          a: [
            { t: 'c', v: 'a', d: `${XSD}string` },
            { t: 'c', v: 'b', d: `${XSD}string` },
          ],
        },
        r: { t: 'c', v: 'ab', d: `${XSD}string` },
      },
    });

    expect(read.sentences[5]).toMatchObject({
      element: 'fact',
      formula: {
        k: 'ext',
        op: { t: 'c', v: 'http://www.w3.org/2007/rif-builtin-predicate#contains', ...IR },
        a: [
          { t: 'c', v: 'abc', d: `${XSD}string` },
          { t: 'l', i: [{ t: 'c', v: 'b', d: `${XSD}string` }] },
        ],
      },
    });
  });

  it('reads numbers, typed strings, IRIs, locals, lists and negated numbers', () => {
    const read = readRif(`Document(Prefix(ex <http://e/#>) Group(
      ex:n(1 -2 3.5 -4.25 6e3 -7.5E-2 "7"^^xs:integer "x"^^<http://e/t> "plain" <http://e/i> _l List(1 List())))
    )`);
    expect(read.failure).toBeUndefined();
    expect(read.sentences[0]?.formula).toEqual({
      k: 'atom',
      op: { t: 'c', v: 'http://e/#n', ...IR },
      a: [
        { t: 'c', v: '1', d: `${XSD}integer` },
        { t: 'c', v: '-2', d: `${XSD}integer` },
        { t: 'c', v: '3.5', d: `${XSD}decimal` },
        { t: 'c', v: '-4.25', d: `${XSD}decimal` },
        { t: 'c', v: '6e3', d: `${XSD}double` },
        { t: 'c', v: '-7.5E-2', d: `${XSD}double` },
        { t: 'c', v: '7', d: `${XSD}integer` },
        { t: 'c', v: 'x', d: 'http://e/t' },
        { t: 'c', v: 'plain', d: `${XSD}string` },
        { t: 'c', v: 'http://e/i', ...IR },
        { t: 'c', v: 'l', ...LOCAL },
        {
          t: 'l',
          i: [
            { t: 'c', v: '1', d: `${XSD}integer` },
            { t: 'l', i: [] },
          ],
        },
      ],
    });
  });

  it('decodes string escapes and reads a bare sentence without a Document wrapper', () => {
    const escaped = readRif('Document(Group(<http://e/p>("a\\"b\\\\c\\nd\\te\\rf")))');
    expect(escaped.failure).toBeUndefined();
    expect(escaped.sentences[0]?.formula).toEqual({
      k: 'atom',
      op: { t: 'c', v: 'http://e/p', ...IR },
      a: [{ t: 'c', v: 'a"b\\c\nd\te\rf', d: `${XSD}string` }],
    });
    const bare = readRif('<http://e/p>(1)');
    expect(bare.failure).toBeUndefined();
    expect(bare.failures).toEqual([]);
    expect(bare.sentences[0]).toMatchObject({ ordinal: 1, element: 'fact', quantifier: 'none' });
    expect(bare.sentences[0]?.span).toEqual({ start: 0, end: '<http://e/p>(1)'.length });
  });

  it('reads hyphenated local names and keeps quantified formulas nested in conditions', () => {
    const hyphen = readRif(
      'Document(Prefix(ex <http://e/#>) Group(ex:a-1(1) ex:a_b("x") ex:a-_b(2)))',
    );
    expect(hyphen.failure).toBeUndefined();
    expect(
      hyphen.sentences.map((sentence) => (sentence.formula as { op: { v: string } }).op.v),
    ).toEqual(['http://e/#a-1', 'http://e/#a_b', 'http://e/#a-_b']);
    const nested = readRif(
      'Document(Prefix(ex <http://e/#>) Group(Forall ?x (ex:ok() :- Exists ?y (ex:q(?x ?y)))))',
    );
    expect(nested.failure).toBeUndefined();
    expect(nested.failures).toEqual([]);
    expect(nested.sentences[0]?.body).toMatchObject({ k: 'exists', v: ['y'] });
    const forall = readRif(
      'Document(Prefix(ex <http://e/#>) Group(Forall ?x (Forall ?y (ex:p(?x ?y)))))',
    );
    expect(forall.failures).toEqual([]);
    expect(forall.sentences[0]?.formula).toMatchObject({ k: 'forall', v: ['y'] });
  });

  it('reads a bare sentence fragment error and single-argument literals', () => {
    const bare = readRif('ex:p("a")');
    expect(bare.failure).toBe('undeclared prefix "ex"');
    const doc = readRif(
      'Document(Import(<http://example.org/one>) Import(<two> <http://p/>) ' +
        'Group(<http://e/p>(1 "x"@en "t"^^xs:string _n <http://e/s> List())))',
    );
    expect(doc.failure).toBeUndefined();
    expect(doc.imports).toEqual([
      { location: 'http://example.org/one' },
      { location: 'two', profile: 'http://p/' },
    ]);
    expect(doc.sentences[0]?.formula).toEqual({
      k: 'atom',
      op: { t: 'c', v: 'http://e/p', ...IR },
      a: [
        { t: 'c', v: '1', d: `${XSD}integer` },
        { t: 'c', v: 'x@en', ...PLAIN },
        { t: 'c', v: 't', d: `${XSD}string` },
        { t: 'c', v: 'n', ...LOCAL },
        { t: 'c', v: 'http://e/s', ...IR },
        { t: 'l', i: [] },
      ],
    });
  });

  it('keeps Base and Import directives and resolves relative IRIs against the base', () => {
    const read = readRif(
      'Document(Base(<http://example.org/dir/>) Import(<one> <http://p/>) Import(<two>) ' +
        'Prefix(ex <http://example.org/#>) Group(<rel>(<../x>)))',
    );
    expect(read.failure).toBeUndefined();
    expect(read.base).toBe('http://example.org/dir/');
    expect(read.imports).toEqual([{ location: 'one', profile: 'http://p/' }, { location: 'two' }]);
    expect(read.sentences[0]?.formula).toEqual({
      k: 'atom',
      op: { t: 'c', v: 'http://example.org/dir/rel', ...IR },
      a: [{ t: 'c', v: 'http://example.org/x', ...IR }],
    });
  });

  it('treats an empty or sentence-free document as empty and a directive-only one as not', () => {
    expect(readRif('')).toMatchObject({ empty: true, sentences: [], failure: undefined });
    expect(readRif('  (* only a comment *) ')).toMatchObject({ empty: true, failure: undefined });
    expect(readRif('Document()')).toMatchObject({ empty: true, failure: undefined, sentences: [] });
    const directives = readRif('Document(Import(<http://e/a>))');
    expect(directives).toMatchObject({ empty: false, sentences: [], failure: undefined });
    expect(directives.imports).toEqual([{ location: 'http://e/a' }]);
    expect(readRif('Document(Prefix(ex <http://e/#>))')).toMatchObject({
      empty: false,
      prefixes: [{ name: 'ex', iri: 'http://e/#' }],
    });
    expect(readRif('Document(Group())')).toMatchObject({ empty: true, sentences: [] });
    expect(readRif('Document(Base(<http://e/>))')).toMatchObject({
      empty: false,
      base: 'http://e/',
    });
  });

  it('binds the five RIF-DTB prefixes implicitly and rejects duplicate or rebound declarations', () => {
    const implicit = readRif(
      'Document(Group(pred:p(External(func:f("1"^^xs:integer)) rdf:type rif:iri _l)))',
    );
    expect(implicit.failure).toBeUndefined();
    expect(implicit.prefixes).toEqual([]);
    expect(implicit.sentences[0]?.formula).toEqual({
      k: 'atom',
      op: { t: 'c', v: 'http://www.w3.org/2007/rif-builtin-predicate#p', ...IR },
      a: [
        {
          t: 'call',
          op: { t: 'c', v: 'http://www.w3.org/2007/rif-builtin-function#f', ...IR },
          a: [{ t: 'c', v: '1', d: `${XSD}integer` }],
        },
        { t: 'c', v: `${RDF}type`, ...IR },
        { t: 'c', v: `${RIF}iri`, ...IR },
        { t: 'c', v: 'l', ...LOCAL },
      ],
    });
    const explicit = readRif(
      'Document(Prefix(xs <http://www.w3.org/2001/XMLSchema#>) Group(<http://e/p>("1"^^xs:integer)))',
    );
    expect(explicit.failure).toBeUndefined();
    expect(explicit.prefixes).toEqual([{ name: 'xs', iri: XSD }]);
    for (const [text, message] of [
      [
        'Document(Prefix(ex <http://e/#>) Prefix(ex <http://f/#>) Group())',
        'prefix "ex" is declared twice',
      ],
      [
        'Document(Prefix(xs <http://e/#>) Group())',
        'reserved prefix "xs" cannot be rebound to <http://e/#>',
      ],
      [
        'Document(Prefix(rif <http://e/#>) Group())',
        'reserved prefix "rif" cannot be rebound to <http://e/#>',
      ],
      ['Document(Group(unknown:p()))', 'undeclared prefix "unknown"'],
    ] as const) {
      expect(readRif(text).failure).toBe(message);
    }
  });

  it('names every malformed presentation construct with its code point', () => {
    const cases: [string, string][] = [
      ['(* open', 'unterminated comment at code point 0'],
      ['Document(Group(<http://e/p>("open)))', 'unterminated string at code point 28'],
      ['Document(Group(<http://e/p>(<http://e/open)))', 'unterminated IRI at code point 28'],
      ['Document(Group(<http://e/p>(<>)))', 'empty IRI at code point 28'],
      ['Document(Group(<http://e/p>(?)))', 'expected a variable name after "?" at code point 28'],
      ['Document(Group(<http://e/p>(_)))', 'expected a local name after "_" at code point 28'],
      ['Document(Group(_:p()))', 'expected a local name after "_" at code point 15'],
      [
        'Document(Prefix(ex <http://e/#>) Group(ex:()))',
        'expected a local name after ":" at code point 41',
      ],
      ['Document(Group(<http://e/p>("\\q")))', 'invalid escape "\\q" in string at code point 29'],
      ['Document(Group()) ;', 'unexpected character ";" at code point 18'],
      ['Document(Group(Forall ()))', 'Forall needs at least one variable'],
      ['Document(Group(Exists ()))', 'Exists needs at least one variable'],
      ['Document(Group(', 'unterminated Group'],
      ['Document(Group(<http://e/p>(', 'unterminated argument list'],
      ['Document(Prefix(ex <http://e/#> Group())', 'expected ")" at code point 32'],
      ['Document(Prefix(0 <http://e/#>) Group())', 'Prefix needs a prefix name at code point 16'],
      ['Document(Prefix(a <http://a/#>) Group(a:b[1]))', 'expected "->" at code point 43'],
      ['Document(Group(<http://e/p>("x"^^1)))', 'expected a datatype after "^^" at code point 33'],
      ['Document(Group(<http://e/p> =))', 'expected a term, found "punct" at code point 29'],
      ['Document(Group(<http://e/p>))', 'expected a formula after a term at code point 27'],
      ['Document(Group(<http://e/p> filed))', 'expected a formula after a term at code point 28'],
      [
        'Document(Prefix(a <http://a/#>) Group(a:b))',
        'expected a formula after a term at code point 41',
      ],
      [
        'Document(Group() Prefix(ex <http://e/#>))',
        'a directive cannot follow the group at code point 17',
      ],
      ['Document(Group() Group())', 'a document declares one group at code point 17'],
      ['Document(123)', 'unexpected token in Document at code point 9'],
      ['Document(Group() extra)', 'unexpected "extra" in Document at code point 17'],
      ['Document(Group(ex:p()))', 'undeclared prefix "ex"'],
      ['Document(Group(<http://e/p>(1) extra))', 'expected a term, found "word" at code point 31'],
      ['<http://e/p>(?x) extra', 'unexpected content after the sentence'],
      ['Document(Group(Forall ?x ()))', 'expected a term, found "punct" at code point 26'],
      ['Document(Group(Exists ?x (', 'expected a formula at the end of the document'],
      ['Document(Group(<http://e/p>(?x) = ))', 'expected a term, found "punct" at code point 32'],
      ['Document(Group(<http://e/p>(?x) :- ))', 'expected a term, found "punct" at code point 35'],
      ['Document(Group(<http://e/p>(1e)))', 'expected a term, found "word" at code point 29'],
      ['Document(Prefix(ex nope) Group())', 'expected an IRI at code point 19'],
      ['Document(Base())', 'expected an IRI at code point 14'],
      ['Document(Prefix(ex <http://e/#>', 'expected ")" at code point -1'],
      ['Document(Group(?x #', 'expected a term at the end of the document'],
      [
        'Document(Group(Forall ?x (Forall (<http://e/p>()))))',
        'Forall needs at least one variable',
      ],
      ['Document(Group(<http://e/p>(?x) :-', 'expected a formula at the end of the document'],
      ['Document(Group(<http://e/a>[<http://e/b> -> 1', 'unterminated frame'],
      ['Document(Group(And(<http://e/p>(1)', 'unterminated And formula'],
      ['Document(Group(<http://e/p>(External)))', 'expected a term, found "word" at code point 28'],
      ['Document(Group()) 5', 'unexpected content after the Document'],
      ['Document(Group(<http://e/p>("a\\', 'invalid escape "\\" in string at code point 30'],
      ['Document(Prefix(ex', 'expected an IRI at code point -1'],
      ['Document(Prefix(', 'Prefix needs a prefix name at code point -1'],
      ['Document(Group(<http://e/p>("x"^^', 'expected a datatype after "^^" at code point -1'],
      ['Document(Group(<http://e/p>', 'expected a formula after a term at code point -1'],
    ];
    for (const [text, message] of cases) {
      const read = readRif(text);
      expect(read.failure, text).toContain(message.split(' at code point')[0]);
      if (message.includes(' at code point')) expect(read.failure, text).toBe(message);
    }
  });
});

describe('rif safeness and free variables', () => {
  const PREFIX = 'Document(Prefix(ex <http://e/#>) ';
  const read = (body: string) => {
    const result = readRif(`${PREFIX}Group(${body}))`);
    expect(result.failure).toBeUndefined();
    return result;
  };

  it('refuses a rule whose head variable is unbound in the condition', () => {
    const read = readRif(`${PREFIX}Group(Forall ?x ?y (ex:ok(?x) :- ex:p(?y))))`);
    expect(read.sentences).toEqual([]);
    expect(read.failures).toEqual([
      'rule 1 is not safe: variable ?x occurs in the conclusion but is not bound in the condition',
    ]);
  });

  it('refuses a rule with an unbound variable in the condition', () => {
    const read = readRif(`${PREFIX}Group(Forall ?x ?y (ex:ok() :- And(?x = ?y))))`);
    expect(read.failures).toEqual([
      'rule 1 is not safe: variable ?x is not bound in the condition',
    ]);
    const selfEqual = readRif(`${PREFIX}Group(Forall ?x (ex:ok() :- ?x = ?x)))`);
    expect(selfEqual.failures).toEqual([
      'rule 1 is not safe: variable ?x is not bound in the condition',
    ]);
  });

  it('reports free variables of rules and facts that no quantifier binds', () => {
    expect(readRif(`${PREFIX}Group(ex:p(?x)))`).failures).toEqual([
      'fact 1 has a free variable ?x',
    ]);
    expect(readRif(`${PREFIX}Group(ex:ok(?x) :- ex:p(?y)))`).failures).toEqual([
      'rule 1 has a free variable ?x, ?y',
    ]);
    expect(readRif(`${PREFIX}Group(Forall ?x (ex:p(?x ?y))))`).failures).toEqual([
      'fact 1 has a free variable ?y',
    ]);
    expect(readRif(`${PREFIX}Group(Exists ?x (And(ex:p(?x) ex:q(?y)))))`).failures).toEqual([
      'fact 1 has a free variable ?y',
    ]);
    expect(readRif(`${PREFIX}Group(Forall ?x (Exists ?y (ex:p(?x ?y))))`)).toMatchObject({
      failures: [],
    });
    const ok = readRif(`${PREFIX}Group(Forall ?x (ex:p(?x)) ex:q("a")))`);
    expect(ok.failures).toEqual([]);
    expect(ok.sentences.map((sentence) => sentence.ordinal)).toEqual([1, 2]);
  });

  it('binds variables through equality, conjunction order and quantified subformulas', () => {
    expect(read('Forall ?x ?y (ex:ok(?y) :- And(ex:p(?x) ?x = ?y))').failures).toEqual([]);
    expect(read('Forall ?x ?y (ex:ok(?y) :- And(?x = ?y ex:p(?x)))').failures).toEqual([]);
    expect(read('Forall ?x (ex:ok(?x) :- And(ex:p(?x) Exists ?y (ex:q(?y))))').failures).toEqual(
      [],
    );
    expect(read('Forall ?x ?y (ex:ok(?y) :- And(ex:p(?x) ?x = ex:c ?y = ex:c))').failures).toEqual(
      [],
    );
    expect(read('Forall ?x ?y (ex:ok(?x) :- And(ex:p(?x) ?y = ?x))').failures).toEqual([]);
    expect(read('Forall ?x ?y (ex:ok(?y) :- And(ex:p(?x) ?y = ?x))').failures).toEqual([]);
    expect(read('Forall ?x ?y (ex:ok(?y) :- ex:p(?x))').failures).toEqual([
      'rule 1 is not safe: variable ?y occurs in the conclusion but is not bound in the condition',
    ]);
  });

  it('applies the binding patterns of pred:iri-string and pred:list-contains', () => {
    expect(
      read('Forall ?x (ex:ok() :- And(ex:p(?x) External(pred:iri-string(?x "u"))))').failures,
    ).toEqual([]);
    expect(
      read('Forall ?x ?y (ex:ok(?y) :- And(ex:p(?x) External(pred:iri-string(?y ?x))))').failures,
    ).toEqual([]);
    expect(read('Forall ?x (ex:ok() :- External(pred:iri-string(?x "u")))').failures).toEqual([
      'rule 1 is not safe: variable ?x is not bound in the condition',
    ]);
    expect(
      read('Forall ?x ?y (ex:ok(?y) :- And(ex:p(?x) External(pred:list-contains(List(?x) ?y))))')
        .failures,
    ).toEqual([]);
    expect(
      read('Forall ?x ?y (ex:ok(?y) :- And(ex:p(?x) External(pred:list-contains(?y List(?x)))))')
        .failures,
    ).toEqual(['rule 1 is not safe: variable ?y is not bound in the condition']);
    expect(
      read('Forall ?x (ex:ok() :- External(pred:list-contains(?x List(1))))').failures,
    ).toEqual(['rule 1 is not safe: variable ?x is not bound in the condition']);
    expect(
      read('Forall ?x ?y (ex:ok(?y) :- And(ex:p(?x) External(pred:text(?y ?x))))').failures,
    ).toEqual(['rule 1 is not safe: variable ?y is not bound in the condition']);
    expect(
      read('Forall ?x ?y (ex:ok(?y) :- And(ex:p(?x) External(pred:iri-string(?y ?x ?x))))')
        .failures,
    ).toEqual(['rule 1 is not safe: variable ?y is not bound in the condition']);
  });

  it('requires a disjunction to bind a variable in every disjunct where it occurs', () => {
    expect(read('Forall ?x (ex:ok(?x) :- Or(ex:p(?x) ex:q(?x)))').failures).toEqual([]);
    expect(read('Forall ?x ?y (ex:ok() :- Or(And(ex:p(?x) ?x = ?y) ex:q(?x)))').failures).toEqual(
      [],
    );
    expect(read('Forall ?x ?y (ex:ok(?y) :- Or(ex:p(?y) ?x = ?y))').failures).toEqual([
      'rule 1 is not safe: variable ?y is not bound in the condition',
    ]);
    expect(read('Forall ?x (ex:ok() :- Or(And(ex:p(?x) ex:q(?y)) ex:r(?x)))').failures).toEqual([
      'rule 1 has a free variable ?y',
    ]);
  });

  it('drops only the unsafe sentences and numbers the rest by position', () => {
    const read = readRif(
      `${PREFIX}Group(
        ex:first("a")
        Forall ?x ?y (ex:ok(?x) :- ex:p(?y))
        ex:second("b")
      ))`,
    );
    expect(read.sentences.map((sentence) => sentence.ordinal)).toEqual([1, 3]);
    expect(read.failures).toEqual([
      'rule 2 is not safe: variable ?x occurs in the conclusion but is not bound in the condition',
    ]);
    const free = readRif(`${PREFIX}Group(ex:p(?z) ex:q("c") ex:r(?w)))`);
    expect(free.sentences.map((sentence) => sentence.ordinal)).toEqual([2]);
    expect(free.failures).toEqual([
      'fact 1 has a free variable ?z',
      'fact 3 has a free variable ?w',
    ]);
  });

  it('uses the all-bound pattern for an external operator that is not an IRI constant', () => {
    expect(read('Forall ?x ?f (ex:ok() :- And(ex:p(?x) External(?f(?x))))').failures).toEqual([
      'rule 1 is not safe: variable ?f is not bound in the condition',
    ]);
    expect(
      read('Forall ?x ?y (ex:ok() :- And(ex:p(?x) Forall ?y (ex:q(?x ?y))))').failures,
    ).toEqual([]);
  });

  it('handles implication inside formulas and a rule without Forall', () => {
    const read = readRif(`${PREFIX}Group(?x[ex:p -> ?y] :- ?y[ex:q -> ?x]))`);
    expect(read.failures).toHaveLength(1);
    expect(read.failures[0]).toContain('free variable');
    const safe = readRif(`${PREFIX}Group(Forall ?x (ex:p(?x) :- ex:q(?x))))`);
    expect(safe.sentences[0]).toMatchObject({ element: 'rule', quantifier: 'forall' });
  });
});

describe('rif xml reader', () => {
  it('reads the DTD entities, imports and sentences of a Document', () => {
    const read = readRif(XML);
    expect(read.failure).toBeUndefined();
    expect(read.failures).toEqual([]);
    expect(read.syntax).toBe('xml');
    expect(read.prefixes).toEqual([]);
    expect(read.base).toBeUndefined();
    expect(read.imports).toEqual([
      {
        location: 'http://example.org/other',
        profile: 'http://www.w3.org/ns/entailment/Simple',
      },
    ]);
    expect(read.sentences.map((sentence) => sentence.element)).toEqual([
      'fact',
      'rule',
      'fact',
      'rule',
      'fact',
      'fact',
    ]);
    expect(read.sentences[1]).toMatchObject({
      quantifier: 'forall',
      variables: ['x', 'y'],
    });
    expect(read.sentences[2]).toMatchObject({ quantifier: 'exists', variables: ['z'] });
    const text = sliceCodePoints(
      XML,
      read.sentences[0]?.span.start as number,
      read.sentences[0]?.span.end as number,
    );
    expect(text.startsWith('<Frame>')).toBe(true);
    expect(text.endsWith('</Frame>')).toBe(true);
  });

  it('projects the same canonical tree as the presentation syntax', () => {
    const ps = readRif(PS);
    const xml = readRif(XML);
    const shape = (sentence: (typeof ps.sentences)[number]) => {
      const { span: _span, ordinal: _ordinal, ...rest } = sentence;
      return rest;
    };
    expect(xml.sentences.map(shape)).toEqual(ps.sentences.map(shape));
  });

  it('reads a bare formula root, list terms and a multiple-import directive', () => {
    const bare = readRif(
      `<And xmlns="${RIF}"><formula><Atom><op><Const type="${RIF}iri">http://e/p</Const></op>` +
        `<args><Const type="${XSD}integer">1</Const><List><items>` +
        `<Const type="${XSD}integer">2</Const></items></List></args>` +
        `</Atom></formula><formula><Equal><left><Const type="${XSD}integer">1</Const></left><right>` +
        `<Const type="${XSD}integer">1</Const></right></Equal></formula></And>`,
    );
    expect(bare.failure).toBeUndefined();
    expect(bare.failures).toEqual([]);
    expect(bare.sentences[0]?.formula).toEqual({
      k: 'and',
      p: [
        {
          k: 'atom',
          op: { t: 'c', v: 'http://e/p', ...IR },
          a: [
            { t: 'c', v: '1', d: `${XSD}integer` },
            { t: 'l', i: [{ t: 'c', v: '2', d: `${XSD}integer` }] },
          ],
        },
        {
          k: 'eq',
          l: { t: 'c', v: '1', d: `${XSD}integer` },
          r: { t: 'c', v: '1', d: `${XSD}integer` },
        },
      ],
    });
    expect(bare.sentences[0]).toMatchObject({ element: 'fact', quantifier: 'none' });

    const multi = readRif(
      `<Document xmlns="${RIF}"><directive><Import><location>a</location></Import>` +
        `<Import><location>b</location><profile>p</profile></Import></directive>` +
        `<payload><Group><sentence><Or><formula><Atom><op><Const type="${RIF}iri">u</Const></op></Atom></formula>` +
        `<formula><Atom><op><Const type="${RIF}iri">v</Const></op><args/></Atom></formula></Or></sentence>` +
        `</Group></payload></Document>`,
    );
    expect(multi.imports).toEqual([{ location: 'a' }, { location: 'b', profile: 'p' }]);
    expect(multi.sentences[0]?.formula).toMatchObject({ k: 'or' });
    expect(multi.directiveSpan).toBeDefined();
  });

  it('reads a sentence-less document, a non-RIF payload and nested quantifiers', () => {
    const directivesOnly = readRif(
      `<Document xmlns="${RIF}"><directive><Import><location>x</location></Import></directive></Document>`,
    );
    expect(directivesOnly.failure).toBeUndefined();
    expect(directivesOnly.sentences).toEqual([]);
    expect(directivesOnly.empty).toBe(false);

    const emptyDocument = readRif(`<Document xmlns="${RIF}"/>`);
    expect(emptyDocument.failure).toBeUndefined();
    expect(emptyDocument).toMatchObject({ empty: true, sentences: [] });

    const payloadless = readRif(`<Document xmlns="${RIF}"><payload><Other/></payload></Document>`);
    expect(payloadless.failure).toBeUndefined();
    expect(payloadless.sentences).toEqual([]);

    const nested = readRif(
      `<Document xmlns="${RIF}"><payload><Group><sentence><Forall>` +
        `<meta><Frame><object><Const type="${RIF}local">r</Const></object>` +
        `<slot><Const type="${RIF}iri">s</Const><Const type="${XSD}string">t</Const></slot>` +
        `</Frame></meta><declare><Var>x</Var></declare><formula><Exists><declare><Var>y</Var></declare>` +
        `<formula><Forall><declare><Var>z</Var></declare><formula><Frame><object><Var>x</Var></object>` +
        `<slot><Var>y</Var><Var>z</Var></slot></Frame></formula></Forall></formula></Exists>` +
        `</formula></Forall></sentence></Group></payload></Document>`,
    );
    expect(nested.failure).toBeUndefined();
    expect(nested.sentences[0]).toMatchObject({
      element: 'fact',
      quantifier: 'forall',
      variables: ['x'],
    });
    expect(nested.sentences[0]?.formula).toMatchObject({
      k: 'exists',
      v: ['y'],
      f: { k: 'forall', v: ['z'] },
    });
  });

  it('names malformed XML and unsupported RIF elements', () => {
    const cases: [string, string][] = [
      ['<Document xmlns="' + RIF + '"><payload>', 'unclosed <payload>'],
      [
        '<Document xmlns="' + RIF + '"><payload><Group><sentence/></Group></payload></Document>',
        '<sentence> needs a formula',
      ],
      [
        '<Document xmlns="' +
          RIF +
          '"><payload><Group><sentence><Bogus/></sentence></Group></payload></Document>',
        'unsupported RIF formula element <Bogus>',
      ],
      [
        `<Document xmlns="${RIF}"><payload><Group><sentence><Atom><op><Const>x</Const></op></Atom></sentence></Group></payload></Document>`,
        '<Const> needs a type attribute',
      ],
      [
        `<Document xmlns="${RIF}"><payload><Group><sentence><Frame><object><Var>x</Var></object><slot><Const type="${RIF}iri">p</Const></slot></Frame></sentence></Group></payload></Document>`,
        '<slot> needs a key and a value',
      ],
      [
        `<Document xmlns="${RIF}"><payload><Group><sentence><Atom><op><Const type="${RIF}iri">p</Const></op><args><Bogus/></args></Atom></sentence></Group></payload></Document>`,
        'unsupported RIF term element <Bogus>',
      ],
      [
        `<Document xmlns="${RIF}"><directive><Import><profile>p</profile></Import></directive></Document>`,
        '<Import> needs a <location>',
      ],
      [
        `<Document xmlns="${RIF}"><payload><Group><sentence><Implies><if><Atom><op><Const type="${RIF}iri">p</Const></op></Atom></if><then></then></Implies></sentence></Group></payload></Document>`,
        '<then> of <Implies> needs a child',
      ],
      [
        `<Document xmlns="${RIF}"><payload><Group><sentence><Atom><op><Const type="${RIF}iri">p</Const></op></Atom></sentence></Group></Document>`,
        'closing </Document> does not match an open element',
      ],
      [
        `<Document xmlns="${RIF}"><payload><Group><sentence><Atom><op><Const type="${RIF}iri">p</Const></op></Atom></sentence></Group></payload>`,
        'unclosed <Document>',
      ],
    ];
    for (const [text, message] of cases) {
      expect(readRif(text).failure, text).toContain(message);
    }
    const missing = readRif(
      `<Document xmlns="${RIF}"><payload><Group><sentence><Equal><left><Var>x</Var></left></Equal></sentence></Group></payload></Document>`,
    );
    expect(missing.failure).toBe('<Equal> needs a <right> child');
    const frame = readRif(
      `<Document xmlns="${RIF}"><payload><Group><sentence><Frame><slot><Var>x</Var><Var>y</Var></slot></Frame></sentence></Group></payload></Document>`,
    );
    expect(frame.failure).toBe('<Frame> needs a <object> child');
    const member = readRif(
      `<Document xmlns="${RIF}"><payload><Group><sentence><Member><instance><Var>x</Var></instance></Member></sentence></Group></payload></Document>`,
    );
    expect(member.failure).toBe('<Member> needs a <class> child');
    const op = readRif(
      `<Document xmlns="${RIF}"><payload><Group><sentence><Atom><op/></Atom></sentence></Group></payload></Document>`,
    );
    expect(op.failure).toBe('<op> of <Atom> needs a child');
  });

  it('reads a bare Implies root, skips unknown children and nests an implication in a body', () => {
    const bareRule = readRif(
      `<Implies xmlns="${RIF}"><then><Atom><op><Const type="${RIF}iri">http://e/q</Const></op>` +
        `</Atom></then><if><Atom><op><Const type="${RIF}iri">http://e/p</Const></op></Atom></if></Implies>`,
    );
    expect(bareRule.failure).toBeUndefined();
    expect(bareRule.sentences[0]).toMatchObject({
      element: 'rule',
      quantifier: 'none',
      variables: [],
    });

    const skipped = readRif(
      `<Document xmlns="${RIF}"><meta/><directive><Other/></directive><payload>` +
        `<Group><Other/><sentence><Atom><op><Const type="${RIF}iri">http://e/p</Const></op>` +
        `</Atom></sentence></Group></payload></Document>`,
    );
    expect(skipped.failure).toBeUndefined();
    expect(skipped.sentences).toHaveLength(1);

    const nested = readRif(
      `<Document xmlns="${RIF}"><payload><Group><sentence><Forall>` +
        `<declare><Var>x</Var></declare><formula><Implies>` +
        `<then><Atom><op><Const type="${RIF}iri">http://e/ok</Const></op><args><Var>x</Var></args></Atom></then>` +
        `<if><And><formula><Atom><op><Const type="${RIF}iri">http://e/p</Const></op><args><Var>x</Var></args></Atom></formula>` +
        `<formula><Implies><then><Atom><op><Const type="${RIF}iri">http://e/r</Const></op>` +
        `<args><Var>x</Var></args></Atom></then><if><Atom><op><Const type="${RIF}iri">http://e/q</Const></op>` +
        `<args><Var>x</Var></args></Atom></if></Implies></formula></And></if></Implies></formula>` +
        `</Forall></sentence></Group></payload></Document>`,
    );
    expect(nested.failure).toBeUndefined();
    expect(nested.failures).toEqual([]);
    expect(nested.sentences[0]).toMatchObject({ element: 'rule', quantifier: 'forall' });
    expect(nested.sentences[0]?.body).toMatchObject({
      k: 'and',
      p: [{ k: 'atom' }, { k: 'implies', h: { k: 'atom' }, b: { k: 'atom' } }],
    });

    const emptyWrapper = readRif(`<And xmlns="${RIF}"><formula/></And>`);
    expect(emptyWrapper.failure).toBe('<formula> needs a formula child');
  });

  it('reads single-quoted entities, prefixed children, multiple directives and Exists rules', () => {
    const single = readRif(
      `<?xml version="1.0"?>\n<!DOCTYPE Document [<!ENTITY rif '${RIF}'>]>\n` +
        `<Document xmlns="&rif;"><payload><Group><sentence><Atom><op>` +
        `<Const type="&rif;iri">http://e/p</Const></op></Atom></sentence></Group></payload></Document>`,
    );
    expect(single.failure).toBeUndefined();
    expect(single.sentences).toHaveLength(1);

    const prefixed = readRif(
      `<Document xmlns="${RIF}" xmlns:r="${RIF}"><r:payload><r:Group><r:sentence>` +
        `<r:Atom><r:op><r:Const type="${RIF}iri">http://e/p</r:Const></r:op>` +
        `<r:args><r:Const type="${XSD}string">a<X/>b</r:Const></r:args></r:Atom>` +
        `</r:sentence></r:Group></r:payload></Document>`,
    );
    expect(prefixed.failure).toBeUndefined();
    expect(prefixed.sentences[0]?.formula).toEqual({
      k: 'atom',
      op: { t: 'c', v: 'http://e/p', ...IR },
      a: [{ t: 'c', v: 'ab', d: `${XSD}string` }],
    });

    const directives = readRif(
      `<Document xmlns="${RIF}"><directive><Import><location>a</location></Import></directive>` +
        `<directive><Import><location>b</location></Import></directive><payload><Group><sentence>` +
        `<Forall><declare/><formula><Exists><declare/><formula><Atom><op>` +
        `<Const type="${RIF}iri">http://e/p</Const></op></Atom></formula></Exists></formula>` +
        `</Forall></sentence></Group></payload></Document>`,
    );
    expect(directives.failure).toBeUndefined();
    expect(directives.imports).toEqual([{ location: 'a' }, { location: 'b' }]);
    expect(directives.sentences[0]).toMatchObject({ quantifier: 'forall', variables: [] });
    expect(directives.sentences[0]?.formula).toMatchObject({ k: 'exists', v: [] });

    const existsRule = readRif(
      `<Document xmlns="${RIF}"><payload><Group><sentence><Exists><declare><Var>x</Var></declare>` +
        `<formula><Implies><then><Atom><op><Const type="${RIF}iri">http://e/ok</Const></op>` +
        `</Atom></then><if><Atom><op><Const type="${RIF}iri">http://e/p</Const></op>` +
        `<args><Var>x</Var></args></Atom></if></Implies></formula></Exists></sentence>` +
        `</Group></payload></Document>`,
    );
    expect(existsRule.failure).toBeUndefined();
    expect(existsRule.failures).toEqual([]);
    expect(existsRule.sentences[0]).toMatchObject({ element: 'rule', quantifier: 'exists' });

    const astral =
      `<Document xmlns="${RIF}"><payload><Group><sentence><Atom><op>` +
      `<Const type="${RIF}iri">http://e/p</Const></op><args>` +
      `<Const type="${XSD}string">a😀b</Const></args></Atom></sentence></Group></payload></Document>`;
    const astralRead = readRif(astral);
    expect(astralRead.failure).toBeUndefined();
    const sentence = astralRead.sentences[0];
    expect(sentence).toBeDefined();
    if (sentence !== undefined) {
      const text = Array.from(astral).slice(sentence.span.start, sentence.span.end).join('');
      expect(text.startsWith('<Atom>')).toBe(true);
      expect(text.endsWith('</Atom>')).toBe(true);
    }
  });

  it('refuses free variables and unsafe rules the same way in XML', () => {
    const unsafe = readRif(
      `<Document xmlns="${RIF}"><payload><Group><sentence><Forall>` +
        `<declare><Var>x</Var></declare><declare><Var>y</Var></declare><formula><Implies>` +
        `<then><Atom><op><Const type="${RIF}iri">ok</Const></op><args><Var>x</Var></args></Atom></then>` +
        `<if><Atom><op><Const type="${RIF}iri">p</Const></op><args><Var>y</Var></args></Atom></if>` +
        `</Implies></formula></Forall></sentence></Group></payload></Document>`,
    );
    expect(unsafe.failures).toEqual([
      'rule 1 is not safe: variable ?x occurs in the conclusion but is not bound in the condition',
    ]);
  });
});

describe('rif syntax probes', () => {
  it('recognises the opening forms of both concrete syntaxes', () => {
    expect(startsRifXml('<?xml version="1.0"?><a/>')).toBe(true);
    expect(startsRifXml('<!DOCTYPE x><x/>')).toBe(true);
    expect(startsRifXml('  <Document xmlns="&rif;">')).toBe(true);
    expect(startsRifXml('Document(Group())')).toBe(false);
    expect(startsRifXml('   ')).toBe(false);
    expect(startsRifPresentation('Document(Group())')).toBe(true);
    expect(startsRifPresentation('  (* c *) Document (Group())')).toBe(true);
    expect(startsRifPresentation('(* open')).toBe(false);
    expect(startsRifPresentation('Group()')).toBe(false);
    expect(startsRifPresentation('')).toBe(false);
  });
});

describe('rif detector', () => {
  it('accepts hints, extensions and content and refuses empty or unrelated text', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'RIF' })).toMatchObject({
      ok: true,
      formatId: 'rif',
      confidence: 0.97,
    });
    for (const fileName of ['rules.RIFPS', 'rules.rifxml', 'rules.rif']) {
      expect(detector.probe(bytesOf('x'), { fileName })).toMatchObject({
        ok: true,
        formatId: 'rif',
        confidence: 0.97,
      });
    }
    expect(detector.probe(bytesOf(PS), {})).toMatchObject({ ok: true, confidence: 0.96 });
    expect(detector.probe(bytesOf(XML), {})).toMatchObject({ ok: true, confidence: 0.96 });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });

  it('needs a Document opening or a RIF root element bound to the RIF namespace', () => {
    expect(detector.probe(bytesOf('(* comment *) Document(Group())'), {})).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('Group()'), {})).toMatchObject({ ok: false });
    expect(
      detector.probe(bytesOf('<Document xmlns="http://www.w3.org/2009/10/rif-test#"/>'), {}),
    ).toMatchObject({ ok: false });
    expect(
      detector.probe(
        bytesOf(
          '<PositiveEntailmentTest xmlns="http://www.w3.org/2009/10/rif-test#">' +
            '<Presentation><![CDATA[Prefix(rif <http://www.w3.org/2007/rif#>)\nDocument(Group())]]>' +
            '</Presentation></PositiveEntailmentTest>',
        ),
        {},
      ),
    ).toMatchObject({ ok: false });
    expect(
      detector.probe(bytesOf('<Document xmlns="urn:example:other"><x/></Document>'), {}),
    ).toMatchObject({ ok: false });
    expect(
      detector.probe(
        bytesOf(`<Atom xmlns="${RIF}"><op><Const type="${RIF}iri">u</Const></op></Atom>`),
        {},
      ),
    ).toMatchObject({ ok: true, confidence: 0.96 });
    expect(
      detector.probe(bytesOf('<!-- <Document xmlns="' + RIF + '"> --><a/>'), {}),
    ).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('<?xml'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('<?xml version="1.0"?>text'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('<?xml version="1.0"?><Document'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf('<!DOCTYPE x'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('<!DOCTYPE x><!-- open'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('<Document/>'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf(`<Foo xmlns="${RIF}"/>`), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf(`<Document xmlns='${RIF}'/>`), {})).toMatchObject({
      ok: true,
      confidence: 0.96,
    });
    expect(
      detector.probe(
        bytesOf(`<!DOCTYPE x><!-- c --><Document xmlns="&rif;"><payload/></Document>`),
        {},
      ),
    ).toMatchObject({ ok: true, confidence: 0.96 });
    expect(
      detector.probe(
        bytesOf(`<!DOCTYPE Document [<!ENTITY rif "${RIF}">]><Document xmlns="&rif;"/>`),
        {},
      ),
    ).toMatchObject({ ok: true, confidence: 0.96 });
  });
});

describe('rif decoder', () => {
  const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

  it('writes a directives chunk and one chunk per sentence with anchored text and labels', () => {
    const outcome = decode(PS);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'directives',
      'sentence-1',
      'sentence-2',
      'sentence-3',
      'sentence-4',
      'sentence-5',
      'sentence-6',
    ]);
    const first = outcome.chunks[0];
    expect(first?.kind).toBe('symbol');
    expect(first?.text).toBe(
      sliceCodePoints(PS, first?.span.start as number, first?.span.end as number),
    );
    expect(first?.labels).toEqual({
      rifElement: 'directives',
      rifSyntax: 'presentation',
      rifPrefixes: JSON.stringify([
        { name: 'ex', iri: 'http://example.org/#' },
        { name: 'xsd', iri: XSD },
      ]),
      rifBase: 'http://example.org/doc/',
      rifImports: JSON.stringify([
        {
          location: 'http://example.org/other',
          profile: 'http://www.w3.org/ns/entailment/Simple',
        },
      ]),
    });
    const rule = outcome.chunks[2];
    expect(rule?.labels).toMatchObject({
      rifElement: 'rule',
      rifIndex: '2',
      rifQuantifier: 'forall',
      rifVariables: 'x y',
      rifSyntax: 'presentation',
    });
    expect(JSON.parse(rule?.labels?.['rifHead'] as string)).toEqual(readRif(PS).sentences[1]?.head);
    expect(JSON.parse(rule?.labels?.['rifBody'] as string)).toEqual(readRif(PS).sentences[1]?.body);
    expect(rule?.labels?.['rifFormula']).toBeUndefined();
    const fact = outcome.chunks[1];
    expect(fact?.labels?.['rifQuantifier']).toBe('none');
    expect(fact?.labels?.['rifVariables']).toBeUndefined();
    expect(fact?.labels?.['rifHead']).toBeUndefined();
    expect(JSON.parse(fact?.labels?.['rifFormula'] as string)).toEqual(
      readRif(PS).sentences[0]?.formula,
    );
    let previous = 0;
    for (const chunk of outcome.chunks) {
      expect(chunk.kind).toBe('symbol');
      expect(chunk.span.start).toBeGreaterThanOrEqual(previous);
      previous = chunk.span.end;
      expect(chunk.text).toBe(sliceCodePoints(PS, chunk.span.start, chunk.span.end));
    }
  });

  it('decodes XML documents with the same labels and a directive chunk only when directives exist', () => {
    const outcome = decode(XML, 'http://example.org/rules.rif');
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.id).toBe('directives');
    expect(outcome.chunks[0]?.labels?.['rifSyntax']).toBe('xml');
    expect(outcome.chunks[0]?.labels?.['rifImports']).toBeDefined();
    expect(outcome.chunks[0]?.labels?.['rifBase']).toBeUndefined();
    expect(outcome.chunks).toHaveLength(7);
    expect(outcome.chunks[1]?.labels?.['rifElement']).toBe('fact');
    expect(outcome.chunks[2]?.labels?.['rifQuantifier']).toBe('forall');

    const bare = decode(`<Atom xmlns="${RIF}"><op><Const type="${RIF}iri">u</Const></op></Atom>`);
    expect(bare.refusals).toEqual([]);
    expect(bare.chunks.map((chunk) => chunk.id)).toEqual(['sentence-1']);
  });

  it('refuses empty input, sentence-free documents, safeness failures and malformed syntax', () => {
    expect(decode('   \n')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'rif source has no content' }],
    });
    expect(decode('Document(Group())')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'rif source declares no sentences' }],
    });
    expect(decode('Document()')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'rif source declares no sentences' }],
    });
    const directivesOnly = decode('Document(Import(<http://example.org/other>) Group())');
    expect(directivesOnly.chunks.map((chunk) => chunk.id)).toEqual(['directives']);
    expect(directivesOnly.refusals).toEqual([]);
    const unsafe = decode(
      'Document(Prefix(ex <http://e/#>) Group(Forall ?x ?y (ex:ok(?x) :- ex:p(?y)) ex:good("a")))',
    );
    expect(unsafe.chunks.map((chunk) => chunk.id)).toEqual(['directives', 'sentence-2']);
    expect(unsafe.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail:
          'rif: rule 1 is not safe: variable ?x occurs in the conclusion but is not bound in the condition',
      },
    ]);
    const malformed = decode('Document(Group(ex:p(');
    expect(malformed.chunks).toEqual([]);
    expect(malformed.refusals).toEqual([
      { reason: 'decode-failed', detail: 'rif: undeclared prefix "ex"' },
    ]);
    const xmlMalformed = decode(`<Document xmlns="${RIF}"><payload>`);
    expect(xmlMalformed.chunks).toEqual([]);
    expect(xmlMalformed.refusals).toEqual([
      { reason: 'decode-failed', detail: 'rif: unclosed <payload>' },
    ]);
  });
});

describe('rif registry', () => {
  it('registers the thirty-fifth format and is selected for .rifps, .rifxml and document content', async () => {
    const registry = createBuiltinRegistry();
    expect(registry.capabilities().find((row) => row.formatId === 'rif')).toEqual({
      formatId: 'rif',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.capabilities()).toHaveLength(42);
    const named = await ingest(
      { uri: 'rules.rifps', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(PS) },
    );
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(named.bundle.formatId).toBe('rif');
      expect(named.bundle.chunks).toHaveLength(7);
    }
    const sniffed = await ingest(
      { uri: 'upload.bin', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(PS) },
    );
    expect(sniffed.ok).toBe(true);
    if (sniffed.ok) expect(sniffed.bundle.formatId).toBe('rif');
    const markedUp = await ingest(
      { uri: 'page.html', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('<html><body><p>hello</p></body></html>') },
    );
    expect(markedUp.ok).toBe(true);
    if (markedUp.ok) expect(markedUp.bundle.formatId).toBe('html');
  });
});
