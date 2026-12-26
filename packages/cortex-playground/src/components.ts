/**
 * The playground's closed component catalogue.
 *
 * Generative UI is allowed to choose a component and fill its declared props, and nothing else. The
 * catalogue below is the whole vocabulary: an unknown `kind` is refused by name before any rendering
 * happens, an undeclared prop is refused rather than ignored, and text carrying markup characters is
 * refused instead of being escaped into something that looks like a component. That is the same
 * principle A2UI (`a2ui.org`, v0.9.1) states for agent-driven interfaces — agents send declarative
 * component descriptions, a client renders them with its own native widgets, and the catalogue is the
 * allowlist — and it is the same reading OpenUI Lang takes when it reports an unknown component as a
 * correctable error rather than rendering it.
 *
 * Rendering is a pure function of the validated tree: no script is emitted, no URL is fetched, and
 * every interpolation goes through {@link escapeHtml}. The four components are the ones this portal
 * slice actually displays: a panel, a metric tile, a state badge and an action button.
 */

/** The components a generated view may use. Adding a kind means adding a renderer and a test. */
export const COMPONENT_KINDS = ['panel', 'metric', 'badge', 'action'] as const;

/** One member of the closed catalogue. */
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

/** The four tones a badge can carry — the capability ledger's four states. */
export const BADGE_TONES = ['product', 'instrument', 'blocked', 'gap'] as const;

/** One badge tone. */
export type BadgeTone = (typeof BADGE_TONES)[number];

/** A prop's value kind. Every declared prop is required; there are no optional props. */
export type PropType = 'string' | 'boolean' | 'badge-tone';

/** One prop declaration. */
export type PropSpec = { readonly type: PropType };

/** One component declaration: its props by name and whether it takes children. */
export type ComponentSpec = {
  readonly props: Readonly<Record<string, PropSpec>>;
  readonly children: 'many' | 'none';
};

/** The catalogue, frozen. A viewer may read it; nothing may extend it at runtime. */
export const COMPONENT_CATALOGUE: Readonly<Record<ComponentKind, ComponentSpec>> = Object.freeze({
  panel: {
    props: { title: { type: 'string' } },
    children: 'many',
  },
  metric: {
    props: { label: { type: 'string' }, value: { type: 'string' } },
    children: 'none',
  },
  badge: {
    props: { text: { type: 'string' }, tone: { type: 'badge-tone' } },
    children: 'none',
  },
  action: {
    props: { id: { type: 'string' }, label: { type: 'string' }, enabled: { type: 'boolean' } },
    children: 'none',
  },
});

/** A node in a generated view, after validation. */
export type TreeNode = {
  readonly kind: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly children?: readonly TreeNode[];
};

/** Every way a component tree can be refused. Closed, so a caller can branch on the name. */
export type ComponentRefusalKind =
  | 'not-an-object'
  | 'unknown-kind'
  | 'unexpected-prop'
  | 'missing-prop'
  | 'bad-prop-type'
  | 'unsafe-text'
  | 'bad-enum'
  | 'children-not-allowed'
  | 'too-deep'
  | 'too-many-nodes';

/** One named refusal with the path it was found at. */
export type ComponentRefusal = {
  readonly kind: ComponentRefusalKind;
  readonly path: string;
  readonly detail: string;
};

/** The verdict on a tree. */
export type ComponentVerdict =
  { readonly ok: true } | { readonly ok: false; readonly refusals: readonly ComponentRefusal[] };

/** The verdict plus rendered HTML when the tree passed. */
export type RenderOutcome =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly refusals: readonly ComponentRefusal[] };

/** The deepest node path accepted, counting the root at depth 0: four nested components. */
const MAX_DEPTH = 4;

/** The most nodes one tree may carry. */
const MAX_NODES = 64;

/** Characters that would make plain text look like markup. Escaped on render, refused on input. */
const UNSAFE_TEXT = /[<>]/;

const NODE_KEYS = new Set(['kind', 'props', 'children']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Escape text for HTML interpolation.
 *
 * The validator refuses `<` and `>` already; `&` and the two quote characters still occur in ordinary
 * ledger text (a capability name carries `'`), so every interpolation runs through this. It is a
 * chain of literal replacements rather than a regex callback so the cost does not depend on which
 * character is replaced.
 */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function validatePropValue(
  type: PropType,
  value: unknown,
  path: string,
  refusals: ComponentRefusal[],
): void {
  if (type === 'string') {
    if (typeof value !== 'string') {
      refusals.push({ kind: 'bad-prop-type', path, detail: 'expected a string' });
      return;
    }
    if (UNSAFE_TEXT.test(value)) {
      refusals.push({
        kind: 'unsafe-text',
        path,
        detail: 'text carrying markup characters is refused; components take plain text only',
      });
      return;
    }
    if (value.trim().length === 0) {
      refusals.push({ kind: 'bad-prop-type', path, detail: 'expected a non-blank string' });
    }
    return;
  }
  if (type === 'boolean') {
    if (typeof value !== 'boolean') {
      refusals.push({ kind: 'bad-prop-type', path, detail: 'expected a boolean' });
    }
    return;
  }
  if (typeof value !== 'string') {
    refusals.push({
      kind: 'bad-prop-type',
      path,
      detail: 'expected one of the badge tones as a string',
    });
    return;
  }
  if (!(BADGE_TONES as readonly string[]).includes(value)) {
    refusals.push({
      kind: 'bad-enum',
      path,
      detail: `expected one of ${BADGE_TONES.join(', ')}`,
    });
  }
}

function validateProps(
  spec: ComponentSpec,
  fields: Readonly<Record<string, unknown>>,
  path: string,
  refusals: ComponentRefusal[],
): void {
  for (const key of Object.keys(fields)) {
    if (!Object.prototype.hasOwnProperty.call(spec.props, key)) {
      refusals.push({
        kind: 'unexpected-prop',
        path: `${path}.props.${key}`,
        detail: `"${key}" is not a prop of this component`,
      });
    }
  }
  for (const [key, propSpec] of Object.entries(spec.props)) {
    const value = fields[key];
    if (value === undefined) {
      refusals.push({
        kind: 'missing-prop',
        path: `${path}.props.${key}`,
        detail: `"${key}" is required`,
      });
      continue;
    }
    validatePropValue(propSpec.type, value, `${path}.props.${key}`, refusals);
  }
}

/**
 * Validate a component tree against the catalogue.
 *
 * All refusals are collected rather than short-circuiting on the first, so a client fixes one round
 * of errors instead of one error per round. The node and depth caps are checked before descending,
 * which is what bounds the work an adversarial tree can ask for.
 */
export function validateComponent(tree: unknown): ComponentVerdict {
  const refusals: ComponentRefusal[] = [];
  let nodes = 0;
  let overflowed = false;
  const visit = (node: unknown, path: string, depth: number): void => {
    if (overflowed) return;
    nodes += 1;
    if (nodes > MAX_NODES) {
      overflowed = true;
      refusals.push({
        kind: 'too-many-nodes',
        path,
        detail: `a view may carry at most ${MAX_NODES} nodes`,
      });
      return;
    }
    if (depth > MAX_DEPTH) {
      refusals.push({
        kind: 'too-deep',
        path,
        detail: `a view may nest at most ${MAX_DEPTH} levels`,
      });
      return;
    }
    if (!isRecord(node)) {
      refusals.push({ kind: 'not-an-object', path, detail: 'a component node must be an object' });
      return;
    }
    const kind = node['kind'];
    if (
      typeof kind !== 'string' ||
      !Object.prototype.hasOwnProperty.call(COMPONENT_CATALOGUE, kind)
    ) {
      refusals.push({
        kind: 'unknown-kind',
        path,
        detail:
          typeof kind === 'string'
            ? `"${kind}" is not in the component catalogue`
            : 'a component node needs a string "kind"',
      });
      return;
    }
    for (const key of Object.keys(node)) {
      if (!NODE_KEYS.has(key)) {
        refusals.push({
          kind: 'unexpected-prop',
          path,
          detail: `"${key}" is not a field of a component node`,
        });
      }
    }
    const spec = COMPONENT_CATALOGUE[kind as ComponentKind];
    const props = node['props'];
    const fields = props === undefined ? {} : props;
    if (!isRecord(fields)) {
      refusals.push({
        kind: 'bad-prop-type',
        path: `${path}.props`,
        detail: 'props must be an object',
      });
    } else {
      validateProps(spec, fields, path, refusals);
    }
    const children = node['children'];
    if (children !== undefined) {
      if (spec.children === 'none') {
        refusals.push({ kind: 'children-not-allowed', path, detail: `${kind} takes no children` });
      } else if (!Array.isArray(children)) {
        refusals.push({
          kind: 'not-an-object',
          path: `${path}.children`,
          detail: 'children must be an array',
        });
      } else {
        children.forEach((child, index) => visit(child, `${path}.children[${index}]`, depth + 1));
      }
    }
  };
  visit(tree, 'root', 0);
  return refusals.length === 0 ? { ok: true } : { ok: false, refusals: Object.freeze(refusals) };
}

type Renderer = (props: Readonly<Record<string, unknown>>, childrenHtml: string) => string;

const RENDERERS: Readonly<Record<ComponentKind, Renderer>> = {
  panel: (props, childrenHtml) =>
    `<section class="pg-panel"><h2>${escapeHtml(String(props['title']))}</h2>${childrenHtml}</section>`,
  metric: (props) =>
    `<div class="pg-metric"><span class="pg-metric-label">${escapeHtml(String(props['label']))}</span>` +
    `<strong class="pg-metric-value">${escapeHtml(String(props['value']))}</strong></div>`,
  badge: (props) =>
    `<span class="pg-badge pg-badge-${String(props['tone'])}">${escapeHtml(String(props['text']))}</span>`,
  action: (props) => {
    const disabled = props['enabled'] === true ? '' : ' disabled';
    return (
      `<button type="button" class="pg-action" data-action-id="${escapeHtml(String(props['id']))}"` +
      `${disabled}>${escapeHtml(String(props['label']))}</button>`
    );
  },
};

/**
 * Validate and render a component tree to HTML.
 *
 * A tree that fails validation returns the same refusals {@link validateComponent} reports and no
 * HTML at all, so a caller cannot render around a refusal by reading a partial string.
 */
export function renderComponent(tree: unknown): RenderOutcome {
  const verdict = validateComponent(tree);
  if (!verdict.ok) return verdict;
  return { ok: true, html: renderNode(tree as TreeNode) };
}

function renderNode(node: TreeNode): string {
  const render = RENDERERS[node.kind as ComponentKind];
  const props = node.props as Readonly<Record<string, unknown>>;
  const childrenHtml = (node.children ?? []).map(renderNode).join('');
  return render(props, childrenHtml);
}
