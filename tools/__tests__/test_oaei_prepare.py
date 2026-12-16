"""The pure parsing helpers of the OAEI Conference preparation script.

The full conversion needs `rdflib` and the public archives, so it runs in the dispatch workflow;
the pieces that can be wrong without either -- reference pair parsing and case-insensitive file
lookup -- are pinned here so a regression fails on every commit.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'oaei-prepare.py'


def _load():
    spec = importlib.util.spec_from_file_location('tool_oaei_prepare', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def test_parse_reference_reads_single_and_double_quoted_cells_and_sorts(tmp_path: Path) -> None:
    module = _load()
    path = tmp_path / 'cmt-confOf.rdf'
    path.write_text(
        """
        <map><Cell cid='1'>
          <entity1 rdf:resource='http://cmt#Person'/>
          <entity2 rdf:resource="http://confOf#Person"/>
        </Cell></map>
        <map><Cell>
          <entity1 rdf:resource='http://cmt#Author'/>
          <entity2 rdf:resource='http://confOf#Author'/>
        </Cell></map>
        <map><Cell>
          <entity1 rdf:resource='http://cmt#Person'/>
          <entity2 rdf:resource='http://confOf#Person'/>
        </Cell></map>
        """,
        encoding='utf-8',
    )
    assert module.parse_reference(path) == [
        ('http://cmt#Author', 'http://confOf#Author'),
        ('http://cmt#Person', 'http://confOf#Person'),
    ]


def test_parse_reference_refuses_unpaired_entities(tmp_path: Path) -> None:
    module = _load()
    path = tmp_path / 'broken.rdf'
    path.write_text("<entity1 rdf:resource='http://a#A'/>", encoding='utf-8')
    with pytest.raises(SystemExit, match='1 entity1 against 0 entity2'):
        module.parse_reference(path)


def test_find_ontology_file_matches_case_insensitively(tmp_path: Path) -> None:
    module = _load()
    (tmp_path / 'Conference.owl').write_text('<rdf:RDF/>', encoding='utf-8')
    assert module.find_ontology_file(tmp_path, 'conference').name == 'Conference.owl'


def test_find_ontology_file_names_the_missing_file(tmp_path: Path) -> None:
    module = _load()
    with pytest.raises(SystemExit, match='OAEI data is missing cmt.owl'):
        module.find_ontology_file(tmp_path, 'cmt')


def test_extract_ontology_reads_complete_properties_and_keeps_incomplete_out_of_the_document(
    tmp_path: Path,
) -> None:
    module = _load()
    (tmp_path / 'tiny.owl').write_text(
        """<?xml version="1.0"?>
        <rdf:RDF
            xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
            xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
            xmlns:owl="http://www.w3.org/2002/07/owl#"
            xml:base="http://tiny.example#">
          <owl:Class rdf:ID="Person"/>
          <owl:Class rdf:ID="Paper"/>
          <owl:ObjectProperty rdf:ID="writes">
            <rdfs:label>writes papers</rdfs:label>
            <rdfs:domain rdf:resource="#Person"/>
            <rdfs:range rdf:resource="#Paper"/>
          </owl:ObjectProperty>
          <owl:DatatypeProperty rdf:ID="age">
            <rdfs:domain rdf:resource="#Person"/>
            <rdfs:range rdf:resource="http://www.w3.org/2001/XMLSchema#integer"/>
          </owl:DatatypeProperty>
          <owl:ObjectProperty rdf:ID="orphan">
            <rdfs:domain rdf:resource="#Person"/>
          </owl:ObjectProperty>
        </rdf:RDF>
        """,
        encoding='utf-8',
    )
    extracted = module.extract_ontology(tmp_path, 'tiny')
    assert extracted['properties'] == [
        'http://tiny.example#age',
        'http://tiny.example#orphan',
        'http://tiny.example#writes',
    ]
    assert extracted['document'] == {
        'id': 'http://tiny',
        'classes': [
            {'id': 'http://tiny.example#Paper'},
            {'id': 'http://tiny.example#Person'},
        ],
        'properties': [
            {
                'id': 'http://tiny.example#age',
                'kind': 'datatype',
                'domain': 'http://tiny.example#Person',
                'range': 'http://www.w3.org/2001/XMLSchema#integer',
            },
            {
                'id': 'http://tiny.example#writes',
                'kind': 'object',
                'domain': 'http://tiny.example#Person',
                'range': 'http://tiny.example#Paper',
                'label': 'writes papers',
            },
        ],
    }
