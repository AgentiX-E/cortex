/**
 * The SHACL validation report drawing: the conforming verdict frame, severity-coloured result rows
 * with their connectors and columns, custom severities, the result cap and escaping.
 */
import { describe, expect, it } from 'vitest';

import { MAX_REPORT_RESULTS, validationReportSvg } from '../index.js';
import type { ValidationReading, ValidationResultView } from '../index.js';

type AcceptedReading = Extract<ValidationReading, { ok: true }>;

function accepted(overrides: Partial<AcceptedReading> = {}): AcceptedReading {
  return {
    ok: true,
    tenant: 'portal',
    shapesFileName: 'shapes.ttl',
    dataFileName: 'data.ttl',
    shapesFormat: 'turtle',
    dataFormat: 'turtle',
    shapeCount: 3,
    ignored: [],
    conforms: true,
    results: [],
    focusCensus: [],
    ...overrides,
  };
}

function result(overrides: Partial<ValidationResultView> = {}): ValidationResultView {
  return {
    focus: 'http://example.org/alice',
    component: 'sh:MinCountConstraintComponent',
    severity: 'Violation',
    sourceShape: 'I<http://example.org/NameShape>',
    ...overrides,
  };
}

describe('validationReportSvg', () => {
  it('draws a conforming report with the shape and focus counts and no rows', () => {
    const view = validationReportSvg(
      accepted({ focusCensus: [{ shape: 'I<http://example.org/S>', focus: 2 }] }),
    );
    expect(view.width).toBe(680);
    expect(view.height).toBe(92);
    expect(view.drawn).toBe(0);
    expect(view.total).toBe(0);
    expect(view.truncated).toBe(0);
    expect(view.caption).toBe('Validation report: conforms; 3 shape(s) checked.');
    expect(view.svg).toContain('viewBox="0 0 680 92" width="680" height="92"');
    expect(view.svg).toContain('aria-labelledby="shacl-report-title shacl-report-desc"');
    expect(view.svg).toContain('<title id="shacl-report-title">SHACL validation report</title>');
    expect(view.svg).toContain(`<desc id="shacl-report-desc">${view.caption}</desc>`);
    expect(view.svg).toContain(
      '<text class="pg-svg-verdict pg-svg-verdict-good" x="12" y="16">conforms — no result</text>',
    );
    expect(view.svg).toContain(
      '<rect class="pg-svg-box pg-svg-shape" x="12" y="44" width="240" height="24" rx="4"/>',
    );
    expect(view.svg).toContain('<text x="18" y="60">conforms — no result</text>');
    expect(view.svg).toContain(
      '<text x="12" y="88">3 shape(s) checked, 2 focus node(s) entered</text>',
    );
    expect(view.svg).not.toContain('pg-svg-header');
    expect(view.svg).not.toContain('<script');
  });

  it('draws one row per result with the three column headers and severity colouring', () => {
    const view = validationReportSvg(
      accepted({
        conforms: false,
        results: [
          result({
            path: 'http://example.org/name',
            value: '"x"',
            message: 'needs a name',
          }),
          result({
            focus: 'http://example.org/bob',
            component: 'sh:DatatypeConstraintComponent',
            severity: 'Warning',
            sourceShape: 'I<http://example.org/AgeShape>',
          }),
          result({ focus: 'http://example.org/bob', severity: 'Info' }),
          result({ focus: 'http://example.org/carol', severity: 'Trace' }),
        ],
        shapeCount: 5,
      }),
    );
    expect(view.height).toBe(200);
    expect(view.drawn).toBe(4);
    expect(view.total).toBe(4);
    expect(view.truncated).toBe(0);
    expect(view.caption).toBe(
      'Validation report: 4 result(s) across 3 focus node(s); 5 shape(s) checked.',
    );
    expect(view.svg).toContain(
      '<text class="pg-svg-verdict pg-svg-verdict-bad" x="12" y="16">' +
        '4 result(s) across 3 focus node(s)</text>',
    );
    expect(view.svg).toContain('<text class="pg-svg-header" x="12" y="34">focus node</text>');
    expect(view.svg).toContain('<text class="pg-svg-header" x="204" y="34">result</text>');
    expect(view.svg).toContain('<text class="pg-svg-header" x="514" y="34">source shape</text>');
    expect(view.svg).toContain(
      '<g class="pg-svg-row">' +
        '<title>http://example.org/alice | sh:MinCountConstraintComponent | Violation | ' +
        'I&lt;http://example.org/NameShape&gt;</title>' +
        '<line class="pg-svg-edge" x1="162" y1="55" x2="204" y2="55"/>' +
        '<line class="pg-svg-edge" x1="472" y1="55" x2="514" y2="55"/>' +
        '<rect class="pg-svg-box pg-svg-focus" x="12" y="44" width="150" height="22" rx="4"/>' +
        '<text x="18" y="59">http://example.org/a…</text>' +
        '<rect class="pg-svg-box pg-svg-violation" x="204" y="44" width="268" height="22" rx="4"/>' +
        '<text x="210" y="59">sh:MinCountConstraintComponent · Violat…</text>' +
        '<rect class="pg-svg-box pg-svg-shape" x="514" y="44" width="154" height="22" rx="4"/>' +
        '<text x="520" y="59">I&lt;http://example.org/…</text></g>',
    );
    expect(view.svg).toContain('<rect class="pg-svg-box pg-svg-warning" x="204" y="80"');
    expect(view.svg).toContain(
      '<text x="210" y="95">sh:DatatypeConstraintComponent · Warning</text>',
    );
    expect(view.svg).toContain('<rect class="pg-svg-box pg-svg-info" x="204" y="116"');
    expect(view.svg).toContain('<rect class="pg-svg-box pg-svg-other" x="204" y="152"');
    expect(view.svg).toContain(
      '<text x="210" y="167">sh:MinCountConstraintComponent · Trace</text>',
    );
  });

  it('prints the kernel verdict unchanged when conforms holds with non-violating results', () => {
    const view = validationReportSvg(
      accepted({
        conforms: true,
        results: [
          result({
            component: 'sh:DatatypeConstraintComponent',
            severity: 'Warning',
            sourceShape: 'I<http://example.org/AgeShape>',
          }),
        ],
        shapeCount: 2,
        ignored: ['sh:expression (SHACL node expressions are not implemented) on x'],
      }),
    );
    expect(view.drawn).toBe(1);
    expect(view.total).toBe(1);
    expect(view.height).toBe(92);
    expect(view.caption).toBe(
      'Validation report: conforms; 2 shape(s) checked. ' +
        '1 shape predicate(s) declared by the shapes graph were not read.',
    );
    expect(view.svg).toContain(
      '<text class="pg-svg-verdict pg-svg-verdict-good" x="12" y="16">' +
        'conforms — 1 non-violating result(s)</text>',
    );
    expect(view.svg).toContain('<rect class="pg-svg-box pg-svg-warning" x="204" y="44"');
    expect(view.svg).toContain('<text class="pg-svg-header" x="12" y="34">focus node</text>');
  });

  it('caps the rows at the report limit and states how many results were not drawn', () => {
    const results = Array.from({ length: MAX_REPORT_RESULTS + 2 }, (_, index) =>
      result({ focus: `http://example.org/n${String(index)}` }),
    );
    const view = validationReportSvg(accepted({ conforms: false, results }));
    expect(view.drawn).toBe(MAX_REPORT_RESULTS);
    expect(view.total).toBe(MAX_REPORT_RESULTS + 2);
    expect(view.truncated).toBe(2);
    expect(view.height).toBe(794);
    expect(view.caption).toBe(
      `Validation report: ${String(MAX_REPORT_RESULTS + 2)} result(s) across ` +
        `${String(MAX_REPORT_RESULTS + 2)} focus node(s); 3 shape(s) checked. ` +
        `The diagram shows the first ${String(MAX_REPORT_RESULTS)} of ` +
        `${String(MAX_REPORT_RESULTS + 2)} result(s).`,
    );
    expect(view.svg.match(/<g class="pg-svg-row">/g)).toHaveLength(MAX_REPORT_RESULTS);
    expect(view.svg).toContain(
      `<text class="pg-svg-header" x="12" y="776">showing the first ${String(MAX_REPORT_RESULTS)} ` +
        `of ${String(MAX_REPORT_RESULTS + 2)} result(s)</text>`,
    );
  });

  it('adds the failed check count to the caption', () => {
    const view = validationReportSvg(
      accepted({
        conforms: false,
        failures: ['sh:sparql on I<http://example.org/PersonShape>: boom', 'second'],
      }),
    );
    expect(view.caption).toBe(
      'Validation report: 0 result(s) across 0 focus node(s); 3 shape(s) checked. ' +
        '2 check(s) could not be executed.',
    );
  });

  it('escapes markup and fits long labels to each column width', () => {
    const view = validationReportSvg(
      accepted({
        conforms: false,
        results: [
          result({
            focus: '<f>'.repeat(15),
            component: 'c&'.repeat(30),
            severity: 'Violation',
            sourceShape: '"q"'.repeat(20),
          }),
        ],
      }),
    );
    expect(view.svg).not.toContain('<f>');
    expect(view.svg).not.toContain('c&c&');
    expect(view.svg).not.toContain('"q"');
    expect(view.svg).toContain('&lt;f&gt;&lt;f&gt;');
    expect(view.svg).toContain('c&amp;c&amp;');
    expect(view.svg).toContain('&quot;q&quot;');
    expect(view.svg).toContain('…');
  });
});
