/**
 * BioPAX reader: projects positioned RDF triples into BioPAX entities with their classes and
 * property values, upgrading Level 2 terms to their Level 3 names.
 *
 * ## What a BioPAX document carries as knowledge
 *
 * BioPAX (Biological Pathway Exchange) is an OWL DL ontology serialised as RDF/XML (and, in
 * practice, as Turtle). A document describes biological pathways as resources typed by BioPAX
 * classes — `Pathway`, `BiochemicalReaction`, `Protein`, `ProteinReference`, `Complex`, `Xref`,
 * `Provenance`, `BioSource`, ... — connected through BioPAX properties (`left`, `right`,
 * `controller`, `controlled`, `entityReference`, `xref`, `organism`, `displayName`, ...). The
 * knowledge unit a reader looks for is the entity: one resource with its class list and its
 * property values, not one triple, because a `Protein` split over ten triples is still one protein.
 *
 * ## What counts as an entity
 *
 * A subject becomes an entity when it is typed by a class in the Level 3 namespace
 * (`http://www.biopax.org/release/biopax-level3.owl#`) or the Level 2 namespace
 * (`http://www.biopax.org/release/biopax-level2.owl#`). BioPAX requires every instance to carry a
 * concrete class, so a subject that only appears as the object of a property is a reference and a
 * subject with BioPAX predicates but no BioPAX type is not projected. Level 1 is not claimed.
 *
 * ## Level 2 terms are upgraded by name, not re-modelled
 *
 * BioPAX Level 2 names its classes in lower case (`protein`, `pathway`, `complex`) and its
 * properties in upper case with hyphens (`DISPLAY-NAME`, `PATHWAY-COMPONENTS`, ...), while Level 3
 * uses UpperCamel classes and lowerCamel properties. The official BioPAX validator first upgrades
 * Level 1/2 data to Level 3, and Paxtools publishes the class and property mapping tables
 * (`classesmap.properties` and `propsmap.properties`) that upgrade uses. Those tables are applied
 * here: a Level 2 class or property is renamed to its Level 3 counterpart so one consumer reads
 * both levels under one vocabulary; an unmapped term keeps its source name instead of being
 * guessed. Enumeration literals whose Level 2 spelling differs (`PHYSIOL-LEFT-TO-RIGHT`) are mapped
 * on `catalysisDirection` only. Level 2 participants map to `PhysicalEntity` — the Level 3 model
 * folds a participant into the physical entity plus a stoichiometry — and their nested physical
 * entity maps to its reference class, so the `entityReference` edge lines up.
 *
 * ## Ordering and deduplication
 *
 * Class names, property names and property values are sorted by code unit and deduplicated.
 * Literals keep a language tag as `text@language`; datatypes are not spelled in the value.
 */

import type { ParsedTriple, Term } from './turtle.js';

export const BIOPAX_LEVEL2_NS = 'http://www.biopax.org/release/biopax-level2.owl#';
export const BIOPAX_LEVEL3_NS = 'http://www.biopax.org/release/biopax-level3.owl#';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

/** Level 3 classes of the BioPAX Level 3 ontology, used by the detector's content probe. */
export const BIOPAX_LEVEL3_CLASSES: readonly string[] = Object.freeze([
  'BindingFeature',
  'BioSource',
  'BiochemicalPathwayStep',
  'BiochemicalReaction',
  'Catalysis',
  'CellVocabulary',
  'CellularLocationVocabulary',
  'ChemicalStructure',
  'Complex',
  'ComplexAssembly',
  'Control',
  'ControlledVocabulary',
  'Conversion',
  'CovalentBindingFeature',
  'Degradation',
  'DeltaG',
  'Dna',
  'DnaReference',
  'DnaRegion',
  'DnaRegionReference',
  'Entity',
  'EntityFeature',
  'EntityReference',
  'EntityReferenceTypeVocabulary',
  'Evidence',
  'EvidenceCodeVocabulary',
  'ExperimentalForm',
  'ExperimentalFormVocabulary',
  'FragmentFeature',
  'Gene',
  'GeneticInteraction',
  'Interaction',
  'InteractionVocabulary',
  'KPrime',
  'ModificationFeature',
  'Modulation',
  'MolecularInteraction',
  'Pathway',
  'PathwayStep',
  'PhenotypeVocabulary',
  'PhysicalEntity',
  'Protein',
  'ProteinReference',
  'Provenance',
  'PublicationXref',
  'RelationshipTypeVocabulary',
  'RelationshipXref',
  'Rna',
  'RnaReference',
  'RnaRegion',
  'RnaRegionReference',
  'Score',
  'SequenceInterval',
  'SequenceLocation',
  'SequenceModificationVocabulary',
  'SequenceRegionVocabulary',
  'SequenceSite',
  'SmallMolecule',
  'SmallMoleculeReference',
  'Stoichiometry',
  'TemplateReaction',
  'TemplateReactionRegulation',
  'TissueVocabulary',
  'Transport',
  'TransportWithBiochemicalReaction',
  'UnificationXref',
  'UtilityClass',
  'Xref',
]);

/**
 * Paxtools' Level 2 to Level 3 class mapping (`classesmap.properties`), with the two participant
 * classes folded into `PhysicalEntity` and `ControlledVocabulary` named for its Level 3 range.
 */
const LEVEL2_CLASS_MAP: Readonly<Record<string, string>> = Object.freeze({
  publicationXref: 'PublicationXref',
  relationshipXref: 'RelationshipXref',
  sequenceInterval: 'SequenceInterval',
  experimentalForm: 'ExperimentalForm',
  pathway: 'Pathway',
  evidence: 'Evidence',
  bioSource: 'BioSource',
  dataSource: 'Provenance',
  deltaGprimeO: 'DeltaG',
  entity: 'EntityReference',
  interaction: 'Interaction',
  conversion: 'Conversion',
  kPrime: 'KPrime',
  biochemicalReaction: 'BiochemicalReaction',
  sequenceSite: 'SequenceSite',
  transport: 'Transport',
  pathwayStep: 'PathwayStep',
  xref: 'Xref',
  catalysis: 'Catalysis',
  chemicalStructure: 'ChemicalStructure',
  control: 'Control',
  sequenceFeature: 'EntityFeature',
  physicalInteraction: 'MolecularInteraction',
  rna: 'RnaRegionReference',
  dna: 'DnaRegionReference',
  protein: 'ProteinReference',
  smallMolecule: 'SmallMoleculeReference',
  complex: 'Complex',
  physicalEntity: 'PhysicalEntity',
  physicalEntityParticipant: 'PhysicalEntity',
  sequenceParticipant: 'PhysicalEntity',
  sequenceLocation: 'SequenceLocation',
  complexAssembly: 'ComplexAssembly',
  modulation: 'Modulation',
  transportWithBiochemicalReaction: 'TransportWithBiochemicalReaction',
  unificationXref: 'UnificationXref',
  utilityClass: 'UtilityClass',
  confidence: 'Score',
  openControlledVocabulary: 'ControlledVocabulary',
});

/** The Level 2 class names a content probe looks for; the mapping keys are the class vocabulary. */
export const BIOPAX_LEVEL2_CLASSES: readonly string[] = Object.freeze(
  Object.keys(LEVEL2_CLASS_MAP),
);

/**
 * Paxtools' Level 2 to Level 3 property mapping (`propsmap.properties`), plus the participant
 * stoichiometry coefficient that Paxtools carries through its converter.
 */
const LEVEL2_PROPERTY_MAP: Readonly<Record<string, string>> = Object.freeze({
  ID: 'id',
  DB: 'db',
  YEAR: 'year',
  AUTHORS: 'author',
  'DB-VERSION': 'dbVersion',
  'ID-VERSION': 'idVersion',
  TITLE: 'title',
  URL: 'url',
  SOURCE: 'source',
  NAME: 'standardName',
  SYNONYMS: 'name',
  'SHORT-NAME': 'displayName',
  COMMENT: 'comment',
  AVAILABILITY: 'availability',
  XREF: 'xref',
  'CELLULAR-LOCATION': 'cellularLocation',
  'PHYSICAL-ENTITY': 'entityReference',
  'SEQUENCE-FEATURE-LIST': 'feature',
  'DATA-SOURCE': 'dataSource',
  'SEQUENCE-INTERVAL-BEGIN': 'sequenceIntervalBegin',
  'SEQUENCE-INTERVAL-END': 'sequenceIntervalEnd',
  PARTICIPANT: 'experimentalFormEntity',
  'EXPERIMENTAL-FORM': 'experimentalForm',
  'EXPERIMENTAL-FORM-TYPE': 'experimentalFormDescription',
  ORGANISM: 'organism',
  'PATHWAY-COMPONENTS': 'pathwayComponent',
  EVIDENCE: 'evidence',
  PARTICIPANTS: 'participant',
  CONFIDENCE: 'confidence',
  'EVIDENCE-CODE': 'evidenceCode',
  'TAXON-XREF': 'xref',
  CELLTYPE: 'cellType',
  TISSUE: 'tissue',
  PMG: 'pMg',
  'DELTA-G-PRIME-O': 'deltaGPrime0',
  'IONIC-STRENGTH': 'ionicStrength',
  PH: 'ph',
  TEMPERATURE: 'temperature',
  LEFT: 'left',
  RIGHT: 'right',
  SPONTANEOUS: 'spontaneous',
  'INTERACTION-TYPE': 'interactionType',
  TERM: 'term',
  'K-PRIME': 'kPrime',
  KEQ: 'kEQ',
  'EC-NUMBER': 'eCNumber',
  'DELTA-S': 'deltaS',
  'DELTA-H': 'deltaH',
  'DELTA-G': 'deltaG',
  'POSITION-STATUS': 'positionStatus',
  'SEQUENCE-POSITION': 'sequencePosition',
  'STEP-INTERACTIONS': 'stepProcess',
  'NEXT-STEP': 'nextStep',
  'CHEMICAL-FORMULA': 'chemicalFormula',
  'MOLECULAR-WEIGHT': 'molecularWeight',
  STRUCTURE: 'structure',
  'CONTROL-TYPE': 'controlType',
  CONTROLLER: 'controller',
  CONTROLLED: 'controlled',
  DIRECTION: 'catalysisDirection',
  COFACTOR: 'cofactor',
  'STRUCTURE-DATA': 'structureData',
  'STRUCTURE-FORMAT': 'structureFormat',
  'FEATURE-LOCATION': 'featureLocation',
  'FEATURE-TYPE': 'featureLocationType',
  SEQUENCE: 'sequence',
  COMPONENTS: 'component',
  'CONFIDENCE-VALUE': 'value',
  'RELATIONSHIP-TYPE': 'relationshipType',
  'STOICHIOMETRIC-COEFFICIENT': 'stoichiometricCoefficient',
});

/** Level 2 direction literals renamed to the Level 3 `CatalysisDirectionType` spelling. */
const LEVEL2_DIRECTION_VALUES: Readonly<Record<string, string>> = Object.freeze({
  'PHYSIOL-LEFT-TO-RIGHT': 'LEFT-TO-RIGHT',
  'PHYSIOL-RIGHT-TO-LEFT': 'RIGHT-TO-LEFT',
  'IRREVERSIBLE-LEFT-TO-RIGHT': 'LEFT-TO-RIGHT',
  'IRREVERSIBLE-RIGHT-TO-LEFT': 'RIGHT-TO-LEFT',
  'L-R': 'LEFT-TO-RIGHT',
  'R-L': 'RIGHT-TO-LEFT',
});

/** One property of an entity: the canonical term name and its sorted, deduplicated values. */
export type BiopaxProperty = {
  readonly term: string;
  readonly values: readonly string[];
};

/** One BioPAX entity with its classes, properties and the source span that described it. */
export type BiopaxEntity = {
  readonly subject: string;
  readonly level: 2 | 3;
  readonly classes: readonly string[];
  readonly properties: readonly BiopaxProperty[];
  readonly start: number;
  readonly end: number;
};

/** The entities a BioPAX document carries, in document order. */
export type BiopaxModel = {
  readonly entities: readonly BiopaxEntity[];
};

/** The BioPAX namespace level of an IRI, or `undefined` when it is not a Level 2/3 term. */
export function biopaxLevelOf(iri: string): 2 | 3 | undefined {
  if (iri.startsWith(BIOPAX_LEVEL3_NS)) return 3;
  if (iri.startsWith(BIOPAX_LEVEL2_NS)) return 2;
  return undefined;
}

function compareText(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareText);
}

function valueOf(term: Term): string {
  if (term.kind !== 'literal') return term.text;
  return term.language === undefined ? term.text : `${term.text}@${term.language}`;
}

type Draft = {
  readonly classes: Set<string>;
  readonly levels: Set<2 | 3>;
  readonly properties: Map<string, Set<string>>;
  start: number;
  end: number;
};

/**
 * Read a triple list into BioPAX entities. Every subject typed by a Level 2 or Level 3 BioPAX class
 * becomes an entity; its blocks are sorted and its properties are mapped to Level 3 term names.
 */
export function readBiopax(triples: readonly ParsedTriple[]): BiopaxModel {
  const drafts = new Map<string, Draft>();
  for (const triple of triples) {
    const subject = triple.subject.text;
    let draft = drafts.get(subject);
    if (draft === undefined) {
      draft = {
        classes: new Set(),
        levels: new Set(),
        properties: new Map(),
        start: triple.spanStart,
        end: triple.spanEnd,
      };
      drafts.set(subject, draft);
    } else {
      if (triple.spanStart < draft.start) draft.start = triple.spanStart;
      if (triple.spanEnd > draft.end) draft.end = triple.spanEnd;
    }

    if (triple.predicate.text === RDF_TYPE) {
      if (triple.object.kind !== 'iri') continue;
      const level = biopaxLevelOf(triple.object.text);
      if (level === undefined) continue;
      const local = triple.object.text.slice(
        level === 3 ? BIOPAX_LEVEL3_NS.length : BIOPAX_LEVEL2_NS.length,
      );
      if (local === '') continue;
      draft.levels.add(level);
      draft.classes.add(level === 2 ? (LEVEL2_CLASS_MAP[local] ?? local) : local);
      continue;
    }

    const predicate = triple.predicate.text;
    const level = biopaxLevelOf(predicate);
    if (level === undefined) continue;
    const local = predicate.slice(level === 3 ? BIOPAX_LEVEL3_NS.length : BIOPAX_LEVEL2_NS.length);
    if (local === '') continue;
    const term = level === 2 ? (LEVEL2_PROPERTY_MAP[local] ?? local) : local;
    let value = valueOf(triple.object);
    if (level === 2 && local === 'DIRECTION' && triple.object.kind === 'literal') {
      value = LEVEL2_DIRECTION_VALUES[triple.object.text] ?? value;
    }
    const values = draft.properties.get(term);
    if (values === undefined) draft.properties.set(term, new Set([value]));
    else values.add(value);
  }

  const entities: BiopaxEntity[] = [];
  for (const [subject, draft] of drafts) {
    if (draft.classes.size === 0) continue;
    const properties = [...draft.properties.entries()]
      .map(([term, values]) => ({ term, values: sortedUnique(values) }))
      .sort((a, b) => compareText(a.term, b.term));
    entities.push({
      subject,
      level: draft.levels.has(3) ? 3 : 2,
      classes: sortedUnique(draft.classes),
      properties,
      start: draft.start,
      end: draft.end,
    });
  }
  entities.sort((a, b) => a.start - b.start || a.end - b.end || compareText(a.subject, b.subject));
  return { entities };
}
