# Asset discovery: a directory over published domains, not a resource entity

**Status:** implemented (2026-12-24) as T3 of `PLAN-TENCENTDB-AGENT-MEMORY-ADOPTION` (in
`cortex-docs`). The projection and its opt-in wiring are tested without a model call; no paid reading
exists and none is claimed here.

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

The missing piece was **discovery**: a host holding several published domains had no way to show the
model what exists before choosing one, and a model cannot ask for a domain it was never told about.
A caller had to name the domain itself.

## 2. The contract: a directory, not an entity

What T3 adds is one pure projection over the surface the process already publishes:

```ts
export interface AssetDirectory {
  /** Deterministic text, one line per listed domain, never longer than `chars`. */
  readonly text: string;
  /** One entry per domain represented in `text`, in printed order. */
  readonly entries: readonly {
    readonly domain: string;
    readonly description: string;
    readonly tools: readonly string[];
  }[];
  /** Domains with no line in `text`: clipped by the ceiling or unreadable from the surface. */
  readonly omittedDomains: number;
  /** Tools not printed in `text`, across clipped tool lists and omitted domains. */
  readonly omittedTools: number;
}

export interface AssetDirectoryOptions {
  /** Hard character ceiling for `text`. Required: a directory with no budget is an unbounded prompt. */
  readonly chars: number;
}

export function planAssetDirectory(
  surface: AssetDirectorySurface,
  options: AssetDirectoryOptions,
): AssetDirectory;
```

`AssetDirectorySurface` is structural: `{ domains, list }`. `planAssetDirectory` reads `surface.domains`
(sorted on a copy, so declaration order is not observable), calls `surface.list(domain)` for each, and
renders one line per listed domain: `domain: description [tools: name, name, …]`. A domain with an
empty description prints `domain [tools: …]` without a dangling colon. The projection makes no model
call, takes no `llm`, and does not resolve or execute anything.

Truncation is reported in the value rather than hidden in a prefix:

- a line is printed whole while it fits under `chars`;
- the first line that does not fit is clipped to as many tools as the remaining room allows, its text
  ends with the `…` marker, and the unprinted tools are counted in `omittedTools`; the entry keeps the
  domain's full tool list so structured consumers still see it;
- if not even one tool fits, that domain and every later domain are counted in `omittedDomains` and
  their tools in `omittedTools`, and no further line is printed;
- `entries` has one element per line in `text`; `text` never exceeds `chars`;
- a domain that `surface.list` refuses contributes to `omittedDomains` and nothing else, because its
  tools are unknown.

`chars` must be a non-negative integer; anything else throws before any listing is read.

The directory is deliberately **not** a stored artifact: there is no manifest, no version, no
permission table, no migration and no UI. Those are the parts of a Skills product whose measured
contribution in the reference report was 51.7 tokens over the boundary and refusal-as-data, at the
cost of state and I/O inside a package that promises neither. If a deployment wants discovery from a
model, it calls `planAssetDirectory` for the listing and still runs `runDomainTools` for the call.

## 3. Where it lives, and how it stays one enforcement path

| layer         | module                                     | what it owns                                           |
| ------------- | ------------------------------------------ | ------------------------------------------------------ |
| `cortex-core` | `ontology/evolution/allowlist.ts` (exists) | the partition, `list`, `resolve`, `render`             |
| `cortex-ai`   | `agent/asset-directory.ts` (new)           | the pure directory projection and its budget           |
| `cortex-ai`   | `agent/domain-tools.ts` (exists)           | the only loop that calls a tool, and the opt-in wiring |

The directory's input type is structural, like `ToolListingView` in `tool-types.ts`: it needs
`domains: readonly string[]`, `list(domain)` with `ok`, `description`, `tools`, and nothing else. It
does not import the ontology layer, so the product path stays free of that dependency, and a test can
pass a fake surface.

The enforcement boundary is untouched. A directory line is what the model was told exists; whether a
call is admitted is decided by `surface.resolve(domain, tool)` inside `runDomainTools`. No code path
executes a tool named by the directory without that resolution.

The wiring is opt-in through one option, `ToolRunOptions.directoryChars`. Absent, the runtime adds no
block and no bytes — the prompt is identical to a runtime without discovery. Present, the runtime
calls `planAssetDirectory` once per run and prints

```
PUBLISHED DOMAINS:
<directory text>
```

between the header and `TASK:`. The block is charged to the same `promptChars` / `budgetChars` ceiling
as the rest of the prompt, the domain's own rendered tool list is unchanged, and resolution still uses
the same domain. `directoryChars` requires `surface.domains`; a structural surface that cannot
enumerate its domains is refused with an error instead of receiving a directory that claims there are
none.

## 4. Budgets and the acceptance gates

The existing runtime bounds calls and prompt characters: `maxSteps` bounds calls, `budgetChars`
bounds the sum of prompt characters, `observationChars` bounds one observation. A directory adds a
fixed prefix to each prompt, so when it is passed through `runDomainTools` it is charged to the same
`budgetChars` ceiling rather than a second budget.

The T3 gates, stated so the implementation is testable without a model:

1. **Unpublished domain refused with zero calls.** Already enforced and tested on `runDomainTools`
   (with and without `directoryChars`); the directory cannot list one because it iterates
   `surface.domains`. The property loop asserts every domain line in `text` belongs to
   `surface.domains`.
2. **Out-of-domain calls become observations.** Already enforced by `resolve`; the directory test
   confirms a rendered domain's line still resolves only against that domain.
3. **Token and call bounds.** For every budget tested, `text.length <= chars`, every line is
   deterministic and sorted, repeated calls produce identical text, output is frozen, and
   `printed tools + omittedTools` equals the published tool total. `runDomainTools` keeps its existing
   `maxSteps` / `budgetChars` bounds with and without a directory.

None of these needs an API call: they are deterministic properties of the projection and the existing
loop tests. `Z5` (asset-discovery token cost) is a measurement for a later dispatch and is not claimed
here.

## 5. What this does not decide

- Whether a model actually chooses the right domain with a directory. That is a behavioural question
  and needs a paired reading; the report's E8 scripted replies test the runtime contract, not model
  choice, and this document repeats that distinction instead of borrowing its 100%.
- Any default-on injection. The default loop is unchanged; enabling `directoryChars` is a prompt-bytes
  change an operator opts into with an explicit ceiling.
- Any caching of the directory across calls. It is rebuilt per run from the same surface, which is a
  pure function of the surface and the ceiling; if that later costs something measurable, it reuses
  the room planner's accounting rather than a new store.
