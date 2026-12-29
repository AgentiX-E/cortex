/**
 * The XTM reader and adapter: XTM 2.0 and 2.1 syntax, the data-model constraints that refuse a
 * document by name (identities, reifiers, variant scopes), href and base resolution, the chunk
 * contract (`topicmap` block, `topic-N` and `association-N` symbols ordered by span) and
 * detection by hint or content.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { xtmAdapter } from '../adapters/structured/xtm.js';
import { looksLikeXtm, readXtm, type XtmDocument, type XtmRef } from '../topicmaps/xtm.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const NS = 'http://www.topicmaps.org/xtm/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const BASE = 'https://example.org/map.xtm';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = BASE): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});

function entry() {
  if (xtmAdapter.detector === undefined || xtmAdapter.decoder === undefined) {
    throw new Error('xtm adapter fixture is incomplete');
  }
  return { detector: xtmAdapter.detector, decoder: xtmAdapter.decoder };
}

const { detector, decoder } = entry();
const ctx = { sourceHash: 'h', graph: 'g' };
const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

/** A document with the XTM namespace on its root and the given attributes (version included). */
function doc(inner: string, attrs = 'version="2.0"'): string {
  return `<topicMap xmlns="${NS}" ${attrs}>${inner}</topicMap>`;
}

function failureOf(text: string, base?: string): string {
  const read = readXtm(text, base);
  if (read.status !== 'failure') throw new Error('expected an XTM failure');
  return read.failure;
}

type DocumentRead = Extract<XtmDocument, { status: 'document' }>;

function documentOf(text: string, base?: string): DocumentRead {
  const read = readXtm(text, base);
  if (read.status !== 'document') {
    throw new Error(
      `expected an XTM document, got ${read.status === 'failure' ? read.failure : 'empty'}`,
    );
  }
  return read;
}

const ref = (kind: XtmRef['k'], value: string): XtmRef => ({ k: kind, v: value });

/* ------------------------------------------------------------------ detection probe */

describe('looksLikeXtm', () => {
  it('accepts the quoted XTM namespace with a topicMap element in either quote style', () => {
    expect(looksLikeXtm(`<topicMap xmlns="${NS}" version="2.1"/>`)).toBe(true);
    expect(looksLikeXtm(`<x:topicMap xmlns:x='${NS}' version="2.0"/>`)).toBe(true);
  });

  it('rejects the XTM 1.0 namespace, other namespaces and documents without a topicMap element', () => {
    expect(
      looksLikeXtm('<topicMap xmlns="http://www.topicmaps.org/xtm/1.0/" version="1.0"/>'),
    ).toBe(false);
    expect(looksLikeXtm(`<nope xmlns="${NS}"/>`)).toBe(false);
    expect(looksLikeXtm('<topicMap version="2.0"/>')).toBe(false);
    expect(looksLikeXtm('plain prose about topic maps')).toBe(false);
  });
});

/* ------------------------------------------------------------------ preconditions */

describe('readXtm preconditions and namespaces', () => {
  it('reads empty and blank input as empty', () => {
    expect(readXtm('')).toEqual({ status: 'empty' });
    expect(readXtm(' \n\t')).toEqual({ status: 'empty' });
  });

  it('wraps XML parse errors and refuses elements outside the XTM namespace', () => {
    expect(failureOf('<topicMap')).toMatch(/^xml: /);
    expect(failureOf('<foo/>')).toBe('element <foo> is not in the XTM namespace');
    expect(failureOf('<x:topicMap xmlns:x="urn:other" version="2.0"/>')).toBe(
      'element <x:topicMap> is not in the XTM namespace',
    );
    expect(failureOf('<x:topicMap version="2.0"/>')).toBe(
      'element <x:topicMap> is not in the XTM namespace',
    );
  });

  it('requires the topicMap root with a version attribute', () => {
    expect(failureOf(`<topic xmlns="${NS}" version="2.0"/>`)).toBe(
      'root element is <topic>, not <topicMap>',
    );
    expect(failureOf(`<topicMap xmlns="${NS}"/>`)).toBe('topicMap needs a version attribute');
    expect(failureOf(`<topicMap xmlns="${NS}" version="1.0"/>`)).toBe(
      'unsupported XTM version "1.0"',
    );
    expect(failureOf(doc('', 'version="2.0" extra="1"'))).toBe(
      'unsupported attribute "extra" on <topicMap>',
    );
  });

  it('reads prefixed XTM elements under several namespace declarations', () => {
    const read = documentOf(
      `<x:topicMap xmlns:x="${NS}" xmlns:y="urn:y" version="2.0"><x:topic id="t"/></x:topicMap>`,
    );
    expect(read.version).toBe('2.0');
    expect(read.topics.map((topic) => topic.id)).toEqual(['t']);
  });

  it('resolves hrefs and xml:base against an absolute document IRI and leaves them otherwise', () => {
    const based = documentOf(
      `<topicMap xmlns="${NS}" version="2.0" xml:base="sub/"><topic id="t"><itemIdentity href="i"/></topic></topicMap>`,
      'https://example.org/dir/map.xtm',
    );
    expect(based.topics[0]?.itemIdentities).toEqual(['https://example.org/dir/sub/i']);
    const relative = documentOf(
      `<topicMap xmlns="${NS}" version="2.1"><topic><itemIdentity href="i"/></topic></topicMap>`,
      'relative/map.xtm',
    );
    expect(relative.topics[0]?.itemIdentities).toEqual(['i']);
  });
});

/* ------------------------------------------------------------------ document-level constructs */

describe('readXtm document constructs', () => {
  it('reads the topic map item identifiers, merge maps and reifier attribute', () => {
    const read = documentOf(
      `<topicMap xmlns="${NS}" version="2.1" reifier="#map"><itemIdentity href="urn:tm"/><mergeMap href="urn:merge"/></topicMap>`,
    );
    expect(read.itemIdentities).toEqual(['urn:tm']);
    expect(read.mergeMaps).toEqual(['urn:merge']);
    expect(read.topics).toEqual([]);
    expect(read.associations).toEqual([]);
  });

  it('reads a reifier element on the topic map in XTM 2.1', () => {
    const read = documentOf(doc('<reifier><topicRef href="#r"/></reifier>', 'version="2.1"'));
    expect(read.version).toBe('2.1');
  });

  it('refuses document-level constructs in the wrong place or shape', () => {
    expect(failureOf(doc('<itemIdentity/>'))).toBe('<itemIdentity> needs an href attribute');
    expect(failureOf(doc('<mergeMap/>', 'version="2.1"'))).toBe(
      '<mergeMap> needs an href attribute',
    );
    expect(failureOf(doc('<topic id="t"/><mergeMap href="urn:m"/>', 'version="2.1"'))).toBe(
      'mergeMap must come before topics and associations',
    );
    expect(failureOf(doc('<nope/>', 'version="2.1"'))).toBe(
      'unsupported element <nope> in <topicMap>',
    );
  });

  it('refuses reifier attributes and elements that conflict', () => {
    expect(
      failureOf(doc('<reifier><topicRef href="#a"/></reifier>', 'version="2.1" reifier="#b"')),
    ).toBe('a construct carries both a reifier attribute and a reifier element');
    expect(
      failureOf(
        doc(
          '<reifier><topicRef href="#a"/></reifier><reifier><topicRef href="#b"/></reifier>',
          'version="2.1"',
        ),
      ),
    ).toBe('a construct carries more than one reifier element');
    expect(failureOf(doc('<reifier><topicRef href="#a"/></reifier>'))).toBe(
      'reifier element is an XTM 2.1 feature',
    );
    expect(failureOf(doc('<reifier/>', 'version="2.1"'))).toBe(
      'reifier needs exactly one topic reference, found 0',
    );
    expect(
      failureOf(
        doc('<reifier><topicRef href="#a"/><topicRef href="#b"/></reifier>', 'version="2.1"'),
      ),
    ).toBe('reifier needs exactly one topic reference, found 2');
    expect(failureOf(doc('<reifier href="#a"/>', 'version="2.1"'))).toBe(
      'unsupported attribute "href" on <reifier>',
    );
    expect(failureOf(doc('<reifier><foo href="#a"/></reifier>', 'version="2.1"'))).toBe(
      'unsupported topic reference <foo>',
    );
  });
});

/* ------------------------------------------------------------------ topics and identities */

describe('readXtm topics', () => {
  it('reads topic identities, instanceOf types, names, variants and occurrences', () => {
    const read = documentOf(
      `<topicMap xmlns="${NS}" version="2.1">
  <topic id="t1">
    <itemIdentity href="urn:iid"/>
    <subjectIdentifier href="urn:si"/>
    <subjectLocator href="urn:sl"/>
    <instanceOf><topicRef href="#type"/></instanceOf>
    <name>
      <type><topicRef href="#nt"/></type>
      <scope><topicRef href="#sc"/></scope>
      <value>Alpha</value>
      <variant><scope><topicRef href="#sc2"/></scope><resourceData>v1</resourceData></variant>
      <variant><scope><topicRef href="#sc2"/><topicRef href="#sc3"/></scope>
        <resourceRef href="urn:vr"/></variant>
      <variant><scope><topicRef href="#sc2"/></scope>
        <resourceData datatype="${XSD}anyURI">rel/path</resourceData></variant>
      <variant><scope><topicRef href="#sc2"/></scope>
        <resourceData datatype="urn:dtype">raw</resourceData></variant>
    </name>
    <occurrence>
      <type><topicRef href="#ot"/></type>
      <scope><topicRef href="#osc"/></scope>
      <resourceData datatype="${XSD}anyURI">rel/occ</resourceData>
    </occurrence>
    <occurrence><type><topicRef href="#ot"/></type><resourceRef href="urn:or"/></occurrence>
    <occurrence><type><topicRef href="#ot"/></type><resourceData>plain</resourceData></occurrence>
  </topic>
</topicMap>`,
      BASE,
    );
    expect(read.span).toEqual({ start: 0, end: expect.any(Number) });
    const topic = read.topics[0];
    if (topic === undefined) throw new Error('expected a topic');
    expect(topic.ordinal).toBe(1);
    expect(topic.id).toBe('t1');
    expect(topic.itemIdentities).toEqual(['urn:iid']);
    expect(topic.subjectIdentifiers).toEqual(['urn:si']);
    expect(topic.subjectLocators).toEqual(['urn:sl']);
    expect(topic.types).toEqual([ref('topic', `${BASE}#type`)]);
    expect(topic.names).toHaveLength(1);
    const name = topic.names[0];
    if (name === undefined) throw new Error('expected a name');
    expect(name.value).toBe('Alpha');
    expect(name.types).toEqual([ref('topic', `${BASE}#nt`)]);
    expect(name.scope).toEqual([ref('topic', `${BASE}#sc`)]);
    expect(name.variants).toEqual([
      { value: 'v1', datatype: `${XSD}string`, scope: [ref('topic', `${BASE}#sc2`)] },
      {
        value: 'urn:vr',
        datatype: `${XSD}anyURI`,
        scope: [ref('topic', `${BASE}#sc2`), ref('topic', `${BASE}#sc3`)],
      },
      {
        value: 'https://example.org/rel/path',
        datatype: `${XSD}anyURI`,
        scope: [ref('topic', `${BASE}#sc2`)],
      },
      { value: 'raw', datatype: 'urn:dtype', scope: [ref('topic', `${BASE}#sc2`)] },
    ]);
    expect(topic.occurrences).toEqual([
      {
        value: 'https://example.org/rel/occ',
        datatype: `${XSD}anyURI`,
        types: [ref('topic', `${BASE}#ot`)],
        scope: [ref('topic', `${BASE}#osc`)],
      },
      {
        value: 'urn:or',
        datatype: `${XSD}anyURI`,
        types: [ref('topic', `${BASE}#ot`)],
        scope: [],
      },
      {
        value: 'plain',
        datatype: `${XSD}string`,
        types: [ref('topic', `${BASE}#ot`)],
        scope: [],
      },
    ]);
  });

  it('accepts each XTM 2.1 topic identity on its own and refuses an identity-less topic', () => {
    for (const topic of [
      '<topic id="t"/>',
      '<topic><itemIdentity href="urn:i"/></topic>',
      '<topic><subjectIdentifier href="urn:s"/></topic>',
      '<topic><subjectLocator href="urn:l"/></topic>',
    ]) {
      const read = documentOf(`<topicMap xmlns="${NS}" version="2.1">${topic}</topicMap>`);
      expect(read.topics).toHaveLength(1);
    }
    expect(failureOf(`<topicMap xmlns="${NS}" version="2.1"><topic/></topicMap>`)).toBe(
      'topic has no identity',
    );
  });

  it('enforces the XTM 2.0 topic id and reference rules', () => {
    expect(failureOf(doc('<topic/>'))).toBe('topic needs an id attribute in XTM 2.0');
    expect(failureOf(doc('<topic id="2topic"/>'))).toBe('id "2topic" is not an XML ID');
    expect(
      failureOf(doc('<topic id="t"><instanceOf><topicRef href="other"/></instanceOf></topic>')),
    ).toBe('topicRef href "other" needs a fragment identifier in XTM 2.0');
    expect(
      failureOf(
        doc('<topic id="t"><instanceOf><subjectIdentifierRef href="#x"/></instanceOf></topic>'),
      ),
    ).toBe('subjectIdentifierRef is an XTM 2.1 feature');
    expect(
      failureOf(
        doc('<topic id="t"><instanceOf><subjectLocatorRef href="#x"/></instanceOf></topic>'),
      ),
    ).toBe('subjectLocatorRef is an XTM 2.1 feature');
  });

  it('reads subject identifier and subject locator references in XTM 2.1', () => {
    const read = documentOf(
      doc(
        '<topic id="t"><instanceOf><subjectIdentifierRef href="urn:si"/><subjectLocatorRef href="urn:sl"/></instanceOf></topic><association><type><topicRef href="#at"/></type><role><type><subjectIdentifierRef href="urn:rt"/></type><subjectLocatorRef href="urn:p"/></role></association>',
        'version="2.1"',
      ),
    );
    expect(read.topics[0]?.types).toEqual([ref('si', 'urn:si'), ref('sl', 'urn:sl')]);
    expect(read.associations[0]?.roles).toEqual([
      { types: [ref('si', 'urn:rt')], player: ref('sl', 'urn:p') },
    ]);
  });

  it('refuses malformed topics, references and nested name parts by name', () => {
    expect(failureOf(doc('<topic id="t" foo="1"/>'))).toBe(
      'unsupported attribute "foo" on <topic>',
    );
    expect(failureOf(doc('<topic id="t"><nope/></topic>'))).toBe(
      'unsupported element <nope> in <topic>',
    );
    expect(failureOf(doc('<topic id="t"><itemIdentity/></topic>'))).toBe(
      '<itemIdentity> needs an href attribute',
    );
    expect(failureOf(doc('<topic id="t"><subjectIdentifier/></topic>'))).toBe(
      '<subjectIdentifier> needs an href attribute',
    );
    expect(failureOf(doc('<topic id="t"><subjectLocator/></topic>'))).toBe(
      '<subjectLocator> needs an href attribute',
    );
    expect(
      failureOf(
        doc(
          '<topic id="t"><instanceOf><topicRef href="#a"/></instanceOf><instanceOf><topicRef href="#b"/></instanceOf></topic>',
        ),
      ),
    ).toBe('topic has more than one instanceOf');
    expect(failureOf(doc('<topic id="t"><instanceOf/></topic>'))).toBe(
      'instanceOf needs at least one topic reference, found 0',
    );
    expect(failureOf(doc('<topic id="t"><instanceOf><topicRef/></instanceOf></topic>'))).toBe(
      '<topicRef> needs an href attribute',
    );
    expect(
      failureOf(doc('<topic id="t"><instanceOf><topicRef href="#a" x="1"/></instanceOf></topic>')),
    ).toBe('unsupported attribute "x" on <topicRef>');
    expect(
      failureOf(
        doc('<topic id="t"><instanceOf foo="1"><topicRef href="#a"/></instanceOf></topic>'),
      ),
    ).toBe('unsupported attribute "foo" on <instanceOf>');
    expect(failureOf(doc('<topic id="t"><instanceOf><foo/></instanceOf></topic>'))).toBe(
      'unsupported topic reference <foo>',
    );
    expect(
      documentOf(
        doc(
          '<topic id="t"><instanceOf><topicRef href="#a"/><topicRef href="#b"/></instanceOf></topic>',
        ),
      ).topics[0]?.types,
    ).toEqual([ref('topic', '#a'), ref('topic', '#b')]);
    expect(failureOf(doc('<topic id="t"><name><type/><value>x</value></name></topic>'))).toBe(
      'type needs exactly one topic reference, found 0',
    );
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><type><topicRef href="#a"/></type><type><topicRef href="#b"/></type><value>x</value></name></topic>',
        ),
      ),
    ).toBe('name has more than one type');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><scope><topicRef href="#a"/></scope><scope><topicRef href="#b"/></scope><value>x</value></name></topic>',
        ),
      ),
    ).toBe('name has more than one scope');
    expect(failureOf(doc('<topic id="t"><name><scope/><value>x</value></name></topic>'))).toBe(
      'scope needs at least one topic reference, found 0',
    );
    expect(failureOf(doc('<topic id="t"><name/></topic>'))).toBe(
      'name needs exactly one value element, found 0',
    );
    expect(
      failureOf(doc('<topic id="t"><name><value>a</value><value>b</value></name></topic>')),
    ).toBe('name needs exactly one value element, found 2');
    expect(failureOf(doc('<topic id="t"><name><value>a<b/></value></name></topic>'))).toBe(
      'value must contain text only',
    );
    expect(failureOf(doc('<topic id="t"><name><value foo="x">a</value></name></topic>'))).toBe(
      'unsupported attribute "foo" on <value>',
    );
    expect(failureOf(doc('<topic id="t"><name><nope/></name></topic>'))).toBe(
      'unsupported element <nope> in <name>',
    );
    expect(failureOf(doc('<topic id="t"><name foo="1"/></topic>'))).toBe(
      'unsupported attribute "foo" on <name>',
    );
  });

  it('refuses malformed variants and occurrence resources by name', () => {
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant><resourceData>v</resourceData></variant></name></topic>',
        ),
      ),
    ).toBe('variant needs exactly one scope element, found 0');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant><scope><topicRef href="#a"/></scope><scope><topicRef href="#b"/></scope><resourceData>v</resourceData></variant></name></topic>',
        ),
      ),
    ).toBe('variant needs exactly one scope element, found 2');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant><scope><topicRef href="#a"/></scope></variant></name></topic>',
        ),
      ),
    ).toBe('variant needs exactly one resourceData or resourceRef, found 0');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant><scope><topicRef href="#a"/></scope><resourceData>v</resourceData><resourceRef href="urn:r"/></variant></name></topic>',
        ),
      ),
    ).toBe('variant needs exactly one resourceData or resourceRef, found 2');
    expect(
      failureOf(
        doc(
          `<topic id="t"><name><value>x</value><variant><scope><topicRef href="#a"/></scope><resourceData datatype="${XSD}anyType">v</resourceData></variant></name></topic>`,
        ),
      ),
    ).toBe('resourceData with datatype xsd:anyType is not supported');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant><scope><topicRef href="#a"/></scope><resourceData><b/></resourceData></variant></name></topic>',
        ),
      ),
    ).toBe('resourceData must contain text only');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant><scope><topicRef href="#a"/></scope><resourceData foo="1">v</resourceData></variant></name></topic>',
        ),
      ),
    ).toBe('unsupported attribute "foo" on <resourceData>');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant><scope><topicRef href="#a"/></scope><resourceRef/></variant></name></topic>',
        ),
      ),
    ).toBe('<resourceRef> needs an href attribute');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant foo="1"><scope><topicRef href="#a"/></scope><resourceData>v</resourceData></variant></name></topic>',
        ),
      ),
    ).toBe('unsupported attribute "foo" on <variant>');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><value>x</value><variant><scope><topicRef href="#a"/></scope><nope/></variant></name></topic>',
        ),
      ),
    ).toBe('unsupported element <nope> in <variant>');
    expect(
      failureOf(
        doc('<topic id="t"><occurrence><resourceData>x</resourceData></occurrence></topic>'),
      ),
    ).toBe('occurrence needs exactly one type element, found 0');
    expect(
      failureOf(
        doc(
          '<topic id="t"><occurrence><type><topicRef href="#a"/></type><type><topicRef href="#b"/></type><resourceData>x</resourceData></occurrence></topic>',
        ),
      ),
    ).toBe('occurrence needs exactly one type element, found 2');
    expect(
      failureOf(
        doc(
          '<topic id="t"><occurrence><type><topicRef href="#a"/></type><resourceRef href="urn:a"/><resourceData>x</resourceData></occurrence></topic>',
        ),
      ),
    ).toBe('occurrence needs exactly one resourceData or resourceRef, found 2');
    expect(
      failureOf(
        doc(
          '<topic id="t"><occurrence foo="1"><type><topicRef href="#a"/></type><resourceData>x</resourceData></occurrence></topic>',
        ),
      ),
    ).toBe('unsupported attribute "foo" on <occurrence>');
    expect(failureOf(doc('<topic id="t"><occurrence><nope/></occurrence></topic>'))).toBe(
      'unsupported element <nope> in <occurrence>',
    );
    expect(
      failureOf(
        doc(
          '<topic id="t"><occurrence><scope><topicRef href="#a"/></scope><scope><topicRef href="#b"/></scope><type><topicRef href="#c"/></type><resourceData>x</resourceData></occurrence></topic>',
        ),
      ),
    ).toBe('occurrence has more than one scope');
  });
});

/* ------------------------------------------------------------------ associations */

describe('readXtm associations', () => {
  it('reads typed roles with topic, subject identifier and subject locator players', () => {
    const read = documentOf(
      doc(
        `<topic id="t"/>
        <association>
          <type><topicRef href="#at"/></type>
          <scope><topicRef href="#asc"/></scope>
          <role><type><topicRef href="#rt"/></type><topicRef href="#t"/></role>
          <role><type><subjectIdentifierRef href="urn:rt"/></type><subjectLocatorRef href="urn:p"/></role>
        </association>`,
        'version="2.1"',
      ),
    );
    const association = read.associations[0];
    if (association === undefined) throw new Error('expected an association');
    expect(association.ordinal).toBe(1);
    expect(association.types).toEqual([ref('topic', '#at')]);
    expect(association.scope).toEqual([ref('topic', '#asc')]);
    expect(association.roles).toEqual([
      { types: [ref('topic', '#rt')], player: ref('topic', '#t') },
      { types: [ref('si', 'urn:rt')], player: ref('sl', 'urn:p') },
    ]);
  });

  it('refuses malformed associations and roles by name', () => {
    const role = '<role><type><topicRef href="#r"/></type><topicRef href="#p"/></role>';
    expect(failureOf(doc('<association/>'))).toBe(
      'association needs exactly one type element, found 0',
    );
    expect(
      failureOf(
        doc(
          `<association><type><topicRef href="#a"/></type><type><topicRef href="#b"/></type>${role}</association>`,
        ),
      ),
    ).toBe('association needs exactly one type element, found 2');
    expect(failureOf(doc('<association><type><topicRef href="#a"/></type></association>'))).toBe(
      'association needs at least one role',
    );
    expect(
      failureOf(
        doc(`<association foo="1"><type><topicRef href="#a"/></type>${role}</association>`),
      ),
    ).toBe('unsupported attribute "foo" on <association>');
    expect(failureOf(doc('<association><nope/></association>'))).toBe(
      'unsupported element <nope> in <association>',
    );
    expect(
      failureOf(
        doc(
          `<association><scope><topicRef href="#a"/></scope><scope><topicRef href="#b"/></scope><type><topicRef href="#c"/></type>${role}</association>`,
        ),
      ),
    ).toBe('association has more than one scope');
    expect(
      failureOf(
        doc(
          `<association><type><topicRef href="#a"/></type><role><topicRef href="#p"/></role></association>`,
        ),
      ),
    ).toBe('role needs exactly one type element, found 0');
    expect(
      failureOf(
        doc(
          '<association><type><topicRef href="#a"/></type><role><type><topicRef href="#r"/></type><type><topicRef href="#s"/></type><topicRef href="#p"/></role></association>',
        ),
      ),
    ).toBe('role needs exactly one type element, found 2');
    expect(
      failureOf(
        doc(
          '<association><type><topicRef href="#a"/></type><role><type><topicRef href="#r"/></type></role></association>',
        ),
      ),
    ).toBe('role needs exactly one topic reference, found 0');
    expect(
      failureOf(
        doc(
          '<association><type><topicRef href="#a"/></type><role><type><topicRef href="#r"/></type><topicRef href="#p"/><topicRef href="#q"/></role></association>',
        ),
      ),
    ).toBe('role needs exactly one topic reference, found 2');
    expect(
      failureOf(
        doc(
          `<association><type><topicRef href="#a"/></type><role foo="1"><type><topicRef href="#r"/></type><topicRef href="#p"/></role></association>`,
        ),
      ),
    ).toBe('unsupported attribute "foo" on <role>');
    expect(
      failureOf(
        doc(`<association><type><topicRef href="#a"/></type><role><nope/></role></association>`),
      ),
    ).toBe('unsupported element <nope> in <role>');
  });
});

/* ------------------------------------------------------------------ data model constraints */

describe('readXtm data model constraints', () => {
  it('refuses item identifiers shared by constructs of different kinds and merges equal kinds', () => {
    expect(
      failureOf(
        doc(
          '<itemIdentity href="urn:same"/><topic id="t"><itemIdentity href="urn:same"/></topic>',
          'version="2.1"',
        ),
      ),
    ).toBe('item identifier "urn:same" is shared by a topic map and a topic');
    expect(
      failureOf(
        doc(
          '<topic id="t"><occurrence><type><topicRef href="#ot"/></type><itemIdentity href="#t"/><resourceData>x</resourceData></occurrence></topic>',
          'version="2.1"',
        ),
      ),
    ).toBe('item identifier "#t" is shared by a topic and an occurrence');
    const shared = documentOf(
      doc(
        '<topic id="a"><itemIdentity href="urn:shared"/></topic><topic id="b"><itemIdentity href="urn:shared"/></topic>',
        'version="2.1"',
      ),
    );
    expect(shared.topics).toHaveLength(2);
    const sameId = documentOf(doc('<topic id="same"/><topic id="same"/>', 'version="2.1"'));
    expect(sameId.topics).toHaveLength(2);
  });

  it('closes topic identity over repeated and shared locators', () => {
    const read = documentOf(
      doc(
        `<topic id="a"><subjectIdentifier href="urn:same"/><subjectIdentifier href="urn:same"/></topic>
        <topic id="b"><subjectIdentifier href="urn:same"/><subjectLocator href="urn:sl"/></topic>
        <topic id="c"><subjectLocator href="urn:sl"/></topic>`,
        'version="2.1"',
      ),
    );
    expect(read.topics).toHaveLength(3);
  });

  it('requires a variant scope to add a topic beyond its name scope', () => {
    expect(
      failureOf(
        doc(
          '<topic id="t"><name><scope><topicRef href="#s"/></scope><value>x</value><variant><scope><topicRef href="#s"/></scope><resourceData>v</resourceData></variant></name></topic>',
          'version="2.1"',
        ),
      ),
    ).toBe('variant scope must be a strict superset of its name scope');
    const read = documentOf(
      doc(
        '<topic id="t"><name><scope><topicRef href="#s1"/><topicRef href="#s2"/></scope><value>x</value><variant><scope><topicRef href="#s1"/><topicRef href="#s3"/></scope><resourceData>v</resourceData></variant></name></topic>',
        'version="2.1"',
      ),
    );
    expect(read.topics[0]?.names[0]?.variants[0]?.scope).toEqual([
      ref('topic', '#s1'),
      ref('topic', '#s3'),
    ]);
  });

  it('lets one reifying topic reify one construct of every kind', () => {
    const read = documentOf(
      doc(
        `<topic id="t">
          <name reifier="#r-name"><value>Alpha</value>
            <variant reifier="#r-variant"><scope><topicRef href="#vs"/></scope><resourceData>v</resourceData></variant>
          </name>
          <occurrence reifier="#r-occ"><type><topicRef href="#ot"/></type><resourceData>x</resourceData></occurrence>
        </topic>
        <association reifier="#r-assoc">
          <type><topicRef href="#at"/></type>
          <role reifier="#r-role"><type><topicRef href="#rt"/></type><topicRef href="#t"/></role>
        </association>`,
        'version="2.1" reifier="#r-map"',
      ),
    );
    expect(read.topics).toHaveLength(1);
    expect(read.associations).toHaveLength(1);
  });

  it('resolves reifier references to topics by identifier, subject identifier, locator and attr', () => {
    const byId = documentOf(
      doc(
        '<topic id="t"><occurrence><type><topicRef href="#ot"/></type><resourceData>x</resourceData></occurrence></topic>',
        'version="2.1" reifier="#t"',
      ),
    );
    expect(byId.topics).toHaveLength(1);
    const inside = documentOf(
      doc(
        `<topic id="t">
          <occurrence><type><topicRef href="#ot"/></type><reifier><topicRef href="#t"/></reifier><resourceData>x</resourceData></occurrence>
        </topic>`,
        'version="2.1"',
      ),
    );
    expect(inside.topics).toHaveLength(1);
    const ids = documentOf(
      doc(
        `<topic id="a"><subjectIdentifier href="urn:si"/>
          <name><value>x</value><reifier><subjectIdentifierRef href="urn:si"/></reifier></name>
        </topic>
        <topic id="b"><subjectLocator href="urn:sl"/>
          <occurrence><type><topicRef href="#ot"/></type><reifier><subjectLocatorRef href="urn:sl"/></reifier><resourceData>y</resourceData></occurrence>
        </topic>
        <topic id="c">
          <name><value>z</value><reifier><topicRef href="#c"/></reifier></name>
        </topic>
        <topic id="d">
          <occurrence><type><topicRef href="#ot"/></type><reifier><subjectIdentifierRef href="urn:unknown"/></reifier><resourceData>w</resourceData></occurrence>
        </topic>
        <topic id="e">
          <occurrence><type><topicRef href="#ot"/></type><reifier><subjectLocatorRef href="urn:unknown-sl"/></reifier><resourceData>q</resourceData></occurrence>
        </topic>`,
        'version="2.1"',
      ),
    );
    expect(ids.topics).toHaveLength(5);
  });

  it('refuses one reifying topic on two different constructs and allows duplicate equal ones', () => {
    expect(
      failureOf(
        doc(
          '<topic id="t"><occurrence reifier="#r"><type><topicRef href="#ot"/></type><resourceData>x</resourceData></occurrence></topic>',
          'version="2.1" reifier="#r"',
        ),
      ),
    ).toBe('reifier "#r" reifies more than one construct');
    expect(
      failureOf(
        doc(
          '<topic id="t"><name reifier="#n"><value>x</value><variant reifier="#n"><scope><topicRef href="#s"/></scope><resourceData>v</resourceData></variant></name></topic>',
          'version="2.1"',
        ),
      ),
    ).toBe('reifier "#n" reifies more than one construct');
    expect(
      failureOf(
        doc(
          `<topic id="t"/>
          <association><type><topicRef href="#a"/></type><role reifier="#rr"><type><topicRef href="#rt"/></type><topicRef href="#t"/></role></association>
          <association><type><topicRef href="#b"/></type><role reifier="#rr"><type><topicRef href="#rt"/></type><topicRef href="#t"/></role></association>`,
          'version="2.1"',
        ),
      ),
    ).toBe('reifier "#rr" reifies more than one construct');
    const duplicate = documentOf(
      doc(
        `<topic id="t"/>
        <association><type><topicRef href="#a"/></type><role reifier="#rr"><type><topicRef href="#rt"/></type><topicRef href="#t"/></role></association>
        <association><type><topicRef href="#a"/></type><role reifier="#rr"><type><topicRef href="#rt"/></type><topicRef href="#t"/></role></association>`,
        'version="2.1"',
      ),
    );
    expect(duplicate.associations).toHaveLength(2);
  });

  it('folds duplicate roles within an association when comparing statements', () => {
    const read = documentOf(
      doc(
        `<topic id="t"/>
        <association>
          <type><topicRef href="#a"/></type>
          <role><type><topicRef href="#rt"/></type><topicRef href="#t"/></role>
          <role><type><topicRef href="#rt"/></type><topicRef href="#t"/></role>
        </association>`,
        'version="2.1"',
      ),
    );
    expect(read.associations).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ adapter */

describe('xtm adapter', () => {
  it('probes by hint or content and refuses empty or mismatched bytes', () => {
    expect(detector.probe(new Uint8Array(), {})).toEqual({
      ok: false,
      refusal: { reason: 'empty', detail: 'the source has no bytes to probe' },
    });
    expect(detector.probe(bytesOf('<not-xtm/>'), { formatHint: 'XTM' })).toEqual({
      ok: true,
      formatId: 'xtm',
      version: '1',
      encoding: 'utf-8',
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('<not-xtm/>'), { fileName: 'map.xtm' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf(doc('')), {})).toEqual({
      ok: true,
      formatId: 'xtm',
      version: '1',
      encoding: 'utf-8',
      confidence: 0.96,
    });
    expect(detector.probe(bytesOf('<a/>'), {})).toEqual({
      ok: false,
      refusal: { reason: 'signature-mismatch', detail: 'content does not match xtm' },
    });
  });

  it('refuses empty, malformed and invalid sources', () => {
    expect(decode('')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'xtm source has no content' }],
    });
    expect(decode(' \n ')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'xtm source has no content' }],
    });
    const malformed = decode('<topicMap');
    expect(malformed.chunks).toEqual([]);
    expect(malformed.refusals[0]?.reason).toBe('decode-failed');
    expect(malformed.refusals[0]?.detail.startsWith('xtm: xml: ')).toBe(true);
    const refused = decode(doc('<topic/>'));
    expect(refused.chunks).toEqual([]);
    expect(refused.refusals).toEqual([
      { reason: 'decode-failed', detail: 'xtm: topic needs an id attribute in XTM 2.0' },
    ]);
  });

  it('emits a topicmap block and span-ordered topic and association chunks', () => {
    const outcome = decode(
      doc(
        `<topic id="a"><name><value>Alpha</value></name></topic>
        <association><type><topicRef href="#at"/></type><scope><topicRef href="#as"/></scope><role><type><topicRef href="#rt"/></type><topicRef href="#a"/></role></association>
        <topic id="b"/>`,
        'version="2.1"',
      ),
      'map.xtm',
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'topicmap',
      'topic-1',
      'association-1',
      'topic-2',
    ]);
    const block = outcome.chunks[0];
    if (block === undefined) throw new Error('expected the topicmap block');
    expect(block.kind).toBe('block');
    expect(block.labels).toEqual({ xtmElement: 'topicMap', xtmVersion: '2.1' });
    expect(block.text.startsWith('<topicMap ')).toBe(true);
    expect(block.text.endsWith('>')).toBe(true);
    expect(block.text).not.toContain('</topicMap>');
    const first = outcome.chunks[1];
    if (first === undefined) throw new Error('expected a topic chunk');
    expect(first.kind).toBe('symbol');
    expect(first.text.startsWith('<topic id="a"')).toBe(true);
    expect(first.labels).toEqual({
      xtmElement: 'topic',
      xtmIndex: '1',
      xtmId: 'a',
      xtmNames: JSON.stringify([
        {
          value: 'Alpha',
          types: [],
          scope: [],
          variants: [],
        },
      ]),
    });
    const second = outcome.chunks[3];
    if (second === undefined) throw new Error('expected a second topic chunk');
    expect(second.labels).toEqual({ xtmElement: 'topic', xtmIndex: '2', xtmId: 'b' });
    const association = outcome.chunks[2];
    if (association === undefined) throw new Error('expected an association chunk');
    expect(association.kind).toBe('symbol');
    expect(association.labels).toEqual({
      xtmElement: 'association',
      xtmIndex: '1',
      xtmTypes: JSON.stringify([ref('topic', '#at')]),
      xtmRoles: JSON.stringify([{ types: [ref('topic', '#rt')], player: ref('topic', '#a') }]),
      xtmScope: JSON.stringify([ref('topic', '#as')]),
    });
  });

  it('omits optional topic and association labels when the construct has none', () => {
    const outcome = decode(
      doc(
        '<topic><itemIdentity href="urn:i"/></topic><association><type><topicRef href="#at"/></type><role><type><topicRef href="#rt"/></type><topicRef href="#p"/></role></association>',
        'version="2.1"',
      ),
      'map.xtm',
    );
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'topicmap',
      'topic-1',
      'association-1',
    ]);
    expect(outcome.chunks[1]?.labels).toEqual({
      xtmElement: 'topic',
      xtmIndex: '1',
      xtmItemIdentities: JSON.stringify(['urn:i']),
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      xtmElement: 'association',
      xtmIndex: '1',
      xtmTypes: JSON.stringify([ref('topic', '#at')]),
      xtmRoles: JSON.stringify([{ types: [ref('topic', '#rt')], player: ref('topic', '#p') }]),
    });
  });

  it('carries document and topic identity labels when present', () => {
    const outcome = decode(
      `<topicMap xmlns="${NS}" version="2.1">
        <itemIdentity href="urn:tm"/>
        <mergeMap href="urn:merge"/>
        <topic id="t">
          <itemIdentity href="urn:iid"/>
          <subjectIdentifier href="urn:si"/>
          <subjectLocator href="urn:sl"/>
          <instanceOf><topicRef href="#ty"/></instanceOf>
          <name><value>N</value></name>
          <occurrence><type><topicRef href="#ot"/></type><resourceData>x</resourceData></occurrence>
        </topic>
      </topicMap>`,
    );
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['topicmap', 'topic-1']);
    const block = outcome.chunks[0];
    if (block === undefined) throw new Error('expected the block');
    expect(block.labels).toEqual({
      xtmElement: 'topicMap',
      xtmVersion: '2.1',
      xtmItemIdentities: JSON.stringify(['urn:tm']),
      xtmMergeMaps: JSON.stringify(['urn:merge']),
    });
    const topic = outcome.chunks[1];
    if (topic === undefined) throw new Error('expected a topic');
    expect(topic.labels).toEqual({
      xtmElement: 'topic',
      xtmIndex: '1',
      xtmId: 't',
      xtmItemIdentities: JSON.stringify(['urn:iid']),
      xtmSubjectIdentifiers: JSON.stringify(['urn:si']),
      xtmSubjectLocators: JSON.stringify(['urn:sl']),
      xtmTypes: JSON.stringify([{ k: 'topic', v: `${BASE}#ty` }]),
      xtmNames: JSON.stringify([
        {
          value: 'N',
          types: [],
          scope: [],
          variants: [],
        },
      ]),
      xtmOccurrences: JSON.stringify([
        {
          value: 'x',
          datatype: `${XSD}string`,
          types: [{ k: 'topic', v: `${BASE}#ot` }],
          scope: [],
        },
      ]),
    });
  });

  it('resolves references against the source IRI when it is absolute and keeps spans in code points', () => {
    const text =
      `<topicMap xmlns="${NS}" version="2.1">\n` +
      `<!-- 😀 två --><topic id="a"><name><value>😀</value></name></topic>\n` +
      `<topic id="b"/>\n</topicMap>`;
    const outcome = decode(text, 'https://example.org/dir/map.xtm');
    expect(outcome.refusals).toEqual([]);
    const second = outcome.chunks.find((chunk) => chunk.id === 'topic-2');
    if (second === undefined) throw new Error('expected topic-2');
    const points = [...text];
    expect(points.slice(second.span.start, second.span.end).join('')).toBe(second.text);
    expect(second.text.startsWith('<topic id="b"')).toBe(true);
    const first = outcome.chunks.find((chunk) => chunk.id === 'topic-1');
    if (first === undefined) throw new Error('expected topic-1');
    expect(JSON.parse(first.labels?.['xtmNames'] ?? '[]')).toEqual([
      { value: '😀', types: [], scope: [], variants: [] },
    ]);
    const relative = decode(
      doc(
        '<topic id="a"><name><scope><topicRef href="#s"/></scope><value>x</value><variant><scope><topicRef href="#v"/></scope><resourceData>d</resourceData></variant></name></topic>',
        'version="2.1"',
      ),
      'relative.xtm',
    );
    const names = JSON.parse(relative.chunks[1]?.labels?.['xtmNames'] ?? '[]');
    expect(names[0].scope).toEqual([{ k: 'topic', v: '#s' }]);
  });

  it('registers as the thirty-seventh format and is selected by ingest', async () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('xtm', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'xtm')).toEqual({
      formatId: 'xtm',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.capabilities()).toHaveLength(39);
    expect(registry.detectors().map((row) => row.id)).toContain('xtm-detector');

    const text = doc('<topic id="t"><name><value>N</value></name></topic>');
    const named = await ingest(
      { uri: 'map.xtm', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(text) },
    );
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(named.bundle.formatId).toBe('xtm');
      expect(named.bundle.chunks.map((chunk) => chunk.id)).toEqual(['topicmap', 'topic-1']);
    }
    const sniffed = await ingest(
      { uri: 'upload.bin', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(text) },
    );
    expect(sniffed.ok).toBe(true);
    if (sniffed.ok) expect(sniffed.bundle.formatId).toBe('xtm');

    const xtm10 = `<topicMap xmlns="http://www.topicmaps.org/xtm/1.0/" version="1.0"><topic id="t"/></topicMap>`;
    const legacy = await ingest(
      { uri: 'old.xml', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(xtm10) },
    );
    expect(legacy.ok).toBe(false);
    if (!legacy.ok) expect(legacy.refusals[0]?.detail.startsWith('xtm:')).toBe(false);
    const generic = await ingest(
      { uri: 'doc.xml', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('<root><a>x</a></root>') },
    );
    expect(generic.ok).toBe(true);
    if (generic.ok) expect(generic.bundle.formatId).toBe('xml');
    const legacyNoExt = await ingest(
      { uri: 'old.bin', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf(xtm10) },
    );
    expect(legacyNoExt.ok).toBe(false);
  });
});
