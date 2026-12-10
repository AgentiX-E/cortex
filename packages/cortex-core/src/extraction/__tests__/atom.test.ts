/**
 * Placement: where an atom sits in the turn it came from, and the one bit `D1` is defined on.
 *
 * ## Why offsets are tested rather than assumed
 *
 * An atom's span is what makes it citable and erasable. The cheap implementation is `source.indexOf(text)`,
 * which returns `-1` for every distilled atom -- and `-1` passed to `slice` silently means "from the end",
 * so a renderer or an erasure built on that number would cite the wrong text and never throw. Half of this
 * file is about the distilled case for that reason: it is the case where a wrong answer looks like a valid
 * one.
 *
 * ## Why the fold is tested through the map
 *
 * Folding (case, quotes, whitespace runs) is what lets a turn and its atom be compared at all, and it is
 * also the only thing that can make an offset wrong. A fold that returns a string without a map back to the
 * original is the easy version and produces spans that index the folded text: off by one per collapsed
 * space, in a way that only shows up on the second turn. So every assertion here slices the **original**
 * text at the offsets and compares the result to what the reader would have seen.
 */

import { describe, expect, it } from 'vitest';

import { projectAtoms, verbatimShare } from '../atom.js';

const SOURCE =
  'By the way, I\u2019ve been really enjoying editing my photos in Lightroom and I moved to Berlin in March.';

describe('a verbatim atom points at its own bytes', () => {
  it('slices back to the atom', () => {
    const { atoms, refused } = projectAtoms(SOURCE, ['I moved to Berlin in March.']);
    expect(refused).toEqual([]);
    const [atom] = atoms;
    expect(atom?.verbatim).toBe(true);
    expect(SOURCE.slice(atom?.start, atom?.end)).toBe('I moved to Berlin in March.');
  });

  it('finds a run across a typographic apostrophe and a doubled space', () => {
    // The turn says `I’ve` with U+2019 and two spaces after the comma; the atom is written plain. Without
    // the map this matches in the folded text and the offsets land one character early from the comma on.
    const source = 'Well,  I\u2019ve moved to Berlin.';
    const { atoms } = projectAtoms(source, ["I've moved to Berlin."]);
    const [atom] = atoms;
    expect(atom?.verbatim).toBe(true);
    // The span points at the **original** bytes, so the citation reads as the turn reads -- typographic
    // apostrophe and all. A fold that returned offsets into the folded text would fail here on the
    // apostrophe's neighbour, which is the character after the doubled space.
    expect(source.slice(atom?.start, atom?.end)).toBe('I\u2019ve moved to Berlin.');
  });
});

describe('a distilled atom points at the passage, not at itself', () => {
  it('is not verbatim, and its window covers the words it draws on', () => {
    const { atoms } = projectAtoms(SOURCE, ['My favourite hobby is editing photos.']);
    const [atom] = atoms;
    expect(atom?.verbatim).toBe(false);
    const cited = SOURCE.slice(atom?.start, atom?.end);
    // The window has to contain both ends of the atom's evidence: "editing" near the start of the clause
    // and "photos" after it. A span of the atom's own length would satisfy neither.
    expect(cited.toLowerCase()).toContain('editing');
    expect(cited.toLowerCase()).toContain('photos');
  });

  it('ends the window at the end of the turn when the last word does', () => {
    // The scan walks forward while the folded text still has letters. A window that stopped at the stem would
    // cite four characters of a word; one that ran past the end would throw on the map.
    const source = 'I edit photos';
    const [atom] = projectAtoms(source, ['I was editing photos']).atoms;
    expect(atom?.verbatim).toBe(false);
    expect(source.slice(atom?.start, atom?.end)).toBe('edit photos');
  });

  it('covers a passage whose words appear in the opposite order to the atom', () => {
    // `Berlin` sits before `moved` in the turn, so the second word scanned ends earlier than the first. The
    // window is the range over both, which is the smallest passage that supports the claim.
    const source = 'Berlin is where I moved in March.';
    const [atom] = projectAtoms(source, ['I moved to Berlin in March.']).atoms;
    expect(atom?.verbatim).toBe(false);
    // The window ends at the last attested word, not at the turn's full stop: it cites the passage, and a
    // trailing punctuation mark is not part of what the atom drew on.
    expect(source.slice(atom?.start, atom?.end)).toBe('Berlin is where I moved in March');
  });

  it('keeps input order, because a prompt that reorders evidence cannot be re-read', () => {
    const { atoms } = projectAtoms(SOURCE, ['I moved to Berlin in March.', 'editing photos']);
    expect(atoms.map((atom) => atom.text)).toEqual([
      'I moved to Berlin in March.',
      'editing photos',
    ]);
  });
});

describe('what cannot be placed is refused rather than placed at zero', () => {
  it('refuses an atom whose words are not in this turn', () => {
    const { atoms, refused } = projectAtoms(SOURCE, ['The quarterly revenue forecast changed.']);
    expect(atoms).toEqual([]);
    expect(refused).toEqual(['unattested']);
  });

  it('refuses a one-word and a blank candidate as shape defects', () => {
    const { atoms, refused } = projectAtoms(SOURCE, ['Berlin', '   ']);
    expect(atoms).toEqual([]);
    expect(refused).toEqual(['empty', 'empty']);
  });

  it('refuses an entry that is not a string at all', () => {
    // The signature says `readonly string[]`, and the caller may be JavaScript or a JSON payload: the model's
    // reply is `unknown` until it is read. Refusing costs one branch; throwing inside a render costs a turn.
    const { atoms, refused } = projectAtoms(SOURCE, [42 as never]);
    expect(atoms).toEqual([]);
    expect(refused).toEqual(['empty']);
  });

  it('refuses an entry with no words, which is a number or a symbol', () => {
    // The token scan returns `null` for a string with no lowercase run, and `[]` is the answer that says
    // "nothing to place" rather than "placed at the start".
    const { refused } = projectAtoms(SOURCE, ['123 456 789']);
    expect(refused).toEqual(['empty']);
  });

  it('does not let one refusal stop the atoms after it', () => {
    const { atoms, refused } = projectAtoms(SOURCE, ['Berlin', 'I moved to Berlin in March.']);
    expect(refused).toEqual(['empty']);
    expect(atoms).toHaveLength(1);
  });
});

describe('verbatimShare is the reading D1 is defined on', () => {
  it('is null for no atoms, rather than zero', () => {
    // Zero would be quoted as "this arm distilled everything". A share over nothing is not a share.
    expect(verbatimShare([])).toBeNull();
  });

  it('counts the slices', () => {
    const { atoms } = projectAtoms(SOURCE, [
      'I moved to Berlin in March.',
      'My favourite hobby is editing photos.',
    ]);
    expect(verbatimShare(atoms)).toBe(0.5);
  });
});

describe('the offset map, through the only surface that matters', () => {
  it('places a run that follows a whitespace run, not one character early', () => {
    // `fold` is private, and these two cases are why it is tested at all: it is the only thing in this
    // module that can make an offset wrong while every string still matches. A collapsed whitespace run
    // shifts the map by one per space, and a lowercase mapping that changes length shifts it by one for
    // good. Both are asserted by slicing the original at the returned offsets.
    const doubled = 'Well,  I moved to Berlin.';
    const [afterSpaces] = projectAtoms(doubled, ['I moved to Berlin.']).atoms;
    expect(doubled.slice(afterSpaces?.start, afterSpaces?.end)).toBe('I moved to Berlin.');

    // `İ`.toLowerCase() is two code points. Folded naively, every offset after it moves by one, and this
    // slice loses its full stop -- which is exactly how the defect looks: plausible, and one character off.
    const dotted = '\u0130 said: I moved to Berlin.';
    const [afterDotted] = projectAtoms(dotted, ['I moved to Berlin.']).atoms;
    expect(dotted.slice(afterDotted?.start, afterDotted?.end)).toBe('I moved to Berlin.');
  });
});
