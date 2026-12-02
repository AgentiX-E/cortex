/**
 * Reading the reader.
 *
 * ## Why this is tolerant where the rest of the repository is strict
 *
 * Everything else in this campaign parses a shape it also produced: an artifact this repository
 * wrote, a census this repository built. This parses a **model's** reply, and the population of
 * ways to reply with the right decision is large. Measured across the dispatching runs: a fenced
 * block, one sentence of preamble before the object, a trailing comma, and -- from a thinking model
 * that ran out of `max_tokens` mid-object -- a truncated one.
 *
 * The policy is therefore: recover what is unambiguous, and record what is not. Never throw. A run
 * that loses one question to an unreadable reply is a reading; a run that loses the dispatch is a
 * morning.
 *
 * ## Why an unknown action is `unparsed` rather than `answer`
 *
 * Because "the model said something this loop does not understand" and "the model said it has
 * enough evidence" are different facts about different problems, and the second one is a stop while
 * the first one is a contract failure that should show up in the artifact's counts. Defaulting to
 * `answer` would make a broken contract look like a working mechanism with a short budget.
 */
import type { Decision } from './types.js';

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
function objectSlices(raw: string): string[] {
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
function endsWithTruncatedDecision(raw: string): boolean {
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
function parseObject(slice: string): Record<string, unknown> | undefined {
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

/**
 * One reply, as a decision.
 *
 * `reason` is carried on the `unparsed` branch rather than logged, because the trace is the only
 * place a dispatch's reader behaviour survives, and "eleven of these were `not-json`" is the
 * sentence that decides whether the next iteration changes the contract or the model.
 */
/**
 * Which object wins when a reply carries several.
 *
 * ## Why the last decision, and why non-decisions are skipped
 *
 * A reasoning model writes the three example shapes back while it deliberates and then emits its
 * conclusion, so among objects that carry a decision the **last** is the one it settled on. An
 * object with no recognised `action` is not a decision -- it is a remark, an example with a
 * placeholder, or a nested value -- and skipping it keeps a trailing aside from overriding the
 * verdict. If no object parses at all, that is the same `not-json` as a reply with no object; if
 * objects parse but none carries a recognised action, the last such object names the failure
 * (`unknown-action:…`), which is the diagnostic a contract change needs.
 *
 * No `typeof` guard on the parsed value, and that is a measurement rather than an oversight: every
 * slice starts with `{` and ends with `}`, so `JSON.parse` yields an object or throws, and a
 * `not-object` branch would be a branch no reply could reach. The campaign's rule for an
 * unreachable branch is to delete it, because a branch no test can take is a branch whose behaviour
 * is a guess.
 */
function decisionFromRecord(record: Record<string, unknown>): Decision {
  const action = record['action'];
  if (action === 'answer') return { action: 'answer' };
  if (action === 'search') {
    const query = record['query'];
    // A number or an object here is a model that filled the field with the wrong thing; the loop
    // treats it as an empty query rather than as prose, because a search with no words is a stop
    // and a stop is what the reader was asking for either way.
    if (typeof query !== 'string') return { action: 'search', query: '' };
    return { action: 'search', query: query.trim() };
  }
  if (action === 'session') {
    const turn = record['turn'];
    // `Number(...)` on a digit string: a model that quotes the id has still named the id, and
    // refusing it would penalise it for JSON that carries the same information. But `Number("")`
    // and `Number("   ")` are both 0, which would open session 0 and silently absorb evidence the
    // reader never named — an empty or whitespace-only field is an ABSENT id, not id zero. Trim
    // first and refuse the empty case before letting `Number` interpret it.
    const id =
      typeof turn === 'number'
        ? turn
        : typeof turn === 'string' && turn.trim() !== ''
          ? Number(turn.trim())
          : Number.NaN;
    if (!Number.isInteger(id)) return { action: 'unparsed', reason: 'session-without-turn' };
    return { action: 'session', turn: id };
  }
  return { action: 'unparsed', reason: `unknown-action:${String(action)}` };
}

export function parseDecision(raw: string): Decision {
  // A truncated decision in the tail is the reader's uncompleted conclusion, not an echo. Report
  // the contract failure rather than returning an earlier, closed example as if it were the answer.
  if (endsWithTruncatedDecision(raw)) {
    return { action: 'unparsed', reason: 'not-json' };
  }
  let lastDecision: Decision | undefined;
  let lastUnknown: Decision | undefined;
  for (const slice of objectSlices(raw)) {
    const record = parseObject(slice);
    if (record === undefined) continue;
    const decision = decisionFromRecord(record);
    if (decision.action === 'unparsed') {
      lastUnknown = decision;
    } else {
      // A recognised action is a decision the reader actually made; a later one supersedes an
      // earlier restatement of the contract. Non-decisions never displace it.
      lastDecision = decision;
    }
  }
  return lastDecision ?? lastUnknown ?? { action: 'unparsed', reason: 'not-json' };
}
