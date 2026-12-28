#!/usr/bin/env python3
"""Structural read-back for the `swrl` input decoding over the W3C SWRL submission corpus.

The W3C Member Submission SWRL (2004-05-21) publishes nine rule documents: six XML Concrete
Syntax examples (`example5.1-1..6.swrlx`) and three RDF Concrete Syntax examples
(`example6.1-1..3.owl`), plus the human-readable examples in the submission text. This script
reads that corpus and a small set of three-syntax consistency cases back through the built
`cortex-io` registry and checks it the way the other suites do:

1. **Reference corpus.** `tools/fixtures/swrl/w3c/` carries the nine official files and
   `tools/fixtures/swrl/cases/` + `probes/` carry cases in the three concrete syntaxes (XML,
   RDF graph in RDF/XML or Turtle, human-readable syntax), refusal cases and detection probes.
   `manifest.json` records each file's size and SHA-256.
2. **Independent projection.** Python's `xml.etree.ElementTree` parses every XML Concrete
   Syntax document and projects it into the canonical atom lists the adapter's labels carry
   (`swrlHead`, `swrlBody`, `swrlVariables`); the RDF/XML examples get an independent DOM
   projection over the SWRL vocabulary. The chunk labels are compared as JSON values, and the
   same projection must come out of the XML, RDF/XML, Turtle and human-readable encodings of a
   case.
3. **Chunk contract.** Every decoded document is checked for unique ids, in-bounds code-point
   spans, `text` equal to the source slice, non-decreasing span starts and parseable JSON labels.
4. **Refusal and safety cases.** Unsafe rules (a head variable that the body does not mention),
   a rule without a head atom, an OWL class description used as a class predicate, an unknown
   atom element and malformed XML or human-readable syntax are refused by name; the two
   upstream submission files that use an OWL description (`example5.1-4`'s second rule and
   `example6.1-3`) and the one upstream file that violates the safety condition
   (`example5.1-5`, whose `?inches` appears only in the head) are recorded by name.
5. **Detection matrix.** Every `.swrl`/`.swrlx` file must be detected as `swrl` by name
   (0.97), the XML/RDF/human-readable files by content (0.96) and must win selection over the
   generic XML, RDF/XML and Turtle detectors; a plain prose file and a sample of other suites'
   fixtures must not be claimed.

The reading is written to JSON so `tools/__tests__/test_swrl_suite.py` can pin it against the
copy committed in `cortex-docs/evidence/swrl.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'swrl'

SWRLX = 'http://www.w3.org/2003/11/swrlx'
RULEML = 'http://www.w3.org/2003/11/ruleml'
OWLX = 'http://www.w3.org/2003/05/owl-xml'
RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
SWRL = 'http://www.w3.org/2003/11/swrl#'
XSD = 'http://www.w3.org/2001/XMLSchema#'

# Upstream submission files that the reader refuses for a stated structural reason.
UPSTREAM_LIMITS = {
    'w3c/example5.1-4.swrlx': 'unsupported class description <ObjectRestriction>',
    'w3c/example5.1-5.swrlx': 'unsafe variable ?inches',
    'w3c/example6.1-3.owl': 'unsupported class description in a swrl:ClassAtom',
}

# Rule names the corpus states (`_rlab ruleml:href` in XML, the rule IRI in RDF).
EXPECTED_NAMES = {
    'cases/discount.ttl': ['http://example.org/eg#discount'],
    'cases/named.swrlx': ['http://example.org/eg#uncleNamed'],
    'cases/same.rdf.owl': [
        'http://example.org/eg/#sameRule',
        'http://example.org/eg/#differentRule',
    ],
    'cases/uncle.rdf.owl': ['http://example.org/eg/#uncle'],
    'cases/uncle.swrlx': ['http://example.org/eg#uncle'],
    'cases/uncle.ttl': ['http://example.org/eg#uncle'],
    'w3c/example5.1-1.swrlx': ['https://example.org/swrl/w3c/example5.1-1.swrlx#example1'],
    'w3c/example5.1-2.swrlx': ['https://example.org/swrl/w3c/example5.1-2.swrlx#example2'],
    'w3c/example5.1-6.swrlx': ['https://example.org/swrl/w3c/example5.1-6.swrlx#goldDiscount'],
}

# Three-syntax equality groups: every file in a group must project the same head/body/variables.
SYNTAX_GROUPS = [
    ['cases/uncle.swrlx', 'cases/uncle.rdf.owl', 'cases/uncle.ttl', 'cases/uncle.swrl'],
    ['cases/discount.swrlx', 'cases/discount.ttl'],
    ['cases/same.swrlx', 'cases/same.rdf.owl', 'cases/same.swrl'],
]

# The one human-readable case whose literal data atom differs from its XML/RDF twin (the
# human-readable syntax states a property with a literal as a data property atom).
PRESENTATION_EXPECTED = {
    'cases/discount.swrl': [
        {
            'head': [
                {
                    'a': 'data',
                    'p': 'http://example.org/eg#hasDiscount',
                    'x': {'t': 'v', 'n': 'c'},
                    'y': {'t': 'd', 'v': '10', 'd': f'{XSD}integer'},
                }
            ],
            'body': [
                {'a': 'class', 'c': 'http://example.org/eg#Customer', 'x': {'t': 'v', 'n': 'c'}},
                {
                    'a': 'data',
                    'p': 'http://example.org/eg#hasTotalPurchase',
                    'x': {'t': 'v', 'n': 'c'},
                    'y': {'t': 'd', 'v': '250', 'd': f'{XSD}integer'},
                },
                {
                    'a': 'builtin',
                    'b': 'http://www.w3.org/2003/11/swrlb#greaterThan',
                    'args': [
                        {'t': 'd', 'v': '250', 'd': f'{XSD}integer'},
                        {'t': 'd', 'v': '100', 'd': f'{XSD}integer'},
                    ],
                },
            ],
            'variables': ['c'],
        }
    ]
}

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const input = JSON.parse(readFileSync(0, 'utf8'));
const probeOf = (bytes, hint) =>
  registry
    .detectors()
    .map((detector) => ({ id: detector.id, result: detector.probe(bytes, hint) }))
    .filter((entry) => entry.result.ok)
    .map((entry) => ({
      id: entry.id,
      formatId: entry.result.formatId,
      confidence: entry.result.confidence,
    }));
const resolved = registry.resolve('swrl', '1');
if (!resolved.ok) throw new Error(resolved.refusal.detail);
const decode = resolved.value.decoder;
const results = input.jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const outcome = job.decode
    ? decode.decode({ ref: { uri: job.base, tenant: 'T', workspace: 'W' }, bytes })
    : null;
  return {
    name: job.name,
    noHint: job.decode ? probeOf(bytes, {}) : [],
    fileName: job.decode ? probeOf(bytes, { fileName: job.fileName }) : [],
    chunks: outcome
      ? outcome.chunks.map((chunk) => ({
          id: chunk.id,
          span: chunk.span,
          text: chunk.text,
          labels: chunk.labels ?? {},
        }))
      : null,
    refusals: outcome ? outcome.refusals : null,
  };
});
const probes = input.probes.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  return { name: job.name, noHint: probeOf(bytes, {}), fileName: probeOf(bytes, { fileName: job.fileName }) };
});
process.stdout.write(JSON.stringify({ results, probes }));
"""


class OracleReject(Exception):
    pass


def reject(message: str) -> None:
    raise OracleReject(message)


def local(tag: str) -> str:
    return tag.split('}', 1)[1] if '}' in tag else tag


def children(elem: ET.Element) -> list[ET.Element]:
    return [child for child in elem if isinstance(child.tag, str)]


def attr(elem: ET.Element, name: str) -> str | None:
    for key, value in elem.attrib.items():
        if local(key) == name:
            return value
    return None


def text_of(elem: ET.Element) -> str:
    return ''.join(elem.itertext())


# ---------------------------------------------------------------- XML Concrete Syntax oracle


def xml_var(elem: ET.Element) -> dict[str, str]:
    name = text_of(elem).strip()
    if name == '':
        reject('<var> needs a variable name')
    return {'t': 'v', 'n': name}


def xml_iobject(elem: ET.Element) -> dict[str, str]:
    name = local(elem.tag)
    if name == 'var':
        return xml_var(elem)
    if name == 'Individual':
        iri = attr(elem, 'name')
        if iri is None:
            reject('<Individual> needs a name attribute')
        return {'t': 'i', 'v': iri}
    reject(f'unsupported SWRL i-object <{name}>')


def xml_datavalue(elem: ET.Element) -> dict[str, str]:
    value = text_of(elem)
    datatype = attr(elem, 'datatype')
    lang = attr(elem, 'lang')
    if datatype is not None:
        if lang is not None:
            reject('<DataValue> cannot carry both a datatype and a language')
        return {'t': 'd', 'v': value, 'd': datatype}
    if lang is not None:
        return {'t': 'd', 'v': value, 'd': f'{RDF}langString', 'l': lang}
    return {'t': 'd', 'v': value, 'd': f'{XSD}string'}


def xml_dobject(elem: ET.Element) -> dict[str, str]:
    name = local(elem.tag)
    if name == 'var':
        return xml_var(elem)
    if name == 'DataValue':
        return xml_datavalue(elem)
    reject(f'unsupported SWRL data object <{name}>')


def xml_pair(elem: ET.Element, owner: str) -> tuple[ET.Element, ET.Element]:
    kids = children(elem)
    if len(kids) < 2:
        reject(f'<{owner}> needs two arguments')
    return kids[0], kids[1]


def xml_atom(elem: ET.Element) -> dict[str, object]:
    name = local(elem.tag)
    if name == 'classAtom':
        description, arg = xml_pair(elem, name)
        desc_name = local(description.tag)
        if desc_name != 'Class':
            reject(f'unsupported class description <{desc_name}>')
        predicate = attr(description, 'name')
        if predicate is None:
            reject('<Class> needs a name attribute')
        return {'a': 'class', 'c': predicate, 'x': xml_iobject(arg)}
    if name == 'datarangeAtom':
        datatype, arg = xml_pair(elem, name)
        data_name = local(datatype.tag)
        if data_name != 'Datatype':
            reject(f'unsupported data range <{data_name}>')
        predicate = attr(datatype, 'name')
        if predicate is None:
            reject('<Datatype> needs a name attribute')
        return {'a': 'range', 'c': predicate, 'x': xml_dobject(arg)}
    if name in ('individualPropertyAtom', 'datavaluedPropertyAtom'):
        predicate = attr(elem, 'property')
        if predicate is None:
            reject(f'<{name}> needs a property attribute')
        first, second = xml_pair(elem, name)
        if name == 'individualPropertyAtom':
            return {
                'a': 'object',
                'p': predicate,
                'x': xml_iobject(first),
                'y': xml_iobject(second),
            }
        return {'a': 'data', 'p': predicate, 'x': xml_iobject(first), 'y': xml_dobject(second)}
    if name in ('sameIndividualAtom', 'differentIndividualsAtom'):
        args = [xml_iobject(child) for child in children(elem)]
        if len(args) < 2:
            reject(f'<{name}> needs at least two arguments')
        return {'a': 'same' if name == 'sameIndividualAtom' else 'different', 'args': args}
    if name == 'builtinAtom':
        builtin = attr(elem, 'builtin')
        if builtin is None:
            reject('<builtinAtom> needs a builtin attribute')
        args = [xml_dobject(child) for child in children(elem)]
        if not args:
            reject('<builtinAtom> needs at least one argument')
        return {'a': 'builtin', 'b': builtin, 'args': args}
    reject(f'unsupported SWRL atom <{name}>')


def atom_variables(atom: dict[str, object]) -> list[str]:
    kind = atom['a']
    if kind in ('same', 'different', 'builtin'):
        objects = atom['args']
    elif kind in ('class', 'range'):
        objects = [atom['x']]
    else:
        objects = [atom['x'], atom['y']]
    return [obj['n'] for obj in objects if obj['t'] == 'v']


def finalize(raw: list[dict[str, object]], failures: list[str]) -> tuple[list[dict[str, object]], list[str]]:
    rules: list[dict[str, object]] = []
    out = list(failures)
    for rule in raw:
        body = rule['body']
        head = rule['head']
        body_vars: set[str] = set()
        variables: list[str] = []
        for atom in body:
            for name in atom_variables(atom):
                body_vars.add(name)
                if name not in variables:
                    variables.append(name)
        head_vars: list[str] = []
        for atom in head:
            for name in atom_variables(atom):
                if name not in variables:
                    variables.append(name)
                head_vars.append(name)
        if not head:
            out.append('unsafe rule: no head atom')
            continue
        unsafe = next((name for name in head_vars if name not in body_vars), None)
        if unsafe is not None:
            out.append(f'unsafe variable ?{unsafe}')
            continue
        rules.append({'head': head, 'body': body, 'variables': variables})
    return rules, out


def oracle_xml(text: str) -> dict[str, object]:
    root = ET.fromstring(text)
    if local(root.tag) != 'Ontology':
        return {'failure': f'root element is <{local(root.tag)}>, not <Ontology>'}
    raw: list[dict[str, object]] = []
    failures: list[str] = []
    for child in children(root):
        if local(child.tag) != 'imp':
            continue
        try:
            kids = children(child)
            body = next((c for c in kids if local(c.tag) == '_body'), None)
            head = next((c for c in kids if local(c.tag) == '_head'), None)
            if body is None:
                reject('<imp> needs a <_body> child')
            if head is None:
                reject('<imp> needs a <_head> child')
            raw.append(
                {
                    'head': [xml_atom(atom) for atom in children(head)],
                    'body': [xml_atom(atom) for atom in children(body)],
                }
            )
        except OracleReject as exc:
            failures.append(str(exc))
    rules, out_failures = finalize(raw, failures)
    return {'rules': rules, 'failures': out_failures}


# ---------------------------------------------------------------- RDF/XML oracle (SWRL vocabulary)


def rdf_projection(text: str, base: str) -> dict[str, object]:
    root = ET.fromstring(text)
    variables: set[str] = set()
    for elem in root.iter():
        if not isinstance(elem.tag, str):
            continue
        if elem.tag == f'{{{SWRL}}}Variable':
            identifier = elem.attrib.get(f'{{{RDF}}}ID')
            about = elem.attrib.get(f'{{{RDF}}}about')
            if identifier is not None:
                variables.add(f'#{identifier}')
            if about is not None:
                variables.add(about)
    raw: list[dict[str, object]] = []
    failures: list[str] = []
    for imp in root.iter(f'{{{SWRL}}}Imp'):
        try:
            body = next((c for c in children(imp) if c.tag == f'{{{SWRL}}}body'), None)
            head = next((c for c in children(imp) if c.tag == f'{{{SWRL}}}head'), None)
            if body is None:
                reject('swrl:Imp needs a body property')
            if head is None:
                reject('swrl:Imp needs a head property')
            raw.append(
                {
                    'head': [rdf_atom(atom, variables, base) for atom in children(head)],
                    'body': [rdf_atom(atom, variables, base) for atom in children(body)],
                }
            )
        except OracleReject as exc:
            failures.append(str(exc))
    rules, out_failures = finalize(raw, failures)
    return {'rules': rules, 'failures': out_failures}


def rdf_arg(elem: ET.Element, variables: set[str], data: bool, base: str) -> dict[str, str]:
    resource = elem.attrib.get(f'{{{RDF}}}resource')
    if resource is None:
        reject('swrl argument has no rdf:resource')
    if resource in variables:
        return {'t': 'v', 'n': resource.rsplit('#', 1)[-1]}
    if data:
        reject(f'SWRL data argument {resource} is not a swrl:Variable or a literal')
    if '://' in resource:
        resolved = resource
    elif resource.startswith('#'):
        resolved = base + resource
    else:
        resolved = f'{base}#{resource}'
    return {'t': 'i', 'v': resolved}


def rdf_atom(elem: ET.Element, variables: set[str], base: str) -> dict[str, object]:
    tag = elem.tag
    if tag == f'{{{SWRL}}}ClassAtom':
        predicate = next((c for c in children(elem) if c.tag == f'{{{SWRL}}}classPredicate'), None)
        if predicate is None:
            reject('swrl:ClassAtom needs a classPredicate property')
        if children(predicate):
            reject('unsupported class description in a swrl:ClassAtom')
        iri = predicate.attrib.get(f'{{{RDF}}}resource')
        if iri is None:
            reject('unsupported class description in a swrl:ClassAtom')
        arg = next((c for c in children(elem) if c.tag == f'{{{SWRL}}}argument1'), None)
        if arg is None:
            reject('swrl:ClassAtom needs a argument1 property')
        return {'a': 'class', 'c': iri, 'x': rdf_arg(arg, variables, False, base)}
    if tag in (f'{{{SWRL}}}IndividualPropertyAtom', f'{{{SWRL}}}DatavaluedPropertyAtom'):
        data = tag == f'{{{SWRL}}}DatavaluedPropertyAtom'
        owner = 'swrl:DatavaluedPropertyAtom' if data else 'swrl:IndividualPropertyAtom'
        predicate = next((c for c in children(elem) if c.tag == f'{{{SWRL}}}propertyPredicate'), None)
        if predicate is None:
            reject(f'{owner} needs a propertyPredicate property')
        iri = predicate.attrib.get(f'{{{RDF}}}resource')
        if iri is None:
            reject(f'{owner} needs an IRI property predicate')
        first = next((c for c in children(elem) if c.tag == f'{{{SWRL}}}argument1'), None)
        second = next((c for c in children(elem) if c.tag == f'{{{SWRL}}}argument2'), None)
        if first is None:
            reject(f'{owner} needs a argument1 property')
        if second is None:
            reject(f'{owner} needs a argument2 property')
        if data:
            return {
                'a': 'data',
                'p': iri,
                'x': rdf_arg(first, variables, False, base),
                'y': rdf_arg(second, variables, True, base),
            }
        return {
            'a': 'object',
            'p': iri,
            'x': rdf_arg(first, variables, False, base),
            'y': rdf_arg(second, variables, False, base),
        }
    if tag in (f'{{{SWRL}}}SameIndividualAtom', f'{{{SWRL}}}DifferentIndividualsAtom'):
        same = tag == f'{{{SWRL}}}SameIndividualAtom'
        owner = 'swrl:SameIndividualAtom' if same else 'swrl:DifferentIndividualsAtom'
        args = [
            rdf_arg(child, variables, False, base)
            for child in children(elem)
            if child.tag in (f'{{{SWRL}}}argument1', f'{{{SWRL}}}argument2')
        ]
        if len(args) < 2:
            reject(f'{owner} needs at least two arguments')
        return {'a': 'same' if same else 'different', 'args': args}
    reject(f'unsupported SWRL atom {tag}')


# ---------------------------------------------------------------- reading assembly


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fixture_paths() -> list[str]:
    paths = []
    for path in sorted(FIXTURES.rglob('*')):
        if not path.is_file() or path.name == 'manifest.json':
            continue
        paths.append(path.relative_to(FIXTURES).as_posix())
    return paths


def non_swrl_samples() -> list[tuple[str, bytes]]:
    """Borrow small fixture files from other suites to test for false SWRL claims."""
    samples: list[tuple[str, bytes]] = []
    for suite in ('rif', 'skos', 'r2rml', 'obo-graphs', 'okf'):
        base = REPO / 'tools' / 'fixtures' / suite
        if not base.exists():
            continue
        for path in sorted(base.rglob('*')):
            if not path.is_file() or path.name == 'manifest.json':
                continue
            if path.suffix.lower() not in ('.rif', '.rifps', '.ttl', '.rdf', '.xml', '.json', '.txt', '.md'):
                continue
            data = path.read_bytes()
            if 0 < len(data) <= 60000:
                samples.append((f'{suite}/{path.relative_to(base).as_posix()}', data))
            if len(samples) >= 80:
                break
        if len(samples) >= 80:
            break
    return samples[:80]


def run_node(jobs: list[dict[str, object]], probes: list[tuple[str, bytes]]) -> dict[str, object]:
    probe_jobs = [
        {
            'name': name,
            'fileName': name.rsplit('/', 1)[-1],
            'text': data.decode('utf-8', errors='replace'),
        }
        for name, data in probes
    ]
    payload = json.dumps({'jobs': jobs, 'probes': probe_jobs})
    completed = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=payload,
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise RuntimeError(f'node driver failed: {completed.stderr[-2000:]}')
    return json.loads(completed.stdout)


def rule_from_labels(labels: dict[str, str]) -> dict[str, object]:
    return {
        'head': json.loads(labels.get('swrlHead', '[]')),
        'body': json.loads(labels.get('swrlBody', '[]')),
        'variables': labels.get('swrlVariables', '').split() if labels.get('swrlVariables') else [],
    }


def chunk_violations(text: str, chunks: list[dict[str, object]]) -> dict[str, int]:
    violations = {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
    seen: set[str] = set()
    previous_start = -1
    for chunk in chunks:
        identifier = str(chunk['id'])
        if identifier in seen:
            violations['ids'] += 1
        seen.add(identifier)
        start = int(chunk['span']['start'])
        end = int(chunk['span']['end'])
        if start < 0 or end < start or end > len(text) or text[start:end] != chunk['text']:
            violations['span'] += 1
        if start < previous_start:
            violations['order'] += 1
        previous_start = start
        labels = chunk['labels']
        try:
            json.loads(labels.get('swrlHead', 'null'))
            json.loads(labels.get('swrlBody', 'null'))
        except json.JSONDecodeError:
            violations['labels'] += 1
    return violations


def build_reading() -> dict[str, object]:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    by_path = {entry['path']: entry for entry in manifest['files']}
    paths = fixture_paths()
    texts: dict[str, str] = {}
    jobs: list[dict[str, object]] = []
    for rel in paths:
        texts[rel] = (FIXTURES / rel).read_text(encoding='utf-8')
        jobs.append(
            {
                'name': rel,
                'text': texts[rel],
                'fileName': rel.rsplit('/', 1)[-1],
                'base': f'https://example.org/swrl/{rel}',
                'decode': True,
            }
        )
    non_swrl = non_swrl_samples()
    payload = run_node(jobs, [(name, data) for name, data in non_swrl])
    results = {item['name']: item for item in payload['results']}

    totals: dict[str, int] = {
        'fixtures': len(paths),
        'w3c': sum(1 for p in paths if p.startswith('w3c/')),
        'cases': sum(1 for p in paths if p.startswith('cases/')),
        'probes': sum(1 for p in paths if p.startswith('probes/')),
        'sha256Matches': sum(
            1 for rel in paths if sha256_hex((FIXTURES / rel).read_bytes()) == by_path[rel]['sha256']
        ),
        'decodedFiles': 0,
        'receivedRules': 0,
        'refusals': 0,
        'documentFailures': 0,
        'oracleChecks': 0,
        'oracleEqual': 0,
        'oracleMismatches': 0,
        'syntaxGroupChecks': 0,
        'syntaxGroupEqual': 0,
        'presentationChecks': 0,
        'presentationEqual': 0,
        'namedChecks': 0,
        'namedEqual': 0,
        'upstreamLimitFiles': 0,
        'upstreamLimitMismatches': 0,
        'spanViolations': 0,
        'idViolations': 0,
        'orderViolations': 0,
        'labelViolations': 0,
        'nameHintDetected': 0,
        'contentDetected': 0,
        'noHintClaimedBySwrl': 0,
        'winnerSwrl': 0,
        'winnerMismatches': 0,
        'nonSwrlClaims': 0,
        'probeCount': len(non_swrl),
        'positiveProbeDetected': 0,
        'positiveProbeMismatches': 0,
    }
    tokens: dict[str, int] = {
        'rules': 0,
        'classAtoms': 0,
        'rangeAtoms': 0,
        'objectAtoms': 0,
        'dataAtoms': 0,
        'sameAtoms': 0,
        'differentAtoms': 0,
        'builtinAtoms': 0,
        'variables': 0,
        'individuals': 0,
        'literals': 0,
    }
    records: list[dict[str, object]] = []

    for rel in paths:
        item = results[rel]
        chunks = item['chunks'] or []
        refusals = item['refusals'] or []
        violations = chunk_violations(texts[rel], chunks)
        totals['spanViolations'] += violations['span']
        totals['idViolations'] += violations['ids']
        totals['orderViolations'] += violations['order']
        totals['labelViolations'] += violations['labels']
        no_hint = item['noHint']
        file_hint = item['fileName']
        swrl_no_hint = next((p for p in no_hint if p['formatId'] == 'swrl'), None)
        swrl_hint = next((p for p in file_hint if p['formatId'] == 'swrl'), None)
        if swrl_hint is not None:
            totals['nameHintDetected'] += 1
        if swrl_no_hint is not None:
            totals['contentDetected'] += 1
            totals['noHintClaimedBySwrl'] += 1
        if swrl_hint is not None or swrl_no_hint is not None:
            winner = None
            for probe in no_hint if swrl_no_hint is not None else file_hint:
                if winner is None or probe['confidence'] > winner['confidence']:
                    winner = probe
            totals['winnerSwrl'] += 1 if winner is not None and winner['formatId'] == 'swrl' else 0
            totals['winnerMismatches'] += 0 if winner is not None and winner['formatId'] == 'swrl' else 1
        decoded = bool(chunks)
        if decoded:
            totals['decodedFiles'] += 1
        for refusal in refusals:
            totals['refusals'] += 1
        detail = refusals[0]['detail'] if refusals else None
        if len(chunks) == 0 and len(refusals) == 1 and (
            str(detail).startswith('swrl: xml:') or 'found the end of the document' in str(detail)
        ):
            totals['documentFailures'] += 1
        if rel == 'probes/plain.txt' and swrl_no_hint is not None:
            totals['nonSwrlClaims'] += 1
        for chunk in chunks:
            labels = chunk['labels']
            if labels.get('swrlElement') != 'rule':
                continue
            totals['receivedRules'] += 1
            rule = rule_from_labels(labels)
            for atom in rule['head'] + rule['body']:
                kind = atom['a']
                key = {
                    'class': 'classAtoms',
                    'range': 'rangeAtoms',
                    'object': 'objectAtoms',
                    'data': 'dataAtoms',
                    'same': 'sameAtoms',
                    'different': 'differentAtoms',
                    'builtin': 'builtinAtoms',
                }[kind]
                tokens[key] += 1
                objects = (
                    atom['args']
                    if kind in ('same', 'different', 'builtin')
                    else [atom['x']] if kind in ('class', 'range') else [atom['x'], atom['y']]
                )
                for obj in objects:
                    if obj['t'] == 'v':
                        tokens['variables'] += 1
                    elif obj['t'] == 'i':
                        tokens['individuals'] += 1
                    else:
                        tokens['literals'] += 1
        record: dict[str, object] = {
            'path': rel,
            'chunks': len(chunks),
            'refusals': [str(r['detail']) for r in refusals],
            'failure': detail if not chunks and refusals else None,
            'detected': swrl_no_hint is not None,
            'fileNameHint': swrl_hint is not None,
            'violations': violations,
        }

        # Independent oracle comparison on the files that have an oracle.
        oracle: dict[str, object] | None = None
        if rel.endswith('.swrlx') and rel != 'cases/broken.swrlx':
            try:
                oracle = oracle_xml(texts[rel])
            except ET.ParseError as exc:
                oracle = {'failure': f'xml: {exc}'}
        elif rel.endswith('.owl') and rel.startswith(('w3c/', 'cases/')):
            oracle = rdf_projection(texts[rel], f'https://example.org/swrl/{rel}')
        if oracle is not None:
            totals['oracleChecks'] += 1
            projected = [rule_from_labels(c['labels']) for c in chunks]
            if 'failure' in oracle:
                equal = not chunks and refusals and str(oracle['failure']).startswith('xml:')
            else:
                equal = projected == oracle['rules'] and [str(r['detail']) for r in refusals] == [
                    f'swrl: {message}' for message in oracle['failures']
                ]
                if equal:
                    for chunk in chunks:
                        labels = chunk['labels']
                        if labels.get('swrlSyntax') is None:
                            equal = False
            if equal:
                totals['oracleEqual'] += 1
            else:
                totals['oracleMismatches'] += 1
                record['oracleMismatch'] = {'oracle': oracle, 'projected': projected, 'refusals': record['refusals']}

        records.append(record)

    positives = 0
    positive_mismatches = 0
    for rel in ('probes/arrow.swrl', 'probes/comment.swrlx'):
        item = results[rel]
        detected = next((p for p in item['noHint'] if p['formatId'] == 'swrl'), None)
        if detected is None or detected['confidence'] != 0.96 or len(item['chunks'] or []) != 1:
            positive_mismatches += 1
        else:
            positives += 1
    totals['positiveProbeDetected'] = positives
    totals['positiveProbeMismatches'] = positive_mismatches

    # Three-syntax equality groups (rule names excluded: the human-readable syntax has none).
    for group in SYNTAX_GROUPS:
        baseline = None
        equal = True
        for rel in group:
            projected = [rule_from_labels(c['labels']) for c in results[rel]['chunks'] or []]
            if baseline is None:
                baseline = projected
            elif projected != baseline:
                equal = False
        totals['syntaxGroupChecks'] += 1
        totals['syntaxGroupEqual'] += 1 if equal else 0

    for rel, expected in PRESENTATION_EXPECTED.items():
        projected = [rule_from_labels(c['labels']) for c in results[rel]['chunks'] or []]
        totals['presentationChecks'] += 1
        if projected == expected:
            totals['presentationEqual'] += 1

    for rel, names in EXPECTED_NAMES.items():
        got = [
            (c['labels'] or {}).get('swrlName')
            for c in results[rel]['chunks'] or []
            if (c['labels'] or {}).get('swrlName') is not None
        ]
        totals['namedChecks'] += 1
        if got == names:
            totals['namedEqual'] += 1

    for rel, expected in UPSTREAM_LIMITS.items():
        got = [str(r['detail']) for r in results[rel]['refusals'] or []]
        if any(expected in item for item in got):
            totals['upstreamLimitFiles'] += 1
        else:
            totals['upstreamLimitMismatches'] += 1

    for item in payload['probes']:
        if any(p['formatId'] == 'swrl' for p in item['noHint']) or any(
            p['formatId'] == 'swrl' for p in item['fileName']
        ):
            totals['nonSwrlClaims'] += 1

    tokens['rules'] = totals['receivedRules']
    reading: dict[str, object] = {
        'totals': totals,
        'tokens': tokens,
        'records': records,
        'nonSwrlSample': [name for name, _ in non_swrl],
        'upstreamLimits': UPSTREAM_LIMITS,
        'knownLimits': [
            'The W3C SWRL submission ships no conformance test suite; the corpus is its nine example documents plus the cases authored here.',
            'class descriptions (owl:Restriction, boolean combinations) used as class atom predicates are refused by name, not represented.',
            'The human-readable syntax states atom names as <IRI> or a swrlb: built-in; bare and prefixed OWL names are refused.',
            'A data property atom whose second argument is a variable reads as an object property atom in the human-readable syntax (use XML or RDF).',
            'Rules are read and refused by safeness only; no rule execution, entailment or OWL model checking is performed.',
        ],
    }
    return reading


def passed(reading: dict[str, object]) -> bool:
    totals = reading['totals']
    expected = {
        'fixtures': 32,
        'w3c': 9,
        'cases': 20,
        'probes': 3,
        'sha256Matches': 32,
        'decodedFiles': 21,
        'receivedRules': 25,
        'refusals': 12,
        'documentFailures': 2,
        'oracleChecks': 21,
        'oracleEqual': 21,
        'oracleMismatches': 0,
        'syntaxGroupChecks': 3,
        'syntaxGroupEqual': 3,
        'presentationChecks': 1,
        'presentationEqual': 1,
        'namedChecks': 9,
        'namedEqual': 9,
        'upstreamLimitFiles': 3,
        'upstreamLimitMismatches': 0,
        'spanViolations': 0,
        'idViolations': 0,
        'orderViolations': 0,
        'labelViolations': 0,
        'nameHintDetected': 31,
        'contentDetected': 31,
        'winnerSwrl': 31,
        'winnerMismatches': 0,
        'nonSwrlClaims': 0,
        'positiveProbeDetected': 2,
        'positiveProbeMismatches': 0,
    }
    for key, value in expected.items():
        if totals[key] != value:
            return False
    tokens = reading['tokens']
    for key, value in {
        'rules': 25,
        'classAtoms': 23,
        'rangeAtoms': 1,
        'objectAtoms': 45,
        'dataAtoms': 15,
        'sameAtoms': 3,
        'differentAtoms': 3,
        'builtinAtoms': 4,
        'variables': 151,
        'individuals': 3,
        'literals': 10,
    }.items():
        if tokens[key] != value:
            return False
    return True


def render(reading: dict[str, object]) -> str:
    totals = reading['totals']
    tokens = reading['tokens']
    lines = [
        (
            f"fixtures {totals['fixtures']} (w3c {totals['w3c']}, cases {totals['cases']}, "
            f"probes {totals['probes']}): sha256 matches {totals['sha256Matches']}/{totals['fixtures']}"
        ),
        (
            f"decoded files {totals['decodedFiles']}, rules {totals['receivedRules']}, refusals "
            f"{totals['refusals']}, document failures {totals['documentFailures']}"
        ),
        (
            f"oracle equal {totals['oracleEqual']}/{totals['oracleChecks']}, syntax groups "
            f"{totals['syntaxGroupEqual']}/{totals['syntaxGroupChecks']}, presentation expected "
            f"{totals['presentationEqual']}/{totals['presentationChecks']}, named rules "
            f"{totals['namedEqual']}/{totals['namedChecks']}, upstream limits "
            f"{totals['upstreamLimitFiles']} (mismatches {totals['upstreamLimitMismatches']})"
        ),
        (
            f"span violations {totals['spanViolations']}, id {totals['idViolations']}, order "
            f"{totals['orderViolations']}, labels {totals['labelViolations']}"
        ),
        (
            f"detection: name hint {totals['nameHintDetected']}, content {totals['contentDetected']}, "
            f"swrl wins {totals['winnerSwrl']} (mismatches {totals['winnerMismatches']}), non-swrl "
            f"claims {totals['nonSwrlClaims']} of {totals['probeCount']}, positive probes "
            f"{totals['positiveProbeDetected']}/2 (mismatches {totals['positiveProbeMismatches']})"
        ),
        (
            f"atoms: class {tokens['classAtoms']}, range {tokens['rangeAtoms']}, object "
            f"{tokens['objectAtoms']}, data {tokens['dataAtoms']}, same {tokens['sameAtoms']}, "
            f"different {tokens['differentAtoms']}, builtin {tokens['builtinAtoms']}"
        ),
        (
            f"terms: variables {tokens['variables']}, individuals {tokens['individuals']}, literals "
            f"{tokens['literals']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='SWRL read-back suite')
    parser.add_argument('--write', metavar='PATH', help='write the reading JSON to PATH')
    parser.add_argument('--json', action='store_true', help='print the reading JSON')
    args = parser.parse_args()
    reading = build_reading()
    if args.json:
        print(json.dumps(reading, indent=1, ensure_ascii=False))
    else:
        print(render(reading))
    if args.write:
        out = Path(args.write)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(reading, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
    return 0 if passed(reading) else 1


if __name__ == '__main__':
    sys.exit(main())
