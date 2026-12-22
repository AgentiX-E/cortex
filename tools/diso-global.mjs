#!/usr/bin/env node
/**
 * DISO-OAEI 2026 Task 1 harness: lexical global alignment, partiality-corrected scoring.
 *
 * The heavy lifting — conversion of OWL/RDF-XML into `OntologyDocument` values and the two
 * reference sets — is `tools/diso-prepare.py`, because the kernel has no XML parser. This tool
 * reads the converted JSON, proposes the kernel's lexical class and property zones, extends the
 * class zone with `skos:altLabel` synonym pairs, fills unclaimed target classes from same-named
 * source individuals, adds unique case-variant same-kind pairs, pairs unmatched composite names
 * with their unclaimed head-noun targets, adds unique lexical-variant pairs, completes
 * many-to-many same-name pairs with a hierarchy anchor, accepts the model's same-name extension
 * decisions for already-matched sources, pairs the canonical individual of an ambiguous same-name
 * bucket with every unclaimed same-name target individual, expands a matched canonical individual
 * to its unclaimed canonical same-name targets, joins an unmatched canonical individual to the
 * already matched targets carrying its local name, joins an unmatched individual to the target
 * named by its alias or definition text, and extends the property zone with
 * label-normalised pairs,
 * and scores them with the tested arithmetic in `packages/cortex-eval/dist/ontology-diso.js`. It emits one
 * OAEI Alignment RDF per pair when `--emit-rdf` is given, so the official `scripts/score_global.py`
 * can be run on the same alignment and its counts compared with the report. `--completions` merges
 * the candidate-restricted model selections that `tools/diso-complete.mjs` wrote, only where
 * neither endpoint is already matched by the lexical zone.
 *
 * ## One arm
 *
 * There is no model call here: the lexical proposer is deterministic (0 LLM calls, 0 CNY). The
 * lexical zone is the one the kernel already publishes for the Conference track; the emitters
 * carry no identity in the prediction, because the official scorer compares IRIs.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);

function usage() {
  console.error(
    'usage: node tools/diso-global.mjs --input <cases.json> [--out report.json] [--emit-rdf <dir>] [--skip-individuals] [--completions <file>]',
  );
}

function parseArgs(argv) {
  const options = {
    input: null,
    out: null,
    emitRdf: null,
    skipIndividuals: false,
    completions: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--input' || arg === '--out' || arg === '--emit-rdf' || arg === '--completions') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      index += 1;
      const key = arg === '--emit-rdf' ? 'emitRdf' : arg.slice(2);
      options[key] = value;
    } else if (arg === '--skip-individuals') {
      options.skipIndividuals = true;
    } else if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (options.input === null) throw new Error('--input is required');
  return options;
}

async function loadModule(path, label) {
  try {
    return await import(pathToFileURL(path).href);
  } catch (error) {
    throw new Error(`cannot load ${label} at ${path}; run \`pnpm build\` first: ${error.message}`);
  }
}

function format(value) {
  return Number(value).toFixed(4);
}

function escapeAttribute(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function canonicalPairs(pairs) {
  const seen = new Map();
  for (const pair of pairs) seen.set(`${pair.source}\u0000${pair.target}`, pair);
  return [...seen.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, pair]) => ({ source: pair.source, target: pair.target }));
}

/**
 * The property records the DISO extension reads: every declared property with the kind and label
 * the converter kept in `propertyMeta`. The kernel's document omits a property that lacks a domain
 * or a range, so the document alone cannot offer those properties to a label match.
 */
function disoPropertyRecords(ontology) {
  const meta =
    ontology.propertyMeta !== null && typeof ontology.propertyMeta === 'object'
      ? ontology.propertyMeta
      : {};
  const properties = Array.isArray(ontology.properties) ? ontology.properties : [];
  return properties.map((id) => {
    const entry = meta[id];
    return entry !== null && typeof entry === 'object' ? { id, ...entry } : { id };
  });
}

function alignmentRdf(entry, source, target, pairs) {
  const cells = pairs
    .map(
      (pair) =>
        '      <Cell>\n' +
        `        <entity1 rdf:resource="${escapeAttribute(pair.source)}"/>\n` +
        `        <entity2 rdf:resource="${escapeAttribute(pair.target)}"/>\n` +
        '        <relation>=</relation>\n' +
        '      </Cell>\n',
    )
    .join('');
  return (
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<rdf:RDF xmlns="http://knowledgeweb.semanticweb.org/heterogeneity/alignment"\n' +
    '         xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
    '  <Alignment>\n' +
    '    <xml>yes</xml>\n' +
    '    <level>0</level>\n' +
    '    <type>11</type>\n' +
    `    <onto1>${escapeAttribute(source.document.id)}</onto1>\n` +
    `    <onto2>${escapeAttribute(target.document.id)}</onto2>\n` +
    `    <map id="${escapeAttribute(entry.id)}">\n` +
    cells +
    '    </map>\n' +
    '  </Alignment>\n' +
    '</rdf:RDF>\n'
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const scorer = await loadModule(
    join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-diso.js'),
    'cortex-eval DISO scorer',
  );
  const completion = await loadModule(
    join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-diso-completion.js'),
    'cortex-eval DISO completion module',
  );
  const core = await loadModule(
    join(REPO, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js'),
    'cortex-core ontology entry',
  );
  const dataset = JSON.parse(readFileSync(options.input, 'utf8'));
  if (!Array.isArray(dataset.cases) || dataset.cases.length === 0) {
    throw new Error(`${options.input} has no cases`);
  }
  if (dataset.ontologies === null || typeof dataset.ontologies !== 'object') {
    throw new Error(`${options.input} has no ontologies`);
  }

  const cases = [...dataset.cases].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  let completions = null;
  let extensions = null;
  if (options.completions !== null) {
    const payload = JSON.parse(readFileSync(options.completions, 'utf8'));
    if (
      payload.completions === null ||
      typeof payload.completions !== 'object' ||
      Array.isArray(payload.completions)
    ) {
      throw new Error(`${options.completions} has no completions map`);
    }
    completions = payload.completions;
    if (payload.extensions !== undefined) {
      if (
        payload.extensions === null ||
        typeof payload.extensions !== 'object' ||
        Array.isArray(payload.extensions)
      ) {
        throw new Error(`${options.completions} has an extensions field that is not a map`);
      }
      extensions = payload.extensions;
    }
  }
  let completionAdded = 0;
  let completionDropped = 0;
  let propertyExtensionCount = 0;
  let classAliasExtensionCount = 0;
  let crossKindExtensionCount = 0;
  let caseVariantExtensionCount = 0;
  let headNounExtensionCount = 0;
  let lexicalVariantExtensionCount = 0;
  let sameNameExtensionCount = 0;
  let individualPropertyExtensionCount = 0;
  let canonicalSameNameExtensionCount = 0;
  let canonicalTargetExtensionCount = 0;
  let canonicalMatchedNameExtensionCount = 0;
  let individualAliasExtensionCount = 0;
  let extensionCompletionCount = 0;
  const predictions = {};
  if (options.emitRdf !== null) mkdirSync(options.emitRdf, { recursive: true });
  for (const entry of cases) {
    const source = dataset.ontologies[entry.source];
    const target = dataset.ontologies[entry.target];
    if (source === undefined || target === undefined) {
      throw new Error(
        `pair ${entry.id} names an ontology missing from the fixture (${entry.source}, ${entry.target})`,
      );
    }
    const classProposal = core.proposeAlignments(source.document, target.document);
    if (!classProposal.ok) {
      throw new Error(`pair ${entry.id}: class proposal refused (${classProposal.reason})`);
    }
    const propertyProposal = core.proposePropertyAlignments(
      source.document,
      target.document,
      classProposal.zone,
    );
    if (!propertyProposal.ok) {
      throw new Error(`pair ${entry.id}: property proposal refused (${propertyProposal.reason})`);
    }
    const individualProposal = options.skipIndividuals
      ? []
      : completion.proposeIndividuals(source.individuals, target.individuals);
    const primaryPairs = canonicalPairs([
      ...classProposal.zone.candidates.map(({ source: left, target: right }) => ({
        source: left,
        target: right,
      })),
      ...propertyProposal.zone.candidates.map(({ source: left, target: right }) => ({
        source: left,
        target: right,
      })),
      ...individualProposal,
    ]);
    const classAliasExtensions = scorer.extendDisoClassAliasPairs(source, target, {
      sources: primaryPairs.map((pair) => pair.source),
      targets: primaryPairs.map((pair) => pair.target),
    });
    classAliasExtensionCount += classAliasExtensions.length;
    const lexicalPairs = canonicalPairs([...primaryPairs, ...classAliasExtensions]);
    const propertyExtensions = scorer.extendDisoPropertyPairs(
      disoPropertyRecords(source),
      disoPropertyRecords(target),
      {
        sources: lexicalPairs.map((pair) => pair.source),
        targets: lexicalPairs.map((pair) => pair.target),
      },
    );
    propertyExtensionCount += propertyExtensions.length;
    const basePairs = canonicalPairs([...lexicalPairs, ...propertyExtensions]);
    let pairs = basePairs;
    if (completions !== null) {
      const extra = completions[entry.id] ?? [];
      if (!Array.isArray(extra)) {
        throw new Error(`${options.completions}: completions for ${entry.id} is not a list`);
      }
      const baseSources = new Set(basePairs.map((pair) => pair.source));
      const baseTargets = new Set(basePairs.map((pair) => pair.target));
      const seenPairs = new Set(basePairs.map((pair) => `${pair.source}\u0000${pair.target}`));
      const accepted = [];
      for (const pair of extra) {
        if (
          pair === null ||
          typeof pair !== 'object' ||
          typeof pair.source !== 'string' ||
          typeof pair.target !== 'string'
        ) {
          throw new Error(
            `${options.completions}: completion for ${entry.id} needs string source and target`,
          );
        }
        // The DISO references align same-named entities many-to-many, so completions may share an
        // endpoint with each other; only a lexical proposal or an exact repeat is refused.
        const key = `${pair.source}\u0000${pair.target}`;
        if (baseSources.has(pair.source) || baseTargets.has(pair.target) || seenPairs.has(key)) {
          completionDropped += 1;
          continue;
        }
        seenPairs.add(key);
        accepted.push({ source: pair.source, target: pair.target });
        completionAdded += 1;
      }
      pairs = canonicalPairs([...basePairs, ...accepted]);
    }
    // Cross-kind fill runs after the class-level alignment is complete (lexical plus completion),
    // because a target class already claimed by a class-level pair is evidence that a same-named
    // source individual is a different enumeration value rather than the class's counterpart.
    const sourceIndividuals = options.skipIndividuals
      ? []
      : Array.isArray(source.individuals)
        ? source.individuals
        : [];
    const targetIndividuals = options.skipIndividuals
      ? []
      : Array.isArray(target.individuals)
        ? target.individuals
        : [];
    const crossKindExtensions = scorer.extendDisoIndividualClassPairs(
      {
        document: source.document,
        individuals: sourceIndividuals,
      },
      target,
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    crossKindExtensionCount += crossKindExtensions.length;
    pairs = canonicalPairs([...pairs, ...crossKindExtensions]);
    // The case-variant pass runs after every zone that claims a target: it only adds a pair whose
    // source name is unique on its side and whose same-kind target of the same folded name is
    // still unclaimed, so an already matched target is never reused.
    const caseVariantExtensions = scorer.extendDisoCaseVariantPairs(
      { document: source.document, individuals: sourceIndividuals },
      { document: target.document, individuals: targetIndividuals },
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    caseVariantExtensionCount += caseVariantExtensions.length;
    pairs = canonicalPairs([...pairs, ...caseVariantExtensions]);
    // The head-noun pass runs after every same-name and cross-kind zone: an unmatched source whose
    // name carries an unclaimed same-kind target's name as a proper token subset is paired with
    // its maximum-overlap target, and only when that target is the best candidate of one source.
    const headNounExtensions = scorer.extendDisoHeadNounPairs(
      { document: source.document, individuals: sourceIndividuals },
      { document: target.document, individuals: targetIndividuals },
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    headNounExtensionCount += headNounExtensions.length;
    pairs = canonicalPairs([...pairs, ...headNounExtensions]);
    // The lexical-variant pass runs after the head-noun pass: an unclaimed same-kind source and
    // target with explicit labels whose names differ by a one-letter abbreviation extension, a
    // single-character typo or a single inflected token are paired when each endpoint is unique
    // inside the rule.
    const lexicalVariantExtensions = scorer.extendDisoLexicalVariantPairs(
      { document: source.document, individuals: sourceIndividuals },
      { document: target.document, individuals: targetIndividuals },
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    lexicalVariantExtensionCount += lexicalVariantExtensions.length;
    pairs = canonicalPairs([...pairs, ...lexicalVariantExtensions]);
    // The same-name completion pass runs after every deterministic zone: a merged pair whose
    // existing target is anchored in the target hierarchy expands to every unclaimed same-named
    // target (each target claimed once, the source may hold several), and an unmatched source
    // with a unique folded name takes the single unclaimed same-kind target of that name.
    const sameNameExtensions = scorer.extendDisoSameNameCompletionPairs(
      { document: source.document, individuals: sourceIndividuals },
      { document: target.document, individuals: targetIndividuals },
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
        pairs,
      },
    );
    sameNameExtensionCount += sameNameExtensions.length;
    pairs = canonicalPairs([...pairs, ...sameNameExtensions]);
    // The individual-to-property pass runs after every same-kind zone: an unmatched source
    // individual whose explicit name matches the single unclaimed target property of that name is
    // paired with it, reading the property records that stay out of the ontology document.
    const individualPropertyExtensions = scorer.extendDisoIndividualPropertyPairs(
      sourceIndividuals,
      disoPropertyRecords(target),
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    individualPropertyExtensionCount += individualPropertyExtensions.length;
    pairs = canonicalPairs([...pairs, ...individualPropertyExtensions]);
    // The canonical same-name individual pass runs last: an ambiguous source bucket whose IRI
    // local name picks exactly one canonical record pairs that record with every unclaimed
    // same-name target individual.
    const canonicalSameNameExtensions = scorer.extendDisoIndividualCanonicalSameNamePairs(
      { document: source.document, individuals: sourceIndividuals },
      { document: target.document, individuals: targetIndividuals },
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    canonicalSameNameExtensionCount += canonicalSameNameExtensions.length;
    pairs = canonicalPairs([...pairs, ...canonicalSameNameExtensions]);
    // The canonical target pass runs after the canonical source pass: a matched canonical source
    // expands to every unclaimed target whose label and IRI local name both carry the name, so a
    // compound-local target is never claimed by a stripped label.
    const canonicalTargetExtensions = scorer.extendDisoIndividualCanonicalTargetPairs(
      { document: source.document, individuals: sourceIndividuals },
      { document: target.document, individuals: targetIndividuals },
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    canonicalTargetExtensionCount += canonicalTargetExtensions.length;
    pairs = canonicalPairs([...pairs, ...canonicalTargetExtensions]);
    // The canonical matched-name pass fills the remaining many-to-many case: an unmatched
    // canonical individual joins already matched targets whose IRI local name carries its label,
    // so a numbered duplicate's match never hides the canonical record from the alignment.
    const canonicalMatchedNameExtensions = scorer.extendDisoIndividualCanonicalMatchedNamePairs(
      { document: source.document, individuals: sourceIndividuals },
      { document: target.document, individuals: targetIndividuals },
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    canonicalMatchedNameExtensionCount += canonicalMatchedNameExtensions.length;
    pairs = canonicalPairs([...pairs, ...canonicalMatchedNameExtensions]);
    // The alias pass reads the definition text beside an individual: an alias whose content words
    // match the target name, or whose text opens with it, joins the two unmatched individuals.
    const individualAliasExtensions = scorer.extendDisoIndividualAliasPairs(
      { individuals: sourceIndividuals },
      { individuals: targetIndividuals },
      {
        sources: pairs.map((pair) => pair.source),
        targets: pairs.map((pair) => pair.target),
      },
    );
    individualAliasExtensionCount += individualAliasExtensions.length;
    pairs = canonicalPairs([...pairs, ...individualAliasExtensions]);
    if (extensions !== null) {
      const extra = extensions[entry.id] ?? [];
      if (!Array.isArray(extra)) {
        throw new Error(`${options.completions}: extensions for ${entry.id} is not a list`);
      }
      const accepted = completion.acceptDisoExtensionSelections(
        { document: source.document, individuals: sourceIndividuals },
        { document: target.document, individuals: targetIndividuals },
        pairs,
        extra,
      );
      extensionCompletionCount += accepted.length;
      pairs = canonicalPairs([...pairs, ...accepted]);
    }
    predictions[entry.id] = pairs;
    if (options.emitRdf !== null) {
      writeFileSync(
        join(options.emitRdf, `${entry.id}.rdf`),
        alignmentRdf(entry, source, target, pairs),
        'utf8',
      );
    }
  }

  const report = scorer.scoreDisoDataset(dataset, predictions);
  console.log(
    completions === null
      ? `diso task 1: cases=${report.pairs.length} arm=lexical`
      : `diso task 1: cases=${report.pairs.length} arm=lexical+completion added=${completionAdded} dropped=${completionDropped}`,
  );
  for (const pair of report.pairs) {
    console.log(
      `  ${pair.id}: rplus(P=${format(pair.rplus.precision)} R=${format(pair.rplus.recall)} F1=${format(pair.rplus.f1)} tp=${pair.rplus.tp}/${pair.rplus.judgeable}/${pair.rplus.reference}) rapprox(P=${format(pair.rapprox.precision)} R=${format(pair.rapprox.recall)} F1=${format(pair.rapprox.f1)} tp=${pair.rapprox.tp}/${pair.rapprox.judgeable}/${pair.rapprox.reference}) predicted=${pair.rplus.predicted}`,
    );
  }
  for (const [label, aggregate] of [
    ['rplus', report.rplus],
    ['rapprox', report.rapprox],
  ]) {
    console.log(
      `${label}: micro P=${format(aggregate.micro.precision)} R=${format(aggregate.micro.recall)} F1=${format(aggregate.micro.f1)} (tp=${aggregate.micro.tp} judgeable=${aggregate.micro.judgeable} ref=${aggregate.micro.reference} predicted=${aggregate.micro.predicted}) macro P=${format(aggregate.macro.precision)} R=${format(aggregate.macro.recall)} F1=${format(aggregate.macro.f1)}`,
    );
  }
  if (options.out !== null) {
    const meta = {
      arm: completions === null ? 'lexical' : 'lexical+completion',
      ...(options.skipIndividuals ? { individuals: false } : {}),
      ...(classAliasExtensionCount === 0 ? {} : { classAliasExtensions: classAliasExtensionCount }),
      ...(crossKindExtensionCount === 0 ? {} : { crossKindExtensions: crossKindExtensionCount }),
      ...(caseVariantExtensionCount === 0
        ? {}
        : { caseVariantExtensions: caseVariantExtensionCount }),
      ...(headNounExtensionCount === 0 ? {} : { headNounExtensions: headNounExtensionCount }),
      ...(lexicalVariantExtensionCount === 0
        ? {}
        : { lexicalVariantExtensions: lexicalVariantExtensionCount }),
      ...(sameNameExtensionCount === 0 ? {} : { sameNameExtensions: sameNameExtensionCount }),
      ...(individualPropertyExtensionCount === 0
        ? {}
        : { individualPropertyExtensions: individualPropertyExtensionCount }),
      ...(canonicalSameNameExtensionCount === 0
        ? {}
        : { canonicalSameNameExtensions: canonicalSameNameExtensionCount }),
      ...(canonicalTargetExtensionCount === 0
        ? {}
        : { canonicalTargetExtensions: canonicalTargetExtensionCount }),
      ...(canonicalMatchedNameExtensionCount === 0
        ? {}
        : { canonicalMatchedNameExtensions: canonicalMatchedNameExtensionCount }),
      ...(individualAliasExtensionCount === 0
        ? {}
        : { individualAliasExtensions: individualAliasExtensionCount }),
      ...(extensionCompletionCount === 0 ? {} : { extensionCompletions: extensionCompletionCount }),
      ...(propertyExtensionCount === 0 ? {} : { propertyExtensions: propertyExtensionCount }),
      ...(completions === null
        ? {}
        : { completions: { added: completionAdded, dropped: completionDropped } }),
    };
    writeFileSync(
      options.out,
      `${JSON.stringify({ tool: 'tools/diso-global.mjs', meta, report }, null, 2)}\n`,
      'utf8',
    );
    console.log(`wrote ${options.out}`);
  }
  if (options.emitRdf !== null) {
    console.log(`wrote ${report.pairs.length} alignment RDF(s) to ${options.emitRdf}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
