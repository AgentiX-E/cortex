/**
 * What the reader does with a shapes graph it cannot fully understand.
 *
 * ## Why this file is separate from `ontology-shapes.test.ts`
 *
 * That file tests constraints against data. This one tests the *reading* of a graph — the step
 * between a file someone wrote and the shapes a validator applies — and the failures here are a
 * different kind: none of them produce a wrong report, they produce a *shorter* one.
 *
 * The suite cannot test this layer. It contains only well-formed shapes, so every one of these
 * branches is invisible to it, and a reader that silently dropped `sh:datatype "string"` (a literal
 * where an IRI belongs) would still print 98/98 while accepting data it should reject. So these are
 * written from the specification's grammar rather than from a case file.
 *
 * ## The rule every case here shares
 *
 * A value this build cannot interpret is **reported** in `ignored`, never dropped. Dropping it makes
 * the shape smaller than the file says and the report shorter than the truth — the failure direction
 * that reads as a passing test.
 */

import { describe, expect, it } from 'vitest';

import { parseNTriples } from '../ntriples.js';
import {
  WELL_KNOWN_SEVERITIES,
  normalizeReportForFullCompliance,
  readComponent,
  readShapesGraph,
  validateShapes,
  type ShapesGraph,
} from '../shapes.js';
import { XSD, iri, literal } from '../terms.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

/** A node shape with one target, plus whatever triples the case adds about `_:shape`. */
function shapesText(...extra: readonly string[]): string {
  return [
    `_:shape <${RDF}type> <${SH}NodeShape> .`,
    `_:shape <${SH}targetNode> <${EX}alice> .`,
    `_:shape <${SH}property> _:property .`,
    `_:property <${SH}path> <${EX}name> .`,
    ...extra,
  ].join('\n');
}

function read(...extra: readonly string[]): ShapesGraph {
  return readShapesGraph(parseNTriples(shapesText(...extra)));
}

/** The second shape in the graph is always the property shape the node shape points at. */
function propertyShape(graph: ShapesGraph) {
  return graph.shapes.find((shape) => shape.path !== undefined);
}

describe('a value the reader cannot interpret is reported, not dropped', () => {
  const cases: readonly (readonly [string, string, string])[] = [
    [
      'a datatype that is not an IRI',
      `_:property <${SH}datatype> "string" .`,
      'sh:datatype (value is not an IRI)',
    ],
    [
      'a node kind outside the six',
      `_:property <${SH}nodeKind> <${SH}Thing> .`,
      'sh:nodeKind (value is not one of the seven node kinds)',
    ],
    [
      'an sh:in that is not a list',
      `_:property <${SH}in> _:notAList .`,
      'sh:in (value is not a list)',
    ],
    [
      'a pattern that is not a literal',
      `_:property <${SH}pattern> <${EX}p> .`,
      'sh:pattern (value is not a literal)',
    ],
    [
      'a languageIn that is not a list',
      `_:property <${SH}languageIn> "en" .`,
      'sh:languageIn (value is not a list)',
    ],
    [
      'a languageIn whose member is not a literal',
      `_:property <${SH}languageIn> _:languages .\n_:languages <${RDF}first> <${EX}en> .\n_:languages <${RDF}rest> <${RDF}nil> .`,
      'sh:languageIn (a member is not a literal)',
    ],
    [
      'a uniqueLang that is not a boolean',
      `_:property <${SH}uniqueLang> "yes" .`,
      'sh:uniqueLang (value is not an xsd:boolean)',
    ],
    [
      'a closed that is not a boolean',
      `_:shape <${SH}closed> "maybe" .`,
      'sh:closed (value is not a boolean)',
    ],
    [
      'an ignoredProperties that is not a list',
      `_:shape <${SH}closed> "true"^^<${XSD}boolean> .\n_:shape <${SH}ignoredProperties> "x" .`,
      'sh:ignoredProperties (value is not a list)',
    ],
    [
      'a repeated value where the grammar allows one',
      `_:property <${SH}datatype> <${XSD}string> .\n_:property <${SH}datatype> <${XSD}integer> .`,
      'sh:datatype (repeated: only the first value is read)',
    ],
    [
      'a comparison whose path is a literal',
      `_:property <${SH}lessThan> "name" .`,
      'sh:lessThan (path not readable: unsupported)',
    ],
    [
      'an sh:and that is not a list',
      `_:shape <${SH}and> "members" .`,
      'sh:and (value is not a list)',
    ],
    [
      'a pattern that is not a valid regular expression',
      `_:property <${SH}pattern> "^(" .`,
      `sh:pattern "^(" is not a valid regular expression`,
    ],
  ];

  for (const [label, triples, reason] of cases) {
    it(`reports ${label}`, () => {
      const graph = read(...triples.split('\n'));
      expect(graph.ignored).toContain(reason);
    });
  }

  it('reads a path that is a literal as unreadable, naming the reason', () => {
    const graph = readShapesGraph(
      parseNTriples(`_:shape <${RDF}type> <${SH}NodeShape> .\n_:shape <${SH}path> "name" .`),
    );
    expect(graph.ignored).toEqual(['sh:path (unsupported: a literal cannot be a path)']);
  });

  it('accepts closed false as a declaration rather than a refusal', () => {
    // The two booleans are different: `false` is a shape saying "not closed", `"maybe"` is a shape
    // saying something this build cannot read. Collapsing them would make one of the two silent.
    const graph = read(`_:shape <${SH}closed> "false"^^<${XSD}boolean> .`);
    expect(graph.ignored).toEqual([]);
    expect(graph.shapes[0]?.constraints).toEqual([]);
  });

  it('keeps a pattern whose flags it does support, and reads q as a literal string', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}pattern> "a.b" .`,
          `_:property <${SH}flags> "q" .`,
        ].join('\n'),
      ),
    );
    expect(graph.ignored).toEqual([]);
    const withName = (value: string) => [
      { s: iri(`${EX}alice`), p: iri(`${EX}name`), o: literal(value) },
    ];
    // `q` means the pattern is a literal string, so `.` is a dot: `axb` violates and `a.b` does not.
    expect(validateShapes(withName('axb'), graph).results).toHaveLength(1);
    expect(validateShapes(withName('a.b'), graph).results).toEqual([]);
  });

  it('reports a regex it cannot compile instead of conforming to it', () => {
    // Before this arm existed the validator hit `break` and the graph conformed: a shape that says
    // "must match ^(" was satisfied by any string. Blocked at read time is the honest answer.
    const graph = read(`_:property <${SH}pattern> "^(" .`);
    expect(propertyShape(graph)?.constraints).toEqual([]);
    expect(graph.ignored).toHaveLength(1);
  });
});

describe('the severities a report can carry', () => {
  it('keeps a custom IRI verbatim and renders the three well-known ones by name', () => {
    expect(WELL_KNOWN_SEVERITIES).toEqual(['Violation', 'Warning', 'Info', 'Debug', 'Trace']);
    const custom = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}severity> <${EX}Blocking> .`,
          `_:shape <${SH}minCount> "1"^^<${XSD}integer> .`,
        ].join('\n'),
      ),
    );
    expect(custom.shapes[0]?.severity).toBe(`${EX}Blocking`);
  });

  it('carries a message the shape states, and none when it states none', () => {
    const withMessage = read(`_:property <${SH}message> "a name is required" .`);
    expect(withMessage.shapes.find((shape) => shape.path !== undefined)?.message).toBe(
      'a name is required',
    );
    expect(read().shapes.find((shape) => shape.path !== undefined)?.message).toBeUndefined();
  });
});

describe('the lexical forms this build checks', () => {
  const malformed: readonly (readonly [string, string])[] = [
    ['decimal', '1,5'],
    ['float', '1.5.5'],
    ['double', 'one'],
    ['dateTime', '2020-01-01T00:00'],
    ['time', '25:00'],
    ['date', '2020-1-1'],
    ['boolean', 'yes'],
    ['integer', 'aldi'],
    ['byte', '300'],
    ['int', '1e200'],
  ];

  for (const [local, value] of malformed) {
    it(`refuses ${JSON.stringify(value)} as ${local}`, () => {
      const graph = readShapesGraph(
        parseNTriples(
          [
            `_:shape <${RDF}type> <${SH}NodeShape> .`,
            `_:shape <${SH}targetNode> <${EX}alice> .`,
            `_:shape <${SH}property> _:property .`,
            `_:property <${SH}path> <${EX}name> .`,
            `_:property <${SH}datatype> <${XSD}${local}> .`,
          ].join('\n'),
        ),
      );
      const data = [
        {
          s: { kind: 'iri' as const, value: `${EX}alice` },
          p: { kind: 'iri' as const, value: `${EX}name` },
          o: { kind: 'literal' as const, value, datatype: `${XSD}${local}` },
        },
      ];
      expect(validateShapes(data, graph).results).toHaveLength(1);
    });
  }

  it('accepts the well-formed form of each of them', () => {
    const wellFormed: readonly (readonly [string, string])[] = [
      ['decimal', '.5'],
      ['float', '1.5e3'],
      ['double', 'INF'],
      ['dateTime', '2020-01-01T00:00:00Z'],
      ['time', '23:59:59.5'],
      ['date', '2020-01-01'],
      ['byte', '-128'],
      ['int', '2147483647'],
    ];
    for (const [local, value] of wellFormed) {
      const graph = readShapesGraph(
        parseNTriples(
          [
            `_:shape <${RDF}type> <${SH}NodeShape> .`,
            `_:shape <${SH}targetNode> <${EX}alice> .`,
            `_:shape <${SH}property> _:property .`,
            `_:property <${SH}path> <${EX}name> .`,
            `_:property <${SH}datatype> <${XSD}${local}> .`,
          ].join('\n'),
        ),
      );
      const data = [
        {
          s: { kind: 'iri' as const, value: `${EX}alice` },
          p: { kind: 'iri' as const, value: `${EX}name` },
          o: { kind: 'literal' as const, value, datatype: `${XSD}${local}` },
        },
      ];
      expect(validateShapes(data, graph).results).toEqual([]);
    }
  });

  it('rejects a node that is not a literal at all', () => {
    // `sh:datatype` over an IRI value: the value is not a literal, so it cannot be of that datatype.
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}datatype> <${XSD}string> .`,
        ].join('\n'),
      ),
    );
    const data = [
      {
        s: { kind: 'iri' as const, value: `${EX}alice` },
        p: { kind: 'iri' as const, value: `${EX}name` },
        o: { kind: 'iri' as const, value: `${EX}bob` },
      },
    ];
    expect(validateShapes(data, graph).results).toHaveLength(1);
  });

  it('declines to check a datatype whose lexical form it does not implement', () => {
    // `xsd:hexBinary` is on the declined list, so a malformed one conforms -- and the list is
    // published through `ontologySupport().declinedDatatypes` so that this is a reading, not a
    // surprise. The test states the gap on purpose: a gap nobody asserts is a gap that grows.
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}datatype> <${XSD}hexBinary> .`,
        ].join('\n'),
      ),
    );
    const data = [
      {
        s: { kind: 'iri' as const, value: `${EX}alice` },
        p: { kind: 'iri' as const, value: `${EX}name` },
        o: { kind: 'literal' as const, value: 'zz', datatype: `${XSD}hexBinary` },
      },
    ];
    expect(validateShapes(data, graph).results).toEqual([]);
  });
});

describe('comparing two values', () => {
  function rangeReport(bound: string, value: string, datatype: string) {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}minInclusive> ${bound} .`,
        ].join('\n'),
      ),
    );
    const data = [
      {
        s: { kind: 'iri' as const, value: `${EX}alice` },
        p: { kind: 'iri' as const, value: `${EX}name` },
        o: { kind: 'literal' as const, value, datatype },
      },
    ];
    return validateShapes(data, graph).results;
  }

  it('refuses to order a malformed integer against a bound', () => {
    // `Number('aldi')` is `NaN` and a comparator written with `<` would call the pair unordered but
    // not a violation. Incomparable is a violation here, which is why the lexical form is checked
    // before the value is parsed.
    expect(
      rangeReport('"1"^^<http://www.w3.org/2001/XMLSchema#integer>', 'aldi', `${XSD}integer`),
    ).toHaveLength(1);
  });

  it('orders strings by code point and booleans the same way', () => {
    const strings = rangeReport('"b"', 'a', `${XSD}string`);
    expect(strings).toHaveLength(1);
    const booleans = rangeReport(
      '"true"^^<http://www.w3.org/2001/XMLSchema#boolean>',
      'false',
      `${XSD}boolean`,
    );
    expect(booleans).toHaveLength(1);
  });

  it('treats two dates without zones as comparable, and one with a zone as not', () => {
    const both = rangeReport(
      '"2020-01-02"^^<http://www.w3.org/2001/XMLSchema#date>',
      '2020-01-01',
      `${XSD}date`,
    );
    expect(both).toHaveLength(1);
    // Incomparable is reported, not silently satisfied: the pair has no order and pretending it does
    // is the defect `core/node/minInclusive-003` is written for.
    const mixed = rangeReport(
      '"2020-01-02Z"^^<http://www.w3.org/2001/XMLSchema#date>',
      '2020-01-01',
      `${XSD}date`,
    );
    expect(mixed).toHaveLength(1);
  });

  it('reports a date that matches the shape of the grammar but not the calendar', () => {
    expect(
      rangeReport(
        '"2020-01-02"^^<http://www.w3.org/2001/XMLSchema#date>',
        '2020-13-45',
        `${XSD}date`,
      ),
    ).toHaveLength(1);
  });
});

describe('values that are present but unusable', () => {
  it('reports a count it cannot parse instead of keeping a constraint that never fires', () => {
    // `sh:minCount "lots"`: `Number` gives NaN, and a constraint with a NaN count compares false
    // against every value, so it would pass everything the shape asked it to check.
    const graph = read(`_:property <${SH}minCount> "lots" .`);
    expect(propertyShape(graph)?.constraints).toEqual([]);
    expect(graph.ignored).toEqual(['sh:minCount (value is not a number)']);
  });

  it('reads a message only when it is a literal', () => {
    const graph = read(`_:property <${SH}message> _:blank .`);
    expect(propertyShape(graph)?.message).toBeUndefined();
  });

  it('reports a path that recurses rather than a path it could not read', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> _:loop .`,
          `_:loop <${SH}zeroOrMorePath> _:loop .`,
        ].join('\n'),
      ),
    );
    // The detail is empty for `recursive` because the issue carries no further information: the node
    // is well-formed and the reader's budget is what ran out.
    expect(graph.ignored).toContain('sh:path (recursive)');
  });

  it('reports a nodeKind written as a literal', () => {
    const graph = read(`_:property <${SH}nodeKind> "iri" .`);
    expect(graph.ignored).toContain('sh:nodeKind (value is not one of the seven node kinds)');
  });

  it('carries a nested property shape without a path, and one that is deactivated', () => {
    // `sh:property` may point at a node shape (no path) and at a deactivated shape; both are legal
    // and both would be dropped by a reader that assumed every child has a path.
    const graph = read(
      `_:property <${SH}property> _:child .\n_:child <${SH}targetNode> <${EX}alice> .`,
    );
    const property = propertyShape(graph);
    expect(property?.properties).toHaveLength(1);
    expect(property?.properties[0]?.path).toBeUndefined();

    const deactivated = read(
      `_:property <${SH}property> _:child .\n_:child <${SH}deactivated> "true"^^<${XSD}boolean> .`,
    );
    expect(propertyShape(deactivated)?.properties[0]?.deactivated).toBe(true);
  });

  it('refuses to compare a value that has no numeric reading', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}minInclusive> "1"^^<${XSD}double> .`,
        ].join('\n'),
      ),
    );
    const value = (datatype: string, text: string) => [
      { s: iri(`${EX}alice`), p: iri(`${EX}name`), o: literal(text, datatype) },
    ];
    // A datatype outside XSD has no numeric reading at all, and an infinite value is not comparable
    // with a bound: both are incomparable, and incomparable is a violation.
    expect(validateShapes(value(`${EX}Custom`, '5'), graph).results).toHaveLength(1);
    expect(validateShapes(value(`${XSD}double`, '1e999'), graph).results).toHaveLength(1);
  });

  it('rejects a blank node where a datatype is required', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}datatype> <${XSD}string> .`,
        ].join('\n'),
      ),
    );
    const data = [
      { s: iri(`${EX}alice`), p: iri(`${EX}name`), o: { kind: 'blank' as const, label: 'b0' } },
    ];
    expect(validateShapes(data, graph).results).toHaveLength(1);
  });

  it('terminates on shapes that refer to each other through sh:node', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:a <${RDF}type> <${SH}NodeShape> .`,
          `_:a <${SH}targetNode> <${EX}alice> .`,
          `_:a <${SH}node> _:b .`,
          `_:b <${SH}node> _:a .`,
        ].join('\n'),
      ),
    );
    // Two shapes pointing at each other: without a depth cap this is a stack overflow, which is a
    // crash in a library rather than an error a caller can handle.
    expect(validateShapes([], graph).conforms).toBe(true);
  });

  it('ignores sh:closed on a property shape, which is a node-shape constraint', () => {
    const graph = read(`_:property <${SH}closed> "true"^^<${XSD}boolean> .`);
    expect(validateShapes([], graph).conforms).toBe(true);
  });

  it('treats a qualified count as non-disjoint unless it says otherwise', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}qualifiedValueShape> _:stringShape .`,
          `_:property <${SH}qualifiedMinCount> "1"^^<${XSD}integer> .`,
          `_:stringShape <${SH}datatype> <${XSD}string> .`,
        ].join('\n'),
      ),
    );
    expect(graph.ignored).toEqual([]);
    expect(
      validateShapes([{ s: iri(`${EX}alice`), p: iri(`${EX}name`), o: literal('x') }], graph)
        .conforms,
    ).toBe(true);
  });
});

describe('the branches a hand-built shape can reach but a file cannot', () => {
  it('ignores a severity written as a literal', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}severity> "High" .`,
        ].join('\n'),
      ),
    );
    expect(graph.shapes[0]?.severity).toBeUndefined();
  });

  it('reports a count written as a node', () => {
    const graph = read(`_:property <${SH}maxCount> _:blank .`);
    expect(graph.ignored).toContain('sh:maxCount (value is not a number)');
  });

  it('keeps the flags it understands when they are not q', () => {
    const graph = read(`_:property <${SH}pattern> "^a" .\n_:property <${SH}flags> "i" .`);
    expect(graph.ignored).toEqual([]);
    expect(propertyShape(graph)?.constraints[0]).toMatchObject({ pattern: '^a', flags: 'i' });
  });

  it('does nothing for a pattern a hand-built shape states and the reader cannot compile', () => {
    // A caller that constructs `ShapesGraph` values directly — the documented way to avoid parsing —
    // can state a pattern no engine can compile. The validator skips it rather than throwing: a
    // constraint that cannot run is not a crash.
    const shapes: ShapesGraph = {
      shapes: [
        {
          id: 'hand',
          targets: [{ kind: 'node', node: iri(`${EX}alice`) }],
          constraints: [],
          properties: [
            {
              id: 'hand#name',
              path: { kind: 'predicate', iri: `${EX}name` },
              targets: [],
              constraints: [{ component: 'sh:PatternConstraintComponent', pattern: '^(' }],
              properties: [],
            },
          ],
        },
      ],
      ignored: [],
    };
    expect(
      validateShapes([{ s: iri(`${EX}alice`), p: iri(`${EX}name`), o: literal('x') }], shapes),
    ).toMatchObject({
      conforms: true,
      results: [],
    });
  });

  it('carries the message a shape states into the result it produces', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}property> _:property .`,
          `_:property <${SH}path> <${EX}name> .`,
          `_:property <${SH}minCount> "1"^^<${XSD}integer> .`,
          // On the shape that states the constraint, not on the one that points at it: a message
          // belongs to the shape whose check failed, which is what makes it actionable.
          `_:property <${SH}message> "person needs a name" .`,
        ].join('\n'),
      ),
    );
    expect(validateShapes([], graph).results[0]?.message).toBe('person needs a name');
  });

  it('projects a row with no resultPath as an empty cell rather than dropping the row', () => {
    // A node-shape constraint has no path; the projection keeps six columns for every row so two
    // reports line up column for column.
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}class> <${EX}Person> .`,
        ].join('\n'),
      ),
    );
    const rows = normalizeReportForFullCompliance(validateShapes([], graph)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.split('|')[1]).toBe('');
  });
});

describe('two more branches the spec allows and a file can state', () => {
  it('accepts a set of flags rather than a single one', () => {
    // `i`, `s`, `m` and `u` all map to RegExp modifiers; a reader that took only the first would
    // silently drop the rest of the set.
    const graph = read(`_:property <${SH}pattern> "^a" .\n_:property <${SH}flags> "iu" .`);
    expect(graph.ignored).toEqual([]);
    expect(propertyShape(graph)?.constraints[0]).toMatchObject({ flags: 'iu' });
  });

  it('carries a message on a closed-shape violation', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}alice> .`,
          `_:shape <${SH}closed> "true"^^<${XSD}boolean> .`,
          `_:shape <${SH}message> "no properties allowed" .`,
        ].join('\n'),
      ),
    );
    const report = validateShapes(
      [{ s: iri(`${EX}alice`), p: iri(`${EX}extra`), o: literal('x') }],
      graph,
    );
    expect(report.results[0]?.message).toBe('no properties allowed');
  });
});

/**
 * The census: what the graph states about a shape and the reader did not use.
 *
 * The distinction this block protects is the one the whole layer turns on. A validator has two ways
 * to be wrong: it can answer `false` where the truth is `true`, or it can answer `true` over a
 * smaller question than the one asked. The first is visible in a diff. The second is not — the
 * report is simply shorter — and it is the reason `sh:sparql` may not be dropped in silence.
 */
describe('a SHACL predicate the reader does not interpret is counted', () => {
  const BASE = [
    `_:shape <${RDF}type> <${SH}NodeShape> .`,
    `_:shape <${SH}targetNode> <${EX}alice> .`,
  ] as const;

  function graphOf(...lines: readonly string[]): ShapesGraph {
    return readShapesGraph(parseNTriples([...BASE, ...lines].join('\n')));
  }

  // No named family is unread since round 254; the two tests below stand in for the empty table.
  it('reports a malformed sh:js value as unread while the rest still runs', () => {
    // `sh:js` is interpreted now (SHACL-JS §6), but its value must be a node; a literal is malformed
    // and is counted rather than dropped in silence, while the constraints the reader understands
    // still run.
    const graph = graphOf(
      `_:shape <${SH}js> "not a node" .`,
      `_:shape <${SH}property> _:property .`,
      `_:property <${SH}path> <${EX}name> .`,
      `_:property <${SH}minCount> "1"^^<${XSD}integer> .`,
    );
    expect(graph.ignored).toEqual(['sh:js (value is not a node)']);
    expect(validateShapes([], graph).results).toHaveLength(1);
    expect(
      validateShapes([{ s: iri(`${EX}alice`), p: iri(`${EX}name`), o: literal('a') }], graph)
        .results,
    ).toEqual([]);
  });

  it('reports a shape predicate nobody read with the generic message, not a family name', () => {
    // The named-family table is empty since round 254. A predicate outside it still cannot vanish:
    // the census says it was not interpreted, which is a different sentence from a known gap.
    expect(graphOf(`_:shape <${SH}futureComponent> _:object .`).ignored).toEqual([
      'sh:futureComponent (not interpreted) on B_:shape',
    ]);
  });

  it('reports a malformed sh:sparql value as unread while the rest still runs', () => {
    // `sh:sparql` is interpreted now, but its value must be a node; a literal is malformed and is
    // counted rather than dropped in silence, while the constraints the reader understands still run.
    const graph = graphOf(
      `_:shape <${SH}sparql> "not a node" .`,
      `_:shape <${SH}property> _:property .`,
      `_:property <${SH}path> <${EX}name> .`,
      `_:property <${SH}minCount> "1"^^<${XSD}integer> .`,
    );
    expect(graph.ignored).toEqual(['sh:sparql (value is not a node)']);
    expect(validateShapes([], graph).results).toHaveLength(1);
    expect(
      validateShapes([{ s: iri(`${EX}alice`), p: iri(`${EX}name`), o: literal('a') }], graph)
        .results,
    ).toEqual([]);
  });

  it('reads a SPARQL-based constraint, a rule and an entailment regime without counting them', () => {
    const graph = graphOf(
      `_:shape <${SH}sparql> _:constraint .`,
      `_:constraint <${SH}select> "SELECT ?this WHERE { }" .`,
      `_:shape <${SH}rule> _:rule .`,
      `_:rule <${RDF}type> <${SH}SPARQLRule> .`,
      `_:rule <${SH}construct> "CONSTRUCT { } WHERE { }" .`,
      `_:shape <${SH}entailment> <http://www.w3.org/ns/entailment/RDFS> .`,
    );
    expect(graph.ignored).toEqual([]);
    expect(graph.entailments).toEqual(['http://www.w3.org/ns/entailment/RDFS']);
    // The shape asks for the RDFS regime and a SPARQL constraint, but no query port is bound and
    // RDFS is a supported regime that needs no port: only the constraint fails here.
    const report = validateShapes([], graph, {});
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      'sh:sparql on B_:shape was not evaluated: no query port is bound',
    ]);
  });

  it('counts a malformed rule value and a non-IRI entailment value as unread', () => {
    const graph = graphOf(
      `_:shape <${SH}rule> "not a node" .`,
      `_:shape <${SH}entailment> "not an IRI" .`,
    );
    expect(graph.ignored).toEqual([
      'sh:entailment (value L"not an IRI"^^<http://www.w3.org/2001/XMLSchema#string> is not an IRI)',
      'sh:rule (value is not a node)',
    ]);
  });

  it('says nothing about the predicates the specification marks informative', () => {
    // Every DASH-generated shapes graph carries these. A channel that fires on them is a channel a
    // caller learns to skip, which costs exactly the cases that matter.
    const graph = graphOf(
      `_:shape <${SH}name> "a name" .`,
      `_:shape <${SH}description> "a description" .`,
      `_:shape <${SH}order> "1"^^<${XSD}integer> .`,
      `_:shape <${SH}group> <${EX}group> .`,
      `_:shape <${SH}defaultValue> "none" .`,
    );
    expect(graph.ignored).toEqual([]);
  });

  it('does not count data triples that happen to use the sh: namespace', () => {
    // `node/qualifiedValueShape-001` serves as both graphs and writes `ex:Observation1 sh:nodeShape
    // ex:Shape` on an instance. An instance is not a shape; a census over the whole file would block
    // that case for a triple the expected report does not mention.
    const graph = graphOf(`<${EX}alice> <${SH}nodeShape> <${EX}Shape> .`);
    expect(graph.ignored).toEqual([]);
  });

  it('counts per shape, so a caller can find the shape that narrowed the answer', () => {
    const graph = readShapesGraph(
      parseNTriples(
        [
          ...BASE,
          `_:shape <${SH}target> _:selector .`,
          `_:other <${RDF}type> <${SH}NodeShape> .`,
          `_:other <${SH}targetNode> <${EX}alice> .`,
          `_:other <${SH}futureComponent> _:function .`,
          `_:third <${RDF}type> <${SH}NodeShape> .`,
          `_:third <${SH}targetNode> <${EX}alice> .`,
          `_:third <${SH}target> _:otherSelector .`,
        ].join('\n'),
      ),
    );
    // Two shapes stating an untyped `sh:target` give two entries, and the entries are sorted: a
    // census that collapsed them would report one gap where there are two.
    expect(graph.ignored).toEqual([
      'sh:futureComponent (not interpreted) on B_:other',
      'sh:target (custom target has no rdf:type) on B_:shape',
      'sh:target (custom target has no rdf:type) on B_:third',
    ]);
  });

  /**
   * Every predicate `fill` reads, with a value it accepts.
   *
   * This is a lock, not a proof. The proof is structural: `consumed` is recorded by the reads
   * themselves, so a predicate cannot be implemented without leaving the census. What this table
   * catches is the other direction — a read that is removed, or moved behind a condition that no
   * longer holds — which would turn an implemented constraint into a reported gap without failing
   * anything else.
   */
  const INTERPRETED: readonly (readonly [string, readonly string[]])[] = [
    ['path', [`_:shape <${SH}path> <${EX}name> .`]],
    ['targetNode', [`_:shape <${SH}targetNode> <${EX}alice> .`]],
    ['targetClass', [`_:shape <${SH}targetClass> <${EX}Person> .`]],
    ['targetSubjectsOf', [`_:shape <${SH}targetSubjectsOf> <${EX}knows> .`]],
    ['targetObjectsOf', [`_:shape <${SH}targetObjectsOf> <${EX}knows> .`]],
    [
      'target',
      [
        `_:shape <${SH}target> _:target .`,
        `_:target <${RDF}type> <${SH}SPARQLTarget> .`,
        `_:target <${SH}select> "SELECT ?this WHERE { ?this ?p ?o }" .`,
      ],
    ],
    [
      'target (JavaScript)',
      [
        `_:shape <${SH}target> _:target .`,
        `_:target <${RDF}type> <${SH}JSTarget> .`,
        `_:target <${SH}jsFunctionName> "target" .`,
        `_:target <${SH}jsLibrary> _:library .`,
        `_:library <${SH}jsLibraryURL> "https://example.test/target.js"^^<${XSD}anyURI> .`,
      ],
    ],
    ['property', [`_:shape <${SH}property> _:child .`, `_:child <${SH}path> <${EX}name> .`]],
    ['severity', [`_:shape <${SH}severity> <${SH}Warning> .`]],
    ['message', [`_:shape <${SH}message> "text" .`]],
    ['deactivated', [`_:shape <${SH}deactivated> "true"^^<${XSD}boolean> .`]],
    ['minCount', [`_:shape <${SH}minCount> "1"^^<${XSD}integer> .`]],
    ['maxCount', [`_:shape <${SH}maxCount> "2"^^<${XSD}integer> .`]],
    ['datatype', [`_:shape <${SH}datatype> <${XSD}string> .`]],
    ['nodeKind', [`_:shape <${SH}nodeKind> <${SH}IRI> .`]],
    ['class', [`_:shape <${SH}class> <${EX}Person> .`]],
    [
      'in',
      [
        `_:shape <${SH}in> _:list .`,
        `_:list <${RDF}first> <${EX}a> .`,
        `_:list <${RDF}rest> <${RDF}nil> .`,
      ],
    ],
    ['hasValue', [`_:shape <${SH}hasValue> <${EX}a> .`]],
    ['minLength', [`_:shape <${SH}minLength> "1"^^<${XSD}integer> .`]],
    ['maxLength', [`_:shape <${SH}maxLength> "9"^^<${XSD}integer> .`]],
    ['pattern', [`_:shape <${SH}pattern> "^a" .`]],
    ['flags', [`_:shape <${SH}pattern> "^a" .`, `_:shape <${SH}flags> "i" .`]],
    ['minInclusive', [`_:shape <${SH}minInclusive> "1"^^<${XSD}integer> .`]],
    ['maxInclusive', [`_:shape <${SH}maxInclusive> "9"^^<${XSD}integer> .`]],
    ['minExclusive', [`_:shape <${SH}minExclusive> "0"^^<${XSD}integer> .`]],
    ['maxExclusive', [`_:shape <${SH}maxExclusive> "9"^^<${XSD}integer> .`]],
    ['equals', [`_:shape <${SH}equals> <${EX}name> .`]],
    ['disjoint', [`_:shape <${SH}disjoint> <${EX}name> .`]],
    ['lessThan', [`_:shape <${SH}lessThan> <${EX}name> .`]],
    ['lessThanOrEquals', [`_:shape <${SH}lessThanOrEquals> <${EX}name> .`]],
    [
      'languageIn',
      [
        `_:shape <${SH}languageIn> _:list .`,
        `_:list <${RDF}first> "en" .`,
        `_:list <${RDF}rest> <${RDF}nil> .`,
      ],
    ],
    ['uniqueLang', [`_:shape <${SH}uniqueLang> "true"^^<${XSD}boolean> .`]],
    ['closed', [`_:shape <${SH}closed> "true"^^<${XSD}boolean> .`]],
    [
      'ignoredProperties',
      [
        `_:shape <${SH}closed> "true"^^<${XSD}boolean> .`,
        `_:shape <${SH}ignoredProperties> _:list .`,
        `_:list <${RDF}first> <${EX}x> .`,
        `_:list <${RDF}rest> <${RDF}nil> .`,
      ],
    ],
    [
      'and',
      [
        `_:shape <${SH}and> _:list .`,
        `_:list <${RDF}first> _:member .`,
        `_:list <${RDF}rest> <${RDF}nil> .`,
        `_:member <${SH}datatype> <${XSD}string> .`,
      ],
    ],
    [
      'or',
      [
        `_:shape <${SH}or> _:list .`,
        `_:list <${RDF}first> _:member .`,
        `_:list <${RDF}rest> <${RDF}nil> .`,
        `_:member <${SH}datatype> <${XSD}string> .`,
      ],
    ],
    [
      'xone',
      [
        `_:shape <${SH}xone> _:list .`,
        `_:list <${RDF}first> _:member .`,
        `_:list <${RDF}rest> <${RDF}nil> .`,
        `_:member <${SH}datatype> <${XSD}string> .`,
      ],
    ],
    ['not', [`_:shape <${SH}not> _:member .`, `_:member <${SH}datatype> <${XSD}string> .`]],
    ['node', [`_:shape <${SH}node> _:member .`, `_:member <${SH}datatype> <${XSD}string> .`]],
    [
      'qualifiedValueShape',
      [
        `_:shape <${SH}qualifiedValueShape> _:member .`,
        `_:member <${SH}datatype> <${XSD}string> .`,
      ],
    ],
    ['qualifiedMinCount', [`_:shape <${SH}qualifiedMinCount> "1"^^<${XSD}integer> .`]],
    ['qualifiedMaxCount', [`_:shape <${SH}qualifiedMaxCount> "2"^^<${XSD}integer> .`]],
    [
      'qualifiedValueShapesDisjoint',
      [`_:shape <${SH}qualifiedValueShapesDisjoint> "true"^^<${XSD}boolean> .`],
    ],
    [
      'sparql',
      [
        `_:shape <${SH}sparql> _:constraint .`,
        `_:constraint <${SH}select> "SELECT ?this WHERE { }" .`,
      ],
    ],
    [
      'js',
      [
        `_:shape <${SH}js> _:javascript .`,
        `_:javascript <${SH}jsFunctionName> "validate" .`,
        `_:javascript <${SH}jsLibrary> _:library .`,
        `_:library <${SH}jsLibraryURL> "https://example.test/validate.js"^^<${XSD}anyURI> .`,
      ],
    ],
    [
      'rule',
      [
        `_:shape <${SH}rule> _:rule .`,
        `_:rule <${RDF}type> <${SH}SPARQLRule> .`,
        `_:rule <${SH}construct> "CONSTRUCT { } WHERE { }" .`,
      ],
    ],
    ['entailment', [`_:shape <${SH}entailment> <http://www.w3.org/ns/entailment/RDFS> .`]],
    ['expression', [`_:shape <${SH}expression> <${EX}true> .`]],
    ['nodeByExpression', [`_:shape <${SH}nodeByExpression> <${EX}shape> .`]],
  ];

  for (const [property, lines] of INTERPRETED) {
    it(`reads sh:${property} without reporting it`, () => {
      // An implementation of this predicate is a fact about the code; a *report* of it would mean
      // the code stopped reading. The value is one the reader accepts, so a well-formed graph is
      // silent end to end — no census entry and nothing else reported either.
      expect(graphOf(...lines).ignored).toEqual([]);
    });
  }

  it('reads a JavaScript custom target and its target type without a census entry', () => {
    // A target type's parameter nodes carry `sh:path` like a property shape; they are declarations,
    // not shapes, and a reader that forgot the parameter set would either make a property shape out
    // of them or count `sh:parameter` as unread.
    const graph = graphOf(
      `_:shape <${SH}target> _:target .`,
      `_:target <${RDF}type> <${EX}ByCountry> .`,
      `_:target <${EX}country> <${EX}germany> .`,
      `<${EX}ByCountry> <${RDF}type> <${SH}JSTargetType> .`,
      `<${EX}ByCountry> <${SH}jsFunctionName> "byCountry" .`,
      `<${EX}ByCountry> <${SH}jsLibrary> _:library .`,
      `_:library <${SH}jsLibraryURL> "https://example.test/target.js"^^<${XSD}anyURI> .`,
      `<${EX}ByCountry> <${SH}parameter> _:parameter .`,
      `_:parameter <${SH}path> <${EX}country> .`,
    );
    expect(graph.ignored).toEqual([]);
    expect(graph.shapes).toHaveLength(1);
    expect(graph.shapes[0]?.targets.find((target) => target.kind === 'js')).toMatchObject({
      kind: 'js',
      functionName: 'byCountry',
      bindings: { country: iri(`${EX}germany`) },
    });
  });

  it('reads a JavaScript rule without listing it as a shape', () => {
    // A `sh:JSRule` node is a rule, not a shape: its `sh:jsFunctionName`/`sh:jsLibrary` belong to
    // the executable, and the graph's shape list must not grow a shape made out of the rule node.
    const graph = graphOf(
      `_:shape <${SH}rule> _:rule .`,
      `_:rule <${RDF}type> <${SH}JSRule> .`,
      `_:rule <${SH}jsFunctionName> "computeArea" .`,
      `_:rule <${SH}jsLibrary> _:library .`,
      `_:library <${SH}jsLibraryURL> "https://example.test/rule.js"^^<${XSD}anyURI> .`,
    );
    expect(graph.ignored).toEqual([]);
    expect(graph.shapes).toHaveLength(1);
    expect(graph.shapes[0]?.rules).toMatchObject([{ kind: 'js', functionName: 'computeArea' }]);
  });
});

describe('two readings a hand-built graph can reach and a file cannot', () => {
  it('reads a custom component IRI as itself and no component from anything else', () => {
    // `readComponent` is the inverse of the rendering the validator performs on
    // `sh:sourceConstraintComponent`. A custom constraint component is named by an IRI outside the
    // SHACL namespace (section 6), so such an IRI is its own component; a literal is nothing, and a
    // `sh:` name the reader does not implement is not a component either.
    expect(readComponent(literal('sh:MinCountConstraintComponent'))).toBeUndefined();
    expect(readComponent(iri(`${EX}MinCountConstraintComponent`))).toBe(
      `${EX}MinCountConstraintComponent`,
    );
    expect(readComponent(iri(`${SH}NotAnImplementedComponent`))).toBeUndefined();
    expect(readComponent(undefined)).toBeUndefined();
  });

  it('treats a reference to a shape it does not hold as stating no constraint', () => {
    // Unreachable from a file: `readShapesGraph` registers every shape before filling it, so a
    // `sh:node` target is always in the map. Kept for the documented way of building a graph by
    // hand, where the vacuous answer is the only one available: no shape, no constraints to fail.
    const shapes: ShapesGraph = {
      shapes: [
        {
          id: 'a',
          targets: [{ kind: 'node', node: iri(`${EX}alice`) }],
          constraints: [{ component: 'sh:NodeConstraintComponent', shape: 'missing' }],
          properties: [],
        },
      ],
      ignored: [],
    };
    expect(validateShapes([], shapes).conforms).toBe(true);
  });
});
