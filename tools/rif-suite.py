#!/usr/bin/env python3
"""Structural read-back for the `rif` input decoding over the W3C RIF Core test suite.

The W3C RIF Working Group published the Core Dialect test cases (v1.22) with the Core
Recommendation (2013-02-05). The archive carries 46 test cases across five classes
(PositiveSyntaxTest, NegativeSyntaxTest, PositiveEntailmentTest, NegativeEntailmentTest,
ImportRejectionTest), each with a RIF/XML document, a Presentation Syntax document, the
RIF/XML test metadata and, for the import-combination cases, RDF/OWL import documents. This
script reads that corpus back through the built `cortex-io` registry and checks it the way the
other suites do:

1. **Reference corpus.** `tools/fixtures/rif/` carries all 245 files (80 `.rif` XML documents,
   80 `.rifps` Presentation Syntax documents, 46 metadata `.xml` cases, 38 import `.rdf`/`.ttl`/
   `.owl` documents and `VERSION.txt`) and `manifest.json` records the archive URL, the archive
   SHA-256 and each file's size and SHA-256.
2. **Independent projection.** Python's `xml.etree.ElementTree` (expat) parses every `.rif`
   document — internal DTD entities resolved by the XML parser itself — and projects it into the
   canonical formula tree the adapter's labels carry (`rifElement`, `rifQuantifier`,
   `rifVariables`, `rifHead`/`rifBody`/`rifFormula`); the chunk labels are compared as JSON
   values. For Presentation Syntax documents the directive labels are compared with a regex
   projection of the `Prefix`/`Base`/`Import` directives, the sentence labels with the oracle of
   the sibling `.rif` document, and bare conclusion fragments (which the W3C harness reads inside
   the premise's prefix scope) are composed with the sibling premise's directive block before the
   comparison. Two upstream XML authoring quirks in the official distribution (five decimal
   lexical forms typed `xs:integer` in `Builtins_Time-premise.rif`, two double-encoded strings in
   `Builtins_String-premise.rif`) are recorded by name rather than silently normalised.
3. **Chunk contract.** Every decoded document is checked for unique ids, in-bounds code-point
   spans, `text` equal to the source slice, ascending spans and parseable JSON labels.
4. **Negative and refusal cases.** The three NegativeSyntaxTest inputs must be refused by name
   with no sentence chunk in both concrete syntaxes; the eleven import-only documents decode to a
   directives chunk with their imports and no sentence; fragments whose prefixes no sibling
   document declares are refused with `undeclared prefix`.
5. **Detection matrix.** Every `.rif`/`.rifps` file must be detected as `rif` by `.rifps`/`.rif`
   name (0.97) and synthetic histogram probes; content detection (0.96) is recorded per file for
   the documents that open with `Document(` or a RIF root element, while bare presentation
   fragments stay undetected by content; positive probes (a Presentation document after a leading
   comment, a bare `Polarity`/`Formula` root) are detected at 0.96, and negative probes
   (test-vocabulary XML, foreign XML, plain presentation fragment, plain text) must not be claimed.

The reading is written to JSON so `tools/__tests__/test_rif_suite.py` can pin it against the copy
committed in `cortex-docs/evidence/rif.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'rif'
RIF_NS = 'http://www.w3.org/2007/rif#'
TEST_NS = 'http://www.w3.org/2009/10/rif-test#'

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
const resolved = registry.resolve('rif', '1');
const decoded = input.jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const probes = {
    noHint: probeOf(bytes, {}),
    fileName: probeOf(bytes, { fileName: job.fileName }),
    rifxmlHint: probeOf(bytes, { fileName: 'probe.rifxml' }),
    formatHint: probeOf(bytes, { formatHint: 'RIF' }),
  };
  if (!job.decode) return { key: job.key, probes };
  if (!resolved.ok) return { key: job.key, resolveFailure: resolved.refusal, probes };
  const outcome = resolved.value.decoder.decode(
    { ref: { uri: job.uri, tenant: 'T', workspace: 'W' }, bytes },
    { sourceHash: 'h', graph: 'g' },
  );
  return {
    key: job.key,
    probes,
    chunks: outcome.chunks.map((chunk) => ({
      id: chunk.id,
      kind: chunk.kind,
      span: chunk.span,
      text: chunk.text,
      labels: chunk.labels ?? {},
    })),
    refusals: outcome.refusals,
  };
});
process.stdout.write(
  JSON.stringify({ detectorOrder: registry.detectors().map((detector) => detector.id), decoded }),
);
"""

SYNTHETIC = [
    (
        'metadataXml',
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<PositiveEntailmentTest xmlns="http://www.w3.org/2009/10/rif-test#">'
        '<purpose>t</purpose><Presentation><![CDATA[Prefix(rif <http://www.w3.org/2007/rif#>)\n'
        'Document(Group())]]></Presentation></PositiveEntailmentTest>',
        'case.xml',
    ),
    (
        'foreignDocumentXml',
        '<Document xmlns="urn:example:other"><payload/></Document>',
        'other.xml',
    ),
    (
        'plainPsFragment',
        '<http://example.org/p>(1)',
        'fragment.txt',
    ),
    (
        'plainText',
        'hello world',
        'notes.txt',
    ),
]

POSITIVE_PROBES = [
    (
        'commentedPresentation',
        '(* a RIF rule *) Document(Group(<http://example.org/p>(1)))',
        'rules.txt',
    ),
    (
        'bareXmlFormulaRoot',
        '<Atom xmlns="http://www.w3.org/2007/rif#">'
        '<op><Const type="&rif;local">p</Const></op>'
        '<args><Const type="&rif;local">1</Const></args>'
        '</Atom>',
        'atom.rif',
    ),
]

# The three NegativeSyntaxTest inputs: every one must be refused by name with no sentence chunk.
NEGATIVE_SYNTAX = {
    'Core_NonSafeness': 'not safe',
    'Core_NonSafeness_2': 'not safe',
    'No_free_variables': 'free variable ?price',
}

# The two upstream XML authoring quirks in the official distribution, keyed by the `.rif` path.
UPSTREAM_QUIRKS = {
    'Approved/PositiveEntailmentTest/Builtins_Time/Builtins_Time-premise.rif': (
        'five decimal lexical forms (12.5, 2.3, 1.5, -2.5, 2.1) are typed &xs;integer in the XML '
        'distribution while the Presentation Syntax writes decimal literals, which RIF-DTB maps '
        'to xs:decimal'
    ),
    'Approved/PositiveEntailmentTest/Builtins_String/Builtins_String-premise.rif': (
        'two string constants are double-encoded in the XML distribution (bÃ©bÃ© where the '
        'Presentation Syntax has bébé)'
    ),
}

PREFIX_RE = re.compile(r'Prefix\(\s*([A-Za-z][A-Za-z0-9_]*)\s*<([^>]*)>\s*\)')
BASE_RE = re.compile(r'Base\(\s*<([^>]*)>\s*\)')
IMPORT_RE = re.compile(r'Import\(\s*<([^>]*)>\s*(?:<([^>]*)>\s*)?\)')
def document_open_end(text: str) -> int | None:
    """The offset just past `Document(`, skipping leading whitespace and `(* ... *)` comments.

    A linear scan rather than a regex: the equivalent pattern nested lazy quantifiers and
    backtracked exponentially on probes like `(*)(*)(*)...` (CodeQL py/redos).
    """
    index = 0
    length = len(text)
    while True:
        while index < length and text[index].isspace():
            index += 1
        if text.startswith('(*', index):
            end = text.find('*)', index + 2)
            if end == -1:
                return None
            index = end + 2
            continue
        break
    if not text.startswith('Document', index):
        return None
    index += len('Document')
    while index < length and text[index].isspace():
        index += 1
    if index < length and text[index] == '(':
        return index + 1
    return None

PREAMBLE = re.compile(r'Document\s*\(([\s\S]*?)\bGroup\s*\(')


def local(tag: str) -> str:
    """The local name of an ElementTree tag, namespace and prefix removed."""
    return tag.rsplit('}', 1)[-1].rsplit(':', 1)[-1]


def text_of(element: ET.Element) -> str:
    """The text nodes directly under an element (child element text excluded)."""
    return (element.text or '') + ''.join(child.tail or '' for child in element)


def elements(element: ET.Element) -> list[ET.Element]:
    return [child for child in element if isinstance(child.tag, str)]


def named(element: ET.Element, name: str) -> ET.Element | None:
    return next((child for child in elements(element) if local(child.tag) == name), None)


def required(element: ET.Element, name: str, owner: str) -> ET.Element:
    child = named(element, name)
    if child is None:
        raise ValueError(f'<{owner}> needs a <{name}> child')
    return child


def wrapped(element: ET.Element, name: str, owner: str) -> ET.Element:
    wrapper = required(element, name, owner)
    inner = elements(wrapper)
    if not inner:
        raise ValueError(f'<{name}> of <{owner}> needs a child')
    return inner[0]


def xml_term(element: ET.Element) -> dict[str, object]:
    name = local(element.tag)
    if name == 'Var':
        return {'t': 'v', 'n': text_of(element).strip()}
    if name == 'Const':
        kind = element.attrib.get('type')
        if kind is None:
            raise ValueError('<Const> needs a type attribute')
        return {'t': 'c', 'v': text_of(element), 'd': kind}
    if name == 'List':
        items = elements(required(element, 'items', 'List'))
        return {'t': 'l', 'i': [xml_term(item) for item in items]}
    if name == 'External':
        call = xml_call(wrapped(element, 'content', 'External'))
        return {'t': 'call', 'op': call['op'], 'a': call['a']}
    raise ValueError(f'unsupported RIF term element <{name}>')


def xml_call(element: ET.Element) -> dict[str, object]:
    op = xml_term(wrapped(element, 'op', local(element.tag)))
    args_element = named(element, 'args')
    args = [] if args_element is None else [xml_term(item) for item in elements(args_element)]
    return {'op': op, 'a': args}


def xml_formula(element: ET.Element) -> dict[str, object]:
    node = element
    while local(node.tag) == 'formula':
        inner = elements(node)
        if not inner:
            raise ValueError('<formula> needs a formula child')
        node = inner[0]
    name = local(node.tag)
    if name == 'Atom' or name == 'External':
        content = wrapped(node, 'content', 'External') if name == 'External' else node
        call = xml_call(content)
        return {'k': 'atom' if name == 'Atom' else 'ext', 'op': call['op'], 'a': call['a']}
    if name == 'Frame':
        obj = xml_term(wrapped(node, 'object', 'Frame'))
        slots: list[list[dict[str, object]]] = []
        for slot in elements(node):
            if local(slot.tag) != 'slot':
                continue
            pair = elements(slot)
            if len(pair) != 2:
                raise ValueError('<slot> needs a key and a value')
            slots.append([xml_term(pair[0]), xml_term(pair[1])])
        return {'k': 'frame', 'o': obj, 's': slots}
    if name == 'Equal':
        return {
            'k': 'eq',
            'l': xml_term(wrapped(node, 'left', 'Equal')),
            'r': xml_term(wrapped(node, 'right', 'Equal')),
        }
    if name == 'Member':
        return {
            'k': 'member',
            'o': xml_term(wrapped(node, 'instance', 'Member')),
            'c': xml_term(wrapped(node, 'class', 'Member')),
        }
    if name == 'And' or name == 'Or':
        parts = [
            xml_formula(child)
            for child in elements(node)
            if local(child.tag) != 'meta'
        ]
        return {'k': 'and' if name == 'And' else 'or', 'p': parts}
    if name == 'Implies':
        return {
            'k': 'implies',
            'h': xml_formula(wrapped(node, 'then', 'Implies')),
            'b': xml_formula(wrapped(node, 'if', 'Implies')),
        }
    if name == 'Forall' or name == 'Exists':
        variables: list[str] = []
        for child in elements(node):
            if local(child.tag) != 'declare':
                continue
            variable = named(child, 'Var')
            if variable is not None:
                variables.append(text_of(variable).strip())
        inner = xml_formula(wrapped(node, 'formula', name))
        return {'k': 'forall' if name == 'Forall' else 'exists', 'v': variables, 'f': inner}
    raise ValueError(f'unsupported RIF formula element <{name}>')


def xml_sentence(element: ET.Element) -> dict[str, object]:
    name = local(element.tag)
    if name == 'Forall' or name == 'Exists':
        variables: list[str] = []
        for child in elements(element):
            if local(child.tag) != 'declare':
                continue
            variable = named(child, 'Var')
            if variable is not None:
                variables.append(text_of(variable).strip())
        inner = xml_formula(wrapped(element, 'formula', name))
        quantifier = 'forall' if name == 'Forall' else 'exists'
        if inner['k'] == 'implies':
            return {
                'element': 'rule',
                'quantifier': quantifier,
                'variables': variables,
                'head': inner['h'],
                'body': inner['b'],
            }
        return {
            'element': 'fact',
            'quantifier': quantifier,
            'variables': variables,
            'formula': inner,
        }
    formula = xml_formula(element)
    if formula['k'] == 'implies':
        return {
            'element': 'rule',
            'quantifier': 'none',
            'variables': [],
            'head': formula['h'],
            'body': formula['b'],
        }
    return {'element': 'fact', 'quantifier': 'none', 'variables': [], 'formula': formula}


def oracle(text: str) -> tuple[list[dict[str, object]], list[dict[str, object]]]:
    """Project a RIF/XML document into its imports and canonical sentences."""
    root = ET.fromstring(text)
    imports: list[dict[str, object]] = []
    sentences: list[dict[str, object]] = []
    if local(root.tag) == 'Document':
        for child in elements(root):
            name = local(child.tag)
            if name == 'directive':
                for part in elements(child):
                    if local(part.tag) != 'Import':
                        continue
                    location = named(part, 'location')
                    if location is None:
                        raise ValueError('<Import> needs a <location>')
                    record: dict[str, object] = {'location': text_of(location).strip()}
                    profile = named(part, 'profile')
                    if profile is not None:
                        record['profile'] = text_of(profile).strip()
                    imports.append(record)
                continue
            if name != 'payload':
                continue
            group = named(child, 'Group')
            if group is None:
                continue
            for sentence in elements(group):
                if local(sentence.tag) != 'sentence':
                    continue
                inner = elements(sentence)
                if not inner:
                    raise ValueError('<sentence> needs a formula')
                sentences.append(xml_sentence(inner[0]))
    else:
        sentences.append(xml_sentence(root))
    return imports, sentences


def json_text(value: object) -> str:
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False)


def sentence_from_labels(labels: dict[str, str]) -> dict[str, object]:
    """Rebuild the projected sentence the decoder wrote into a chunk's labels."""
    result: dict[str, object] = {
        'element': labels.get('rifElement'),
        'quantifier': labels.get('rifQuantifier'),
        'variables': labels.get('rifVariables', '').split(' ') if labels.get('rifVariables') else [],
    }
    if 'rifHead' in labels:
        result['head'] = json.loads(labels['rifHead'])
    if 'rifBody' in labels:
        result['body'] = json.loads(labels['rifBody'])
    if 'rifFormula' in labels:
        result['formula'] = json.loads(labels['rifFormula'])
    return result


def ps_directives(text: str) -> tuple[list[dict[str, str]], str | None, list[dict[str, str]]]:
    """Project the Prefix/Base/Import directives a Presentation Syntax text declares."""
    prefixes = [
        {'name': name, 'iri': iri} for name, iri in PREFIX_RE.findall(text)
    ]
    base_match = BASE_RE.search(text)
    imports: list[dict[str, str]] = []
    for location, profile in IMPORT_RE.findall(text):
        record: dict[str, str] = {'location': location}
        if profile:
            record['profile'] = profile
        imports.append(record)
    return prefixes, (base_match.group(1) if base_match else None), imports


def formats_of(probes: list[dict[str, object]]) -> list[dict[str, object]]:
    return [
        {'id': entry['id'], 'formatId': entry['formatId'], 'confidence': entry['confidence']}
        for entry in probes
    ]


def detection_of(probes: dict[str, object]) -> dict[str, object]:
    def hit(key: str) -> dict[str, object] | None:
        return next(
            (entry for entry in formats_of(probes[key]) if entry['formatId'] == 'rif'),  # type: ignore[index]
            None,
        )

    content = hit('noHint')
    by_name = hit('fileName')
    by_rifxml = hit('rifxmlHint')
    by_hint = hit('formatHint')
    return {
        'byContent': content is not None,
        'contentConfidence': content['confidence'] if content else None,
        'byName': by_name is not None,
        'nameConfidence': by_name['confidence'] if by_name else None,
        'byRifxmlExtension': by_rifxml is not None,
        'byFormatHint': by_hint is not None,
        'noHint': formats_of(probes['noHint']),  # type: ignore[index]
        'fileName': formats_of(probes['fileName']),  # type: ignore[index]
    }


def run_node(jobs: list[dict[str, object]]) -> dict[str, object]:
    completed = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=json.dumps({'jobs': jobs}),
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise RuntimeError(f'node driver failed: {completed.stderr[-2000:]}')
    return json.loads(completed.stdout)


def chunk_contract(text: str, chunks: list[dict[str, object]]) -> int:
    """Count span-contract violations: unique ids, in-bounds code-point slices, ascending spans."""
    violations = 0
    seen: set[str] = set()
    previous = 0
    for chunk in chunks:
        span = chunk['span']
        start = span['start']  # type: ignore[index]
        end = span['end']  # type: ignore[index]
        if not (isinstance(start, int) and isinstance(end, int) and 0 <= start <= end <= len(text)):
            violations += 1
            continue
        if text[start:end] != chunk['text']:
            violations += 1
        if start < previous:
            violations += 1
        previous = end
        chunk_id = str(chunk['id'])
        if chunk_id in seen:
            violations += 1
        seen.add(chunk_id)
    return violations


def document_inner(premise_text: str) -> str | None:
    """The text between the outer `Document(` parentheses, quotes and comments respected."""
    start = document_open_end(premise_text)
    if start is None:
        return None
    depth = 1
    index = start
    length = len(premise_text)
    while index < length:
        char = premise_text[index]
        if char == '"':
            index += 1
            while index < length and premise_text[index] != '"':
                index += 2 if premise_text[index] == '\\' else 1
            index += 1
            continue
        if char == '(' and premise_text[index:index + 2] == '(*':
            end = premise_text.find('*)', index + 2)
            if end == -1:
                return None
            index = end + 2
            continue
        if char == '(':
            depth += 1
        elif char == ')':
            depth -= 1
            if depth == 0:
                return premise_text[start:index]
        index += 1
    return None


def compose_fragment(premise_text: str, fragment: str) -> str | None:
    """Read a bare Presentation fragment inside the premise document's directive scope."""
    match = PREAMBLE.search(premise_text)
    if match is not None:
        directives = match.group(1)
    else:
        inner = document_inner(premise_text)
        if inner is None:
            return None
        directives = inner
    return f'Document(\n{directives}\nGroup(\n{fragment}\n))\n'


def build_reading() -> dict[str, object]:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text())
    entries = manifest['files']
    kinds: dict[str, int] = {}
    sha_matches = 0
    for entry in entries:
        data = (FIXTURES / entry['path']).read_bytes()
        sha_matches += 1 if hashlib.sha256(data).hexdigest() == entry['sha256'] else 0
        kinds[entry['kind']] = kinds.get(entry['kind'], 0) + 1

    by_path = {entry['path']: entry for entry in entries}
    xml_paths = sorted(path for path, entry in by_path.items() if entry['kind'] == 'xml')
    ps_paths = sorted(path for path, entry in by_path.items() if entry['kind'] == 'presentation')
    other_paths = sorted(
        path for path, entry in by_path.items() if entry['kind'] in ('metadata', 'import', 'version')
    )

    jobs: list[dict[str, object]] = []
    job_texts: dict[str, str] = {}
    for path in xml_paths + ps_paths:
        text = (FIXTURES / path).read_text(encoding='utf-8')
        job_texts[path] = text
        jobs.append(
            {
                'key': path,
                'fileName': Path(path).name,
                'uri': f'http://example.org/{Path(path).name}',
                'text': text,
                'decode': True,
            }
        )
    # Composed Presentation fragments: a bare sentence read inside the sibling premise's scope.
    for path in ps_paths:
        text = job_texts[path]
        if document_open_end(text) is not None:
            continue
        sibling_dir = Path(path).parent
        premise = next(
            (
                name
                for name in sorted(p.name for p in (FIXTURES / sibling_dir).glob('*-premise.rifps'))
                if name != Path(path).name
            ),
            None,
        )
        if premise is None:
            continue
        composed = compose_fragment(
            (FIXTURES / sibling_dir / premise).read_text(encoding='utf-8'), text
        )
        if composed is None:
            continue
        key = f'{path}#mended'
        job_texts[key] = composed
        jobs.append(
            {
                'key': key,
                'fileName': 'composed.rifps',
                'uri': 'http://example.org/composed',
                'text': composed,
                'decode': True,
            }
        )
    for path in other_paths:
        text = (FIXTURES / path).read_text(encoding='utf-8', errors='replace')
        jobs.append(
            {
                'key': path,
                'fileName': Path(path).name,
                'uri': f'http://example.org/{Path(path).name}',
                'text': text,
                'decode': False,
            }
        )
    for name, text, file_name in SYNTHETIC:
        key = f'synthetic/{name}'
        jobs.append(
            {
                'key': key,
                'fileName': file_name,
                'uri': f'http://example.org/{file_name}',
                'text': text,
                'decode': False,
            }
        )
    for name, text, file_name in POSITIVE_PROBES:
        key = f'positive/{name}'
        jobs.append(
            {
                'key': key,
                'fileName': file_name,
                'uri': f'http://example.org/{file_name}',
                'text': text,
                'decode': False,
            }
        )

    result = run_node(jobs)
    decoded = {item['key']: item for item in result['decoded']}  # type: ignore[index]
    detector_order = result['detectorOrder']

    totals = {
        'fixtures': len(entries),
        'sha256Matches': sha_matches,
        'xmlFiles': len(xml_paths),
        'presentationFiles': len(ps_paths),
        'xmlDecoded': 0,
        'xmlImportOnly': 0,
        'xmlRefusedNegative': 0,
        'xmlBareRoots': 0,
        'xmlSentenceChunks': 0,
        'xmlSentencesEqual': 0,
        'xmlItemsEqual': 0,
        'xmlSpanViolations': 0,
        'presentationDocuments': 0,
        'presentationFragments': 0,
        'presentationDecoded': 0,
        'presentationMended': 0,
        'presentationMendedEqual': 0,
        'presentationUndeclared': 0,
        'presentationRefusedNegative': 0,
        'presentationDirectiveChecks': 0,
        'presentationDirectiveMismatches': 0,
        'presentationSpanViolations': 0,
        'negativeCases': 0,
        'negativeRefusedBothSyntaxes': 0,
        'quirkMismatches': 0,
        'upstreamQuirkFiles': 0,
        'contentDetected': 0,
        'contentDetectedDocuments': 0,
        'contentDetectedFragments': 0,
        'nameHintDetected': 0,
        'rifxmlExtensionDetected': 0,
        'formatHintDetected': 0,
        'nonRifClaims': 0,
        'syntheticClaims': 0,
        'positiveProbeDetected': 0,
        'positiveProbeMismatches': 0,
        'refusals': 0,
    }
    tokens = {
        'constants': 0,
        'variables': 0,
        'lists': 0,
        'calls': 0,
        'atoms': 0,
        'externalFormulas': 0,
        'frames': 0,
        'equalities': 0,
        'members': 0,
        'conjunctions': 0,
        'disjunctions': 0,
        'implications': 0,
        'quantifiedFormulas': 0,
        'rules': 0,
        'facts': 0,
        'quantifiedSentences': 0,
    }

    def count_formula(formula: dict[str, object]) -> None:
        kind = formula['k']
        if kind == 'atom':
            tokens['atoms'] += 1
            count_term(formula['op'])  # type: ignore[arg-type]
            for arg in formula['a']:  # type: ignore[union-attr]
                count_term(arg)
        elif kind == 'ext':
            tokens['externalFormulas'] += 1
            count_term(formula['op'])  # type: ignore[arg-type]
            for arg in formula['a']:  # type: ignore[union-attr]
                count_term(arg)
        elif kind == 'frame':
            tokens['frames'] += 1
            count_term(formula['o'])  # type: ignore[arg-type]
            for pair in formula['s']:  # type: ignore[union-attr]
                count_term(pair[0])
                count_term(pair[1])
        elif kind == 'eq':
            tokens['equalities'] += 1
            count_term(formula['l'])  # type: ignore[arg-type]
            count_term(formula['r'])  # type: ignore[arg-type]
        elif kind == 'member':
            tokens['members'] += 1
            count_term(formula['o'])  # type: ignore[arg-type]
            count_term(formula['c'])  # type: ignore[arg-type]
        elif kind == 'and' or kind == 'or':
            tokens['conjunctions' if kind == 'and' else 'disjunctions'] += 1
            for part in formula['p']:  # type: ignore[union-attr]
                count_formula(part)
        elif kind == 'implies':
            tokens['implications'] += 1
            count_formula(formula['h'])  # type: ignore[arg-type]
            count_formula(formula['b'])  # type: ignore[arg-type]
        elif kind == 'forall' or kind == 'exists':
            tokens['quantifiedFormulas'] += 1
            count_formula(formula['f'])  # type: ignore[arg-type]

    def count_term(term: dict[str, object]) -> None:
        kind = term['t']
        if kind == 'c':
            tokens['constants'] += 1
        elif kind == 'v':
            tokens['variables'] += 1
        elif kind == 'l':
            tokens['lists'] += 1
            for item in term['i']:  # type: ignore[union-attr]
                count_term(item)
        elif kind == 'call':
            tokens['calls'] += 1
            count_term(term['op'])  # type: ignore[arg-type]
            for arg in term['a']:  # type: ignore[union-attr]
                count_term(arg)

    def count_sentence(sentence: dict[str, object]) -> None:
        if sentence['element'] == 'rule':
            tokens['rules'] += 1
            count_formula(sentence['head'])  # type: ignore[arg-type]
            count_formula(sentence['body'])  # type: ignore[arg-type]
        else:
            tokens['facts'] += 1
            count_formula(sentence['formula'])  # type: ignore[arg-type]
        if sentence['quantifier'] != 'none':
            tokens['quantifiedSentences'] += 1

    xml_records: list[dict[str, object]] = []
    for path in xml_paths:
        item = decoded[path]
        if 'resolveFailure' in item:
            raise RuntimeError(f'{path}: resolve failed: {item["resolveFailure"]}')
        text = job_texts[path]
        chunks = item['chunks']
        refusals = item['refusals']
        detection = detection_of(item['probes'])
        case_name = Path(path).parent.name
        case_kind = Path(path).parent.parent.name
        is_negative = case_kind == 'NegativeSyntaxTest'
        violations = chunk_contract(text, chunks)
        totals['xmlSpanViolations'] += violations
        totals['refusals'] += len(refusals)
        totals['contentDetected'] += 1 if detection['byContent'] else 0
        totals['nameHintDetected'] += 1 if detection['byName'] else 0
        totals['rifxmlExtensionDetected'] += 1 if detection['byRifxmlExtension'] else 0
        totals['formatHintDetected'] += 1 if detection['byFormatHint'] else 0
        if is_negative:
            expected = NEGATIVE_SYNTAX[case_name]
            matched = any(expected in refusal['detail'] for refusal in refusals)
            sentence_chunks = [chunk for chunk in chunks if chunk['id'] != 'directives']
            refused = matched and not sentence_chunks
            totals['xmlRefusedNegative'] += 1 if refused else 0
            xml_records.append(
                {
                    'path': path,
                    'bytes': by_path[path]['bytes'],
                    'negative': True,
                    'expectedRefusal': expected,
                    'refusedAsExpected': refused,
                    'chunks': len(chunks),
                    'refusals': refusals,
                    'spanContractViolations': violations,
                    'detection': detection,
                }
            )
            continue
        if refusals:
            raise RuntimeError(f'{path}: unexpected refusal {refusals!r}')
        imports, sentences = oracle(text)
        if local(ET.fromstring(text).tag) != 'Document':
            totals['xmlBareRoots'] += 1
        sentence_chunks = [chunk for chunk in chunks if chunk['id'] != 'directives']
        directive_chunks = [chunk for chunk in chunks if chunk['id'] == 'directives']
        projected = [sentence_from_labels(chunk['labels']) for chunk in sentence_chunks]
        ids_ok = [chunk['id'] for chunk in sentence_chunks] == [
            f'sentence-{index + 1}' for index in range(len(sentence_chunks))
        ]
        labels_equal = projected == sentences and len(sentence_chunks) == len(sentences)
        if imports:
            directives_ok = len(directive_chunks) == 1 and json.loads(
                directive_chunks[0]['labels'].get('rifImports', '[]')
            ) == imports
        else:
            directives_ok = len(directive_chunks) == 0
        syntax_ok = all(chunk['labels'].get('rifSyntax') == 'xml' for chunk in chunks)
        sentence_count_ok = len(sentence_chunks) == len(sentences)
        totals['xmlDecoded'] += 1
        totals['xmlSentenceChunks'] += len(sentence_chunks)
        totals['xmlSentencesEqual'] += 1 if labels_equal else 0
        totals['xmlItemsEqual'] += 1 if labels_equal and ids_ok and directives_ok and syntax_ok else 0
        if sentences == [] and imports:
            totals['xmlImportOnly'] += 1
        for sentence in sentences:
            count_sentence(sentence)
        xml_records.append(
            {
                'path': path,
                'bytes': by_path[path]['bytes'],
                'imports': imports,
                'sentences': len(sentences),
                'chunks': len(chunks),
                'labelsEqual': labels_equal,
                'directivesEqual': directives_ok,
                'idsSequential': ids_ok,
                'syntaxLabel': syntax_ok,
                'spanContractViolations': violations,
                'detection': detection,
            }
        )

    # Presentation Syntax: documents, composed fragments and bare fragments.
    ps_records: list[dict[str, object]] = []
    for path in ps_paths:
        text = job_texts[path]
        case_name = Path(path).parent.name
        case_kind = Path(path).parent.parent.name
        sibling = path[:-2] if path.endswith('.rifps') else path
        is_document = document_open_end(text) is not None
        item = decoded[path]
        if 'resolveFailure' in item:
            raise RuntimeError(f'{path}: resolve failed: {item["resolveFailure"]}')
        chunks = item['chunks']
        refusals = item['refusals']
        detection = detection_of(item['probes'])
        violations = chunk_contract(text, chunks)
        totals['presentationSpanViolations'] += violations
        totals['contentDetected'] += 1 if detection['byContent'] else 0
        totals['nameHintDetected'] += 1 if detection['byName'] else 0
        totals['rifxmlExtensionDetected'] += 1 if detection['byRifxmlExtension'] else 0
        totals['formatHintDetected'] += 1 if detection['byFormatHint'] else 0
        if is_document:
            totals['presentationDocuments'] += 1
        else:
            totals['presentationFragments'] += 1
        totals['refusals'] += len(refusals)

        if case_kind == 'NegativeSyntaxTest':
            expected = NEGATIVE_SYNTAX[case_name]
            matched = any(expected in refusal['detail'] for refusal in refusals)
            sentence_chunks = [chunk for chunk in chunks if chunk['id'] != 'directives']
            refused = matched and not sentence_chunks
            totals['presentationRefusedNegative'] += 1 if refused else 0
            ps_records.append(
                {
                    'path': path,
                    'bytes': by_path[path]['bytes'],
                    'negative': True,
                    'expectedRefusal': expected,
                    'refusedAsExpected': refused,
                    'chunks': len(chunks),
                    'refusals': refusals,
                    'spanContractViolations': violations,
                    'detection': detection,
                }
            )
            continue

        parse_failed = not chunks and bool(refusals)
        if parse_failed:
            detail = str(refusals[0]['detail'])
            mended = decoded.get(f'{path}#mended')
            if mended is not None and mended['chunks']:
                composed = job_texts[f'{path}#mended']
                composed_violations = chunk_contract(composed, mended['chunks'])
                totals['presentationMended'] += 1
                totals['presentationSpanViolations'] += composed_violations
                mended_chunks = mended['chunks']
                sentence_chunks = [chunk for chunk in mended_chunks if chunk['id'] != 'directives']
                if sibling in by_path:
                    _, sentences = oracle(job_texts[sibling])
                    projected = [sentence_from_labels(chunk['labels']) for chunk in sentence_chunks]
                    equal = projected == sentences and len(sentence_chunks) == len(sentences)
                else:
                    equal = False
                totals['presentationMendedEqual'] += 1 if equal else 0
                prefixes, base, imports = ps_directives(composed)
                directive_chunks = [c for c in mended_chunks if c['id'] == 'directives']
                if directive_chunks:
                    labels = directive_chunks[0]['labels']
                    directive_ok = (
                        json.loads(labels.get('rifPrefixes', '[]')) == prefixes
                        and labels.get('rifBase') == (base if base is not None else None)
                        and (not imports or json.loads(labels.get('rifImports', '[]')) == imports)
                    )
                    totals['presentationDirectiveChecks'] += 1
                    totals['presentationDirectiveMismatches'] += 0 if directive_ok else 1
                ps_records.append(
                    {
                        'path': path,
                        'bytes': by_path[path]['bytes'],
                        'document': False,
                        'fragment': True,
                        'directFailure': detail,
                        'mended': True,
                        'sentences': len(sentence_chunks),
                        'sentencesEqual': equal,
                        'composedSpanViolations': composed_violations,
                        'detection': detection,
                    }
                )
                continue
            if mended is not None and mended['refusals']:
                detail = str(mended['refusals'][0]['detail'])
            if detail.startswith('rif: undeclared prefix'):
                totals['presentationUndeclared'] += 1
                ps_records.append(
                    {
                        'path': path,
                        'bytes': by_path[path]['bytes'],
                        'document': False,
                        'fragment': True,
                        'directFailure': detail,
                        'mended': False,
                        'detection': detection,
                    }
                )
                continue
            raise RuntimeError(f'{path}: unexpected presentation failure {detail!r}')
        if refusals:
            raise RuntimeError(f'{path}: unexpected refusals {refusals!r}')

        sentence_chunks = [chunk for chunk in chunks if chunk['id'] != 'directives']
        directive_chunks = [chunk for chunk in chunks if chunk['id'] == 'directives']
        prefixes, base, imports = ps_directives(text)
        directive_ok = True
        if is_document:
            labels = directive_chunks[0]['labels'] if directive_chunks else {}
            directive_ok = (
                json.loads(labels.get('rifPrefixes', '[]')) == prefixes
                and labels.get('rifBase') == base
                and json.loads(labels.get('rifImports', '[]')) == imports
            )
            totals['presentationDirectiveChecks'] += 1
            totals['presentationDirectiveMismatches'] += 0 if directive_ok else 1
        if sibling in by_path:
            _, sentences = oracle(job_texts[sibling])
            projected = [sentence_from_labels(chunk['labels']) for chunk in sentence_chunks]
            equal = projected == sentences and len(sentence_chunks) == len(sentences)
        else:
            equal = False
        totals['presentationDecoded'] += 1
        ps_records.append(
            {
                'path': path,
                'bytes': by_path[path]['bytes'],
                'document': is_document,
                'fragment': not is_document,
                'directFailure': None,
                'mended': False,
                'sentences': len(sentence_chunks),
                'sentencesEqual': equal,
                'directivesEqual': directive_ok,
                'spanContractViolations': violations,
                'detection': detection,
            }
        )

    # Upstream XML/Presentation mismatches are expected for exactly the two authoring quirks.
    quirk_paths: list[str] = []
    for record in ps_records:
        path = str(record['path'])
        if 'sentencesEqual' in record and not record['sentencesEqual']:
            sibling = path[:-2] if path.endswith('.rifps') else path
            if sibling in UPSTREAM_QUIRKS:
                quirk_paths.append(sibling)
                record['upstreamQuirk'] = UPSTREAM_QUIRKS[sibling]
    totals['upstreamQuirkFiles'] = len(set(quirk_paths))
    totals['quirkMismatches'] = sum(
        1
        for record in ps_records
        if 'sentencesEqual' in record and not record['sentencesEqual']
        and (str(record['path'])[:-2] if str(record['path']).endswith('.rifps') else str(record['path']))
        not in UPSTREAM_QUIRKS
    )

    negative_cases = set()
    for case_name in NEGATIVE_SYNTAX:
        xml_refused = any(
            record.get('negative') and Path(str(record['path'])).parent.name == case_name and record.get('refusedAsExpected')
            for record in xml_records
        )
        ps_refused = any(
            record.get('negative') and Path(str(record['path'])).parent.name == case_name and record.get('refusedAsExpected')
            for record in ps_records
        )
        negative_cases.add(case_name)
        totals['negativeCases'] += 1
        totals['negativeRefusedBothSyntaxes'] += 1 if xml_refused and ps_refused else 0

    non_rif: list[dict[str, object]] = []
    for path in other_paths:
        item = decoded[path]
        detection = detection_of(item['probes'])
        claims = detection['byName'] or detection['byContent']
        totals['nonRifClaims'] += 1 if claims else 0
        non_rif.append(
            {
                'path': path,
                'kind': by_path[path]['kind'],
                'byName': detection['byName'],
                'byContent': detection['byContent'],
                'claimedByRif': claims,
                'noHint': detection['noHint'],
            }
        )

    synthetic: list[dict[str, object]] = []
    for name, text, file_name in SYNTHETIC:
        item = decoded[f'synthetic/{name}']
        detection = detection_of(item['probes'])
        claims = detection['byContent'] or detection['byName']
        totals['syntheticClaims'] += 1 if claims else 0
        synthetic.append(
            {
                'name': name,
                'fileName': file_name,
                'bytes': len(text.encode('utf-8')),
                'byContent': detection['byContent'],
                'contentConfidence': detection['contentConfidence'],
                'byName': detection['byName'],
                'claimedByRif': claims,
                'noHint': detection['noHint'],
            }
        )

    positive: list[dict[str, object]] = []
    for name, text, file_name in POSITIVE_PROBES:
        item = decoded[f'positive/{name}']
        detection = detection_of(item['probes'])
        detected = bool(detection['byContent']) and detection['contentConfidence'] == 0.96
        totals['positiveProbeDetected'] += 1 if detected else 0
        totals['positiveProbeMismatches'] += 0 if detected else 1
        positive.append(
            {
                'name': name,
                'fileName': file_name,
                'bytes': len(text.encode('utf-8')),
                'byContent': detection['byContent'],
                'contentConfidence': detection['contentConfidence'],
                'byName': detection['byName'],
                'noHint': detection['noHint'],
            }
        )

    for record in xml_records:
        detection = record['detection']
        if detection['byContent']:  # type: ignore[index]
            totals['contentDetectedDocuments'] += 1
    for record in ps_records:
        detection = record['detection']
        if detection['byContent']:  # type: ignore[index]
            if record.get('document'):
                totals['contentDetectedDocuments'] += 1
            else:
                totals['contentDetectedFragments'] += 1

    invariants = [
        'every fixture file matches the manifest sha256',
        'every RIF/XML document projects to the same canonical sentences as the independent ElementTree oracle, or is an import-only document, or is a negative syntax input refused by name',
        'every Presentation Syntax document projects to the same canonical sentences as the sibling RIF/XML oracle (documented upstream quirks aside) and carries the reg-ex projected directives',
        'every bare Presentation fragment is read in the sibling premise directive scope and matches the RIF/XML conclusion oracle, or is refused with undeclared prefix when no sibling declares it',
        'every decoded document satisfies the chunk contract (unique ids, in-bounds code-point spans whose slice is the chunk text, ascending spans)',
        'the three NegativeSyntaxTest inputs are refused by name with no sentence chunk in both concrete syntaxes',
        'import-only documents decode to one directives chunk carrying their imports and no sentence',
        'every .rif and .rifps corpus file is detected as rif by hint at 0.97 and every content-addressable document at 0.96',
        'no metadata, import graph, VERSION.txt or negative probe is claimed by the rif detector, while a commented Presentation document and a bare RIF/XML formula root are detected by content at 0.96',
    ]
    known_limits = [
        'the reader projects RIF Core documents; it does not execute rules, resolve Import locations or compare entailment',
        'RIF-BLD, RIF-PRD and RIF-FLD documents outside the Core test corpus are outside the format scope',
        'a bare Presentation fragment does not inherit a prefix scope from a caller: the suite composes it with the sibling premise directives as the W3C harness does',
        'the two upstream XML authoring quirks (Builtins_Time lexical decimal typed xs:integer, Builtins_String double-encoded characters) are reported by name and not normalised',
        'the oracle uses Python ElementTree at development time; the runtime dependency set is unchanged',
        'the official archive is a 2010-generated revision of the 2013 Core Recommendation test suite (Core v1.22)',
    ]
    return {
        'generatedBy': 'tools/rif-suite.py',
        'source': manifest['source'],
        'decoder': 'rif',
        'detectorOrder': detector_order,
        'fixtures': {'total': len(entries), 'kinds': kinds},
        'xml': xml_records,
        'presentation': ps_records,
        'nonRif': non_rif,
        'synthetic': synthetic,
        'positive': positive,
        'totals': totals,
        'tokens': tokens,
        'invariants': invariants,
        'knownLimits': known_limits,
    }


def passed(reading: dict[str, object]) -> bool:
    totals = reading['totals']  # type: ignore[index]
    expected = {
        'fixtures': 245,
        'sha256Matches': 245,
        'xmlFiles': 80,
        'presentationFiles': 80,
        'xmlDecoded': 77,
        'xmlImportOnly': 11,
        'xmlRefusedNegative': 3,
        'xmlBareRoots': 33,
        'xmlSentenceChunks': 78,
        'presentationDocuments': 47,
        'presentationFragments': 33,
        'presentationDecoded': 54,
        'presentationMended': 21,
        'presentationUndeclared': 2,
        'presentationRefusedNegative': 3,
        'presentationDirectiveChecks': 65,
        'negativeCases': 3,
        'negativeRefusedBothSyntaxes': 3,
        'xmlSpanViolations': 0,
        'presentationSpanViolations': 0,
        'presentationDirectiveMismatches': 0,
        'upstreamQuirkFiles': 2,
        'quirkMismatches': 0,
        'nonRifClaims': 0,
        'syntheticClaims': 0,
        'positiveProbeDetected': 2,
        'positiveProbeMismatches': 0,
        'contentDetected': 127,
        'contentDetectedDocuments': 124,
        'contentDetectedFragments': 3,
        'nameHintDetected': 160,
        'rifxmlExtensionDetected': 160,
        'formatHintDetected': 160,
        'refusals': 29,
    }
    for key, value in expected.items():
        if totals[key] != value:  # type: ignore[index]
            return False
    if totals['xmlSentencesEqual'] != totals['xmlDecoded']:
        return False
    if totals['xmlItemsEqual'] != totals['xmlDecoded']:
        return False
    if totals['presentationMendedEqual'] != totals['presentationMended']:
        return False
    for record in reading['presentation']:  # type: ignore[index]
        if record.get('negative'):
            continue
        if record.get('mended'):
            continue
        if record.get('directFailure'):
            continue
        if not record.get('sentencesEqual') and record.get('path')[:-2] not in UPSTREAM_QUIRKS:
            return False
        if not record.get('directivesEqual', True):
            return False
    return True


def render(reading: dict[str, object]) -> str:
    totals = reading['totals']  # type: ignore[index]
    lines = [
        (
            f"fixtures {totals['fixtures']} (xml {totals['xmlFiles']}, presentation "
            f"{totals['presentationFiles']}): sha256 matches {totals['sha256Matches']}/{totals['fixtures']}"
        ),
        (
            f"xml: decoded {totals['xmlDecoded']} (import-only {totals['xmlImportOnly']}, bare roots "
            f"{totals['xmlBareRoots']}), negative refused {totals['xmlRefusedNegative']}, "
            f"sentences equal {totals['xmlSentencesEqual']}/{totals['xmlDecoded']}"
        ),
        (
            f"presentation: documents {totals['presentationDocuments']}, fragments "
            f"{totals['presentationFragments']}, decoded {totals['presentationDecoded']}, "
            f"mended {totals['presentationMended']} (equal {totals['presentationMendedEqual']}), "
            f"undeclared {totals['presentationUndeclared']}, negative refused "
            f"{totals['presentationRefusedNegative']}"
        ),
        (
            f"negative both syntaxes {totals['negativeRefusedBothSyntaxes']}/{totals['negativeCases']}, "
            f"upstream quirk files {totals['upstreamQuirkFiles']}, other mismatches "
            f"{totals['quirkMismatches']}"
        ),
        (
            f"span violations xml {totals['xmlSpanViolations']}, presentation "
            f"{totals['presentationSpanViolations']}, directive mismatches "
            f"{totals['presentationDirectiveMismatches']}"
        ),
        (
            f"detection: content {totals['contentDetected']} (documents "
            f"{totals['contentDetectedDocuments']}, fragments {totals['contentDetectedFragments']}), "
            f"name hint {totals['nameHintDetected']}, .rifxml extension "
            f"{totals['rifxmlExtensionDetected']}, format hint {totals['formatHintDetected']}"
        ),
        (
            f"non-rif claims {totals['nonRifClaims']}, synthetic claims {totals['syntheticClaims']}, "
            f"positive probes {totals['positiveProbeDetected']}/2 (mismatches "
            f"{totals['positiveProbeMismatches']}), refusals {totals['refusals']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='RIF Core read-back suite')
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
