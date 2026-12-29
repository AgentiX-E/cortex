/**
 * The studio pages: the two no-script forms that post multipart uploads, the denying form policy
 * that still lets them submit to this origin, and the escaped 422 error page.
 */
import { createBuiltinRegistry, exportMetadata } from '@agentix-e/cortex-io';
import { describe, expect, it } from 'vitest';
import {
  STUDIO_CSP,
  renderBiopaxFormPage,
  renderClifFormPage,
  renderOkfFormPage,
  renderR2rmlFormPage,
  renderRifFormPage,
  renderRulemlFormPage,
  renderWikitextFormPage,
  renderDsnFormPage,
  renderShapesFormPage,
  renderStudioErrorPage,
  renderStudioPage,
  renderSwrlFormPage,
  renderVocabularyFormPage,
  renderXtmFormPage,
} from '../index.js';

describe('renderStudioPage', () => {
  it('renders two multipart forms that post to this origin and loads no script', () => {
    const html = renderStudioPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${STUDIO_CSP}">`);
    expect(STUDIO_CSP).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
    );
    expect(html).not.toContain('<script');
    expect(html.match(/enctype="multipart\/form-data"/g)).toHaveLength(2);
    expect(html).toContain('method="post" action="/upload" enctype="multipart/form-data"');
    expect(html).toContain('method="post" action="/convert" enctype="multipart/form-data"');
    expect(html.match(/<input type="file" name="file" required>/g)).toHaveLength(2);
    expect(html).toContain('<select name="format">');
    expect(html).toContain('<input type="text" name="variant"');
    expect(html).toContain('<option value="">auto (first format for the input kind)</option>');
    expect(html).toContain('<a href="/">Capability map</a>');
    expect(html).toContain('<a href="/vocabulary">SKOS vocabulary</a>');
    expect(html).toContain('<a href="/shapes">SHACL shapes</a>');
    expect(html).toContain('<a href="/okf">OKF concept</a>');
    expect(html).toContain('<a href="/r2rml">R2RML mapping</a>');
    expect(html).toContain('<a href="/rif">RIF rules</a>');
    expect(html).toContain('<a href="/swrl">SWRL rules</a>');
    expect(html).toContain('<a href="/xtm">XTM topic map</a>');
    expect(html).toContain('<a href="/clif">Common Logic</a>');
    expect(html).toContain('<a href="/biopax">BioPAX</a>');
    expect(html).toContain('<a href="/ruleml">RuleML</a>');
    expect(html).toContain('<a href="/wikitext">Wikitext</a>');
    expect(html).toContain('<a href="/dsn">DSN</a>');
  });

  it('offers exactly the export formats the exporter answers', () => {
    const html = renderStudioPage();
    for (const row of exportMetadata()) {
      expect(html).toContain(`<option value="${row.format}">${row.format}</option>`);
    }
    expect(html.match(/<option value="/g)).toHaveLength(exportMetadata().length + 1);
  });

  it('lists every built-in input format without script', () => {
    const html = renderStudioPage();
    const list = /<ul class="pg-formats">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
    const expected = createBuiltinRegistry()
      .capabilities()
      .map((row) => row.formatId);
    expect(list.match(/<li>/g)).toHaveLength(expected.length);
    for (const formatId of expected) {
      expect(list).toContain(`<li>${formatId}</li>`);
    }
    expect(list).toContain('<li>rdfa</li>');
    expect(html).not.toContain('<script');
  });

  it('accepts a custom input format list and escapes it', () => {
    const html = renderStudioPage({ inputFormats: ['turtle', '<b>bad</b>'] });
    expect(html).toContain('<li>turtle</li>');
    expect(html).toContain('<li>&lt;b&gt;bad&lt;/b&gt;</li>');
    expect(html).not.toContain('<li>rdfa</li>');
    expect(html).not.toContain('<b>bad</b>');
  });

  it('accepts a custom format list and escapes it', () => {
    const html = renderStudioPage({ formats: ['turtle', '<script>'] });
    expect(html).toContain('<option value="turtle">turtle</option>');
    expect(html).toContain('<option value="&lt;script&gt;">&lt;script&gt;</option>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<option value="csv">');
  });
});

describe('renderStudioErrorPage', () => {
  it('renders the refusal as escaped text with a link back to the studio', () => {
    const html = renderStudioErrorPage('convert refused: <bad> & "worse"');
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>Conversion refused</h1>');
    expect(html).toContain('convert refused: &lt;bad&gt; &amp; &quot;worse&quot;');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderVocabularyFormPage', () => {
  it('renders one multipart form posting to /vocabulary without script', () => {
    const html = renderVocabularyFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>SKOS vocabulary</h1>');
    expect(html).toContain('method="post" action="/vocabulary" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read vocabulary</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderShapesFormPage', () => {
  it('renders one multipart form posting to /shapes without script', () => {
    const html = renderShapesFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>SHACL shapes</h1>');
    expect(html).toContain('method="post" action="/shapes" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read shapes</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderOkfFormPage', () => {
  it('renders one multipart form posting to /okf without script', () => {
    const html = renderOkfFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>OKF concept</h1>');
    expect(html).toContain('method="post" action="/okf" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read OKF concept</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderR2rmlFormPage', () => {
  it('renders one multipart form posting to /r2rml with a file and optional tables', () => {
    const html = renderR2rmlFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>R2RML mapping</h1>');
    expect(html).toContain('method="post" action="/r2rml" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<input type="file" name="tables" multiple>');
    expect(html).toContain('<button type="submit">Read R2RML mapping</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderRifFormPage', () => {
  it('renders one multipart form posting to /rif without script', () => {
    const html = renderRifFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>RIF rules</h1>');
    expect(html).toContain('method="post" action="/rif" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read RIF rules</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderSwrlFormPage', () => {
  it('renders one multipart form posting to /swrl without script', () => {
    const html = renderSwrlFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>SWRL rules</h1>');
    expect(html).toContain('method="post" action="/swrl" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read SWRL rules</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderXtmFormPage', () => {
  it('renders one multipart form posting to /xtm without script', () => {
    const html = renderXtmFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>XTM topic map</h1>');
    expect(html).toContain('method="post" action="/xtm" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read topic map</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderClifFormPage', () => {
  it('renders one multipart form posting to /clif without script', () => {
    const html = renderClifFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>Common Logic</h1>');
    expect(html).toContain('method="post" action="/clif" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read Common Logic</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderBiopaxFormPage', () => {
  it('renders one multipart form posting to /biopax without script', () => {
    const html = renderBiopaxFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>BioPAX pathway</h1>');
    expect(html).toContain('method="post" action="/biopax" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read BioPAX</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderRulemlFormPage', () => {
  it('renders one multipart form posting to /ruleml without script', () => {
    const html = renderRulemlFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>RuleML rules</h1>');
    expect(html).toContain('Upload a RuleML document (Deliberation RuleML XML)');
    expect(html).toContain('method="post" action="/ruleml" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read RuleML</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderWikitextFormPage', () => {
  it('renders one multipart form posting to /wikitext without script', () => {
    const html = renderWikitextFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>Wikitext page</h1>');
    expect(html).toContain('Upload a MediaWiki wikitext page');
    expect(html).toContain('method="post" action="/wikitext" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read Wikitext</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});

describe('renderDsnFormPage', () => {
  it('renders one multipart form posting to /dsn without script', () => {
    const html = renderDsnFormPage();
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`content="${STUDIO_CSP}"`);
    expect(html).not.toContain('<script');
    expect(html).toContain('<h1>DSN descriptor</h1>');
    expect(html).toContain('credential values stay withheld');
    expect(html).toContain('method="post" action="/dsn" enctype="multipart/form-data"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Read DSN</button>');
    expect(html).toContain('<a href="/studio">Back to the studio</a>');
  });
});
