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
      'sh:nodeKind (value is not one of the six node kinds)',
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
    expect(WELL_KNOWN_SEVERITIES).toEqual(['Violation', 'Warning', 'Info']);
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
    expect(graph.ignored).toContain('sh:nodeKind (value is not one of the six node kinds)');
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
