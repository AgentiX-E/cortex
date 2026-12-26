/**
 * Gate 6, certificate: a proposal, a paired significance verdict, a verified audit ledger and an
 * HMAC-signed binding over the whole reading, plus the four-level certification ladder's entry
 * points.
 *
 * ## Why a certificate is nine bindings and not a proof document
 *
 * A certificate that copied the model, the report and the ledger into itself would be a second copy
 * of the evidence that drifts from the first. This one names **where** the claim is, as nine
 * content addresses, and signs that naming:
 *
 * | binding | names |
 * | --- | --- |
 * | `tenant`, `workspace` | whose claim this is and where it lives |
 * | `source` | the digest of the bytes the claim was read from |
 * | `document` | the compiled fingerprint of the declared ontology (gate 1) |
 * | `closure` | the fingerprint of the closure seed quads (gate 3) |
 * | `consistency` | the digest of the gate 2 outcome, refusals included |
 * | `shapes` | the digest of the gate 4 outcome, report and unread list |
 * | `gate` | the digest of the paired gate verdict (test, interval, delta) |
 * | `ledger` | the head of the verified audit ledger |
 *
 * Recomputing the digest from the evidence the checker holds is what makes the binding checkable
 * without trusting the certificate: change one finding in the consistency outcome and the
 * `consistency` binding no longer matches. The signature is HMAC-SHA256 (`signEvidence`) over the
 * canonical form of `{version, bindings}`, so reordering keys, adding a tenth binding or editing
 * one character fails the signature rather than being normalised away.
 *
 * ## Why sealing refuses before it signs
 *
 * The kernel gates already return their verdicts; a certificate is a statement that the verdicts
 * passed, so a reading that refused cannot be sealed: an ungrounded unit, a shapes graph with
 * predicates this build does not read (`unread` non-empty even under `report`), a conforms-false
 * report, a paired gate that did not accept, or a ledger whose chain or head does not verify. Each
 * refusal names the stage (`scope`, `consistency`, `shapes`, `gate`, `ledger`) so a caller cannot
 * seal a partial reading by accident. This is the same fail-closed choice gate 3 and gate 4 make
 * with `onTruncated` and `onUnreadShapes`, applied to the seal.
 *
 * ## Why the independent checker takes `unknown` and checks all nine
 *
 * A certificate arrives from a file, a download or a ledger row, so `verifyCertificate` cannot
 * assume its shape. It reads the version, reads the bindings object, checks **every** one of the
 * nine bindings (reporting all missing or blank ones rather than the first), verifies the signature
 * and then compares any expected bindings the caller supplies. Problems are a closed list with
 * every offending binding named; `ok: true` carries the nine bindings back so a caller can print
 * what it verified.
 *
 * ## What this module does not decide
 *
 * It does not run gates 2, 4 or 5 itself and does not re-derive a verdict from a report: the
 * outcomes it hashes are the kernel's own values as returned by the gates, and a caller that wants
 * to re-check one calls the gate again. It does not own a clock, and it does not choose the key:
 * signing and verification keys are supplied by the host (the CLI reads one from an environment
 * variable, never from a committed file).
 */

import {
  admitPairedGate,
  canonicalJson,
  createProposal,
  decide,
  fingerprintQuads,
  readPairs,
  sha256Hex,
  signEvidence,
  verifyEvidence,
  verifyLedger,
  type ApprovalPolicy,
  type AuditLedger,
  type OntologyDocument,
  type PairProblem,
  type PairedVerdict,
  type Proposal,
  type ProposalDecision,
  type ProposalEvent,
  type Quad,
} from '@agentix-e/cortex-core/ontology';

import type { ConsistencyOutcome } from './consistency.js';
import { compileDeclaredOntology } from './ontology.js';
import type { ShapeCheckOutcome } from './shapes.js';

/** The nine scope bindings, in the order a certificate lists and a checker checks them. */
export const CERTIFICATE_BINDINGS = Object.freeze([
  'tenant',
  'workspace',
  'source',
  'document',
  'closure',
  'consistency',
  'shapes',
  'gate',
  'ledger',
] as const);

/** The name of one binding. Closed, so a checker can iterate all nine. */
export type CertificateBindingName = (typeof CERTIFICATE_BINDINGS)[number];

/** The nine bindings of one certificate, each a non-blank string. */
export type CertificateBindings = Readonly<Record<CertificateBindingName, string>>;

/** A signed certificate: the version, the nine bindings and the signature over both. */
export type Certificate = {
  readonly version: 1;
  readonly bindings: CertificateBindings;
  readonly signature: string;
};

/**
 * What a certified claim is sealed over: the kernel readings from gates 1-5 and the ledger.
 *
 * The outcome types are the gate assemblies' own values, not re-declared copies, so a host cannot
 * hash something that merely looks like an outcome.
 */
export type CertificateEvidence = {
  readonly tenant: string;
  readonly workspace: string;
  /** Digest of the corpus bytes the claim was read from (64 lowercase hex). */
  readonly sourceHash: string;
  readonly document: OntologyDocument;
  readonly closureSeed: readonly Quad[];
  readonly consistency: ConsistencyOutcome;
  readonly shapes: ShapeCheckOutcome;
  readonly gate: PairedVerdict;
  readonly ledger: AuditLedger;
};

/** Why a set of readings was not sealed. The stage names the gate that refused. */
export type CertificateRefusal =
  | { readonly stage: 'scope'; readonly detail: string }
  | { readonly stage: 'consistency'; readonly detail: string }
  | { readonly stage: 'shapes'; readonly detail: string }
  | { readonly stage: 'gate'; readonly detail: string }
  | { readonly stage: 'ledger'; readonly detail: string };

/** Either the nine bindings computed from the readings, or the stage that refused to seal them. */
export type CertificateBindingsOutcome =
  | { readonly ok: true; readonly bindings: CertificateBindings }
  | { readonly ok: false; readonly refusal: CertificateRefusal };

const SOURCE_DIGEST = /^[0-9a-f]{64}$/;

/** The signed payload: version and bindings as they appear on the certificate. */
function certificatePayload(version: unknown, bindings: unknown): unknown {
  return { version, bindings };
}

/**
 * Compute the nine bindings from the readings, refusing any reading that did not pass.
 *
 * `scope` checks the three caller-supplied identifiers first: a blank tenant or workspace is a
 * certificate about nobody, and a source digest that is not 64 hex is not the digest type anchors
 * and certificates both use. Each reading is then reduced to its digest with `canonicalJson` so
 * two hosts that hold the same outcome hash it the same way.
 */
export function certificateBindingsOf(evidence: CertificateEvidence): CertificateBindingsOutcome {
  if (evidence.tenant.trim() === '') {
    return { ok: false, refusal: { stage: 'scope', detail: 'tenant is blank' } };
  }
  if (evidence.workspace.trim() === '') {
    return { ok: false, refusal: { stage: 'scope', detail: 'workspace is blank' } };
  }
  if (!SOURCE_DIGEST.test(evidence.sourceHash)) {
    return {
      ok: false,
      refusal: {
        stage: 'scope',
        detail: `source digest is not 64 lowercase hex: ${JSON.stringify(evidence.sourceHash)}`,
      },
    };
  }

  if (!evidence.consistency.ok) {
    const { facts, edges, unit } = evidence.consistency.refusal;
    const parts = [`${facts.length} fact finding(s)`, `${edges.length} edge finding(s)`];
    if (unit !== null) parts.push(`unit ${unit.problem}`);
    return {
      ok: false,
      refusal: { stage: 'consistency', detail: `consistency refused: ${parts.join(', ')}` },
    };
  }

  if (!evidence.shapes.ok) {
    return { ok: false, refusal: { stage: 'shapes', detail: evidence.shapes.reason } };
  }
  if (evidence.shapes.assembly.unread.length > 0) {
    return {
      ok: false,
      refusal: {
        stage: 'shapes',
        detail: `the shapes graph was only partly read: ${evidence.shapes.assembly.unread.join('; ')}`,
      },
    };
  }
  if (!evidence.shapes.assembly.report.conforms) {
    return {
      ok: false,
      refusal: {
        stage: 'shapes',
        detail: `shapes do not conform: ${evidence.shapes.assembly.report.results.length} result(s)`,
      },
    };
  }

  if (!evidence.gate.accepted) {
    return {
      ok: false,
      refusal: {
        stage: 'gate',
        detail: `paired gate did not accept: ${evidence.gate.reason} (p ${evidence.gate.pValue})`,
      },
    };
  }

  const ledgerVerdict = verifyLedger(evidence.ledger);
  if (!ledgerVerdict.ok) {
    return {
      ok: false,
      refusal: {
        stage: 'ledger',
        detail: `ledger does not verify: ${ledgerVerdict.reason} at ${ledgerVerdict.index ?? 'head'}`,
      },
    };
  }

  return {
    ok: true,
    bindings: Object.freeze({
      tenant: evidence.tenant,
      workspace: evidence.workspace,
      source: evidence.sourceHash,
      document: compileDeclaredOntology(evidence.document).fingerprint,
      closure: fingerprintQuads(evidence.closureSeed),
      consistency: sha256Hex(canonicalJson(evidence.consistency)),
      shapes: sha256Hex(canonicalJson(evidence.shapes)),
      gate: sha256Hex(canonicalJson(evidence.gate)),
      ledger: evidence.ledger.head,
    }),
  };
}

/**
 * Sign nine bindings into a certificate.
 *
 * Throws when a binding is blank or the key is blank: `createProposal` throws on a blank id for
 * the same reason and the same caller class — a certificate with a blank binding is a signature over
 * an incomplete claim, and the caller has a value error rather than a refusal value.
 */
export function sealCertificate(bindings: CertificateBindings, key: string): Certificate {
  const ordered: Record<string, string> = {};
  for (const name of CERTIFICATE_BINDINGS) {
    const value = bindings[name];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`a certificate binding must be a non-blank string: ${name}`);
    }
    ordered[name] = value;
  }
  if (key.trim() === '') {
    throw new Error('signing a certificate needs a key');
  }
  const sealed = ordered as CertificateBindings;
  return Object.freeze({
    version: 1 as const,
    bindings: Object.freeze({ ...sealed }),
    signature: signEvidence(certificatePayload(1, sealed), key),
  });
}

/** One thing wrong with a certificate. Closed, and every binding problem names its binding. */
export type CertificateProblem =
  | { readonly kind: 'malformed'; readonly detail: string }
  | { readonly kind: 'unsupported-version'; readonly version: unknown }
  | { readonly kind: 'missing-binding'; readonly binding: CertificateBindingName }
  | { readonly kind: 'signature-mismatch' }
  | {
      readonly kind: 'binding-mismatch';
      readonly binding: CertificateBindingName;
      readonly expected: string;
      readonly found: string;
    };

/** What the independent checker found: the nine bindings it verified, or every problem. */
export type CertificateVerdict =
  | { readonly ok: true; readonly bindings: CertificateBindings }
  | { readonly ok: false; readonly problems: readonly CertificateProblem[] };

/**
 * Check a certificate without trusting it: shape, version, all nine bindings, signature, and any
 * expected bindings the caller holds.
 *
 * The certificate parameter is `unknown` because it arrives as data. Every problem is collected
 * rather than short-circuiting, so a forged certificate with a blank tenant and a bad signature
 * reports both, and a caller sees the whole repair list in one pass.
 */
export function verifyCertificate(
  certificate: unknown,
  key: string,
  expected?: Partial<CertificateBindings>,
): CertificateVerdict {
  if (certificate === null || typeof certificate !== 'object' || Array.isArray(certificate)) {
    return {
      ok: false,
      problems: [
        { kind: 'malformed', detail: `expected a certificate object, found ${typeof certificate}` },
      ],
    };
  }
  const value = certificate as Record<string, unknown>;
  if (value.version !== 1) {
    return { ok: false, problems: [{ kind: 'unsupported-version', version: value.version }] };
  }
  const raw = value.bindings;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      problems: [
        {
          kind: 'malformed',
          detail: `expected bindings to be an object, found ${raw === null ? 'null' : typeof raw}`,
        },
      ],
    };
  }
  const source = raw as Record<string, unknown>;
  const problems: CertificateProblem[] = [];
  const found: Record<string, string> = {};
  for (const name of CERTIFICATE_BINDINGS) {
    const binding = source[name];
    if (typeof binding !== 'string' || binding.trim() === '') {
      problems.push({ kind: 'missing-binding', binding: name });
      continue;
    }
    found[name] = binding;
  }
  const signature = typeof value.signature === 'string' ? value.signature : '';
  const payload = certificatePayload(1, raw);
  if (!verifyEvidence(payload, key, signature)) {
    problems.push({ kind: 'signature-mismatch' });
  }
  if (expected !== undefined) {
    for (const name of CERTIFICATE_BINDINGS) {
      const want = expected[name];
      if (want === undefined) continue;
      const actual = found[name] ?? '';
      if (actual !== want) {
        problems.push({ kind: 'binding-mismatch', binding: name, expected: want, found: actual });
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, bindings: Object.freeze(found as CertificateBindings) };
}

/** Options forwarded verbatim to the kernel's paired gate; the kernel's defaults apply when omitted. */
export type PairedGateOptions = {
  readonly resamples?: number;
  readonly seed?: number;
  readonly alpha?: number;
};

/** Either the kernel's paired verdict or the problems that stopped the pair list being read. */
export type PairedGateOutcome =
  | { readonly ok: true; readonly verdict: PairedVerdict }
  | { readonly ok: false; readonly problems: readonly PairProblem[] };

/**
 * Read a declared pair list and run the kernel's paired gate over it.
 *
 * Parsing and deciding are two calls because `readPairs` is the boundary for untrusted input while
 * `admitPairedGate` takes parsed pairs; this merges them so the CLI and a host see one outcome with
 * one refusal channel, without re-implementing either.
 */
export function assemblePairedGate(input: unknown, options?: PairedGateOptions): PairedGateOutcome {
  const reading = readPairs(input);
  if (!reading.ok) return { ok: false, problems: reading.problems };
  return { ok: true, verdict: admitPairedGate(reading.pairs, options) };
}

/** A declared ontology document under a proposal id. */
export type ProposalInput = {
  readonly id: string;
  readonly document: OntologyDocument;
};

/** The kernel proposal, plus the compiled fingerprint it carries. */
export type ProposalAssembly = {
  readonly proposal: Proposal;
  readonly fingerprint: string;
};

/**
 * Create a proposal whose fingerprint is the compiled fingerprint of its document.
 *
 * The fingerprint argument to `createProposal` is the content address the approval walks against
 * later (`activate` checks it against the candidate's own). Letting a caller pass a string they
 * typed would let an approval close over bytes nobody compiled, so the seam computes it from the
 * document with the gate 1 compiler. A blank id still throws from the kernel: it is the key of the
 * proposal's own log.
 */
export function assembleProposal(input: ProposalInput): ProposalAssembly {
  const fingerprint = compileDeclaredOntology(input.document).fingerprint;
  return {
    proposal: createProposal({ id: input.id, document: input.document, fingerprint }),
    fingerprint,
  };
}

/**
 * The approval policy a declared proposal is decided under, with the quorum written down.
 *
 * `ApprovalPolicy.quorum` is optional in the kernel and defaults to zero — an unguarded publication.
 * This seam requires the caller to supply `quorum` (zero explicitly when that is the intent) and
 * checks it is a non-negative integer, so a missing or negative quorum cannot behave like "no
 * constraint". The lease, when present, is passed through untouched.
 */
export type ProposalPolicy = {
  readonly quorum: number;
  readonly lease?: ApprovalPolicy['lease'];
};

/** Apply one event to a proposal under a declared policy, returning the kernel outcome verbatim. */
export function decideDeclaredProposal(
  proposal: Proposal,
  event: ProposalEvent,
  policy: ProposalPolicy,
): ProposalDecision {
  if (!Number.isInteger(policy.quorum) || policy.quorum < 0) {
    throw new Error(`quorum must be a non-negative integer, found ${String(policy.quorum)}`);
  }
  return decide(proposal, event, { quorum: policy.quorum, lease: policy.lease ?? null });
}
