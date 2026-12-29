/**
 * The shared tenant rule and the readers that carry it: a credential's tenant label reaches the
 * `SourceRef` every reader hands to `cortex-io`, and an absent or blank label reads as `portal`.
 */
import { describe, expect, it } from 'vitest';

import {
  PORTAL_TENANT,
  portalTenant,
  readChunks,
  readUpload,
  convertUpload,
  readValidation,
} from '../index.js';

const TURTLE = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n';

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('portalTenant', () => {
  it('keeps a trimmed label and falls back to portal when absent or blank', () => {
    expect(portalTenant()).toBe(PORTAL_TENANT);
    expect(portalTenant('   ')).toBe(PORTAL_TENANT);
    expect(portalTenant(' acme ')).toBe('acme');
  });
});

describe('tenant threading through the readers', () => {
  it('marks an upload and a chunk reading with the caller tenant', async () => {
    const upload = await readUpload('sample.ttl', bytes(TURTLE), 'acme');
    expect(upload.ok).toBe(true);
    if (upload.ok) expect(upload.tenant).toBe('acme');

    const chunks = await readChunks('sample.ttl', bytes(TURTLE));
    expect(chunks.ok).toBe(true);
    if (chunks.ok) expect(chunks.tenant).toBe(PORTAL_TENANT);

    const marked = await readChunks('sample.ttl', bytes(TURTLE), ' acme ');
    expect(marked.ok).toBe(true);
    if (marked.ok) expect(marked.tenant).toBe('acme');
  });

  it('marks a conversion with the caller tenant', async () => {
    const converted = await convertUpload('sample.ttl', bytes(TURTLE), 'acme');
    expect(converted.ok).toBe(true);
    if (converted.ok) expect(converted.tenant).toBe('acme');
  });

  it('marks a validation reading with the caller tenant and defaults to portal', async () => {
    const shapes = { fileName: 'shapes.ttl', bytes: bytes(TURTLE) };
    const data = { fileName: 'data.ttl', bytes: bytes(TURTLE) };
    const marked = await readValidation(shapes, data, 'acme');
    expect(marked.ok).toBe(true);
    if (marked.ok) expect(marked.tenant).toBe('acme');

    const plain = await readValidation(shapes, data);
    expect(plain.ok).toBe(true);
    if (plain.ok) expect(plain.tenant).toBe(PORTAL_TENANT);
  });
});
