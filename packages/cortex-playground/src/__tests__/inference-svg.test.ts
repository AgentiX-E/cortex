/**
 * The SHACL 1.2 rule derivation diagram: the empty frame, application rows, the row cap, the
 * failure and unread-provenance captions, and escaping of source text.
 */
import { describe, expect, it } from 'vitest';

import { MAX_DERIVATION_ROWS, inferenceDiagramOf } from '../inference-svg.js';
import type { InferenceApplicationView, InferenceReading } from '../inference.js';

type Accepted = Extract<InferenceReading, { readonly ok: true }>;

function reading(
  applications: readonly InferenceApplicationView[],
  overrides: Partial<Accepted> = {},
): Accepted {
  return {
    ok: true,
    tenant: 'portal',
    shapesFileName: 's.ttl',
    dataFileName: 'd.ttl',
    shapesFormat: 'turtle',
    dataFormat: 'turtle',
    ruleCount: 1,
    ruleSetCount: 0,
    rules: [],
    ignored: [],
    layers: [0],
    inferred: [],
    derived: [],
    temporary: [],
    applications,
    failures: [],
    ...overrides,
  };
}

function application(overrides: Partial<InferenceApplicationView> = {}): InferenceApplicationView {
  return {
    rule: 'http://example.org/r',
    layer: 0,
    order: 0,
    pass: 0,
    once: false,
    focus: 'http://example.org/alice',
    added: [],
    ...overrides,
  };
}

describe('inferenceDiagramOf', () => {
  it('draws the empty frame when no rule application ran', () => {
    const view = inferenceDiagramOf(reading([], { ruleCount: 2, derived: ['d .'] }));
    expect(view.drawn).toBe(0);
    expect(view.total).toBe(0);
    expect(view.truncated).toBe(0);
    expect(view.svg).toContain('no rule application ran');
    expect(view.svg).toContain('2 rule(s) declared, 1 derived triple(s)');
    expect(view.svg).toContain('pg-svg-verdict-good');
    expect(view.caption).toContain('0 application(s) across 1 layer(s)');
    expect(view.caption).toContain('1 derived');
    expect(view.svg).not.toContain('pg-svg-row');
  });

  it('draws one connected row per application with focus, schedule and added triple', () => {
    const view = inferenceDiagramOf(
      reading(
        [
          application({ added: ['ex:alice ex:derived ex:x .'] }),
          {
            rule: 'http://example.org/r',
            layer: 0,
            order: 1,
            pass: null,
            once: true,
            added: [],
          },
          application({
            rule: '_:b0',
            focus: 'global',
            added: ['a .', 'b .', 'c .'],
          }),
        ],
        { layers: [0, 1], inferred: ['ex:alice ex:derived ex:x .'] },
      ),
    );
    expect(view.drawn).toBe(3);
    expect(view.truncated).toBe(0);
    expect(view.svg).toContain('class="pg-svg-row"');
    expect(view.svg).toContain('>r</text>');
    expect(view.svg).toContain('>0·0·0</text>');
    expect(view.svg).toContain('>0·1·once</text>');
    expect(view.svg).toContain('>a . +2</text>');
    expect(view.svg).toContain('>none</text>');
    expect(view.svg).toContain('>global</text>');
    expect(view.svg).toContain('>_:b0</text>');
    expect(view.svg).toContain('pg-svg-shape');
    expect(view.svg).toContain('pg-svg-other');
    expect(view.svg.match(/pg-svg-edge/g)?.length).toBe(9);
    expect(view.caption).toContain('3 application(s) across 2 layer(s)');
    expect(view.caption).toContain('1 inferred');
  });

  it('caps the rows and states the cap in the diagram and the caption', () => {
    const applications = Array.from({ length: MAX_DERIVATION_ROWS + 2 }, () =>
      application({ added: ['t .'] }),
    );
    const view = inferenceDiagramOf(reading(applications));
    expect(view.drawn).toBe(MAX_DERIVATION_ROWS);
    expect(view.total).toBe(MAX_DERIVATION_ROWS + 2);
    expect(view.truncated).toBe(2);
    expect(view.svg).toContain(`showing the first ${String(MAX_DERIVATION_ROWS)}`);
    expect(view.caption).toContain(`shows the first ${String(MAX_DERIVATION_ROWS)} of 18`);
  });

  it('reports failed checks and unread predicates in the verdict and caption', () => {
    const view = inferenceDiagramOf(
      reading([application()], {
        failures: ['rule http://example.org/r failed'],
        ignored: ['http://example.org/custom'],
      }),
    );
    expect(view.svg).toContain('pg-svg-verdict-bad');
    expect(view.svg).toContain('1 failed check(s)');
    expect(view.caption).toContain('1 check(s) could not be executed');
    expect(view.caption).toContain(
      '1 shape predicate(s) declared by the shapes graph were not read',
    );
  });

  it('escapes markup in rule ids, focus nodes and triples', () => {
    const view = inferenceDiagramOf(
      reading([
        application({
          rule: 'http://example.org/<x>',
          focus: 'http://example.org/<img src=x>',
          added: ['<script>alert(1)</script> .'],
        }),
      ]),
    );
    expect(view.svg).not.toContain('<script>alert(1)</script>');
    expect(view.svg).not.toContain('<img src=x>');
    expect(view.svg).toContain('&lt;script&gt;alert(1)');
    expect(view.svg).toContain('&lt;img src=x&gt;');
  });

  it('keeps the description in the caption and inside the svg description', () => {
    const view = inferenceDiagramOf(reading([application({ added: ['t .'] })]));
    expect(view.svg).toContain(
      'aria-labelledby="inference-derivation-title inference-derivation-desc"',
    );
    expect(view.svg).toContain(
      '<title id="inference-derivation-title">SHACL 1.2 rule derivation</title>',
    );
    expect(view.svg).toContain('Rule derivation: 1 application(s)');
    expect(view.width).toBe(680);
    expect(view.height).toBeGreaterThan(0);
  });
});
