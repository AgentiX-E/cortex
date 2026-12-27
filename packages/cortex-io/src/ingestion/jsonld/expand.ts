/**
 * JSON-LD 1.1 expansion.
 *
 * Expansion turns a document that uses contexts, term aliases, value coercion, containers,
 * scoped contexts and `@nest` into the expanded form: every property an absolute IRI, every scalar
 * a value object, every type in an array, no `@context` left. The expanded form is what
 * {@link toRdf} converts into quads.
 *
 * Every expanded object or array is stamped with the source span of the JSON value that produced
 * it, stored in the processor state's `spans` map, so the adapter can anchor each resulting triple
 * to the statement that made it. A statement is the member from its key through the end of its
 * value; a node that is the root of the document is anchored to the whole document.
 */

import {
  processContext,
  expandIri,
  getContainer,
  getDirection,
  getIndexName,
  getLanguage,
  getScopedContext,
  getTypeMapping,
  initialContext,
  isAbsoluteJsonLdIri,
  isKeyword,
  type ActiveContext,
  type Runtime,
} from './context.js';
import {
  addValue,
  asArray,
  fail,
  hasOwn,
  isGraphObject,
  isJsonArray,
  isJsonObject,
  isListObject,
  isSubjectNode,
  isValueObject,
  valuesOf,
  type JsonArray,
  type JsonObject,
  type JsonValue,
  type SpanRange,
} from './types.js';

/** State one expansion carries: the runtime plus the span of every expanded and source value. */
export type ExpandState = {
  readonly runtime: Runtime;
  readonly spans: WeakMap<object, SpanRange>;
  readonly members: WeakMap<object, ReadonlyMap<string, SpanRange>>;
};

function objectWithSpan(state: ExpandState, origin: SpanRange, initial?: JsonObject): JsonObject {
  const object: JsonObject = initial ?? {};
  state.spans.set(object, origin);
  return object;
}

function memberSpan(
  state: ExpandState,
  source: JsonObject,
  key: string,
  fallback: SpanRange,
): SpanRange {
  return state.members.get(source)?.get(key) ?? fallback;
}

function validateTypeValue(value: JsonValue): void {
  if (typeof value === 'string') return;
  if (isJsonArray(value) && value.every((item) => typeof item === 'string')) return;
  fail('invalid type value', 'the @type value must be a string or an array of strings');
}

function dropUnsafe(object: JsonObject): boolean {
  const count = Object.keys(object).length;
  return (
    count === 0 ||
    hasOwn(object, '@value') ||
    hasOwn(object, '@list') ||
    (count === 1 && hasOwn(object, '@id'))
  );
}

function checkNoNestedList(items: JsonValue): void {
  for (const item of asArray(items)) {
    if (isListObject(item))
      fail('list of lists', 'a @list value cannot contain another @list object');
  }
}

function expandValue(
  state: ExpandState,
  activeCtx: ActiveContext,
  activeProperty: string | null,
  value: JsonValue,
  origin: SpanRange,
): JsonValue {
  const { runtime } = state;
  const expandedProperty =
    activeProperty === null ? null : expandIri(runtime, activeCtx, activeProperty, { vocab: true });
  if (expandedProperty === '@id' && typeof value === 'string') {
    return expandIri(runtime, activeCtx, value, { base: true });
  }
  if (expandedProperty === '@type' && typeof value === 'string') {
    return expandIri(runtime, activeCtx, value, { vocab: true, base: true });
  }
  const type = getTypeMapping(activeCtx, activeProperty);
  if ((type === '@id' || expandedProperty === '@graph') && typeof value === 'string') {
    return objectWithSpan(state, origin, {
      '@id': expandIri(runtime, activeCtx, value, { base: true }) ?? null,
    });
  }
  if (type === '@vocab' && typeof value === 'string') {
    return objectWithSpan(state, origin, {
      '@id': expandIri(runtime, activeCtx, value, { vocab: true, base: true }) ?? null,
    });
  }
  if (expandedProperty !== null && isKeyword(expandedProperty)) return value;
  const rval = objectWithSpan(state, origin);
  if (type !== null && type !== '@id' && type !== '@vocab' && type !== '@none') {
    rval['@type'] = type;
  } else if (typeof value === 'string') {
    const language = getLanguage(activeCtx, activeProperty);
    if (language !== null) rval['@language'] = language;
    const direction = getDirection(activeCtx, activeProperty);
    if (direction !== null) rval['@direction'] = direction;
  }
  rval['@value'] = value;
  return rval;
}

function expandLanguageMap(
  state: ExpandState,
  activeCtx: ActiveContext,
  languageMap: JsonObject,
  direction: string | null,
  origin: SpanRange,
): JsonArray {
  const rval: JsonArray = [];
  state.spans.set(rval, origin);
  for (const key of Object.keys(languageMap).sort()) {
    const expandedKey = expandIri(state.runtime, activeCtx, key, { vocab: true });
    for (const item of asArray(languageMap[key]!)) {
      if (item === null) continue;
      if (typeof item !== 'string') {
        fail('invalid language map value', 'language map values must be strings or null');
      }
      const value: JsonObject = objectWithSpan(state, origin, { '@value': item });
      if (expandedKey !== '@none') value['@language'] = key.toLowerCase();
      if (direction !== null) value['@direction'] = direction;
      rval.push(value);
    }
  }
  return rval;
}

function expandIndexMap(
  state: ExpandState,
  contextInput: ActiveContext,
  activeProperty: string | null,
  value: JsonObject,
  asGraph: boolean,
  indexKey: string,
  propertyIndex: string | null | undefined,
  origin: SpanRange,
): JsonArray {
  const { runtime } = state;
  const rval: JsonArray = [];
  state.spans.set(rval, origin);
  const isTypeIndex = indexKey === '@type';
  for (const rawKey of Object.keys(value).sort()) {
    let activeCtx = contextInput;
    if (isTypeIndex) {
      const scoped = getScopedContext(activeCtx, rawKey);
      if (scoped !== undefined) {
        activeCtx = processContext(runtime, activeCtx, scoped, { propagate: false });
      }
    }
    const entrySpan = memberSpan(state, value, rawKey, origin);
    const expanded = expandElement(
      state,
      activeCtx,
      activeProperty,
      asArray(value[rawKey]!),
      false,
      true,
      undefined,
      entrySpan,
    );
    let expandedKey: JsonValue;
    if (propertyIndex !== undefined && propertyIndex !== null) {
      expandedKey =
        rawKey === '@none' ? '@none' : expandValue(state, activeCtx, indexKey, rawKey, entrySpan);
    } else {
      expandedKey = expandIri(runtime, activeCtx, rawKey, { vocab: true });
    }
    let key: JsonValue = rawKey;
    if (indexKey === '@id') {
      key = expandIri(runtime, activeCtx, rawKey, { base: true });
    } else if (isTypeIndex) {
      key = expandedKey;
    }
    for (let item of asArray(expanded)) {
      if (asGraph && !isGraphObject(item)) {
        item = objectWithSpan(state, entrySpan, { '@graph': [item] });
      }
      if (indexKey === '@type') {
        if (expandedKey !== '@none' && isJsonObject(item)) {
          if (hasOwn(item, '@type')) {
            item['@type'] = [key, ...asArray(item['@type']!)];
          } else {
            item['@type'] = [key];
          }
        }
      } else if (isValueObject(item) && !['@language', '@type', '@index'].includes(indexKey)) {
        fail('invalid value object', `cannot add illegal index key ${indexKey} to a value object`);
      } else if (propertyIndex !== undefined && propertyIndex !== null) {
        if (expandedKey !== '@none' && isJsonObject(item)) {
          addValue(item, propertyIndex, expandedKey, { propertyIsArray: true, prependValue: true });
        }
      } else if (expandedKey !== '@none' && isJsonObject(item) && !hasOwn(item, indexKey)) {
        item[indexKey] = key;
      }
      rval.push(item);
    }
  }
  return rval;
}

function expandObject(
  state: ExpandState,
  activeCtx: ActiveContext,
  activeProperty: string | null,
  expandedActiveProperty: string | null,
  element: JsonObject,
  expandedParent: JsonObject,
  typeKey: string | null,
  typeScopedContext: ActiveContext,
  origin: SpanRange,
): void {
  const { runtime } = state;
  const keys = Object.keys(element).sort();
  const nests: { key: string; context: ActiveContext }[] = [];
  let unexpandedValue: JsonValue = null;
  let hasUnexpandedValue = false;

  let isJsonType = false;
  if (typeKey !== null) {
    const typeValue = element[typeKey];
    const first = isJsonArray(typeValue) ? typeValue[0] : typeValue;
    if (typeof first === 'string') {
      isJsonType = expandIri(runtime, activeCtx, first, { vocab: true }) === '@json';
    }
  }

  for (const key of keys) {
    if (key === '@context') continue;
    const value = element[key]!;
    const entrySpan = memberSpan(state, element, key, origin);
    const expandedProperty = expandIri(runtime, activeCtx, key, { vocab: true });

    if (
      expandedProperty === null ||
      !(isAbsoluteJsonLdIri(expandedProperty) || isKeyword(expandedProperty))
    ) {
      continue;
    }
    if (isKeyword(expandedProperty)) {
      if (expandedActiveProperty === '@reverse') {
        fail('invalid reverse property map', 'a keyword cannot appear inside @reverse');
      }
      if (
        hasOwn(expandedParent, expandedProperty) &&
        expandedProperty !== '@included' &&
        expandedProperty !== '@type'
      ) {
        fail('colliding keywords', `keyword ${expandedProperty} appears more than once`);
      }
    }

    if (expandedProperty === '@id') {
      if (typeof value !== 'string') fail('invalid @id value', 'the @id value must be a string');
      addValue(expandedParent, '@id', expandIri(runtime, activeCtx, value, { base: true }));
      continue;
    }

    if (expandedProperty === '@type') {
      validateTypeValue(value);
      addValue(
        expandedParent,
        '@type',
        asArray(value).map((item) =>
          expandIri(runtime, typeScopedContext, item as string, { base: true, vocab: true }),
        ),
      );
      continue;
    }

    if (expandedProperty === '@included' && activeCtx.processingMode !== 'json-ld-1.0') {
      const included = asArray(
        expandElement(state, activeCtx, activeProperty, value, false, false, undefined, entrySpan),
      );
      if (!included.every((item) => isSubjectNode(item))) {
        fail('invalid @included value', 'values of @included must expand to node objects');
      }
      addValue(expandedParent, '@included', included, { propertyIsArray: true });
      continue;
    }

    if (expandedProperty === '@graph' && !isJsonObject(value) && !isJsonArray(value)) {
      fail('invalid @graph value', 'the @graph value must be an object or an array');
    }

    if (expandedProperty === '@value') {
      unexpandedValue = value;
      hasUnexpandedValue = true;
      if (isJsonType && activeCtx.processingMode !== 'json-ld-1.0') {
        expandedParent['@value'] = value;
      } else {
        addValue(expandedParent, '@value', value);
      }
      continue;
    }

    if (expandedProperty === '@language') {
      if (value === null) continue;
      if (typeof value !== 'string') {
        fail('invalid language-tagged string', 'the @language value must be a string');
      }
      addValue(expandedParent, '@language', value.toLowerCase());
      continue;
    }

    if (expandedProperty === '@direction') {
      if (typeof value !== 'string') {
        fail('invalid base direction', 'the @direction value must be a string');
      }
      if (value !== 'ltr' && value !== 'rtl') {
        fail('invalid base direction', 'the @direction value must be ltr or rtl');
      }
      addValue(expandedParent, '@direction', value);
      continue;
    }

    if (expandedProperty === '@index') {
      if (typeof value !== 'string') {
        fail('invalid @index value', 'the @index value must be a string');
      }
      addValue(expandedParent, '@index', value);
      continue;
    }

    if (expandedProperty === '@reverse') {
      if (!isJsonObject(value))
        fail('invalid @reverse value', 'the @reverse value must be an object');
      const expandedValue = expandElement(
        state,
        activeCtx,
        '@reverse',
        value,
        false,
        false,
        undefined,
        entrySpan,
      );
      if (isJsonObject(expandedValue)) {
        const doubleReversed = expandedValue['@reverse'];
        if (isJsonObject(doubleReversed)) {
          for (const property of Object.keys(doubleReversed)) {
            addValue(expandedParent, property, doubleReversed[property]!, {
              propertyIsArray: true,
            });
          }
        }
        let reverseMap: JsonObject | undefined = isJsonObject(expandedParent['@reverse'])
          ? expandedParent['@reverse']
          : undefined;
        for (const property of Object.keys(expandedValue)) {
          if (property === '@reverse') continue;
          if (reverseMap === undefined) {
            reverseMap = {};
            expandedParent['@reverse'] = reverseMap;
          }
          addValue(reverseMap, property, [], { propertyIsArray: true });
          for (const item of asArray(expandedValue[property]!)) {
            if (isValueObject(item) || isListObject(item)) {
              fail(
                'invalid reverse property value',
                'a @reverse value cannot be a @value or @list',
              );
            }
            addValue(reverseMap, property, item, { propertyIsArray: true });
          }
        }
      }
      continue;
    }

    if (expandedProperty === '@nest') {
      let nestContext = activeCtx;
      const nestScoped = getScopedContext(activeCtx, key);
      if (nestScoped !== undefined) {
        nestContext = processContext(runtime, activeCtx, nestScoped, {
          propagate: true,
          overrideProtected: true,
        });
      }
      nests.push({ key, context: nestContext });
      continue;
    }

    let termCtx = activeCtx;
    const scoped = getScopedContext(activeCtx, key);
    if (scoped !== undefined) {
      termCtx = processContext(runtime, activeCtx, scoped, {
        propagate: true,
        overrideProtected: true,
      });
    }

    const container = getContainer(activeCtx, key);
    let expandedValue: JsonValue;
    if (container.includes('@language') && isJsonObject(value)) {
      expandedValue = expandLanguageMap(
        state,
        termCtx,
        value,
        getDirection(termCtx, key),
        entrySpan,
      );
    } else if (container.includes('@index') && isJsonObject(value)) {
      const indexKey = getIndexName(termCtx, key) ?? '@index';
      const propertyIndex =
        indexKey === '@index'
          ? undefined
          : expandIri(runtime, activeCtx, indexKey, { vocab: true });
      expandedValue = expandIndexMap(
        state,
        termCtx,
        key,
        value,
        container.includes('@graph'),
        indexKey,
        propertyIndex,
        entrySpan,
      );
    } else if (container.includes('@id') && isJsonObject(value)) {
      expandedValue = expandIndexMap(
        state,
        termCtx,
        key,
        value,
        container.includes('@graph'),
        '@id',
        undefined,
        entrySpan,
      );
    } else if (container.includes('@type') && isJsonObject(value)) {
      const reverted = termCtx.previous === undefined ? termCtx : termCtx.previous;
      expandedValue = expandIndexMap(
        state,
        reverted,
        key,
        value,
        false,
        '@type',
        undefined,
        entrySpan,
      );
    } else if (expandedProperty === '@list' || expandedProperty === '@set') {
      const isList = expandedProperty === '@list';
      let nextActiveProperty: string | null = activeProperty;
      if (isList && expandedActiveProperty === '@graph') nextActiveProperty = null;
      expandedValue = expandElement(
        state,
        termCtx,
        nextActiveProperty,
        value,
        isList,
        false,
        undefined,
        entrySpan,
      );
      if (isList && activeCtx.processingMode === 'json-ld-1.0') checkNoNestedList(expandedValue);
    } else if (getTypeMapping(activeCtx, key) === '@json') {
      expandedValue = objectWithSpan(state, entrySpan, { '@type': '@json', '@value': value });
    } else {
      expandedValue = expandElement(state, termCtx, key, value, false, false, undefined, entrySpan);
    }

    if (expandedValue === null) continue;

    if (
      expandedProperty !== '@list' &&
      !isListObject(expandedValue) &&
      container.includes('@list')
    ) {
      if (activeCtx.processingMode === 'json-ld-1.0') checkNoNestedList(expandedValue);
      expandedValue = objectWithSpan(state, entrySpan, { '@list': asArray(expandedValue) });
    }

    if (
      container.includes('@graph') &&
      !container.includes('@id') &&
      !container.includes('@index')
    ) {
      let items = asArray(expandedValue);
      items = items.filter((item) => !(isJsonObject(item) && dropUnsafe(item)));
      if (items.length === 0) continue;
      expandedValue = items.map((item) =>
        objectWithSpan(state, entrySpan, { '@graph': asArray(item) }),
      );
    }

    if (termCtx.mappings.get(key)?.reverse === true) {
      let reverseMap = expandedParent['@reverse'];
      if (!isJsonObject(reverseMap)) {
        reverseMap = {};
        expandedParent['@reverse'] = reverseMap;
      }
      for (const item of asArray(expandedValue)) {
        if (isValueObject(item) || isListObject(item)) {
          fail('invalid reverse property value', 'a @reverse value cannot be a @value or @list');
        }
        addValue(reverseMap, expandedProperty, item, { propertyIsArray: true });
      }
      continue;
    }

    addValue(expandedParent, expandedProperty, expandedValue, { propertyIsArray: true });
  }

  if (hasUnexpandedValue && hasOwn(expandedParent, '@value')) {
    if (isJsonObject(unexpandedValue) || isJsonArray(unexpandedValue)) {
      if (!(expandedParent['@type'] === '@json' && activeCtx.processingMode !== 'json-ld-1.0')) {
        fail('invalid value object value', 'the @value of a value object must be a scalar');
      }
    }
  }

  for (const nest of nests) {
    for (const nested of asArray(element[nest.key]!)) {
      if (
        !isJsonObject(nested) ||
        Object.keys(nested).some(
          (nestedKey) => expandIri(runtime, nest.context, nestedKey, { vocab: true }) === '@value',
        )
      ) {
        fail('invalid @nest value', 'a @nest value must be a node object');
      }
      expandObject(
        state,
        nest.context,
        activeProperty,
        expandedActiveProperty,
        nested,
        expandedParent,
        typeKey,
        typeScopedContext,
        origin,
      );
    }
  }
}

function expandElement(
  state: ExpandState,
  activeCtxInput: ActiveContext,
  activeProperty: string | null,
  element: JsonValue,
  insideList: boolean,
  insideIndex: boolean,
  typeScopedInput: ActiveContext | undefined,
  origin: SpanRange,
): JsonValue {
  const { runtime } = state;
  if (element === null) return null;
  if (!isJsonObject(element) && !isJsonArray(element)) {
    if (
      !insideList &&
      (activeProperty === null ||
        expandIri(runtime, activeCtxInput, activeProperty, { vocab: true }) === '@graph')
    ) {
      return null;
    }
    return expandValue(state, activeCtxInput, activeProperty, element, origin);
  }
  if (isJsonArray(element)) {
    const rval: JsonArray = [];
    state.spans.set(rval, origin);
    const list = insideList || getContainer(activeCtxInput, activeProperty).includes('@list');
    for (const item of element) {
      const itemOrigin =
        typeof item === 'object' && item !== null ? (state.spans.get(item) ?? origin) : origin;
      let expanded = expandElement(
        state,
        activeCtxInput,
        activeProperty,
        item,
        false,
        insideIndex,
        typeScopedInput,
        itemOrigin,
      );
      if (list && isJsonArray(expanded)) {
        expanded = objectWithSpan(state, origin, { '@list': expanded });
      }
      if (expanded === null) continue;
      if (isJsonArray(expanded)) rval.push(...expanded);
      else rval.push(expanded);
    }
    return rval;
  }

  let activeCtx = activeCtxInput;
  let typeScoped = typeScopedInput;
  const expandedActiveProperty =
    activeProperty === null ? null : expandIri(runtime, activeCtx, activeProperty, { vocab: true });
  const propertyScoped = getScopedContext(activeCtx, activeProperty);
  typeScoped = typeScoped ?? (activeCtx.previous !== undefined ? activeCtx : undefined);
  const keys = Object.keys(element).sort();
  let mustRevert = !insideIndex;
  if (mustRevert && typeScoped !== undefined && keys.length <= 2 && !keys.includes('@context')) {
    for (const key of keys) {
      const expandedProperty = expandIri(runtime, typeScoped, key, { vocab: true });
      if (expandedProperty === '@value') {
        mustRevert = false;
        activeCtx = typeScoped;
        break;
      }
      if (expandedProperty === '@id' && keys.length === 1) {
        mustRevert = false;
        break;
      }
    }
  }
  if (mustRevert && activeCtx.previous !== undefined) {
    activeCtx = activeCtx.previous;
  }
  if (propertyScoped !== undefined) {
    activeCtx = processContext(runtime, activeCtx, propertyScoped, {
      propagate: true,
      overrideProtected: true,
    });
  }
  if (hasOwn(element, '@context')) {
    activeCtx = processContext(runtime, activeCtx, element['@context']!);
  }
  typeScoped = activeCtx;

  let typeKey: string | null = null;
  for (const key of keys) {
    const expandedProperty = expandIri(runtime, activeCtx, key, { vocab: true });
    if (expandedProperty !== '@type') continue;
    typeKey = typeKey ?? key;
    const value = element[key]!;
    const types: JsonArray = isJsonArray(value)
      ? value.length > 1
        ? [...value].sort()
        : value
      : [value];
    for (const rawType of types) {
      if (typeof rawType !== 'string') continue;
      const scoped = getScopedContext(typeScoped, rawType);
      if (scoped !== undefined) {
        activeCtx = processContext(runtime, activeCtx, scoped, { propagate: false });
      }
    }
  }

  const rval = objectWithSpan(state, origin);
  expandObject(
    state,
    activeCtx,
    activeProperty,
    expandedActiveProperty,
    element,
    rval,
    typeKey,
    typeScoped,
    origin,
  );

  let result: JsonValue = rval;
  let count = Object.keys(rval).length;
  if (hasOwn(rval, '@value')) {
    if (hasOwn(rval, '@type') && (hasOwn(rval, '@language') || hasOwn(rval, '@direction'))) {
      fail(
        'invalid value object',
        'a value object cannot carry @type with @language or @direction',
      );
    }
    if (isJsonArray(rval['@type'])) {
      fail('invalid typed value', 'a value object must not carry more than one @type');
    }
    let validCount = count - 1;
    if (hasOwn(rval, '@type')) validCount -= 1;
    if (hasOwn(rval, '@index')) validCount -= 1;
    if (hasOwn(rval, '@language')) validCount -= 1;
    if (hasOwn(rval, '@direction')) validCount -= 1;
    if (validCount !== 0) {
      fail('invalid value object', 'a value object carries an unexpected member');
    }
    const rawValue = rval['@value'] as JsonValue;
    const values: JsonArray = rawValue === null ? [] : asArray(rawValue);
    const types = valuesOf(rval, '@type');
    if (
      activeCtx.processingMode !== 'json-ld-1.0' &&
      types.includes('@json') &&
      types.length === 1
    ) {
      // any JSON value is allowed with @type: @json
    } else if (values.length === 0) {
      result = null;
    } else if (!values.every((item) => typeof item === 'string') && hasOwn(rval, '@language')) {
      fail('invalid language-tagged value', 'only strings may be language-tagged');
    } else if (
      !types.every(
        (type) => typeof type === 'string' && isAbsoluteJsonLdIri(type) && !type.startsWith('_:'),
      )
    ) {
      fail('invalid typed value', 'the @type of a value object must be an absolute IRI');
    }
  } else if (hasOwn(rval, '@type') && !isJsonArray(rval['@type'])) {
    rval['@type'] = [rval['@type']!];
  } else if (hasOwn(rval, '@set') || hasOwn(rval, '@list')) {
    if (count > 1 && !(count === 2 && hasOwn(rval, '@index'))) {
      fail('invalid set or list object', 'a @set or @list object may only carry @index beside it');
    }
    if (hasOwn(rval, '@set')) {
      result = rval['@set']!;
      count = isJsonObject(result)
        ? Object.keys(result).length
        : isJsonArray(result)
          ? result.length
          : 0;
    }
  } else if (count === 1 && hasOwn(rval, '@language')) {
    result = null;
  }

  if (
    isJsonObject(result) &&
    !insideList &&
    (activeProperty === null ||
      expandedActiveProperty === '@graph' ||
      getContainer(activeCtx, activeProperty).includes('@graph'))
  ) {
    if (dropUnsafe(result)) result = null;
  }
  return result;
}

/** Expand a parsed JSON-LD document to its expanded form. */
export function expandDocument(
  state: ExpandState,
  document: JsonValue,
  rootSpan: SpanRange,
  expandContext?: JsonValue,
): JsonValue {
  let context = initialContext(state.runtime);
  if (expandContext !== undefined) {
    context = processContext(state.runtime, context, expandContext, { propagate: true });
  }
  let result = expandElement(state, context, null, document, false, false, undefined, rootSpan);
  if (isJsonObject(result) && Object.keys(result).length === 1 && hasOwn(result, '@graph')) {
    result = result['@graph']!;
  }
  if (result === null) return [];
  return isJsonArray(result) ? result : [result];
}
