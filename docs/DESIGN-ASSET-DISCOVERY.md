# Asset discovery: a directory over published domains, not a resource entity

**Status:** design only, not implemented. T3 of `PLAN-TENCENTDB-AGENT-MEMORY-ADOPTION` (in
`cortex-docs`). No reading exists, and no paid dispatch is authorised by this document.

## 1. What already exists, and the one thing missing

The runtime for calling published tools is shipped and tested: `createToolSurface` partitions a
registry into domains, `runDomainTools` renders exactly one domain's listing into the prompt, resolves
a call against the same domain, validates its arguments, and feeds every refusal back as an
observation. Two of T3's three acceptance gates are therefore already properties of that runtime
rather than goals:

- an unpublished domain returns `stop: 'unknown-domain'` with `calls: 0`, `promptChars: 0` and no
  observations — no model call is made;
- a call to a tool held by a neighbouring domain is refused by `resolve` with the neighbour named and
  becomes an observation, as does a bad argument.

The missing piece is **discovery**: a host holding several published domains has no way to show the
model what exists before choosing one, and a model cannot ask for a domain it was never told about.
Today a caller must name the domain itself.

## 2. The contract: a directory, not an entity

What T3 adds is one pure projection over the surface the process already publishes:

```ts
export interface AssetDirectoryEntry {
  readonly domain: string;
  readonly description: string;
  readonly tools: readonly string[];
}

export interface AssetDirectory {
  /** Deterministic text, one line per listed domain. */
  readonly text: string;
  readonly entries: readonly AssetDirectoryEntry[];
  readonly omittedDomains: number;
  readonly omittedTools: number;
}

export interface AssetDirectoryOptions {
  /** Hard character ceiling for `text`. Required: a directory with no budget is an unbounded prompt. */
  readonly chars: number;
}
```

`planAssetDirectory(surface, options)` reads `surface.domains` (sorted), then `surface.list(domain)`
for each, and renders `domain: description [tools: name, name, ...]` per line. It makes no model call,
takes no `llm`, and does not resolve or execute anything. When the next line would exceed `chars`,
listing stops, `omittedDomains` counts the remaining domains, and within a line the tool list is cut
with `omittedTools` counting the rest — so truncation is visible in the value rather than inferred
from a shortened string.

The directory is deliberately **not** a stored artifact: there is no manifest, no version, no
permission table, no migration and no UI. Those are the parts of a Skills product whose measured
contribution in the reference report was 51.7 tokens over the boundary and refusal-as-data, at the
cost of state and I/O inside a package that promises neither. If a deployment wants discovery from a
model, it calls `planAssetDirectory` for the listing and still runs `runDomainTools` for the call.

## 3. Where it lives, and how it stays one enforcement path

| layer         | module                                     | what it owns                                 |
| ------------- | ------------------------------------------ | -------------------------------------------- |
| `cortex-core` | `ontology/evolution/allowlist.ts` (exists) | the partition, `list`, `resolve`, `render`   |
| `cortex-ai`   | `agent/asset-directory.ts` (new)           | the pure directory projection and its budget |
| `cortex-ai`   | `agent/domain-tools.ts` (exists)           | the only loop that calls a tool              |

The directory's types are structural, like `ToolListingView` in `tool-types.ts`: it needs
`domains: readonly string[]`, `list(domain)` with `ok`, `description`, `tools`, and nothing else. It
does not import the ontology layer, so the product path stays free of that dependency, and a test can
pass a fake surface.

The enforcement boundary is untouched. A directory line is what the model was told exists; whether a
call is admitted is decided by `surface.resolve(domain, tool)` inside `runDomainTools`. No code path
executes a tool named by the directory without that resolution.

## 4. Budgets and the acceptance gates

The existing runtime bounds calls and prompt characters: `maxSteps` bounds calls, `budgetChars`
bounds the sum of prompt characters, `observationChars` bounds one observation. A directory adds a
fixed prefix to the first prompt, so when it is passed through `runDomainTools` it is charged to the
same `budgetChars` ceiling rather than a second budget.

The T3 gates, stated so the implementation is testable without a model:

1. **Unpublished domain refused with zero calls.** Already enforced and tested on `runDomainTools`;
   the directory cannot list one because it iterates `surface.domains`. A property test asserts every
   domain in the text is in `surface.domains` and every `domain` outside it appears in no line.
2. **Out-of-domain calls become observations.** Already enforced by `resolve`; the directory test
   confirms that a tool name rendered from domain A still resolves only in A.
3. **Token and call bounds.** For every surface and `chars`, `text.length <= chars`, every line is
   deterministic and sorted, and repeated calls produce identical text. `runDomainTools` keeps its
   existing `maxSteps` / `budgetChars` bounds with and without a directory.

None of these needs an API call: they are deterministic properties of the projection and the
existing loop tests. `Z5` (asset-discovery token cost) is a measurement for a later dispatch and is
not claimed here.

## 5. What this does not decide

- Whether a model actually chooses the right domain with a directory. That is a behavioural question
  and needs a paired reading; the report's E8 scripted replies test the runtime contract, not model
  choice, and this document repeats that distinction instead of borrowing its 100%.
- Whether the directory is injected automatically. The default loop is unchanged; wiring is an
  opt-in option and a prompt-bytes change, so it would need the same byte-identity gate as
  `DESIGN-EXTRACTION-PATH.md`.
- Any caching of the directory across calls. If it later matters, it reuses the room planner's
  accounting rather than a new store.
