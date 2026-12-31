/**
 * CSV adapter: a header chunk plus one chunk per data row, each row carrying its cells.
 *
 * ## Why a row is refused rather than padded
 *
 * A row whose field count differs from the header is either a broken quote or a delimiter collision
 * hiding inside an unquoted field. Padding it or truncating it produces a table that parses and is
 * wrong, and every downstream number is then wrong with no record of where it came from. The decoder
 * emits a `decode-failed` refusal naming the line and both counts, and the row is not in the bundle.
 *
 * ## Why a quoted field cannot span lines
 *
 * A multi-line quoted field would make a "row" a range of lines, and the cell-to-source mapping
 * would need a position inside a quoted value — none of which this decoder claims. A quote left
 * open at the end of a line is refused as `decode-failed` instead of being guessed at on the next
 * line, so a truncated file cannot silently reflow into a different table.
 *
 * The row loop is shared with the tsv adapter through `createDelimitedAdapter`; this module is the
 * csv declaration of that format.
 */

import type { AdapterEntry } from '../../spi/contracts.js';
import { createDelimitedAdapter } from './delimited.js';

/** The csv adapter's entry, as registered in the built-in table. */
export const csvAdapter: AdapterEntry = createDelimitedAdapter({
  formatId: 'csv',
  delimiter: ',',
  extensions: ['.csv'],
  quoting: true,
});
