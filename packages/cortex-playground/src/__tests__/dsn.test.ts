/**
 * DSN readings: the label projection over decoder chunks, every malformed label and descriptor
 * shape it refuses by name, and the end-to-end reading of a DSN upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { dsnOf, readDsn } from '../index.js';

function chunk(id: string, labels?: Record<string, string>): NormalisedChunk {
  return {
    id,
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
  };
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function section(
  extra: Record<string, string | undefined> = {},
  id = 'section-1',
): NormalisedChunk {
  const labels: Record<string, string> = {};
  const base: Record<string, string | undefined> = {
    dsnElement: 'section',
    dsnSection: 'ODBC Data Sources',
    ...extra,
  };
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return chunk(id, labels);
}

function parameter(
  extra: Record<string, string | undefined> = {},
  id = 'param-1',
): NormalisedChunk {
  const labels: Record<string, string> = {};
  const base: Record<string, string | undefined> = {
    dsnElement: 'parameter',
    dsnForm: 'ini',
    dsnKey: 'Driver',
    dsnCategory: 'driver',
    dsnValue: '{PostgreSQL}',
    ...extra,
  };
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return chunk(id, labels);
}

describe('dsnOf', () => {
  it('projects sections, parameters and foreign chunks', () => {
    const projection = dsnOf([
      chunk('plain'),
      chunk('empty-labels', {}),
      section(),
      parameter({ dsnSection: 'ODBC Data Sources' }),
      parameter(
        {
          dsnForm: 'string',
          dsnKey: 'Pwd',
          dsnCategory: 'credential',
          dsnValue: undefined,
          dsnSecret: 'present',
        },
        'param-2',
      ),
      parameter(
        { dsnForm: 'uri', dsnKey: 'empty', dsnCategory: 'option', dsnValue: '' },
        'param-3',
      ),
    ]);
    expect(projection).toEqual({
      otherChunks: 2,
      sections: [{ ordinal: 1, name: 'ODBC Data Sources' }],
      parameters: [
        {
          ordinal: 1,
          form: 'ini',
          key: 'Driver',
          category: 'driver',
          secret: false,
          value: '{PostgreSQL}',
          section: 'ODBC Data Sources',
        },
        { ordinal: 2, form: 'string', key: 'Pwd', category: 'credential', secret: true },
        { ordinal: 3, form: 'uri', key: 'empty', category: 'option', secret: false, value: '' },
      ],
    });
    expect(dsnOf([])).toEqual({ sections: [], parameters: [], otherChunks: 0 });
  });

  it('refuses unknown elements and malformed sections', () => {
    expect(errorOf(() => dsnOf([chunk('x', { dsnElement: 'dsn' })]))).toBe(
      'dsnOf received unknown dsnElement "dsn"',
    );
    expect(errorOf(() => dsnOf([section({ dsnSection: undefined })]))).toBe(
      'dsnOf received a malformed dsnSection',
    );
    expect(errorOf(() => dsnOf([section({ dsnSection: ' ' })]))).toBe(
      'dsnOf received a malformed dsnSection',
    );
    expect(errorOf(() => dsnOf([section({}, 'section-0')]))).toBe(
      'dsnOf received a malformed section id',
    );
    expect(errorOf(() => dsnOf([section(), section()]))).toBe(
      'dsnOf received duplicate section ordinal "1"',
    );
  });

  it('refuses malformed parameters, secret shapes and duplicate ordinals', () => {
    expect(errorOf(() => dsnOf([parameter({ dsnForm: undefined })]))).toBe(
      'dsnOf received a parameter with an unknown dsnForm',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnForm: 'odbc' })]))).toBe(
      'dsnOf received a parameter with an unknown dsnForm',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnKey: undefined })]))).toBe(
      'dsnOf received a malformed dsnKey',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnKey: ' ' })]))).toBe(
      'dsnOf received a malformed dsnKey',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnCategory: undefined })]))).toBe(
      'dsnOf received a parameter with an unknown dsnCategory',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnCategory: 'other' })]))).toBe(
      'dsnOf received a parameter with an unknown dsnCategory',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnValue: undefined, dsnSecret: 'yes' })]))).toBe(
      'dsnOf received a malformed dsnSecret',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnSecret: 'present' })]))).toBe(
      'dsnOf received a malformed dsnSecret',
    );
    expect(
      errorOf(() =>
        dsnOf([
          parameter({
            dsnCategory: 'option',
            dsnValue: undefined,
            dsnSecret: 'present',
          }),
        ]),
      ),
    ).toBe('dsnOf received a secret parameter outside the credential category');
    expect(errorOf(() => dsnOf([parameter({ dsnValue: undefined })]))).toBe(
      'dsnOf received a parameter without a dsnValue',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnValue: 5 as unknown as string })]))).toBe(
      'dsnOf received a malformed dsnValue',
    );
    expect(errorOf(() => dsnOf([parameter({ dsnSection: ' ' })]))).toBe(
      'dsnOf received a malformed dsnSection',
    );
    expect(errorOf(() => dsnOf([parameter({}, 'param-0')]))).toBe(
      'dsnOf received a malformed parameter id',
    );
    expect(errorOf(() => dsnOf([parameter(), parameter()]))).toBe(
      'dsnOf received duplicate parameter ordinal "1"',
    );
  });
});

describe('readDsn', () => {
  it('reads a connection URI and keeps every credential value out of the reading', async () => {
    const reading = await readDsn('conn.dsn', bytesOf('postgresql://user:topsecret@host:5432/db'));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.fileName).toBe('conn.dsn');
    expect(reading.formatId).toBe('dsn');
    const password = reading.parameters.find((item) => item.key === 'password');
    expect(password).toMatchObject({
      form: 'uri',
      key: 'password',
      category: 'credential',
      secret: true,
    });
    expect(password?.value).toBeUndefined();
    expect(JSON.stringify(reading)).not.toContain('topsecret');
    expect(reading.otherChunks).toBe(0);
  });

  it('reads an ODBC INI upload with its sections and parameters', async () => {
    const reading = await readDsn(
      'odbc.dsn',
      bytesOf('[ODBC Data Sources]\nWarehouse=PostgreSQL\n[Warehouse]\nDriver={PostgreSQL}\n'),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.sections.map((item) => item.name)).toEqual(['ODBC Data Sources', 'Warehouse']);
    expect(reading.parameters).toHaveLength(2);
  });

  it('keeps decoder refusals for a malformed descriptor', async () => {
    const refused = await readDsn('bad.dsn', bytesOf('postgresql://'));
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.refusals[0]?.reason).toBe('decode-failed');
    expect(refused.refusals[0]?.detail.startsWith('dsn: ')).toBe(true);
  });

  it('rejects a blank file name like the other structured readers', async () => {
    await expect(readDsn(' ', bytesOf('x'))).rejects.toThrow('readDsn needs a non-blank file name');
  });
});
