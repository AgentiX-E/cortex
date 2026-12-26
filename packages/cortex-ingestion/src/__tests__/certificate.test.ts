/**
 * Gate 6 through the ingestion seam: a proposal whose fingerprint is compiled, a paired gate that
 * parses before it decides, nine certificate bindings computed from the readings, an HMAC seal and
 * an independent checker that refuses every mutation.
 *
 * The fixtures are the ones gates 1-4 already own — the same ontology document, closure seed,
 * knowledge unit, SHACL graphs and ledger — so a certificate here is sealed over real readings
 * rather than over objects shaped like them.
 */

import { describe, expect, it } from 'vitest';

import {
  EMPTY_LEDGER,
  RDF,
  RDFS,
  append,
  canonicalJson,
  fingerprintQuads,
  iri,
  literal,
  sha256Hex,
} from '@agentix-e/cortex-core/ontology';
import type { KnowledgeEdge, KnowledgeFact, KnowledgeFrame } from '@agentix-e/cortex-core';
import type {
  AuditLedger,
  OntologyDocument,
  PairedVerdict,
  Quad,
} from '@agentix-e/cortex-core/ontology';

import {
  CERTIFICATE_BINDINGS,
  assemblePairedGate,
  assembleProposal,
  certificateBindingsOf,
  decideDeclaredProposal,
  sealCertificate,
  verifyCertificate,
  type CertificateBindings,
  type CertificateEvidence,
} from '../assembly/certificate.js';
import { assembleConsistency } from '../assembly/consistency.js';
import { compileDeclaredOntology } from '../assembly/ontology.js';
import { assembleShapeCheck } from '../assembly/shapes.js';

const SOURCE_HASH = '0123456789abcdef'.repeat(4);
const KEY = 'certificate-key-1';

const DOCUMENT = {
  id: 'urn:onto:enzyme',
  classes: [
    { id: 'urn:onto:Enzyme', label: 'Enzyme', subClassOf: ['urn:onto:Protein'] },
    { id: 'urn:onto:Protein' },
  ],
  properties: [
    {
      id: 'urn:onto:mass',
      kind: 'datatype',
      domain: 'urn:onto:Enzyme',
      range: 'http://www.w3.org/2001/XMLSchema#double',
      maxCount: 1,
    },
  ],
} as unknown as OntologyDocument;

const CLOSURE_SEED: readonly Quad[] = [
  { s: iri('urn:onto:Enzyme'), p: iri(`${RDFS}subClassOf`), o: iri('urn:onto:Protein') },
  { s: iri('urn:onto:Enzyme'), p: iri(`${RDF}type`), o: iri('urn:onto:Protein') },
];

const FRAME: KnowledgeFrame = {
  id: 'g00',
  text: "By the way, I just finished an online course on data analysis using Python, so I'm interested in applying my new skills to improve my SEO strategies.",
};

const FIRST: KnowledgeFact = {
  id: 'a1',
  frameId: 'g00',
  text: 'I just finished an online course on data analysis using Python.',
  type: 'event',
  polarity: 'positive',
  modality: 'actual',
  sourceSpan: { start: 12, end: 68 },
  references: [],
};

const SECOND: KnowledgeFact = {
  id: 'a2',
  frameId: 'g00',
  text: 'I am interested in applying my new skills to improve my SEO strategies.',
  type: 'preference',
  polarity: 'positive',
  modality: 'actual',
  sourceSpan: { start: 73, end: 145 },
  references: [],
};

const SO_EDGE: KnowledgeEdge = {
  id: 'causes:a1>a2',
  from: 'a1',
  to: 'a2',
  type: 'causes',
  origin: 'extracted',
  marker: 'so',
  evidenceSpan: { start: 0, end: FRAME.text.length },
};

const SH = 'http://www.w3.org/ns/shacl#';
const EX = 'urn:ex:';
const PERSON = iri(`${EX}Person`);
const ALICE = iri(`${EX}alice`);
const SHAPE = iri('urn:shape:Person');
const PROPERTY = iri('urn:shape:PersonName');

const SHAPES: readonly Quad[] = [
  { s: SHAPE, p: iri(`${RDF}type`), o: iri(`${SH}NodeShape`) },
  { s: SHAPE, p: iri(`${SH}targetClass`), o: PERSON },
  { s: SHAPE, p: iri(`${SH}property`), o: PROPERTY },
  { s: PROPERTY, p: iri(`${SH}path`), o: iri(`${EX}name`) },
  {
    s: PROPERTY,
    p: iri(`${SH}minCount`),
    o: literal('1', 'http://www.w3.org/2001/XMLSchema#integer'),
  },
];

const SHAPES_WITH_SPARQL: readonly Quad[] = [
  ...SHAPES,
  {
    s: SHAPE,
    p: iri(`${SH}sparql`),
    o: literal('SELECT ?this WHERE {}', 'http://www.w3.org/2001/XMLSchema#string'),
  },
];

const CONFORMING: readonly Quad[] = [
  { s: ALICE, p: iri(`${RDF}type`), o: PERSON },
  { s: ALICE, p: iri(`${EX}name`), o: literal('Alice') },
];

const VIOLATING: readonly Quad[] = [{ s: ALICE, p: iri(`${RDF}type`), o: PERSON }];

/** A ledger with one accepted attempt and one refused one, chained. */
function ledger(): AuditLedger {
  const first = append(EMPTY_LEDGER, {
    action: 'write',
    actor: 'lambertyan',
    at: '2026-12-26T18:00:00+08:00',
    violations: [],
  });
  return append(first, {
    action: 'write',
    actor: 'lambertyan',
    at: '2026-12-26T18:01:00+08:00',
    violations: [],
  });
}

/** Nine gained pairs and no lost pair: the gate accepts at the kernel's default alpha. */
const ACCEPTING_PAIRS = Array.from({ length: 9 }, () => ({ baseline: false, feature: true }));
const AGREEING_PAIRS = Array.from({ length: 4 }, () => ({ baseline: true, feature: true }));

function gate(pairs: unknown): PairedVerdict {
  const outcome = assemblePairedGate(pairs);
  if (!outcome.ok) throw new Error('fixture pairs did not parse');
  return outcome.verdict;
}

function evidence(overrides: Partial<CertificateEvidence> = {}): CertificateEvidence {
  const consistency = assembleConsistency({
    frame: FRAME,
    facts: [FIRST, SECOND],
    edges: [SO_EDGE],
    policy: 'strict',
  });
  const shapes = assembleShapeCheck(CONFORMING, SHAPES, { onUnreadShapes: 'report' });
  return {
    tenant: 'acme',
    workspace: 'insights',
    sourceHash: SOURCE_HASH,
    document: DOCUMENT,
    closureSeed: CLOSURE_SEED,
    consistency,
    shapes,
    gate: gate(ACCEPTING_PAIRS),
    ledger: ledger(),
    ...overrides,
  };
}

function bindings(): CertificateBindings {
  const outcome = certificateBindingsOf(evidence());
  if (!outcome.ok) throw new Error(`fixture did not bind: ${outcome.refusal.stage}`);
  return outcome.bindings;
}

describe('assemblePairedGate', () => {
  it('reads a declared pair list and returns the kernel verdict', () => {
    const outcome = assemblePairedGate(ACCEPTING_PAIRS, { alpha: 0.05 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.verdict.accepted).toBe(true);
    expect(outcome.verdict.reason).toBe('accepted');
    expect(outcome.verdict.discordant).toEqual({ baselineOnly: 0, featureOnly: 9 });
  });

  it('refuses a malformed pair list through the kernel reader, not a second parser', () => {
    const outcome = assemblePairedGate({ pairs: 'not-a-list' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems.length).toBeGreaterThan(0);
  });

  it('returns a refused verdict when the arms agree on every question', () => {
    const outcome = assemblePairedGate(AGREEING_PAIRS);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.verdict.accepted).toBe(false);
    expect(outcome.verdict.reason).toBe('no-discordant-pairs');
  });
});

describe('certificateBindingsOf', () => {
  it('computes the nine bindings from the readings, in the declared order', () => {
    expect(CERTIFICATE_BINDINGS).toEqual([
      'tenant',
      'workspace',
      'source',
      'document',
      'closure',
      'consistency',
      'shapes',
      'gate',
      'ledger',
    ]);
    const sealed = evidence();
    const outcome = certificateBindingsOf(sealed);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(Object.keys(outcome.bindings)).toEqual([...CERTIFICATE_BINDINGS]);
    expect(outcome.bindings.tenant).toBe('acme');
    expect(outcome.bindings.workspace).toBe('insights');
    expect(outcome.bindings.source).toBe(SOURCE_HASH);
    expect(outcome.bindings.document).toBe(compileDeclaredOntology(DOCUMENT).fingerprint);
    expect(outcome.bindings.closure).toBe(fingerprintQuads(CLOSURE_SEED));
    expect(outcome.bindings.consistency).toBe(sha256Hex(canonicalJson(sealed.consistency)));
    expect(outcome.bindings.shapes).toBe(sha256Hex(canonicalJson(sealed.shapes)));
    expect(outcome.bindings.gate).toBe(sha256Hex(canonicalJson(sealed.gate)));
    expect(outcome.bindings.ledger).toBe(sealed.ledger.head);
    for (const name of CERTIFICATE_BINDINGS) {
      expect(outcome.bindings[name], name).toMatch(/^[^\s]+$/);
    }
  });

  it('refuses a blank tenant, a blank workspace or a source that is not 64 hex', () => {
    const blankTenant = certificateBindingsOf(evidence({ tenant: '  ' }));
    expect(blankTenant).toEqual({
      ok: false,
      refusal: { stage: 'scope', detail: 'tenant is blank' },
    });
    const blankWorkspace = certificateBindingsOf(evidence({ workspace: '' }));
    expect(blankWorkspace).toEqual({
      ok: false,
      refusal: { stage: 'scope', detail: 'workspace is blank' },
    });
    const badHash = certificateBindingsOf(evidence({ sourceHash: 'ABC' }));
    expect(badHash.ok).toBe(false);
    if (badHash.ok) return;
    expect(badHash.refusal.stage).toBe('scope');
    expect(badHash.refusal.detail).toContain('not 64 lowercase hex');
  });

  it('refuses a consistency outcome with element findings and names the counts', () => {
    const broken = assembleConsistency({
      frame: FRAME,
      facts: [
        {
          ...FIRST,
          id: 'bad-span',
          sourceSpan: { start: 0, end: FRAME.text.length + 1 },
        },
      ],
      edges: [],
      policy: 'strict',
    });
    const outcome = certificateBindingsOf(evidence({ consistency: broken }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.stage).toBe('consistency');
    expect(outcome.refusal.detail).toContain('1 fact finding(s)');
    expect(outcome.refusal.detail).toContain('0 edge finding(s)');
    expect(outcome.refusal.detail).not.toContain('unit');
  });

  it('refuses a consistency outcome with a unit problem and names the problem', () => {
    const duplicated = assembleConsistency({
      frame: FRAME,
      facts: [FIRST, { ...FIRST }],
      edges: [],
      policy: 'strict',
    });
    const outcome = certificateBindingsOf(evidence({ consistency: duplicated }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.stage).toBe('consistency');
    expect(outcome.refusal.detail).toContain('unit duplicate-id');
  });

  it('refuses a shapes refusal, a partly read shapes graph and a non-conforming report', () => {
    const refused = assembleShapeCheck(CONFORMING, SHAPES_WITH_SPARQL, {
      onUnreadShapes: 'refuse',
    });
    const first = certificateBindingsOf(evidence({ shapes: refused }));
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.refusal.stage).toBe('shapes');
      expect(first.refusal.detail).toContain('does not read');
    }

    const partlyRead = assembleShapeCheck(CONFORMING, SHAPES_WITH_SPARQL, {
      onUnreadShapes: 'report',
    });
    const second = certificateBindingsOf(evidence({ shapes: partlyRead }));
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.refusal.stage).toBe('shapes');
      expect(second.refusal.detail).toContain('only partly read');
    }

    const violating = assembleShapeCheck(VIOLATING, SHAPES, { onUnreadShapes: 'report' });
    const third = certificateBindingsOf(evidence({ shapes: violating }));
    expect(third.ok).toBe(false);
    if (!third.ok) {
      expect(third.refusal.stage).toBe('shapes');
      expect(third.refusal.detail).toBe('shapes do not conform: 1 result(s)');
    }
  });

  it('refuses a paired verdict that did not accept', () => {
    const outcome = certificateBindingsOf(evidence({ gate: gate(AGREEING_PAIRS) }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.stage).toBe('gate');
    expect(outcome.refusal.detail).toContain('no-discordant-pairs');
  });

  it('refuses a ledger whose head or whose record digest does not verify', () => {
    const tamperedHead = { ...ledger(), head: 'f'.repeat(64) };
    const first = certificateBindingsOf(evidence({ ledger: tamperedHead }));
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.refusal.stage).toBe('ledger');
      expect(first.refusal.detail).toBe('ledger does not verify: head-mismatch at head');
    }

    const good = ledger();
    const edited = {
      ...good,
      records: [{ ...good.records[0]!, actor: 'someone-else' }, ...good.records.slice(1)],
    };
    const second = certificateBindingsOf(evidence({ ledger: edited }));
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.refusal.stage).toBe('ledger');
      expect(second.refusal.detail).toBe('ledger does not verify: digest-mismatch at 0');
    }
  });
});

describe('sealCertificate', () => {
  it('signs the nine bindings into a versioned certificate', () => {
    const sealed = sealCertificate(bindings(), KEY);
    expect(sealed.version).toBe(1);
    expect(sealed.bindings).toEqual(bindings());
    expect(sealed.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.isFrozen(sealed)).toBe(true);
    expect(Object.isFrozen(sealed.bindings)).toBe(true);
  });

  it('refuses a blank or non-string binding and a blank key', () => {
    const good = bindings();
    expect(() => sealCertificate({ ...good, tenant: ' ' }, KEY)).toThrow(
      /non-blank string: tenant/,
    );
    expect(() => sealCertificate({ ...good, gate: undefined as unknown as string }, KEY)).toThrow(
      /non-blank string: gate/,
    );
    expect(() => sealCertificate(good, ' ')).toThrow(/needs a key/);
  });
});

describe('verifyCertificate', () => {
  it('accepts a sealed certificate and returns the nine bindings', () => {
    const good = bindings();
    const verdict = verifyCertificate(sealCertificate(good, KEY), KEY);
    expect(verdict).toEqual({ ok: true, bindings: good });
  });

  it('accepts expected bindings that agree and names the one that does not', () => {
    const good = bindings();
    const certificate = sealCertificate(good, KEY);
    expect(verifyCertificate(certificate, KEY, { tenant: 'acme' }).ok).toBe(true);
    const mismatch = verifyCertificate(certificate, KEY, { tenant: 'other' });
    expect(mismatch.ok).toBe(false);
    if (mismatch.ok) return;
    expect(mismatch.problems).toEqual([
      { kind: 'binding-mismatch', binding: 'tenant', expected: 'other', found: 'acme' },
    ]);
  });

  it('refuses anything that is not a certificate object', () => {
    for (const candidate of [null, 'cert', 42, []]) {
      const verdict = verifyCertificate(candidate, KEY);
      expect(verdict.ok, JSON.stringify(candidate)).toBe(false);
      if (!verdict.ok) expect(verdict.problems[0]!.kind).toBe('malformed');
    }
  });

  it('refuses an unsupported or missing version before reading bindings', () => {
    for (const version of [2, undefined]) {
      const verdict = verifyCertificate({ version, bindings: {}, signature: 'x' }, KEY);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) {
        expect(verdict.problems).toEqual([{ kind: 'unsupported-version', version }]);
      }
    }
  });

  it('refuses bindings that are not an object', () => {
    for (const raw of [null, 'bindings', []]) {
      const verdict = verifyCertificate({ version: 1, bindings: raw, signature: 'x' }, KEY);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) {
        expect(verdict.problems[0]).toMatchObject({ kind: 'malformed' });
      }
    }
  });

  it('reports every missing or blank binding and the signature mismatch beside it', () => {
    const full = sealCertificate(bindings(), KEY) as unknown as {
      version: number;
      bindings: Record<string, unknown>;
      signature: unknown;
    };
    const mutilated = {
      version: 1,
      bindings: { ...full.bindings, tenant: '', ledger: 7 },
      signature: full.signature,
    };
    const verdict = verifyCertificate(mutilated, KEY);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.problems).toEqual([
      { kind: 'missing-binding', binding: 'tenant' },
      { kind: 'missing-binding', binding: 'ledger' },
      { kind: 'signature-mismatch' },
    ]);
  });

  it('refuses a certificate signed with another key, with an edited binding or with no signature', () => {
    const good = bindings();
    const certificate = sealCertificate(good, KEY);
    expect(verifyCertificate(certificate, 'other-key').ok).toBe(false);

    const edited = { ...certificate, bindings: { ...good, tenant: 'evil' } };
    const verdict = verifyCertificate(edited, KEY);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.problems).toEqual([{ kind: 'signature-mismatch' }]);

    const unsigned = { version: 1, bindings: good };
    const missing = verifyCertificate(unsigned, KEY);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.problems).toEqual([{ kind: 'signature-mismatch' }]);
  });

  it('names a missing binding against an expected value instead of silently matching nothing', () => {
    const good = bindings();
    const { ledger: _dropped, ...withoutLedger } = good;
    const verdict = verifyCertificate(
      { version: 1, bindings: withoutLedger, signature: 'x' },
      KEY,
      { ledger: good.ledger },
    );
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.problems).toContainEqual({
      kind: 'binding-mismatch',
      binding: 'ledger',
      expected: good.ledger,
      found: '',
    });
  });
});

describe('assembleProposal and decideDeclaredProposal', () => {
  it('creates a draft proposal whose fingerprint is the compiled fingerprint of its document', () => {
    const assembled = assembleProposal({ id: 'p-1', document: DOCUMENT });
    expect(assembled.fingerprint).toBe(compileDeclaredOntology(DOCUMENT).fingerprint);
    expect(assembled.proposal).toMatchObject({
      id: 'p-1',
      fingerprint: assembled.fingerprint,
      state: 'draft',
      approvals: [],
      active: null,
      shadow: null,
    });
    expect(() => assembleProposal({ id: ' ', document: DOCUMENT })).toThrow(/needs an id/);
  });

  it('decides events under the declared quorum and passes the lease through', () => {
    const { proposal } = assembleProposal({ id: 'p-1', document: DOCUMENT });
    const submit = decideDeclaredProposal(
      proposal,
      { action: 'submit', actor: 'ada', at: '2026-12-26T18:00:00+08:00' },
      { quorum: 2 },
    );
    expect(submit.accepted).toBe(true);
    expect(submit.proposal.state).toBe('in-review');

    const approve = decideDeclaredProposal(
      submit.proposal,
      { action: 'approve', actor: 'ada', at: '2026-12-26T18:01:00+08:00' },
      { quorum: 2 },
    );
    const concluded = decideDeclaredProposal(
      approve.proposal,
      { action: 'conclude', actor: 'ada', at: '2026-12-26T18:02:00+08:00' },
      { quorum: 2 },
    );
    expect(concluded.accepted).toBe(false);
    expect(concluded.decision.reason).toBe('quorum-not-met');

    const ready = decideDeclaredProposal(
      approve.proposal,
      { action: 'conclude', actor: 'ada', at: '2026-12-26T18:02:30+08:00' },
      { quorum: 1 },
    );
    expect(ready.accepted).toBe(true);
    expect(ready.proposal.state).toBe('approved');

    const publish = decideDeclaredProposal(
      ready.proposal,
      { action: 'publish', actor: 'ada', at: '2026-12-26T18:03:00+08:00' },
      {
        quorum: 1,
        lease: { holder: 'bob', expiresAt: '2026-12-26T19:00:00+08:00' },
      },
    );
    expect(publish.accepted).toBe(false);
    expect(publish.decision.reason).toBe('lease-held-elsewhere');

    const withLease = decideDeclaredProposal(
      ready.proposal,
      { action: 'publish', actor: 'bob', at: '2026-12-26T18:03:00+08:00' },
      {
        quorum: 1,
        lease: { holder: 'bob', expiresAt: '2026-12-26T19:00:00+08:00' },
      },
    );
    expect(withLease.accepted).toBe(true);
    expect(withLease.proposal.active?.fingerprint).toBe(proposal.fingerprint);
  });

  it('refuses a negative or fractional quorum', () => {
    const { proposal } = assembleProposal({ id: 'p-1', document: DOCUMENT });
    const event = { action: 'submit' as const, actor: 'ada', at: '2026-12-26T18:00:00+08:00' };
    expect(() => decideDeclaredProposal(proposal, event, { quorum: -1 })).toThrow(
      /non-negative integer/,
    );
    expect(() => decideDeclaredProposal(proposal, event, { quorum: 1.5 })).toThrow(
      /non-negative integer/,
    );
  });
});
