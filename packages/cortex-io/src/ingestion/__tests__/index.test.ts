/**
 * The barrel: importing it is what proves every entry surface resolves.
 */
import { describe, expect, it } from 'vitest';
import * as barrel from '../index.js';

describe('package barrel', () => {
  it('resolves the runtime surface', () => {
    expect(typeof barrel.ingest).toBe('function');
    expect(typeof barrel.createRegistry).toBe('function');
    expect(typeof barrel.createBuiltinRegistry).toBe('function');
    expect(typeof barrel.sourceHash).toBe('function');
    expect(typeof barrel.anchorFor).toBe('function');
    expect(typeof barrel.checkSpanText).toBe('function');
    expect(typeof barrel.profileTable).toBe('function');
    expect(typeof barrel.splitLines).toBe('function');
    expect(barrel.csvAdapter.decoder).toBeDefined();
    expect(barrel.jsonlAdapter.decoder).toBeDefined();
    expect(barrel.markdownAdapter.decoder).toBeDefined();
    expect(barrel.transcriptAdapter.decoder).toBeDefined();
    expect(barrel.htmlAdapter.decoder).toBeDefined();
    expect(barrel.docxAdapter.decoder).toBeDefined();
    expect(barrel.xlsxAdapter.decoder).toBeDefined();
    expect(barrel.pdfAdapter.decoder).toBeDefined();
    expect(barrel.parquetAdapter.decoder).toBeDefined();
    expect(barrel.sqlAdapter.decoder).toBeDefined();
    expect(barrel.turtleAdapter.decoder).toBeDefined();
    expect(barrel.trigAdapter.decoder).toBeDefined();
    expect(barrel.rdfxmlAdapter.decoder).toBeDefined();
    expect(barrel.jsonldAdapter.decoder).toBeDefined();
    expect(barrel.rdfaAdapter.decoder).toBeDefined();
    expect(barrel.srxAdapter.decoder).toBeDefined();
    expect(barrel.srjAdapter.decoder).toBeDefined();
    expect(barrel.sparqlCsvAdapter.decoder).toBeDefined();
    expect(barrel.sparqlTsvAdapter.decoder).toBeDefined();
    expect(barrel.ntriplesAdapter.decoder).toBeDefined();
    expect(barrel.nquadsAdapter.decoder).toBeDefined();
    expect(barrel.oboAdapter.decoder).toBeDefined();
    expect(barrel.xmlAdapter.decoder).toBeDefined();
    expect(barrel.emlAdapter.decoder).toBeDefined();
  });
});
