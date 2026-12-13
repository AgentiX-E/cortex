import { describe, expect, it } from 'vitest';

import { declareCatalog } from '../compilation/catalog.js';
import {
  MODEL_PROBLEMS,
  MODEL_PROBLEM_MEANING,
  compileModel,
  matchTerm,
  type CompiledModel,
  type ModelProblemKind,
} from '../compilation/model.js';
import { SHOP_INPUT, SHOP_VOCABULARY, shop } from './fixtures/compilation.js';

function kindsOf(problems: readonly { kind: ModelProblemKind }[]): string[] {
  return problems.map((problem) => problem.kind);
}

function complain(vocabulary: unknown): readonly { kind: ModelProblemKind; detail: string }[] {
  const reading = compileModel(shop(), vocabulary);
  if (reading.ok) throw new Error('expected a refusal');
  return reading.problems;
}

function compiled(): CompiledModel {
  const reading = compileModel(shop(), SHOP_VOCABULARY);
  if (!reading.ok)
    throw new Error(`the fixture does not compile: ${JSON.stringify(reading.problems)}`);
  return reading.model;
}

describe('compileModel', () => {
  it('resolves every term and sorts them by IRI', () => {
    const model = compiled();
    expect(model.vocabularyId).toBe('shop-vocabulary');
    expect(model.terms.map((term) => term.iri)).toEqual([
      'https://cortex.example/shop#Customer',
      'https://cortex.example/shop#InProduct',
      'https://cortex.example/shop#Order',
      'https://cortex.example/shop#Region',
      'https://cortex.example/shop#Total',
    ]);
    expect(model.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('writes an attribute-less term as the empty string rather than an absent field', () => {
    const model = compiled();
    const order = model.terms.find((term) => term.label === 'order');
    expect(order?.attribute).toBe('');
    expect(order?.relation).toBe('orders');
    const total = model.terms.find((term) => term.label === 'total');
    expect(total?.attribute).toBe('total');
  });

  it('produces one fingerprint for one snapshot and one vocabulary', () => {
    expect(compiled().fingerprint).toBe(compiled().fingerprint);
  });

  it('produces a different fingerprint when the vocabulary or the catalogue moves', () => {
    const baseline = compiled().fingerprint;
    const renamed = compileModel(shop(), { ...SHOP_VOCABULARY, id: 'other' });
    if (!renamed.ok) throw new Error('expected a model');
    expect(renamed.model.fingerprint).not.toBe(baseline);

    const widened = declareCatalog({
      ...SHOP_INPUT,
      tables: SHOP_INPUT.tables.map((table) =>
        table.name === 'products'
          ? { ...table, columns: [...table.columns, { name: 'sku', kind: 'text' }] }
          : table,
      ),
    });
    if (!widened.ok) throw new Error('expected a snapshot');
    const recompiled = compileModel(widened.snapshot, SHOP_VOCABULARY);
    if (!recompiled.ok) throw new Error('expected a model');
    // The vocabulary file did not change; the catalogue did. An artefact compiled before the column
    // arrived must not be verifiable against the catalogue after it.
    expect(recompiled.model.fingerprint).not.toBe(baseline);
  });

  it('does not depend on the order the vocabulary listed its terms in', () => {
    const reversed = compileModel(shop(), {
      ...SHOP_VOCABULARY,
      terms: [...SHOP_VOCABULARY.terms].reverse(),
    });
    if (!reversed.ok) throw new Error('expected a model');
    expect(reversed.model.fingerprint).toBe(compiled().fingerprint);
  });

  it('refuses a value that is not a record', () => {
    expect(kindsOf(complain(null))).toEqual(['not-a-vocabulary']);
  });

  it('refuses an empty vocabulary identifier and an empty term list', () => {
    expect(kindsOf(complain({ ...SHOP_VOCABULARY, id: '' }))).toEqual(['empty-vocabulary-id']);
    expect(kindsOf(complain({ ...SHOP_VOCABULARY, terms: [] }))).toEqual(['empty-terms']);
    expect(kindsOf(complain({ ...SHOP_VOCABULARY, terms: 'customer' }))).toEqual(['empty-terms']);
  });

  it('refuses a term that is not a record, and a term with no IRI', () => {
    expect(kindsOf(complain({ ...SHOP_VOCABULARY, terms: ['customer'] }))).toEqual([
      'not-a-vocabulary',
    ]);
    expect(kindsOf(complain({ ...SHOP_VOCABULARY, terms: [{ label: 'x' }] }))).toEqual([
      'empty-iri',
    ]);
  });

  it('refuses a term with no label and one with an unknown kind', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [{ iri: 'urn:x', kind: 'entity', relation: 'orders' }],
        }),
      ),
    ).toEqual(['empty-label']);
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [{ iri: 'urn:x', label: 'x', kind: 'concept', relation: 'orders' }],
        }),
      ),
    ).toEqual(['unknown-term-kind']);
  });

  it('refuses a term bound to no table, or to a table the catalogue does not have', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [{ iri: 'urn:x', label: 'x', kind: 'entity', relation: '' }],
        }),
      ),
    ).toEqual(['unknown-relation']);
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [{ iri: 'urn:x', label: 'x', kind: 'entity', relation: 'invoices' }],
        }),
      ),
    ).toEqual(['unknown-relation']);
  });

  it('refuses an attribute term with no column, and an entity that names one', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [{ iri: 'urn:x', label: 'x', kind: 'attribute', relation: 'orders' }],
        }),
      ),
    ).toEqual(['attribute-required']);
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [
            { iri: 'urn:x', label: 'x', kind: 'entity', relation: 'orders', attribute: 'total' },
          ],
        }),
      ),
    ).toEqual(['attribute-forbidden']);
  });

  it('refuses a column name that is not a string, and one the table does not have', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [
            { iri: 'urn:x', label: 'x', kind: 'attribute', relation: 'orders', attribute: 7 },
          ],
        }),
      ),
    ).toEqual(['attribute-required']);
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [
            {
              iri: 'urn:x',
              label: 'x',
              kind: 'attribute',
              relation: 'orders',
              attribute: 'discount',
            },
          ],
        }),
      ),
    ).toEqual(['unknown-attribute']);
  });

  it('ignores a synonyms field that is not a list and refuses an empty member', () => {
    const notAList = compileModel(shop(), {
      ...SHOP_VOCABULARY,
      terms: [
        {
          iri: 'urn:x',
          label: 'x',
          kind: 'entity',
          relation: 'orders',
          synonyms: 'purchase order',
        },
      ],
    });
    if (!notAList.ok) throw new Error('expected a model');
    expect(notAList.model.terms[0]?.synonyms).toEqual([]);
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [{ iri: 'urn:x', label: 'x', kind: 'entity', relation: 'orders', synonyms: [''] }],
        }),
      ),
    ).toEqual(['empty-label']);
  });

  it('refuses one IRI declared twice', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [
            { iri: 'urn:x', label: 'x', kind: 'entity', relation: 'orders' },
            { iri: 'urn:x', label: 'y', kind: 'entity', relation: 'products' },
          ],
        }),
      ),
    ).toEqual(['duplicate-iri']);
  });

  it('refuses two terms that resolve to one column', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [
            { iri: 'urn:a', label: 'a', kind: 'attribute', relation: 'orders', attribute: 'total' },
            { iri: 'urn:b', label: 'b', kind: 'attribute', relation: 'orders', attribute: 'total' },
          ],
        }),
      ),
    ).toEqual(['duplicate-target']);
  });

  it('names the row when two entity terms resolve to one table', () => {
    const problems = complain({
      ...SHOP_VOCABULARY,
      terms: [
        { iri: 'urn:a', label: 'a', kind: 'entity', relation: 'orders' },
        { iri: 'urn:b', label: 'b', kind: 'entity', relation: 'orders' },
      ],
    });
    expect(kindsOf(problems)).toEqual(['duplicate-target']);
    expect(problems[0]?.detail).toContain('orders.(row)');
  });

  it('refuses two terms that answer to one label, including through a synonym', () => {
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [
            { iri: 'urn:a', label: 'order', kind: 'entity', relation: 'orders' },
            { iri: 'urn:b', label: 'Order', kind: 'entity', relation: 'products' },
          ],
        }),
      ),
    ).toEqual(['duplicate-label']);
    expect(
      kindsOf(
        complain({
          ...SHOP_VOCABULARY,
          terms: [
            {
              iri: 'urn:a',
              label: 'order',
              synonyms: ['basket'],
              kind: 'entity',
              relation: 'orders',
            },
            { iri: 'urn:b', label: 'basket', kind: 'entity', relation: 'products' },
          ],
        }),
      ),
    ).toEqual(['duplicate-label']);
  });

  it('reports every problem in path order, and sorts them rather than returning them as found', () => {
    const problems = complain({
      terms: [
        { iri: 'urn:z', label: 'z', kind: 'entity', relation: 'nowhere' },
        { iri: 'urn:a', label: 'a', kind: 'entity', relation: 'elsewhere' },
      ],
      id: '',
    });
    expect(kindsOf(problems)).toEqual([
      'empty-vocabulary-id',
      'unknown-relation',
      'unknown-relation',
    ]);
    expect(problems.map((problem) => problem.detail.split(':')[0])).toEqual([
      '$.id',
      '$.terms[0].relation',
      '$.terms[1].relation',
    ]);
  });

  it('names one sentence per problem kind, and no kind without one', () => {
    expect(MODEL_PROBLEMS).toHaveLength(Object.keys(MODEL_PROBLEM_MEANING).length);
    for (const kind of MODEL_PROBLEMS) expect(MODEL_PROBLEM_MEANING[kind]).toMatch(/\S/);
  });
});

describe('matchTerm', () => {
  it('matches a label case-insensitively and a synonym', () => {
    const model = compiled();
    expect(matchTerm(model, ' Customer ')?.iri).toBe('https://cortex.example/shop#Customer');
    expect(matchTerm(model, 'buyer')?.iri).toBe('https://cortex.example/shop#Customer');
    expect(matchTerm(model, 'AMOUNT')?.iri).toBe('https://cortex.example/shop#Total');
  });

  it('returns nothing for a word the vocabulary does not hold', () => {
    expect(matchTerm(compiled(), 'invoice')).toBeUndefined();
  });
});
