/**
 * OpenUI Lang: the parser, the catalogue check and the two pages over a real socket.
 *
 * The unit cases pin every refusal branch with the sentence a program author would read, and the
 * route cases pin that a refusal renders as a list of problems rather than as a partial page.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { OPENUI_EXAMPLE, renderOpenUi } from '../openui.js';
import { renderOpenUiFormPage, renderOpenUiPage } from '../portal.js';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

function problemOf(source: string): readonly string[] {
  const outcome = renderOpenUi(source);
  return outcome.ok ? [] : outcome.problems.map((problem) => `${problem.line}: ${problem.detail}`);
}

describe('renderOpenUi', () => {
  it('renders the example program through the closed catalogue', () => {
    const outcome = renderOpenUi(OPENUI_EXAMPLE);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.nodes).toBe(5);
    expect(outcome.tree.kind).toBe('panel');
    expect(outcome.tree.children?.map((child) => child.kind)).toEqual([
      'metric',
      'badge',
      'metric',
      'action',
    ]);
    expect(outcome.html).toContain('<section class="pg-panel">');
    expect(outcome.html).toContain('<h2>Capability snapshot</h2>');
    expect(outcome.html).toContain('pg-badge-gap');
    expect(outcome.html).toContain('data-action-id="openui-demo"');
  });

  it('matches component names case-insensitively and resolves forward references', () => {
    const source = [
      '# a comment line and a blank line follow',
      '',
      'root = Panel(title="Forward", children=[m1])',
      'm1 = METRIC(label="Leaf", value="1")',
    ].join('\n');
    const outcome = renderOpenUi(source);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.tree.kind).toBe('panel');
    expect(outcome.tree.children?.[0]?.props).toEqual({ label: 'Leaf', value: '1' });
  });

  it('unescapes quoted strings and still escapes markup on render', () => {
    const outcome = renderOpenUi('root = panel(title="say \\"hi\\" & \\\\ ok")');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.tree.props).toEqual({ title: 'say "hi" & \\ ok' });
    expect(outcome.html).toContain('say &quot;hi&quot; &amp; \\ ok');
  });

  it('names each syntax problem with its line', () => {
    expect(problemOf('not an assignment')).toEqual([
      '1: expected an assignment "id = Component(...)"',
    ]);
    expect(problemOf('1bad = panel(title="x")')).toEqual([
      '1: expected an assignment "id = Component(...)"',
    ]);
    expect(problemOf('root = panel(title="x")\nroot = panel(title="y")')).toEqual([
      '2: id root is assigned twice',
    ]);
    expect(problemOf('root = 42')).toEqual(['1: expected a component call after "root ="']);
    expect(problemOf('root = panel(title="x"')).toEqual([
      '1: expected the argument list to end the line',
    ]);
    expect(problemOf('root = panel(title="x") trailing')).toEqual([
      '1: expected the argument list to end the line',
    ]);
    expect(problemOf('root = panel(title)')).toEqual(['1: argument "title" is not "name=value"']);
    expect(
      problemOf('root = panel(title="x", children="m")\nm = metric(label="a", value="b")'),
    ).toEqual(['1: "children" must be a [id, ...] list']);
    expect(problemOf('root = panel(title="x", title="y")')).toEqual(['1: prop title is set twice']);
    expect(problemOf('root = panel(title=42)')).toEqual([
      '1: prop title must be a "string", true or false',
    ]);
    expect(problemOf('root = panel(title=bare)')).toEqual([
      '1: prop title must be a "string", true or false',
    ]);
    expect(problemOf('root = panel(title="bad \\n escape")')).toEqual([
      '1: prop title must be a "string", true or false',
    ]);
    expect(problemOf('root = panel(title="unterminated)')).toEqual([
      '1: expected the argument list to end the line',
    ]);
    expect(problemOf('root = panel(title="x"]')).toEqual([
      '1: expected the argument list to end the line',
    ]);
    expect(problemOf('root = panel(title="x", children=[1bad])')).toEqual([
      '1: "children" must be a [id, ...] list',
    ]);
    expect(problemOf('root = panel()')[0]).toContain('catalogue missing-prop');
  });

  it('renders an empty children list as a leaf and a false boolean as a disabled action', () => {
    const empty = renderOpenUi('root = panel(title="x", children=[])');
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.tree).toEqual({ kind: 'panel', props: { title: 'x' } });
    const off = renderOpenUi('root = action(id="a", label="b", enabled=false)');
    expect(off.ok).toBe(true);
    if (!off.ok) return;
    expect(off.html).toContain(' disabled>');
  });

  it('collects every syntax problem rather than stopping at the first', () => {
    const problems = problemOf(['bad one', 'root = nope', 'another = bad('].join('\n'));
    expect(problems).toEqual([
      '1: expected an assignment "id = Component(...)"',
      '2: expected a component call after "root ="',
      '3: expected the argument list to end the line',
    ]);
  });

  it('requires a root assignment and names missing references and cycles', () => {
    expect(problemOf('m1 = metric(label="a", value="b")')).toEqual([
      '1: the program needs a "root = ..." assignment',
    ]);
    expect(problemOf('root = panel(title="t", children=[ghost])')).toEqual([
      '1: unknown component reference ghost',
    ]);
    expect(
      problemOf(
        ['root = panel(title="t", children=[a])', 'a = panel(title="u", children=[a])'].join('\n'),
      ),
    ).toEqual(['2: children cycle through a']);
  });

  it('reports catalogue refusals through the same problem channel', () => {
    expect(problemOf('root = table(title="x")')[0]).toContain('catalogue unknown-kind');
    expect(problemOf('root = metric(label="x")')[0]).toContain('catalogue missing-prop');
    expect(problemOf('root = badge(text="x", tone="nope")')[0]).toContain('catalogue bad-enum');
    expect(problemOf('root = badge(text="x", tone="gap", extra="y")')[0]).toContain(
      'catalogue unexpected-prop',
    );
    expect(problemOf('root = action(id="a", label="b", enabled="yes")')[0]).toContain(
      'catalogue bad-prop-type',
    );
    expect(problemOf('root = metric(label="a<b", value="1")')[0]).toContain(
      'catalogue unsafe-text',
    );
    expect(
      problemOf(
        [
          'root = metric(label="x", value="1", children=[k])',
          'k = badge(text="t", tone="gap")',
        ].join('\n'),
      )[0],
    ).toContain('catalogue children-not-allowed');
  });

  it('refuses a program that nests deeper than the catalogue allows', () => {
    const source = [
      'root = panel(title="1", children=[a])',
      'a = panel(title="2", children=[b])',
      'b = panel(title="3", children=[c])',
      'c = panel(title="4", children=[d])',
      'd = panel(title="5", children=[e])',
      'e = metric(label="6", value="7")',
    ].join('\n');
    expect(problemOf(source).some((problem) => problem.includes('catalogue too-deep'))).toBe(true);
  });
});

describe('the OpenUI pages', () => {
  it('renders the form with the example program as escaped textarea content', () => {
    const page = renderOpenUiFormPage();
    expect(page).toContain('action="/openui"');
    expect(page).toContain('<textarea name="source"');
    expect(page).toContain('root = panel(title=&quot;Capability snapshot&quot;');
    expect(page).toContain('href="/studio"');
  });

  it('renders a successful outcome inside a panel and counts the components', () => {
    const page = renderOpenUiPage(renderOpenUi(OPENUI_EXAMPLE));
    expect(page).toContain('OpenUI: 5 component(s)');
    expect(page).toContain('pg-badge-gap');
    expect(page).not.toContain('<ul class="pg-failures">');
  });

  it('renders a refused outcome as a list of problems and no components', () => {
    const page = renderOpenUiPage(renderOpenUi('root = table(title="x")'));
    expect(page).toContain('<h2>Refused</h2>');
    expect(page).toContain('1 problem(s) were found');
    expect(page).toContain('<ul class="pg-failures">');
    expect(page).toContain('line 0: catalogue unknown-kind');
    expect(page).not.toContain('OpenUI: ');
  });
});

describe('the OpenUI routes over a socket', () => {
  const roots: string[] = [];
  const servers: RunningPlayground[] = [];

  afterEach(async () => {
    while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
    while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
  });

  function tile(): CapabilityTile {
    return {
      id: 'cap-1',
      label: 'write value gate',
      state: 'product',
      gated: false,
      checks: { d1: true, d2: true, d3: true, d4: true },
      site: 'packages/cortex-playground/src/node/server.ts',
    };
  }

  async function serve(): Promise<RunningPlayground> {
    const root = mkdtempSync(join(tmpdir(), 'cortex-openui-'));
    roots.push(root);
    const server = await startPlaygroundServer({
      tiles: [tile()],
      approvalKey: 'openui-test-key',
      store: openQueueFile(join(root, 'queue.json')),
    });
    servers.push(server);
    return server;
  }

  function sourceForm(source: string): FormData {
    const form = new FormData();
    form.set('source', source);
    return form;
  }

  it('serves the form, renders a program and reports a refusal', async () => {
    const server = await serve();
    const form = await fetch(`${server.url}/openui`);
    expect(form.status).toBe(200);
    expect(await form.text()).toContain('<textarea name="source"');

    const rendered = await fetch(`${server.url}/openui`, {
      method: 'POST',
      body: sourceForm(OPENUI_EXAMPLE),
    });
    expect(rendered.status).toBe(200);
    expect(await rendered.text()).toContain('OpenUI: 5 component(s)');

    const refused = await fetch(`${server.url}/openui`, {
      method: 'POST',
      body: sourceForm('root = '),
    });
    expect(refused.status).toBe(200);
    expect(await refused.text()).toContain('<h2>Refused</h2>');
  });

  it('refuses a blank program with a 400 naming the field', async () => {
    const server = await serve();
    const blank = await fetch(`${server.url}/openui`, {
      method: 'POST',
      body: sourceForm('   '),
    });
    expect(blank.status).toBe(400);
    expect(await blank.text()).toContain('non-blank');
  });
});
