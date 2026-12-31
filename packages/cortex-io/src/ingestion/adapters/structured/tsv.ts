/**
 * TSV adapter: tab-delimited rows with backslash escapes and no quoting, sharing the row loop with csv.
 *
 * ## Why a separate format and not a csv with a flag
 *
 * A `.tsv` is a deliberate declaration that tabs are field separators and that commas inside a field
 * are data, so the hint can resolve it without sniffing and a csv sniff that happens to find commas
 * cannot claim it first. The row rules — refusals instead of padding, one line per row — are the csv
 * rules; the field spelling is not. A double quote is data in tsv, and `\t`, `\n`, `\r` and `\\`
 * are unescaped, which is what the tsv exporter writes, so an exported table reads back unchanged.
 */

import type { AdapterEntry } from '../../spi/contracts.js';
import { createDelimitedAdapter } from './delimited.js';

/** The tsv adapter's entry, as registered in the built-in table. */
export const tsvAdapter: AdapterEntry = createDelimitedAdapter({
  formatId: 'tsv',
  delimiter: '\t',
  extensions: ['.tsv', '.tab'],
  quoting: false,
});
