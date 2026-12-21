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
    assert extracted['propertyMeta'] == {
        'http://tiny.example#age': {'kind': 'datatype'},
        'http://tiny.example#orphan': {'kind': 'object'},
        'http://tiny.example#writes': {'kind': 'object', 'label': 'writes papers'},
    }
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


def test_parse_submission_normalises_case_keeps_equivalence_and_drops_unknown(
    tmp_path: Path,
) -> None:
    module = _load()
    ontology = {
        'classes': ['http://confOf#Person', 'http://confOf#Paper'],
        'properties': ['http://confOf#writes'],
    }
    lookup = module.entity_lookup(ontology)
    path = tmp_path / 'ALIN-cmt-confOf.rdf'
    path.write_text(
        """
        <rdf:RDF><Alignment>
          <map><Cell>
            <entity1 rdf:resource="http://cmt#Person"/>
            <entity2 rdf:resource="http://confof#person"/>
            <relation>=</relation>
            <measure rdf:datatype="xsd:float">1.0</measure>
          </Cell></map>
          <map><Cell>
            <entity1 rdf:resource="http://cmt#Person"/>
            <entity2 rdf:resource="http://confof#person"/>
            <relation>=</relation>
          </Cell></map>
          <map><Cell>
            <entity1 rdf:resource="http://cmt#Paper"/>
            <entity2 rdf:resource="http://confOf#Paper"/>
            <relation>&lt;</relation>
          </Cell></map>
          <map><Cell>
            <entity1 rdf:resource="http://cmt#root"/>
            <entity2 rdf:resource="http://confOf#root"/>
            <relation>=</relation>
          </Cell></map>
        </Alignment></rdf:RDF>
        """,
        encoding='utf-8',
    )
    source = module.entity_lookup(
        {'classes': ['http://cmt#Person', 'http://cmt#Paper'], 'properties': []}
    )
    assert module.parse_submission(path, source, lookup) == [
        ['http://cmt#Person', 'http://confOf#Person']
    ]


def test_parse_submission_refuses_a_cell_without_an_endpoint(tmp_path: Path) -> None:
    module = _load()
    path = tmp_path / 'broken.rdf'
    path.write_text(
        "<Cell><entity1 rdf:resource='http://a#A'/></Cell>",
        encoding='utf-8',
    )
    with pytest.raises(SystemExit, match='lacks entity1 or entity2'):
        module.parse_submission(path, {}, {})


def test_parse_submission_refuses_an_ambiguous_folded_reference(tmp_path: Path) -> None:
    module = _load()
    lookup = module.entity_lookup(
        {'classes': ['http://confOf#Person', 'http://confOf#person'], 'properties': []}
    )
    assert lookup['http://confof#person'] == ['http://confOf#Person', 'http://confOf#person']
    path = tmp_path / 'ALIN-cmt-confOf.rdf'
    path.write_text(
        """<Cell>
          <entity1 rdf:resource='http://cmt#Person'/>
          <entity2 rdf:resource='http://confOf#PERSON'/>
          <relation>=</relation>
        </Cell>""",
        encoding='utf-8',
    )
    source = module.entity_lookup({'classes': ['http://cmt#Person'], 'properties': []})
    with pytest.raises(SystemExit, match='ambiguous entity reference'):
        module.parse_submission(path, source, lookup)


def test_collect_submissions_matches_case_ids_and_rejects_unknown_files(tmp_path: Path) -> None:
    module = _load()
    ontologies = {
        'cmt': {'classes': ['http://cmt#Person'], 'properties': []},
        'confof': {'classes': ['http://confOf#Person'], 'properties': []},
    }
    cases = [{'id': 'cmt-confOf', 'source': 'cmt', 'target': 'confof'}]
    (tmp_path / 'ALIN-cmt-confOf.rdf').write_text(
        """<Cell>
          <entity1 rdf:resource='http://cmt#Person'/>
          <entity2 rdf:resource='http://confOf#Person'/>
          <relation>=</relation>
        </Cell>""",
        encoding='utf-8',
    )
    collected = module.collect_submissions(tmp_path, ontologies, cases)
    assert collected == {
        'ALIN': {'cmt-confOf': [['http://cmt#Person', 'http://confOf#Person']]}
    }
    (tmp_path / 'mystery.rdf').write_text('<rdf:RDF/>', encoding='utf-8')
    with pytest.raises(SystemExit, match='unrecognised submission file mystery.rdf'):
        module.collect_submissions(tmp_path, ontologies, cases)


def test_extract_ontology_reads_class_notes_only_when_requested(tmp_path: Path) -> None:
    module = _load()
    (tmp_path / 'noted.owl').write_text(
        """<?xml version="1.0"?>
        <rdf:RDF
            xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
            xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
            xmlns:owl="http://www.w3.org/2002/07/owl#"
            xmlns:skos="http://www.w3.org/2004/02/skos/core#"
            xml:base="http://noted.example#">
          <owl:Class rdf:ID="Action">
            <rdfs:label>Action</rdfs:label>
            <skos:definition xml:lang="es">Una accion.</skos:definition>
            <skos:definition xml:lang="en">  A thing
              that happens.  </skos:definition>
            <rdfs:comment>ignored when a definition exists.</rdfs:comment>
          </owl:Class>
          <owl:Class rdf:ID="Comment">
            <rdfs:comment xml:lang="en">Only a comment.</rdfs:comment>
            <rdfs:comment xml:lang="es">Solo un comentario.</rdfs:comment>
          </owl:Class>
          <owl:Class rdf:ID="Silent"/>
        </rdf:RDF>
        """,
        encoding='utf-8',
    )
    plain = module.extract_ontology(tmp_path, 'noted')
    assert all('note' not in entry for entry in plain['document']['classes'])
    noted = module.extract_ontology(tmp_path, 'noted', include_notes=True)
    by_id = {entry['id']: entry for entry in noted['document']['classes']}
    assert by_id['http://noted.example#Action']['note'] == 'A thing that happens.'
    assert by_id['http://noted.example#Comment']['note'] == 'Only a comment.'
    assert 'note' not in by_id['http://noted.example#Silent']


def test_extract_ontology_reads_class_alt_labels_only_when_requested(tmp_path: Path) -> None:
    module = _load()
    (tmp_path / 'aliased.owl').write_text(
        """<?xml version="1.0"?>
        <rdf:RDF
            xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
            xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
            xmlns:owl="http://www.w3.org/2002/07/owl#"
            xmlns:skos="http://www.w3.org/2004/02/skos/core#"
            xml:base="http://aliased.example#">
          <owl:Class rdf:ID="Seat">
            <rdfs:label>Seat of Local Government</rdfs:label>
            <skos:altLabel>Town Hall</skos:altLabel>
            <skos:altLabel>  City Hall  </skos:altLabel>
            <skos:altLabel>Town Hall</skos:altLabel>
            <skos:altLabel>Seat of Local Government</skos:altLabel>
            <skos:altLabel>   </skos:altLabel>
          </owl:Class>
          <owl:Class rdf:ID="Hall">
            <rdfs:label>Hall</rdfs:label>
            <skos:altLabel>Building</skos:altLabel>
          </owl:Class>
          <owl:Class rdf:ID="Plain">
            <rdfs:label>Plain</rdfs:label>
          </owl:Class>
          <owl:NamedIndividual rdf:about="http://aliased.example#unit">
            <skos:altLabel>Ignored Individual Alias</skos:altLabel>
          </owl:NamedIndividual>
        </rdf:RDF>
        """,
        encoding='utf-8',
    )
    plain = module.extract_ontology(tmp_path, 'aliased')
    assert 'classAliases' not in plain
    aliased = module.extract_ontology(tmp_path, 'aliased', include_aliases=True)
    assert aliased['classAliases'] == {
        'http://aliased.example#Hall': ['Building'],
        'http://aliased.example#Seat': ['City Hall', 'Town Hall'],
    }


def test_extract_ontology_prefers_english_labels_then_untagged_then_text_order(
    tmp_path: Path,
) -> None:
    module = _load()
    (tmp_path / 'multi.owl').write_text(
        """<?xml version="1.0"?>
        <rdf:RDF
            xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
            xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
            xmlns:owl="http://www.w3.org/2002/07/owl#"
            xml:base="http://multi.example#">
          <owl:Class rdf:ID="Diaphragm">
            <rdfs:label xml:lang="es">Diafragma</rdfs:label>
            <rdfs:label xml:lang="en">Diaphragm</rdfs:label>
          </owl:Class>
          <owl:Class rdf:ID="Road">
            <rdfs:label xml:lang="fr">Route</rdfs:label>
            <rdfs:label>Road</rdfs:label>
          </owl:Class>
          <owl:Class rdf:ID="Colour">
            <rdfs:label xml:lang="en-GB">Colour</rdfs:label>
            <rdfs:label xml:lang="en">Color</rdfs:label>
          </owl:Class>
          <owl:Class rdf:ID="Alpha">
            <rdfs:label xml:lang="es">Alfa</rdfs:label>
            <rdfs:label xml:lang="de">Zebra</rdfs:label>
          </owl:Class>
        </rdf:RDF>
        """,
        encoding='utf-8',
    )
    extracted = module.extract_ontology(tmp_path, 'multi')
    labels = {entry['id']: entry.get('label') for entry in extracted['document']['classes']}
    assert labels == {
        'http://multi.example#Alpha': 'Alfa',
        'http://multi.example#Colour': 'Color',
        'http://multi.example#Diaphragm': 'Diaphragm',
        'http://multi.example#Road': 'Road',
    }
