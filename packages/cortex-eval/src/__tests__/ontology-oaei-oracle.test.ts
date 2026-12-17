/**
 * The selective oracle pass: inventory of unmatched classes, prompt, and reading of the answer.
 *
 * The fixture documents are hand-built so every expected name, parent list, count and refusal is
 * worked through by hand; the model call itself belongs to the dispatch workflow, not to this suite.
 */

import { describe, expect, it } from 'vitest';

import type { AlignmentZone, OntologyDocument } from '@agentix-e/cortex-core/ontology';

import {
  buildOaeiOraclePrompt,
  buildOaeiOracleVerificationPrompt,
  buildOaeiPropertyOraclePrompt,
  buildOaeiPropertyOracleVerificationPrompt,
  oracleInventory,
  oraclePropertyInventory,
  parseOaeiPropertyOracleAssignments,
  oracleMaxCompletionTokens,
  oracleVerificationBatches,
  parseOaeiOracleAssignments,
  parseOaeiOracleVerdicts,
  type OaeiOracleClass,
  type OaeiOracleInventory,
} from '../ontology-oaei-oracle.js';

const S = 'http://s.example/onto#';
const T = 'http://t.example/onto#';

const sourceDoc: OntologyDocument = {
  id: 'http://s.example/onto',
  classes: [
    { id: `${S}Paper`, label: 'Paper' },
    { id: `${S}Author`, label: 'Author', subClassOf: [`${S}Person`, `${S}Agent`, `${S}Person`] },
    { id: `${S}NoLabel` },
  ],
  properties: [],
};

const targetDoc: OntologyDocument = {
  id: 'http://t.example/onto',
  classes: [
    { id: `${T}Paper`, label: 'Paper' },
    { id: `${T}Contribution`, label: 'Contribution' },
    { id: `${T}Person`, label: 'Person' },
    { id: `${T}Agent`, label: 'Agent' },
    { id: `${T}Unlabeled` },
  ],
  properties: [],
};

const zone: AlignmentZone = {
  sourceId: sourceDoc.id,
  targetId: targetDoc.id,
  candidates: [
    {
      id: 'ALIGN:paper',
      entity: 'class',
      source: `${S}Paper`,
      target: `${T}Paper`,
      relation: 'same-as',
      cue: 'label-exact',
    },
  ],
};

function classOf(
  id: string,
  name: string,
  parents: readonly string[] = [],
  rest: Partial<Pick<OaeiOracleClass, 'grandparents' | 'children'>> = {},
): OaeiOracleClass {
  return { id, name, parents, grandparents: [], children: [], ...rest };
}

describe('the oracle inventory', () => {
  it('lists the unmatched classes of both sides with sorted, deduplicated parents', () => {
    const inventory = oracleInventory(sourceDoc, targetDoc, zone);
    expect(inventory.matched).toEqual([{ source: 'Paper', target: 'Paper' }]);
    expect(inventory.source).toEqual([
      {
        id: `${S}Author`,
        name: 'Author',
        parents: ['Agent', 'Person'],
        grandparents: [],
        children: [],
      },
      { id: `${S}NoLabel`, name: 'NoLabel', parents: [], grandparents: [], children: [] },
    ]);
    expect(inventory.target).toEqual([
      { id: `${T}Agent`, name: 'Agent', parents: [], grandparents: [], children: [] },
      { id: `${T}Contribution`, name: 'Contribution', parents: [], grandparents: [], children: [] },
      { id: `${T}Person`, name: 'Person', parents: [], grandparents: [], children: [] },
      { id: `${T}Unlabeled`, name: 'Unlabeled', parents: [], grandparents: [], children: [] },
    ]);
  });

  it('falls back to the local name for a matched endpoint the documents do not declare', () => {
    const ghost: AlignmentZone = {
      sourceId: sourceDoc.id,
      targetId: targetDoc.id,
      candidates: [
        {
          id: 'ALIGN:ghost',
          entity: 'class',
          source: 'http://ghost.example/a#GhostSource',
          target: 'http://ghost.example/b#GhostTarget',
          relation: 'same-as',
          cue: 'caller-supplied',
        },
      ],
    };
    const inventory = oracleInventory(sourceDoc, targetDoc, ghost);
    expect(inventory.matched).toEqual([{ source: 'GhostSource', target: 'GhostTarget' }]);
    expect(inventory.source.map((entry) => entry.name)).toContain('Paper');
  });
});

describe('the oracle inventory structural context', () => {
  it('derives the parents, grandparents and subclasses of an unmatched class', () => {
    const doc: OntologyDocument = {
      id: 'http://nested.example/onto',
      classes: [
        { id: `${S}Root`, label: 'Root' },
        { id: `${S}Mid`, label: 'Mid', subClassOf: [`${S}Root`] },
        { id: `${S}Leaf`, subClassOf: [`${S}Mid`] },
        { id: `${S}Twin`, label: 'Twin', subClassOf: [`${S}Mid`, `${S}Missing`] },
      ],
      properties: [],
    };
    const empty: OntologyDocument = { id: 'http://nested-t.example/onto', classes: [], properties: [] };
    const inventory = oracleInventory(doc, empty, {
      sourceId: doc.id,
      targetId: empty.id,
      candidates: [],
    });
    const byId = new Map(inventory.source.map((entry) => [entry.id, entry]));
    expect(byId.get(`${S}Mid`)).toEqual({
      id: `${S}Mid`,
      name: 'Mid',
      parents: ['Root'],
      grandparents: [],
      children: ['Leaf', 'Twin'],
    });
    expect(byId.get(`${S}Root`)).toEqual({
      id: `${S}Root`,
      name: 'Root',
      parents: [],
      grandparents: [],
      children: ['Mid'],
    });
    expect(byId.get(`${S}Leaf`)).toEqual({
      id: `${S}Leaf`,
      name: 'Leaf',
      parents: ['Mid'],
      grandparents: ['Root'],
      children: [],
    });
    expect(byId.get(`${S}Twin`)).toEqual({
      id: `${S}Twin`,
      name: 'Twin',
      parents: ['Mid', 'Missing'],
      grandparents: ['Root'],
      children: [],
    });
  });

  it('lists a grandparent name once when both parents share it', () => {
    const doc: OntologyDocument = {
      id: 'http://diamond.example/onto',
      classes: [
        { id: `${S}Top`, label: 'Top' },
        { id: `${S}Left`, label: 'Left', subClassOf: [`${S}Top`] },
        { id: `${S}Right`, label: 'Right', subClassOf: [`${S}Top`] },
        { id: `${S}Bottom`, label: 'Bottom', subClassOf: [`${S}Left`, `${S}Right`] },
      ],
      properties: [],
    };
    const empty: OntologyDocument = { id: 'http://diamond-t.example/onto', classes: [], properties: [] };
    const inventory = oracleInventory(doc, empty, {
      sourceId: doc.id,
      targetId: empty.id,
      candidates: [],
    });
    const bottom = inventory.source.find((entry) => entry.id === `${S}Bottom`);
    expect(bottom?.parents).toEqual(['Left', 'Right']);
    expect(bottom?.grandparents).toEqual(['Top']);
  });
});

describe('inventory ordering', () => {
  it('breaks a tied unmatched name by declared id', () => {
    const left: OntologyDocument = {
      id: 'http://tie-s.example/onto',
      classes: [
        { id: `${S}Zeta`, label: 'Same' },
        { id: `${S}Alpha`, label: 'Same' },
      ],
      properties: [],
    };
    const right: OntologyDocument = {
      id: 'http://tie-t.example/onto',
      classes: [],
      properties: [],
    };
    const inventory = oracleInventory(left, right, {
      sourceId: left.id,
      targetId: right.id,
      candidates: [],
    });
    expect(inventory.source.map((one) => one.id)).toEqual([`${S}Alpha`, `${S}Zeta`]);
  });

  it('breaks a tied matched source name by matched target name', () => {
    const left: OntologyDocument = {
      id: 'http://tie-s2.example/onto',
      classes: [
        { id: `${S}One`, label: 'Same' },
        { id: `${S}Two`, label: 'Same' },
      ],
      properties: [],
    };
    const right: OntologyDocument = {
      id: 'http://tie-t2.example/onto',
      classes: [
        { id: `${T}Zulu`, label: 'Zulu' },
        { id: `${T}Alpha`, label: 'Alpha' },
      ],
      properties: [],
    };
    const inventory = oracleInventory(left, right, {
      sourceId: left.id,
      targetId: right.id,
      candidates: [
        {
          id: 'ALIGN:one',
          entity: 'class',
          source: `${S}One`,
          target: `${T}Zulu`,
          relation: 'same-as',
          cue: 'label-exact',
        },
        {
          id: 'ALIGN:two',
          entity: 'class',
          source: `${S}Two`,
          target: `${T}Alpha`,
          relation: 'same-as',
          cue: 'label-exact',
        },
      ],
    });
    expect(inventory.matched).toEqual([
      { source: 'Same', target: 'Alpha' },
      { source: 'Same', target: 'Zulu' },
    ]);
  });
});

describe('the oracle prompt', () => {
  it('names the matched pairs, the unmatched classes and the parents', () => {
    const prompt = buildOaeiOraclePrompt(oracleInventory(sourceDoc, targetDoc, zone));
    expect(prompt.system).toContain('JSON object only');
    expect(prompt.user).toContain('- Paper = Paper');
    expect(prompt.user).toContain('- Author (subclass of Agent, Person)');
    expect(prompt.user).toContain('- NoLabel');
    expect(prompt.user).toContain('- Contribution');
    expect(prompt.user).toContain('Return the JSON object');
  });

  it('writes the empty markers when an inventory has no pairs or no classes', () => {
    const prompt = buildOaeiOraclePrompt({ matched: [], source: [], target: [] });
    expect(prompt.user).toContain('(none)');
    expect(prompt.user).not.toContain('subclass of');
  });
});

describe('reading an oracle answer', () => {
  const inventory = oracleInventory(sourceDoc, targetDoc, zone);

  it('maps accepted names back to declared IDs, sorted by source', () => {
    const reading = parseOaeiOracleAssignments(
      '{"NoLabel":"Unlabeled","Author":"Person"}',
      inventory,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.assignments).toEqual([
      { source: `${S}Author`, target: `${T}Person` },
      { source: `${S}NoLabel`, target: `${T}Unlabeled` },
    ]);
    expect(reading.dropped).toEqual({
      unknownSource: 0,
      unknownTarget: 0,
      ambiguousName: 0,
      nonStringTarget: 0,
    });
  });

  it('accepts two source classes mapped to one target and reads a fenced or prose-wrapped object', () => {
    const both = parseOaeiOracleAssignments('{"Author":"Person","NoLabel":"Person"}', inventory);
    expect(both.ok && both.assignments).toHaveLength(2);
    const fenced = parseOaeiOracleAssignments('```json\n{"Author":"Person"}\n```', inventory);
    expect(fenced.ok && fenced.assignments).toEqual([
      { source: `${S}Author`, target: `${T}Person` },
    ]);
    const prose = parseOaeiOracleAssignments(
      'Here is the map: {"Author":"Person"} — done.',
      inventory,
    );
    expect(prose.ok && prose.assignments).toHaveLength(1);
  });

  it('refuses unparseable or empty answers', () => {
    expect(parseOaeiOracleAssignments('', inventory)).toEqual({ ok: false, code: 'unparsed' });
    expect(parseOaeiOracleAssignments('no json here', inventory)).toEqual({
      ok: false,
      code: 'unparsed',
    });
    expect(parseOaeiOracleAssignments('prefix {"Author": } suffix', inventory)).toEqual({
      ok: false,
      code: 'unparsed',
    });
  });

  it('refuses a valid JSON answer that is not an object', () => {
    expect(parseOaeiOracleAssignments('[]', inventory)).toEqual({
      ok: false,
      code: 'not-an-object',
    });
    expect(parseOaeiOracleAssignments('null', inventory)).toEqual({
      ok: false,
      code: 'not-an-object',
    });
  });

  it('counts unknown, non-string and ambiguous names instead of guessing', () => {
    const counted = parseOaeiOracleAssignments(
      '{"Nobody":"Person","Author":"Absent","NoLabel":7}',
      inventory,
    );
    expect(counted.ok).toBe(true);
    if (!counted.ok) return;
    expect(counted.assignments).toEqual([]);
    expect(counted.dropped).toEqual({
      unknownSource: 1,
      unknownTarget: 1,
      ambiguousName: 0,
      nonStringTarget: 1,
    });
    const ambiguousInventory: OaeiOracleInventory = {
      matched: [],
      source: [
        classOf('http://x#A1', 'Dup'),
        classOf('http://x#A2', 'Dup'),
        classOf('http://x#Author', 'Author'),
      ],
      target: [classOf('http://y#T1', 'Twin'), classOf('http://y#T2', 'Twin')],
    };
    const ambiguous = parseOaeiOracleAssignments(
      '{"Dup":"Twin","Author":"Twin"}',
      ambiguousInventory,
    );
    expect(ambiguous.ok).toBe(true);
    if (!ambiguous.ok) return;
    expect(ambiguous.dropped.ambiguousName).toBe(2);
    expect(ambiguous.assignments).toEqual([]);
  });
});

describe('the completion ceiling by model line', () => {
  it('gives the Flash line 2,048 tokens and the reasoning line 12,288', () => {
    expect(oracleMaxCompletionTokens('deepseek-chat')).toBe(2048);
    expect(oracleMaxCompletionTokens('deepseek-v4-pro')).toBe(12288);
  });
});

describe('verification batches', () => {
  const assignments = [
    { source: `${S}Author`, target: `${T}Person` },
    { source: `${S}NoLabel`, target: `${T}Unlabeled` },
    { source: `${S}Paper`, target: `${T}Paper` },
    { source: `${S}Author`, target: `${T}Agent` },
    { source: `${S}NoLabel`, target: `${T}Agent` },
  ];

  it('splits assignments into ordered batches with a shorter tail', () => {
    const batches = oracleVerificationBatches(assignments, 2);
    expect(batches.map((batch) => batch.length)).toEqual([2, 2, 1]);
    expect(batches[0]).toEqual(assignments.slice(0, 2));
    expect(batches[2]).toEqual(assignments.slice(4));
    expect(oracleVerificationBatches([], 3)).toEqual([]);
  });

  it('refuses a batch size that is not a positive integer', () => {
    expect(() => oracleVerificationBatches(assignments, 0)).toThrow(RangeError);
    expect(() => oracleVerificationBatches(assignments, -2)).toThrow(RangeError);
    expect(() => oracleVerificationBatches(assignments, 1.5)).toThrow(RangeError);
    expect(() => oracleVerificationBatches(assignments, Number.NaN)).toThrow(RangeError);
  });
});

describe('the verification prompt', () => {
  const inventory: OaeiOracleInventory = {
    matched: [],
    source: [
      classOf(`${S}Author`, 'Author', ['Agent', 'Person']),
      classOf(`${S}NoLabel`, 'NoLabel'),
    ],
    target: [classOf(`${T}Person`, 'Person'), classOf(`${T}Unlabeled`, 'Unlabeled')],
  };

  it('numbers each candidate with both class names and their parents', () => {
    const prompt = buildOaeiOracleVerificationPrompt(inventory, [
      { source: `${S}Author`, target: `${T}Person` },
      { source: `${S}NoLabel`, target: `${T}Unlabeled` },
    ]);
    expect(prompt.system).toContain('exactly the same concept');
    expect(prompt.system).toContain('when unsure answer false');
    expect(prompt.user).toContain('1. source Author (subclass of Agent, Person) == target Person');
    expect(prompt.user).toContain('2. source NoLabel == target Unlabeled');
    expect(prompt.user).toContain('mapping each item number to true or false');
  });

  it('falls back to the local name for an endpoint the inventory does not list', () => {
    const prompt = buildOaeiOracleVerificationPrompt(inventory, [
      {
        source: 'http://other.example/x#LocalSource',
        target: 'http://other.example/y#LocalTarget',
      },
    ]);
    expect(prompt.user).toContain('source LocalSource == target LocalTarget');
  });

  it('switches the verification question between the strict and concept profiles', () => {
    const batch = [{ source: `${S}Author`, target: `${T}Person` }];
    const strict = buildOaeiOracleVerificationPrompt(inventory, batch);
    const concept = buildOaeiOracleVerificationPrompt(inventory, batch, 'concept');
    expect(strict.system).toContain('exactly the same concept');
    expect(concept.system).toContain('Different wording is not a reason to answer false');
    expect(concept.system).toContain('Organisation and Organization');
    expect(concept.system).toContain('when unsure answer false');
    expect(concept.system).not.toContain('exactly the same concept');
    expect(concept.user).toBe(strict.user);
  });

  it('renders the concept-context profile with two-level lineage and subclasses', () => {
    const contextInventory: OaeiOracleInventory = {
      matched: [],
      source: [
        classOf(`${S}Mid`, 'Mid', ['Root'], { grandparents: ['Universe'], children: ['Leaf'] }),
      ],
      target: [classOf(`${T}Tree`, 'Tree')],
    };
    const prompt = buildOaeiOracleVerificationPrompt(
      contextInventory,
      [{ source: `${S}Mid`, target: `${T}Tree` }],
      'concept-context',
    );
    expect(prompt.system).toContain('structural context');
    expect(prompt.system).toContain('Different wording is not a reason to answer false');
    expect(prompt.system).toContain('aligned parents or subclasses support equivalence');
    expect(prompt.user).toContain(
      "1. The source class is \"Mid\" (subclass of: Root; parents' parents: Universe; subclasses: Leaf).",
    );
    expect(prompt.user).toContain(
      "The target class is \"Tree\" (subclass of: none; parents' parents: none; subclasses: none).",
    );
    expect(prompt.user).toContain('Do these two classes denote the same concept?');
    expect(prompt.user).toContain('Candidate class equivalences, each with its structural context:');
    const ghost = buildOaeiOracleVerificationPrompt(
      contextInventory,
      [{ source: 'http://ghost.example/x#GhostSource', target: 'http://ghost.example/y#GhostTarget' }],
      'concept-context',
    );
    expect(ghost.user).toContain(
      'The source class is "GhostSource" (subclass of: none; parents\' parents: none; subclasses: none).',
    );
  });
});

describe('reading verification verdicts', () => {
  const batch = [
    { source: `${S}Author`, target: `${T}Person` },
    { source: `${S}NoLabel`, target: `${T}Unlabeled` },
    { source: `${S}Paper`, target: `${T}Paper` },
  ];

  it('keeps only the items answered true, in batch order', () => {
    const reading = parseOaeiOracleVerdicts('{"3":true,"1":true,"2":false}', batch);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.kept).toEqual([
      { source: `${S}Author`, target: `${T}Person` },
      { source: `${S}Paper`, target: `${T}Paper` },
    ]);
    expect(reading.dropped).toBe(1);
    expect(reading.missing).toBe(0);
    expect(reading.invalid).toBe(0);
  });

  it('drops items a reading leaves out and counts ignored entries', () => {
    const partial = parseOaeiOracleVerdicts(
      '{"1":true,"0":true,"01":true,"4":true,"a":true,"2":"yes"}',
      batch,
    );
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    expect(partial.kept).toEqual([{ source: `${S}Author`, target: `${T}Person` }]);
    expect(partial.invalid).toBe(5);
    expect(partial.missing).toBe(2);
    expect(partial.dropped).toBe(2);
    const allFalse = parseOaeiOracleVerdicts('{"1":false,"2":false,"3":false}', batch);
    expect(allFalse.ok).toBe(true);
    if (!allFalse.ok) return;
    expect(allFalse.kept).toEqual([]);
    expect(allFalse.dropped).toBe(3);
    expect(allFalse.missing).toBe(0);
  });

  it('reads a fenced verdict object and tolerates surrounding prose', () => {
    const fenced = parseOaeiOracleVerdicts('```json\n{"2":true}\n```', batch);
    expect(fenced.ok).toBe(true);
    if (!fenced.ok) return;
    expect(fenced.kept).toEqual([{ source: `${S}NoLabel`, target: `${T}Unlabeled` }]);
    const prose = parseOaeiOracleVerdicts('Verdicts: {"3":true} done.', batch);
    expect(prose.ok && prose.kept).toEqual([{ source: `${S}Paper`, target: `${T}Paper` }]);
  });

  it('refuses unparseable or non-object answers', () => {
    expect(parseOaeiOracleVerdicts('', batch)).toEqual({ ok: false, code: 'unparsed' });
    expect(parseOaeiOracleVerdicts('none', batch)).toEqual({ ok: false, code: 'unparsed' });
    expect(parseOaeiOracleVerdicts('[true,false]', batch)).toEqual({
      ok: false,
      code: 'not-an-object',
    });
  });
});

describe('the property oracle', () => {
  const S2 = 'http://ps.example/onto#';
  const T2 = 'http://pt.example/onto#';
  const sourceProperties: OntologyDocument = {
    id: 'http://ps.example/onto',
    classes: [
      { id: `${S2}Person`, label: 'Person' },
      { id: `${S2}Paper`, label: 'Paper' },
    ],
    properties: [
      {
        id: `${S2}email`,
        kind: 'datatype',
        domain: `${S2}Person`,
        range: 'http://www.w3.org/2001/XMLSchema#string',
        label: 'email',
      },
      {
        id: `${S2}hasAuthor`,
        kind: 'object',
        domain: `${S2}Paper`,
        range: `${S2}Person`,
      },
    ],
  };
  const targetProperties: OntologyDocument = {
    id: 'http://pt.example/onto',
    classes: [
      { id: `${T2}Person`, label: 'Person' },
      { id: `${T2}Contribution`, label: 'Contribution' },
    ],
    properties: [
      {
        id: `${T2}hasEmail`,
        kind: 'datatype',
        domain: `${T2}Person`,
        range: 'http://www.w3.org/2001/XMLSchema#string',
      },
      {
        id: `${T2}writtenBy`,
        kind: 'object',
        domain: `${T2}Contribution`,
        range: `${T2}Person`,
        label: 'written by',
      },
    ],
  };
  const propertyZone: AlignmentZone = {
    sourceId: sourceProperties.id,
    targetId: targetProperties.id,
    candidates: [
      {
        id: 'ALIGN:email',
        entity: 'property',
        source: `${S2}email`,
        target: `${T2}hasEmail`,
        relation: 'same-as',
        cue: 'label-exact',
      },
    ],
  };
  const classZone: AlignmentZone = {
    sourceId: sourceProperties.id,
    targetId: targetProperties.id,
    candidates: [
      {
        id: 'ALIGN:person',
        entity: 'class',
        source: `${S2}Person`,
        target: `${T2}Person`,
        relation: 'same-as',
        cue: 'label-exact',
      },
      {
        id: 'ALIGN:ghosts',
        entity: 'class',
        source: 'http://ghost.example/a#GhostSource',
        target: 'http://ghost.example/b#GhostTarget',
        relation: 'same-as',
        cue: 'caller-supplied',
      },
    ],
  };

  it('lists unmatched properties with kind, domain and range and carries class context', () => {
    const inventory = oraclePropertyInventory(
      sourceProperties,
      targetProperties,
      propertyZone,
      classZone,
    );
    expect(inventory.matched).toEqual([{ source: 'email', target: 'hasEmail' }]);
    expect(inventory.source).toEqual([
      {
        id: `${S2}hasAuthor`,
        name: 'hasAuthor',
        kind: 'object',
        domain: 'Paper',
        range: 'Person',
      },
    ]);
    expect(inventory.target).toEqual([
      {
        id: `${T2}writtenBy`,
        name: 'written by',
        kind: 'object',
        domain: 'Contribution',
        range: 'Person',
      },
    ]);
    expect(inventory.classes).toEqual([
      { source: 'GhostSource', target: 'GhostTarget' },
      { source: 'Person', target: 'Person' },
    ]);
    const bare = oraclePropertyInventory(sourceProperties, targetProperties, propertyZone);
    expect(bare.classes).toEqual([]);
  });

  it('falls back to local names for ghost property matches and lists empty sides', () => {
    const ghostZone: AlignmentZone = {
      sourceId: sourceProperties.id,
      targetId: targetProperties.id,
      candidates: [
        {
          id: 'ALIGN:ghost-prop',
          entity: 'property',
          source: 'http://ghost.example/a#GhostProp',
          target: 'http://ghost.example/b#OtherProp',
          relation: 'same-as',
          cue: 'caller-supplied',
        },
      ],
    };
    const inventory = oraclePropertyInventory(sourceProperties, targetProperties, ghostZone, {
      sourceId: sourceProperties.id,
      targetId: targetProperties.id,
      candidates: [],
    });
    expect(inventory.matched).toEqual([{ source: 'GhostProp', target: 'OtherProp' }]);
    expect(inventory.source.map((entry) => entry.name)).toEqual(['email', 'hasAuthor']);
    expect(inventory.classes).toEqual([]);
  });

  it('writes the property prompt with class and property context and empty markers', () => {
    const inventory = oraclePropertyInventory(
      sourceProperties,
      targetProperties,
      propertyZone,
      classZone,
    );
    const prompt = buildOaeiPropertyOraclePrompt(inventory);
    expect(prompt.system).toContain('Respect property kind');
    expect(prompt.user).toContain('- Person = Person');
    expect(prompt.user).toContain('- email = hasEmail');
    expect(prompt.user).toContain('- hasAuthor (object; domain Paper; range Person)');
    expect(prompt.user).toContain('- written by (object; domain Contribution; range Person)');
    const empty = buildOaeiPropertyOraclePrompt({
      matched: [],
      classes: [],
      source: [],
      target: [],
    });
    expect(empty.user).toContain('(none)');
    expect(empty.system).toContain('JSON object only');
  });

  it('reads property oracle answers back to IDs and counts every refusal kind', () => {
    const inventory = oraclePropertyInventory(sourceProperties, targetProperties, {
      sourceId: sourceProperties.id,
      targetId: targetProperties.id,
      candidates: [],
    });
    const good = parseOaeiPropertyOracleAssignments(
      '{"hasAuthor":"written by","email":"hasEmail"}',
      inventory,
    );
    expect(good.ok).toBe(true);
    if (!good.ok) return;
    expect(good.assignments).toEqual([
      { source: `${S2}email`, target: `${T2}hasEmail` },
      { source: `${S2}hasAuthor`, target: `${T2}writtenBy` },
    ]);
    const bad = parseOaeiPropertyOracleAssignments(
      '{"ghost":"written by","email":"ghost","hasAuthor":7}',
      inventory,
    );
    expect(bad.ok).toBe(true);
    if (!bad.ok) return;
    expect(bad.assignments).toEqual([]);
    expect(bad.dropped).toEqual({
      unknownSource: 1,
      unknownTarget: 1,
      ambiguousName: 0,
      nonStringTarget: 1,
    });
    expect(parseOaeiPropertyOracleAssignments('[]', inventory)).toEqual({
      ok: false,
      code: 'not-an-object',
    });
  });

  it('breaks property inventory, matched-pair and class-context ties deterministically', () => {
    const S3 = 'http://tie-p3.example/onto#';
    const T3 = 'http://tie-p3-t.example/onto#';
    const prop = (id: string, label: string) => ({
      id,
      kind: 'datatype' as const,
      domain: `${S3}Person`,
      range: 'http://www.w3.org/2001/XMLSchema#string',
      label,
    });
    const source: OntologyDocument = {
      id: 'http://tie-p3.example/onto',
      classes: [
        { id: `${S3}C1`, label: 'Same' },
        { id: `${S3}C2`, label: 'Same' },
      ],
      properties: [
        prop(`${S3}p1`, 'Same'),
        prop(`${S3}p2`, 'Same'),
        prop(`${S3}p4`, 'Same'),
        prop(`${S3}p3`, 'Same'),
      ],
    };
    const target: OntologyDocument = {
      id: 'http://tie-p3-t.example/onto',
      classes: [
        { id: `${T3}C1`, label: 'Z' },
        { id: `${T3}C2`, label: 'A' },
      ],
      properties: [prop(`${T3}t1`, 'Zeta'), prop(`${T3}t2`, 'Alpha')],
    };
    const propertyZone: AlignmentZone = {
      sourceId: source.id,
      targetId: target.id,
      candidates: [
        {
          id: 'p:one',
          entity: 'property',
          source: `${S3}p1`,
          target: `${T3}t1`,
          relation: 'same-as',
          cue: 'label-exact',
        },
        {
          id: 'p:two',
          entity: 'property',
          source: `${S3}p2`,
          target: `${T3}t2`,
          relation: 'same-as',
          cue: 'label-exact',
        },
      ],
    };
    const classZone: AlignmentZone = {
      sourceId: source.id,
      targetId: target.id,
      candidates: [
        {
          id: 'c:one',
          entity: 'class',
          source: `${S3}C1`,
          target: `${T3}C1`,
          relation: 'same-as',
          cue: 'label-exact',
        },
        {
          id: 'c:two',
          entity: 'class',
          source: `${S3}C2`,
          target: `${T3}C2`,
          relation: 'same-as',
          cue: 'label-exact',
        },
      ],
    };
    const inventory = oraclePropertyInventory(source, target, propertyZone, classZone);
    expect(inventory.matched).toEqual([
      { source: 'Same', target: 'Alpha' },
      { source: 'Same', target: 'Zeta' },
    ]);
    expect(inventory.source.map((entry) => entry.id)).toEqual([`${S3}p3`, `${S3}p4`]);
    expect(inventory.classes).toEqual([
      { source: 'Same', target: 'A' },
      { source: 'Same', target: 'Z' },
    ]);
  });

  it('builds the property verification prompt and describes missing endpoints by local name', () => {
    const inventory = oraclePropertyInventory(sourceProperties, targetProperties, {
      sourceId: sourceProperties.id,
      targetId: targetProperties.id,
      candidates: [],
    });
    const prompt = buildOaeiPropertyOracleVerificationPrompt(inventory, [
      { source: `${S2}email`, target: `${T2}hasEmail` },
      { source: 'http://ghost.example/a#Missing', target: `${T2}writtenBy` },
    ]);
    expect(prompt.user).toContain('1. source email (datatype; domain Person; range string)');
    expect(prompt.user).toContain('2. source Missing (object; domain ?; range ?)');
    expect(prompt.system).toContain('Answer false when one is broader');
    const concept = buildOaeiPropertyOracleVerificationPrompt(
      inventory,
      [
        { source: `${S2}email`, target: `${T2}hasEmail` },
        { source: 'http://ghost.example/a#Missing', target: `${T2}writtenBy` },
      ],
      'concept',
    );
    expect(concept.system).toContain('Different wording is not a reason to answer false');
    expect(concept.system).toContain('organise and organize');
    expect(concept.system).not.toContain('exactly the same relation');
    expect(concept.user).toBe(prompt.user);
    const context = buildOaeiPropertyOracleVerificationPrompt(
      inventory,
      [
        { source: `${S2}email`, target: `${T2}hasEmail` },
        { source: 'http://ghost.example/a#Missing', target: `${T2}writtenBy` },
      ],
      'concept-context',
    );
    expect(context.system).toBe(concept.system);
    expect(context.user).toBe(prompt.user);
  });
});
