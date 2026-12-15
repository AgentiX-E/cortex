/**
 * The tolerant JSON scanner two readers share: the retrieval loop and the domain tool runtime.
 *
 * Both parse a reply a model wrote under a JSON-object contract, and both need the same three
 * recoveries — brace-balanced slicing, a truncated-tail refusal, and the unambiguous spelling
 * repairs. Keeping one copy is what makes "the two readers agree on what a reply means" a property
 * rather than a coincidence.
 */
/**
 * Every brace-balanced top-level object in `raw`, in order.
 *
 * ## Why this is a scan and not `indexOf('{') .. lastIndexOf('}')`
 *
 * That slice was the first version, and it was wrong on a reply that carries more than one object:
 * a thinking model restates the three example shapes while it reasons and then emits its decision,
 * and a model that adds a remark after its decision can put another object in the remark. From the
 * first `{` to the last `}` is then not an object at all -- it is two objects and the prose between
 * them -- so `JSON.parse` fails and a decision the reader actually made is recorded as `not-json`.
 * One lost question per such reply, with a reason that blames the JSON.
 *
 * The scan counts depth and tracks double-quoted strings, so a `}` inside a query value is not a
 * boundary and a nested object does not end the outer one early. Escapes inside strings are
 * honoured for the same reason. Curly quotes need no state here: they carry no braces, and the
 * repair below converts them after the slice is cut.
 */
export function objectSlices(raw: string): string[] {
  const slices: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        slices.push(raw.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return slices;
}

/**
 * Whether `raw` ends with an UNCLOSED object that is itself a decision attempt.
 *
 * `objectSlices` drops an object whose brace never closes — correctly, since it cannot be parsed.
 * But a reasoning model that echoes the example shapes and then starts its real decision can run
 * out of `max_tokens` mid-object, leaving the one object that matters as the truncated tail. Taking
 * the last CLOSED decision then returns an earlier example: the loop is told "answer / evidence is
 * sufficient" when the reader never finished deciding, so it stops without dispatching the search
 * the reader was about to ask for. A truncated decision is a contract failure, and the policy is to
 * record that as `not-json` rather than disguise it as a stop.
 *
 * Only an unclosed object that names `action` qualifies. Prose ending in `{"note":` or a stray `{
 * must not erase a complete decision the reader did make.
 */
export function endsWithTruncatedAction(raw: string): boolean {
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0) start = -1;
    }
  }
  // An unclosed object (depth > 0) whose opening brace is still tracked means the scan ended
  // inside it. It is a decision attempt only if it names `action`.
  return depth > 0 && start >= 0 && /"?action"?\s*:/.test(raw.slice(start));
}

/**
 * Repair the two unambiguous spelling defects — a trailing comma before a closing brace/bracket,
 * and typographic quotes used as string delimiters — by rewriting ONLY structure outside strings.
 *
 * The first version used two global `replace` calls: `,\s*([}\]])` and `[“”]`. Both are
 * string-blind, so a `,}` or a curly quote inside a QUERY VALUE was rewritten along with the real
 * defects. `{"action":"search","query":"a,} b",}` had its term changed to `a} b`, and a query with
 * a typographic quote inside it became unparseable and lost the decision entirely — the repair
 * meant to rescue the reply corrupted the one field that carried the reader's intent. This scan
 * tracks double-quoted strings (with escapes), drops a comma only when the next significant
 * character outside a string is `}` or `]`, and normalises curly quotes only when they open or
 * close a string. Byte content inside a string is copied verbatim.
 */
function repairJson(slice: string): string {
  let out = '';
  // Which character opened the current string: `"` (straight) or `“` (typographic). Knowing it is
  // essential — a typographic quote inside a straight-quoted value is CONTENT, not a delimiter.
  // A string-blind `replace(/[“”]/g, '"')` could not tell the two apart and corrupted the value.
  let openQuote = '';
  let escape = false;
  for (let i = 0; i < slice.length; i += 1) {
    const ch = slice[i]!;
    if (openQuote !== '') {
      const closes = openQuote === '"' ? ch === '"' : ch === '”';
      if (!escape && closes) {
        out += '"'; // normalise the closing quote to straight
        openQuote = '';
      } else {
        out += ch; // content — copied verbatim, including any quote of the other kind
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
      }
      continue;
    }
    if (ch === '"' || ch === '“') {
      out += '"'; // normalise the opening quote to straight
      openQuote = ch;
      continue;
    }
    if (ch === ',') {
      // A trailing comma is one followed, ignoring whitespace, by a closing brace/bracket. Look
      // ahead without consuming; if it is not trailing, keep the comma as-is.
      let j = i + 1;
      while (j < slice.length && /\s/.test(slice[j]!)) j += 1;
      if (slice[j] === '}' || slice[j] === ']') continue; // drop the comma; whitespace is copied next
    }
    out += ch;
  }
  return out;
}

/** One sliced object, as a record, or `undefined` when neither parse nor repair succeeded. */
export function parseObject(slice: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(slice) as Record<string, unknown>;
  } catch {
    try {
      return JSON.parse(repairJson(slice)) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
}
