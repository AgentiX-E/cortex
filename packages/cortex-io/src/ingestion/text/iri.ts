/**
 * RFC 3986 section 5.2 reference resolution, shared by the formats that carry a base IRI
 * (Turtle, TriG and RDF/XML).
 *
 * The resolver is a small hand-written splitter and recomposer: a regular expression covering all
 * five components would backtrack on hostile input, and the specification's algorithm is just a
 * handful of ordered steps over `scheme`, `authority`, `path`, `query` and `fragment`.
 */

/** The five RFC 3986 components of an IRI reference; absent components stay undefined. */
type IriParts = {
  readonly scheme: string;
  readonly authority: string | undefined;
  readonly path: string;
  readonly query: string | undefined;
  readonly fragment: string | undefined;
};

const SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/** Split an IRI reference into its RFC 3986 components. */
function splitIri(value: string): IriParts {
  let rest = value;
  let fragment: string | undefined;
  let query: string | undefined;
  let authority: string | undefined;
  let scheme = '';
  const hash = rest.indexOf('#');
  if (hash !== -1) {
    fragment = rest.slice(hash + 1);
    rest = rest.slice(0, hash);
  }
  const question = rest.indexOf('?');
  if (question !== -1) {
    query = rest.slice(question + 1);
    rest = rest.slice(0, question);
  }
  const schemeMatch = SCHEME_PREFIX.exec(rest);
  if (schemeMatch !== null) {
    scheme = schemeMatch[0].slice(0, -1);
    rest = rest.slice(schemeMatch[0].length);
  }
  if (rest.startsWith('//')) {
    const slash = rest.indexOf('/', 2);
    authority = slash === -1 ? rest.slice(2) : rest.slice(2, slash);
    rest = slash === -1 ? '' : rest.slice(slash);
  }
  return { scheme, authority, path: rest, query, fragment };
}

/** RFC 3986 section 5.2.4: collapse `.` and `..` segments without touching the authority. */
function removeDotSegments(path: string): string {
  const output: string[] = [];
  let input = path;
  while (input.length > 0) {
    if (input.startsWith('../')) {
      input = input.slice(3);
    } else if (input.startsWith('./')) {
      input = input.slice(2);
    } else if (input.startsWith('/./')) {
      input = `/${input.slice(3)}`;
    } else if (input === '/.') {
      input = '/';
    } else if (input.startsWith('/../')) {
      input = `/${input.slice(4)}`;
      output.pop();
    } else if (input === '/..') {
      input = '/';
      output.pop();
    } else if (input === '.' || input === '..') {
      input = '';
    } else {
      let slash = input.indexOf('/', 1);
      if (slash === -1) slash = input.length;
      output.push(input.slice(0, slash));
      input = input.slice(slash);
    }
  }
  return output.join('');
}

/** RFC 3986 section 5.2.3: merge a relative-path reference onto the base path. */
function mergePath(base: IriParts, path: string): string {
  if (base.authority !== undefined && base.path === '') return `/${path}`;
  const slash = base.path.lastIndexOf('/');
  return slash === -1 ? path : `${base.path.slice(0, slash + 1)}${path}`;
}

/** RFC 3986 section 5.2.2: resolve a parsed reference against a parsed base. */
function resolveAgainst(base: IriParts, ref: IriParts): IriParts {
  let authority: string | undefined;
  let path: string;
  let query: string | undefined;
  if (ref.authority !== undefined) {
    authority = ref.authority;
    path = removeDotSegments(ref.path);
    query = ref.query;
  } else if (ref.path === '') {
    path = base.path;
    query = ref.query ?? base.query;
    authority = base.authority;
  } else {
    path = ref.path.startsWith('/')
      ? removeDotSegments(ref.path)
      : removeDotSegments(mergePath(base, ref.path));
    query = ref.query;
    authority = base.authority;
  }
  return { scheme: base.scheme, authority, path, query, fragment: ref.fragment };
}

/** Recompose a resolved IRI; the scheme always comes from an absolute base. */
function composeIri(parts: IriParts): string {
  let out = `${parts.scheme}:`;
  if (parts.authority !== undefined) out += `//${parts.authority}`;
  out += parts.path;
  if (parts.query !== undefined) out += `?${parts.query}`;
  if (parts.fragment !== undefined) out += `#${parts.fragment}`;
  return out;
}

/** True when the reference carries a scheme and is therefore already absolute. */
export function isAbsoluteIri(value: string): boolean {
  return SCHEME_PREFIX.test(value);
}

/** Resolve a reference against an absolute base using RFC 3986 section 5.2. */
export function resolveIriReference(base: string, reference: string): string {
  if (isAbsoluteIri(reference)) {
    const parts = splitIri(reference);
    if (parts.authority === undefined) return reference;
    return composeIri({ ...parts, path: removeDotSegments(parts.path) });
  }
  return composeIri(resolveAgainst(splitIri(base), splitIri(reference)));
}
