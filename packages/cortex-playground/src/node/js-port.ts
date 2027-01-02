/**
 * The Node host for SHACL-JS: a `JsPort` that runs the JavaScript a shapes graph names inside a
 * `node:vm` context and maps the SHACL-JS JavaScript API (§3) onto the core term model.
 *
 * ## Why the portal carries a runtime at all
 *
 * `cortex-core` decides what a shapes graph says and never executes JavaScript: the `JsPort`
 * contract in `js-port.ts` is where a host plugs a runtime in. A portal that can only report
 * `no JavaScript port is bound` cannot show the five SHACL-JS mechanisms it reads, so the Node edge
 * ships the reference runtime a host can bind to `startPlaygroundServer`. The core stays
 * runtime-free, the browser entry stays free of `node:vm`, and a host that prefers its own sandbox
 * keeps the same contract.
 *
 * ## What the sandbox is, and what it is not
 *
 * Each call creates a fresh `vm` context with only ECMAScript built-ins plus the SHACL-JS API
 * (`TermFactory`, `$data`, `$shapes`, `SHACL`). There is no `process`, `require`, `fetch` or
 * `console`, and no state survives between calls because the context is not reused. A wall-clock
 * budget (`timeoutMs`, 1000 ms by default) covers both loading the library closure and invoking the
 * function: a script that loops forever is interrupted and answered with a named `exception`
 * refusal rather than holding the request open.
 *
 * `node:vm` documents itself as not a security boundary against a hostile script in the same
 * process. The library sources are not taken from the uploaded shapes graph: every
 * `sh:jsLibraryURL` must be registered by the host in the `libraries` map, and an unregistered URL
 * is refused with `code: 'library'`. This port never fetches a URL and never opens a file, unlike
 * pySHACL's host, which loads `http(s)` URLs through `urllib` and local files by path.
 *
 * ## What is mapped, and what is refused
 *
 * §3 terms become plain objects with the note's fields (`uri`, `id`, `lex`/`language`/`datatype`,
 * `subject`/`predicate`/`object`) and the four predicates (`isURI`, `isBlankNode`, `isLiteral`,
 * `equals`); every object is frozen, because the note declares them immutable. `Graph.find(s, p, o)`
 * filters `request.data` and returns a synchronous iterator (`next()` gives a `Triple` or `null`,
 * `close()` makes the next call throw).
 *
 * `$shapes` is the shapes graph (§3.3.2) when the validation handed its quads to the core, and
 * `undefined` for a `sh:JSFunction` call, which §8.2 defines as having no `$shapes`. `SHACL`
 * carries the §3.4 `nodeConformsToShape(node, shape)`: it answers through the kernel's
 * `conformsToShape` callback, so a script can spawn a nested validation without the sandbox
 * knowing how validation works. Where the contract supplies no callback (a standalone function
 * call, or a host that binds no entry point) the global throws rather than answering `false`,
 * because `false` would report a violation the script never established.
 *
 * A triple term (RDF 1.2) has no SHACL-JS term object in §3. As a binding it is refused with
 * `code: 'unsupported'`; inside `$data` it surfaces as an `exception` when a `find` result would
 * need it. Nothing is invented to fill the gap.
 */

import { Script, createContext, runInContext } from 'node:vm';
import type { Context } from 'node:vm';

import { termKey } from '@agentix-e/cortex-core/ontology';
import type {
  JsOutcome,
  JsPort,
  JsRequest,
  JsResult,
  Quad,
  Term,
} from '@agentix-e/cortex-core/ontology';

const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDF_LANG_STRING = `${RDF_NS}langString`;
const XSD_NS = 'http://www.w3.org/2001/XMLSchema#';
const XSD_STRING = `${XSD_NS}string`;

/** The wall-clock budget of one call when the host names none. */
export const DEFAULT_JS_TIMEOUT_MS = 1000;

/** A JavaScript identifier, the only shape `sh:jsFunctionName` can be resolved by. */
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * What the host registers with the runtime: the script text of every `sh:jsLibraryURL` it is
 * willing to run, keyed by the URL the shapes graph names.
 */
export type NodeJsPortOptions = {
  readonly libraries: Readonly<Record<string, string>>;
  /** Wall-clock budget per call for loading the closure and invoking the function. */
  readonly timeoutMs?: number;
};

/** Marks a SHACL-JS term object and carries the core term it stands for. */
const TERM = Symbol('cortex.shacljs.term');

/** Marks a SHACL-JS triple object with the canonical key its `equals` compares. */
const TRIPLE = Symbol('cortex.shacljs.triple');

/** One §3 term object: the core term behind it, the four predicates and `equals`. */
type Facade = {
  readonly [TERM]: Term;
  isURI(): boolean;
  isBlankNode(): boolean;
  isLiteral(): boolean;
  equals(other: unknown): boolean;
};

type NamedFacade = Facade & { readonly uri: string };
type BlankFacade = Facade & { readonly id: string };
type LiteralFacade = Facade & {
  readonly lex: string;
  readonly language: string;
  readonly datatype: NamedFacade;
};
type TermFacade = NamedFacade | BlankFacade | LiteralFacade;

type TripleFacade = {
  readonly subject: TermFacade;
  readonly predicate: TermFacade;
  readonly object: TermFacade;
  readonly [TRIPLE]: string;
  equals(other: unknown): boolean;
};

type IteratorFacade = {
  next(): TripleFacade | null;
  close(): void;
};

type GraphFacade = {
  find(subject?: unknown, predicate?: unknown, object?: unknown): IteratorFacade;
};

type TermFactoryFacade = {
  namedNode(uri: unknown): NamedFacade;
  blankNode(id?: unknown): BlankFacade;
  literal(lex: unknown, languageOrDatatype?: unknown): LiteralFacade;
};

function isFacade(value: unknown): value is Facade {
  return typeof value === 'object' && value !== null && TERM in value;
}

function isTriple(value: unknown): value is TripleFacade {
  return typeof value === 'object' && value !== null && TRIPLE in value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Build one frozen §3 term object over a core term. */
function facadeOf<T extends object>(term: Term, fields: T): Facade & T {
  return Object.freeze({
    ...fields,
    [TERM]: term,
    isURI: () => term.kind === 'iri',
    isBlankNode: () => term.kind === 'blank',
    isLiteral: () => term.kind === 'literal',
    equals: (other: unknown) => isFacade(other) && termKey(other[TERM]) === termKey(term),
  }) as Facade & T;
}

function namedNodeOf(uri: string): NamedFacade {
  return facadeOf({ kind: 'iri', value: uri }, { uri });
}

function blankNodeOf(label: string): BlankFacade {
  return facadeOf({ kind: 'blank', label }, { id: label });
}

function literalOf(lex: string, datatype: string, language?: string): LiteralFacade {
  const term: Term =
    language === undefined
      ? { kind: 'literal', value: lex, datatype }
      : { kind: 'literal', value: lex, datatype, language };
  return facadeOf(term, { lex, language: language ?? '', datatype: namedNodeOf(datatype) });
}

/**
 * The facade for a core term, or `undefined` for a triple term, which has no §3 term object.
 *
 * A directional language tag (`rdf:dirLangString`) has no separate §3 field; its language is
 * spelled the way RDF 1.2 spells it (`ar--ltr`) so the tag is not lost.
 */
function termFacade(term: Term): TermFacade | undefined {
  if (term.kind === 'iri') return namedNodeOf(term.value);
  if (term.kind === 'blank') return blankNodeOf(term.label);
  if (term.kind === 'literal') {
    const language =
      term.language === undefined
        ? undefined
        : term.direction === undefined
          ? term.language
          : `${term.language}--${term.direction}`;
    return literalOf(term.value, term.datatype, language);
  }
  return undefined;
}

function tripleFacade(
  subject: TermFacade,
  predicate: TermFacade,
  object: TermFacade,
): TripleFacade {
  const key = `${termKey(subject[TERM])} ${termKey(predicate[TERM])} ${termKey(object[TERM])}`;
  return Object.freeze({
    subject,
    predicate,
    object,
    [TRIPLE]: key,
    equals: (other: unknown) => isTriple(other) && other[TRIPLE] === key,
  });
}

/** Read one `Graph.find` argument: absent or `null` is a wildcard, a term object is a filter. */
function filterTerm(value: unknown, role: string): Term | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isFacade(value)) throw new Error(`Graph.find needs a term object or null as ${role}`);
  return value[TERM];
}

function graphOf(quads: readonly Quad[]): GraphFacade {
  return Object.freeze({
    find(subject?: unknown, predicate?: unknown, object?: unknown): IteratorFacade {
      const s = filterTerm(subject, 'subject');
      const p = filterTerm(predicate, 'predicate');
      const o = filterTerm(object, 'object');
      const triples: TripleFacade[] = [];
      for (const quad of quads) {
        if (s !== undefined && termKey(quad.s) !== termKey(s)) continue;
        if (p !== undefined && termKey(quad.p) !== termKey(p)) continue;
        if (o !== undefined && termKey(quad.o) !== termKey(o)) continue;
        const subjectFacade = termFacade(quad.s);
        const predicateFacade = termFacade(quad.p);
        const objectFacade = termFacade(quad.o);
        if (
          subjectFacade === undefined ||
          predicateFacade === undefined ||
          objectFacade === undefined
        ) {
          throw new Error('a triple term has no SHACL-JS term object');
        }
        triples.push(tripleFacade(subjectFacade, predicateFacade, objectFacade));
      }
      let next = 0;
      let closed = false;
      return Object.freeze({
        next(): TripleFacade | null {
          if (closed) throw new Error('the iterator is closed');
          const triple = triples[next];
          next += 1;
          return triple ?? null;
        },
        close(): void {
          closed = true;
        },
      });
    },
  });
}

function termFactoryFor(counter: { count: number }): TermFactoryFacade {
  return Object.freeze({
    namedNode(uri: unknown): NamedFacade {
      if (typeof uri !== 'string') throw new Error('TermFactory.namedNode needs an IRI string');
      return namedNodeOf(uri);
    },
    blankNode(id?: unknown): BlankFacade {
      if (id === undefined) {
        counter.count += 1;
        return blankNodeOf(`jsc${counter.count}`);
      }
      if (typeof id !== 'string' || id.length === 0) {
        throw new Error('TermFactory.blankNode needs a non-empty identifier string or nothing');
      }
      return blankNodeOf(id);
    },
    literal(lex: unknown, languageOrDatatype?: unknown): LiteralFacade {
      if (typeof lex !== 'string')
        throw new Error('TermFactory.literal needs a lexical form string');
      if (languageOrDatatype === undefined) return literalOf(lex, XSD_STRING);
      if (typeof languageOrDatatype === 'string') {
        if (languageOrDatatype.trim() === '') {
          throw new Error('TermFactory.literal needs a language tag or a datatype NamedNode');
        }
        return literalOf(lex, RDF_LANG_STRING, languageOrDatatype.toLowerCase());
      }
      if (isFacade(languageOrDatatype) && languageOrDatatype[TERM].kind === 'iri') {
        return literalOf(lex, languageOrDatatype[TERM].value);
      }
      throw new Error('TermFactory.literal needs a language tag or a datatype NamedNode');
    },
  });
}

/**
 * The `SHACL` global of §3.4: `nodeConformsToShape(node, shape)` asks the validation that issued
 * this call whether `node` conforms to `shape`.
 *
 * The answer comes from `request.conformsToShape`, the kernel callback; this host never evaluates
 * a shape itself. Both arguments must be term objects, because §3.4 passes RDF term Objects and a
 * bare string would otherwise be read as a shape key the caller never named. A request without the
 * callback — a standalone function call, or a host that binds no validation entry point — throws
 * instead of answering `false`.
 */
function shaclGlobalOf(request: JsRequest): {
  nodeConformsToShape(node: unknown, shape: unknown): boolean;
} {
  return Object.freeze({
    nodeConformsToShape(node: unknown, shape: unknown): boolean {
      const answer = request.conformsToShape;
      if (answer === undefined) {
        throw new Error('SHACL.nodeConformsToShape is not available through this port');
      }
      if (!isFacade(node)) {
        throw new Error('SHACL.nodeConformsToShape needs a term object as its node');
      }
      if (!isFacade(shape)) {
        throw new Error('SHACL.nodeConformsToShape needs a term object as its shape');
      }
      return answer(node[TERM], shape[TERM]);
    },
  });
}

/**
 * Read the parameter names of a function from its source, the way the note's `$name` rule is
 * applied by the reference port: `function f($this, $value)` declares `['$this', '$value']`.
 */
function parameterNames(fn: (...values: unknown[]) => unknown): readonly string[] {
  const signature = /\(([^)]*)\)/.exec(fn.toString());
  return (signature?.[1] ?? '')
    .split(',')
    .map((parameter) => (parameter.split('=')[0] ?? '').trim())
    .filter((parameter) => parameter.length > 0);
}

/** Convert one plain JavaScript value into the port's closed result tree (§6.3/§8.2/§9.2/§10). */
function plainResult(raw: unknown): JsResult {
  if (typeof raw === 'boolean') return { kind: 'boolean', value: raw };
  if (typeof raw === 'string') return { kind: 'string', value: raw };
  if (typeof raw === 'number') return { kind: 'number', value: raw };
  if (isFacade(raw)) return { kind: 'term', term: raw[TERM] };
  if (isTriple(raw)) return { kind: 'other' };
  if (Array.isArray(raw)) return { kind: 'array', items: raw.map((item) => plainResult(item)) };
  if (isRecord(raw)) {
    // A non-term object carries §6.3's message, value and path — terms are written as term objects.
    const message = typeof raw['message'] === 'string' ? raw['message'] : undefined;
    const value = isFacade(raw['value']) ? raw['value'][TERM] : undefined;
    const path = isFacade(raw['path']) ? raw['path'][TERM] : undefined;
    return {
      kind: 'object',
      ...(message === undefined ? {} : { message }),
      ...(value === undefined ? {} : { value }),
      ...(path === undefined ? {} : { path }),
    };
  }
  return { kind: 'other' };
}

/** A §10 target result: an array of term objects becomes the node list, anything else is `other`. */
function nodesResult(items: readonly unknown[]): JsResult {
  const nodes: Term[] = [];
  for (const item of items) {
    if (!isFacade(item)) return { kind: 'other' };
    nodes.push(item[TERM]);
  }
  return { kind: 'nodes', nodes };
}

/** A §9.2 rule result: an array of triple arrays or `{ subject, predicate, object }` records. */
function triplesResult(items: readonly unknown[]): JsResult {
  const triples: [Term, Term, Term][] = [];
  for (const item of items) {
    const parts = Array.isArray(item)
      ? item
      : isRecord(item)
        ? [item['subject'], item['predicate'], item['object']]
        : undefined;
    if (parts === undefined || parts.length !== 3) return { kind: 'other' };
    const terms: Term[] = [];
    for (const part of parts) {
      if (!isFacade(part)) return { kind: 'other' };
      terms.push(part[TERM]);
    }
    triples.push([terms[0] as Term, terms[1] as Term, terms[2] as Term]);
  }
  return { kind: 'triples', triples };
}

function resultOf(purpose: JsRequest['purpose'], raw: unknown): JsResult {
  if (Array.isArray(raw)) {
    if (purpose === 'target') return nodesResult(raw);
    if (purpose === 'rule') return triplesResult(raw);
    return { kind: 'array', items: raw.map((item) => plainResult(item)) };
  }
  return plainResult(raw);
}

/** The readable sentence a refusal carries: the timeout gets one, an error its string form. */
function detailOf(error: unknown, timeoutMs: number): string {
  const message =
    error !== null && typeof error === 'object' && 'message' in error
      ? String((error as { readonly message: unknown }).message)
      : undefined;
  if (message !== undefined && /timed out/.test(message)) {
    return `the script timed out after ${timeoutMs} ms`;
  }
  return String(error);
}

/** Prototype-safe lookup: an unregistered URL, including `toString`, is a refusal, not a script. */
function sourceOf(libraries: Readonly<Record<string, string>>, url: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(libraries, url) ? libraries[url] : undefined;
}

/**
 * Build a `JsPort` over a fresh `node:vm` sandbox per call.
 *
 * The port answers every failure by name: an unregistered library URL (`library`), a function name
 * that is not an identifier or names nothing callable (`function`), a thrown error, a closed
 * iterator, a timed-out script or an unavailable `SHACL.nodeConformsToShape` (`exception`), and a
 * triple-term binding (`unsupported`). It never throws into the caller and never returns an
 * unrun check as a passing one.
 */
export function createNodeJsPort(options: NodeJsPortOptions): JsPort {
  const libraries = options.libraries;
  const timeoutMs = options.timeoutMs ?? DEFAULT_JS_TIMEOUT_MS;
  return (request: JsRequest): JsOutcome => {
    if (!IDENTIFIER.test(request.functionName)) {
      return {
        ok: false,
        code: 'function',
        detail: `${request.functionName} is not a JavaScript identifier`,
      };
    }
    for (const url of request.libraries) {
      if (sourceOf(libraries, url) === undefined) {
        return { ok: false, code: 'library', detail: `no script is registered for ${url}` };
      }
    }
    for (const term of Object.values(request.bindings)) {
      if (term.kind === 'triple') {
        return {
          ok: false,
          code: 'unsupported',
          detail: 'a triple term has no SHACL-JS term object',
        };
      }
    }
    const counter = { count: 0 };
    const sandbox: Record<string, unknown> = {
      TermFactory: termFactoryFor(counter),
      $data: graphOf(request.data),
      // §3.3.2 binds `$shapes` to the shapes graph a validation reads; §8.2 makes it `undefined`
      // during a JavaScript-based function call, and a caller that kept no shapes quads has none.
      $shapes:
        request.purpose === 'function' || request.shapes === undefined
          ? undefined
          : graphOf(request.shapes),
      SHACL: shaclGlobalOf(request),
      // A Node `vm` context carries a `console` of its own; shadowing it keeps a script from
      // writing to the server's stdout and makes the sandbox's globals only the ones named here.
      console: undefined,
    };
    const context: Context = createContext(sandbox);
    try {
      for (const url of request.libraries) {
        const source = sourceOf(libraries, url) ?? '';
        new Script(source, { filename: url }).runInContext(context, { timeout: timeoutMs });
      }
      let candidate: unknown;
      try {
        candidate = runInContext(request.functionName, context, { timeout: timeoutMs });
      } catch {
        candidate = undefined;
      }
      if (typeof candidate !== 'function') {
        return {
          ok: false,
          code: 'function',
          detail: `no function ${request.functionName} was defined`,
        };
      }
      const fn = candidate as (...values: unknown[]) => unknown;
      const values = parameterNames(fn).map((parameter) => {
        const term = request.bindings[parameter.replace(/^\$/, '')];
        return term === undefined ? undefined : termFacade(term);
      });
      sandbox['__cortexFunction'] = fn;
      sandbox['__cortexArguments'] = values;
      let raw: unknown;
      try {
        raw = runInContext('__cortexFunction.apply(undefined, __cortexArguments)', context, {
          timeout: timeoutMs,
        });
      } finally {
        delete sandbox['__cortexFunction'];
        delete sandbox['__cortexArguments'];
      }
      return { ok: true, value: resultOf(request.purpose, raw) };
    } catch (error) {
      return { ok: false, code: 'exception', detail: detailOf(error, timeoutMs) };
    }
  };
}
