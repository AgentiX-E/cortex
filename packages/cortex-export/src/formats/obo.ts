/**
 * OBO Flat File 1.4 and OBO Graphs JSON.
 *
 * The flat file is the line-oriented form OBO ontologies are distributed in: a header with
 * `format-version`, `data-version` and `ontology`, then one blank-line-separated frame per Term or
 * Typedef with `tag: value` lines. The writer emits the tags the OBO 1.4 specification defines for
 * the terms it is given (`id`, `name`, `namespace`, `def`, `synonym`, `is_a`, `relationship`,
 * `is_obsolete`) and refuses a newline in a value by name, because a newline would silently start
 * a new tag line.
 *
 * OBO Graphs is the graph form: one graph whose nodes are the terms and typedefs and whose edges
 * are the `is_a` and relationship links, with the definition, namespace, synonyms and obsolete flag
 * carried in each node's `meta.basicPropertyValues`. Only the basic model is written; the
 * expressive OWL-axiom level of OBO Graphs is not derived here.
 */

import { ExportError, type Exporter, type OboInput, type OboTerm } from '../model.js';
import { asObo } from '../guards.js';

const OBO_PURL = 'http://purl.obolibrary.org/obo/';
const OBOINOWL = 'http://www.geneontology.org/formats/oboInOwl#';
const IAO_DEFINITION = `${OBO_PURL}IAO_0000115`;
const OWL_DEPRECATED = 'http://www.w3.org/2002/07/owl#deprecated';

function oboLine(tag: string, value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new ExportError('invalid-input', `the value of "${tag}" contains a line break`);
  }
  return `${tag}: ${value}`;
}

function oboQuoted(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function checkId(id: string, what: string): void {
  if (id.length === 0 || /\s/.test(id)) {
    throw new ExportError('invalid-input', `the ${what} id "${id}" must be a non-empty token`);
  }
}

function termFrame(term: OboTerm): string[] {
  checkId(term.id, 'term');
  const lines: string[] = ['[Term]', oboLine('id', term.id), oboLine('name', term.name)];
  if (term.namespace !== undefined) lines.push(oboLine('namespace', term.namespace));
  if (term.definition !== undefined) lines.push(oboLine('def', oboQuoted(term.definition)));
  for (const synonym of term.synonyms ?? [])
    lines.push(oboLine('synonym', `${oboQuoted(synonym)} EXACT []`));
  for (const parent of term.isA ?? []) lines.push(oboLine('is_a', parent));
  for (const relationship of term.relationships ?? []) {
    lines.push(oboLine('relationship', `${relationship.type} ${relationship.target}`));
  }
  if (term.obsolete === true) lines.push('is_obsolete: true');
  return lines;
}

/** The OBO Flat File 1.4 document. */
export function oboFlatDocument(document: OboInput['document']): string {
  if (document.ontology.length === 0 || /\s/.test(document.ontology)) {
    throw new ExportError('invalid-input', 'an OBO ontology name must be a non-empty token');
  }
  const blocks: string[][] = [];
  blocks.push([
    'format-version: 1.4',
    ...(document.dataVersion === undefined ? [] : [oboLine('data-version', document.dataVersion)]),
    oboLine('ontology', document.ontology),
  ]);
  for (const term of document.terms) blocks.push(termFrame(term));
  for (const typedef of document.typedefs ?? []) {
    checkId(typedef.id, 'typedef');
    const lines = ['[Typedef]', oboLine('id', typedef.id)];
    if (typedef.name !== undefined) lines.push(oboLine('name', typedef.name));
    if (typedef.obsolete === true) lines.push('is_obsolete: true');
    blocks.push(lines);
  }
  return `${blocks.map((lines) => lines.join('\n')).join('\n\n')}\n`;
}

type PropertyValue = { readonly pred: string; readonly val: string };

type YamlValue = string | readonly YamlValue[] | { readonly [key: string]: YamlValue };

/** The OBO Graphs basic model shared by the JSON and YAML writers. */
function oboGraphsModel(document: OboInput['document']): { readonly [key: string]: YamlValue } {
  if (document.ontology.length === 0 || /\s/.test(document.ontology)) {
    throw new ExportError('invalid-input', 'an OBO ontology name must be a non-empty token');
  }
  const nodes: Record<string, unknown>[] = [];
  const edges: Record<string, string>[] = [];
  for (const term of document.terms) {
    checkId(term.id, 'term');
    const values: PropertyValue[] = [];
    if (term.namespace !== undefined)
      values.push({ pred: `${OBOINOWL}hasOBONamespace`, val: term.namespace });
    if (term.definition !== undefined) values.push({ pred: IAO_DEFINITION, val: term.definition });
    for (const synonym of term.synonyms ?? [])
      values.push({ pred: `${OBOINOWL}hasExactSynonym`, val: synonym });
    if (term.obsolete === true) values.push({ pred: OWL_DEPRECATED, val: 'true' });
    nodes.push({
      id: term.id,
      lbl: term.name,
      type: 'CLASS',
      ...(values.length === 0 ? {} : { meta: { basicPropertyValues: values } }),
    });
    for (const parent of term.isA ?? []) edges.push({ subj: term.id, pred: 'is_a', obj: parent });
    for (const relationship of term.relationships ?? []) {
      edges.push({ subj: term.id, pred: relationship.type, obj: relationship.target });
    }
  }
  for (const typedef of document.typedefs ?? []) {
    checkId(typedef.id, 'typedef');
    nodes.push({
      id: typedef.id,
      ...(typedef.name === undefined ? {} : { lbl: typedef.name }),
      type: 'PROPERTY',
      ...(typedef.obsolete === true
        ? { meta: { basicPropertyValues: [{ pred: OWL_DEPRECATED, val: 'true' }] } }
        : {}),
    });
  }
  return {
    graphs: [
      {
        id: `${OBO_PURL}${document.ontology}.owl`,
        ...(document.dataVersion === undefined ? {} : { meta: { version: document.dataVersion } }),
        nodes,
        edges,
      },
    ],
  } as { readonly [key: string]: YamlValue };
}

/** The OBO Graphs basic JSON document. */
export function oboGraphsDocument(document: OboInput['document']): string {
  return `${JSON.stringify(oboGraphsModel(document), null, 2)}\n`;
}

/** Render the value tree as block-style YAML: two-space indents, JSON double-quoted strings. */
function yamlBlock(value: { readonly [key: string]: YamlValue }, indent: number): string {
  const pad = ' '.repeat(indent);
  return Object.entries(value)
    .map(([key, item]) => {
      if (typeof item === 'string') return `${pad}${key}: ${JSON.stringify(item)}`;
      if (Array.isArray(item)) {
        if (item.length === 0) return `${pad}${key}: []`;
        const rows = (item as readonly { readonly [key: string]: YamlValue }[]).map((element) => {
          const inner = yamlBlock(element, indent + 4);
          const [first, ...rest] = inner.split('\n');
          return [`${pad}  - ${(first as string).trimStart()}`, ...rest].join('\n');
        });
        return `${pad}${key}:\n${rows.join('\n')}`;
      }
      return `${pad}${key}:\n${yamlBlock(item as { readonly [key: string]: YamlValue }, indent + 2)}`;
    })
    .join('\n');
}

/** The OBO Graphs basic YAML document. */
export function oboGraphsYaml(document: OboInput['document']): string {
  return `${yamlBlock(oboGraphsModel(document), 0)}\n`;
}

export const oboExporter: Exporter = {
  format: 'obo',
  render(input) {
    const text = oboFlatDocument(asObo(input, 'obo').document);
    return { files: { 'output.obo': text }, entry: 'output.obo', text };
  },
};

export const oboGraphsExporter: Exporter = {
  format: 'obo-graphs-json',
  render(input) {
    const text = oboGraphsDocument(asObo(input, 'obo-graphs-json').document);
    return { files: { 'output.json': text }, entry: 'output.json', text };
  },
};

export const oboGraphsYamlExporter: Exporter = {
  format: 'obo-graphs-yaml',
  render(input) {
    const text = oboGraphsYaml(asObo(input, 'obo-graphs-yaml').document);
    return { files: { 'output.yaml': text }, entry: 'output.yaml', text };
  },
};
