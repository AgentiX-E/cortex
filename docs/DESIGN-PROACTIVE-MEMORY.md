# Proactive memory and session continuity

**Issue:** #9. **Packages:** `cortex-core`, `cortex-memory`, `cortex-playground`, `cortex-eval`.

Two opt-in profiles sit beside the shipped memory kernel. The first, the proactive memory profile,
decides whether an open intention (a promise, a to-do, a fact awaiting confirmation) should be
raised now given an observation. The second, session continuity, keeps a same-session multi-turn
window with a deterministic extractive summary and a cross-session view bounded by owner and
device. Neither profile calls a model, adds a retriever or changes the default path: a host that
passes no switch keeps the existing behaviour and no table is created or read.

## Contract

| Concern | Where |
| --- | --- |
| Types, closed sets, schema strings, table names | `packages/cortex-core/src/proactive/types.ts`, `src/session/types.ts` |
| Lifecycle state machine | `packages/cortex-core/src/proactive/lifecycle.ts` |
| Switch resolution and overlap gate | `packages/cortex-core/src/proactive/gate.ts` |
| Decision cascade | `packages/cortex-core/src/proactive/decision.ts` |
| Extractive session summary | `packages/cortex-core/src/session/session-summary.ts` |
| Scope degradation | `packages/cortex-core/src/session/session-scope.ts` |
| Table adapters | `packages/cortex-memory/src/proactive/`, `src/session/` |
| Proactive view and session provider | `packages/cortex-memory/src/proactive/proactive-memory.ts`, `session-provider.ts` |
| Session window and cross-session view | `packages/cortex-memory/src/session/session-window.ts`, `cross-session.ts` |
| Skill provenance and outcomes | `packages/cortex-memory/src/session/skill-provenance.ts` |
| Read-only playground view | `packages/cortex-playground/src/session-view.ts` |
| Evaluation arms, verdicts, statistics, adapters | `packages/cortex-eval/src/proactive/`, `src/session/`, `src/adapters/` |
| E2E registry and audit | `packages/cortex-eval/src/e2e-registry.json`, `tools/audit-e2e-registry.mjs` |

The schema strings are `operon.proactive.decision/1`, `operon.proactive.open-loop/1`,
`operon.proactive.observation/1`, `cortex.session.summary/1` and `cortex.skill.provenance/1`. The
six tables are `proactive.open_loop`, `proactive.observation`, `proactive.spoken`,
`session.registry`, `session.summary` and `skill.provenance`, plus `session.turn` for the turn rows
the registry owns. Each table carries one schema marker row under the reserved key `__schema__`;
a read against a table that was never ensured fails with `ProactiveStoreError` or
`SessionStoreError` rather than returning an empty list.

## Switches

`resolveProactiveSwitch(input, env)` resolves in four layers: a programmatic boolean, then an
object `{ enabled }`, then the environment string (`CORTEX_PROACTIVE`, or `CORTEX_SESSION` when
the caller names that switch), then the default off. Environment values accept `1/true/yes/on` and
`0/false/no/off` case-insensitively; anything else raises `ProactiveConfigError`. When the switch
is off, `consult` returns `silent` with reason `switch-off` without touching storage, and
`createProactiveStore`/`createSessionRegistry` are never asked to ensure tables.

## Lifecycle and decision

Statuses are the closed set `open`, `armed`, `spoken`, `dismissed`, `resolved`, `expired`,
`superseded`. `transition` is pure: an illegal transition returns the original state with a
`refusal` of `illegal` or `terminal`, `observe` is always accepted without changing the state and
`resolve` stamps `resolvedAt`.

`decideProactive` walks one fixed cascade: `switch-off`, `no-open-loop`, `expired`, `not-due`,
`already-spoken`, `low-overlap`, `low-confidence`, `speak`. The observation being judged is the
last entry of `observations`. The overlap score is the stop-word-filtered coverage of the
intention's target words by the observation; `speak` requires both the overlap threshold and the
confidence threshold, and ties break by loop id. The same input always produces the same
`ProactiveDecision`.

## Echo suppression and write-behind

`consult` appends the observation to the log before reading (write-behind), removes any stored
copy with the same digest from the evidence read, appends the current observation last, and only
then decides. On `speak` it writes the spoken ledger entry, moves the loop to `spoken` and promotes
the observation through the existing `admitTurns` gate. The observation log deduplicates by digest,
so the current observation can never enter evidence twice. A reader of the session window calls
`context` before ingesting the current turn (using `beforeTurn` for the next ordinal), which is how
the current turn stays out of its own evidence.

## Session window and cross-session view

`createSessionWindow` validates that `ordinal` is a non-negative integer strictly greater than the
session's largest stored ordinal, appends the turn to `session.turn`, touches `session.registry`,
and when the session grows past `recentTurns` (default 8) summarises every earlier turn into
`session.summary` with `summarizeSession`. The summary is extractive and deterministic: first
sentence of the earliest turn, last sentence of the latest turn, promise-cue sentences in between,
clipped to `summaryChars` (default 1,200) keeping both ends, with a digest over the turns so any
reader can recompute and compare it. `context` ranks turns with the injected memory's `search` (or
word overlap when the port has none) and spends the budget through `selectTurnsWithinBudget`.

`createCrossSessionView` routes `recall` through `scopeFilter`: a `cross-session` or `all` request
missing either `owner` or `deviceId` degrades to the asked session and reports `degraded: true`.
Sessions of the owner are screened by summary overlap (a session with no summary stays a candidate),
then ranked with `selectSessionBudget`. Evidence is ordered by score, session id and ordinal and
deduplicated by `(sessionId, ordinal)`. `carryOver` returns the owner's `open` and `armed` loops.

## Skill provenance

`rememberArtifact` stores `SkillProvenance` (`artifactId`, `kind`, optional `skillId`, `sessionIds`,
`digest`, optional `environmentKey`) in `skill.provenance`; `environmentKey` is validated as 64
lowercase hex characters and stored and returned unchanged, and omitted when not supplied so the
serialised shape matches the baseline definition. `recordSkillOutcome` stores one outcome per
`(skillId, sessionId, at)`, and `skillTraces` aggregates outcomes per session in time order.
Cortex never parses lockfiles, package managers or environment directories; the environment key is
an opaque string computed by the host.

## Evaluation and registry

`cortex-eval` exposes two proactive arms (`off`, `on`, thresholds injectable), six verdict classes
(`perfect`, `hit`, `over-trigger`, `early`, `late`, `missed`), exact McNemar, Wilson intervals and
Cohen's kappa, plus a deterministic report writer whose timestamp is an input. Session evaluation
has three arms (`session-off`, `session-on`, `cross-session-on`). Six benchmark adapters (`locomo`,
`longmemeval`, `membench`, `memorybench`, `memoryagentbench`, `beam`) convert fixed JSON
projections and compute metrics through injected answerer and judge ports; they call no model.
`packages/cortex-eval/src/e2e-registry.json` (schema `cortex.e2e.registry/1`) maps every feature to
a runnable test command across layers L0-L5, and `tools/audit-e2e-registry.mjs` checks schema,
unique ids, layer coverage and that each command's package and test file exist.

## Boundaries and known limits

- `cortex-core/src/proactive` and `src/session` are zero-I/O: no `node:*` import, no `process.env`,
  no `Date.now`, no `Math.random`; a source-scan test asserts this.
- No new dependency; no model call; no new retriever. Cross-session and window ranking reuse
  `selectSessionBudget` and `selectTurnsWithinBudget`.
- `dueAt` is a TTL (expiry) stamp only — the adjudicated Option A reading of issue #9 §3.2, whose
  literal semantics are kept unchanged: `now >= dueAt` reports `expired`, and a live loop whose
  `dueAt` is in the future reports `not-due`, so a loop that carries `dueAt` is never raised.
  **Reminder timing is host-scheduled**: a host that wants "remind me at T" stores the loop
  without `dueAt` and calls `consult` when its own clock reaches T. A host that uses `dueAt` as a
  TTL must expire the loop itself (`transition(loop, 'expire', now)` through the open-loop store)
  because `consult` is pure and never writes a status, and `carryOver` keeps every `open` or
  `armed` loop — an un-expired loop past its `dueAt` would otherwise be carried forever. No public
  contract field, status or schema string changed in this adjudication.
- Public benchmark numbers are not claimed in this document. The adapters were exercised on fixed
  fixtures and deterministic arms; no external model or dataset download ran here.
