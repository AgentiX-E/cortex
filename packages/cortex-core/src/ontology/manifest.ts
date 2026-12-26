/**
 * The consumption contract of `@agentix-e/cortex-core/ontology`, as data a consumer can read at load.
 *
 * A downstream consumer that loads the built subpath at runtime needs one list it can check before
 * it calls anything: which symbols the entry guarantees, what each one is, and how many declared
 * positional parameters it takes. Without this list, a renamed export fails as an `undefined is not
 * a function` three layers away instead of as a named missing symbol at the import gate.
 *
 * The list is also the input to the guard that walks the built closure
 * (`tools/ontology-kernel.mjs`): every entry is checked against the built module's own `typeof` and
 * `Function.length`, and the module graph reachable from the entry is checked to contain only
 * relative specifiers, so a browser or a no-I/O worker can load it unchanged.
 *
 * `arity` is `Function.length`: the count of parameters before the first default or rest parameter.
 * It is the JavaScript surface, not the TypeScript signature. The TypeScript types live in
 * `dist/ontology/index.d.ts` and are named by `types` below.
 */
export type KernelExportKind = 'function';

/** One guaranteed runtime export. */
export type KernelExport = {
  readonly name: string;
  readonly kind: KernelExportKind;
  /** `Function.length` of the built export. */
  readonly arity: number;
};

/** Where the subpath may be loaded without I/O, a clock or a network. */
export type KernelRuntime = {
  readonly browser: boolean;
  readonly worker: boolean;
  readonly node: string;
  readonly io: boolean;
};

/** The manifest a consumer reads from the subpath (`ONTOLOGY_KERNEL_MANIFEST`). */
export type KernelManifest = {
  readonly subpath: string;
  readonly entry: string;
  readonly types: string;
  readonly runtime: KernelRuntime;
  readonly exports: readonly KernelExport[];
};

const EXPORTS: readonly KernelExport[] = Object.freeze([
  { name: 'compileOntology', kind: 'function', arity: 1 },
  { name: 'exportOWL', kind: 'function', arity: 1 },
  { name: 'exportSHACL', kind: 'function', arity: 1 },
  { name: 'validateShapes', kind: 'function', arity: 2 },
  { name: 'materializeRl', kind: 'function', arity: 1 },
  { name: 'declareIds', kind: 'function', arity: 1 },
  { name: 'groundMentions', kind: 'function', arity: 2 },
  { name: 'declareCatalog', kind: 'function', arity: 1 },
  { name: 'verifyCatalog', kind: 'function', arity: 1 },
  { name: 'compileModel', kind: 'function', arity: 2 },
  { name: 'matchTerm', kind: 'function', arity: 2 },
  { name: 'enumerateBridges', kind: 'function', arity: 2 },
  { name: 'compileMetric', kind: 'function', arity: 3 },
  { name: 'planAnswer', kind: 'function', arity: 5 },
  { name: 'admitOperation', kind: 'function', arity: 4 },
  { name: 'createProposal', kind: 'function', arity: 1 },
  { name: 'decide', kind: 'function', arity: 2 },
  { name: 'applyPatch', kind: 'function', arity: 2 },
  { name: 'diffDocuments', kind: 'function', arity: 2 },
  { name: 'traverseTyped', kind: 'function', arity: 2 },
  { name: 'declareDocuments', kind: 'function', arity: 1 },
  { name: 'extractCandidates', kind: 'function', arity: 2 },
  { name: 'normaliseSurface', kind: 'function', arity: 1 },
  { name: 'tokenise', kind: 'function', arity: 1 },
  { name: 'canonicalJson', kind: 'function', arity: 1 },
  { name: 'sha256Hex', kind: 'function', arity: 1 },
  { name: 'iri', kind: 'function', arity: 1 },
  { name: 'literal', kind: 'function', arity: 1 },
  { name: 'canonicalQuads', kind: 'function', arity: 1 },
  { name: 'fingerprintQuads', kind: 'function', arity: 1 },
  { name: 'foldNamedGraphs', kind: 'function', arity: 1 },
  { name: 'shapesCacheKey', kind: 'function', arity: 1 },
  { name: 'readShapesGraphCached', kind: 'function', arity: 2 },
  { name: 'partitionByPredicate', kind: 'function', arity: 2 },
  { name: 'materializeRlGuarded', kind: 'function', arity: 2 },
  { name: 'declareBenchmarkDomain', kind: 'function', arity: 1 },
  { name: 'projectReport', kind: 'function', arity: 1 },
  { name: 'liftReport', kind: 'function', arity: 2 },
  { name: 'violationRowKey', kind: 'function', arity: 1 },
  { name: 'checkDsl', kind: 'function', arity: 1 },
  { name: 'composeFunction', kind: 'function', arity: 1 },
  { name: 'executeFunction', kind: 'function', arity: 2 },
  { name: 'trialFunction', kind: 'function', arity: 2 },
  { name: 'createFunctionCatalog', kind: 'function', arity: 0 },
  { name: 'registerFunction', kind: 'function', arity: 3 },
  { name: 'freezeFunctionCatalog', kind: 'function', arity: 1 },
  { name: 'verifyFunctionCatalog', kind: 'function', arity: 1 },
  { name: 'buildGraphSnapshot', kind: 'function', arity: 2 },
  { name: 'graphIndex', kind: 'function', arity: 1 },
  { name: 'gateGraph', kind: 'function', arity: 1 },
  { name: 'gateRows', kind: 'function', arity: 2 },
  { name: 'mergeSnapshots', kind: 'function', arity: 3 },
  { name: 'compileKernel', kind: 'function', arity: 1 },
  { name: 'verifyKernelDigest', kind: 'function', arity: 1 },
  { name: 'mutateKernel', kind: 'function', arity: 2 },
  { name: 'executeKernel', kind: 'function', arity: 2 },
  { name: 'parseSigma', kind: 'function', arity: 1 },
  { name: 'signApproval', kind: 'function', arity: 2 },
  { name: 'applySigmaPatch', kind: 'function', arity: 3 },
  { name: 'roundSample', kind: 'function', arity: 2 },
  { name: 'reconcileDenominator', kind: 'function', arity: 2 },
  { name: 'finalizeResult', kind: 'function', arity: 1 },
  { name: 'holmAdjust', kind: 'function', arity: 1 },
  { name: 'clusterBootstrap', kind: 'function', arity: 2 },
  { name: 'signFlipExact', kind: 'function', arity: 1 },
  { name: 'cohenDz', kind: 'function', arity: 1 },
  { name: 'passAtK', kind: 'function', arity: 2 },
  { name: 'extendAlignmentZone', kind: 'function', arity: 4 },
  { name: 'proposePropertyAlignments', kind: 'function', arity: 3 },
  { name: 'startCertification', kind: 'function', arity: 1 },
  { name: 'applyCertification', kind: 'function', arity: 2 },
  { name: 'attestCertification', kind: 'function', arity: 3 },
  { name: 'certificationPayload', kind: 'function', arity: 2 },
]);

export const ONTOLOGY_KERNEL_MANIFEST: KernelManifest = Object.freeze({
  subpath: '@agentix-e/cortex-core/ontology',
  entry: './dist/ontology/index.js',
  types: './dist/ontology/index.d.ts',
  runtime: Object.freeze({ browser: true, worker: true, node: '>=22.0.0', io: false }),
  exports: EXPORTS,
});
