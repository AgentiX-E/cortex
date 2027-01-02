# @agentix-e/cortex-eval

The evaluation harness for [Cortex](https://github.com/AgentiX-E/cortex): dataset types, the
`MemorySystem` contract, scoring, paired statistics and ablation helpers. It is published so the
numbers quoted for Cortex can be reproduced from a package rather than from a checkout.

## Install

```bash
pnpm add @agentix-e/cortex-eval
```

## Usage

Every memory system the harness can measure implements one tiny contract; everything else on it is
optional routing for a question shape:

```ts
import type { MemorySystem } from '@agentix-e/cortex-eval';

const echo: MemorySystem = {
  name: 'echo',
  answer: (question, context) => (context.length === 0 ? null : question.slice(0, 40)),
};
```

`answer` returns a string (the answer), `null` (a decline), or a promise of either. A system that
declares `answerSessions`, `answerTemporal`, `answerAbstention`, `answerAssistant`,
`answerPreference` or `answerKnowledgeUpdate` is routed those question shapes instead of the flat
path.

## Documentation

- [Acceptance matrix](https://github.com/AgentiX-E/cortex/blob/master/docs/ACCEPTANCE-MATRIX.md)
- [User manual](https://github.com/AgentiX-E/cortex/blob/master/docs/USER-MANUAL.md)
- [Source and issues](https://github.com/AgentiX-E/cortex)


## Proactive and session evaluation

The evaluation harness exposes the proactive and session continuity arms: `runProactiveArm` (off
and on, injectable thresholds), `verdictOf` (six verdict classes), `mcnemarExact`,
`wilsonInterval` and `cohenKappa`, and `runProactiveEvaluation`, which writes a deterministic
report whose timestamp is an input. Session arms (`session-off`, `session-on`,
`cross-session-on`) run through `runSessionEvaluation`. Six benchmark adapters (`locomo`,
`longmemeval`, `membench`, `memorybench`, `memoryagentbench`, `beam`) convert fixed JSON
projections and compute metrics through injected answerer and judge ports without calling a model.
`src/e2e-registry.json` registers every layer L0-L5 and is audited by
`tools/audit-e2e-registry.mjs`.

## License

MIT
