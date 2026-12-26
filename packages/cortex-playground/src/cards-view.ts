/**
 * The memory-card summary as a closed component tree.
 *
 * A card's text is the user's own words and may contain any character, so it never enters a
 * component prop: the catalogue refuses markup characters on strings, and a memory page that
 * refused a card because its note said "a < b" would be a view that cannot show the notes it
 * exists for. The tree therefore carries counts and the replica name only; `renderCardsPage` in
 * `portal.ts` prints the card texts with `escapeHtml` outside the tree, the same way the upload
 * page prints the file name.
 */

import type { CardReplica } from './cards.js';
import type { TreeNode } from './components.js';

/**
 * The card summary tree: one panel with the replica name and three counts.
 *
 * Counts rather than the cards themselves also keep the tree small on a long-lived replica; the
 * panel is the header of the page, not its list.
 */
export function cardsComponent(replica: CardReplica): TreeNode {
  const total = replica.cards.length;
  const active = replica.cards.filter((card) => !card.deleted).length;
  return {
    kind: 'panel',
    props: { title: 'Memory cards' },
    children: [
      { kind: 'metric', props: { label: 'replica', value: replica.replica } },
      { kind: 'metric', props: { label: 'cards', value: String(total) } },
      { kind: 'metric', props: { label: 'active', value: String(active) } },
      { kind: 'metric', props: { label: 'forgotten', value: String(total - active) } },
    ],
  };
}
