/**
 * The ontology scale instrument: LUBM-shaped and WatDiv-shaped load curves over the kernel's
 * index and predicate partition.
 *
 * ## What this module owns, and what it deliberately does not
 *
 * It owns three things that can be pinned by a test: the deterministic synthetic generators, the
 * conjunctive query evaluator that runs over the kernel's `QuadIndex`, and the least-squares
 * arithmetic the scale gate reads. It does **not** own the stopwatch. Timing lives in
 * `tools/ontology-scale.mjs` because a reading in milliseconds is a property of the runner, not of
 * the code, and a unit test that asserted on wall-clock time would be asserting on the machine.
 *
 * ## Why synthetic, and why the label says so
 *
 * The official UBA generator for LUBM is a Java program that is not part of this repository, and
 * downloading it at benchmark time would make the curve depend on a third-party network fetch.
 * The generators here are therefore **shaped** like the two benchmarks — the LUBM vocabulary
 * (university → department → professor/course/student) and the WatDiv entity graph (user, item,
 * offer, retailer, review) — with deterministic sizes so a curve can be reproduced byte for byte.
 * The published UBA reference line (LUBM1 82,415 triples, LUBM5 2,224,750 triples) is context, not
 * a claim: this module never reports its own triple counts as UBA output.
 *
 * ## Why the query evaluator lives here rather than in the tool
 *
 * The C7 acceptance target is "query answers identical + scale curve R² ≥ 0.95". A CLI that
 * joined quads by hand could satisfy the second while ignoring the first, or satisfy the first
 * with a scan that is quadratic and never passes the second. Expressing the queries as a small
 * conjunctive algebra over the product's `QuadIndex` gives one implementation both the tool and
 * the tests call, and the per-file coverage gate reaches every branch of it.
 */

import {
  codePointCompare,
  indexQuads,
  iri,
  literal,
  partitionByPredicate,
  sha256Hex,
  termKey,
  type Quad,
  type QuadIndex,
  type Term,
} from '@agentix-e/cortex-core/ontology';

/** The LUBM vocabulary namespace used by the shaped generator and its queries. */
const LUBM = 'http://swat.cse.lehigh.edu/onto/univ-bench.owl#';

/** The WatDiv vocabulary namespace used by the shaped generator and its queries. */
const WATDIV = 'http://watdiv.example/vocab#';

/** The RDF vocabulary pieces the shapes and queries use. */
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

/** One term in a conjunctive query: a variable or a fixed kernel term. */
export type QueryTerm =
  | { readonly kind: 'var'; readonly name: string }
  | { readonly kind: 'constant'; readonly term: Term };

/** One triple pattern of a conjunctive query. */
export type TriplePattern = {
  readonly subject: QueryTerm;
  readonly predicate: QueryTerm;
  readonly object: QueryTerm;
};

/** A projection over a conjunction of triple patterns. */
export type ConjunctiveQuery = {
  readonly name: string;
  readonly select: readonly string[];
  readonly patterns: readonly TriplePattern[];
};

/** The deterministic answer of one query: row count and a digest over the sorted rows. */
export type QueryAnswer = {
  readonly name: string;
  readonly rows: number;
  readonly digest: string;
};

/** A synthetic scale dataset, labelled with the family whose shape it follows. */
export type ScaleDataset = {
  readonly family: 'lubm' | 'watdiv';
  readonly units: number;
  readonly quads: readonly Quad[];
};

/** A least-squares line through `(x, y)` points and the coefficient of determination. */
export type LinearFit = {
  readonly slope: number;
  readonly intercept: number;
  readonly r2: number;
};

const VAR = (name: string): QueryTerm => ({ kind: 'var', name });
const CONST = (term: Term): QueryTerm => ({ kind: 'constant', term });
const TRIPLE = (subject: QueryTerm, predicate: string, object: QueryTerm): TriplePattern => ({
  subject,
  predicate: CONST(iri(predicate)),
  object,
});

// Generator parameters are exported as constants so the tool's baseline and the tests share one
// definition of "one university" and "one block" instead of each carrying its own copy.
export const LUBM_DEPARTMENTS_PER_UNIVERSITY = 4;
export const LUBM_PROFESSORS_PER_DEPARTMENT = 12;
export const LUBM_COURSES_PER_DEPARTMENT = 24;
export const LUBM_STUDENTS_PER_DEPARTMENT = 300;
export const WATDIV_RETAILERS_PER_BLOCK = 20;
export const WATDIV_USERS_PER_BLOCK = 150;
export const WATDIV_PRODUCTS_PER_BLOCK = 300;
export const WATDIV_OFFERS_PER_BLOCK = 150;
export const WATDIV_REVIEWS_PER_BLOCK = 60;

function lubmTerm(local: string): string {
  return `${LUBM}${local}`;
}

function watdivTerm(local: string): string {
  return `${WATDIV}${local}`;
}

function pushQuad(quads: Quad[], subject: string, predicate: string, object: Term): void {
  quads.push({ s: iri(subject), p: iri(predicate), o: object });
}

function requirePositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
}

/**
 * Deterministic 32-bit PRNG (mulberry32).
 *
 * The generators do not need cryptographic randomness; they need a stream that is identical on
 * every machine and every call. Seeding per unit keeps a dataset built from `n` units a byte-wise
 * prefix of one built from `n + 1` units for every unit already emitted.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A LUBM-shaped dataset of `universities` universities.
 *
 * Shape: each university has four departments; each department has professors (cycling through the
 * four faculty classes), courses each taught by one professor, and students split between graduate
 * and undergraduate (alternating) who take two courses in their department, with every fourth
 * student a teaching assistant for one course. The per-university structure is fixed, so the quad
 * count is linear in `universities` by construction — which is what makes a *linear* runtime curve
 * the expectation rather than a coincidence.
 */
export function generateLubmShaped(universities: number): ScaleDataset {
  requirePositiveInteger(universities, 'universities');
  const quads: Quad[] = [];
  const facultyTypes = [
    lubmTerm('Professor'),
    lubmTerm('AssociateProfessor'),
    lubmTerm('AssistantProfessor'),
    lubmTerm('Lecturer'),
  ];
  for (let u = 0; u < universities; u += 1) {
    const rng = mulberry32(0x9e3779b9 ^ (u * 0x85ebca6b));
    const university = lubmTerm(`university-${u}`);
    pushQuad(quads, university, RDF_TYPE, iri(lubmTerm('University')));
    for (let d = 0; d < LUBM_DEPARTMENTS_PER_UNIVERSITY; d += 1) {
      const department = lubmTerm(`department-${u}-${d}`);
      pushQuad(quads, department, RDF_TYPE, iri(lubmTerm('Department')));
      pushQuad(quads, department, lubmTerm('subOrganizationOf'), iri(university));
      const courses: string[] = [];
      for (let c = 0; c < LUBM_COURSES_PER_DEPARTMENT; c += 1) {
        const course = lubmTerm(`course-${u}-${d}-${c}`);
        courses.push(course);
        pushQuad(quads, course, RDF_TYPE, iri(lubmTerm('Course')));
        pushQuad(quads, course, lubmTerm('name'), literal(`course ${u} ${d} ${c}`));
      }
      for (let p = 0; p < LUBM_PROFESSORS_PER_DEPARTMENT; p += 1) {
        const professor = lubmTerm(`professor-${u}-${d}-${p}`);
        pushQuad(quads, professor, RDF_TYPE, iri(facultyTypes[p % facultyTypes.length] as string));
        pushQuad(quads, professor, lubmTerm('worksFor'), iri(department));
        pushQuad(quads, professor, lubmTerm('name'), literal(`professor ${u} ${d} ${p}`));
        pushQuad(
          quads,
          professor,
          lubmTerm('emailAddress'),
          literal(`prof-${u}-${d}-${p}@example.edu`),
        );
        // Two course assignments per professor, by index, so every course is taught exactly once
        // when professors * 2 === courses (the invariant the queries rely on).
        for (let slot = 0; slot < 2; slot += 1) {
          const courseIndex = (p * 2 + slot) % courses.length;
          pushQuad(quads, professor, lubmTerm('teacherOf'), iri(courses[courseIndex] as string));
        }
      }
      for (let s = 0; s < LUBM_STUDENTS_PER_DEPARTMENT; s += 1) {
        const student = lubmTerm(`student-${u}-${d}-${s}`);
        const graduate = s % 2 === 0;
        pushQuad(
          quads,
          student,
          RDF_TYPE,
          iri(lubmTerm(graduate ? 'GraduateStudent' : 'UndergraduateStudent')),
        );
        pushQuad(quads, student, lubmTerm('memberOf'), iri(department));
        pushQuad(quads, student, lubmTerm('name'), literal(`student ${u} ${d} ${s}`));
        pushQuad(
          quads,
          student,
          lubmTerm('emailAddress'),
          literal(`student-${u}-${d}-${s}@example.edu`),
        );
        pushQuad(
          quads,
          student,
          lubmTerm(graduate ? 'graduateDegreeFrom' : 'undergraduateDegreeFrom'),
          iri(university),
        );
        const first = Math.floor(rng() * courses.length);
        const second = (first + 1) % courses.length;
        pushQuad(quads, student, lubmTerm('takesCourse'), iri(courses[first] as string));
        pushQuad(quads, student, lubmTerm('takesCourse'), iri(courses[second] as string));
        if (s % 4 === 0) {
          pushQuad(quads, student, lubmTerm('teachingAssistantOf'), iri(courses[first] as string));
        }
      }
    }
  }
  return Object.freeze({ family: 'lubm', units: universities, quads: Object.freeze(quads) });
}

/**
 * A WatDiv-shaped dataset of `blocks` blocks.
 *
 * Shape: users like and purchase products, offers connect products to retailers, reviews connect
 * users to products, and users form a friend ring. As with the LUBM-shaped generator, the block is
 * the unit of growth so the quad count is linear by construction.
 */
export function generateWatDivShaped(blocks: number): ScaleDataset {
  requirePositiveInteger(blocks, 'blocks');
  const quads: Quad[] = [];
  for (let b = 0; b < blocks; b += 1) {
    const rng = mulberry32(0x2f6e2b1b ^ (b * 0xc2b2ae35));
    for (let r = 0; r < WATDIV_RETAILERS_PER_BLOCK; r += 1) {
      const retailer = watdivTerm(`retailer-${b}-${r}`);
      pushQuad(quads, retailer, RDF_TYPE, iri(watdivTerm('Retailer')));
      pushQuad(
        quads,
        retailer,
        watdivTerm('homepage'),
        literal(`https://retailer.example/${b}/${r}`),
      );
    }
    for (let p = 0; p < WATDIV_PRODUCTS_PER_BLOCK; p += 1) {
      const product = watdivTerm(`product-${b}-${p}`);
      pushQuad(quads, product, RDF_TYPE, iri(watdivTerm('Product')));
      pushQuad(quads, product, watdivTerm('title'), literal(`product ${b} ${p}`));
      pushQuad(quads, product, watdivTerm('category'), iri(watdivTerm(`category-${p % 12}`)));
      pushQuad(quads, product, watdivTerm('price'), literal(`${(p % 97) + 1}.00`));
    }
    for (let o = 0; o < WATDIV_OFFERS_PER_BLOCK; o += 1) {
      const offer = watdivTerm(`offer-${b}-${o}`);
      pushQuad(quads, offer, RDF_TYPE, iri(watdivTerm('Offer')));
      pushQuad(
        quads,
        offer,
        watdivTerm('offerFor'),
        iri(watdivTerm(`product-${b}-${o % WATDIV_PRODUCTS_PER_BLOCK}`)),
      );
      pushQuad(
        quads,
        offer,
        watdivTerm('seller'),
        iri(watdivTerm(`retailer-${b}-${o % WATDIV_RETAILERS_PER_BLOCK}`)),
      );
      pushQuad(quads, offer, watdivTerm('price'), literal(`${(o % 89) + 1}.50`));
    }
    for (let u = 0; u < WATDIV_USERS_PER_BLOCK; u += 1) {
      const user = watdivTerm(`user-${b}-${u}`);
      pushQuad(quads, user, RDF_TYPE, iri(watdivTerm('User')));
      pushQuad(quads, user, watdivTerm('name'), literal(`user ${b} ${u}`));
      pushQuad(
        quads,
        user,
        watdivTerm('friendOf'),
        iri(watdivTerm(`user-${b}-${(u + 1) % WATDIV_USERS_PER_BLOCK}`)),
      );
      for (let like = 0; like < 3; like += 1) {
        const product = Math.floor(rng() * WATDIV_PRODUCTS_PER_BLOCK);
        pushQuad(quads, user, watdivTerm('likes'), iri(watdivTerm(`product-${b}-${product}`)));
      }
      for (let buy = 0; buy < 2; buy += 1) {
        const product = (u * 2 + buy) % WATDIV_PRODUCTS_PER_BLOCK;
        pushQuad(quads, user, watdivTerm('purchase'), iri(watdivTerm(`product-${b}-${product}`)));
      }
    }
    for (let v = 0; v < WATDIV_REVIEWS_PER_BLOCK; v += 1) {
      const review = watdivTerm(`review-${b}-${v}`);
      pushQuad(quads, review, RDF_TYPE, iri(watdivTerm('Review')));
      pushQuad(
        quads,
        review,
        watdivTerm('reviewFor'),
        iri(watdivTerm(`product-${b}-${v % WATDIV_PRODUCTS_PER_BLOCK}`)),
      );
      pushQuad(
        quads,
        review,
        watdivTerm('reviewer'),
        iri(watdivTerm(`user-${b}-${v % WATDIV_USERS_PER_BLOCK}`)),
      );
      pushQuad(quads, review, watdivTerm('rating'), literal(`${(v % 5) + 1}`));
    }
  }
  return Object.freeze({ family: 'watdiv', units: blocks, quads: Object.freeze(quads) });
}

/**
 * The fourteen LUBM-shaped conjunctive queries.
 *
 * Each mirrors one of the 14 LUBM query shapes (a graduate-student reach, a professor/course
 * reach, a teaching-assistant reach, and their joins through department and university). They are
 * written over the shaped generator's vocabulary; they are not the official SPARQL strings, and
 * the tool prints the label with every reading.
 */
export const LUBM_SHAPED_QUERIES: readonly ConjunctiveQuery[] = Object.freeze([
  {
    name: 'q1',
    select: ['s'],
    patterns: [
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('GraduateStudent')))),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('c')),
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
      TRIPLE(VAR('p'), lubmTerm('worksFor'), VAR('d')),
      TRIPLE(VAR('d'), lubmTerm('subOrganizationOf'), VAR('u')),
    ],
  },
  {
    name: 'q2',
    select: ['p'],
    patterns: [
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('c')),
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('GraduateStudent')))),
      TRIPLE(VAR('s'), lubmTerm('memberOf'), VAR('d')),
      TRIPLE(VAR('p'), lubmTerm('worksFor'), VAR('d')),
    ],
  },
  {
    name: 'q3',
    select: ['s', 'c'],
    patterns: [
      TRIPLE(VAR('s'), lubmTerm('teachingAssistantOf'), VAR('c')),
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('GraduateStudent')))),
      TRIPLE(VAR('s'), lubmTerm('graduateDegreeFrom'), VAR('u')),
    ],
  },
  {
    name: 'q4',
    select: ['c'],
    patterns: [
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
      TRIPLE(VAR('p'), RDF_TYPE, CONST(iri(lubmTerm('Lecturer')))),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('c')),
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('UndergraduateStudent')))),
    ],
  },
  {
    name: 'q5',
    select: ['d', 'u'],
    patterns: [
      TRIPLE(VAR('d'), lubmTerm('subOrganizationOf'), VAR('u')),
      TRIPLE(VAR('p'), lubmTerm('worksFor'), VAR('d')),
      TRIPLE(VAR('p'), RDF_TYPE, CONST(iri(lubmTerm('AssociateProfessor')))),
    ],
  },
  {
    name: 'q6',
    select: ['s'],
    patterns: [
      TRIPLE(VAR('s'), lubmTerm('memberOf'), VAR('d')),
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('UndergraduateStudent')))),
      TRIPLE(VAR('p'), lubmTerm('worksFor'), VAR('d')),
      TRIPLE(VAR('p'), RDF_TYPE, CONST(iri(lubmTerm('AssistantProfessor')))),
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
    ],
  },
  {
    name: 'q7',
    select: ['p', 's'],
    patterns: [
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('emailAddress'), VAR('e')),
    ],
  },
  {
    name: 'q8',
    select: ['s'],
    patterns: [
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('GraduateStudent')))),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('c')),
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
      TRIPLE(VAR('p'), lubmTerm('worksFor'), VAR('d')),
      TRIPLE(VAR('d'), lubmTerm('subOrganizationOf'), VAR('u')),
      TRIPLE(VAR('s'), lubmTerm('graduateDegreeFrom'), VAR('u')),
    ],
  },
  {
    name: 'q9',
    select: ['d', 'c'],
    patterns: [
      TRIPLE(VAR('d'), RDF_TYPE, CONST(iri(lubmTerm('Department')))),
      TRIPLE(VAR('c'), RDF_TYPE, CONST(iri(lubmTerm('Course')))),
      TRIPLE(VAR('s'), lubmTerm('teachingAssistantOf'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('memberOf'), VAR('d')),
    ],
  },
  {
    name: 'q10',
    select: ['s'],
    patterns: [
      TRIPLE(VAR('p'), RDF_TYPE, CONST(iri(lubmTerm('Lecturer')))),
      TRIPLE(VAR('p'), lubmTerm('worksFor'), VAR('d')),
      TRIPLE(VAR('s'), lubmTerm('memberOf'), VAR('d')),
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('GraduateStudent')))),
    ],
  },
  {
    name: 'q11',
    select: ['p', 's'],
    patterns: [
      TRIPLE(VAR('p'), lubmTerm('worksFor'), VAR('d')),
      TRIPLE(VAR('d'), lubmTerm('subOrganizationOf'), VAR('u')),
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('memberOf'), VAR('d')),
    ],
  },
  {
    name: 'q12',
    select: ['s', 'c'],
    patterns: [
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('UndergraduateStudent')))),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('c')),
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
      TRIPLE(VAR('p'), lubmTerm('name'), VAR('n')),
    ],
  },
  {
    name: 'q13',
    select: ['s', 'c'],
    patterns: [
      TRIPLE(VAR('s'), lubmTerm('teachingAssistantOf'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('other')),
      TRIPLE(VAR('s'), RDF_TYPE, CONST(iri(lubmTerm('GraduateStudent')))),
    ],
  },
  {
    name: 'q14',
    select: ['p'],
    patterns: [
      TRIPLE(VAR('p'), lubmTerm('worksFor'), VAR('d')),
      TRIPLE(VAR('d'), lubmTerm('subOrganizationOf'), VAR('u')),
      TRIPLE(VAR('p'), lubmTerm('teacherOf'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('takesCourse'), VAR('c')),
      TRIPLE(VAR('s'), lubmTerm('graduateDegreeFrom'), VAR('u')),
    ],
  },
]);

/**
 * The five WatDiv-shaped conjunctive queries, one per query class.
 *
 * Star (one user's likes), snowflake (offer → product → retailer), complex (purchase and offer
 * join), path (the friend ring) and review (review → product and reviewer).
 */
export const WATDIV_SHAPED_QUERIES: readonly ConjunctiveQuery[] = Object.freeze([
  {
    name: 'star',
    select: ['u', 'p'],
    patterns: [
      TRIPLE(VAR('u'), RDF_TYPE, CONST(iri(watdivTerm('User')))),
      TRIPLE(VAR('u'), watdivTerm('likes'), VAR('p')),
    ],
  },
  {
    name: 'snowflake',
    select: ['o', 'p', 'r'],
    patterns: [
      TRIPLE(VAR('o'), RDF_TYPE, CONST(iri(watdivTerm('Offer')))),
      TRIPLE(VAR('o'), watdivTerm('offerFor'), VAR('p')),
      TRIPLE(VAR('p'), RDF_TYPE, CONST(iri(watdivTerm('Product')))),
      TRIPLE(VAR('o'), watdivTerm('seller'), VAR('r')),
      TRIPLE(VAR('r'), RDF_TYPE, CONST(iri(watdivTerm('Retailer')))),
    ],
  },
  {
    name: 'complex',
    select: ['u', 'r'],
    patterns: [
      TRIPLE(VAR('u'), RDF_TYPE, CONST(iri(watdivTerm('User')))),
      TRIPLE(VAR('u'), watdivTerm('purchase'), VAR('p')),
      TRIPLE(VAR('o'), watdivTerm('offerFor'), VAR('p')),
      TRIPLE(VAR('o'), watdivTerm('seller'), VAR('r')),
      TRIPLE(VAR('r'), RDF_TYPE, CONST(iri(watdivTerm('Retailer')))),
    ],
  },
  {
    name: 'path',
    select: ['u', 'f'],
    patterns: [
      TRIPLE(VAR('u'), RDF_TYPE, CONST(iri(watdivTerm('User')))),
      TRIPLE(VAR('u'), watdivTerm('friendOf'), VAR('f')),
    ],
  },
  {
    name: 'review',
    select: ['p', 'u'],
    patterns: [
      TRIPLE(VAR('r'), RDF_TYPE, CONST(iri(watdivTerm('Review')))),
      TRIPLE(VAR('r'), watdivTerm('reviewFor'), VAR('p')),
      TRIPLE(VAR('r'), watdivTerm('reviewer'), VAR('u')),
    ],
  },
]);

type Bindings = Readonly<Record<string, Term>>;

type MutablePattern = { s?: Term; p?: Term; o?: Term };

type Slot = {
  readonly key: 's' | 'p' | 'o';
  readonly term: QueryTerm;
};

function patternSlots(pattern: TriplePattern): readonly Slot[] {
  return [
    { key: 's', term: pattern.subject },
    { key: 'p', term: pattern.predicate },
    { key: 'o', term: pattern.object },
  ];
}

/**
 * Extend each binding with the matches of one triple pattern.
 *
 * A constant or an already-bound variable becomes a constraint on `index.match`, so the join
 * drives from the smallest posting list the pattern declares. A variable that appears twice in
 * one pattern (for example `?x p ?x`) is a consistency filter on the same match, not two
 * independent bindings.
 */
function extendBindings(
  index: QuadIndex,
  pattern: TriplePattern,
  binding: Bindings,
  queryName: string,
): readonly Bindings[] {
  const constraints: MutablePattern = {};
  const free: Array<{ key: 's' | 'p' | 'o'; name: string }> = [];
  for (const slot of patternSlots(pattern)) {
    if (slot.key === 'p' && slot.term.kind !== 'constant') {
      throw new Error(`query ${queryName}: a predicate must be a constant term`);
    }
    if (slot.term.kind === 'constant') {
      assignConstraint(constraints, slot.key, slot.term.term);
    } else {
      const bound = binding[slot.term.name];
      if (bound === undefined) free.push({ key: slot.key, name: slot.term.name });
      else assignConstraint(constraints, slot.key, bound);
    }
  }
  const out: Bindings[] = [];
  for (const quad of index.match(constraints)) {
    let next: Record<string, Term> | null = { ...binding };
    for (const slot of free) {
      const value = quad[slot.key];
      const current = next[slot.name];
      if (current === undefined) {
        next[slot.name] = value;
      } else if (termKey(current) !== termKey(value)) {
        next = null;
        break;
      }
    }
    if (next !== null) out.push(next);
  }
  return out;
}

function assignConstraint(constraints: MutablePattern, key: 's' | 'p' | 'o', term: Term): void {
  if (key === 's') constraints.s = term;
  else if (key === 'p') constraints.p = term;
  else constraints.o = term;
}

/**
 * Evaluate one conjunctive query over an index.
 *
 * Answers are deduplicated and sorted by code point, and the digest is SHA-256 over the sorted
 * row keys joined by newlines, so two runs agree on the bytes without serialising the rows
 * themselves. Selecting a variable that no pattern binds is an error rather than an empty column:
 * a query that silently projects `undefined` is a query nobody noticed was wrong.
 */
export function answerQuery(index: QuadIndex, query: ConjunctiveQuery): QueryAnswer {
  let bindings: readonly Bindings[] = [{}];
  for (const pattern of query.patterns) {
    const next: Bindings[] = [];
    for (const binding of bindings) {
      next.push(...extendBindings(index, pattern, binding, query.name));
    }
    bindings = next;
  }
  const rows = new Set<string>();
  for (const binding of bindings) {
    const cells = query.select.map((name) => {
      const term = binding[name];
      if (term === undefined) {
        throw new Error(`query ${query.name}: selected variable ?${name} is unbound`);
      }
      return termKey(term);
    });
    rows.add(cells.join('\u0000'));
  }
  const sorted = [...rows].sort(codePointCompare);
  return {
    name: query.name,
    rows: sorted.length,
    digest: sha256Hex(sorted.join('\n')),
  };
}

/** Evaluate a list of queries in order. */
export function answerQueries(
  index: QuadIndex,
  queries: readonly ConjunctiveQuery[],
): readonly QueryAnswer[] {
  return queries.map((query) => answerQuery(index, query));
}

/**
 * Every predicate IRI a query list reads.
 *
 * Used to build the query-relevant partition slice: if every predicate a query mentions is in the
 * relevant set, its answer over `relevant` alone must equal its answer over the full graph.
 */
export function queryPredicates(queries: readonly ConjunctiveQuery[]): ReadonlySet<string> {
  const predicates = new Set<string>();
  for (const query of queries) {
    for (const pattern of query.patterns) {
      if (pattern.predicate.kind === 'constant' && pattern.predicate.term.kind === 'iri') {
        predicates.add(pattern.predicate.term.value);
      }
    }
  }
  return predicates;
}

/**
 * Least-squares fit of `y = slope * x + intercept` and R² = 1 - SSE/SST.
 *
 * Two points are the minimum for a line; a set with no variance in `x` has no slope; and a set
 * whose `y` values are all equal has R² = 1 by definition here because the line fits it exactly
 * (SSE = 0 and SST = 0 would otherwise be 0/0).
 */
export function linearFit(
  points: readonly { readonly x: number; readonly y: number }[],
): LinearFit {
  if (points.length < 2) throw new RangeError('linearFit needs at least two points');
  let sumX = 0;
  let sumY = 0;
  for (const point of points) {
    sumX += point.x;
    sumY += point.y;
  }
  const meanX = sumX / points.length;
  const meanY = sumY / points.length;
  let sxx = 0;
  let sxy = 0;
  let sst = 0;
  for (const point of points) {
    const dx = point.x - meanX;
    const dy = point.y - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    sst += dy * dy;
  }
  if (sxx === 0) throw new RangeError('linearFit needs at least two distinct x values');
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  if (sst === 0) return Object.freeze({ slope, intercept, r2: 1 });
  let sse = 0;
  for (const point of points) {
    const residual = point.y - (slope * point.x + intercept);
    sse += residual * residual;
  }
  const r2 = 1 - sse / sst;
  return Object.freeze({ slope, intercept, r2 });
}

/**
 * The answers of one query list over the full graph, the query-relevant slice, and the
 * reassembled graph.
 *
 * The relevant slice is `partitionByPredicate(quads, predicates(queries)).relevant`; a query whose
 * predicates are all in that set must return the same answer from it as from the full graph, and
 * the two slices put back together must return the same answer as the input. The comparison is
 * left to `answersEqual` so the tool can require it without this function throwing on a reading
 * it is meant to print.
 */
export function querySliceReading(
  dataset: ScaleDataset,
  queries: readonly ConjunctiveQuery[],
): {
  readonly full: readonly QueryAnswer[];
  readonly relevantOnly: readonly QueryAnswer[];
  readonly reassembled: readonly QueryAnswer[];
} {
  const fullIndex = indexQuads(dataset.quads);
  const partition = partitionByPredicate(dataset.quads, queryPredicates(queries));
  const relevantIndex = indexQuads(partition.relevant);
  const reassembledIndex = indexQuads([...partition.relevant, ...partition.irrelevant]);
  return Object.freeze({
    full: answerQueries(fullIndex, queries),
    relevantOnly: answerQueries(relevantIndex, queries),
    reassembled: answerQueries(reassembledIndex, queries),
  });
}

/** Whether two answer lists carry the same query names, row counts and digests, in order. */
export function answersEqual(a: readonly QueryAnswer[], b: readonly QueryAnswer[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((answer, at) => {
    const other = b[at] as QueryAnswer;
    return (
      answer.name === other.name && answer.rows === other.rows && answer.digest === other.digest
    );
  });
}
