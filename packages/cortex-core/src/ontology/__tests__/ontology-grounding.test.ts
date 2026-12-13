/**
 * Grounding: the identifier that leaves is one the set declared, and the surface is the one that came in.
 *
 * The batch fixture is built so that every reason in the enum occurs in one pass, and the last test
 * asserts that: an enum member no input can reach is a refusal nobody can repair.
 */

import { describe, expect, it } from 'vitest';

import {
  GROUND_MEANING,
  GROUND_REASONS,
  declareIds,
  groundMentions,
  type GroundReason,
  type GroundingSet,
  type HeldMention,
} from '../grounding.js';

const VOCABULARY = [
  { id: 'GO:0008150', label: 'biological process', aliases: ['BP', 'biol. proc.'] },
  { id: 'GO:0009987', label: 'cellular process' },
  { id: 'GO:0003674', label: 'molecular function' },
  { id: 'GO:0005575', label: 'cellular component' },
  // Two identifiers that answer to one label, which is legal in a vocabulary assembled from two
  // sources and is the case the ambiguity rule exists for.
  { id: 'GO:0005623', label: 'cell' },
  { id: 'CL:0000000', label: 'cell' },
];

function declared(ids: unknown = VOCABULARY): GroundingSet {
  const reading = declareIds(ids);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.set;
}

function report(mentions: unknown, set: GroundingSet = declared()) {
  const reading = groundMentions(set, mentions);
  if (!reading.ok) throw new Error(reading.detail);
  return reading.report;
}

function heldOf(mentions: readonly unknown[]): readonly HeldMention[] {
  return report(mentions).held;
}

describe('declaring the closed set', () => {
  it('refuses a value that is not a list, and names the root', () => {
    const reading = declareIds({ id: 'GO:1', label: 'one' });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems).toHaveLength(1);
    expect(reading.problems[0]?.problem).toBe('not-a-list');
    expect(reading.problems[0]?.path).toBe('$');
  });

  it('says what a refused entry was, including null and a list', () => {
    const nullEntry = declareIds([null]);
    expect(nullEntry.ok).toBe(false);
    if (!nullEntry.ok) expect(nullEntry.problems[0]?.detail).toContain('null');
    const listEntry = declareIds([[]]);
    expect(listEntry.ok).toBe(false);
    if (!listEntry.ok) expect(listEntry.problems[0]?.detail).toContain('a list');
  });

  it('refuses an entry that is not a record, and keeps reading the rest', () => {
    const reading = declareIds(['GO:1', { id: 'GO:2', label: 'two' }]);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems.map((problem) => problem.problem)).toEqual(['not-a-record']);
    expect(reading.problems[0]?.path).toBe('$[0]');
  });

  it('refuses an empty identifier, including one that is only whitespace', () => {
    const reading = declareIds([{ id: '   ', label: 'x' }]);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems[0]?.problem).toBe('empty-identifier');
    expect(reading.problems[0]?.path).toBe('$[0].id');
  });

  it('refuses two declarations of one identifier, and names the first', () => {
    const reading = declareIds([
      { id: 'GO:1', label: 'one' },
      { id: 'GO:1', label: 'uno' },
    ]);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems[0]?.problem).toBe('duplicate-identifier');
    expect(reading.problems[0]?.detail).toContain('$[0]');
  });

  it('refuses an empty label, an aliases field that is not a list, and an empty alias', () => {
    const emptyLabel = declareIds([{ id: 'GO:1', label: '' }]);
    expect(emptyLabel.ok).toBe(false);
    if (!emptyLabel.ok) expect(emptyLabel.problems[0]?.problem).toBe('empty-label');

    const badAliases = declareIds([{ id: 'GO:1', label: 'one', aliases: 'one' }]);
    expect(badAliases.ok).toBe(false);
    if (!badAliases.ok) {
      expect(badAliases.problems[0]?.problem).toBe('not-a-list');
      expect(badAliases.problems[0]?.path).toBe('$[0].aliases');
    }

    const emptyAlias = declareIds([{ id: 'GO:1', label: 'one', aliases: [''] }]);
    expect(emptyAlias.ok).toBe(false);
    if (!emptyAlias.ok) {
      expect(emptyAlias.problems[0]?.problem).toBe('empty-alias');
      expect(emptyAlias.problems[0]?.path).toBe('$[0].aliases[0]');
    }
  });

  it('hands back no set at all when one entry was refused', () => {
    // Not a partial set: a set missing one identifier holds every mention of it as unknown, and that
    // hold is a repair instruction pointing at the vocabulary -- wrongly.
    const reading = declareIds([
      { id: 'GO:1', label: 'one' },
      { id: '', label: 'two' },
    ]);
    expect(reading.ok).toBe(false);
    expect('set' in reading).toBe(false);
  });

  it('trims the identifier and the label, so padding is not a second vocabulary', () => {
    const set = declared([{ id: '  GO:1  ', label: '  one  ' }]);
    expect(set.ids).toHaveLength(1);
    expect(set.ids[0]?.id).toBe('GO:1');
    expect(set.ids[0]?.label).toBe('one');
  });

  it('fingerprints the set without depending on declaration order', () => {
    const forward = declared([
      { id: 'GO:1', label: 'one' },
      { id: 'GO:2', label: 'two' },
    ]);
    const backward = declared([
      { id: 'GO:2', label: 'two' },
      { id: 'GO:1', label: 'one' },
    ]);
    expect(backward.fingerprint).toBe(forward.fingerprint);
  });

  it('fingerprints an omitted aliases list and an empty one alike', () => {
    const omitted = declared([{ id: 'GO:1', label: 'one' }]);
    const empty = declared([{ id: 'GO:1', label: 'one', aliases: [] }]);
    expect(empty.fingerprint).toBe(omitted.fingerprint);
  });

  it('fingerprints two vocabularies that differ in one alias differently', () => {
    const withoutAlias = declared([{ id: 'GO:1', label: 'one' }]);
    const withAlias = declared([{ id: 'GO:1', label: 'one', aliases: ['uno'] }]);
    expect(withAlias.fingerprint).not.toBe(withoutAlias.fingerprint);
  });
});

describe('grounding a batch', () => {
  it('resolves a label, and hands the surface back byte for byte', () => {
    const { grounded } = report([{ surface: '  Cellular Component ' }]);
    expect(grounded).toHaveLength(1);
    expect(grounded[0]?.id).toBe('GO:0005575');
    expect(grounded[0]?.via).toBe('label');
    expect(grounded[0]?.surface).toBe('  Cellular Component ');
  });

  it('matches a label regardless of case and inner whitespace', () => {
    const { grounded } = report([{ surface: 'CELLULAR   process' }]);
    expect(grounded[0]?.id).toBe('GO:0009987');
  });

  it('resolves an alias and says which form matched', () => {
    const { grounded } = report([{ surface: 'biol. proc.' }]);
    expect(grounded[0]?.id).toBe('GO:0008150');
    expect(grounded[0]?.via).toBe('alias');
  });

  it('prefers the label over an alias when both would match', () => {
    const { grounded } = report([{ surface: 'biological process' }]);
    expect(grounded[0]?.via).toBe('label');
  });

  it('accepts a proposed identifier whose own label is the surface', () => {
    const { grounded, held } = report([{ surface: 'molecular function', proposed: 'GO:0003674' }]);
    expect(held).toHaveLength(0);
    expect(grounded[0]?.via).toBe('proposed');
  });

  it('accepts a proposed identifier that the surface reaches through an alias', () => {
    const { grounded } = report([{ surface: 'BP', proposed: 'GO:0008150' }]);
    expect(grounded[0]?.via).toBe('proposed');
    expect(grounded[0]?.id).toBe('GO:0008150');
  });

  it('holds a proposed identifier the set never declared, which is the fabricated case', () => {
    const held = heldOf([{ surface: 'apoptosis', proposed: 'GO:0006915' }]);
    expect(held[0]?.reason).toBe('unknown-identifier');
    expect(held[0]?.candidates).toEqual(['GO:0006915']);
    expect(held[0]?.detail).toContain('GO:0006915');
    expect(held[0]?.detail.endsWith(GROUND_MEANING['unknown-identifier'])).toBe(true);
  });

  it('holds a real identifier attached to the wrong surface', () => {
    // The failure a fabricated-count metric cannot see: the identifier exists, the labelling is a lie.
    const held = heldOf([{ surface: 'apoptosis', proposed: 'GO:0008150' }]);
    expect(held[0]?.reason).toBe('label-mismatch');
    expect(held[0]?.detail).toContain('biological process');
    expect(held[0]?.candidates).toEqual(['GO:0008150']);
  });

  it('holds a surface nothing answers to, and names it', () => {
    const held = heldOf([{ surface: 'photosynthesis' }]);
    expect(held[0]?.reason).toBe('unknown-label');
    expect(held[0]?.detail).toContain('photosynthesis');
  });

  it('holds a surface two identifiers answer to, and names both', () => {
    const held = heldOf([{ surface: 'cell' }]);
    expect(held[0]?.reason).toBe('ambiguous-label');
    expect([...(held[0]?.candidates ?? [])].sort()).toEqual(['CL:0000000', 'GO:0005623']);
  });

  it('lets a proposal settle an ambiguity the vocabulary leaves open', () => {
    const { grounded, held } = report([{ surface: 'cell', proposed: 'CL:0000000' }]);
    expect(held).toHaveLength(0);
    expect(grounded[0]?.id).toBe('CL:0000000');
  });

  it('does not report one identifier twice when its label is also its alias', () => {
    const set = declared([{ id: 'GO:1', label: 'one', aliases: ['one', 'ONE'] }]);
    const reading = groundMentions(set, [{ surface: 'one' }]);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.report.grounded).toHaveLength(1);
    expect(reading.report.grounded[0]?.via).toBe('label');
  });

  it('holds a blank surface, and one that is not a string', () => {
    const blank = heldOf([{ surface: '   ' }]);
    expect(blank[0]?.reason).toBe('empty-surface');
    expect(blank[0]?.detail.endsWith(GROUND_MEANING['empty-surface'])).toBe(true);
    const notString = heldOf([{ surface: 7 }]);
    expect(notString[0]?.reason).toBe('not-a-mention');
    expect(notString[0]?.detail).toContain('$[0].surface');
  });

  it('holds an entry that is not a record, and a proposal that is not an identifier', () => {
    const notRecord = heldOf(['cellular process']);
    expect(notRecord[0]?.reason).toBe('not-a-mention');
    expect(notRecord[0]?.surface).toBe('');
    const notIdentifier = heldOf([{ surface: 'cellular process', proposed: 7 }]);
    expect(notIdentifier[0]?.reason).toBe('not-a-mention');
    expect(notIdentifier[0]?.detail).toContain('$[0].proposed');
  });

  it('refuses a batch that is not a list', () => {
    const reading = groundMentions(declared(), { surface: 'cell' });
    expect(reading.ok).toBe(false);
    if (!reading.ok) expect(reading.reason).toBe('not-a-list');
  });

  it('accounts for every mention it was given', () => {
    const batch = report([
      { surface: 'cell' },
      { surface: 'BP' },
      { surface: 7 },
      { surface: 'nothing like this' },
    ]);
    expect(batch.total).toBe(4);
    expect(batch.grounded.length + batch.held.length).toBe(batch.total);
    expect(batch.held.map((entry) => entry.index)).toEqual([0, 2, 3]);
  });

  it('admits only identifiers the set declared, which is the SPIRES property', () => {
    const set = declared();
    const { grounded, fabricated } = report(
      [
        { surface: 'BP' },
        { surface: 'cell', proposed: 'CL:0000000' },
        { surface: 'made up', proposed: 'GO:9999999' },
      ],
      set,
    );
    const declaredIds = new Set(set.ids.map((entry) => entry.id));
    for (const mention of grounded) expect(declaredIds.has(mention.id)).toBe(true);
    // Both the type and the value: the type stops a branch that would increment it, the value proves
    // no branch exists today.
    expect(fabricated).toBe(0);
    expect(Object.is(fabricated, 0)).toBe(true);
  });

  it('reaches every reason the enum declares, so none is dead', () => {
    const reasons = new Set<GroundReason>();
    for (const mention of [
      { surface: 'apoptosis', proposed: 'GO:0006915' },
      { surface: 'apoptosis', proposed: 'GO:0008150' },
      { surface: 'photosynthesis' },
      { surface: 'cell' },
      { surface: '' },
      { surface: 7 },
    ]) {
      const held = heldOf([mention]);
      if (held[0] !== undefined) reasons.add(held[0].reason);
    }
    expect([...reasons].sort()).toEqual([...GROUND_REASONS].sort());
  });

  it('defines every reason in one sentence, and appends that sentence to every hold', () => {
    expect(Object.keys(GROUND_MEANING)).toEqual([...GROUND_REASONS]);
    for (const reason of GROUND_REASONS) expect(GROUND_MEANING[reason].length).toBeGreaterThan(20);
    const holds = heldOf([
      { surface: 'apoptosis', proposed: 'GO:0006915' },
      { surface: 'cell' },
      { surface: 7 },
    ]);
    for (const entry of holds)
      expect(entry.detail.endsWith(GROUND_MEANING[entry.reason])).toBe(true);
  });
});
