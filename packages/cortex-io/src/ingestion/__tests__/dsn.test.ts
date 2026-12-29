/**
 * DSN reader and adapter: connection URIs, connection strings and INI section files, parameter
 * categories, credential hiding, code-point anchoring, named refusals, chunk labels and detection
 * by hint or content.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { categoryOf, isSecretKey, looksLikeDsn, readDsn, type DsnRead } from '../text/dsn.js';
import { dsnAdapter } from '../adapters/text/dsn.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'https://example.org/source.dsn'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});

function entry() {
  if (dsnAdapter.detector === undefined || dsnAdapter.decoder === undefined) {
    throw new Error('dsn adapter fixture is incomplete');
  }
  return { detector: dsnAdapter.detector, decoder: dsnAdapter.decoder };
}

const { detector, decoder } = entry();
const ctx = { sourceHash: 'h', graph: 'g' };
const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

type Document = Extract<DsnRead, { status: 'document' }>;
function documentOf(text: string): Document {
  const read = readDsn(text);
  if (read.status !== 'document') throw new Error('expected a document');
  return read;
}
const spanText = (text: string, span: { start: number; end: number } | undefined): string =>
  span === undefined ? '' : sliceCodePoints(text, span.start, span.end);

describe('dsn keys and categories', () => {
  it('classifies credential names and fixed categories', () => {
    expect(isSecretKey('Password')).toBe(true);
    expect(isSecretKey('pwd')).toBe(true);
    expect(isSecretKey('api_key')).toBe(true);
    expect(isSecretKey('Client Secret')).toBe(true);
    expect(isSecretKey('SASL_PASSWORD')).toBe(true);
    expect(isSecretKey('user')).toBe(false);
    expect(isSecretKey('Server')).toBe(false);
    expect(categoryOf('Driver')).toBe('driver');
    expect(categoryOf('scheme')).toBe('driver');
    expect(categoryOf('Server')).toBe('location');
    expect(categoryOf('Port')).toBe('location');
    expect(categoryOf('Database')).toBe('database');
    expect(categoryOf('Initial Catalog')).toBe('database');
    expect(categoryOf('User Id')).toBe('credential');
    expect(categoryOf('password')).toBe('credential');
    expect(categoryOf('sslmode')).toBe('option');
  });
});

describe('readDsn: connection URIs', () => {
  it('reads scheme, user, hidden password, host, port, database and query parameters', () => {
    const text =
      'postgresql://app:s3cret@db.example.com:5432/analytics?sslmode=require&password=topsecret&flag&empty=';
    const read = documentOf(text);
    expect(read.form).toBe('uri');
    expect(read.sections).toEqual([]);
    expect(read.failures).toEqual([]);
    expect(
      read.parameters.map((parameter) => [
        parameter.key,
        parameter.value,
        parameter.category,
        parameter.secret,
        parameter.ordinal,
      ]),
    ).toEqual([
      ['scheme', 'postgresql', 'driver', false, 1],
      ['user', 'app', 'credential', false, 2],
      ['password', undefined, 'credential', true, 3],
      ['host', 'db.example.com', 'location', false, 4],
      ['port', '5432', 'location', false, 5],
      ['database', 'analytics', 'database', false, 6],
      ['sslmode', 'require', 'option', false, 7],
      ['password', undefined, 'credential', true, 8],
      ['flag', '', 'option', false, 9],
      ['empty', '', 'option', false, 10],
    ]);
    expect(spanText(text, read.parameters[0]?.span)).toBe('postgresql');
    expect(spanText(text, read.parameters[2]?.span)).toBe(':');
    expect(spanText(text, read.parameters[7]?.span)).toBe('password');
    expect(spanText(text, read.parameters[8]?.span)).toBe('flag');
    expect(spanText(text, read.parameters[9]?.span)).toBe('empty=');
    expect(JSON.stringify(read)).not.toContain('s3cret');
    expect(JSON.stringify(read)).not.toContain('topsecret');
  });

  it('reads JDBC, mongodb+srv, sqlite, redis and bracketed IPv6 URIs', () => {
    const jdbc = documentOf('jdbc:postgresql://host/db');
    expect(jdbc.parameters[0]).toMatchObject({ key: 'scheme', value: 'jdbc:postgresql' });
    expect(jdbc.parameters[1]).toMatchObject({ key: 'host', value: 'host' });
    expect(jdbc.parameters[2]).toMatchObject({ key: 'database', value: 'db' });

    const mongo = documentOf('mongodb+srv://u:p@cluster.example/db?retryWrites=true');
    expect(mongo.parameters[0]).toMatchObject({ key: 'scheme', value: 'mongodb+srv' });
    expect(mongo.parameters[1]).toMatchObject({ key: 'user', value: 'u' });
    expect(mongo.parameters[2]).toMatchObject({ key: 'password', secret: true });
    expect(mongo.parameters[5]).toMatchObject({ key: 'retryWrites', value: 'true' });

    const sqlite = documentOf('sqlite:///data/app.db');
    expect(sqlite.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['scheme', 'sqlite'],
      ['database', 'data/app.db'],
    ]);

    const redis = documentOf('redis://:secret@cache:6379/0');
    expect(redis.parameters.map((parameter) => [parameter.key, parameter.secret])).toEqual([
      ['scheme', false],
      ['password', true],
      ['host', false],
      ['port', false],
      ['database', false],
    ]);

    const ipv6 = documentOf('postgresql://[::1]:5432/db');
    expect(ipv6.parameters[1]).toMatchObject({ key: 'host', value: '[::1]' });
    expect(ipv6.parameters[2]).toMatchObject({ key: 'port', value: '5432' });

    const ipv6Only = documentOf('postgresql://[::1]/db');
    expect(ipv6Only.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['scheme', 'postgresql'],
      ['host', '[::1]'],
      ['database', 'db'],
    ]);
    expect(documentOf('postgresql://[bad/db').parameters[1]).toMatchObject({
      key: 'host',
      value: '[bad',
    });
  });

  it('reads user-only, empty-userinfo, empty-host, query-only and fragment URIs', () => {
    const userOnly = documentOf('postgresql://user@host/db');
    expect(userOnly.parameters.map((parameter) => parameter.key)).toEqual([
      'scheme',
      'user',
      'host',
      'database',
    ]);

    const emptyInfo = documentOf('postgresql://@host/db');
    expect(emptyInfo.parameters.map((parameter) => parameter.key)).toEqual([
      'scheme',
      'host',
      'database',
    ]);

    const portOnly = documentOf('postgresql://:5432/db');
    expect(portOnly.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['scheme', 'postgresql'],
      ['port', '5432'],
      ['database', 'db'],
    ]);

    const emptyPath = documentOf('postgresql://host/');
    expect(emptyPath.parameters.map((parameter) => parameter.key)).toEqual(['scheme', 'host']);

    const queryOnly = documentOf('postgresql://host?x=1#frag');
    expect(queryOnly.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['scheme', 'postgresql'],
      ['host', 'host'],
      ['x', '1'],
    ]);

    const fragmentOnly = documentOf('postgresql://host#frag');
    expect(fragmentOnly.parameters.map((parameter) => parameter.key)).toEqual(['scheme', 'host']);

    const userNoHost = documentOf('postgresql://user@/db');
    expect(userNoHost.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['scheme', 'postgresql'],
      ['user', 'user'],
      ['database', 'db'],
    ]);

    const spacedQuery = documentOf('postgresql://host? a=1 & b=2 ');
    expect(spacedQuery.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['scheme', 'postgresql'],
      ['host', 'host'],
      ['a', '1'],
      ['b', '2'],
    ]);
  });

  it('refuses malformed ports, empty query keys and unusable URIs by name', () => {
    const zero = documentOf('postgresql://host:0/db');
    expect(zero.failures).toEqual(['malformed port "0"']);
    expect(zero.parameters.map((parameter) => parameter.key)).toEqual([
      'scheme',
      'host',
      'database',
    ]);

    const big = documentOf('postgresql://host:70000/db');
    expect(big.failures).toEqual(['malformed port "70000"']);

    const letters = documentOf('postgresql://[::1]:abc/db');
    expect(letters.failures).toEqual(['malformed port "abc"']);
    expect(letters.parameters[1]).toMatchObject({ key: 'host', value: '[::1]' });

    const notNumeric = documentOf('postgresql://host:notnum/db');
    expect(notNumeric.failures).toEqual([]);
    expect(notNumeric.parameters[1]).toMatchObject({ key: 'host', value: 'host:notnum' });

    const query = documentOf('postgresql://host?&&a=1&=v&');
    expect(query.failures).toEqual(['uri parameter has an empty key']);
    expect(query.parameters.map((parameter) => parameter.key)).toEqual(['scheme', 'host', 'a']);

    const emptyQuery = documentOf('postgresql://host?');
    expect(emptyQuery.failures).toEqual([]);

    expect(readDsn('postgresql://')).toEqual({
      status: 'failure',
      failure: 'URI has neither a host nor a database path',
    });
    expect(readDsn('http://example.com/x')).toEqual({
      status: 'failure',
      failure: 'unsupported URI scheme "http"',
    });
    expect(readDsn('weird:foo://host')).toEqual({
      status: 'failure',
      failure: 'unsupported URI scheme "weird:foo"',
    });
  });
});

describe('readDsn: INI section files', () => {
  it('reads ODBC sections, comments, keys and hides credential values', () => {
    const text =
      '; ODBC configuration\n# generated\n\n[ODBC Data Sources]\nAnalytics=PostgreSQL Unicode\n\n' +
      '[Analytics]\nDriver=PostgreSQL Unicode\nServer=db.example.com\nPort=5432\n' +
      'Database=analytics\nUid=app\nPwd=s3cret\n';
    const read = documentOf(text);
    expect(read.form).toBe('ini');
    expect(read.sections.map((section) => section.name)).toEqual([
      'ODBC Data Sources',
      'Analytics',
    ]);
    expect(spanText(text, read.sections[0]?.span)).toBe('[ODBC Data Sources]');
    expect(
      read.parameters.map((parameter) => [
        parameter.key,
        parameter.value,
        parameter.category,
        parameter.section,
        parameter.secret,
      ]),
    ).toEqual([
      ['Analytics', 'PostgreSQL Unicode', 'option', 'ODBC Data Sources', false],
      ['Driver', 'PostgreSQL Unicode', 'driver', 'Analytics', false],
      ['Server', 'db.example.com', 'location', 'Analytics', false],
      ['Port', '5432', 'location', 'Analytics', false],
      ['Database', 'analytics', 'database', 'Analytics', false],
      ['Uid', 'app', 'credential', 'Analytics', false],
      ['Pwd', undefined, 'credential', 'Analytics', true],
    ]);
    expect(spanText(text, read.parameters[6]?.span)).toBe('Pwd');
    expect(JSON.stringify(read)).not.toContain('s3cret');
    expect(read.failures).toEqual([]);
  });

  it('refuses malformed INI lines by name while the rest decodes', () => {
    const text = '[]\n[Bad\nplain line\n=value\nEmpty=\n[Good]\nKey=\n';
    const read = documentOf(text);
    expect(read.sections.map((section) => section.name)).toEqual(['Good']);
    expect(read.failures).toEqual([
      'empty section name',
      'ini line has no "="',
      'ini line has no "="',
      'ini parameter has an empty key',
    ]);
    expect(read.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['Empty', ''],
      ['Key', ''],
    ]);
    expect(read.parameters[0]?.section).toBeUndefined();
  });

  it('trims surrounding whitespace from section headers and parameter lines', () => {
    const read = documentOf('  [S]  \n  Key = v  \n');
    expect(read.sections.map((section) => section.name)).toEqual(['S']);
    expect(read.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['Key', 'v'],
    ]);
    expect(read.parameters[0]?.span).toEqual({ start: 10, end: 17 });
  });

  it('reports an INI file with an invalid first header line as a failure', () => {
    expect(readDsn('[Bad\nline')).toEqual({
      status: 'failure',
      failure: 'not a data source descriptor',
    });
  });
});

describe('readDsn: connection strings', () => {
  it('reads braced, quoted and plain values and hides credential values', () => {
    const text =
      'Driver={ODBC Driver 17 for SQL Server};Server=db.example.com;Database=analytics;' +
      'Uid=app;Pwd=s3cret;Encrypt=yes;';
    const read = documentOf(text);
    expect(read.form).toBe('string');
    expect(
      read.parameters.map((parameter) => [
        parameter.key,
        parameter.value,
        parameter.category,
        parameter.secret,
      ]),
    ).toEqual([
      ['Driver', 'ODBC Driver 17 for SQL Server', 'driver', false],
      ['Server', 'db.example.com', 'location', false],
      ['Database', 'analytics', 'database', false],
      ['Uid', 'app', 'credential', false],
      ['Pwd', undefined, 'credential', true],
      ['Encrypt', 'yes', 'option', false],
    ]);
    expect(spanText(text, read.parameters[4]?.span)).toBe('Pwd');
    expect(JSON.stringify(read)).not.toContain('s3cret');
    expect(read.failures).toEqual([]);
  });

  it('unquotes braces, escaped braces, double and single quotes', () => {
    const text =
      'Server="my;server";Application Name=\'My App\';Note={a}}b};' +
      'Other="say ""hi""";Plain=a;Short=ab;Odd="a"b';
    const read = documentOf(text);
    expect(read.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['Server', 'my;server'],
      ['Application Name', 'My App'],
      ['Note', 'a}b'],
      ['Other', 'say "hi"'],
      ['Plain', 'a'],
      ['Short', 'ab'],
      ['Odd', '"a"b'],
    ]);
    expect(read.failures).toEqual([]);
  });

  it('refuses malformed segments, empty keys, unclosed braces and unclosed quotes', () => {
    const segments = documentOf('Server=db;;bare;=empty;Key=');
    expect(segments.failures).toEqual([
      'connection string segment has no "="',
      'connection string parameter has an empty key',
    ]);
    expect(segments.parameters.map((parameter) => [parameter.key, parameter.value])).toEqual([
      ['Server', 'db'],
      ['Key', ''],
    ]);

    const brace = documentOf('Key={abc;Server=db');
    expect(brace.failures).toEqual(['unclosed brace in value']);
    expect(brace.parameters).toEqual([]);

    const quote = documentOf("Key='abc;Server=db");
    expect(quote.failures).toEqual(['unclosed quote in value']);
    expect(quote.parameters).toEqual([]);

    const double = documentOf('Key="abc');
    expect(double.failures).toEqual(['unclosed quote in value']);
  });
});

describe('readDsn: dispatch and emptiness', () => {
  it('reads an empty source as empty and a non-descriptor as a failure', () => {
    expect(readDsn('  \n\t')).toEqual({ status: 'empty' });
    expect(readDsn('plain text')).toEqual({
      status: 'failure',
      failure: 'not a data source descriptor',
    });
    expect(readDsn('; only a comment')).toEqual({
      status: 'failure',
      failure: 'not a data source descriptor',
    });
    expect(readDsn('postgresql://host\nsecond line')).toEqual({
      status: 'failure',
      failure: 'not a data source descriptor',
    });
  });

  it('classifies detection by scheme, recognised key or ODBC section only', () => {
    expect(looksLikeDsn('postgresql://host/db')).toBe(true);
    expect(looksLikeDsn('[ODBC Data Sources]\nMyDSN=SQL Server')).toBe(true);
    expect(looksLikeDsn('[app]\nServer=db.example.com')).toBe(true);
    expect(looksLikeDsn('color=blue')).toBe(false);
    expect(looksLikeDsn('[settings]\ncolor=blue')).toBe(false);
    expect(looksLikeDsn('http://example.com/x')).toBe(false);
    expect(looksLikeDsn('just plain text')).toBe(false);
    expect(looksLikeDsn('   ')).toBe(false);
    expect(looksLikeDsn('Server=db.example.com;Database=analytics')).toBe(true);
    expect(looksLikeDsn('---\nnote: password = not a descriptor\n')).toBe(false);
    expect(looksLikeDsn(`${'password'}${'a'.repeat(60)}=x`)).toBe(false);
  });
});

describe('dsn adapter and registry', () => {
  it('decodes an INI file into section and parameter chunks labelled without secrets', () => {
    const text = '[Analytics]\nServer=db.example.com\nPwd=s3cret\n';
    const outcome = decode(text);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['section-1', 'param-1', 'param-2']);
    expect(outcome.chunks.map((chunk) => chunk.kind)).toEqual(['block', 'symbol', 'symbol']);
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(spanText(text, chunk.span));
    }
    expect(outcome.chunks[0]?.labels).toEqual({
      dsnElement: 'section',
      dsnSection: 'Analytics',
    });
    expect(outcome.chunks[1]?.labels).toEqual({
      dsnElement: 'parameter',
      dsnForm: 'ini',
      dsnKey: 'Server',
      dsnCategory: 'location',
      dsnValue: 'db.example.com',
      dsnSection: 'Analytics',
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      dsnElement: 'parameter',
      dsnForm: 'ini',
      dsnKey: 'Pwd',
      dsnCategory: 'credential',
      dsnSecret: 'present',
      dsnSection: 'Analytics',
    });
    expect(JSON.stringify(outcome)).not.toContain('s3cret');
    expect(outcome.refusals).toEqual([]);
  });

  it('decodes a URI into parameter chunks without any credential text', () => {
    const text = 'postgresql://app:s3cret@db.example.com:5432/analytics';
    const outcome = decode(text);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'param-1',
      'param-2',
      'param-3',
      'param-4',
      'param-5',
      'param-6',
    ]);
    expect(outcome.chunks[2]?.text).toBe(':');
    expect(outcome.chunks[2]?.labels).toEqual({
      dsnElement: 'parameter',
      dsnForm: 'uri',
      dsnKey: 'password',
      dsnCategory: 'credential',
      dsnSecret: 'present',
    });
    expect(outcome.chunks[5]?.labels).toEqual({
      dsnElement: 'parameter',
      dsnForm: 'uri',
      dsnKey: 'database',
      dsnCategory: 'database',
      dsnValue: 'analytics',
    });
    expect(JSON.stringify(outcome)).not.toContain('s3cret');
  });

  it('maps empty sources, failures and per-parameter refusals', () => {
    expect(decode('   ')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'dsn source has no content' }],
    });
    expect(decode('plain text')).toEqual({
      chunks: [],
      refusals: [{ reason: 'decode-failed', detail: 'dsn: not a data source descriptor' }],
    });
    const partial = decode('Server=db;bare');
    expect(partial.chunks.map((chunk) => chunk.id)).toEqual(['param-1']);
    expect(partial.refusals).toEqual([
      { reason: 'decode-failed', detail: 'dsn: connection string segment has no "="' },
    ]);
  });

  it('detects by hint or content and registers as a built-in format', async () => {
    const probe = (text: string, hint: Record<string, string> = {}) =>
      detector.probe(bytesOf(text), hint);
    expect(probe('postgresql://host/db')).toMatchObject({
      ok: true,
      formatId: 'dsn',
      confidence: 0.95,
    });
    expect(probe('x', { fileName: 'a.dsn' })).toMatchObject({ ok: true, confidence: 0.97 });
    expect(probe('x', { fileName: 'odbc.ini' })).toMatchObject({ ok: true, confidence: 0.97 });
    expect(probe('x', { formatHint: 'dsn' })).toMatchObject({ ok: true, confidence: 0.97 });
    expect(probe('color=blue')).toMatchObject({ ok: false });
    expect(probe('')).toMatchObject({ ok: false });

    const registry = createBuiltinRegistry();
    expect(registry.resolve('dsn', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'dsn')).toEqual({
      formatId: 'dsn',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.capabilities()).toHaveLength(42);
    expect(registry.detectors().map((row) => row.id)).toContain('dsn-detector');

    const sniffed = await ingest(
      { uri: 'upload.bin', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('postgresql://host/db') },
    );
    expect(sniffed.ok).toBe(true);
    if (sniffed.ok) expect(sniffed.bundle.formatId).toBe('dsn');

    const named = await ingest(
      { uri: 'warehouse.dsn', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('[settings]\ncolor=blue') },
    );
    expect(named.ok).toBe(true);
    if (named.ok) expect(named.bundle.formatId).toBe('dsn');
  });
});
