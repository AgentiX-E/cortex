/**
 * The relation's own interval, wired through the same five links the value timeline crossed.
 *
 * ## What was true before this file
 *
 * `edgeTimeline` landed in `cortex-memory` with a product option, the bitemporal edge validator
 * (`checkEdge`), a renderer (`renderEdgeValidity`), a manual section and tests — and no caller in
 * any measurement this project can run. That is the sixth shape of one defect: `semanticCarry` cost
 * six rounds of "E6 is unrun", `lexicalWeighting` and `sessionClock` were variables the workflow
 * never forwarded, `factTimeline` shipped for two rounds before `arm` grew a field, and now the
 * edge interval repeats the shape one row further down the ledger. The only defence that has
 * worked is a test per link:
 *
 *   - the arm reads `CORTEX_MEMORY_EDGE_TIMELINE`, projects `false` on a disabled arm, and
 *     normalises the value into `MemoryArmConfig`;
 *   - `bench/run-ablation.ts` spreads it INSIDE the carry pair and refuses the combination without
 *     `semanticCarry` before the pairing rule, because the product renderer returns nothing unless
 *     the carry is on;
 *   - `semantic-carry.yml` declares `edge_timeline` as an input of its own;
 *   - the dispatcher sends it, so the workflow default is never what decided;
 *   - the config field is classified in `arm-config-record.py`, so a baseline re-record cannot meet
 *     an unknown field.
 *
 * ## Why the arm-side assertions are on source text
 *
 * `bench/**` is excluded from coverage as an entry point: `run-ablation.ts` is a script and the
 * four lines carrying the option into the constructor have no seam. The text assertions are the
 * same compromise `fact-timeline-arm.test.ts` makes for the same reason.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { cortextMemoryArmOptions, toMemoryArmConfig } from '../bench-memory-arm.js';

import type { CortexMemoryArmOptions } from '../bench-memory-arm.js';

const ARM_ON = { CORTEX_MEMORY: '1' } as const;

const WORKFLOW = readFileSync(
  new URL('../../../../.github/workflows/semantic-carry.yml', import.meta.url),
  'utf8',
);
const DISPATCHER = readFileSync(
  new URL('../../../../tools/dispatch-semantic-carry.py', import.meta.url),
  'utf8',
);
const ARM = readFileSync(
  new URL('../../../cortex-memory/bench/run-ablation.ts', import.meta.url),
  'utf8',
);
const PRODUCT_OPTIONS = readFileSync(
  new URL('../../../cortex-memory/src/types.ts', import.meta.url),
  'utf8',
);

describe('link 2: the arm can ask for the edge interval', () => {
  it('reads its own variable, and an unset variable is every archived artifact`s state', () => {
    expect(cortextMemoryArmOptions({ ...ARM_ON }).edgeTimeline).toBe(false);
  });

  it('turns it on for the strict string `1`, the same grammar as every toggle in the arm', () => {
    expect(
      cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EDGE_TIMELINE: '1' }).edgeTimeline,
    ).toBe(true);
  });

  it('keeps presence from implying truth, so `0`, `no`, `false` and the empty string are off', () => {
    for (const value of ['0', 'no', 'false', '']) {
      expect(
        cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EDGE_TIMELINE: value }).edgeTimeline,
        `CORTEX_MEMORY_EDGE_TIMELINE=${JSON.stringify(value)} must be off`,
      ).toBe(false);
    }
  });

  it('is independent of the carry at the parsing layer, because the refusal belongs one level up', () => {
    expect(
      cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EDGE_TIMELINE: '1' }).semanticCarry,
    ).toBe(false);
    expect(
      cortextMemoryArmOptions({
        ...ARM_ON,
        CORTEX_MEMORY_EDGE_TIMELINE: '1',
        CORTEX_MEMORY_SEMANTIC_CARRY: '1',
      }),
    ).toMatchObject({ edgeTimeline: true, semanticCarry: true });
  });

  it('projects the control on a disabled arm even when the variable names the treatment', () => {
    const disabled = cortextMemoryArmOptions({ CORTEX_MEMORY_EDGE_TIMELINE: '1' });
    expect(disabled.enabled).toBe(false);
    expect(disabled.edgeTimeline).toBe(false);
  });
});

describe('link 3: the artifact says whether it was asked for', () => {
  it('records the value on both sides of the switch', () => {
    expect(toMemoryArmConfig({ ...cortextMemoryArmOptions({ ...ARM_ON }) }).edgeTimeline).toBe(
      false,
    );
    expect(
      toMemoryArmConfig({
        ...cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EDGE_TIMELINE: '1' }),
      }).edgeTimeline,
    ).toBe(true);
  });

  it('projects a hand-built option object with no field as the control', () => {
    const handBuilt: CortexMemoryArmOptions = { ...cortextMemoryArmOptions({ ...ARM_ON }) };
    delete handBuilt.edgeTimeline;
    expect(toMemoryArmConfig(handBuilt).edgeTimeline).toBe(false);
  });

  it('classifies the field, so a future baseline re-record cannot meet it as an unknown', () => {
    const classification = readFileSync(
      new URL('../../../../tools/arm-config-record.py', import.meta.url),
      'utf8',
    );
    expect(classification).toContain('"edgeTimeline": (');
  });
});

describe('link 4: the options reach the product constructor', () => {
  it('spreads inside the pair rather than beside it', () => {
    expect(ARM).toContain(
      '...(treatment.carry && armOptions.edgeTimeline === true ? { edgeTimeline: true } : {})',
    );
  });

  it('refuses an edge timeline dispatch with no carry, before the first call', () => {
    expect(ARM).toContain('armOptions.edgeTimeline === true && armOptions.semanticCarry !== true');
    const refusal = ARM.indexOf(
      'armOptions.edgeTimeline === true && armOptions.semanticCarry !== true',
    );
    const pairing = ARM.indexOf('pairingViolation(pairing, armTreatment)');
    expect(refusal).toBeGreaterThan(-1);
    expect(pairing).toBeGreaterThan(-1);
    expect(refusal).toBeLessThan(pairing);
  });

  it('names the same identifier the product option type declares', () => {
    expect(PRODUCT_OPTIONS).toMatch(/edgeTimeline\?: boolean;/);
    expect(ARM).toContain('edgeTimeline: true');
  });

  it('echoes the requested value on the line the run prints', () => {
    expect(ARM).toContain('edgeTimeline=${armOptions.edgeTimeline === true}');
    expect(ARM).toContain('edgeTimeline: armOptions.edgeTimeline === true');
  });
});

describe('link 5: the dispatch can carry it', () => {
  it('declares an input of its own, rather than deriving it from `pairing`', () => {
    expect(WORKFLOW).toMatch(/^ {6}edge_timeline:$/m);
    expect(WORKFLOW).toContain('CORTEX_MEMORY_EDGE_TIMELINE: ${{ inputs.edge_timeline }}');
  });

  it('defaults to the state every archived artifact was produced under', () => {
    const block = WORKFLOW.slice(
      WORKFLOW.indexOf('edge_timeline:'),
      WORKFLOW.indexOf('capability:'),
    );
    expect(block).toContain("default: '0'");
  });

  it('is sent by the dispatcher, so the workflow default is never the thing that decided', () => {
    expect(DISPATCHER).toContain('"edge_timeline": "0"');
  });
});
