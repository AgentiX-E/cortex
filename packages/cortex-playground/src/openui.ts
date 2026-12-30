/**
 * OpenUI Lang, read through the playground's closed component catalogue.
 *
 * ## Why the portal reads a language instead of JSON
 *
 * The catalogue in `components.ts` is already a closed vocabulary: an unknown kind, an undeclared
 * prop or an unsafe string is refused by name. Generative UI needs one more thing from the wire
 * format: it has to be a *prompt-sized* notation a model can write and a client can check, which is
 * what OpenUI Lang (`thesysdev/openui`) is -- line-oriented assignments `id = Component(...)` with
 * `root` naming the entry node, positional-by-declaration props, forward references allowed and
 * every mistake answerable with the line that made it. JSON would work and costs more tokens for
 * the same program; a language with a grammar is also the form in which a refusal can name a line.
 *
 * ## The dialect this module reads
 *
 * One assignment per line, `#` comments and blank lines ignored:
 *
 * ```
 * root = panel(title="Capability map")
 * root = panel(title="Capability map", children=[m1, b1])
 * m1 = metric(label="Tests", value="12,595")
 * b1 = badge(text="product", tone="product")
 * ```
 *
 * - `id` is `[A-Za-z_][A-Za-z0-9_]*` and may be assigned once.
 * - The component name is matched against the catalogue case-insensitively (`Panel` and `panel` are
 *   the same kind); a name outside the catalogue is refused by `validateComponent` as `unknown-kind`.
 * - A prop value is a double-quoted string with `\\` and `\"` escapes, `true` or `false`, or a
 *   `[id, ...]` children list. `children` is the only list prop and is structural, not a catalogue
 *   prop: the tree carries the referenced nodes as `children`.
 * - References resolve after the whole program is read, so a parent may be written before its
 *   children; a missing id and a cycle are both named problems with the line that holds the
 *   reference.
 *
 * A program with a syntax problem renders nothing: a partial tree would show a smaller page than
 * the author wrote and call it a success. Catalogue refusals keep their own vocabulary and are
 * reported with line 0, because they are properties of a tree rather than of a line.
 */

import { renderComponent, type TreeNode } from './components.js';

/** One reason a program was not rendered: a line (0 for a catalogue refusal) and a sentence. */
export type OpenUiProblem = {
  readonly line: number;
  readonly detail: string;
};

/** The result of reading and rendering one OpenUI Lang program. */
export type OpenUiRender =
  | {
      readonly ok: true;
      readonly tree: TreeNode;
      readonly html: string;
      readonly nodes: number;
    }
  | { readonly ok: false; readonly problems: readonly OpenUiProblem[] };

type Assignment = {
  readonly id: string;
  readonly kind: string;
  readonly props: Readonly<Record<string, string | boolean>>;
  readonly children: readonly string[];
  readonly line: number;
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KIND = /^([A-Za-z][A-Za-z0-9_]*)\s*\(/;

/** Find the closing paren of the argument list, honouring strings and nested brackets. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  let quote = false;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') {
      depth -= 1;
      if (depth === 0) return ch === ')' ? i : -1;
    }
  }
  return -1;
}

/** Split an argument list on top-level commas. */
function splitArguments(inner: string): readonly string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let quote = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] as string;
    if (quote) {
      current += ch;
      if (ch === '\\') {
        // `charAt` rather than `inner[i + 1] ?? ''`: the argument list always closes its quotes,
        // and `charAt` needs no branch for the case the parser has already ruled out.
        i += 1;
        current += inner.charAt(i);
      } else if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') {
      quote = true;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current);
  return parts;
}

/** Read one double-quoted string literal, or `undefined` when it is malformed. */
function stringLiteral(token: string): string | undefined {
  if (token.length < 2 || !token.startsWith('"') || !token.endsWith('"')) return undefined;
  let out = '';
  for (let i = 1; i < token.length - 1; i += 1) {
    const ch = token[i] as string;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = token[i + 1];
    if (next === '\\' || next === '"') {
      out += next;
      i += 1;
      continue;
    }
    // Any other escape has no meaning in this dialect; keeping it verbatim would let a program
    // smuggle a backslash through a prop that the catalogue then renders as text.
    return undefined;
  }
  return out;
}

/** Read a `[a, b]` children list into identifiers, or `undefined` when it is malformed. */
function childList(token: string): readonly string[] | undefined {
  if (!token.startsWith('[') || !token.endsWith(']')) return undefined;
  const inner = token.slice(1, -1).trim();
  if (inner === '') return [];
  const ids: string[] = [];
  for (const part of inner.split(',')) {
    const id = part.trim();
    if (!IDENTIFIER.test(id)) return undefined;
    ids.push(id);
  }
  return ids;
}

type Script = {
  readonly nodes: ReadonlyMap<string, Assignment>;
  readonly order: readonly string[];
  readonly problems: readonly OpenUiProblem[];
};

/** Read every assignment line; syntax problems are collected rather than short-circuiting. */
function readScript(source: string): Script {
  const nodes = new Map<string, Assignment>();
  const order: string[] = [];
  const problems: OpenUiProblem[] = [];
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = index + 1;
    const text = (lines[index] as string).trim();
    if (text === '' || text.startsWith('#')) continue;
    const equals = text.indexOf('=');
    const id = equals === -1 ? '' : text.slice(0, equals).trim();
    if (equals === -1 || !IDENTIFIER.test(id)) {
      problems.push({ line, detail: 'expected an assignment "id = Component(...)"' });
      continue;
    }
    if (nodes.has(id)) {
      problems.push({ line, detail: `id ${id} is assigned twice` });
      continue;
    }
    const right = text.slice(equals + 1).trim();
    const head = KIND.exec(right);
    if (head === null) {
      problems.push({ line, detail: `expected a component call after "${id} ="` });
      continue;
    }
    const open = head[0].length - 1;
    const close = closingParen(right, open);
    if (close === -1 || right.slice(close + 1).trim() !== '') {
      problems.push({ line, detail: 'expected the argument list to end the line' });
      continue;
    }
    const kind = (head[1] as string).toLowerCase();
    const props: Record<string, string | boolean> = {};
    const children: string[] = [];
    let failed = false;
    for (const argument of splitArguments(right.slice(open + 1, close))) {
      const at = argument.indexOf('=');
      const name = at === -1 ? '' : argument.slice(0, at).trim();
      if (at === -1 || !IDENTIFIER.test(name)) {
        problems.push({ line, detail: `argument "${argument.trim()}" is not "name=value"` });
        failed = true;
        continue;
      }
      if (name === 'children') {
        const list = childList(argument.slice(at + 1).trim());
        if (list === undefined) {
          problems.push({ line, detail: '"children" must be a [id, ...] list' });
          failed = true;
          continue;
        }
        children.push(...list);
        continue;
      }
      if (hasOwn(props, name)) {
        problems.push({ line, detail: `prop ${name} is set twice` });
        failed = true;
        continue;
      }
      const token = argument.slice(at + 1).trim();
      const value = token === 'true' ? true : token === 'false' ? false : stringLiteral(token);
      if (value === undefined) {
        problems.push({
          line,
          detail: `prop ${name} must be a "string", true or false`,
        });
        failed = true;
        continue;
      }
      props[name] = value;
    }
    if (failed) continue;
    nodes.set(id, { id, kind, props, children, line });
    order.push(id);
  }
  return { nodes, order, problems };
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** Resolve the `root` assignment into a tree, naming missing references and cycles. */
function buildTree(
  script: Script,
):
  | { readonly ok: true; readonly tree: TreeNode }
  | { readonly ok: false; readonly problems: readonly OpenUiProblem[] } {
  const root = script.nodes.get('root');
  if (root === undefined) {
    return {
      ok: false,
      problems: [{ line: 1, detail: 'the program needs a "root = ..." assignment' }],
    };
  }
  const problems: OpenUiProblem[] = [];
  const active = new Set<string>();
  const build = (id: string, fromLine: number): TreeNode | undefined => {
    const node = script.nodes.get(id);
    if (node === undefined) {
      problems.push({ line: fromLine, detail: `unknown component reference ${id}` });
      return undefined;
    }
    if (active.has(id)) {
      problems.push({ line: fromLine, detail: `children cycle through ${id}` });
      return undefined;
    }
    active.add(id);
    const children: TreeNode[] = [];
    for (const child of node.children) {
      const built = build(child, node.line);
      if (built !== undefined) children.push(built);
    }
    active.delete(id);
    return {
      kind: node.kind,
      ...(Object.keys(node.props).length === 0 ? {} : { props: { ...node.props } }),
      ...(children.length === 0 ? {} : { children }),
    };
  };
  const tree = build('root', root.line);
  if (problems.length > 0 || tree === undefined) return { ok: false, problems };
  return { ok: true, tree };
}

/**
 * Read one OpenUI Lang program and render it through the closed catalogue.
 *
 * Syntax problems, unresolved references and catalogue refusals are all returned as
 * {@link OpenUiProblem}s; a program that has any of them produces no HTML.
 */
export function renderOpenUi(source: string): OpenUiRender {
  const script = readScript(source);
  if (script.problems.length > 0) return { ok: false, problems: script.problems };
  const built = buildTree(script);
  if (!built.ok) return built;
  const rendered = renderComponent(built.tree);
  if (!rendered.ok) {
    return {
      ok: false,
      problems: rendered.refusals.map((refusal) => ({
        line: 0,
        detail: `catalogue ${refusal.kind} at ${refusal.path}: ${refusal.detail}`,
      })),
    };
  }
  return { ok: true, tree: built.tree, html: rendered.html, nodes: script.order.length };
}

/** The program the `/openui` form starts from: one of each catalogue component. */
export const OPENUI_EXAMPLE: string = [
  '# OpenUI Lang: one assignment per line, "root" names the entry component.',
  'root = panel(title="Capability snapshot", children=[tests, status, detail, run])',
  'tests = metric(label="Tests", value="12,600")',
  'status = badge(text="parked", tone="gap")',
  'detail = metric(label="Coverage gate", value="510 files")',
  'run = action(id="openui-demo", label="Approve", enabled=true)',
].join('\n');
