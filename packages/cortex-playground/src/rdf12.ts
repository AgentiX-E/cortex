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
 * For N-Triples and N-Quads the reading also carries a line-multiset diff between the standard and
 * the canonical export: which lines exist only in the standard form (the `VERSION` line, the
 * explicit `xsd:string` datatype, upper-case tags), which only in the canonical form (the
 * direction-suffixed spelling, duplicates the standard form collapses) and how many lines both
 * share. The diff is computed from the same two documents the page prints, so it cannot disagree
 * with them.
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

/**
 * One side of a line-multiset diff: `count` is the number of line occurrences the other spelling
 * does not have; `sample` holds up to `RDF12_DIFF_SAMPLE` distinct lines in code-point order.
 */
type Rdf12DiffSide = {
  readonly count: number;
  readonly sample: readonly string[];
};

/** The standard-versus-canonical line diff of one N-Triples or N-Quads export pair. */
export type Rdf12LineDiff = {
  readonly format: 'ntriples' | 'nquads';
  readonly standardLines: number;
  readonly canonicalLines: number;
  readonly sharedLines: number;
  readonly onlyStandard: Rdf12DiffSide;
  readonly onlyCanonical: Rdf12DiffSide;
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
  readonly diffs: readonly Rdf12LineDiff[];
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

/** The two formats that carry both a standard and a canonical spelling. */
const DIFF_FORMATS = ['ntriples', 'nquads'] as const;

/** How many distinct lines each diff side lists; `count` always carries the full number. */
const RDF12_DIFF_SAMPLE = 5;

function lineCountsOf(text: string): Map<string, number> {
  // Every writer ends a non-empty document with one LF, so splitting and dropping the final
  // empty segment reads the lines; an empty document yields no lines.
  const counts = new Map<string, number>();
  for (const line of text.split('\n').slice(0, -1)) {
    const seen = counts.get(line);
    counts.set(line, seen === undefined ? 1 : seen + 1);
  }
  return counts;
}

function lineDiffOf(
  format: (typeof DIFF_FORMATS)[number],
  standard: string,
  canonical: string,
): Rdf12LineDiff {
  const left = lineCountsOf(standard);
  const right = lineCountsOf(canonical);
  const onlyStandard: string[] = [];
  const onlyCanonical: string[] = [];
  let onlyStandardCount = 0;
  let onlyCanonicalCount = 0;
  let standardLines = 0;
  let canonicalLines = 0;
  let sharedLines = 0;
  for (const line of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const inStandard = left.get(line) ?? 0;
    const inCanonical = right.get(line) ?? 0;
    standardLines += inStandard;
    canonicalLines += inCanonical;
    sharedLines += Math.min(inStandard, inCanonical);
    if (inStandard > inCanonical) {
      onlyStandardCount += inStandard - inCanonical;
      if (onlyStandard.length < RDF12_DIFF_SAMPLE) onlyStandard.push(line);
    }
    if (inCanonical > inStandard) {
      onlyCanonicalCount += inCanonical - inStandard;
      if (onlyCanonical.length < RDF12_DIFF_SAMPLE) onlyCanonical.push(line);
    }
  }
  return Object.freeze({
    format,
    standardLines,
    canonicalLines,
    sharedLines,
    onlyStandard: Object.freeze({ count: onlyStandardCount, sample: Object.freeze(onlyStandard) }),
    onlyCanonical: Object.freeze({
      count: onlyCanonicalCount,
      sample: Object.freeze(onlyCanonical),
    }),
  });
}

type Rdf12Exports = {
  readonly rows: readonly Rdf12Export[];
  readonly diffs: readonly Rdf12LineDiff[];
};

function exportsOf(input: GraphInput): Rdf12Exports {
  const rows: Rdf12Export[] = [];
  const texts: Record<Rdf12ExportId, string> = {
    turtle: '',
    trig: '',
    ntriples: '',
    nquads: '',
    'canonical-ntriples': '',
    'canonical-nquads': '',
  };
  for (const id of RDF12_EXPORT_IDS) {
    const plan = EXPORT_PLANS[id];
    const artifact =
      plan.variant === undefined
        ? exportKnowledge(input, plan.format)
        : exportKnowledge(input, plan.format, { variant: plan.variant });
    rows.push({ id, format: plan.format, variant: artifact.variant, text: artifact.text });
    texts[id] = artifact.text;
  }
  const diffs = DIFF_FORMATS.map((format) => {
    const canonicalId: 'canonical-ntriples' | 'canonical-nquads' = `canonical-${format}`;
    return lineDiffOf(format, texts[format], texts[canonicalId]);
  });
  return { rows: Object.freeze(rows), diffs: Object.freeze(diffs) };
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
  const exports = exportsOf(input);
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
    exports: exports.rows,
    diffs: exports.diffs,
  });
}
