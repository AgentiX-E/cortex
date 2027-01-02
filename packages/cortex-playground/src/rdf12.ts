/**
 * The RDF 1.2 workbench reading: one RDF upload in, the RDF 1.2 surface it carries and the
 * exports that spell it.
 *
 * ## What the reading carries
 *
 * `convertUpload` is the production ingestion boundary, so the page shows what an upload actually
 * decodes to rather than a parallel parser. A graph input is then read for the two RDF 1.2 term
 * shapes -- triple terms (nested ones included) and directional language-tagged strings -- spelled
 * with the canonical N-Triples spelling the writers use, plus the minimum `@version`/`VERSION` the
 * graph needs. Six exports follow: the four RDF 1.2 syntaxes in their default variants and the
 * canonical N-Triples/N-Quads variants.
 *
 * ## Trust
 *
 * The reading carries source-derived text (term spellings and export documents). The component
 * tree in `rdf12-view.ts` carries counts and closed vocabulary only; the page escapes every value
 * with `escapeHtml` before printing it.
 */
import {
  canonicalTerm,
  exportKnowledge,
  rdf12VersionOf,
  type ExportFormat,
  type GraphInput,
  type Rdf12Version,
} from '@agentix-e/cortex-io';
import type { Quad, Term } from '@agentix-e/cortex-core/ontology';
import { convertUpload } from './transfer.js';
import type { UploadRefusal } from './upload.js';

/** The export ids the workbench lists, in page order. */
const RDF12_EXPORT_IDS = [
  'turtle',
  'trig',
  'ntriples',
  'nquads',
  'canonical-ntriples',
  'canonical-nquads',
] as const;

export type Rdf12ExportId = (typeof RDF12_EXPORT_IDS)[number];

/** One export the workbench produced. */
export type Rdf12Export = {
  readonly id: Rdf12ExportId;
  readonly format: ExportFormat;
  readonly variant: string;
  readonly text: string;
};

/** An accepted upload: the RDF 1.2 surface it carries and the exports that spell it. */
export type Rdf12Accepted = {
  readonly ok: true;
  readonly fileName: string;
  readonly formatId: string;
  readonly statements: number;
  readonly version: Rdf12Version | undefined;
  readonly tripleTerms: readonly string[];
  readonly directionals: readonly string[];
  readonly tripleOccurrences: number;
  readonly directionalOccurrences: number;
  readonly exports: readonly Rdf12Export[];
};

/** A refused upload: the refusals say why. */
export type Rdf12Refused = {
  readonly ok: false;
  readonly fileName: string;
  readonly refusals: readonly UploadRefusal[];
};

/** What one workbench upload produced. */
export type Rdf12Reading = Rdf12Accepted | Rdf12Refused;

type Surface = {
  readonly triples: string[];
  readonly directions: string[];
  tripleCount: number;
  directionCount: number;
};

/** Collect triple terms and directional strings from one term, recursing into triple terms. */
function visit(term: Term, surface: Surface): void {
  if (term.kind === 'triple') {
    surface.triples.push(canonicalTerm(term, 'ntriples'));
    surface.tripleCount += 1;
    visit(term.subject, surface);
    visit(term.predicate, surface);
    visit(term.object, surface);
    return;
  }
  if (term.kind === 'literal' && term.direction !== undefined) {
    surface.directions.push(canonicalTerm(term, 'ntriples'));
    surface.directionCount += 1;
  }
}

function surfaceOf(quads: readonly Quad[]): Surface {
  const surface: Surface = { triples: [], directions: [], tripleCount: 0, directionCount: 0 };
  for (const quad of quads) {
    visit(quad.s, surface);
    visit(quad.p, surface);
    visit(quad.o, surface);
  }
  return surface;
}

function distinctSorted(values: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(values)].sort());
}

type Rdf12ExportPlan = { readonly format: ExportFormat; readonly variant?: 'canonical' };

const EXPORT_PLANS: Record<Rdf12ExportId, Rdf12ExportPlan> = {
  turtle: { format: 'turtle' },
  trig: { format: 'trig' },
  ntriples: { format: 'ntriples' },
  nquads: { format: 'nquads' },
  'canonical-ntriples': { format: 'ntriples', variant: 'canonical' },
  'canonical-nquads': { format: 'nquads', variant: 'canonical' },
};

function exportsOf(input: GraphInput): readonly Rdf12Export[] {
  return Object.freeze(
    RDF12_EXPORT_IDS.map((id) => {
      const plan = EXPORT_PLANS[id];
      const artifact =
        plan.variant === undefined
          ? exportKnowledge(input, plan.format)
          : exportKnowledge(input, plan.format, { variant: plan.variant });
      return { id, format: plan.format, variant: artifact.variant, text: artifact.text };
    }),
  );
}

/**
 * Decode one uploaded RDF file and read its RDF 1.2 surface, or return the upload's refusals.
 *
 * A blank file name or a body that is not a `Uint8Array` throws, the same contract as
 * `convertUpload`.
 */
export async function rdf12ReadingOf(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<Rdf12Reading> {
  const converted = await convertUpload(fileName, bytes, tenant);
  if (!converted.ok) {
    return Object.freeze({ ok: false, fileName, refusals: converted.refusals });
  }
  if (converted.input.kind !== 'graph') {
    return Object.freeze({
      ok: false,
      fileName,
      refusals: Object.freeze([
        Object.freeze({
          reason: 'not-graph',
          detail: `${converted.formatId} decoded to a ${converted.input.kind} upload; the RDF 1.2 workbench reads a graph`,
        }),
      ]),
    });
  }
  const input = converted.input;
  const allQuads = [...input.quads, ...(input.graphs ?? []).flatMap((graph) => graph.quads)];
  const surface = surfaceOf(allQuads);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: converted.formatId,
    statements: allQuads.length,
    version: rdf12VersionOf(allQuads),
    tripleTerms: distinctSorted(surface.triples),
    directionals: distinctSorted(surface.directions),
    tripleOccurrences: surface.tripleCount,
    directionalOccurrences: surface.directionCount,
    exports: exportsOf(input),
  });
}
