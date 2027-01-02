/**
 * The RDF 1.2 workbench page: the summary panel, the escaped term lists, the export blocks, the
 * refused reading, the form page and the component-refusal path.
 */
import { describe, expect, it } from 'vitest';

import type { Rdf12Accepted, Rdf12Reading, Rdf12Refused } from '../rdf12.js';
import { rdf12Component } from '../rdf12-view.js';
import { renderRdf12FormPage, renderRdf12Page } from '../portal.js';

function accepted(overrides: Partial<Rdf12Accepted> = {}): Rdf12Accepted {
  return {
    ok: true,
    fileName: 'sample.ttl',
    formatId: 'turtle',
    statements: 2,
    version: '1.2',
    tripleTerms: ['<<( <http://example.org/a> <http://example.org/p> "chat"@en--ltr )>>'],
    directionals: ['"chat"@en--ltr'],
    tripleOccurrences: 2,
    directionalOccurrences: 1,
    exports: [
      { id: 'ntriples', format: 'ntriples', variant: 'standard', text: '<a> <b> <c> .\n' },
      {
        id: 'canonical-ntriples',
        format: 'ntriples',
        variant: 'canonical',
        text: '<a> <b> "x\\u0001" .\n',
      },
    ],
    diffs: [
      {
        format: 'ntriples',
        standardLines: 2,
        canonicalLines: 1,
        sharedLines: 1,
        onlyStandard: { count: 1, sample: ['VERSION "1.2"'] },
        onlyCanonical: { count: 0, sample: [] },
      },
      {
        format: 'nquads',
        standardLines: 0,
        canonicalLines: 0,
        sharedLines: 0,
        onlyStandard: { count: 0, sample: [] },
        onlyCanonical: { count: 0, sample: [] },
      },
    ],
    ...overrides,
  };
}

function refused(overrides: Partial<Rdf12Refused> = {}): Rdf12Refused {
  return {
    ok: false,
    fileName: 'rows.csv',
    refusals: [{ reason: 'not-graph', detail: 'csv decoded to a table upload; reads a graph' }],
    ...overrides,
  };
}

describe('renderRdf12Page', () => {
  it('prints the summary, the escaped term spellings and the export blocks', () => {
    const html = renderRdf12Page(accepted());
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<h1>RDF 1.2 workbench</h1>');
    expect(html).toContain('sample.ttl');
    expect(html).toContain('Triple terms');
    expect(html).toContain('&lt;&lt;( &lt;http://example.org/a&gt;');
    expect(html).toContain('Directional language-tagged strings');
    expect(html).toContain('&quot;chat&quot;@en--ltr');
    expect(html).toContain('Canonical N-Triples (canonical variant)');
    expect(html).toContain('variant <code>canonical</code>');
    expect(html).toContain('<pre class="pg-converted">&lt;a&gt; &lt;b&gt; &lt;c&gt; .');
    expect(html).not.toContain('<script');
  });

  it('prints the standard-versus-canonical diff table and the sample lines it carries', () => {
    const html = renderRdf12Page(accepted());
    expect(html).toContain('<h2>Standard versus canonical</h2>');
    expect(html).toContain('<table class="pg-table">');
    expect(html).toContain('<tr><td>ntriples</td><td>2</td><td>1</td><td>1</td><td>1</td>');
    expect(html).toContain('Only in standard ntriples (1 line(s))');
    expect(html).toContain('<code>VERSION &quot;1.2&quot;</code>');
    expect(html).not.toContain('Only in canonical ntriples');
    expect(html).not.toContain('Only in standard nquads');
  });

  it('prints the diff table without sample sections when the spellings agree', () => {
    const zero = {
      format: 'ntriples' as const,
      standardLines: 1,
      canonicalLines: 1,
      sharedLines: 1,
      onlyStandard: { count: 0, sample: [] },
      onlyCanonical: { count: 0, sample: [] },
    };
    const html = renderRdf12Page(accepted({ diffs: [zero] }));
    expect(html).toContain('<h2>Standard versus canonical</h2>');
    expect(html).not.toContain('Only in standard');
    expect(html).not.toContain('Only in canonical');
  });

  it('prints no term section for an RDF 1.1 graph and the version badge for a 1.2-basic one', () => {
    const plain = renderRdf12Page(
      accepted({
        version: undefined,
        tripleTerms: [],
        directionals: [],
        tripleOccurrences: 0,
        directionalOccurrences: 0,
      }),
    );
    expect(plain).not.toContain('Triple terms');
    expect(plain).not.toContain('Directional language-tagged strings');
    expect(plain).toContain('RDF 1.1 graph');
    const basic = renderRdf12Page(accepted({ version: '1.2-basic' }));
    expect(basic).toContain('needs 1.2-basic');
  });

  it('prints the refusal list for a refused upload', () => {
    const html = renderRdf12Page(refused());
    expect(html).toContain('The upload did not decode into an RDF graph.');
    expect(html).toContain('<li class="pg-refusal">not-graph: ');
    expect(html).not.toContain('<h2>Exports</h2>');
    expect(html).not.toContain('<script');
  });

  it('throws when the component tree is refused, naming the path', () => {
    expect(() => renderRdf12Page(accepted({ formatId: 'bad<format' }))).toThrow(
      'portal refused the RDF 1.2 view: root.children[0].props.value',
    );
  });
});

describe('renderRdf12FormPage', () => {
  it('renders the no-script multipart form posting to /rdf12', () => {
    const html = renderRdf12FormPage();
    expect(html).toContain('<h1>RDF 1.2 workbench</h1>');
    expect(html).toContain('method="post" action="/rdf12"');
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toContain('name="file"');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain('<script');
  });
});

describe('rdf12Component', () => {
  it('reports counts, the required version and presence badges', () => {
    const tree = JSON.stringify(rdf12Component(accepted()));
    expect(tree).toContain('"label":"required version","value":"1.2"');
    expect(tree).toContain('"text":"needs 1.2"');
    expect(tree).toContain('"text":"triple terms present"');
    expect(tree).toContain('"text":"directions present"');
    expect(tree).toContain('"label":"triple terms","value":"2"');
    expect(tree).toContain('"label":"exports","value":"2"');
    expect(tree).toContain('"label":"differences ntriples","value":"1 / 0"');
    expect(tree).toContain('"label":"differences nquads","value":"0 / 0"');
    const plain = JSON.stringify(
      rdf12Component(
        accepted({
          version: undefined,
          tripleOccurrences: 0,
          directionalOccurrences: 0,
        }),
      ),
    );
    expect(plain).toContain('"value":"1.1"');
    expect(plain).toContain('"text":"RDF 1.1 graph"');
    expect(plain).not.toContain('triple terms present');
    const refusal = rdf12Component(refused() as Rdf12Reading);
    expect(JSON.stringify(refusal)).toContain('"text":"refused: not-graph"');
  });
});
