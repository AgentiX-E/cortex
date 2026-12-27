/**
 * A multipart/form-data reader for the studio's no-script forms.
 *
 * ## Why this exists
 *
 * The studio page posts a file with the plain HTML form encoding `multipart/form-data`, because
 * that is what a browser sends when the form has `<input type="file">` and no script is allowed to
 * read the file into JSON. Node's built-in HTTP surface only gives the raw request stream, so the
 * server needs a reader that splits the stream on the boundary the request's `Content-Type` names
 * and pulls `name`, `filename` and the part bytes out of every `Content-Disposition` header.
 *
 * ## Why it is strict
 *
 * The input is untrusted request bytes. The reader refuses a content type that is not
 * `multipart/form-data` with a boundary, a boundary longer than RFC 2046's 70 characters, a body
 * that does not open with the boundary, a missing closing boundary, trailing content after it, a
 * part that is not delimited by CRLF on both sides, a part with no or malformed headers, a
 * disposition that is not `form-data`, and a part without a name. Each refusal is a detail string
 * the route maps to HTTP 400. Working in a latin1 string keeps every byte one character so binary
 * payloads survive the split unchanged; only the part bytes are turned back into a `Uint8Array`.
 */

/** One part of a multipart body: its form name, optional file name and raw bytes. */
export type MultipartPart = {
  readonly name: string;
  readonly fileName?: string;
  readonly contentType?: string;
  readonly bytes: Uint8Array;
};

/** The outcome of reading a multipart body: the parts, or why the body is not multipart. */
export type MultipartReading =
  | { readonly ok: true; readonly parts: readonly MultipartPart[] }
  | { readonly ok: false; readonly detail: string };

const CRLF = '\r\n';
const MAX_BOUNDARY_LENGTH = 70;

function refused(detail: string): MultipartReading {
  return { ok: false, detail };
}

function latin1Of(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return out;
}

function bytesOfLatin1(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index);
  return bytes;
}

/** The boundary parameter of a `multipart/form-data` content type, quoted or bare. */
function boundaryOf(contentType: string): string | undefined {
  const semicolon = contentType.indexOf(';');
  const media = semicolon === -1 ? contentType : contentType.slice(0, semicolon);
  if (media.trim().toLowerCase() !== 'multipart/form-data') return undefined;
  const parameters = semicolon === -1 ? [] : contentType.slice(semicolon + 1).split(';');
  for (const parameter of parameters) {
    const match = /^\s*boundary=(?:"([^"]+)"|([^\s;]+))\s*$/i.exec(parameter);
    if (match !== null) return match[1] ?? match[2];
  }
  return undefined;
}

/** One quoted parameter of a `Content-Disposition` value, with backslash escapes removed. */
function dispositionParameter(parameters: string, key: string): string | undefined {
  const pattern = new RegExp(`(?:^|;)\\s*${key}="((?:[^"\\\\]|\\\\.)*)"`, 'i');
  const match = pattern.exec(parameters);
  if (match === null) return undefined;
  return (match[1] as string).replace(/\\(.)/g, '$1');
}

type PartHeaders = {
  readonly name: string;
  readonly fileName?: string;
  readonly contentType?: string;
};

function headersOf(headerBlock: string): PartHeaders | string {
  let disposition: string | undefined;
  let contentType: string | undefined;
  for (const line of headerBlock.split(CRLF)) {
    const colon = line.indexOf(':');
    if (colon <= 0) return 'a part header is malformed';
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === 'content-disposition') disposition = value;
    else if (name === 'content-type') contentType = value;
  }
  if (disposition === undefined) return 'a part has no content-disposition header';
  const dispositionMatch = /^form-data\b[ \t]*;?(.*)$/i.exec(disposition);
  if (dispositionMatch === null) return 'a part content-disposition is not form-data';
  const parameters = dispositionMatch[1] as string;
  const name = dispositionParameter(parameters, 'name');
  if (name === undefined || name === '') return 'a part has no form-data name';
  const fileName = dispositionParameter(parameters, 'filename');
  return {
    name,
    ...(fileName === undefined ? {} : { fileName }),
    ...(contentType === undefined || contentType === '' ? {} : { contentType }),
  };
}

/**
 * Read a `multipart/form-data` request body into its parts.
 *
 * `contentType` is the request's `Content-Type` header; `body` is the complete request body. A
 * malformed body is a refusal, never a throw: a caller answers it with HTTP 400.
 */
export function parseMultipart(
  contentType: string | undefined,
  body: Uint8Array,
): MultipartReading {
  if (contentType === undefined || contentType.trim() === '') {
    return refused('content type must be multipart/form-data');
  }
  const boundary = boundaryOf(contentType);
  if (boundary === undefined) {
    return refused('content type is not multipart/form-data with a boundary');
  }
  if (boundary.length > MAX_BOUNDARY_LENGTH) {
    return refused('boundary is longer than 70 characters');
  }
  const delimiter = `--${boundary}`;
  const text = latin1Of(body);
  if (!text.startsWith(delimiter)) return refused('body does not start with the boundary');
  const segments = text.split(delimiter);
  const last = segments[segments.length - 1] as string;
  if (!last.startsWith('--')) return refused('closing boundary is missing');
  if (last.slice(2).trim() !== '') return refused('content after the closing boundary');
  const parts: MultipartPart[] = [];
  for (let index = 1; index < segments.length - 1; index += 1) {
    const segment = segments[index] as string;
    if (!segment.startsWith(CRLF)) return refused('a part is not preceded by CRLF');
    if (!segment.endsWith(CRLF)) return refused('a part is not followed by CRLF');
    const payload = segment.slice(CRLF.length, -CRLF.length);
    const split = payload.indexOf(`${CRLF}${CRLF}`);
    if (split === -1) return refused('a part has no header block');
    const headers = headersOf(payload.slice(0, split));
    if (typeof headers === 'string') return refused(headers);
    parts.push({
      ...headers,
      bytes: bytesOfLatin1(payload.slice(split + 2 * CRLF.length)),
    });
  }
  return { ok: true, parts };
}
