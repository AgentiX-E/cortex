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
  oracleInventory,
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
      source: `${S}Paper`,
      target: `${T}Paper`,
      relation: 'same-as',
      cue: 'label-exact',
    },
  ],
};

function classOf(id: string, name: string, parents: readonly string[] = []): OaeiOracleClass {
  return { id, name, parents };
}

describe('the oracle inventory', () => {
  it('lists the unmatched classes of both sides with sorted, deduplicated parents', () => {
    const inventory = oracleInventory(sourceDoc, targetDoc, zone);
    expect(inventory.matched).toEqual([{ source: 'Paper', target: 'Paper' }]);
    expect(inventory.source).toEqual([
      { id: `${S}Author`, name: 'Author', parents: ['Agent', 'Person'] },
      { id: `${S}NoLabel`, name: 'NoLabel', parents: [] },
    ]);
    expect(inventory.target).toEqual([
      { id: `${T}Agent`, name: 'Agent', parents: [] },
      { id: `${T}Contribution`, name: 'Contribution', parents: [] },
      { id: `${T}Person`, name: 'Person', parents: [] },
      { id: `${T}Unlabeled`, name: 'Unlabeled', parents: [] },
    ]);
  });

  it('falls back to the local name for a matched endpoint the documents do not declare', () => {
    const ghost: AlignmentZone = {
      sourceId: sourceDoc.id,
      targetId: targetDoc.id,
      candidates: [
        {
          id: 'ALIGN:ghost',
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
          source: `${S}One`,
          target: `${T}Zulu`,
          relation: 'same-as',
          cue: 'label-exact',
        },
        {
          id: 'ALIGN:two',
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
