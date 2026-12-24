/**
 * The asset directory: a character-budgeted listing of the domains a process already publishes.
 *
 * The runtime in `domain-tools.ts` renders exactly one domain's tools into a prompt and resolves
 * every call against that same domain. That left discovery unanswered: a host publishing several
 * domains had no way to tell a model what exists, and a model cannot ask for a domain it was never
 * told about. This module is the smallest answer: a pure projection over the surface's `domains`
 * and `list`, returning deterministic text under an explicit character ceiling plus the counts of
 * what did not fit.
 *
 * It is deliberately not an entity. There is no manifest, no version, no stored record, no
 * permission table and no second path that calls a tool: whether a name may be called is decided
 * by `surface.resolve` inside the loop, and a line here only says the domain exists.
 *
 * ## Determinism and truncation
 *
 * Lines are ordered by sorted domain name, so two calls over one surface produce the same bytes
 * regardless of the order the host declared its domains in. Truncation is reported rather than
 * hidden: a line is either whole, or its tool list is cut with `…` in the text and the unprinted
 * tools are counted in `omittedTools`; domains with no printed line are counted in
 * `omittedDomains`. A caller can therefore tell a complete directory from a clipped one without
 * comparing strings.
 */

/** One tool as the directory needs it: a name and nothing else. */
type DirectoryTool = { readonly name: string };

/** One domain's listing as `surface.list` answers it, structurally. */
type DirectoryListing =
  | {
      readonly ok: true;
      readonly description?: string;
      readonly tools: readonly DirectoryTool[];
    }
  | { readonly ok: false };

/**
 * The part of a tool surface the directory reads.
 *
 * Structural on purpose: the shipped surface lives behind `@agentix-e/cortex-memory` / the ontology
 * layer, and `cortex-ai`'s agent path must not depend on either. A host with its own surface that
 * exposes the same two calls can pass it here.
 */
export type AssetDirectorySurface = {
  /** Every published domain. The projection sorts a copy, so the input order is not observable. */
  readonly domains: readonly string[];
  /** One domain's listing, or why the surface holds no such domain. */
  readonly list: (domain: string) => DirectoryListing;
};

/** One listed domain and every tool it publishes, including tools clipped from `text`. */
interface AssetDirectoryEntry {
  readonly domain: string;
  readonly description: string;
  readonly tools: readonly string[];
}

/** The projection: budgeted text plus what was left out of it. */
export interface AssetDirectory {
  /** Deterministic text, one line per listed domain, never longer than `chars`. */
  readonly text: string;
  /** One entry per domain represented in `text`, in printed order. */
  readonly entries: readonly AssetDirectoryEntry[];
  /** Domains with no line in `text`: clipped by the ceiling or unreadable from the surface. */
  readonly omittedDomains: number;
  /** Tools not printed in `text`, across clipped tool lists and omitted domains. */
  readonly omittedTools: number;
}

/** The ceiling. Required: a directory with no budget is an unbounded prompt. */
export interface AssetDirectoryOptions {
  /** Hard character ceiling for `text`. Non-negative integer. */
  readonly chars: number;
}

const TOOLS_OPEN = ' [tools: ';
const OMITTED_MARK = ', …';

/** The line head before the first tool name; an empty description prints no dangling colon. */
function headOf(domain: string, description: string): string {
  return description === '' ? `${domain}${TOOLS_OPEN}` : `${domain}: ${description}${TOOLS_OPEN}`;
}

/**
 * The longest piece of one domain's line that fits in `room` characters, with how many tools it
 * left out, or `null` when not even the line head plus one tool fits.
 *
 * A clipped line always ends with the `…` marker when it dropped tools, so the text itself says it
 * is clipped and `omittedTools` says by how much.
 */
function clippedLine(
  domain: string,
  description: string,
  names: readonly string[],
  room: number,
): { readonly text: string; readonly omitted: number } | null {
  const head = headOf(domain, description);
  const shown: string[] = [];
  let length = head.length;
  for (const [index, name] of names.entries()) {
    const separator = shown.length === 0 ? '' : ', ';
    const remaining = names.length - index - 1;
    const marker = remaining > 0 ? OMITTED_MARK : '';
    if (length + separator.length + name.length + marker.length + 1 > room) break;
    shown.push(name);
    length += separator.length + name.length;
  }
  if (shown.length === 0) return null;
  const omitted = names.length - shown.length;
  return {
    // A clipped line always omits at least one tool: if every tool fitted, the whole line would
    // have fitted and this function would not have been called.
    text: `${head}${shown.join(', ')}${OMITTED_MARK}]`,
    omitted,
  };
}

/**
 * Project the published domains into a budgeted directory.
 *
 * Greedy by sorted domain name: each full line is added while it fits. The first line that does not
 * fit is clipped to as many of its tools as the remaining room allows; after that no further
 * domain is printed. Nothing here calls a model or executes a tool, and the result is a plain
 * frozen value that can be printed, logged or handed to `runDomainTools` through `directoryChars`.
 */
export function planAssetDirectory(
  surface: AssetDirectorySurface,
  options: AssetDirectoryOptions,
): AssetDirectory {
  const { chars } = options;
  if (!Number.isInteger(chars) || chars < 0) {
    throw new Error(
      `AssetDirectoryOptions.chars must be a non-negative integer, got ${String(chars)}.`,
    );
  }

  const domains = [...surface.domains].sort();
  const entries: AssetDirectoryEntry[] = [];
  const lines: string[] = [];
  let used = 0;
  let omittedDomains = 0;
  let omittedTools = 0;
  let closed = false;

  for (const domain of domains) {
    const listing = surface.list(domain);
    if (!listing.ok) {
      // The domains list named a domain the surface cannot list. It prints nothing, and its tools
      // are unknown, so only the domain count records it.
      omittedDomains += 1;
      continue;
    }
    const description = listing.description ?? '';
    const names = listing.tools.map((tool) => tool.name);
    if (closed) {
      omittedDomains += 1;
      omittedTools += names.length;
      continue;
    }
    const separator = lines.length === 0 ? 0 : 1;
    const full = `${headOf(domain, description)}${names.join(', ')}]`;
    if (used + separator + full.length <= chars) {
      lines.push(full);
      used += separator + full.length;
      entries.push({ domain, description, tools: [...names] });
      continue;
    }
    const clipped = clippedLine(domain, description, names, chars - used - separator);
    if (clipped === null) {
      closed = true;
      omittedDomains += 1;
      omittedTools += names.length;
      continue;
    }
    lines.push(clipped.text);
    used += separator + clipped.text.length;
    entries.push({ domain, description, tools: [...names] });
    omittedTools += clipped.omitted;
    closed = true;
  }

  const text = lines.join('\n');
  return Object.freeze({
    text,
    entries: Object.freeze(entries.map((entry) => Object.freeze(entry))),
    omittedDomains,
    omittedTools,
  });
}
