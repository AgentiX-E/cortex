/**
 * Shared value types and small predicates for the JSON-LD reader.
 *
 * A JSON-LD document is JSON, and so is its expanded form: both are represented as plain
 * `JsonValue`s rather than as classes so that expansion can build values the same way a parsed
 * document arrives. Refusals are the closed-vocabulary {@link JsonLdFailure} carrying the
 * specification's error code, which the adapter renders into a `decode-failed` detail.
 */

export type JsonArray = JsonValue[];
export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = null | boolean | number | string | JsonArray | JsonObject;

/** A half-open range of UTF-16 offsets into the source text. */
export type SpanRange = {
  readonly start: number;
  readonly end: number;
};

export type JsonLdMode = 'json-ld-1.0' | 'json-ld-1.1';

/** A JSON-LD syntax or processing failure, named by the specification's error code. */
export class JsonLdFailure extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'JsonLdFailure';
    this.code = code;
  }
}

/** Stop processing with a named JSON-LD failure. */
export function fail(code: string, message: string): never {
  throw new JsonLdFailure(code, message);
}

export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isJsonArray(value: JsonValue | undefined): value is JsonArray {
  return Array.isArray(value);
}

export function asArray(value: JsonValue): JsonArray {
  return Array.isArray(value) ? value : [value];
}

export function hasOwn(object: JsonObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

export function valuesOf(object: JsonObject, key: string): JsonArray {
  const value = object[key];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** Add one value to an object's member, converting the member to an array when needed. */
export function addValue(
  subject: JsonObject,
  property: string,
  value: JsonValue,
  options?: { propertyIsArray?: boolean; allowDuplicate?: boolean; prependValue?: boolean },
): void {
  const propertyIsArray = options?.propertyIsArray ?? false;
  const allowDuplicate = options?.allowDuplicate ?? true;
  const prependValue = options?.prependValue ?? false;
  if (Array.isArray(value)) {
    if (value.length === 0 && propertyIsArray && !hasOwn(subject, property)) subject[property] = [];
    for (const item of value) addValue(subject, property, item, options);
    return;
  }
  if (hasOwn(subject, property)) {
    const current = subject[property]!;
    const duplicate =
      !allowDuplicate && valuesOf(subject, property).some((item) => deepEqualJson(item, value));
    if (!Array.isArray(current)) {
      if (duplicate) {
        if (propertyIsArray) subject[property] = [current];
        return;
      }
      const list: JsonArray = [current];
      subject[property] = list;
      if (prependValue) list.unshift(value);
      else list.push(value);
      return;
    }
    if (duplicate) return;
    if (prependValue) current.unshift(value);
    else current.push(value);
    return;
  }
  subject[property] = propertyIsArray ? [value] : value;
}

/** An expanded value object: an object carrying `@value`. */
export function isValueObject(value: JsonValue): value is JsonObject {
  return isJsonObject(value) && hasOwn(value, '@value');
}

/** An expanded list object: an object carrying `@list`. */
export function isListObject(value: JsonValue): value is JsonObject {
  return isJsonObject(value) && hasOwn(value, '@list');
}

/** An expanded node object: an object that is neither a value, set nor list object. */
export function isSubjectNode(value: JsonValue): value is JsonObject {
  if (!isJsonObject(value)) return false;
  if (hasOwn(value, '@value') || hasOwn(value, '@set') || hasOwn(value, '@list')) return false;
  return Object.keys(value).length > 1 || !hasOwn(value, '@id');
}

/** A reference to a node: an object whose only member is `@id`. */
export function isSubjectReference(value: JsonValue): value is JsonObject {
  return isJsonObject(value) && Object.keys(value).length === 1 && hasOwn(value, '@id');
}

/** A blank node in expanded form: no string `@id` starting with `_:`. */
export function isBlankNodeNode(value: JsonValue): value is JsonObject {
  if (!isJsonObject(value)) return false;
  if (hasOwn(value, '@id')) {
    const id = value['@id'];
    return typeof id !== 'string' || id.startsWith('_:');
  }
  return true;
}

/** A graph object: an object with `@graph` and at most `@id` or `@index` beside it. */
export function isGraphObject(value: JsonValue): value is JsonObject {
  if (!isJsonObject(value) || !hasOwn(value, '@graph')) return false;
  const extra = Object.keys(value).filter((key) => key !== '@id' && key !== '@index');
  return extra.length === 1;
}

/** Structural equality over JSON values; object members compare regardless of order. */
export function deepEqualJson(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!deepEqualJson(left[i]!, right[i]!)) return false;
    }
    return true;
  }
  if (!isJsonObject(left) || !isJsonObject(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!hasOwn(right, key)) return false;
    if (!deepEqualJson(left[key]!, right[key]!)) return false;
  }
  return true;
}
