/**
 * Standalone portal pages: the capability map and one extraction view, drawn through the closed
 * component catalogue.
 *
 * Each page is a single static document with no script, no external resource and a denying Content
 * Security Policy. Components come from the catalogue's own renderer, so the portal has no second
 * template that could disagree with a rendered tile, and an unsafe value is refused rather than
 * escaped away.
 */

import { exportMetadata } from '@agentix-e/cortex-io';
import type { QueryOutcome, Term } from '@agentix-e/cortex-core/ontology';
import { capabilityMapComponent } from './capability-map.js';
import type { CapabilityTile } from './capability-map.js';
import type { ProactiveReplay, ProactiveReplayStep } from './proactive-replay.js';
import type { SessionPanel } from './session-panel.js';
import { sessionListComponent, sessionViewComponent } from './session-view.js';
import type { CardConflict, CardProblem, CardReplica, MergeOutcome, MemoryCard } from './cards.js';
import { cardMergeComponent, cardsComponent } from './cards-view.js';
import { escapeHtml, renderComponent } from './components.js';
import type { TreeNode } from './components.js';
import { qaComponent } from './qa-view.js';
import type { Passage, QaAnswer, QaVersionFilter } from './qa.js';
import { reasoningComponent } from './reasoning-view.js';
import { reasoningDiagramOf } from './reasoning-svg.js';
import type {
  OntologyReasoning,
  ReasoningCardinalityClash,
  ReasoningContradiction,
  ReasoningEqualityClash,
  ReasoningFact,
  ReasoningIndividual,
  ReasoningIndividualContradiction,
  ReasoningInferredEquality,
  ReasoningLiteralFact,
  ReasoningLiteralViolation,
  ReasoningPropertyClash,
  ReasoningPropertyViolation,
  ReasoningNegativeAssertion,
  ReasoningNegativeLiteralAssertion,
} from './reasoning.js';
import type { OntologySourceSummary } from './ontology-source.js';
import { okfComponent } from './okf-view.js';
import type { OkfConceptView, OkfReading, OkfSectionView, OkfSourceView } from './okf.js';
import { rifComponent } from './rif-view.js';
import type {
  RifFormulaView,
  RifImportView,
  RifPrefixView,
  RifReading,
  RifSentenceView,
  RifTermView,
} from './rif.js';
import { clifComponent } from './clif-view.js';
import type {
  ClifBindingView,
  ClifFormulaView,
  ClifReading,
  ClifSentenceView,
  ClifTermView,
} from './clif.js';
import { biopaxComponent } from './biopax-view.js';
import type { BiopaxEntityView, BiopaxPropertyView, BiopaxReading } from './biopax.js';
import { rulemlComponent } from './ruleml-view.js';
import type {
  RulemlBindingView,
  RulemlFormulaRecordView,
  RulemlFormulaView,
  RulemlReading,
  RulemlSlotView,
  RulemlTermView,
} from './ruleml.js';
import { wikitextComponent } from './wikitext-view.js';
import type {
  WikitextArgumentView,
  WikitextLinkView,
  WikitextReading,
  WikitextSectionView,
  WikitextTableView,
  WikitextTemplateView,
} from './wikitext.js';
import { dsnComponent } from './dsn-view.js';
import type { DsnParameterView, DsnReading, DsnSectionView } from './dsn.js';
import { swrlComponent } from './swrl-view.js';
import { xtmComponent } from './xtm-view.js';
import type {
  XtmAssociationView,
  XtmNameView,
  XtmOccurrenceView,
  XtmReading,
  XtmRefView,
  XtmRoleView,
  XtmTopicView,
  XtmVariantView,
} from './xtm.js';
import type {
  SwrlAtomView,
  SwrlLitView,
  SwrlObjectView,
  SwrlReading,
  SwrlRuleView,
} from './swrl.js';
import { r2rmlComponent } from './r2rml-view.js';
import type {
  R2rmlBinding,
  R2rmlLift,
  R2rmlLogicalTable,
  R2rmlPredicateObjectMap,
  R2rmlReading,
  R2rmlTermMap,
  R2rmlTriplesMapView,
} from './r2rml.js';
import { shapesComponent } from './shapes-view.js';
import type { ShaclShapeView, ShapesReading } from './shapes.js';
import { batchComponent, batchConvertComponent } from './batch.js';
import type { BatchConvertFile, BatchConvertReading, BatchReading } from './batch.js';
import { uploadComponent } from './upload.js';
import { CHUNK_TEXT_PREVIEW, MAX_CHUNK_ROWS, chunksComponent, previewChunkText } from './chunks.js';
import type { ChunkField, ChunkRow, ChunksReading } from './chunks.js';
import { MAX_GRAPH_ROWS, graphEditComponent } from './graph-edit.js';
import { effectiveAnswer, effectiveCitations, proposalComponent } from './proposal.js';
import type { Proposal, ProposalBook } from './proposal.js';
import type {
  GraphEditReading,
  GraphEditRow,
  GraphEditStep,
  GraphEditTriple,
} from './graph-edit.js';
import type { UploadReading, UploadRefusal } from './upload.js';
import { vocabularyComponent } from './vocabulary-view.js';
import type {
  VocabularyCollection,
  VocabularyConcept,
  VocabularyReading,
  VocabularyScheme,
} from './vocabulary.js';
import { batchValidationComponent, validationComponent } from './validation-view.js';
import { rdf12Component } from './rdf12-view.js';
import type { Rdf12Export, Rdf12ExportId, Rdf12LineDiff, Rdf12Reading } from './rdf12.js';
import { validationReportSvg } from './validation-svg.js';
import { inferenceDiagramOf } from './inference-svg.js';
import type {
  BatchValidationFile,
  BatchValidationReading,
  ShapeFocusView,
  ValidationReading,
  ValidationResultView,
} from './validation.js';
import { vocabularyTreeSvg } from './vocabulary-svg.js';
import { inferenceComponent } from './inference-view.js';
import type { InferenceApplicationView, InferenceReading, InferenceRuleView } from './inference.js';
import { consolidationDiagramOf } from './consolidation-svg.js';
import { consolidationScheduleDiagramOf } from './consolidation-schedule-svg.js';
import { consolidationComponent, consolidationScheduleComponent } from './consolidation-view.js';
import type {
  ConsolidationEdgeRow,
  ConsolidationMemoryRow,
  ConsolidationReading,
  ConsolidationScheduleReading,
  ConsolidationScheduleStepRow,
} from './consolidation.js';
import { OPENUI_EXAMPLE, type OpenUiRender } from './openui.js';
import { xtmMapSvg } from './xtm-svg.js';

/** What one capability-map page shows. */
export type PortalPage = {
  readonly title: string;
  readonly tiles: readonly CapabilityTile[];
  readonly notes?: readonly string[];
};

const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/** The shared stylesheet for standalone portal pages; the app tool reuses it verbatim. */
export const PORTAL_STYLE =
  'body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.5}' +
  '.pg-panel{border:1px solid #d0d7de;border-radius:8px;padding:1rem}' +
  '.pg-badge{display:inline-block;margin:.15rem;padding:.1rem .5rem;border-radius:999px;font-size:.85rem}' +
  '.pg-badge-product{background:#dafbe1}.pg-badge-instrument{background:#ddf4ff}' +
  '.pg-badge-blocked{background:#fff8c5}.pg-badge-gap{background:#ffebe9}' +
  '.pg-metric{display:inline-block;margin:.25rem 1rem .25rem 0}' +
  '.pg-metric-label{color:#57606a;margin-right:.35rem}' +
  '.pg-file{color:#57606a}' +
  '.pg-notes{color:#57606a}' +
  '.pg-cards{list-style:none;padding:0}' +
  '.pg-card{border:1px solid #d0d7de;border-radius:8px;padding:.5rem .75rem;margin:.4rem 0}' +
  '.pg-card-forgotten{color:#57606a}' +
  '.pg-tag{color:#57606a;margin-left:.35rem}' +
  '.pg-card-forget{display:inline;margin-left:.5rem}' +
  '.pg-notice{color:#1a7f37;font-weight:600}' +
  '.pg-merge-ids,.pg-conflicts{list-style:none;padding:0}' +
  '.pg-conflict{margin:.35rem 0}' +
  '.pg-conflict-resolution,.pg-conflict-winner,.pg-conflict-local,.pg-conflict-remote' +
  '{color:#57606a;margin-left:.35rem}' +
  '.pg-answer{border-left:3px solid #1a7f37;padding-left:.75rem}' +
  '.pg-evidence{border:1px solid #d0d7de;border-radius:8px;padding:.5rem .75rem;margin:.75rem 0}' +
  '.pg-evidence-id,.pg-evidence-text{margin:.25rem 0}' +
  '.pg-evidence-mark{background:#fff8c5;padding:0 .1rem}' +
  '.pg-version{color:#57606a}' +
  '.pg-hits{color:#57606a}' +
  '.pg-hit{margin:.25rem 0}' +
  '.pg-classes,.pg-properties{list-style:none;padding:0}' +
  '.pg-class,.pg-property{margin:.25rem 0}' +
  '.pg-ancestors,.pg-inherited,.pg-kind,.pg-equivalents,.pg-super-properties{color:#57606a}' +
  '.pg-warning{color:#cf222e}' +
  '.pg-contradictions{list-style:none;padding:0}' +
  '.pg-contradiction{color:#cf222e;margin:.35rem 0}' +
  '.pg-equality-clashes{list-style:none;padding:0}' +
  '.pg-equality-clash{color:#cf222e;margin:.35rem 0}' +
  '.pg-property-clashes,.pg-property-violations,.pg-cardinality-clashes{list-style:none;padding:0}' +
  '.pg-property-clash,.pg-property-violation,.pg-cardinality-clash{color:#cf222e;margin:.35rem 0}' +
  '.pg-literal-violations{list-style:none;padding:0}' +
  '.pg-literal-violation{color:#cf222e;margin:.35rem 0}' +
  '.pg-negative-assertions{list-style:none;padding:0}' +
  '.pg-negative-assertion{margin:.35rem 0}' +
  '.pg-negative-literal-assertions{list-style:none;padding:0}' +
  '.pg-negative-literal-assertion{margin:.35rem 0}' +
  '.pg-same-as,.pg-different-from,.pg-literal-facts,.pg-inferred-literal-facts,.pg-has-key,.pg-functional,.pg-inverse-functional,.pg-inverse-of,.pg-disjoint-with,.pg-equivalent-property,.pg-symmetric,.pg-transitive,.pg-asymmetric,.pg-irreflexive{color:#57606a}' +
  '.pg-inferred-equalities{list-style:none;padding:0}' +
  '.pg-inferred-equality{margin:.35rem 0}' +
  '.pg-schemes,.pg-collections,.pg-concepts,.pg-shapes{list-style:none;padding:0}' +
  '.pg-scheme,.pg-collection,.pg-concept,.pg-shape{margin:.25rem 0}' +
  '.pg-title,.pg-definition,.pg-scope-note,.pg-alt-label,.pg-hidden-label,.pg-notation,' +
  '.pg-broader,.pg-narrower,.pg-related,.pg-match,.pg-scheme-ref,.pg-member,.pg-param{color:#57606a}' +
  '.pg-okf-card{border:1px solid #d0d7de;border-radius:8px;padding:1rem}' +
  '.pg-okf-meta,.pg-okf-tags,.pg-okf-source-detail,.pg-okf-links{color:#57606a}' +
  '.pg-okf-sources,.pg-okf-sections{list-style:none;padding:0}' +
  '.pg-okf-source,.pg-okf-section{margin:.25rem 0}' +
  '.pg-okf-fields dt{font-weight:600;margin-top:.35rem}' +
  '.pg-okf-fields dd{margin:0}' +
  '.pg-r2rml-card{border:1px solid #d0d7de;border-radius:8px;padding:1rem;margin:.75rem 0}' +
  '.pg-r2rml-title{font-size:1.05rem;margin:0 0 .5rem}' +
  '.pg-r2rml-fields dt{font-weight:600;margin-top:.35rem}' +
  '.pg-r2rml-fields dd{margin:0}' +
  '.pg-r2rml-poms,.pg-r2rml-triples,.pg-r2rml-skipped{list-style:none;padding:0}' +
  '.pg-r2rml-poms li,.pg-r2rml-triples li,.pg-r2rml-skipped li{margin:.2rem 0}' +
  '.pg-r2rml-meta{color:#57606a}' +
  '.pg-biopax-card{border:1px solid #d0d7de;border-radius:8px;padding:1rem;margin:.75rem 0}' +
  '.pg-biopax-title{font-size:1.05rem;margin:0 0 .5rem}' +
  '.pg-biopax-fields dt{font-weight:600;margin-top:.35rem}' +
  '.pg-biopax-fields dd{margin:0}' +
  '.pg-ruleml-card{border:1px solid #d0d7de;border-radius:8px;padding:1rem;margin:.75rem 0}' +
  '.pg-ruleml-title{font-size:1.05rem;margin:0 0 .5rem}' +
  '.pg-ruleml-fields dt{font-weight:600;margin-top:.35rem}' +
  '.pg-ruleml-fields dd{margin:0}' +
  '.pg-wikitext-card,.pg-dsn-card{border:1px solid #d0d7de;border-radius:8px;padding:1rem;margin:.75rem 0}' +
  '.pg-wikitext-title,.pg-dsn-title{font-size:1.05rem;margin:0 0 .5rem}' +
  '.pg-wikitext-fields dt,.pg-dsn-fields dt{font-weight:600;margin-top:.35rem}' +
  '.pg-wikitext-fields dd,.pg-dsn-fields dd{margin:0}' +
  '.pg-wikitext-links,.pg-wikitext-arguments,.pg-wikitext-tables,.pg-dsn-sections' +
  '{list-style:none;padding:0}' +
  '.pg-wikitext-meta,.pg-dsn-meta{color:#57606a}' +
  '.pg-figure{margin:1rem 0}' +
  '.pg-figure svg{display:block;max-width:100%;height:auto;border:1px solid #d0d7de;' +
  'border-radius:8px;background:#ffffff}' +
  '.pg-figure figcaption{color:#57606a;margin:.35rem 0}' +
  '.pg-svg text{font-family:system-ui,sans-serif;font-size:11px;fill:#24292f}' +
  '.pg-svg-verdict{font-size:13px;font-weight:600}' +
  '.pg-svg-verdict-good{fill:#1a7f37}' +
  '.pg-svg-verdict-bad{fill:#cf222e}' +
  '.pg-svg-header{fill:#57606a;font-size:10px}' +
  '.pg-svg-edge{stroke:#8c959f;stroke-width:1;fill:none}' +
  '.pg-svg-node rect{fill:#f6f8fa;stroke:#afb8c1}' +
  '.pg-svg-node-deprecated rect{fill:#fff8c5;stroke:#d4a72c}' +
  '.pg-svg-node-contradicted rect{fill:#ffebe9;stroke:#cf222e}' +
  '.pg-svg-topic circle{fill:#ddf4ff;stroke:#54aeff;stroke-width:1.5}' +
  '.pg-svg-association{fill:#ffffff;stroke:#8250df;stroke-width:1.5}' +
  '.pg-svg-role{fill:#57606a;font-size:9px}' +
  '.pg-svg-box{stroke-width:1}' +
  '.pg-svg-focus{fill:#f6f8fa;stroke:#afb8c1}' +
  '.pg-svg-violation{fill:#ffebe9;stroke:#cf222e}' +
  '.pg-svg-warning{fill:#fff8c5;stroke:#d4a72c}' +
  '.pg-svg-info{fill:#ddf4ff;stroke:#54aeff}' +
  '.pg-svg-other{fill:#ffffff;stroke:#8c959f}' +
  '.pg-svg-shape{fill:#dafbe1;stroke:#4ac26b}' +
  '.pg-results,.pg-census,.pg-ignored,.pg-failures{list-style:none;padding:0}' +
  '.pg-result,.pg-census-row,.pg-ignored-row,.pg-failure-row{margin:.35rem 0}' +
  '.pg-rules,.pg-triples,.pg-applications{list-style:none;padding:0}' +
  '.pg-rule,.pg-triple,.pg-application{margin:.35rem 0}' +
  '.pg-memories,.pg-edges{list-style:none;padding:0}' +
  '.pg-memory,.pg-edge{margin:.35rem 0}' +
  '.pg-memory-meta,.pg-edge-meta{color:#57606a}' +
  '.pg-rule-kind,.pg-rule-schedule,.pg-rule-conditions,.pg-rule-expected,' +
  '.pg-application-position,.pg-application-focus,.pg-application-added{color:#57606a}' +
  '.pg-result-meta,.pg-result-path,.pg-result-value,.pg-result-message,.pg-result-shape,' +
  '.pg-census-count{color:#57606a}' +
  '.pg-result-severity{font-weight:600}';

/** Render one drawing as a figure with its caption: the SVG markup plus the caption sentence. */
function figureOf(view: { readonly svg: string; readonly caption: string }): string {
  return (
    `<figure class="pg-figure">${view.svg}` +
    `<figcaption>${escapeHtml(view.caption)}</figcaption></figure>`
  );
}

function documentOf(title: string, body: string): string {
  return (
    '<!doctype html>\n' +
    '<html lang="en">\n' +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">\n` +
    `<title>${escapeHtml(title)}</title>\n` +
    `<style>${PORTAL_STYLE}</style>\n` +
    '</head>\n' +
    '<body>\n' +
    body +
    '\n</body>\n' +
    '</html>\n'
  );
}

/**
 * Render a capability-map page to HTML.
 *
 * Throws when a tile cannot pass the component catalogue — for example a capability label that
 * carries markup characters. Printing a page around a refused tile would hide the refusal, which is
 * the one thing the portal contract says it never does.
 */
export function renderPortalPage(page: PortalPage): string {
  const map = renderComponent(capabilityMapComponent(page.tiles));
  if (!map.ok) {
    throw new Error(
      `portal refused the capability map: ${map.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const notes = (page.notes ?? []).map((note) => `<li>${escapeHtml(note)}</li>`).join('');
  const aside = notes.length > 0 ? `<aside class="pg-notes"><ul>${notes}</ul></aside>` : '';
  const links = exportMetadata()
    .filter((row) => row.inputKinds.includes('graph'))
    .map(
      (row) =>
        `<a href="/api/export?format=${escapeHtml(row.format)}">${escapeHtml(row.format)}</a>`,
    )
    .join(' · ');
  const exportNav = `<nav class="pg-export"><h2>Export the capability graph</h2><p>${links}</p></nav>`;
  const body = `<main class="pg-portal"><h1>${escapeHtml(page.title)}</h1>${map.html}${aside}${exportNav}</main>`;
  return documentOf(page.title, body);
}

/** Render one upload reading to HTML. Throws when a hand-built reading cannot pass the catalogue. */
export function renderUploadPage(reading: UploadReading): string {
  const view = renderComponent(uploadComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the extraction view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const verdict = reading.ok
    ? `accepted as ${reading.formatId} ${reading.formatVersion}`
    : `refused with ${String(reading.refusals.length)} refusal(s)`;
  const body =
    '<main class="pg-portal">' +
    '<h1>Extraction</h1>' +
    `<p class="pg-file">${escapeHtml(reading.fileName)}</p>` +
    view.html +
    `<aside class="pg-notes"><ul><li>${escapeHtml(verdict)}</li></ul></aside>` +
    '</main>';
  return documentOf(`Cortex playground — extraction: ${reading.fileName}`, body);
}
/**
 * Render one card replica to HTML: the summary panel, then every card in id order.
 *
 * The card text and tags are interpolated with `escapeHtml` outside the component tree, because a
 * memory note is plain prose that may legitimately contain `<` or `&`; a tombstone prints only its
 * id and the word "forgotten", which is all the card still holds.
 *
 * The page is the card workspace: the summary panel, the outcome of the last action (a notice or
 * the named problems that refused it), the write form, the card list with one forget form per live
 * card, and the merge-preview upload form. Every form posts multipart to the portal, so the page
 * stays script-free.
 */
export function renderCardsPage(replica: CardReplica, outcome?: CardWorkspaceOutcome): string {
  const view = renderComponent(cardsComponent(replica));
  if (!view.ok) {
    throw new Error(
      `portal refused the card summary: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const status = cardOutcomeHtml(outcome);
  const write =
    '<section class="pg-panel"><h2>Write a memory card</h2>' +
    '<form method="post" action="/cards" enctype="multipart/form-data">' +
    '<input type="hidden" name="action" value="write">' +
    '<p><label>Id <input type="text" name="id" required></label></p>' +
    '<p><label>Text <textarea name="text" rows="3" cols="60" required></textarea></label></p>' +
    '<p><label>Tags <input type="text" name="tags"></label></p>' +
    '<p class="pg-notes">Id: letters, digits and . _ : - only. Tags are separated by commas or ' +
    'spaces and must not repeat. Writing an existing id replaces that card; a forgotten id is ' +
    'resurrected.</p>' +
    '<p><button type="submit">Save card</button></p></form></section>';
  const merge =
    '<section class="pg-panel"><h2>Preview a merge</h2>' +
    '<form method="post" action="/cards/merge" enctype="multipart/form-data">' +
    '<p><label>Remote replica JSON <input type="file" name="file" required></label></p>' +
    '<p class="pg-notes">Compares an uploaded replica with this server\'s replica and reports ' +
    'what each side would take and how conflicts resolve; nothing is written.</p>' +
    '<p><button type="submit">Preview merge</button></p></form></section>';
  const body =
    `<main class="pg-portal"><h1>Memory cards</h1>${view.html}${status}${write}` +
    `${cardListHtml(replica.cards, true, 'No memory cards yet.')}${merge}` +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a> · ' +
    '<a href="/proposals">Proposals</a></p></nav></main>';
  return documentOf('Cortex playground — memory cards', body);
}

/** What the last workspace action did: a notice for the reader, or the problems that refused it. */
export type CardWorkspaceOutcome =
  | {
      readonly kind: 'notice';
      readonly action: 'write' | 'forget';
      readonly id: string;
      readonly replay: boolean;
    }
  | { readonly kind: 'problems'; readonly problems: readonly CardProblem[] };

function cardProblemList(problems: readonly CardProblem[]): string {
  return `<ul class="pg-refusals">${problems
    .map(
      (problem) =>
        `<li class="pg-refusal">${escapeHtml(problem.kind)}: ${escapeHtml(problem.detail)}</li>`,
    )
    .join('')}</ul>`;
}

function cardOutcomeHtml(outcome: CardWorkspaceOutcome | undefined): string {
  if (outcome === undefined) return '';
  if (outcome.kind === 'problems') {
    return `<section class="pg-panel pg-problems"><h2>Refused</h2>${cardProblemList(outcome.problems)}</section>`;
  }
  const sentence =
    outcome.action === 'write'
      ? `Saved card "${outcome.id}".`
      : outcome.replay
        ? `Card "${outcome.id}" was already forgotten.`
        : `Forgot card "${outcome.id}".`;
  return `<p class="pg-notice">${escapeHtml(sentence)}</p>`;
}

/**
 * The card list: each tombstone prints its id and the word "forgotten"; each live card prints its
 * id, escaped text and tags, and optionally a forget form of its own.
 */
function cardListHtml(cards: readonly MemoryCard[], forget: boolean, emptyText: string): string {
  if (cards.length === 0) return `<p class="pg-empty">${escapeHtml(emptyText)}</p>`;
  const items = cards
    .map((card) => {
      const id = `<code>${escapeHtml(card.id)}</code>`;
      if (card.deleted) {
        return `<li class="pg-card pg-card-forgotten">${id} <span>forgotten</span></li>`;
      }
      const tags = card.tags
        .map((tag) => `<span class="pg-tag">#${escapeHtml(tag)}</span>`)
        .join(' ');
      const suffix = tags === '' ? '' : ` <span class="pg-tags">${tags}</span>`;
      const button = forget
        ? ' <form class="pg-card-forget" method="post" action="/cards" ' +
          'enctype="multipart/form-data">' +
          '<input type="hidden" name="action" value="forget">' +
          `<input type="hidden" name="id" value="${escapeHtml(card.id)}">` +
          '<button type="submit">Forget</button></form>'
        : '';
      return `<li class="pg-card">${id} <span class="pg-card-text">${escapeHtml(card.text)}</span>${suffix}${button}</li>`;
    })
    .join('');
  return `<ul class="pg-cards">${items}</ul>`;
}

function cardIdList(ids: readonly string[]): string {
  if (ids.length === 0) return '<p class="pg-empty">None.</p>';
  return `<ul class="pg-merge-ids">${ids
    .map((id) => `<li><code>${escapeHtml(id)}</code></li>`)
    .join('')}</ul>`;
}

function conflictHtml(conflict: CardConflict): string {
  const side = (card: MemoryCard): string => (card.deleted ? 'forgotten' : escapeHtml(card.text));
  return (
    `<li class="pg-conflict"><code>${escapeHtml(conflict.id)}</code>` +
    `<span class="pg-conflict-resolution">${escapeHtml(conflict.resolution)}</span>` +
    `<span class="pg-conflict-winner">winner ${String(conflict.winner.counter)}@${escapeHtml(conflict.winner.replica)}</span>` +
    `<span class="pg-conflict-local">local: ${side(conflict.local)}</span>` +
    `<span class="pg-conflict-remote">remote: ${side(conflict.remote)}</span></li>`
  );
}

/**
 * Render one merge preview to HTML: the report panel, the three id lists, the conflicts with
 * their resolution and both sides, then the converged cards. Nothing is written by this view; the
 * page says so and links back to the workspace.
 */
export function renderCardMergePage(merge: MergeOutcome, fileName: string): string {
  const view = renderComponent(cardMergeComponent(merge.report));
  if (!view.ok) {
    throw new Error(
      `portal refused the merge report: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const conflicts =
    merge.report.conflicts.length === 0
      ? '<p class="pg-empty">No concurrent conflict.</p>'
      : `<ul class="pg-conflicts">${merge.report.conflicts.map(conflictHtml).join('')}</ul>`;
  const body =
    '<main class="pg-portal">' +
    `<h1>Merge preview</h1><p class="pg-file">${escapeHtml(fileName)}</p>${view.html}` +
    `<h2>Applied to local</h2>${cardIdList(merge.report.appliedToLocal)}` +
    `<h2>Applied to remote</h2>${cardIdList(merge.report.appliedToRemote)}` +
    `<h2>In sync</h2>${cardIdList(merge.report.inSync)}` +
    `<h2>Conflicts</h2>${conflicts}` +
    `<h2>Merged cards</h2>${cardListHtml(merge.local.cards, false, 'The merged replica has no cards.')}` +
    '<p class="pg-notes">Nothing was written: a browser vault applies the converged client ' +
    'replica through POST /api/cards/sync.</p>' +
    '<nav class="pg-export"><p><a href="/cards">Back to memory cards</a> · ' +
    '<a href="/studio">Back to the studio</a></p></nav></main>';
  return documentOf('Cortex playground — merge preview', body);
}

/**
 * Render the no-script question form: one question box, one passages box (a line may start with
 * `id: ` to name the passage or `id@version: ` to name it and label its document version, other
 * lines are numbered `pasted-N`), an optional text file and an optional corpus file in any format
 * the built-in registry decodes. The corpus is decoded into chunks and every non-blank chunk
 * becomes a passage cited as `chunk:<chunk id>`, so a document that was extracted by `cortex-io`
 * can be asked about without copying its text. An optional version filter answers only from the
 * passages that declare that version (`corpus_version` labels every corpus chunk). The form posts
 * to `/qa`, which answers with {@link renderQaPage}.
 */
export function renderQaFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Knowledge questions</h1>' +
    '<p class="pg-notes">Ask a question over passages you paste or upload as text, or over a ' +
    'corpus document in any format the built-in registry decodes. The answer is one extractive ' +
    'sentence from the best-scoring passage, with the passage id as its citation; no model runs ' +
    'and no script executes.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/qa" enctype="multipart/form-data">' +
    '<p><label>Question <textarea name="question" rows="2" cols="80" required></textarea></label></p>' +
    '<p><label>Passages <textarea name="passages" rows="8" cols="80"></textarea></label></p>' +
    '<p class="pg-notes">One passage per line. A line may start with <code>id: </code> (letters, ' +
    'digits, dash or underscore) to name the passage, or <code>id@version: </code> to name it and ' +
    'label its document version; other lines are numbered <code>pasted-N</code> by their line ' +
    'position.</p>' +
    '<p><label>Passage file (optional, text) <input type="file" name="file"></label></p>' +
    '<p class="pg-notes">A file line may start with <code>@version: </code> to label that line\'s ' +
    'document version.</p>' +
    '<p><label>Corpus file (optional, any supported format) ' +
    '<input type="file" name="corpus"></label></p>' +
    '<p><label>Corpus version (optional) <input type="text" name="corpus_version"></label></p>' +
    '<p class="pg-notes">A corpus is decoded by the built-in registry; each non-blank chunk ' +
    'becomes one passage cited as <code>chunk:&lt;chunk id&gt;</code>. Pasted passages come ' +
    'first, then the passage file, then the corpus chunks.</p>' +
    '<p><label>Version filter (optional) <input type="text" name="version"></label></p>' +
    '<p class="pg-notes">When set, only passages whose document version equals this label are ' +
    'ranked and cited; passages without a version never match.</p>' +
    '<p><button type="submit">Ask</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return documentOf('Cortex playground — knowledge questions', body);
}

/**
 * The evidence panel: the text of the cited passage with the extractive answer sentence marked.
 * The answer is a substring of that passage by construction, so the mark is cut from the passage
 * text and every piece is escaped on its own; when no passage list was supplied, the first
 * citation names no passage, or the sentence is not found in the passage, the panel is omitted
 * rather than drawn around a guess.
 */
function evidencePanel(answer: QaAnswer, passages: readonly Passage[] | undefined): string {
  if (answer.answer === null || passages === undefined) return '';
  const source = passages.find((passage) => passage.id === answer.citations[0]);
  if (source === undefined) return '';
  const at = source.text.indexOf(answer.answer);
  if (at < 0) return '';
  const before = escapeHtml(source.text.slice(0, at));
  const after = escapeHtml(source.text.slice(at + answer.answer.length));
  return (
    '<section class="pg-evidence"><h2>Evidence</h2>' +
    `<p class="pg-evidence-id"><code>${escapeHtml(source.id)}</code></p>` +
    `<p class="pg-evidence-text">${before}<mark class="pg-evidence-mark">` +
    `${escapeHtml(answer.answer)}</mark>${after}</p></section>`
  );
}

/**
 * Render one knowledge answer to HTML: the summary panel, the corpus reading when a corpus was
 * decoded, the version filter line when a filter ran, then the question, the extractive answer,
 * the citations, the evidence panel when the passages were supplied and the ranked hits. Question,
 * answer and passage ids are escaped as text; only counts go through the component tree.
 */
export function renderQaPage(
  answer: QaAnswer,
  corpus?: ChunksReading,
  passages?: readonly Passage[],
  version?: QaVersionFilter,
): string {
  const view = renderComponent(qaComponent(answer));
  if (!view.ok) {
    throw new Error(
      `portal refused the question view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  let corpusHtml = '';
  if (corpus !== undefined) {
    const corpusView = renderComponent(chunksComponent(corpus));
    if (!corpusView.ok) {
      throw new Error(
        `portal refused the corpus view: ${corpusView.refusals
          .map((refusal) => refusal.path)
          .join(', ')}`,
      );
    }
    corpusHtml = `<section class="pg-corpus">${corpusView.html}</section>`;
  }
  const versionHtml =
    version === undefined
      ? ''
      : `<p class="pg-version">Version filter: <code>${escapeHtml(version.version)}</code> ` +
        `(${String(version.kept)} of ${String(version.offered)} passages kept)</p>`;
  const question = `<p class="pg-question">${escapeHtml(answer.question)}</p>`;
  const verdict =
    answer.answer !== null
      ? `<p class="pg-answer">${escapeHtml(answer.answer)}</p>`
      : version !== undefined && version.kept === 0
        ? `<p class="pg-empty">No passage carries version ` +
          `<code>${escapeHtml(version.version)}</code>.</p>`
        : answer.outcome === 'no-passages'
          ? '<p class="pg-empty">No passage was offered for this question.</p>'
          : '<p class="pg-empty">No passage matched the question.</p>';
  const citations =
    answer.citations.length === 0
      ? ''
      : `<p class="pg-citations">Citations: ${answer.citations
          .map((id) => `<code>${escapeHtml(id)}</code>`)
          .join(', ')}</p>`;
  const evidence = evidencePanel(answer, passages);
  const hits =
    answer.hits.length === 0
      ? ''
      : `<ol class="pg-hits">${answer.hits
          .map(
            (hit) =>
              `<li class="pg-hit"><code>${escapeHtml(hit.id)}</code> ` +
              `<span class="pg-score">score ${String(hit.score)}</span> ` +
              `<span class="pg-terms">${hit.matched.map((term) => escapeHtml(term)).join(', ')}</span></li>`,
          )
          .join('')}</ol>`;
  const body =
    `<main class="pg-portal"><h1>Knowledge question</h1>${view.html}${corpusHtml}${versionHtml}` +
    `${question}${verdict}${citations}${evidence}${hits}</main>`;
  return documentOf('Cortex playground — knowledge question', body);
}

/**
 * Render the no-script ontology reasoning form: one JSON document box, an uploaded JSON file or an
 * ontology file in any RDF/OWL syntax the registry decodes. The JSON document carries `id`,
 * `classes` (`{id, subClassOf}`) and `properties` (`{id, kind, domain, range}`); the form posts to
 * `/reasoning`, which answers with {@link renderReasoningPage}.
 */
export function renderReasoningFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Ontology reasoning</h1>' +
    '<p class="pg-notes">Classify one ontology document: the subclass closure, inherited ' +
    'properties, undeclared references and subclass cycles, computed without a script and without ' +
    'storing the document. Send either a JSON document or an ontology file in any RDF/OWL syntax ' +
    'the registry decodes (Turtle, N-Triples, N-Quads, TriG, RDF/XML, JSON-LD, RDFa, OWL ' +
    'Functional, OWL/XML); an ontology file is mapped onto the same document and its import ' +
    'summary names the format, the triple count and every axiom the mapping left out.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/reasoning" enctype="multipart/form-data">' +
    '<p><label>Ontology document <textarea name="document" rows="10" cols="80" ' +
    'placeholder=\'{"id":"animals","classes":[{"id":"Dog","subClassOf":["Animal"]}],"properties":[]}\'>' +
    '</textarea></label></p>' +
    '<p><label>Document file (optional, JSON) <input type="file" name="file"></label></p>' +
    '<p><label>Ontology file (optional, RDF/OWL) <input type="file" name="ontology"></label></p>' +
    '<p><button type="submit">Reason over ontology</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return documentOf('Cortex playground — ontology reasoning', body);
}

/** The import summary panel: the decoded format, the triple count and what the mapping left out. */
function ontologySourceComponent(source: OntologySourceSummary): TreeNode {
  return {
    kind: 'panel',
    props: { title: 'Imported ontology' },
    children: [
      { kind: 'metric', props: { label: 'format', value: source.formatId } },
      { kind: 'metric', props: { label: 'triples', value: String(source.triples) } },
      { kind: 'metric', props: { label: 'ignored', value: String(source.ignored) } },
      {
        kind: 'metric',
        props: { label: 'dropped properties', value: String(source.droppedProperties) },
      },
      { kind: 'metric', props: { label: 'expressions', value: String(source.expressions) } },
      { kind: 'metric', props: { label: 'restrictions', value: String(source.restrictions) } },
      { kind: 'metric', props: { label: 'individuals', value: String(source.individuals) } },
    ],
  };
}

/**
 * Render one ontology reasoning reading to HTML: the import summary when the document came from an
 * RDF/OWL upload, the reasoning summary panel, the warnings, the classes with their ancestor chains
 * and inherited properties, then the property table. Every model name is escaped as text; only
 * counts go through the component tree.
 */
/**
 * One contradiction line: the class whose closure holds both disjoint ends. Both ends equal means
 * the class's closure reaches a class that is disjoint with itself, which is printed as its own
 * sentence rather than "both A and A".
 */
function factText(facts: readonly ReasoningFact[]): string {
  return facts
    .map((fact) => `${escapeHtml(fact.property)} → ${escapeHtml(fact.object)}`)
    .join(', ');
}

/** One literal fact key, the same fields the reasoner compares. */
function literalFactKey(fact: ReasoningLiteralFact): string {
  return `${fact.property}\u0000${fact.value}\u0000${fact.datatype ?? ''}\u0000${fact.language ?? ''}`;
}

/** Print literal facts as `property → "value"`, `"value"@tag` or `"value"^^datatype`. */
function literalFactText(facts: readonly ReasoningLiteralFact[]): string {
  return facts
    .map((fact) => {
      const suffix =
        fact.language !== undefined
          ? `@${fact.language}`
          : fact.datatype !== undefined
            ? `^^${fact.datatype}`
            : '';
      return `${escapeHtml(fact.property)} → ${escapeHtml(`"${fact.value}"${suffix}`)}`;
    })
    .join(', ');
}

/**
 * One individual line: its same-as group, the groups it is stated different from, its asserted
 * types, its inferred types, its asserted facts and its inferred facts, each group printed only
 * when non-empty and every name escaped as text.
 */
function individualItem(entry: ReasoningIndividual): string {
  const inferredTypes = new Set(entry.inferredTypes);
  const assertedTypes = entry.types.filter((type) => !inferredTypes.has(type));
  const inferredKeys = new Set(
    entry.inferredFacts.map((fact) => `${fact.property}\u0000${fact.object}`),
  );
  const assertedFacts = entry.facts.filter(
    (fact) => !inferredKeys.has(`${fact.property}\u0000${fact.object}`),
  );
  const sameAsIds = entry.sameAs ?? [];
  const sameAs =
    sameAsIds.length === 0
      ? ''
      : ` <span class="pg-same-as">≡ ${sameAsIds.map((id) => escapeHtml(id)).join(', ')}</span>`;
  const differentFromIds = entry.differentFrom ?? [];
  const differentFrom =
    differentFromIds.length === 0
      ? ''
      : ` <span class="pg-different-from">≠ ${differentFromIds.map((id) => escapeHtml(id)).join(', ')}</span>`;
  const types =
    assertedTypes.length === 0
      ? ''
      : ` <span class="pg-types">${assertedTypes.map((type) => escapeHtml(type)).join(', ')}</span>`;
  const inferred =
    entry.inferredTypes.length === 0
      ? ''
      : ` <span class="pg-inferred-types">⊨ ${entry.inferredTypes.map((type) => escapeHtml(type)).join(', ')}</span>`;
  const facts =
    assertedFacts.length === 0 ? '' : ` <span class="pg-facts">${factText(assertedFacts)}</span>`;
  const derived =
    entry.inferredFacts.length === 0
      ? ''
      : ` <span class="pg-inferred-facts">⊨ ${factText(entry.inferredFacts)}</span>`;
  const inferredLiteralKeys = new Set(
    (entry.inferredLiteralFacts ?? []).map((fact) => literalFactKey(fact)),
  );
  const assertedLiterals = (entry.literalFacts ?? []).filter(
    (fact) => !inferredLiteralKeys.has(literalFactKey(fact)),
  );
  const literalFacts =
    assertedLiterals.length === 0
      ? ''
      : ` <span class="pg-literal-facts">${literalFactText(assertedLiterals)}</span>`;
  const inferredLiterals =
    (entry.inferredLiteralFacts ?? []).length === 0
      ? ''
      : ` <span class="pg-inferred-literal-facts">⊨ ${literalFactText(entry.inferredLiteralFacts ?? [])}</span>`;
  return `<li class="pg-individual"><code>${escapeHtml(entry.id)}</code>${sameAs}${differentFrom}${types}${inferred}${facts}${derived}${literalFacts}${inferredLiterals}</li>`;
}

/** One equality clash line: two individuals stated the same and different (or one, itself). */
function equalityClashItem(entry: ReasoningEqualityClash): string {
  const [first, second] = entry.individuals;
  if (first === second) {
    return `<li class="pg-equality-clash"><code>${escapeHtml(first)}</code> is different from itself</li>`;
  }
  return `<li class="pg-equality-clash"><code>${escapeHtml(first)}</code> and <code>${escapeHtml(second)}</code> are stated both the same and different</li>`;
}

/** One individual contradiction line: the individual holds both ends of a disjoint pair. */
function individualContradictionItem(entry: ReasoningIndividualContradiction): string {
  const subject = `<code>${escapeHtml(entry.individual)}</code>`;
  const [first, second] = entry.disjoint;
  if (first === second) {
    return `<li class="pg-individual-contradiction">${subject} is disjoint with itself</li>`;
  }
  return `<li class="pg-individual-contradiction">${subject} is both <code>${escapeHtml(first)}</code> and <code>${escapeHtml(second)}</code></li>`;
}

/** One derived equality line: the two individuals, the rule that merged them and its source. */
function inferredEqualityItem(entry: ReasoningInferredEquality): string {
  const [first, second] = entry.individuals;
  return (
    `<li class="pg-inferred-equality"><code>${escapeHtml(first)}</code> and ` +
    `<code>${escapeHtml(second)}</code> are the same by <code>${escapeHtml(entry.rule)}</code> ` +
    `on <code>${escapeHtml(entry.via)}</code></li>`
  );
}

/** One property violation line: an asymmetric, irreflexive or negatively denied assertion. */
function propertyViolationItem(entry: ReasoningPropertyViolation): string {
  const [first, second] = entry.individuals;
  const pair = `<code>${escapeHtml(first)}</code> and <code>${escapeHtml(second)}</code>`;
  if (entry.rule === 'prp-npa1') {
    return `<li class="pg-property-violation">${pair} are related by <code>${escapeHtml(entry.property)}</code>, which a negative property assertion denies</li>`;
  }
  if (entry.rule === 'prp-irp') {
    return `<li class="pg-property-violation">${pair} are related by <code>${escapeHtml(entry.property)}</code>, which is irreflexive</li>`;
  }
  return `<li class="pg-property-violation">${pair} are related by <code>${escapeHtml(entry.property)}</code> in both directions, which is asymmetric</li>`;
}

/** One cardinality clash line: a member of a zero-cardinality restriction has a refused value. */
function cardinalityClashItem(entry: ReasoningCardinalityClash): string {
  const subject = `<code>${escapeHtml(entry.individual)}</code>`;
  const restriction = `<code>${escapeHtml(entry.restriction)}</code>`;
  const property = `<code>${escapeHtml(entry.property)}</code>`;
  const value = `<code>${escapeHtml(entry.value)}</code>`;
  if (entry.rule === 'cls-maxqc1') {
    return `<li class="pg-cardinality-clash">${subject} belongs to ${restriction}, which allows no ${property} value in its filler class, yet has ${value}</li>`;
  }
  return `<li class="pg-cardinality-clash">${subject} belongs to ${restriction}, which allows no ${property} value, yet has ${value}</li>`;
}

/** One stated negative assertion line: the denied assertion over its source and target. */
function negativeAssertionItem(entry: ReasoningNegativeAssertion): string {
  return (
    `<li class="pg-negative-assertion"><code>${escapeHtml(entry.source)}</code> ` +
    `<code>${escapeHtml(entry.property)}</code> <code>${escapeHtml(entry.target)}</code> is denied</li>`
  );
}

/** One literal violation line: a source holds a literal a negative literal assertion denies. */
function literalViolationItem(entry: ReasoningLiteralViolation): string {
  return (
    `<li class="pg-literal-violation"><code>${escapeHtml(entry.source)}</code> is related to ` +
    `<code>${escapeHtml(entry.literal)}</code> by <code>${escapeHtml(entry.property)}</code>, ` +
    'which a negative literal assertion denies</li>'
  );
}

/** One stated negative literal assertion line: the denied literal over its source and property. */
function negativeLiteralAssertionItem(entry: ReasoningNegativeLiteralAssertion): string {
  return (
    `<li class="pg-negative-literal-assertion"><code>${escapeHtml(entry.source)}</code> ` +
    `<code>${escapeHtml(entry.property)}</code> <code>${escapeHtml(entry.literal)}</code> is denied</li>`
  );
}

/** One disjoint-property clash line: one assertion carries two disjoint properties. */
function propertyClashItem(entry: ReasoningPropertyClash): string {
  const [first, second] = entry.properties;
  const [subject, object] = entry.individuals;
  const pair = `<code>${escapeHtml(subject)}</code> and <code>${escapeHtml(object)}</code>`;
  if (first === second) {
    return `<li class="pg-property-clash">${pair} are related by <code>${escapeHtml(first)}</code>, which is disjoint with itself</li>`;
  }
  return `<li class="pg-property-clash">${pair} are related by both <code>${escapeHtml(first)}</code> and <code>${escapeHtml(second)}</code>, which are disjoint properties</li>`;
}

function contradictionItem(entry: ReasoningContradiction): string {
  const subject = `<code>${escapeHtml(entry.class)}</code>`;
  const [first, second] = entry.disjoint;
  if (first === second) {
    return `<li class="pg-contradiction">${subject} is disjoint with itself</li>`;
  }
  return `<li class="pg-contradiction">${subject} is both <code>${escapeHtml(first)}</code> and <code>${escapeHtml(second)}</code></li>`;
}

export function renderReasoningPage(
  reasoning: OntologyReasoning,
  source?: OntologySourceSummary,
): string {
  const view = renderComponent(reasoningComponent(reasoning));
  if (!view.ok) {
    throw new Error(
      `portal refused the reasoning view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  let sourceHtml = '';
  if (source !== undefined) {
    const sourceView = renderComponent(ontologySourceComponent(source));
    if (!sourceView.ok) {
      throw new Error(
        `portal refused the ontology source view: ${sourceView.refusals
          .map((refusal) => refusal.path)
          .join(', ')}`,
      );
    }
    sourceHtml = `<section class="pg-source">${sourceView.html}</section>`;
  }
  const contradictions =
    reasoning.contradictions.length === 0
      ? ''
      : `<ul class="pg-contradictions">${reasoning.contradictions.map(contradictionItem).join('')}</ul>`;
  const individualContradictions =
    reasoning.individualContradictions.length === 0
      ? ''
      : `<ul class="pg-individual-contradictions">${reasoning.individualContradictions
          .map(individualContradictionItem)
          .join('')}</ul>`;
  const equalityClashes =
    reasoning.equalityClashes.length === 0
      ? ''
      : `<ul class="pg-equality-clashes">${reasoning.equalityClashes
          .map(equalityClashItem)
          .join('')}</ul>`;
  const inferredEqualities =
    reasoning.inferredEqualities.length === 0
      ? ''
      : `<ul class="pg-inferred-equalities">${reasoning.inferredEqualities
          .map(inferredEqualityItem)
          .join('')}</ul>`;
  const propertyClashes =
    reasoning.propertyClashes.length === 0
      ? ''
      : `<ul class="pg-property-clashes">${reasoning.propertyClashes
          .map(propertyClashItem)
          .join('')}</ul>`;
  const propertyViolations =
    reasoning.propertyViolations.length === 0
      ? ''
      : `<ul class="pg-property-violations">${reasoning.propertyViolations
          .map(propertyViolationItem)
          .join('')}</ul>`;
  const literalViolations =
    reasoning.literalViolations.length === 0
      ? ''
      : `<ul class="pg-literal-violations">${reasoning.literalViolations
          .map(literalViolationItem)
          .join('')}</ul>`;
  const cardinalityClashes =
    reasoning.cardinalityClashes.length === 0
      ? ''
      : `<ul class="pg-cardinality-clashes">${reasoning.cardinalityClashes
          .map(cardinalityClashItem)
          .join('')}</ul>`;
  const negativeAssertions =
    reasoning.negativeAssertions.length === 0
      ? ''
      : `<ul class="pg-negative-assertions">${reasoning.negativeAssertions
          .map(negativeAssertionItem)
          .join('')}</ul>`;
  const negativeLiteralAssertions =
    reasoning.negativeLiteralAssertions.length === 0
      ? ''
      : `<ul class="pg-negative-literal-assertions">${reasoning.negativeLiteralAssertions
          .map(negativeLiteralAssertionItem)
          .join('')}</ul>`;
  const cyclic =
    reasoning.cyclic.length === 0
      ? ''
      : `<p class="pg-warning">Subclass cycle: ${reasoning.cyclic.map((id) => escapeHtml(id)).join(', ')}</p>`;
  const undeclared =
    reasoning.undeclared.length === 0
      ? ''
      : `<p class="pg-warning">Undeclared references: ${reasoning.undeclared.map((id) => escapeHtml(id)).join(', ')}</p>`;
  const items = reasoning.classes
    .map((entry) => {
      const ancestors =
        entry.ancestors.length === 0
          ? ''
          : ` <span class="pg-ancestors">${entry.ancestors.map((id) => escapeHtml(id)).join(' → ')}</span>`;
      const equivalents =
        entry.equivalents.length === 0
          ? ''
          : ` <span class="pg-equivalents">≡ ${entry.equivalents.map((id) => escapeHtml(id)).join(', ')}</span>`;
      const inherited =
        entry.inherited.length === 0
          ? ''
          : ` <span class="pg-inherited">${entry.inherited.map((id) => escapeHtml(id)).join(', ')}</span>`;
      const definitions =
        (entry.definitions ?? []).length === 0
          ? ''
          : ` <span class="pg-definition">${(entry.definitions ?? []).map((text) => escapeHtml(text)).join(', ')}</span>`;
      const hasKeyIds = entry.hasKey ?? [];
      const hasKey =
        hasKeyIds.length === 0
          ? ''
          : ` <span class="pg-has-key">key ${hasKeyIds.map((id) => escapeHtml(id)).join(', ')}</span>`;
      return `<li class="pg-class"><code>${escapeHtml(entry.id)}</code>${ancestors}${equivalents}${inherited}${definitions}${hasKey}</li>`;
    })
    .join('');
  const classes =
    reasoning.classes.length === 0
      ? '<p class="pg-empty">No classes declared.</p>'
      : `<ul class="pg-classes">${items}</ul>`;
  const individuals =
    reasoning.individuals.length === 0
      ? ''
      : `<ul class="pg-individuals">${reasoning.individuals.map(individualItem).join('')}</ul>`;
  const properties =
    reasoning.properties.length === 0
      ? ''
      : `<ul class="pg-properties">${reasoning.properties
          .map((property) => {
            const supers =
              property.superProperties.length === 0
                ? ''
                : ` <span class="pg-super-properties">⊑ ${property.superProperties.map((id) => escapeHtml(id)).join(', ')}</span>`;
            const chain =
              property.chain === undefined
                ? ''
                : ` <span class="pg-chain">∘ ${property.chain.map((id) => escapeHtml(id)).join(' ')}</span>`;
            const functional =
              property.functional === true ? ' <span class="pg-functional">functional</span>' : '';
            const inverseFunctional =
              property.inverseFunctional === true
                ? ' <span class="pg-inverse-functional">inverse functional</span>'
                : '';
            const symmetric =
              property.symmetric === true ? ' <span class="pg-symmetric">symmetric</span>' : '';
            const transitive =
              property.transitive === true ? ' <span class="pg-transitive">transitive</span>' : '';
            const asymmetric =
              property.asymmetric === true ? ' <span class="pg-asymmetric">asymmetric</span>' : '';
            const irreflexive =
              property.irreflexive === true
                ? ' <span class="pg-irreflexive">irreflexive</span>'
                : '';
            const inverseOf = property.inverseOf;
            const inverseOfSpan =
              inverseOf === undefined
                ? ''
                : ` <span class="pg-inverse-of">inverse ${inverseOf.map((id) => escapeHtml(id)).join(', ')}</span>`;
            const disjointWith = property.disjointWith;
            const disjointWithSpan =
              disjointWith === undefined
                ? ''
                : ` <span class="pg-disjoint-with">disjoint ${disjointWith.map((id) => escapeHtml(id)).join(', ')}</span>`;
            const equivalentProperty = property.equivalentProperty;
            const equivalentPropertySpan =
              equivalentProperty === undefined
                ? ''
                : ` <span class="pg-equivalent-property">equivalent ${equivalentProperty.map((id) => escapeHtml(id)).join(', ')}</span>`;
            return (
              `<li class="pg-property"><code>${escapeHtml(property.id)}</code> ` +
              `<span class="pg-kind">${escapeHtml(property.kind)}</span> ` +
              `<span class="pg-domain">${escapeHtml(property.domain)}</span> → ` +
              `<span class="pg-range">${escapeHtml(property.range)}</span>${supers}${chain}${functional}${inverseFunctional}${symmetric}${transitive}${asymmetric}${irreflexive}${inverseOfSpan}${disjointWithSpan}${equivalentPropertySpan}</li>`
            );
          })
          .join('')}</ul>`;
  const diagram = reasoningDiagramOf(reasoning);
  const figure = diagram === undefined ? '' : figureOf(diagram);
  const body = `<main class="pg-portal"><h1>Ontology reasoning</h1>${sourceHtml}${view.html}${figure}${contradictions}${individualContradictions}${equalityClashes}${propertyClashes}${propertyViolations}${literalViolations}${cardinalityClashes}${negativeAssertions}${negativeLiteralAssertions}${cyclic}${undeclared}${classes}${individuals}${inferredEqualities}${properties}</main>`;
  return documentOf('Cortex playground — ontology reasoning', body);
}

function optionalSpan(className: string, value: string | undefined): string {
  return value === undefined ? '' : ` <span class="${className}">${escapeHtml(value)}</span>`;
}

function relationSpan(name: string, values: readonly string[]): string {
  if (values.length === 0) return '';
  return ` <span class="pg-relation"><span class="pg-relation-name">${name}</span> ${values.map((value) => escapeHtml(value)).join(', ')}</span>`;
}

function schemeItem(scheme: VocabularyScheme): string {
  const topConcepts =
    scheme.topConcepts.length === 0
      ? ''
      : ` <span class="pg-top-concepts">top: ${scheme.topConcepts.map((iri) => escapeHtml(iri)).join(', ')}</span>`;
  return (
    `<li class="pg-scheme"><code>${escapeHtml(scheme.iri)}</code>` +
    optionalSpan('pg-title', scheme.title) +
    optionalSpan('pg-definition', scheme.description) +
    ` <span class="pg-count">${String(scheme.conceptCount)} concept(s)</span>` +
    topConcepts +
    '</li>'
  );
}

function collectionItem(collection: VocabularyCollection): string {
  const members =
    collection.members.length === 0
      ? ''
      : ` <span class="pg-member">${collection.members.map((iri) => escapeHtml(iri)).join(', ')}</span>`;
  const ordered = collection.ordered ? ' <span class="pg-ordered">ordered</span>' : '';
  return (
    `<li class="pg-collection"><code>${escapeHtml(collection.iri)}</code>` +
    optionalSpan('pg-pref-label', collection.prefLabel) +
    members +
    ordered +
    '</li>'
  );
}

function conceptItem(concept: VocabularyConcept): string {
  const matches = [
    relationSpan('exactMatch', concept.exactMatch),
    relationSpan('closeMatch', concept.closeMatch),
    relationSpan('broadMatch', concept.broadMatch),
    relationSpan('narrowMatch', concept.narrowMatch),
    relationSpan('relatedMatch', concept.relatedMatch),
  ].join('');
  const deprecated = concept.deprecated ? ' <span class="pg-warning">deprecated</span>' : '';
  return (
    `<li class="pg-concept"><code>${escapeHtml(concept.iri)}</code>` +
    optionalSpan('pg-pref-label', concept.prefLabel) +
    optionalSpan('pg-alt-label', concept.altLabel) +
    optionalSpan('pg-hidden-label', concept.hiddenLabel) +
    optionalSpan('pg-definition', concept.definition) +
    optionalSpan('pg-scope-note', concept.scopeNote) +
    optionalSpan('pg-notation', concept.notation) +
    relationSpan('broader', concept.broader) +
    relationSpan('narrower', concept.narrower) +
    relationSpan('related', concept.related) +
    matches +
    relationSpan('inScheme', concept.inScheme) +
    relationSpan('topConceptOf', concept.topConceptOf) +
    relationSpan('memberOf', concept.memberOf) +
    deprecated +
    '</li>'
  );
}

/**
 * Render one SKOS vocabulary reading to HTML: the summary panel, then the schemes, collections
 * and concepts with their labels and relations. Every IRI and label is escaped as text; only
 * counts go through the component tree.
 */
export function renderVocabularyPage(reading: VocabularyReading): string {
  const view = renderComponent(vocabularyComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the vocabulary view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else if (reading.schemes.length + reading.collections.length + reading.concepts.length === 0) {
    content =
      '<p class="pg-empty">No SKOS scheme, collection or concept was found.</p>' +
      refusalList(reading.refusals);
  } else {
    const schemes =
      reading.schemes.length === 0
        ? ''
        : `<ul class="pg-schemes">${reading.schemes.map(schemeItem).join('')}</ul>`;
    const collections =
      reading.collections.length === 0
        ? ''
        : `<ul class="pg-collections">${reading.collections.map(collectionItem).join('')}</ul>`;
    const concepts =
      reading.concepts.length === 0
        ? ''
        : `<ul class="pg-concepts">${reading.concepts.map(conceptItem).join('')}</ul>`;
    const tree = vocabularyTreeSvg(reading);
    const diagram = tree === undefined ? '' : figureOf(tree);
    content = diagram + schemes + collections + concepts + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' +
    `<h1>SKOS vocabulary</h1>${file}${view.html}${content}` +
    '</main>';
  return documentOf(`Cortex playground — SKOS vocabulary: ${reading.fileName}`, body);
}

function refusalList(refusals: readonly UploadRefusal[]): string {
  if (refusals.length === 0) return '';
  return `<ul class="pg-refusals">${refusals
    .map(
      (refusal) =>
        `<li class="pg-refusal">${escapeHtml(refusal.reason)}: ${escapeHtml(refusal.detail)}</li>`,
    )
    .join('')}</ul>`;
}

function shapeItem(shape: ShaclShapeView): string {
  const parameters = shape.parameters
    .map(
      (parameter) =>
        ` <span class="pg-param"><span class="pg-param-name">${escapeHtml(parameter.name)}</span>: ` +
        `${parameter.values.map((value) => escapeHtml(value)).join(', ')}</span>`,
    )
    .join('');
  return (
    `<li class="pg-shape"><code>${escapeHtml(shape.id)}</code> ` +
    `<span class="pg-kind">${escapeHtml(shape.kind)}</span>${parameters}</li>`
  );
}

/**
 * Render one SHACL shapes reading to HTML: the summary panel, then every shape with its kind and
 * constraint parameters. Every id, parameter name and value is escaped as text.
 */
export function renderShapesPage(reading: ShapesReading): string {
  const view = renderComponent(shapesComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the shapes view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else if (reading.shapes.length === 0) {
    content = '<p class="pg-empty">No SHACL shape was found.</p>' + refusalList(reading.refusals);
  } else {
    content =
      `<ul class="pg-shapes">${reading.shapes.map(shapeItem).join('')}</ul>` +
      refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>SHACL shapes</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — SHACL shapes: ${reading.fileName}`, body);
}

function okfField(term: string, value: string): string {
  return `<dt>${escapeHtml(term)}</dt><dd>${escapeHtml(value)}</dd>`;
}

function okfCard(concept: OkfConceptView): string {
  const fields: string[] = [];
  if (concept.status !== undefined) fields.push(okfField('status', concept.status));
  if (concept.resource !== undefined) fields.push(okfField('resource', concept.resource));
  if (concept.usageFrom !== undefined || concept.usageTo !== undefined) {
    fields.push(
      okfField(
        'usage window',
        [concept.usageFrom ?? 'open', concept.usageTo ?? 'open'].join(' to '),
      ),
    );
  }
  if (concept.generatedBy !== undefined || concept.generatedAt !== undefined) {
    fields.push(
      okfField(
        'generated',
        [concept.generatedBy, concept.generatedAt]
          .filter((value) => value !== undefined)
          .join(' at '),
      ),
    );
  }
  if (concept.verified.length > 0) {
    fields.push(
      okfField(
        'verified',
        concept.verified.map((event) => `${event.by} at ${event.at}`).join('; '),
      ),
    );
  }
  if (concept.staleAfter !== undefined) fields.push(okfField('stale after', concept.staleAfter));
  if (concept.supersededBy !== undefined) {
    fields.push(okfField('superseded by', concept.supersededBy));
  }
  if (concept.runtime !== undefined) fields.push(okfField('runtime', concept.runtime));
  if (concept.parameters.length > 0) {
    fields.push(okfField('parameters', concept.parameters.join(', ')));
  }
  if (concept.computation !== undefined) fields.push(okfField('computation', concept.computation));
  if (concept.executorResource !== undefined) {
    fields.push(okfField('executor', concept.executorResource));
  }
  if (concept.executorReceipt.length > 0) {
    fields.push(okfField('executor receipt', concept.executorReceipt.join(', ')));
  }
  if (concept.attesterResource !== undefined) {
    fields.push(okfField('attester', concept.attesterResource));
  }
  const description =
    concept.description === undefined
      ? ''
      : `<p class="pg-okf-description">${escapeHtml(concept.description)}</p>`;
  const tags =
    concept.tags.length === 0
      ? ''
      : `<p class="pg-okf-tags">${concept.tags
          .map((tag) => `<span class="pg-tag">${escapeHtml(tag)}</span>`)
          .join(' ')}</p>`;
  const definitionList =
    fields.length === 0 ? '' : `<dl class="pg-okf-fields">${fields.join('')}</dl>`;
  return (
    '<section class="pg-okf-card">' +
    `<h2 class="pg-okf-title">${escapeHtml(concept.title ?? concept.type)}</h2>` +
    `<p class="pg-okf-meta"><code>${escapeHtml(concept.type)}</code> ` +
    `<span class="pg-kind">${escapeHtml(concept.trustTier)}</span></p>` +
    description +
    tags +
    definitionList +
    '</section>'
  );
}

function okfSourceItem(source: OkfSourceView): string {
  const details: string[] = [];
  if (source.id !== undefined) details.push(`id ${source.id}`);
  if (source.title !== undefined) details.push(source.title);
  if (source.author !== undefined) details.push(source.author);
  if (source.usageCount !== undefined) details.push(`usage ${source.usageCount}`);
  if (source.lastModified !== undefined) details.push(`modified ${source.lastModified}`);
  if (source.usageFrom !== undefined || source.usageTo !== undefined) {
    details.push(`window ${source.usageFrom ?? 'open'} to ${source.usageTo ?? 'open'}`);
  }
  const tail =
    details.length === 0
      ? ''
      : ` <span class="pg-okf-source-detail">${details.map((detail) => escapeHtml(detail)).join(' · ')}</span>`;
  return (
    '<li class="pg-okf-source">' +
    `<span class="pg-kind">${escapeHtml(source.index)}</span> ` +
    `<code>${escapeHtml(source.resource)}</code>${tail}</li>`
  );
}

function okfSectionItem(section: OkfSectionView): string {
  const label = section.heading ?? 'preamble';
  const level =
    section.level === undefined ? '' : ` <span class="pg-kind">h${String(section.level)}</span>`;
  const links =
    section.links.length === 0
      ? ''
      : ` <span class="pg-okf-links">${section.links.map((link) => escapeHtml(link)).join(', ')}</span>`;
  return `<li class="pg-okf-section">${escapeHtml(label)}${level}${links}</li>`;
}

/**
 * Render one OKF concept reading to HTML: the summary panel, the concept card, its provenance
 * sources and body sections. Every field value is escaped as text. An upload that decoded to no
 * concept shows the empty state.
 */
export function renderOkfPage(reading: OkfReading): string {
  const view = renderComponent(okfComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the okf view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else if (reading.concept === undefined) {
    content = '<p class="pg-empty">No OKF concept was decoded.</p>' + refusalList(reading.refusals);
  } else {
    const sources =
      reading.sources.length === 0
        ? ''
        : `<h3>Sources</h3><ul class="pg-okf-sources">${reading.sources
            .map(okfSourceItem)
            .join('')}</ul>`;
    const sections =
      reading.sections.length === 0
        ? ''
        : `<h3>Sections</h3><ul class="pg-okf-sections">${reading.sections
            .map(okfSectionItem)
            .join('')}</ul>`;
    content = okfCard(reading.concept) + sources + sections + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>OKF concept</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — OKF concept: ${reading.fileName}`, body);
}

function r2rmlTermText(term: R2rmlTermMap): string {
  const parts = [term.kind, term.value];
  if (term.termType !== undefined) parts.push(`as ${term.termType}`);
  if (term.language !== undefined) parts.push(`language ${term.language}`);
  if (term.datatype !== undefined) parts.push(`datatype ${term.datatype}`);
  if (term.inverseExpression !== undefined) parts.push(`inverse ${term.inverseExpression}`);
  return parts.join(' ');
}

function r2rmlObjectText(binding: R2rmlBinding): string {
  if ('ref' in binding) {
    const joins = binding.joins.map((join) => `${join.child} = ${join.parent}`).join(', ');
    return joins === '' ? `ref ${binding.ref}` : `ref ${binding.ref} on ${joins}`;
  }
  return r2rmlTermText(binding);
}

function r2rmlLogicalText(table: R2rmlLogicalTable): string {
  if (table.kind === 'sqlQuery') {
    const version = table.sqlVersion === undefined ? '' : ` (${table.sqlVersion})`;
    return `sql query ${table.value}${version}`;
  }
  return `table ${table.value}`;
}

function r2rmlPomItem(pom: R2rmlPredicateObjectMap): string {
  const predicates = pom.predicates.map(r2rmlTermText).join(', ');
  const objects = pom.objects.map(r2rmlObjectText).join(', ');
  const graphs =
    pom.graphs.length === 0
      ? ''
      : ` <span class="pg-kind">in ${escapeHtml(pom.graphs.map(r2rmlTermText).join(', '))}</span>`;
  return `<li>${escapeHtml(predicates)} → ${escapeHtml(objects)}${graphs}</li>`;
}

function r2rmlCard(map: R2rmlTriplesMapView): string {
  const fields: string[] = [];
  fields.push(`<dt>logical table</dt><dd>${escapeHtml(r2rmlLogicalText(map.logicalTable))}</dd>`);
  fields.push(`<dt>subject</dt><dd><code>${escapeHtml(r2rmlTermText(map.subject))}</code></dd>`);
  if (map.classes.length > 0) {
    fields.push(
      `<dt>class</dt><dd>${map.classes.map((entry) => escapeHtml(entry)).join(', ')}</dd>`,
    );
  }
  if (map.graphs.length > 0) {
    fields.push(`<dt>graphs</dt><dd>${escapeHtml(map.graphs.map(r2rmlTermText).join(', '))}</dd>`);
  }
  if (map.predicateObjectMaps.length > 0) {
    fields.push(
      `<dt>predicate-object maps</dt><dd><ul class="pg-r2rml-poms">${map.predicateObjectMaps
        .map(r2rmlPomItem)
        .join('')}</ul></dd>`,
    );
  }
  return (
    '<section class="pg-r2rml-card">' +
    `<h2 class="pg-r2rml-title">${escapeHtml(map.id)}</h2>` +
    `<dl class="pg-r2rml-fields">${fields.join('')}</dl>` +
    '</section>'
  );
}

function r2rmlLiftSection(lift: R2rmlLift): string {
  if (!lift.ok) return `<p class="pg-warning">${escapeHtml(lift.reason)}</p>`;
  const triples =
    lift.triples.length === 0
      ? '<p class="pg-empty">No triples were lifted.</p>'
      : `<h3>Triples</h3><ul class="pg-r2rml-triples">${lift.triples
          .map((line) => `<li><code>${escapeHtml(line)}</code></li>`)
          .join('')}</ul>`;
  const skipped =
    lift.skipped.length === 0
      ? ''
      : `<h3>Skipped triple maps</h3><ul class="pg-r2rml-skipped">${lift.skipped
          .map(
            (entry) =>
              `<li><code>${escapeHtml(entry.triplesMap)}</code>: ${escapeHtml(entry.reason)}</li>`,
          )
          .join('')}</ul>`;
  return triples + skipped;
}

/**
 * Render one R2RML mapping reading and an optional lift to HTML: the summary panel, the base IRI,
 * one card per TriplesMap, and the lifted triples or skip reasons. Every field value is escaped as
 * text. A reading without triple maps or a refused upload shows its empty state.
 */
export function renderR2rmlPage(reading: R2rmlReading, lift?: R2rmlLift): string {
  const view = renderComponent(r2rmlComponent(reading, lift));
  if (!view.ok) {
    throw new Error(
      `portal refused the r2rml view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const base =
      reading.base === undefined
        ? ''
        : `<p class="pg-r2rml-meta">base <code>${escapeHtml(reading.base)}</code></p>`;
    const empty =
      reading.triplesMaps.length === 0
        ? '<p class="pg-empty">No R2RML triple map was decoded.</p>'
        : '';
    const cards = reading.triplesMaps.map(r2rmlCard).join('');
    const liftMarkup = lift === undefined ? '' : `<h2>Lift</h2>${r2rmlLiftSection(lift)}`;
    content = base + empty + cards + liftMarkup + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>R2RML mapping</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — R2RML mapping: ${reading.fileName}`, body);
}

const RIF_IRI = 'http://www.w3.org/2007/rif#';
const RIF_LOCAL = `${RIF_IRI}local`;
const RIF_XSD = 'http://www.w3.org/2001/XMLSchema#';
const RIF_PLAIN_LITERAL = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#PlainLiteral';

function rifConstantText(value: string, datatype: string): string {
  if (datatype === `${RIF_IRI}iri`) return `<${value}>`;
  if (datatype === RIF_LOCAL) return `_${value}`;
  if (datatype === `${RIF_XSD}string`) return JSON.stringify(value);
  if (
    datatype === `${RIF_XSD}integer` ||
    datatype === `${RIF_XSD}decimal` ||
    datatype === `${RIF_XSD}double`
  ) {
    return value;
  }
  if (datatype === RIF_PLAIN_LITERAL) {
    const at = value.lastIndexOf('@');
    if (at > 0 && at < value.length - 1) {
      return `${JSON.stringify(value.slice(0, at))}@${value.slice(at + 1)}`;
    }
    return JSON.stringify(value);
  }
  return `${JSON.stringify(value)}^^<${datatype}>`;
}

function rifTermText(term: RifTermView): string {
  if (term.t === 'v') return `?${term.n}`;
  if (term.t === 'c') return rifConstantText(term.v, term.d);
  if (term.t === 'l') return `List(${term.i.map(rifTermText).join(', ')})`;
  return `${rifTermText(term.op)}(${term.a.map(rifTermText).join(', ')})`;
}

function rifQuantifierPrefix(
  quantifier: 'forall' | 'exists',
  variables: readonly string[],
): string {
  return `${quantifier === 'forall' ? 'Forall' : 'Exists'} ${variables.map((name) => `?${name}`).join(' ')}`;
}

function rifFormulaText(formula: RifFormulaView): string {
  if (formula.k === 'atom')
    return `${rifTermText(formula.op)}(${formula.a.map(rifTermText).join(', ')})`;
  if (formula.k === 'ext') {
    return `External(${rifTermText(formula.op)}(${formula.a.map(rifTermText).join(', ')}))`;
  }
  if (formula.k === 'frame') {
    const slots = formula.s
      .map((pair) => `${rifTermText(pair[0])} -> ${rifTermText(pair[1])}`)
      .join(' ');
    return `${rifTermText(formula.o)}[${slots}]`;
  }
  if (formula.k === 'eq') return `${rifTermText(formula.l)} = ${rifTermText(formula.r)}`;
  if (formula.k === 'member') {
    return `${rifTermText(formula.o)} # ${rifTermText(formula.c)}`;
  }
  if (formula.k === 'and' || formula.k === 'or') {
    const name = formula.k === 'and' ? 'And' : 'Or';
    return `${name}(${formula.p.map(rifFormulaText).join(', ')})`;
  }
  if (formula.k === 'implies') {
    return `(${rifFormulaText(formula.h)} :- ${rifFormulaText(formula.b)})`;
  }
  return `${rifQuantifierPrefix(formula.k, formula.v)} (${rifFormulaText(formula.f)})`;
}

function rifSentenceNote(sentence: RifSentenceView): string {
  const parts: string[] = [];
  if (sentence.quantifier !== 'none') parts.push(sentence.quantifier);
  if (sentence.variables.length > 0) {
    parts.push(sentence.variables.map((name) => `?${name}`).join(' '));
  }
  return parts.join(' ');
}

function rifPrefixTable(prefixes: readonly RifPrefixView[]): string {
  if (prefixes.length === 0) return '';
  const rows = prefixes
    .map(
      (prefix) =>
        `<tr><td><code>${escapeHtml(prefix.name)}</code></td>` +
        `<td><code>${escapeHtml(prefix.iri)}</code></td></tr>`,
    )
    .join('');
  return (
    '<h2>Prefixes</h2>' +
    '<table class="pg-rif-prefixes"><thead><tr><th>prefix</th><th>IRI</th></tr></thead>' +
    `<tbody>${rows}</tbody></table>`
  );
}

function rifImportList(imports: readonly RifImportView[]): string {
  if (imports.length === 0) return '';
  const items = imports
    .map((entry) => {
      const profile =
        entry.profile === undefined
          ? ''
          : ` <span class="pg-kind">${escapeHtml(entry.profile)}</span>`;
      return `<li><code>${escapeHtml(entry.location)}</code>${profile}</li>`;
    })
    .join('');
  return `<h2>Imports</h2><ul class="pg-rif-imports">${items}</ul>`;
}

function rifSentenceCard(sentence: RifSentenceView): string {
  const note = rifSentenceNote(sentence);
  const label = note === '' ? '' : ` <span class="pg-kind">${escapeHtml(note)}</span>`;
  if (sentence.element === 'rule') {
    return (
      `<h3>Rule ${escapeHtml(sentence.index)}${label}</h3>` +
      `<dl class="pg-rif-fields"><dt>head</dt><dd><code>${escapeHtml(
        rifFormulaText(sentence.head),
      )}</code></dd>` +
      `<dt>body</dt><dd><code>${escapeHtml(rifFormulaText(sentence.body))}</code></dd></dl>`
    );
  }
  return (
    `<h3>Fact ${escapeHtml(sentence.index)}${label}</h3>` +
    `<dl class="pg-rif-fields"><dt>formula</dt><dd><code>${escapeHtml(
      rifFormulaText(sentence.formula),
    )}</code></dd></dl>`
  );
}

function rifSentenceSection(
  title: string,
  sentences: readonly RifSentenceView[],
  kind: 'rule' | 'fact',
): string {
  const selected = sentences.filter((sentence) => sentence.element === kind);
  if (selected.length === 0) return '';
  return (
    `<h2>${escapeHtml(title)}</h2>` +
    `<div class="pg-rif-sentences">${selected.map(rifSentenceCard).join('')}</div>`
  );
}

/**
 * Render one RIF rule reading to HTML: the summary panel, the prefix table, base IRI and imports,
 * one card per rule (quantifier, variables, head and body) and one card per fact. Every field
 * value is escaped as text. A reading without sentences or a refused upload shows its empty
 * state.
 */
export function renderRifPage(reading: RifReading): string {
  const view = renderComponent(rifComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the rif view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const base =
      reading.base === undefined
        ? ''
        : `<p class="pg-rif-meta">base <code>${escapeHtml(reading.base)}</code></p>`;
    const directives = rifPrefixTable(reading.prefixes) + base + rifImportList(reading.imports);
    const sentences =
      reading.sentences.length === 0
        ? '<p class="pg-empty">No RIF sentence was decoded.</p>'
        : rifSentenceSection('Rules', reading.sentences, 'rule') +
          rifSentenceSection('Facts', reading.sentences, 'fact');
    content = directives + sentences + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>RIF rules</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — RIF rules: ${reading.fileName}`, body);
}

const SWRL_XSD = 'http://www.w3.org/2001/XMLSchema#';
const SWRL_LANGSTRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const SWRL_BARE_LITERALS: ReadonlySet<string> = new Set([
  `${SWRL_XSD}integer`,
  `${SWRL_XSD}decimal`,
  `${SWRL_XSD}double`,
  `${SWRL_XSD}boolean`,
]);

function swrlLiteralText(literal: SwrlLitView): string {
  if (literal.l !== undefined) return `${JSON.stringify(literal.v)}@${literal.l}`;
  if (literal.d === SWRL_LANGSTRING || literal.d === `${SWRL_XSD}string`) {
    return JSON.stringify(literal.v);
  }
  if (SWRL_BARE_LITERALS.has(literal.d)) return literal.v;
  return `${JSON.stringify(literal.v)}^^<${literal.d}>`;
}

function swrlObjectText(object: SwrlObjectView): string {
  if (object.t === 'v') return `?${object.n}`;
  if (object.t === 'i') return `<${object.v}>`;
  return swrlLiteralText(object);
}

function swrlAtomText(atom: SwrlAtomView): string {
  if (atom.a === 'class' || atom.a === 'range') {
    return `<${atom.c}>(${swrlObjectText(atom.x)})`;
  }
  if (atom.a === 'object' || atom.a === 'data') {
    return `<${atom.p}>(${swrlObjectText(atom.x)}, ${swrlObjectText(atom.y)})`;
  }
  if (atom.a === 'same') {
    return `sameAs(${atom.args.map(swrlObjectText).join(', ')})`;
  }
  if (atom.a === 'different') {
    return `differentFrom(${atom.args.map(swrlObjectText).join(', ')})`;
  }
  return `<${atom.b}>(${atom.args.map(swrlObjectText).join(', ')})`;
}

function swrlRuleNote(rule: SwrlRuleView): string {
  const parts: string[] = [];
  if (rule.name !== undefined) parts.push(rule.name);
  if (rule.variables.length > 0) {
    parts.push(rule.variables.map((name) => `?${name}`).join(' '));
  }
  return parts.join(' · ');
}

function swrlRuleCard(rule: SwrlRuleView): string {
  const note = swrlRuleNote(rule);
  const label = note === '' ? '' : ` <span class="pg-kind">${escapeHtml(note)}</span>`;
  const head = rule.head.map(swrlAtomText).join(' ∧ ');
  const body = rule.body.map(swrlAtomText).join(' ∧ ');
  return (
    `<section class="pg-swrl-card"><h3 class="pg-swrl-title">Rule ${escapeHtml(rule.index)}` +
    `${label}</h3>` +
    `<dl class="pg-swrl-fields"><dt>head</dt><dd><code>${escapeHtml(head)}</code></dd>` +
    `<dt>body</dt><dd><code>${escapeHtml(body)}</code></dd></dl></section>`
  );
}

/**
 * Render one SWRL rule reading to HTML: the summary panel, one card per rule (name, variables,
 * head and body atoms as readable rules) and any remaining refusals. Every field value is escaped
 * as text. A reading without rules or a refused upload shows its empty state.
 */
export function renderSwrlPage(reading: SwrlReading): string {
  const view = renderComponent(swrlComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the swrl view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const rules =
      reading.rules.length === 0
        ? '<p class="pg-empty">No SWRL rule was decoded.</p>'
        : `<h2>Rules</h2><div class="pg-swrl-rules">${reading.rules.map(swrlRuleCard).join('')}</div>`;
    content = rules + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>SWRL rules</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — SWRL rules: ${reading.fileName}`, body);
}

function clifTermText(term: ClifTermView): string {
  if (term.t === 'v') return `?${term.n}`;
  if (term.t === 'n') return term.v;
  if (term.t === 's') return JSON.stringify(term.v);
  if (term.t === 'l') return term.v;
  const args = term.a.map(clifTermText).join(' ');
  return args === '' ? `(${clifTermText(term.f)})` : `(${clifTermText(term.f)} ${args})`;
}

function clifBindingText(binding: ClifBindingView): string {
  if (binding.c === undefined) return binding.n;
  return `(${binding.n} ${clifTermText(binding.c)})`;
}

function clifFormulaText(formula: ClifFormulaView): string {
  if (formula.k === 'atom') {
    const args = formula.a.map(clifTermText).join(' ');
    const head = clifTermText(formula.p);
    return args === '' ? `(${head})` : `(${head} ${args})`;
  }
  if (formula.k === 'eq') return `(= ${clifTermText(formula.l)} ${clifTermText(formula.r)})`;
  if (formula.k === 'not') return `(not ${clifFormulaText(formula.f)})`;
  if (formula.k === 'and' || formula.k === 'or') {
    const parts = formula.f.map(clifFormulaText).join(' ');
    return parts === '' ? `(${formula.k})` : `(${formula.k} ${parts})`;
  }
  if (formula.k === 'implies' || formula.k === 'iff') {
    return `(${formula.k} ${clifFormulaText(formula.a)} ${clifFormulaText(formula.b)})`;
  }
  const bindings = formula.v.map(clifBindingText).join(' ');
  return `(${formula.k} (${bindings}) ${clifFormulaText(formula.f)})`;
}

function clifCodeList(values: readonly string[]): string {
  return values.map((value) => `<code>${escapeHtml(value)}</code>`).join(', ');
}

function clifModuleCard(module: {
  readonly name: string;
  readonly imports: readonly string[];
}): string {
  const imports =
    module.imports.length === 0 ? '' : `<dt>imports</dt><dd>${clifCodeList(module.imports)}</dd>`;
  return (
    `<li class="pg-clif-module"><code>${escapeHtml(module.name)}</code>` +
    (imports === '' ? '' : `<dl class="pg-clif-fields">${imports}</dl>`) +
    '</li>'
  );
}

function clifSentenceCard(sentence: ClifSentenceView): string {
  const rows: string[] = [];
  if (sentence.module !== undefined) {
    rows.push(`<dt>module</dt><dd><code>${escapeHtml(sentence.module)}</code></dd>`);
  }
  if (sentence.variables.length > 0) {
    rows.push(
      `<dt>variables</dt><dd>${sentence.variables
        .map((name) => `<code>${escapeHtml(name)}</code>`)
        .join(', ')}</dd>`,
    );
  }
  rows.push(
    `<dt>formula</dt><dd><code>${escapeHtml(clifFormulaText(sentence.formula))}</code></dd>`,
  );
  return (
    `<section class="pg-clif-card"><h3 class="pg-clif-title">Sentence ` +
    `${escapeHtml(String(sentence.ordinal))}</h3>` +
    `<dl class="pg-clif-fields">${rows.join('')}</dl></section>`
  );
}

function clifTextSection(reading: Extract<ClifReading, { ok: true }>): string {
  const fields: string[] = [];
  if (reading.name !== undefined) {
    fields.push(`<dt>name</dt><dd><code>${escapeHtml(reading.name)}</code></dd>`);
  }
  if (reading.imports.length > 0) {
    fields.push(`<dt>imports</dt><dd>${clifCodeList(reading.imports)}</dd>`);
  }
  if (fields.length === 0) return '';
  return `<h2>Text</h2><dl class="pg-clif-fields">${fields.join('')}</dl>`;
}

/**
 * Render one Common Logic reading to HTML: the summary panel, the text name and imports, one row
 * per module with its imports and one card per sentence (module, variables, formula rendered as an
 * S-expression), plus any remaining refusals. Every field value is escaped as text. A reading
 * without sentences or a refused upload shows its empty state.
 */
export function renderClifPage(reading: ClifReading): string {
  const view = renderComponent(clifComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the clif view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const text = clifTextSection(reading);
    const modules =
      reading.modules.length === 0
        ? ''
        : `<h2>Modules</h2><ul class="pg-clif-modules">` +
          `${reading.modules.map(clifModuleCard).join('')}</ul>`;
    const sentences =
      reading.sentences.length === 0
        ? '<p class="pg-empty">No sentence was decoded.</p>'
        : `<h2>Sentences</h2><div class="pg-clif-sentences">` +
          `${reading.sentences.map(clifSentenceCard).join('')}</div>`;
    content = text + modules + sentences + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>Common Logic</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — Common Logic: ${reading.fileName}`, body);
}

function xtmRefText(ref: XtmRefView): string {
  if (ref.k === 'si') return `subject identifier <${ref.v}>`;
  if (ref.k === 'sl') return `subject locator <${ref.v}>`;
  return `<${ref.v}>`;
}

function xtmRefsText(refs: readonly XtmRefView[]): string {
  return refs.map(xtmRefText).join(', ');
}

function xtmCodeList(values: readonly string[]): string {
  return values.map((value) => `<code>${escapeHtml(value)}</code>`).join(', ');
}

function xtmVariantText(variant: XtmVariantView): string {
  return `${JSON.stringify(variant.value)} (${variant.datatype}) [${xtmRefsText(variant.scope)}]`;
}

function xtmNameText(name: XtmNameView): string {
  const notes: string[] = [];
  if (name.types.length > 0) notes.push(`type: ${xtmRefsText(name.types)}`);
  if (name.scope.length > 0) notes.push(`scope: ${xtmRefsText(name.scope)}`);
  const head = JSON.stringify(name.value);
  return notes.length === 0 ? head : `${head} (${notes.join('; ')})`;
}

function xtmOccurrenceText(occurrence: XtmOccurrenceView): string {
  const notes = [`datatype: ${occurrence.datatype}`, `type: ${xtmRefsText(occurrence.types)}`];
  if (occurrence.scope.length > 0) notes.push(`scope: ${xtmRefsText(occurrence.scope)}`);
  return `${JSON.stringify(occurrence.value)} (${notes.join('; ')})`;
}

function xtmTopicCard(topic: XtmTopicView): string {
  const title =
    topic.id === undefined ? '' : ` <span class="pg-kind">id ${escapeHtml(topic.id)}</span>`;
  const rows: string[] = [];
  if (topic.itemIdentities.length > 0) {
    rows.push(`<dt>item identities</dt><dd>${xtmCodeList(topic.itemIdentities)}</dd>`);
  }
  if (topic.subjectIdentifiers.length > 0) {
    rows.push(`<dt>subject identifiers</dt><dd>${xtmCodeList(topic.subjectIdentifiers)}</dd>`);
  }
  if (topic.subjectLocators.length > 0) {
    rows.push(`<dt>subject locators</dt><dd>${xtmCodeList(topic.subjectLocators)}</dd>`);
  }
  if (topic.types.length > 0) {
    rows.push(`<dt>types</dt><dd>${escapeHtml(xtmRefsText(topic.types))}</dd>`);
  }
  if (topic.names.length > 0) {
    const items = topic.names
      .map((name) => {
        const variants =
          name.variants.length === 0
            ? ''
            : '<ul class="pg-xtm-variants">' +
              name.variants
                .map((variant) => `<li>${escapeHtml(xtmVariantText(variant))}</li>`)
                .join('') +
              '</ul>';
        return `<li>${escapeHtml(xtmNameText(name))}${variants}</li>`;
      })
      .join('');
    rows.push(`<dt>names</dt><dd><ul class="pg-xtm-names">${items}</ul></dd>`);
  }
  if (topic.occurrences.length > 0) {
    const items = topic.occurrences
      .map((occurrence) => `<li>${escapeHtml(xtmOccurrenceText(occurrence))}</li>`)
      .join('');
    rows.push(`<dt>occurrences</dt><dd><ul class="pg-xtm-occurrences">${items}</ul></dd>`);
  }
  return (
    `<section class="pg-xtm-card"><h3 class="pg-xtm-title">Topic ${escapeHtml(String(topic.ordinal))}` +
    `${title}</h3><dl class="pg-xtm-fields">${rows.join('')}</dl></section>`
  );
}

function xtmRoleText(role: XtmRoleView): string {
  return `${xtmRefsText(role.types)} → ${xtmRefText(role.player)}`;
}

function xtmAssociationCard(association: XtmAssociationView): string {
  const rows: string[] = [`<dt>types</dt><dd>${escapeHtml(xtmRefsText(association.types))}</dd>`];
  if (association.scope.length > 0) {
    rows.push(`<dt>scope</dt><dd>${escapeHtml(xtmRefsText(association.scope))}</dd>`);
  }
  const roles = association.roles
    .map((role) => `<li>${escapeHtml(xtmRoleText(role))}</li>`)
    .join('');
  rows.push(`<dt>roles</dt><dd><ul class="pg-xtm-roles">${roles}</ul></dd>`);
  return (
    `<section class="pg-xtm-card"><h3 class="pg-xtm-title">Association ${escapeHtml(String(association.ordinal))}` +
    `</h3><dl class="pg-xtm-fields">${rows.join('')}</dl></section>`
  );
}

function xtmDocumentSection(reading: Extract<XtmReading, { ok: true }>): string {
  const fields: string[] = [];
  if (reading.itemIdentities.length > 0) {
    fields.push(`<dt>item identities</dt><dd>${xtmCodeList(reading.itemIdentities)}</dd>`);
  }
  if (reading.mergeMaps.length > 0) {
    fields.push(`<dt>merge maps</dt><dd>${xtmCodeList(reading.mergeMaps)}</dd>`);
  }
  if (fields.length === 0) return '';
  return `<h2>Topic map</h2><dl class="pg-xtm-fields">${fields.join('')}</dl>`;
}

/**
 * Render one XTM reading to HTML: the summary panel, the document item identities and merge maps,
 * one card per topic (identities, types, names with variants, occurrences) and one card per
 * association (types, scope, roles), plus any remaining refusals. Every field value is escaped as
 * text. A reading without topics or associations or a refused upload shows its empty state.
 */
export function renderXtmPage(reading: XtmReading): string {
  const view = renderComponent(xtmComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the xtm view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const topics =
      reading.topics.length === 0
        ? '<p class="pg-empty">No topic was decoded.</p>'
        : `<h2>Topics</h2><div class="pg-xtm-topics">${reading.topics.map(xtmTopicCard).join('')}</div>`;
    const associations =
      reading.associations.length === 0
        ? '<p class="pg-empty">No association was decoded.</p>'
        : `<h2>Associations</h2><div class="pg-xtm-associations">${reading.associations.map(xtmAssociationCard).join('')}</div>`;
    const map = xtmMapSvg(reading);
    const diagram = map === undefined ? '' : figureOf(map);
    content =
      diagram + xtmDocumentSection(reading) + topics + associations + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>XTM topic map</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — XTM topic map: ${reading.fileName}`, body);
}

function biopaxClassesText(entity: BiopaxEntityView): string {
  return entity.classes.map((name) => `<code>${escapeHtml(name)}</code>`).join(', ');
}

function biopaxPropertyRow(property: BiopaxPropertyView): string {
  return `<dt>${escapeHtml(property.term)}</dt><dd>${escapeHtml(property.value)}</dd>`;
}

function biopaxEntityCard(entity: BiopaxEntityView): string {
  const rows = [
    `<dt>IRI</dt><dd><code>${escapeHtml(entity.iri)}</code></dd>`,
    `<dt>classes</dt><dd>${biopaxClassesText(entity)}</dd>`,
    `<dt>level</dt><dd>${escapeHtml(String(entity.level))}</dd>`,
    ...entity.properties.map(biopaxPropertyRow),
  ];
  return (
    `<section class="pg-biopax-card"><h3 class="pg-biopax-title">` +
    `Entity ${escapeHtml(String(entity.ordinal))} ` +
    `<span class="pg-kind">level ${escapeHtml(String(entity.level))}</span></h3>` +
    `<dl class="pg-biopax-fields">${rows.join('')}</dl></section>`
  );
}

/**
 * Render one BioPAX reading to HTML: the summary panel, one card per entity (IRI, classes, level
 * and every property label), plus any remaining refusals. Every field value is escaped as text. A
 * reading without entities or a refused upload shows its empty state.
 */
export function renderBiopaxPage(reading: BiopaxReading): string {
  const view = renderComponent(biopaxComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the biopax view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const entities =
      reading.entities.length === 0
        ? '<p class="pg-empty">No BioPAX entity was decoded.</p>'
        : `<h2>Entities</h2><div class="pg-biopax-entities">` +
          `${reading.entities.map(biopaxEntityCard).join('')}</div>`;
    content = entities + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>BioPAX pathway</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — BioPAX pathway: ${reading.fileName}`, body);
}

function rulemlTermText(term: RulemlTermView): string {
  if (term.t === 'v') return term.ty === undefined ? `?${term.n}` : `?${term.n}:${term.ty}`;
  if (term.t === 'i') return term.v;
  if (term.t === 'd') {
    const literal = JSON.stringify(term.v);
    return term.d === undefined ? literal : `${literal}^^${term.d}`;
  }
  if (term.t === 'k') return `~${term.v}`;
  if (term.t === 'r') return `(${term.k} ${rulemlTermText(term.x)})`;
  const parts = [
    ...term.a.map(rulemlTermText),
    ...(term.s ?? []).map((slot) => rulemlSlotText(slot)),
  ];
  return parts.length === 0 ? `(${term.f})` : `(${term.f} ${parts.join(' ')})`;
}

function rulemlSlotText(slot: RulemlSlotView): string {
  return `[${rulemlTermText(slot.r)} ${rulemlTermText(slot.v)}]`;
}

function rulemlBindingText(binding: RulemlBindingView): string {
  return binding.ty === undefined ? binding.n : `${binding.n}:${binding.ty}`;
}

function rulemlFormulaText(formula: RulemlFormulaView): string {
  if (formula.k === 'atom') {
    const head =
      formula.rel !== '' ? formula.rel : formula.iri !== undefined ? `<${formula.iri}>` : '';
    const parts = [
      ...formula.a.map(rulemlTermText),
      ...(formula.s ?? []).map((slot) => rulemlSlotText(slot)),
    ];
    if (head === '') return `(${parts.join(' ')})`;
    return parts.length === 0 ? `(${head})` : `(${head} ${parts.join(' ')})`;
  }
  if (formula.k === 'and' || formula.k === 'or' || formula.k === 'equivalent') {
    const parts = formula.a.map(rulemlFormulaText);
    return parts.length === 0 ? `(${formula.k})` : `(${formula.k} ${parts.join(' ')})`;
  }
  if (formula.k === 'implies') {
    return `(implies ${rulemlFormulaText(formula.if)} ${rulemlFormulaText(formula.then)})`;
  }
  if (formula.k === 'forall' || formula.k === 'exists') {
    const bindings = formula.v.map(rulemlBindingText).join(' ');
    return `(${formula.k} (${bindings}) ${rulemlFormulaText(formula.f)})`;
  }
  if (formula.k === 'neg' || formula.k === 'naf') {
    return `(${formula.k} ${rulemlFormulaText(formula.f)})`;
  }
  const equal = formula as Extract<RulemlFormulaView, { k: 'equal' }>;
  return `(= ${rulemlTermText(equal.l)} ${rulemlTermText(equal.r)})`;
}

function rulemlCodeList(values: readonly string[]): string {
  return values.map((value) => `<code>${escapeHtml(value)}</code>`).join(', ');
}

function rulemlFormulaCard(record: RulemlFormulaRecordView): string {
  const rows: string[] = [];
  if (record.name !== undefined) {
    rows.push(`<dt>name</dt><dd><code>${escapeHtml(record.name)}</code></dd>`);
  }
  if (record.mapClosure !== undefined) {
    rows.push(`<dt>mapClosure</dt><dd><code>${escapeHtml(record.mapClosure)}</code></dd>`);
  }
  if (record.actIndex !== undefined) {
    rows.push(`<dt>act</dt><dd><code>${escapeHtml(record.actIndex)}</code></dd>`);
  }
  if (record.variables.length > 0) {
    rows.push(`<dt>variables</dt><dd>${rulemlCodeList(record.variables)}</dd>`);
  }
  rows.push(
    `<dt>formula</dt><dd><code>${escapeHtml(rulemlFormulaText(record.formula))}</code></dd>`,
  );
  return (
    `<section class="pg-ruleml-card"><h3 class="pg-ruleml-title">Formula ` +
    `${escapeHtml(String(record.ordinal))} <span class="pg-kind">` +
    `${escapeHtml(record.formula.k)} · ${escapeHtml(record.performative)}</span></h3>` +
    `<dl class="pg-ruleml-fields">${rows.join('')}</dl></section>`
  );
}

/**
 * Render one RuleML reading to HTML: the summary panel, one card per top-level formula with its
 * kind, performative, variables, optional name and context, and its canonical formula rendered as
 * an S-expression, plus any remaining refusals. Every field value is escaped as text. A reading
 * without formulas or a refused upload shows its empty state.
 */
export function renderRulemlPage(reading: RulemlReading): string {
  const view = renderComponent(rulemlComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the ruleml view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const formulas =
      reading.formulas.length === 0
        ? '<p class="pg-empty">No RuleML formula was decoded.</p>'
        : `<h2>Formulas</h2><div class="pg-ruleml-formulas">` +
          `${reading.formulas.map(rulemlFormulaCard).join('')}</div>`;
    content = formulas + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>RuleML rules</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — RuleML rules: ${reading.fileName}`, body);
}

function wikitextSectionCard(section: WikitextSectionView): string {
  if (section.kind === 'preamble') {
    return (
      '<section class="pg-wikitext-card"><h3 class="pg-wikitext-title">Preamble</h3>' +
      '<dl class="pg-wikitext-fields"><dt>ordinal</dt><dd><code>0</code></dd></dl></section>'
    );
  }
  return (
    '<section class="pg-wikitext-card"><h3 class="pg-wikitext-title">Section ' +
    `${escapeHtml(String(section.ordinal))} <span class="pg-kind">level ` +
    `${escapeHtml(String(section.level))}</span></h3>` +
    `<dl class="pg-wikitext-fields"><dt>heading</dt><dd><code>${escapeHtml(section.heading)}` +
    '</code></dd></dl></section>'
  );
}

function wikitextLinkRow(link: WikitextLinkView): string {
  const parts = [
    '<li>',
    `<span class="pg-wikitext-meta">#${escapeHtml(String(link.ordinal))} ` +
      `${escapeHtml(link.kind)}</span> `,
    `<code>${escapeHtml(link.target)}</code>`,
  ];
  if (link.label !== undefined) parts.push(` label <code>${escapeHtml(link.label)}</code>`);
  if (link.fragment !== undefined) {
    parts.push(` fragment <code>${escapeHtml(link.fragment)}</code>`);
  }
  parts.push('</li>');
  return parts.join('');
}

function wikitextArgumentRow(argument: WikitextArgumentView): string {
  return argument.key === undefined
    ? `<li><code>${escapeHtml(argument.value)}</code></li>`
    : `<li><code>${escapeHtml(argument.key)}</code> = <code>${escapeHtml(argument.value)}</code></li>`;
}

function wikitextTemplateCard(template: WikitextTemplateView): string {
  const args =
    template.arguments.length === 0
      ? '<p class="pg-empty">No arguments.</p>'
      : `<ul class="pg-wikitext-arguments">${template.arguments.map(wikitextArgumentRow).join('')}</ul>`;
  return (
    `<section class="pg-wikitext-card"><h3 class="pg-wikitext-title">Template ` +
    `${escapeHtml(String(template.ordinal))} <span class="pg-kind">` +
    `${escapeHtml(template.name)}</span></h3>${args}</section>`
  );
}

function wikitextTableRow(table: WikitextTableView): string {
  const caption =
    table.caption === undefined ? '' : ` caption <code>${escapeHtml(table.caption)}</code>`;
  return (
    `<li>#${escapeHtml(String(table.ordinal))} <span class="pg-wikitext-meta">` +
    `${escapeHtml(String(table.rows))} rows · ${escapeHtml(String(table.cells))} cells</span>` +
    `${caption}</li>`
  );
}

/**
 * Render one wikitext reading to HTML: the summary panel, one card per section, a list of links,
 * one card per template with its arguments, a list of tables and any remaining refusals. Every
 * field value is escaped as text. A reading without sections or a refused upload shows its empty
 * state.
 */
export function renderWikitextPage(reading: WikitextReading): string {
  const view = renderComponent(wikitextComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the wikitext view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const sections =
      reading.sections.length === 0
        ? '<p class="pg-empty">No Wikitext section was decoded.</p>'
        : '<h2>Sections</h2><div class="pg-wikitext-sections">' +
          `${reading.sections.map(wikitextSectionCard).join('')}</div>`;
    const links =
      reading.links.length === 0
        ? ''
        : '<h2>Links</h2><ul class="pg-wikitext-links">' +
          `${reading.links.map(wikitextLinkRow).join('')}</ul>`;
    const templates =
      reading.templates.length === 0
        ? ''
        : '<h2>Templates</h2><div class="pg-wikitext-templates">' +
          `${reading.templates.map(wikitextTemplateCard).join('')}</div>`;
    const tables =
      reading.tables.length === 0
        ? ''
        : '<h2>Tables</h2><ul class="pg-wikitext-tables">' +
          `${reading.tables.map(wikitextTableRow).join('')}</ul>`;
    content = sections + links + templates + tables + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>Wikitext page</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — Wikitext page: ${reading.fileName}`, body);
}

function dsnSectionRow(section: DsnSectionView): string {
  return `<li>#${escapeHtml(String(section.ordinal))} <code>${escapeHtml(section.name)}</code></li>`;
}

function dsnParameterCard(parameter: DsnParameterView): string {
  const rows = [
    `<dt>form</dt><dd><code>${escapeHtml(parameter.form)}</code></dd>`,
    `<dt>key</dt><dd><code>${escapeHtml(parameter.key)}</code></dd>`,
    `<dt>category</dt><dd><code>${escapeHtml(parameter.category)}</code></dd>`,
  ];
  if (parameter.secret) {
    rows.push('<dt>value</dt><dd><code>present</code> (withheld)</dd>');
  } else {
    rows.push(`<dt>value</dt><dd><code>${escapeHtml(parameter.value as string)}</code></dd>`);
  }
  if (parameter.section !== undefined) {
    rows.push(`<dt>section</dt><dd><code>${escapeHtml(parameter.section)}</code></dd>`);
  }
  return (
    '<section class="pg-dsn-card"><h3 class="pg-dsn-title">' +
    `Parameter ${escapeHtml(String(parameter.ordinal))} <span class="pg-kind">` +
    `${escapeHtml(parameter.category)}</span></h3>` +
    `<dl class="pg-dsn-fields">${rows.join('')}</dl></section>`
  );
}

/**
 * Render one DSN reading to HTML: the summary panel, the section names, one card per parameter
 * with its form, key, category and value (a credential shows `present (withheld)` and never its
 * text) and any remaining refusals. Every field value is escaped as text.
 */
export function renderDsnPage(reading: DsnReading): string {
  const view = renderComponent(dsnComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the dsn view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else {
    const sections =
      reading.sections.length === 0
        ? ''
        : '<h2>Sections</h2><ul class="pg-dsn-sections">' +
          `${reading.sections.map(dsnSectionRow).join('')}</ul>`;
    const parameters =
      reading.parameters.length === 0
        ? '<p class="pg-empty">No DSN parameter was decoded.</p>'
        : '<h2>Parameters</h2><div class="pg-dsn-parameters">' +
          `${reading.parameters.map(dsnParameterCard).join('')}</div>`;
    content = sections + parameters + refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>DSN descriptor</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — DSN descriptor: ${reading.fileName}`, body);
}

function validationResultItem(result: ValidationResultView): string {
  return (
    `<li class="pg-result"><div class="pg-result-meta">` +
    `<span class="pg-result-severity">${escapeHtml(result.severity)}</span> ` +
    `<span class="pg-result-component">${escapeHtml(result.component)}</span></div>` +
    `<div class="pg-result-focus">focus <code>${escapeHtml(result.focus)}</code></div>` +
    (result.path === undefined
      ? ''
      : `<div class="pg-result-path">path <code>${escapeHtml(result.path)}</code></div>`) +
    (result.value === undefined
      ? ''
      : `<div class="pg-result-value">value <code>${escapeHtml(result.value)}</code></div>`) +
    `<div class="pg-result-shape">shape <code>${escapeHtml(result.sourceShape)}</code></div>` +
    (result.message === undefined
      ? ''
      : `<div class="pg-result-message">${escapeHtml(result.message)}</div>`) +
    (result.annotations ?? [])
      .map(
        (annotation) =>
          `<div class="pg-result-annotation">annotation <code>${escapeHtml(annotation.property)}</code> ` +
          `<code>${escapeHtml(annotation.value)}</code></div>`,
      )
      .join('') +
    '</li>'
  );
}

function focusCensusItem(row: ShapeFocusView): string {
  return (
    `<li class="pg-census-row"><code>${escapeHtml(row.shape)}</code> ` +
    `<span class="pg-census-count">${String(row.focus)} focus node(s)</span></li>`
  );
}

/**
 * Render one SHACL validation reading to HTML: the summary panel, the validation report diagram
 * when the validation ran, every result with its focus node, path, value, constraint component,
 * severity, source shape, message and annotation properties, the focus census per shape, and the
 * shape predicates this build did not read. Every field value is escaped as text; a refused validation prints its
 * refusals instead of a report.
 */
export function renderValidationPage(reading: ValidationReading): string {
  const view = renderComponent(validationComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the validation view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file =
    `<p class="pg-file">shapes: ${escapeHtml(reading.shapesFileName)} · ` +
    `data: ${escapeHtml(reading.dataFileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The validation did not run.</p>' + refusalList(reading.refusals);
  } else {
    const diagram = figureOf(validationReportSvg(reading));
    const results =
      reading.results.length === 0
        ? '<p class="pg-empty">The data graph conforms: no result was reported.</p>'
        : `<h2>Results</h2><ol class="pg-results">${reading.results.map(validationResultItem).join('')}</ol>`;
    const census =
      reading.focusCensus.length === 0
        ? ''
        : `<h2>Focus census</h2><ul class="pg-census">${reading.focusCensus.map(focusCensusItem).join('')}</ul>`;
    const ignored =
      reading.ignored.length === 0
        ? ''
        : '<h2>Unread shape predicates</h2><ul class="pg-ignored">' +
          `${reading.ignored.map((predicate) => `<li class="pg-ignored-row"><code>${escapeHtml(predicate)}</code></li>`).join('')}</ul>`;
    const failures =
      reading.failures === undefined || reading.failures.length === 0
        ? ''
        : '<h2>Failed checks</h2><ul class="pg-failures">' +
          `${reading.failures.map((failure) => `<li class="pg-failure-row"><code>${escapeHtml(failure)}</code></li>`).join('')}</ul>`;
    content = diagram + failures + results + census + ignored;
  }
  const body =
    '<main class="pg-portal">' +
    `<h1>SHACL validation report</h1>${file}${view.html}${content}` +
    '</main>';
  return documentOf(
    `Cortex playground — SHACL validation report: ${reading.shapesFileName} against ${reading.dataFileName}`,
    body,
  );
}

function inferenceRuleItem(rule: InferenceRuleView): string {
  const schedule = `layer ${String(rule.layer)} · order ${String(rule.order)}${
    rule.once ? ' · run once' : ''
  }`;
  const codes = (values: readonly string[]): string =>
    values.map((value) => `<code>${escapeHtml(value)}</code>`).join(', ');
  const conditions =
    rule.conditions.length === 0
      ? ''
      : ` <span class="pg-rule-conditions">conditions: ${codes(rule.conditions)}</span>`;
  const expected =
    rule.expectedPredicates.length === 0
      ? ''
      : ` <span class="pg-rule-expected">expected: ${codes(rule.expectedPredicates)}</span>`;
  const problem =
    rule.problem === undefined
      ? ''
      : ` <span class="pg-warning">${escapeHtml(rule.problem)}</span>`;
  return (
    `<li class="pg-rule"><code>${escapeHtml(rule.id)}</code> ` +
    `<span class="pg-rule-kind">${escapeHtml(rule.kind)}</span> ` +
    `<span class="pg-rule-schedule">${escapeHtml(schedule)}</span>${conditions}${expected}${problem}</li>`
  );
}

function inferenceApplicationItem(application: InferenceApplicationView): string {
  const position = `layer ${String(application.layer)} · order ${String(application.order)} · ${
    application.pass === null ? 'run once' : `pass ${String(application.pass)}`
  }`;
  const focus = application.focus === undefined ? 'global' : `focus ${application.focus}`;
  const added =
    application.added.length === 0
      ? '<span class="pg-application-added">no new triple</span>'
      : `<span class="pg-application-added">${application.added
          .map((triple) => `<code>${escapeHtml(triple)}</code>`)
          .join(', ')}</span>`;
  return (
    `<li class="pg-application"><code>${escapeHtml(application.rule)}</code> ` +
    `<span class="pg-application-position">${escapeHtml(position)}</span> ` +
    `<span class="pg-application-focus">${escapeHtml(focus)}</span> ${added}</li>`
  );
}

function tripleItems(triples: readonly string[]): string {
  return triples
    .map((triple) => `<li class="pg-triple"><code>${escapeHtml(triple)}</code></li>`)
    .join('');
}

/**
 * Render one SHACL 1.2 inference reading to HTML: the summary panel, the declared rules, the
 * failed checks, the rule applications of the derivation trace, the inferred triples, the derived
 * and temporary triples the layers added and removed, and the unread shape predicates.
 */
export function renderInferencePage(reading: InferenceReading): string {
  const view = renderComponent(inferenceComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the inference view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file =
    `<p class="pg-file">shapes: ${escapeHtml(reading.shapesFileName)} · ` +
    `data: ${escapeHtml(reading.dataFileName)}</p>`;
  const diagram = reading.ok ? figureOf(inferenceDiagramOf(reading)) : '';
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The inference did not run.</p>' + refusalList(reading.refusals);
  } else {
    const rules =
      reading.rules.length === 0
        ? '<p class="pg-empty">The shapes graph declares no inference rule.</p>'
        : `<h2>Rules</h2><ol class="pg-rules">${reading.rules.map(inferenceRuleItem).join('')}</ol>`;
    const failures =
      reading.failures.length === 0
        ? ''
        : '<h2>Failed checks</h2><ul class="pg-failures">' +
          `${reading.failures
            .map((failure) => `<li class="pg-failure-row"><code>${escapeHtml(failure)}</code></li>`)
            .join('')}</ul>`;
    const applications =
      reading.applications.length === 0
        ? '<h2>Rule applications</h2><p class="pg-empty">No rule application ran.</p>'
        : '<h2>Rule applications</h2><ol class="pg-applications">' +
          `${reading.applications.map(inferenceApplicationItem).join('')}</ol>`;
    const inferred =
      reading.inferred.length === 0
        ? '<p class="pg-empty">The rules inferred no triple the data graph did not state.</p>'
        : `<h2>Inferred triples</h2><ol class="pg-triples">${tripleItems(reading.inferred)}</ol>`;
    const derived =
      reading.derived.length === 0
        ? ''
        : '<h2>Derived triples</h2><ol class="pg-triples">' +
          `${tripleItems(reading.derived)}</ol>`;
    const temporary =
      reading.temporary.length === 0
        ? ''
        : '<h2>Temporary triples</h2><ol class="pg-triples">' +
          `${tripleItems(reading.temporary)}</ol>`;
    const ignored =
      reading.ignored.length === 0
        ? ''
        : '<h2>Unread shape predicates</h2><ul class="pg-ignored">' +
          `${reading.ignored.map((predicate) => `<li class="pg-ignored-row"><code>${escapeHtml(predicate)}</code></li>`).join('')}</ul>`;
    content = rules + failures + applications + inferred + derived + temporary + ignored;
  }
  const body =
    '<main class="pg-portal">' +
    `<h1>SHACL 1.2 inference rules</h1>${file}${view.html}${diagram}${content}` +
    '</main>';
  return documentOf(
    `Cortex playground — SHACL 1.2 inference rules: ${reading.shapesFileName} against ${reading.dataFileName}`,
    body,
  );
}

function numberOrDash(value: number | null): string {
  return value === null ? '—' : String(value);
}

function consolidationMemoryItem(memory: ConsolidationMemoryRow): string {
  return (
    `<li class="pg-memory"><code>${escapeHtml(memory.id)}</code> ` +
    `<span class="pg-memory-meta">stability ${escapeHtml(numberOrDash(memory.stabilityBefore))} → ` +
    `${escapeHtml(numberOrDash(memory.stabilityAfter))} · difficulty ` +
    `${escapeHtml(numberOrDash(memory.difficultyBefore))} → ` +
    `${escapeHtml(numberOrDash(memory.difficultyAfter))} · retrievability ` +
    `${escapeHtml(memory.retrievabilityBefore.toFixed(2))} → ` +
    `${escapeHtml(memory.retrievabilityAfter === null ? '—' : memory.retrievabilityAfter.toFixed(2))} · ` +
    `${memory.forgotten ? 'forgotten' : 'retained'}</span></li>`
  );
}

function consolidationEdgeItem(edge: ConsolidationEdgeRow): string {
  return (
    `<li class="pg-edge"><code>${escapeHtml(edge.a)}</code> — <code>${escapeHtml(edge.b)}</code> ` +
    `<span class="pg-edge-meta">weight ${escapeHtml(edge.weight.toFixed(4))}</span></li>`
  );
}

/**
 * Render one memory consolidation reading to HTML: the summary panel, the outcome diagram, the
 * per-memory before/after rows and the co-activated edges. A refused reading lists its refusals
 * instead; every id and value is source text and is escaped.
 */
export function renderConsolidatePage(reading: ConsolidationReading): string {
  const view = renderComponent(consolidationComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the consolidation view: ${view.refusals
        .map((refusal) => refusal.path)
        .join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The snapshot was refused.</p>' + refusalList(reading.refusals);
  } else {
    const diagram = figureOf(consolidationDiagramOf(reading));
    const memories =
      reading.memories.length === 0
        ? '<h2>Memories</h2><p class="pg-empty">The snapshot carries no memory.</p>'
        : `<h2>Memories</h2><ol class="pg-memories">${reading.memories
            .map(consolidationMemoryItem)
            .join('')}</ol>`;
    const edges =
      reading.edges.length === 0
        ? '<h2>Edges</h2><p class="pg-empty">No co-activated pair was declared.</p>'
        : `<h2>Edges</h2><ol class="pg-edges">${reading.edges
            .map(consolidationEdgeItem)
            .join('')}</ol>`;
    content = diagram + memories + edges;
  }
  const body =
    '<main class="pg-portal">' +
    `<h1>Memory consolidation</h1>${file}${view.html}${content}` +
    '</main>';
  return documentOf(`Cortex playground — memory consolidation: ${reading.fileName}`, body);
}

const CONSOLIDATION_DAY_MS = 86_400_000;

function consolidationStepItem(
  step: ConsolidationScheduleStepRow,
  index: number,
  firstNow: number,
  memoryCount: number,
): string {
  const days = ((step.now - firstNow) / CONSOLIDATION_DAY_MS).toFixed(1);
  const meta =
    `<p class="pg-step-meta">step ${String(index + 1)} · +${days}d · ` +
    `retained ${String(step.retained)} of ${String(memoryCount)} · ` +
    `forgotten ${String(step.forgotten)} · accesses ${String(step.accessCount)} ` +
    `(${String(step.skipped)} skipped) · edges removed by decay ${String(step.decayedEdges)}</p>`;
  const memories =
    step.memories.length === 0
      ? ''
      : `<ol class="pg-memories">${step.memories.map(consolidationMemoryItem).join('')}</ol>`;
  const edges =
    step.edges.length === 0
      ? ''
      : `<ol class="pg-edges">${step.edges.map(consolidationEdgeItem).join('')}</ol>`;
  return `<li class="pg-step">${meta}${memories}${edges}</li>`;
}

/**
 * Render one consolidation schedule reading to HTML: the summary panel, the survivor-curve diagram,
 * one block per step (its counts, per-memory rows and co-activated edges) and the survivors. A
 * refused reading lists its refusals instead; every id and value is source text and is escaped.
 */
export function renderConsolidateSchedulePage(reading: ConsolidationScheduleReading): string {
  const view = renderComponent(consolidationScheduleComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the consolidation schedule view: ${view.refusals
        .map((refusal) => refusal.path)
        .join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The schedule was refused.</p>' + refusalList(reading.refusals);
  } else {
    const diagram = figureOf(consolidationScheduleDiagramOf(reading));
    const firstNow = (reading.steps[0] as ConsolidationScheduleStepRow).now;
    const steps =
      '<h2>Steps</h2><ol class="pg-steps">' +
      reading.steps
        .map((step, index) => consolidationStepItem(step, index, firstNow, reading.memoryCount))
        .join('') +
      '</ol>';
    const survivors =
      reading.survivors.length === 0
        ? '<h2>Survivors</h2><p class="pg-empty">No memory survived the schedule.</p>'
        : '<h2>Survivors</h2><ol class="pg-survivors">' +
          `${reading.survivors.map((id) => `<li class="pg-survivor"><code>${escapeHtml(id)}</code></li>`).join('')}</ol>`;
    content = diagram + steps + survivors;
  }
  const body =
    '<main class="pg-portal">' +
    `<h1>Memory consolidation schedule</h1>${file}${view.html}${content}` +
    '</main>';
  return documentOf(`Cortex playground — memory consolidation schedule: ${reading.fileName}`, body);
}

function chunkFieldList(className: string, fields: readonly ChunkField[]): string {
  if (fields.length === 0) return '';
  const entries = fields
    .map(
      (field) =>
        `<span class="pg-field"><code>${escapeHtml(field.key)}</code>=${escapeHtml(field.value)}</span>`,
    )
    .join(' · ');
  return `<p class="${className}">${entries}</p>`;
}

function chunkItem(row: ChunkRow): string {
  return (
    `<li class="pg-chunk"><code>${escapeHtml(row.id)}</code> ` +
    `<span class="pg-kind">${escapeHtml(row.kind)}</span> ` +
    `<span class="pg-span">${String(row.start)}–${String(row.end)}</span>` +
    `<pre class="pg-chunk-text">${escapeHtml(previewChunkText(row.text, CHUNK_TEXT_PREVIEW))}</pre>` +
    chunkFieldList('pg-labels', row.labels) +
    chunkFieldList('pg-cells', row.cells) +
    '</li>'
  );
}

/**
 * Render the universal chunk inspector to HTML: the summary panel, then one row per decoded chunk
 * with its id, kind, span, a shortened text preview, and its sorted label and cell pairs. At most
 * {@link MAX_CHUNK_ROWS} rows are drawn and the page states how many were left out; every value
 * is source text and is escaped.
 */
export function renderChunksPage(reading: ChunksReading): string {
  const view = renderComponent(chunksComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the chunks view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The file did not decode.</p>' + refusalList(reading.refusals);
  } else if (reading.chunks.length === 0) {
    content = '<p class="pg-empty">No chunk was decoded.</p>' + refusalList(reading.refusals);
  } else {
    const drawn = reading.chunks.slice(0, MAX_CHUNK_ROWS);
    const truncated =
      reading.chunks.length > drawn.length
        ? `<p class="pg-notes">showing the first ${String(drawn.length)} of ${String(reading.chunks.length)} chunk(s).</p>`
        : '';
    content =
      `<h2>Chunks</h2>${truncated}<ol class="pg-chunks">${drawn.map(chunkItem).join('')}</ol>` +
      refusalList(reading.refusals);
  }
  const body =
    '<main class="pg-portal">' + `<h1>Chunks</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — chunks: ${reading.fileName}`, body);
}

function batchItem(file: UploadReading, index: number): string {
  const name = `<code class="pg-batch-name">${escapeHtml(file.fileName)}</code>`;
  if (!file.ok) {
    return (
      `<li class="pg-batch-file"><span class="pg-batch-index">${String(index + 1)}</span> ${name} ` +
      `<span class="pg-badge">refused</span>${refusalList(file.refusals)}</li>`
    );
  }
  const table =
    file.table === undefined
      ? ''
      : `<span class="pg-batch-table">table ${String(file.table.rows)}×${String(file.table.columns)}</span> `;
  return (
    `<li class="pg-batch-file"><span class="pg-batch-index">${String(index + 1)}</span> ${name} ` +
    `<span class="pg-badge">${escapeHtml(file.formatId)}</span> ` +
    `<span class="pg-batch-counts">${String(file.chunks)} chunk(s) · ${String(file.anchors)} anchor(s)</span> ` +
    table +
    refusalList(file.refusals) +
    '</li>'
  );
}

/**
 * Render one batch reading to HTML: the closed summary panel (tenant, file, acceptance and chunk
 * counts, one badge per file position) and then one row per file with its name, verdict, format,
 * chunk and anchor counts, optional table shape and refusals. Every file name and refusal detail is
 * escaped; file names never enter the component tree.
 */
export function renderBatchPage(reading: BatchReading): string {
  const view = renderComponent(batchComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the batch view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const body =
    '<main class="pg-portal">' +
    `<h1>Batch</h1><p class="pg-notes">${String(reading.files.length)} file(s): ` +
    `${String(reading.accepted)} accepted, ${String(reading.refused)} refused, ` +
    `${String(reading.chunks)} chunk(s) decoded.</p>` +
    view.html +
    `<ol class="pg-batch">${reading.files.map(batchItem).join('')}</ol>` +
    '</main>';
  return documentOf('Cortex playground — batch', body);
}

/** How many characters of one converted artifact the batch convert page prints per file. */
const MAX_CONVERT_PREVIEW = 2000;

function batchConvertItem(file: BatchConvertFile, index: number): string {
  const name = `<code class="pg-batch-name">${escapeHtml(file.fileName)}</code>`;
  const position = `<span class="pg-batch-index">${String(index + 1)}</span>`;
  if (!file.ok) {
    return (
      `<li class="pg-batch-file">${position} ${name} <span class="pg-badge">refused</span>` +
      `${refusalList(file.refusals)}</li>`
    );
  }
  const truncated = file.text.length > MAX_CONVERT_PREVIEW;
  const shown = truncated ? file.text.slice(0, MAX_CONVERT_PREVIEW) : file.text;
  const note = truncated
    ? `<p class="pg-notes">showing the first ${String(MAX_CONVERT_PREVIEW)} of ${String(file.text.length)} character(s).</p>`
    : '';
  return (
    `<li class="pg-batch-file">${position} ${name} ` +
    `<span class="pg-badge">${escapeHtml(file.formatId)} → ${escapeHtml(file.format)}</span> ` +
    `<span class="pg-batch-counts">${escapeHtml(file.variant)} · ${String(file.bytes)} byte(s) · ` +
    `${escapeHtml(file.mediaType)}</span> ` +
    `<details><summary>converted.${escapeHtml(file.extension)}</summary>${note}` +
    `<pre class="pg-converted">${escapeHtml(shown)}</pre></details></li>`
  );
}

/**
 * Render one batch conversion to HTML: the closed summary panel (tenant, target, variant, counts
 * and bytes, one badge per file position) and one row per file with its name, verdict, source and
 * target format, variant, byte count and media type. Each converted file's artifact is printed in a
 * details block, truncated to {@link MAX_CONVERT_PREVIEW} characters with a note; every file name,
 * exported text and refusal detail is escaped.
 */
export function renderBatchConvertPage(reading: BatchConvertReading): string {
  const view = renderComponent(batchConvertComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the batch convert view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const body =
    '<main class="pg-portal">' +
    '<h1>Batch convert</h1>' +
    `<p class="pg-notes">${String(reading.files.length)} file(s) to ${escapeHtml(reading.format)} ` +
    `(${escapeHtml(reading.variant)}): ${String(reading.converted)} converted, ` +
    `${String(reading.refused)} refused, ${String(reading.bytes)} byte(s) written.</p>` +
    view.html +
    `<ol class="pg-batch">${reading.files.map(batchConvertItem).join('')}</ol>` +
    '</main>';
  return documentOf('Cortex playground — batch convert', body);
}

function batchValidationItem(file: BatchValidationFile, index: number): string {
  const name = `<code class="pg-batch-name">${escapeHtml(file.dataFileName)}</code>`;
  const position = `<span class="pg-batch-index">${String(index + 1)}</span>`;
  if (!file.ok) {
    return (
      `<li class="pg-batch-file">${position} ${name} <span class="pg-badge">refused</span>` +
      `${refusalList(file.refusals)}</li>`
    );
  }
  const failures = file.failures ?? [];
  const verdict =
    failures.length > 0
      ? `<span class="pg-badge">${String(failures.length)} failed check(s)</span>`
      : file.conforms
        ? '<span class="pg-badge">conforms</span>'
        : `<span class="pg-badge">${String(file.results.length)} result(s)</span>`;
  const failureList =
    failures.length === 0
      ? ''
      : `<ul class="pg-failures">${failures.map((failure) => `<li class="pg-failure-row"><code>${escapeHtml(failure)}</code></li>`).join('')}</ul>`;
  const detail =
    (file.results.length === 0
      ? ''
      : `<details><summary>results</summary><ol class="pg-results">${file.results.map(validationResultItem).join('')}</ol></details>`) +
    failureList;
  return (
    `<li class="pg-batch-file">${position} ${name} ${verdict} ` +
    `<span class="pg-batch-counts">${escapeHtml(file.dataFormat)}</span> ${detail}</li>`
  );
}

/**
 * Render one batch validation to HTML: the closed summary panel (shapes syntax and count, data
 * file totals, one badge per file position) and one row per data file with its name, verdict,
 * decoded format and, when results were reported, the results inside a details block. A shapes
 * upload that failed the batch prints its refusals instead of a list; every value is escaped.
 */
export function renderBatchValidationPage(reading: BatchValidationReading): string {
  const view = renderComponent(batchValidationComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the batch validation view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const content = reading.ok
    ? `<p class="pg-file">shapes: ${escapeHtml(reading.shapesFileName)} · ` +
      `${String(reading.shapeCount)} shape(s) against ${String(reading.files.length)} data file(s)</p>` +
      view.html +
      `<ol class="pg-batch">${reading.files.map(batchValidationItem).join('')}</ol>`
    : `<p class="pg-file">shapes: ${escapeHtml(reading.shapesFileName)}</p>` +
      view.html +
      '<p class="pg-empty">The batch validation did not run.</p>' +
      refusalList(reading.refusals);
  const body = '<main class="pg-portal"><h1>Batch validation</h1>' + content + '</main>';
  return documentOf('Cortex playground — batch validation', body);
}

function graphTripleItem(triple: GraphEditTriple, marker: string): string {
  return (
    `<li class="pg-graph-change">${marker} ` +
    `<code>${escapeHtml(triple.subject)}</code> ` +
    `<code>${escapeHtml(triple.predicate)}</code> ` +
    `<code>${escapeHtml(triple.object)}</code></li>`
  );
}

function graphHistoryItem(step: GraphEditStep): string {
  const changes = [
    ...step.removed.map((triple) => graphTripleItem(triple, '-')),
    ...step.added.map((triple) => graphTripleItem(triple, '+')),
  ].join('');
  const head =
    `Step ${String(step.step)} · before ${String(step.before)} → after ${String(step.after)} · ` +
    `removed ${String(step.removed.length)} · added ${String(step.added.length)}`;
  return (
    `<li class="pg-graph-step"><span class="pg-graph-step-head">${escapeHtml(head)}</span>` +
    `<ul class="pg-graph-step-changes">${changes}</ul></li>`
  );
}

function graphRowItem(row: GraphEditRow): string {
  return (
    '<li class="pg-graph-row"><label>' +
    `<input type="checkbox" name="remove" value="${String(row.row)}"> ` +
    `<span class="pg-graph-index">${String(row.row)}</span> ` +
    `<code>${escapeHtml(row.subject)}</code> ` +
    `<code>${escapeHtml(row.predicate)}</code> ` +
    `<code>${escapeHtml(row.object)}</code></label></li>`
  );
}

/**
 * Render one graph edit reading to HTML: the closed summary panel, the session's edit history
 * (every applied step with its set difference), the canonical diff of the last edit (removed and
 * added triples), and a no-script editor form over the result graph — one checkbox per numbered
 * row, a textarea for added N-Triples, the result graph carried in a hidden `graph` field, the
 * history carried in a hidden `history` field and an answer select (result page or Turtle
 * download). At most
 * {@link MAX_GRAPH_ROWS} rows are drawn and the page states how many were left out; every triple
 * term is escaped.
 */
export function renderGraphEditPage(reading: GraphEditReading): string {
  const view = renderComponent(graphEditComponent(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the graph edit view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content = '<p class="pg-empty">The graph was not edited.</p>' + refusalList(reading.refusals);
  } else {
    const removed =
      reading.removed.length === 0
        ? ''
        : `<h2>Removed</h2><ul class="pg-graph-removed">${reading.removed
            .map((triple) => graphTripleItem(triple, '-'))
            .join('')}</ul>`;
    const added =
      reading.added.length === 0
        ? ''
        : `<h2>Added</h2><ul class="pg-graph-added">${reading.added
            .map((triple) => graphTripleItem(triple, '+'))
            .join('')}</ul>`;
    const drawn = reading.rows.slice(0, MAX_GRAPH_ROWS);
    const truncated =
      reading.rows.length > drawn.length
        ? `<p class="pg-notes">showing the first ${String(drawn.length)} of ${String(reading.rows.length)} row(s).</p>`
        : '';
    const rows =
      reading.rows.length === 0
        ? '<p class="pg-empty">The graph has no triples yet; add N-Triples lines to start it.</p>'
        : `<ol class="pg-graph-rows">${drawn.map(graphRowItem).join('')}</ol>`;
    const history =
      reading.history.length === 0
        ? ''
        : `<h2>Edit history</h2><ol class="pg-graph-history">${reading.history
            .map(graphHistoryItem)
            .join('')}</ol>`;
    const editor =
      '<section class="pg-panel">' +
      '<h2>Edit the graph</h2>' +
      '<form method="post" action="/graph-edit" enctype="multipart/form-data">' +
      `<input type="hidden" name="graph" value="${escapeHtml(reading.resultText)}">` +
      `<input type="hidden" name="history" value="${escapeHtml(JSON.stringify(reading.history))}">` +
      rows +
      truncated +
      '<p><label>Add triples (N-Triples, one per line) ' +
      '<textarea name="add" rows="3" cols="60"></textarea></label></p>' +
      '<p><label>Answer <select name="format">' +
      '<option value="html">Result page</option>' +
      '<option value="turtle">Turtle download</option>' +
      '</select></label></p>' +
      '<p><button type="submit">Apply edits</button></p>' +
      '</form></section>';
    content = history + removed + added + editor;
  }
  const body =
    '<main class="pg-portal">' + `<h1>Graph editor</h1>${file}${view.html}${content}` + '</main>';
  return documentOf(`Cortex playground — graph edit: ${reading.fileName}`, body);
}

function proposalItem(proposal: Proposal, canDecide: boolean, nowIso?: string): string {
  const expiredAt =
    proposal.expiresAt !== undefined &&
    nowIso !== undefined &&
    Date.parse(nowIso) >= Date.parse(proposal.expiresAt)
      ? proposal.expiresAt
      : undefined;
  const answer = effectiveAnswer(proposal);
  const citations = effectiveCitations(proposal);
  const cited = `<p class="pg-citations">Cited: ${citations
    .map((id) => `<code>${escapeHtml(id)}</code>`)
    .join(', ')}</p>`;
  const amended =
    proposal.amendment === undefined
      ? ''
      : `<p class="pg-amended">Edited by ${escapeHtml(proposal.amendment.editedBy)} at ${escapeHtml(
          proposal.amendment.editedAt,
        )} — proposed: ${escapeHtml(proposal.answer)}</p>`;
  const decided =
    proposal.decidedBy === undefined
      ? ''
      : `<p class="pg-decided">Decided by ${escapeHtml(proposal.decidedBy)} at ${escapeHtml(proposal.decidedAt ?? '')}</p>`;
  const expiry =
    proposal.expiresAt === undefined
      ? ''
      : `<p class="pg-expiry">Expires at ${escapeHtml(proposal.expiresAt)}${
          expiredAt === undefined ? '' : ' — expired'
        }</p>`;
  const decide =
    proposal.status !== 'pending'
      ? ''
      : expiredAt !== undefined
        ? `<p class="pg-notes">This proposal expired at ${escapeHtml(
            expiredAt,
          )} and can no longer be decided.</p>`
        : canDecide
          ? '<form method="post" action="/proposals/' +
            encodeURIComponent(proposal.id) +
            '/decisions">' +
            '<p><label>Decision <select name="decision">' +
            '<option value="approve">Approve</option>' +
            '<option value="deny">Deny</option>' +
            '</select></label> ' +
            '<label>Actor <input type="text" name="actor" required></label></p>' +
            `<p><label>Answer <textarea name="answer" rows="3" cols="60">${escapeHtml(proposal.answer)}</textarea></label></p>` +
            `<p><label>Citations <input type="text" name="citations" value="${escapeHtml(
              proposal.citations.join(', '),
            )}"></label></p>` +
            '<p class="pg-notes">Approve as proposed, or edit the answer or citations first to approve ' +
            'an amended answer; every citation must be an offered passage (' +
            proposal.offered.map((id) => `<code>${escapeHtml(id)}</code>`).join(', ') +
            '). A denial cannot carry an edit.</p>' +
            '<p><button type="submit">Record decision</button></p></form>'
          : '<p class="pg-notes">Recording a decision needs the "decide" scope.</p>';
  return (
    `<li class="pg-proposal pg-proposal-${escapeHtml(proposal.status)}">` +
    `<code>${escapeHtml(proposal.id)}</code> <span class="pg-proposal-status">${escapeHtml(proposal.status)}</span>` +
    `<p class="pg-question">${escapeHtml(proposal.question)}</p>` +
    `<p class="pg-answer">${escapeHtml(answer)}</p>` +
    cited +
    amended +
    decided +
    expiry +
    decide +
    '</li>'
  );
}

/**
 * Render the proposal book page: the closed summary panel, the ask form when a proposer port is
 * configured (or the note that none is), and one entry per proposal with its question, the
 * effective answer (the amended one when a reviewer edited it before approving) and its
 * citations. A pending proposal carries the no-script decision form — approve or deny, with the
 * proposed answer and citations prefilled for an edit — while the requesting credential may
 * decide; a credential without the `decide` scope reads the note that recording needs it.
 */
export function renderProposalsPage(
  book: ProposalBook,
  hasProposer: boolean,
  canDecide = true,
  nowIso?: string,
): string {
  const view = renderComponent(proposalComponent(book));
  if (!view.ok) {
    throw new Error(
      `portal refused the proposal summary: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const ask = hasProposer
    ? '<section class="pg-panel"><h2>Ask the proposer</h2>' +
      '<form method="post" action="/proposals" enctype="multipart/form-data">' +
      '<p><label>Question <textarea name="question" rows="2" cols="60" required></textarea></label></p>' +
      '<p><label>Passages <input type="file" name="file" required></label></p>' +
      '<p class="pg-notes">The best passages for the question are handed to the configured proposer; ' +
      'its answer is kept as a pending proposal only when every citation names an offered passage.</p>' +
      '<p><button type="submit">Ask for a proposal</button></p></form></section>'
    : '<p class="pg-notes">No proposer is configured on this server; the portal makes no model call.</p>';
  const items = book.proposals
    .map((proposal) => proposalItem(proposal, canDecide, nowIso))
    .join('');
  const list =
    items === ''
      ? '<p class="pg-empty">No proposals yet.</p>'
      : `<ul class="pg-proposals">${items}</ul>`;
  const body =
    '<main class="pg-portal">' +
    `<h1>Proposals</h1>${view.html}${ask}${list}` +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return documentOf('Cortex playground — proposals', body);
}

function sparqlTermText(term: Term): string {
  if (term.kind === 'iri') return `<${term.value}>`;
  if (term.kind === 'blank') return `_:${term.label}`;
  if (term.kind === 'triple') {
    return `<<( ${sparqlTermText(term.subject)} ${term.predicate.value} ${sparqlTermText(term.object)} )>>`;
  }
  const tag = term.language === undefined ? `^^<${term.datatype}>` : `@${term.language}`;
  return `"${term.value}"${tag}`;
}

/**
 * Render the SPARQL workbench form: a data graph textarea, a syntax selector and a query textarea.
 * The form posts multipart to `/sparql`; no script runs.
 */
export function renderSparqlFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>SPARQL workbench</h1>' +
    '<p class="pg-notes">Run a SELECT, ASK or CONSTRUCT query over a data graph with the embedded ' +
    'Oxigraph engine; the graph stays in this request and no script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/sparql" enctype="multipart/form-data">' +
    '<p><label>Data graph <textarea name="data" rows="6" cols="80"></textarea></label></p>' +
    '<p><label>Data syntax <select name="format">' +
    '<option value="turtle">Turtle</option>' +
    '<option value="ntriples">N-Triples</option>' +
    '<option value="nquads">N-Quads</option>' +
    '<option value="trig">TriG</option>' +
    '</select></label></p>' +
    '<p><label>Query <textarea name="query" rows="6" cols="80" required></textarea></label></p>' +
    '<p><button type="submit">Run query</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return documentOf('Cortex playground — SPARQL workbench', body);
}

/**
 * Render one SPARQL outcome: a refusal names its code and sentence; an ASK prints the boolean; a
 * CONSTRUCT lists its statements; a SELECT renders a table with one column per variable.
 */
export function renderSparqlPage(outcome: QueryOutcome): string {
  let content: string;
  if (!outcome.ok) {
    content =
      `<p class="pg-empty">The query was refused (${escapeHtml(outcome.code)}): ` +
      `${escapeHtml(outcome.detail)}</p>`;
  } else if (outcome.kind === 'ask') {
    content = `<p class="pg-metric">ASK: <code>${String(outcome.boolean)}</code></p>`;
  } else if (outcome.kind === 'construct') {
    const rows = outcome.quads
      .map(
        (quad) =>
          `<li><code>${escapeHtml(sparqlTermText(quad.s))} ${escapeHtml(sparqlTermText(quad.p))} ` +
          `${escapeHtml(sparqlTermText(quad.o))}</code></li>`,
      )
      .join('');
    content =
      `<p class="pg-metric">CONSTRUCT: ${String(outcome.quads.length)} statement(s)</p>` +
      (rows === ''
        ? '<p class="pg-empty">No statements were constructed.</p>'
        : `<ul>${rows}</ul>`);
  } else if (outcome.rows.length === 0) {
    content = '<p class="pg-empty">The SELECT returned no rows.</p>';
  } else {
    const head = outcome.variables.map((name) => `<th>${escapeHtml(name)}</th>`).join('');
    const body = outcome.rows
      .map(
        (row) =>
          `<tr>${outcome.variables
            .map((name) => {
              const term = row[name];
              return `<td>${term === undefined ? '' : escapeHtml(sparqlTermText(term))}</td>`;
            })
            .join('')}</tr>`,
      )
      .join('');
    content =
      `<p class="pg-metric">SELECT: ${String(outcome.rows.length)} row(s)</p>` +
      `<table class="pg-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }
  const body =
    '<main class="pg-portal"><h1>SPARQL result</h1>' +
    `<section class="pg-panel">${content}</section>` +
    '<nav class="pg-export"><p><a href="/sparql">Run another query</a> · ' +
    '<a href="/studio">Back to the studio</a></p></nav></main>';
  return documentOf('Cortex playground — SPARQL result', body);
}

/**
 * The OpenUI Lang form page: one textarea that posts a program to `/openui`.
 *
 * The example program is interpolated through `escapeHtml`; the textarea's content is text, so a
 * program that carries `<` cannot close the element early.
 */
export function renderOpenUiFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>OpenUI view</h1>' +
    '<p class="pg-notes">Write an OpenUI Lang program over the closed component catalogue ' +
    '(<code>panel</code>, <code>metric</code>, <code>badge</code>, <code>action</code>). ' +
    'The program is read, checked and rendered with no script.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/openui" enctype="multipart/form-data">' +
    '<p><label>OpenUI Lang <textarea name="source" rows="10" cols="80" required>' +
    escapeHtml(OPENUI_EXAMPLE) +
    '</textarea></label></p>' +
    '<p><button type="submit">Render</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return documentOf('Cortex playground — OpenUI view', body);
}

/**
 * Render one OpenUI outcome: the component tree through the catalogue's own renderer, or the
 * problems (with their line numbers) when the program did not render.
 */
export function renderOpenUiPage(outcome: OpenUiRender): string {
  let content: string;
  if (!outcome.ok) {
    const rows = outcome.problems
      .map(
        (problem) =>
          `<li class="pg-failure-row"><code>line ${String(problem.line)}: ` +
          `${escapeHtml(problem.detail)}</code></li>`,
      )
      .join('');
    content =
      '<h2>Refused</h2>' +
      `<p class="pg-notes">${String(outcome.problems.length)} problem(s) were found; no component ` +
      'was rendered.</p>' +
      `<ul class="pg-failures">${rows}</ul>`;
  } else {
    content =
      `<p class="pg-metric">OpenUI: ${String(outcome.nodes)} component(s)</p>` +
      `<section class="pg-panel">${outcome.html}</section>`;
  }
  const body =
    '<main class="pg-portal"><h1>OpenUI result</h1>' +
    `<section class="pg-panel">${content}</section>` +
    '<nav class="pg-export"><p><a href="/openui">Write another program</a> · ' +
    '<a href="/studio">Back to the studio</a></p></nav></main>';
  return documentOf('Cortex playground — OpenUI result', body);
}

const PROACTIVE_REPLAY_LOOPS = 'send the expense report\nbook the flight';
const PROACTIVE_REPLAY_OBSERVATIONS = 'the expense report is due friday\nthe flight is booked';

/**
 * Render the proactive replay form: a session id, one open loop per line, one observation per
 * line and the two thresholds the cascade reads. The form posts multipart to `/proactive`; no
 * script runs and nothing is stored.
 */
export function renderProactiveReplayFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Proactive replay</h1>' +
    '<p class="pg-notes">Replay the pure proactive decision cascade over one script of open loops ' +
    'and observations. Each step shows which loop would be raised and why the others stay ' +
    'silent; no store is read, no model is called and nothing leaves this request.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/proactive" enctype="multipart/form-data">' +
    '<p><label>Session id <input name="session" type="text" value="replay" size="24"></label></p>' +
    '<p><label>Open loops (one per line) ' +
    '<textarea name="loops" rows="4" cols="80" required>' +
    escapeHtml(PROACTIVE_REPLAY_LOOPS) +
    '</textarea></label></p>' +
    '<p><label>Observations (one per line) ' +
    '<textarea name="observations" rows="4" cols="80" required>' +
    escapeHtml(PROACTIVE_REPLAY_OBSERVATIONS) +
    '</textarea></label></p>' +
    '<p><label>Confidence threshold ' +
    '<input name="threshold" type="number" step="0.05" min="0" max="1" value="0.5"></label> ' +
    '<label>Overlap threshold ' +
    '<input name="overlap" type="number" step="0.05" min="0" max="1" value="0.4"></label></p>' +
    '<p><button type="submit">Replay</button></p>' +
    '</form>' +
    '</section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return documentOf('Cortex playground — proactive replay', body);
}

function replayStepRow(step: ProactiveReplayStep): string {
  const decision = step.decision;
  const intention = decision.intentionId === null ? '—' : decision.intentionId;
  return (
    '<tr>' +
    `<td>${String(step.step)}</td>` +
    `<td>${escapeHtml(step.observation)}</td>` +
    `<td><code>${escapeHtml(decision.status)}</code></td>` +
    `<td><code>${escapeHtml(decision.reason)}</code></td>` +
    `<td>${escapeHtml(intention)}</td>` +
    `<td>${decision.score.toFixed(3)}</td>` +
    `<td><code>${escapeHtml(decision.observationDigest.slice(0, 8))}</code></td>` +
    '</tr>'
  );
}

/**
 * Render one replay: per-step decisions in script order, the totals, and the silence counts by
 * reason. The observation and loop text is escaped text; the decision fields are closed values.
 */
export function renderProactiveReplayPage(replay: ProactiveReplay): string {
  const reasons = Object.entries(replay.byReason)
    .map(([reason, count]) => `<li><code>${escapeHtml(reason)}</code>: ${String(count)}</li>`)
    .join('');
  const rows = replay.steps.map(replayStepRow).join('');
  const content =
    `<p class="pg-metric">Steps: ${String(replay.steps.length)} · speak: ${String(replay.spoken)}` +
    ` · silent: ${String(replay.silent)}</p>` +
    `<p class="pg-notes">Session <code>${escapeHtml(replay.sessionId)}</code>, ` +
    `${String(replay.loops)} loop(s), threshold ${String(replay.threshold)}, overlap ` +
    `${String(replay.overlapThreshold)}. The spoken ledger and the loop statuses carry from one ` +
    'step to the next, exactly as a stored session would see them.</p>' +
    '<table class="pg-table"><thead><tr><th>#</th><th>Observation</th><th>Status</th>' +
    '<th>Reason</th><th>Intention</th><th>Score</th><th>Digest</th></tr></thead>' +
    `<tbody>${rows}</tbody></table>` +
    `<h2>Silence counts</h2><ul class="pg-failures">${reasons}</ul>`;
  const body =
    '<main class="pg-portal"><h1>Proactive replay result</h1>' +
    `<section class="pg-panel">${content}</section>` +
    '<nav class="pg-export"><p><a href="/proactive">Replay another script</a> · ' +
    '<a href="/studio">Back to the studio</a></p></nav></main>';
  return documentOf('Cortex playground — proactive replay result', body);
}

const SESSION_PANEL_TURNS =
  'user | Please send the quarterly report by Friday.\n' +
  'assistant | I will send the quarterly report.\n' +
  'user | Remember to book the flight, not yet done.';
const SESSION_PANEL_LOOPS = 'open | send the quarterly report\narmed | book the flight';
const SESSION_PANEL_EVIDENCE = 'session-1 | 2 | 0.82\nsession-0 | 1 | 0.64';

/**
 * Render the session panel form: one multipart post to `/sessions` carrying a transcript, optional
 * open loops and recalled evidence, and the degraded badge toggle.
 */
export function renderSessionsFormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>Sessions and proactive memory</h1>' +
    '<p class="pg-notes">Recompute a session summary from a transcript and read the read-only ' +
    'continuity view: the summary panel, the open-loop status counts and the recalled evidence ' +
    'totals. The summary is extracted and hashed deterministically; no store is read, no model ' +
    'is called and nothing leaves this request.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/sessions" enctype="multipart/form-data">' +
    '<p><label>Session id <input name="session" type="text" value="session-1" size="24"></label></p>' +
    '<p><label>Turns (one per line, <code>role | text</code>) ' +
    '<textarea name="turns" rows="5" cols="80" required>' +
    escapeHtml(SESSION_PANEL_TURNS) +
    '</textarea></label></p>' +
    '<p><label>Open loops (optional, one per line, <code>status | text</code>) ' +
    '<textarea name="loops" rows="3" cols="80">' +
    escapeHtml(SESSION_PANEL_LOOPS) +
    '</textarea></label></p>' +
    '<p><label>Recalled evidence (optional, one per line, ' +
    '<code>session id | ordinal | score</code>) ' +
    '<textarea name="evidence" rows="3" cols="80">' +
    escapeHtml(SESSION_PANEL_EVIDENCE) +
    '</textarea></label></p>' +
    '<p><label><input name="degraded" type="checkbox" value="1"> Show the degraded badge</label></p>' +
    '<p><button type="submit">Read the session panel</button></p>' +
    '</form></section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return documentOf('Cortex playground — sessions', body);
}

/**
 * Render one session panel: the session list, the combined read-only continuity view and the
 * recomputed summary with its full hex digest. The summary text is escaped because it is posted
 * content; the component tree itself carries counts and bounded identifiers only.
 */
export function renderSessionsPage(panel: SessionPanel): string {
  const listView = renderComponent(sessionListComponent([panel.summary]));
  if (!listView.ok) {
    throw new Error(
      `portal refused the session list: ${listView.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const view = renderComponent(
    sessionViewComponent({
      summary: panel.summary,
      openLoops: panel.loops,
      evidence: panel.evidence,
      degraded: panel.degraded,
    }),
  );
  if (!view.ok) {
    throw new Error(
      `portal refused the session view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const body =
    '<main class="pg-portal"><h1>Session panel</h1>' +
    `<p class="pg-notes">Session <code>${escapeHtml(panel.sessionId)}</code> recomputed from ` +
    `${String(panel.summary.turns)} turn(s); the digest covers the turns and the 1,200-character ` +
    'budget, so the same transcript always yields the same digest.</p>' +
    `<section class="pg-panel">${listView.html}</section>` +
    `<section class="pg-panel">${view.html}</section>` +
    '<h2>Recomputed summary</h2>' +
    `<section class="pg-panel"><p class="pg-summary">${escapeHtml(panel.summary.text)}</p>` +
    `<p class="pg-notes">digest <code>${escapeHtml(panel.summary.digest)}</code> · ` +
    `${String(panel.summary.text.length)} character(s)</p></section>` +
    '<nav class="pg-export"><p><a href="/sessions">Read another transcript</a> · ' +
    '<a href="/studio">Back to the studio</a></p></nav></main>';
  return documentOf('Cortex playground — session panel', body);
}

const RDF12_EXPORT_LABELS: Readonly<Record<Rdf12ExportId, string>> = {
  turtle: 'Turtle (standard variant)',
  trig: 'TriG (standard variant)',
  ntriples: 'N-Triples (standard variant)',
  nquads: 'N-Quads (standard variant)',
  'canonical-ntriples': 'Canonical N-Triples (canonical variant)',
  'canonical-nquads': 'Canonical N-Quads (canonical variant)',
};

/**
 * Render the RDF 1.2 workbench form: one multipart upload that posts to `/rdf12` and lands on
 * the surface reading.
 */
export function renderRdf12FormPage(): string {
  const body =
    '<main class="pg-portal">' +
    '<h1>RDF 1.2 workbench</h1>' +
    '<p class="pg-notes">Upload an RDF document (Turtle, TriG, N-Triples, N-Quads or RDF/XML) ' +
    'to read the RDF 1.2 surface it carries: triple terms, directional language-tagged strings, ' +
    'the minimum version declaration and the six exports that spell them, including the ' +
    'canonical N-Triples and N-Quads forms. No script runs.</p>' +
    '<section class="pg-panel">' +
    '<form method="post" action="/rdf12" enctype="multipart/form-data">' +
    '<p><label>File <input type="file" name="file" required></label></p>' +
    '<p><button type="submit">Read the RDF 1.2 surface</button></p>' +
    '</form></section>' +
    '<nav class="pg-export"><p><a href="/studio">Back to the studio</a></p></nav>' +
    '</main>';
  return documentOf('Cortex playground — RDF 1.2 workbench', body);
}

function rdf12ExportSection(row: Rdf12Export): string {
  return (
    `<section class="pg-panel"><h3>${escapeHtml(RDF12_EXPORT_LABELS[row.id])}</h3>` +
    `<p class="pg-notes">variant <code>${escapeHtml(row.variant)}</code> · ` +
    `${String(row.text.length)} character(s)</p>` +
    `<pre class="pg-converted">${escapeHtml(row.text)}</pre></section>`
  );
}

function termList(title: string, terms: readonly string[]): string {
  if (terms.length === 0) return '';
  return (
    `<h2>${escapeHtml(title)}</h2>` +
    `<ul class="pg-terms">${terms
      .map((term) => `<li><code>${escapeHtml(term)}</code></li>`)
      .join('')}</ul>`
  );
}

function rdf12DiffSamples(title: string, side: Rdf12LineDiff['onlyStandard']): string {
  if (side.count === 0) return '';
  return (
    `<section class="pg-panel"><h3>${escapeHtml(title)} (${String(side.count)} line(s))</h3>` +
    `<ul class="pg-terms">${side.sample
      .map((line) => `<li><code>${escapeHtml(line)}</code></li>`)
      .join('')}</ul></section>`
  );
}

/**
 * Render the standard-versus-canonical line diff of the N-Triples and N-Quads export pairs: one
 * summary table and the sample lines each spelling alone carries (escaped source text).
 */
function rdf12DiffSection(diffs: readonly Rdf12LineDiff[]): string {
  const head =
    '<thead><tr><th>format</th><th>standard lines</th><th>canonical lines</th>' +
    '<th>shared</th><th>only standard</th><th>only canonical</th></tr></thead>';
  const body = diffs
    .map(
      (diff) =>
        `<tr><td>${escapeHtml(diff.format)}</td><td>${String(diff.standardLines)}</td>` +
        `<td>${String(diff.canonicalLines)}</td><td>${String(diff.sharedLines)}</td>` +
        `<td>${String(diff.onlyStandard.count)}</td>` +
        `<td>${String(diff.onlyCanonical.count)}</td></tr>`,
    )
    .join('');
  const samples = diffs
    .map(
      (diff) =>
        rdf12DiffSamples(`Only in standard ${diff.format}`, diff.onlyStandard) +
        rdf12DiffSamples(`Only in canonical ${diff.format}`, diff.onlyCanonical),
    )
    .join('');
  return (
    '<h2>Standard versus canonical</h2>' +
    `<section class="pg-panel"><table class="pg-table">${head}<tbody>${body}</tbody></table>` +
    '</section>' +
    samples
  );
}

/**
 * Render one RDF 1.2 workbench reading: the closed summary panel, the distinct triple-term and
 * directional-literal spellings escaped outside the tree, and every export document in a
 * `<pre>` block with its variant name and length.
 */
export function renderRdf12Page(reading: Rdf12Reading): string {
  const view = renderComponent(rdf12Component(reading));
  if (!view.ok) {
    throw new Error(
      `portal refused the RDF 1.2 view: ${view.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const file = `<p class="pg-file">${escapeHtml(reading.fileName)}</p>`;
  let content: string;
  if (!reading.ok) {
    content =
      '<p class="pg-empty">The upload did not decode into an RDF graph.</p>' +
      refusalList(reading.refusals);
  } else {
    content =
      termList('Triple terms', reading.tripleTerms) +
      termList('Directional language-tagged strings', reading.directionals) +
      rdf12DiffSection(reading.diffs) +
      '<h2>Exports</h2>' +
      reading.exports.map(rdf12ExportSection).join('');
  }
  const body =
    '<main class="pg-portal">' +
    `<h1>RDF 1.2 workbench</h1>${file}${view.html}${content}` +
    '<nav class="pg-export"><p><a href="/rdf12">Read another file</a> · ' +
    '<a href="/studio">Back to the studio</a></p></nav></main>';
  return documentOf(`Cortex playground — RDF 1.2 workbench: ${reading.fileName}`, body);
}
