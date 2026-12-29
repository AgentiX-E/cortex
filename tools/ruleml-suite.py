#!/usr/bin/env python3
"""Read-back suite for the `ruleml` input decoding over official Deliberation RuleML examples.

The `ruleml` reader decodes Deliberation RuleML 1.0-family documents (RuleML 1.03 example corpus,
XML syntax) into canonical formula trees anchored to the XML. The corpus is eight official `.ruleml`
examples copied byte-for-byte from RuleML/deliberation-ruleml plus two constructed documents and
four non-RuleML probes. Python's ElementTree is an independent XML parser and `oracle_document`
builds the canonical projection in Python, so the suite checks the decoder against a foreign
implementation rather than against the same reader:

1. **Reference corpus.** `tools/fixtures/ruleml/manifest.json` records each file's role, size,
   SHA-256, upstream path and source; the eight official files are untouched.
2. **Independent projection.** ElementTree parses every valid fixture and the separate Python
   projection builds the same blocks, formula records and named refusals; blocks, canonical
   formula trees, variables and refusal messages are compared per document.
3. **Chunk contract.** Every decoded document is checked for unique sequential ids, in-bounds
   code-point spans, `text` equal to the source slice, non-decreasing span starts and parseable
   JSON labels.
4. **Detection matrix.** Every valid fixture is accepted by content (0.96), wins selection with
   its `.ruleml` file-name hint (0.97) and is accepted by a `.ruleml` hint; the probes and a
   100-file sample of the other fixture families must not be claimed.

The reading is written to JSON so `tools/__tests__/test_ruleml_suite.py` can pin it against the
copy committed in `cortex-docs/evidence/ruleml.json`.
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
FIXTURES = REPO / 'tools' / 'fixtures' / 'ruleml'
BASE = 'https://cortex-e.invalid/ruleml/document'
NS = 'http://ruleml.org/spec'
XSI = 'http://www.w3.org/2001/XMLSchema-instance'
FORMULA_ELEMENTS = {
    'Atom',
    'And',
    'Or',
    'Implies',
    'Equivalent',
    'Forall',
    'Exists',
    'Neg',
    'Naf',
    'Equal',
    'formula',
}

EXPECTED_TOTALS = {
    'fixtures': 14,
    'valid': 10,
    'probes': 4,
    'sha256Matches': 14,
    'decodedFiles': 10,
    'blocks': 14,
    'formulas': 41,
    'refusals': 7,
    'oracleChecks': 10,
    'oracleEqual': 10,
    'oracleMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'contentDetected': 10,
    'fileNameWinner': 10,
    'winnerMismatches': 0,
    'hintDetected': 10,
    'nonRulemlClaims': 0,
    'nonRulemlProbeCount': 104,
}

EXPECTED_TOKENS = {
    'documents': 10,
    'officialFiles': 8,
    'constructedFiles': 2,
    'officialChunks': 33,
    'constructedChunks': 22,
    'blocks': 14,
    'formulas': 41,
    'variables': 46,
    'refusals': 7,
    'formulaKinds': 10,
}

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const detectors = registry.detectors();
const input = JSON.parse(readFileSync(0, 'utf8'));
const probeAll = (bytes, hint) =>
  detectors
    .map((detector) => ({ id: detector.id, result: detector.probe(bytes, hint) }))
    .filter((entry) => entry.result.ok)
    .map((entry) => ({
      id: entry.id,
      formatId: entry.result.formatId,
      confidence: entry.result.confidence,
    }));
const resolved = registry.resolve('ruleml', '1');
if (!resolved.ok) throw new Error(resolved.refusal.detail);
const jobs = input.jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const out = {
    name: job.name,
    noHint: probeAll(bytes, {}),
    fileName: probeAll(bytes, { fileName: job.fileName }),
    hinted: probeAll(bytes, { fileName: 'fixture.ruleml' }),
  };
  if (job.decode) {
    const decoded = resolved.value.decoder.decode({
      ref: { uri: job.base, tenant: 'T', workspace: 'W' },
      bytes,
    });
    out.chunks = decoded.chunks.map((chunk) => ({
      id: chunk.id,
      kind: chunk.kind,
      span: chunk.span,
      text: chunk.text,
      labels: chunk.labels ?? {},
    }));
    out.refusals = decoded.refusals;
  }
  return out;
});
process.stdout.write(JSON.stringify({ jobs }));
"""


class RulemlError(Exception):
    """A named refusal mirroring the published grammar checks."""


def split_tag(tag: str) -> tuple[str, str]:
    if tag.startswith('{'):
        uri, _, local = tag[1:].partition('}')
        return uri, local
    return '', tag


def uri_of(element: ET.Element) -> str:
    return split_tag(element.tag)[0]


def local_of(element: ET.Element) -> str:
    return split_tag(element.tag)[1]


def attr(element: ET.Element, name: str) -> str | None:
    return element.attrib.get(name)


def xsi_attr(element: ET.Element, name: str) -> str | None:
    return element.attrib.get(f'{{{XSI}}}{name}')


def direct_text(element: ET.Element) -> str:
    parts: list[str] = []
    if element.text:
        parts.append(element.text)
    for child in element:
        if child.tail:
            parts.append(child.tail)
    return ''.join(parts)


def text_term(element: ET.Element) -> str:
    return direct_text(element).strip()


def require_ruleml(element: ET.Element) -> None:
    uri = uri_of(element)
    if uri != NS:
        where = 'no namespace' if uri == '' else f'namespace "{uri}"'
        raise RulemlError(f'element <{local_of(element)}> is in {where}, not the RuleML namespace')


def children(element: ET.Element) -> list[ET.Element]:
    return list(element)


def single_child(element: ET.Element, owner: str) -> ET.Element:
    require_ruleml(element)
    kids = children(element)
    if len(kids) != 1:
        raise RulemlError(f'<{owner}> needs one child element')
    return kids[0]


def parse_term(element: ET.Element) -> dict[str, object]:
    require_ruleml(element)
    local = local_of(element)
    if local == 'Var':
        name = text_term(element)
        if name == '':
            raise RulemlError('<Var> needs a variable name')
        ty = attr(element, 'type')
        term: dict[str, object] = {'t': 'v', 'n': name}
        if ty is not None:
            term['ty'] = ty
        return term
    if local == 'Ind':
        iri = attr(element, 'iri')
        written = text_term(element)
        if written == '' and iri is None:
            raise RulemlError('<Ind> needs a name or an iri')
        value = iri if written == '' else written
        term = {'t': 'i', 'v': value}
        if iri is not None:
            term['iri'] = iri
        return term
    if local == 'Data':
        value = text_term(element)
        datatype = xsi_attr(element, 'type') or attr(element, 'type')
        term = {'t': 'd', 'v': value}
        if datatype is not None:
            term['d'] = datatype
        return term
    if local == 'Skolem':
        value = text_term(element)
        if value == '':
            raise RulemlError('<Skolem> needs a name')
        return {'t': 'k', 'v': value}
    if local in ('repo', 'resl'):
        inner = parse_term(single_child(element, local))
        if inner['t'] != 'v':
            raise RulemlError(f'<{local}> needs a <Var>')
        return {'t': 'r', 'k': local, 'x': inner}
    if local == 'Expr':
        return parse_expr(element)
    raise RulemlError(f'unsupported term element <{local}>')


def parse_slot(element: ET.Element) -> dict[str, object]:
    require_ruleml(element)
    kids = children(element)
    if len(kids) != 2:
        raise RulemlError('<slot> needs two terms')
    return {'r': parse_term(kids[0]), 'v': parse_term(kids[1])}


def parse_expr(element: ET.Element) -> dict[str, object]:
    require_ruleml(element)
    fn: str | None = None
    args: list[dict[str, object]] = []
    slots: list[dict[str, object]] = []
    for child in children(element):
        require_ruleml(child)
        local = local_of(child)
        if local in ('Fun', 'op'):
            if fn is not None:
                raise RulemlError('<Expr> has more than one <Fun>')
            fun = single_child(child, 'op') if local == 'op' else child
            if local_of(fun) != 'Fun':
                raise RulemlError('<op> needs a <Fun>')
            fn = text_term(fun)
            if fn == '':
                raise RulemlError('<Fun> needs a name')
        elif local == 'slot':
            slots.append(parse_slot(child))
        elif local == 'arg':
            args.append(parse_term(single_child(child, 'arg')))
        else:
            args.append(parse_term(child))
    if fn is None:
        raise RulemlError('<Expr> needs a <Fun>')
    expr: dict[str, object] = {'t': 'e', 'f': fn, 'a': args}
    if slots:
        expr['s'] = slots
    return expr


def parse_atom(element: ET.Element) -> dict[str, object]:
    require_ruleml(element)
    rel: str | None = None
    iri: str | None = None
    args: list[dict[str, object]] = []
    slots: list[dict[str, object]] = []
    for child in children(element):
        require_ruleml(child)
        local = local_of(child)
        if local in ('Rel', 'op'):
            if rel is not None:
                raise RulemlError('<Atom> has more than one predicate')
            predicate = single_child(child, 'op') if local == 'op' else child
            if local_of(predicate) != 'Rel':
                raise RulemlError('<op> needs a <Rel>')
            rel = text_term(predicate)
            written = attr(predicate, 'iri')
            if written is not None:
                iri = written
        elif local == 'slot':
            slots.append(parse_slot(child))
        elif local == 'arg':
            args.append(parse_term(single_child(child, 'arg')))
        else:
            args.append(parse_term(child))
    if rel is None:
        raise RulemlError('<Atom> needs an <op> or <Rel>')
    atom: dict[str, object] = {'k': 'atom', 'rel': rel}
    if iri is not None:
        atom['iri'] = iri
    atom['a'] = args
    if slots:
        atom['s'] = slots
    return atom


def single_formula_edge(edge: ET.Element, owner: str) -> dict[str, object]:
    require_ruleml(edge)
    return parse_formula(single_child(edge, owner))


def parse_implies(element: ET.Element) -> dict[str, object]:
    kids = children(element)
    if_edge = next((c for c in kids if uri_of(c) == NS and local_of(c) == 'if'), None)
    then_edge = next((c for c in kids if uri_of(c) == NS and local_of(c) == 'then'), None)
    if if_edge is not None or then_edge is not None:
        if if_edge is None or then_edge is None:
            raise RulemlError('<Implies> needs both <if> and <then>')
        if len(kids) != 2:
            raise RulemlError('<Implies> mixes <if>/<then> with other children')
        return {
            'k': 'implies',
            'if': single_formula_edge(if_edge, 'if'),
            'then': single_formula_edge(then_edge, 'then'),
        }
    if len(kids) != 2:
        raise RulemlError('<Implies> needs two formulas')
    return {'k': 'implies', 'if': parse_formula(kids[0]), 'then': parse_formula(kids[1])}


def parse_equivalent(element: ET.Element) -> dict[str, object]:
    kids = children(element)
    if not kids:
        raise RulemlError('<Equivalent> needs at least two formulas')
    torsos = all(uri_of(c) == NS and local_of(c) == 'torso' for c in kids)
    parts = (
        [parse_formula(single_child(c, 'torso')) for c in kids]
        if torsos
        else [parse_formula(c) for c in kids]
    )
    if len(parts) < 2:
        raise RulemlError('<Equivalent> needs at least two formulas')
    return {'k': 'equivalent', 'a': parts}


def binding_of(element: ET.Element) -> dict[str, object]:
    if local_of(element) != 'Var':
        raise RulemlError('<declare> needs a <Var>')
    name = text_term(element)
    if name == '':
        raise RulemlError('<Var> needs a variable name')
    ty = attr(element, 'type')
    binding: dict[str, object] = {'n': name}
    if ty is not None:
        binding['ty'] = ty
    return binding


def parse_quantifier(element: ET.Element, kind: str) -> dict[str, object]:
    owner = 'Forall' if kind == 'forall' else 'Exists'
    bindings: list[dict[str, object]] = []
    body: ET.Element | None = None
    for child in children(element):
        require_ruleml(child)
        local = local_of(child)
        if local == 'declare':
            bindings.append(binding_of(single_child(child, 'declare')))
        elif local == 'Var' and body is None:
            bindings.append(binding_of(child))
        elif body is None:
            body = child
        else:
            raise RulemlError(f'<{owner}> has more than one formula')
    if not bindings:
        raise RulemlError(f'<{owner}> needs at least one variable')
    if body is None:
        raise RulemlError(f'<{owner}> needs a formula')
    return {'k': kind, 'v': bindings, 'f': parse_formula(body)}


def parse_negation(element: ET.Element, kind: str) -> dict[str, object]:
    owner = 'Neg' if kind == 'neg' else 'Naf'
    kids = children(element)
    if len(kids) != 1:
        raise RulemlError(f'<{owner}> needs a formula')
    inner = kids[0]
    if local_of(inner) in ('strong', 'weak'):
        return {'k': kind, 'f': parse_formula(single_child(inner, local_of(inner)))}
    return {'k': kind, 'f': parse_formula(inner)}


def parse_equal(element: ET.Element) -> dict[str, object]:
    kids = children(element)
    left = next((c for c in kids if uri_of(c) == NS and local_of(c) == 'left'), None)
    right = next((c for c in kids if uri_of(c) == NS and local_of(c) == 'right'), None)
    if left is not None or right is not None:
        if left is None or right is None:
            raise RulemlError('<Equal> needs both <left> and <right>')
        if len(kids) != 2:
            raise RulemlError('<Equal> mixes <left>/<right> with other children')
        return {
            'k': 'equal',
            'l': parse_term(single_child(left, 'left')),
            'r': parse_term(single_child(right, 'right')),
        }
    if len(kids) != 2:
        raise RulemlError('<Equal> needs two terms')
    return {'k': 'equal', 'l': parse_term(kids[0]), 'r': parse_term(kids[1])}


def parse_formula(element: ET.Element) -> dict[str, object]:
    require_ruleml(element)
    local = local_of(element)
    if local == 'formula':
        return single_formula_edge(element, 'formula')
    if local == 'Atom':
        return parse_atom(element)
    if local in ('And', 'Or'):
        kind = 'and' if local == 'And' else 'or'
        return {'k': kind, 'a': [parse_formula(child) for child in children(element)]}
    if local == 'Implies':
        return parse_implies(element)
    if local == 'Equivalent':
        return parse_equivalent(element)
    if local == 'Forall':
        return parse_quantifier(element, 'forall')
    if local == 'Exists':
        return parse_quantifier(element, 'exists')
    if local == 'Neg':
        return parse_negation(element, 'neg')
    if local == 'Naf':
        return parse_negation(element, 'naf')
    if local == 'Equal':
        return parse_equal(element)
    raise RulemlError(f'unsupported element <{local}>')


def collect_term_vars(term: dict[str, object], out: list[str], seen: set[str]) -> None:
    kind = term['t']
    if kind == 'v':
        name = term['n']
        if name not in seen:
            seen.add(name)
            out.append(name)
        return
    if kind == 'r':
        collect_term_vars(term['x'], out, seen)
        return
    if kind == 'e':
        for arg in term['a']:
            collect_term_vars(arg, out, seen)
        for slot in term.get('s', []):
            collect_term_vars(slot['r'], out, seen)
            collect_term_vars(slot['v'], out, seen)


def collect_vars(formula: dict[str, object], out: list[str], seen: set[str]) -> None:
    kind = formula['k']
    if kind == 'atom':
        for arg in formula['a']:
            collect_term_vars(arg, out, seen)
        for slot in formula.get('s', []):
            collect_term_vars(slot['r'], out, seen)
            collect_term_vars(slot['v'], out, seen)
    elif kind in ('and', 'or', 'equivalent'):
        for part in formula['a']:
            collect_vars(part, out, seen)
    elif kind == 'implies':
        collect_vars(formula['if'], out, seen)
        collect_vars(formula['then'], out, seen)
    elif kind in ('forall', 'exists'):
        for binding in formula['v']:
            name = binding['n']
            if name not in seen:
                seen.add(name)
                out.append(name)
        collect_vars(formula['f'], out, seen)
    elif kind in ('neg', 'naf'):
        collect_vars(formula['f'], out, seen)
    else:
        collect_term_vars(formula['l'], out, seen)
        collect_term_vars(formula['r'], out, seen)


def variables_of(formula: dict[str, object]) -> list[str]:
    out: list[str] = []
    collect_vars(formula, out, set())
    return out


def add_formula(
    element: ET.Element,
    context: dict[str, str | None],
    collected: dict[str, list],
) -> None:
    try:
        formula = parse_formula(element)
        record: dict[str, object] = {
            'ordinal': len(collected['formulas']) + 1,
            'performative': context['performative'],
            'formula': formula,
            'variables': variables_of(formula),
        }
        if context['mapClosure'] is not None:
            record['mapClosure'] = context['mapClosure']
        if context['actIndex'] is not None:
            record['actIndex'] = context['actIndex']
        name = attr(element, 'node')
        if name is not None:
            record['name'] = name
        collected['formulas'].append(record)
    except RulemlError as error:
        collected['failures'].append(str(error))


def process_performative(
    element: ET.Element,
    performative: str,
    act_index: str | None,
    collected: dict[str, list],
) -> None:
    map_closure = attr(element, 'mapClosure')
    block: dict[str, object] = {'element': 'performative', 'performative': performative}
    if map_closure is not None:
        block['mapClosure'] = map_closure
    if act_index is not None:
        block['actIndex'] = act_index
    collected['blocks'].append(block)
    context = {'performative': performative, 'mapClosure': map_closure, 'actIndex': act_index}
    for child in children(element):
        if uri_of(child) != NS:
            collected['failures'].append(
                f'element <{local_of(child)}> is in namespace "{uri_of(child)}", '
                'not the RuleML namespace'
            )
            continue
        if local_of(child) not in FORMULA_ELEMENTS:
            collected['failures'].append(f'unsupported element <{local_of(child)}>')
            continue
        add_formula(child, context, collected)


def process_node(
    element: ET.Element,
    context: dict[str, str | None],
    collected: dict[str, list],
) -> None:
    if uri_of(element) != NS:
        collected['failures'].append(
            f'element <{local_of(element)}> is not in the RuleML namespace'
        )
        return
    local = local_of(element)
    if local == 'act':
        index = attr(element, 'index')
        block: dict[str, object] = {'element': 'act'}
        if index is not None:
            block['index'] = index
        collected['blocks'].append(block)
        for child in children(element):
            process_top_level(child, index if index is not None else context['actIndex'], collected)
        return
    if local in ('Assert', 'Retract', 'Query'):
        performative = {'Assert': 'assert', 'Retract': 'retract', 'Query': 'query'}[local]
        process_performative(element, performative, context['actIndex'], collected)
        return
    if local == 'Rulebase':
        process_performative(element, 'rulebase', context['actIndex'], collected)
        return
    if local in FORMULA_ELEMENTS:
        add_formula(element, context, collected)
        return
    collected['failures'].append(f'unsupported top-level element <{local}>')


def process_top_level(
    element: ET.Element,
    act_index: str | None,
    collected: dict[str, list],
) -> None:
    process_node(
        element,
        {'performative': 'document', 'mapClosure': None, 'actIndex': act_index},
        collected,
    )


def oracle_document(text: str) -> dict[str, object]:
    """Parse a RuleML document with ElementTree into the canonical block/formula projection."""
    root = ET.fromstring(text)
    if local_of(root) != 'RuleML':
        raise RulemlError(f'root element is <{local_of(root)}>, not <RuleML>')
    if uri_of(root) != NS:
        uri = uri_of(root)
        where = 'no namespace' if uri == '' else f'namespace "{uri}"'
        raise RulemlError(f'root element is in {where}, not the RuleML namespace')
    collected: dict[str, list] = {'blocks': [], 'formulas': [], 'failures': []}
    for child in children(root):
        process_node(
            child,
            {'performative': 'document', 'mapClosure': None, 'actIndex': None},
            collected,
        )
    return collected


def projection_of(chunks: list[dict]) -> dict[str, object]:
    """Project the decoder's chunk labels into the same block and formula records."""
    blocks: list[dict[str, object]] = []
    formulas: list[dict[str, object]] = []
    for chunk in chunks:
        labels = chunk['labels']
        element = labels.get('rulemlElement')
        if element == 'act':
            block: dict[str, object] = {'element': 'act'}
            if 'rulemlActIndex' in labels:
                block['index'] = labels['rulemlActIndex']
            blocks.append(block)
        elif element == 'performative':
            block = {'element': 'performative', 'performative': labels['rulemlPerformative']}
            if 'rulemlMapClosure' in labels:
                block['mapClosure'] = labels['rulemlMapClosure']
            if 'rulemlActIndex' in labels:
                block['actIndex'] = labels['rulemlActIndex']
            blocks.append(block)
        elif element == 'formula':
            record: dict[str, object] = {
                'ordinal': int(labels['rulemlIndex']),
                'performative': labels['rulemlPerformative'],
                'formula': json.loads(labels['rulemlFormula']),
                'variables': labels.get('rulemlVariables', '').split(),
            }
            if 'rulemlMapClosure' in labels:
                record['mapClosure'] = labels['rulemlMapClosure']
            if 'rulemlActIndex' in labels:
                record['actIndex'] = labels['rulemlActIndex']
            if 'rulemlName' in labels:
                record['name'] = labels['rulemlName']
            formulas.append(record)
    return {'blocks': blocks, 'formulas': formulas}


def chunk_violations(text: str, chunks: list[dict]) -> dict[str, int]:
    span = ids = order = labels = 0
    seen: set[str] = set()
    previous_start = -1
    block_count = 0
    for chunk in chunks:
        chunk_span = chunk.get('span') or {}
        start = chunk_span.get('start')
        end = chunk_span.get('end')
        if (
            not isinstance(start, int)
            or not isinstance(end, int)
            or start < 0
            or end < start
            or end > len(text)
            or text[start:end] != chunk.get('text')
        ):
            span += 1
        if isinstance(start, int):
            if start < previous_start:
                order += 1
            previous_start = max(previous_start, start)
        chunk_id = chunk.get('id')
        if not isinstance(chunk_id, str) or chunk_id in seen:
            ids += 1
        if isinstance(chunk_id, str):
            seen.add(chunk_id)
        chunk_labels = chunk.get('labels')
        good = isinstance(chunk_labels, dict) and all(
            isinstance(key, str) and isinstance(value, str)
            for key, value in chunk_labels.items()
        )
        if good:
            element = chunk_labels.get('rulemlElement')
            if element in ('act', 'performative'):
                good = chunk.get('kind') == 'block'
                if good:
                    expected_id = f'{element}-{block_count + 1}'
                    block_count += 1
                    if chunk_id != expected_id:
                        ids += 1
            elif element == 'formula':
                good = (
                    chunk.get('kind') == 'symbol'
                    and chunk_id == f"formula-{chunk_labels.get('rulemlIndex')}"
                    and isinstance(chunk_labels.get('rulemlKind'), str)
                    and bool(chunk_labels.get('rulemlKind'))
                    and isinstance(chunk_labels.get('rulemlPerformative'), str)
                )
                if good:
                    try:
                        parsed = json.loads(chunk_labels.get('rulemlFormula', ''))
                        good = isinstance(parsed, dict) and parsed.get('k') == chunk_labels.get(
                            'rulemlKind'
                        )
                    except json.JSONDecodeError:
                        good = False
            else:
                good = False
        if not good:
            labels += 1
    return {'span': span, 'ids': ids, 'order': order, 'labels': labels}


def non_ruleml_samples(limit: int = 100) -> list[tuple[str, str]]:
    paths = []
    for path in sorted((REPO / 'tools' / 'fixtures').rglob('*')):
        if not path.is_file() or path.name in ('manifest.json', 'LICENSE.txt'):
            continue
        if 'ruleml' in path.relative_to(REPO / 'tools' / 'fixtures').parts:
            continue
        if 0 < path.stat().st_size <= 60000:
            paths.append(path)
    if len(paths) > limit:
        step = len(paths) / limit
        paths = [paths[int(i * step)] for i in range(limit)]
    samples = []
    for path in paths:
        data = path.read_bytes()
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            continue
        samples.append((path.relative_to(REPO / 'tools' / 'fixtures').as_posix(), text))
    return samples


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_reading() -> dict[str, object]:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    manifest_paths = {entry['path'] for entry in manifest['files']}
    on_disk = {
        path.relative_to(FIXTURES).as_posix()
        for path in FIXTURES.rglob('*')
        if path.is_file() and path.name not in ('manifest.json', 'LICENSE.txt')
    }
    if manifest_paths != on_disk:
        raise SystemExit(f'manifest and disk disagree: {sorted(manifest_paths ^ on_disk)[:5]}')
    sha_matches = sum(
        1
        for entry in manifest['files']
        if (FIXTURES / entry['path']).stat().st_size == entry['bytes']
        and sha256_of(FIXTURES / entry['path']) == entry['sha256']
    )

    jobs = []
    roles = {}
    for entry in manifest['files']:
        rel = entry['path']
        text = (FIXTURES / rel).read_text(encoding='utf-8')
        job = {
            'name': rel,
            'fileName': Path(rel).name,
            'text': text,
            'decode': rel in manifest['valid'],
        }
        if job['decode']:
            job['base'] = BASE
            roles[rel] = entry['role']
        jobs.append(job)

    samples = non_ruleml_samples()
    for rel, text in samples:
        jobs.append(
            {'name': 'sample:' + rel, 'fileName': Path(rel).name, 'text': text, 'decode': False}
        )

    proc = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=json.dumps({'jobs': jobs}),
        text=True,
        capture_output=True,
        check=True,
    )
    payload = json.loads(proc.stdout)
    results = {item['name']: item for item in payload['jobs']}

    totals = {key: 0 for key in EXPECTED_TOTALS}
    tokens = {key: 0 for key in EXPECTED_TOKENS}
    records = []
    totals['fixtures'] = len(manifest['files'])
    totals['valid'] = len(manifest['valid'])
    totals['probes'] = len(manifest['probes'])
    totals['sha256Matches'] = sha_matches
    totals['nonRulemlProbeCount'] = len(manifest['probes']) + len(samples)

    failure_details = []
    kinds_seen: set[str] = set()
    for rel in manifest['valid']:
        item = results[rel]
        role = roles[rel]
        text = (FIXTURES / rel).read_text(encoding='utf-8')
        chunks = item.get('chunks') or []
        refusals = item.get('refusals') or []
        violations = chunk_violations(text, chunks)
        oracle = oracle_document(text)
        projected = projection_of(chunks)
        blocks_equal = oracle['blocks'] == projected['blocks']
        formulas_equal = oracle['formulas'] == projected['formulas']
        expected_refusals = [f'ruleml: {message}' for message in oracle['failures']]
        actual_refusals = [refusal.get('detail') for refusal in refusals]
        refusals_equal = expected_refusals == actual_refusals and all(
            refusal.get('reason') == 'decode-failed' for refusal in refusals
        )
        equal = blocks_equal and formulas_equal and refusals_equal
        if equal:
            totals['oracleEqual'] += 1
        else:
            failure_details.append(
                {
                    'path': rel,
                    'blocksEqual': blocks_equal,
                    'formulasEqual': formulas_equal,
                    'refusalsEqual': refusals_equal,
                    'expectedBlocks': oracle['blocks'][:3],
                    'actualBlocks': projected['blocks'][:3],
                    'expectedFormulas': oracle['formulas'][:2],
                    'actualFormulas': projected['formulas'][:2],
                    'expectedRefusals': expected_refusals[:5],
                    'actualRefusals': actual_refusals[:5],
                }
            )
        totals['oracleChecks'] += 1
        if chunks:
            totals['decodedFiles'] += 1
        totals['blocks'] += len(oracle['blocks'])
        totals['formulas'] += len(oracle['formulas'])
        totals['refusals'] += len(refusals)
        totals['spanViolations'] += violations['span']
        totals['idViolations'] += violations['ids']
        totals['orderViolations'] += violations['order']
        totals['labelViolations'] += violations['labels']
        if any(probe['formatId'] == 'ruleml' for probe in item['noHint']):
            totals['contentDetected'] += 1
        winner = None
        for probe in item['fileName']:
            if winner is None or probe['confidence'] > winner['confidence']:
                winner = probe
        if winner is not None and winner['formatId'] == 'ruleml':
            totals['fileNameWinner'] += 1
        if any(probe['formatId'] == 'ruleml' for probe in item['hinted']):
            totals['hintDetected'] += 1
        tokens['documents'] += 1
        tokens['officialFiles' if role == 'official' else 'constructedFiles'] += 1
        tokens['officialChunks' if role == 'official' else 'constructedChunks'] += len(chunks)
        tokens['blocks'] += len(oracle['blocks'])
        tokens['formulas'] += len(oracle['formulas'])
        tokens['variables'] += sum(len(formula['variables']) for formula in oracle['formulas'])
        tokens['refusals'] += len(refusals)
        for formula in oracle['formulas']:
            kinds_seen.update(formula_kinds(formula['formula']))
        tokens['formulaKinds'] = len(kinds_seen)
        records.append(
            {
                'path': rel,
                'role': role,
                'chunks': len(chunks),
                'blocks': len(oracle['blocks']),
                'formulas': len(oracle['formulas']),
                'refusals': len(refusals),
                'contentDetected': any(probe['formatId'] == 'ruleml' for probe in item['noHint']),
                'fileNameWinner': winner['formatId'] if winner is not None else None,
                'violations': violations,
                'oracleEqual': equal,
            }
        )

    for rel in manifest['probes']:
        item = results[rel]
        claims = [probe for probe in item['noHint'] if probe['formatId'] == 'ruleml']
        file_claims = [probe for probe in item['fileName'] if probe['formatId'] == 'ruleml']
        totals['nonRulemlClaims'] += len(claims) + len(file_claims)
        if claims or file_claims:
            failure_details.append({'path': rel, 'claimedBy': 'probe'})
        records.append(
            {
                'path': rel,
                'role': 'probe',
                'chunks': 0,
                'blocks': 0,
                'formulas': 0,
                'refusals': 0,
                'contentDetected': bool(claims),
                'fileNameWinner': item['fileName'][0]['formatId'] if item['fileName'] else None,
                'violations': {'span': 0, 'ids': 0, 'order': 0, 'labels': 0},
                'oracleEqual': True,
            }
        )

    for rel, _ in samples:
        item = results['sample:' + rel]
        for key in ('noHint', 'fileName'):
            claims = [probe for probe in item[key] if probe['formatId'] == 'ruleml']
            if claims:
                totals['nonRulemlClaims'] += len(claims)
                failure_details.append({'path': rel, 'claimedBy': key})

    totals['oracleMismatches'] = totals['oracleChecks'] - totals['oracleEqual']
    totals['winnerMismatches'] = totals['valid'] - totals['fileNameWinner']

    return {
        'totals': totals,
        'tokens': tokens,
        'records': records,
        'manifest': manifest,
        'nonRulemlSample': [name for name, _ in samples],
        'failureDetails': failure_details,
        'knownLimits': [
            'Deliberation RuleML publishes XSD/RelaxNG grammars and example documents, not a single official conformance test suite; the corpus is eight examples from the RuleML/deliberation-ruleml 1.03 branch.',
            'The upstream repository has no standalone LICENSE file or GitHub license metadata; its XSD/XSLT headers carry the RuleML Specification License 1.0 notice, reproduced in tools/fixtures/ruleml/LICENSE.txt.',
            'Only the core formula grammar is claimed (Atom/And/Or/Implies/Equivalent/Forall/Exists/Neg/Naf/Equal over Var/Ind/Data/Skolem/repo/resl/Expr); annotations and extensions such as meta, oid, degree, Reify, Subsumes and Abduce are refused by name.',
            'A formula that uses an unsupported extension is refused while the other formulas of the document still decode; two official examples exercise this partial path.',
            'Legacy RuleML 0.91 (the namespace used by SWRL XML ruleml:imp) is not claimed; only the 1.0-family namespace http://ruleml.org/spec is detected.',
            'The reader does not fetch external DTDs or schemas; internal DTD entities are expanded from the document itself, as in the official swrl-built-ins example.',
            'XML documents must be well-formed; a malformed document, a wrong root or a wrong root namespace is refused as a whole.',
        ],
    }


def formula_kinds(formula: dict[str, object]) -> set[str]:
    kinds = {str(formula['k'])}
    if formula['k'] in ('and', 'or', 'equivalent'):
        for part in formula['a']:
            kinds.update(formula_kinds(part))
    elif formula['k'] == 'implies':
        kinds.update(formula_kinds(formula['if']))
        kinds.update(formula_kinds(formula['then']))
    elif formula['k'] in ('forall', 'exists', 'neg', 'naf'):
        kinds.update(formula_kinds(formula['f']))
    return kinds


def passed(reading: dict[str, object]) -> bool:
    totals = reading['totals']
    tokens = reading['tokens']
    for key, value in EXPECTED_TOTALS.items():
        if totals.get(key) != value:
            return False
    for key, value in EXPECTED_TOKENS.items():
        if tokens.get(key) != value:
            return False
    return True


def render(reading: dict[str, object]) -> str:
    totals = reading['totals']
    tokens = reading['tokens']
    lines = [
        (
            f"fixtures {totals['fixtures']} (valid {totals['valid']}, probes {totals['probes']}): "
            f"sha256 matches {totals['sha256Matches']}/{totals['fixtures']}"
        ),
        (
            f"decoded files {totals['decodedFiles']}, blocks {totals['blocks']}, formulas "
            f"{totals['formulas']}, refusals {totals['refusals']}"
        ),
        (
            f"oracle equal {totals['oracleEqual']}/{totals['oracleChecks']}, span violations "
            f"{totals['spanViolations']}, id {totals['idViolations']}, order "
            f"{totals['orderViolations']}, labels {totals['labelViolations']}"
        ),
        (
            f"detection: content {totals['contentDetected']}, file-name winner "
            f"{totals['fileNameWinner']} (mismatches {totals['winnerMismatches']}), hinted "
            f"{totals['hintDetected']}, non-ruleml claims {totals['nonRulemlClaims']} of "
            f"{totals['nonRulemlProbeCount']}"
        ),
        (
            f"tokens: official/constructed files {tokens['officialFiles']}/"
            f"{tokens['constructedFiles']}, chunks {tokens['officialChunks']}/"
            f"{tokens['constructedChunks']}, variables {tokens['variables']}, formula kinds "
            f"{tokens['formulaKinds']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='RuleML read-back suite')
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
        out.write_text(
            json.dumps(reading, indent=1, ensure_ascii=False) + '\n', encoding='utf-8'
        )
    return 0 if passed(reading) else 1


if __name__ == '__main__':
    sys.exit(main())
