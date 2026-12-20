import { describe, expect, it } from 'vitest';

import {
  answerMabQuestion,
  consolidateMabFacts,
  findMabCues,
  findMabEntities,
  mabExactMatch,
  mabF1,
  mabSubstringMatch,
  normalizeMabAnswer,
  parseMabFacts,
  scoreMabDataset,
  scoreMabRow,
  type MabFact,
  type MabRow,
} from '../memory-agent-bench.js';

const fact = (serial: number, subject: string, relation: string, object: string): MabFact => ({
  serial,
  subject,
  relation,
  object,
});

describe('parseMabFacts', () => {
  it('parses specific, role-based, and world facts and counts unparsed lines', () => {
    const context = [
      'Here is a list of facts:',
      '0. Alice was born in the city of Paris.',
      '1. The mayor of Paris is Anne Hidalgo.',
      '2. The pope is Francis.',
      '3. This sentence matches no template.',
      '4. Bob is a citizen of France.',
      'noise line without serial',
    ].join('\n');
    const { facts, totalFacts } = parseMabFacts(context);
    expect(totalFacts).toBe(5);
    expect(facts).toEqual([
      fact(0, 'Alice', 'birth_city', 'Paris'),
      fact(1, 'Paris', 'mayor', 'Anne Hidalgo'),
      fact(2, '__world__', 'pope', 'Francis'),
      fact(4, 'Bob', 'citizenship', 'France'),
    ]);
  });

  it('parses all fixed relation templates', () => {
    const context = [
      '0. Alice died in the city of Lyon.',
      '1. Bob plays the position of goalkeeper.',
      '2. Paris is located in the continent of Europe.',
      '3. Carol worked in the city of Berlin.',
      '4. Dan is married to Eve.',
      '5. The univeristy where Fay was educated is Oxford.',
      '6. The club was founded by Gil.',
      '7. The club was founded in the city of Rome.',
      '8. Hal is associated with the sport of tennis.',
      '9. The song was performed by Ivy.',
      '10. Jo is affiliated with the religion of Buddhism.',
      '11. The type of music that Kim plays is jazz.',
      '12. The origianl broadcaster of Show is NBC.',
      '13. The original broadcaster of Other is CBS.',
      '14. The original language of Book is French.',
      '15. The official language of Land is Spanish.',
      '16. The name of the current head of state in Land is Lee.',
      '17. The name of the current head of the Land government is Max.',
      '18. The company that produced Car is Ford.',
      '19. Film was created in the country of Italy.',
      '20. App was developed by Microsoft.',
      '21. Work was created by Painter.',
      '22. Ana speaks the language of German.',
      '23. Ben works in the field of medicine.',
      '24. Cy is famous for poetry.',
      "25. Di's child is Eli.",
      '26. Fay is employed by Acme.',
      '27. Poem was written in the language of Latin.',
      '28. The headquarters of Acme is located in the city of Oslo.',
      '29. The capital of Norway is Oslo.',
      '30. The author of Book is Gus.',
      '31. The chief executive officer of Acme is Hal.',
      '32. The chairperson of Club is Ivy.',
      '33. The director of Film is Jo.',
      '34. The head coach of Team is Kim.',
    ].join('\n');
    const { facts, totalFacts } = parseMabFacts(context);
    expect(totalFacts).toBe(35);
    expect(facts).toHaveLength(35);
    expect(facts.find((entry) => entry.relation === 'head_of_state')).toEqual(
      fact(16, 'Land', 'head_of_state', 'Lee'),
    );
    expect(facts.find((entry) => entry.relation === 'headquarters_city')).toEqual(
      fact(28, 'Acme', 'headquarters_city', 'Oslo'),
    );
    expect(facts.find((entry) => entry.relation === 'head_coach')).toEqual(
      fact(34, 'Team', 'head_coach', 'Kim'),
    );
  });
});

describe('consolidateMabFacts', () => {
  const facts = [
    fact(1, 'A', 'citizenship', 'Old'),
    fact(3, 'A', 'citizenship', 'New'),
    fact(2, 'A', 'spouse', 'B'),
    fact(4, 'C', 'spouse', 'D'),
  ];

  it('keeps the largest serial for newest and the smallest for oldest', () => {
    const newest = consolidateMabFacts(facts, 'newest');
    const oldest = consolidateMabFacts(facts, 'oldest');
    expect(newest.values.get('A\u0000citizenship')).toBe('New');
    expect(oldest.values.get('A\u0000citizenship')).toBe('Old');
    expect(newest.values.get('missing\u0000key')).toBeUndefined();
  });

  it('adds symmetric spouse edges and appends to existing adjacency lists', () => {
    const table = consolidateMabFacts(facts, 'newest');
    expect(table.edges.get('A')).toEqual([
      { relation: 'citizenship', target: 'New' },
      { relation: 'spouse', target: 'B' },
    ]);
    expect(table.edges.get('B')).toEqual([{ relation: 'spouse', target: 'A' }]);
    expect(table.edges.get('C')).toEqual([{ relation: 'spouse', target: 'D' }]);
    expect(table.edges.get('D')).toEqual([{ relation: 'spouse', target: 'C' }]);
    expect(table.edges.get('New')).toBeUndefined();
  });

  it('appends a second edge to a subject that already has one', () => {
    const table = consolidateMabFacts(
      [fact(1, 'A', 'author', 'B'), fact(2, 'A', 'spouse', 'C')],
      'newest',
    );
    expect(table.edges.get('A')).toEqual([
      { relation: 'author', target: 'B' },
      { relation: 'spouse', target: 'C' },
    ]);
  });
});

describe('findMabCues and findMabEntities', () => {
  it('prefers longer overlapping cues and returns them in question order', () => {
    const cues = findMabCues('What is the country of citizenship of the author of the book?');
    expect(cues.map((cue) => cue.relation)).toEqual(['citizenship', 'author']);
    expect(cues[0]?.weight).toBe(3);
  });

  it('returns no cues when none match', () => {
    expect(findMabCues('Which color is the sky?')).toEqual([]);
  });

  it('finds non-overlapping entity mentions, ignoring short names', () => {
    const mentions = findMabEntities('Who is New York and York?', ['New York', 'York', 'Al']);
    expect(mentions.map((mention) => mention.text)).toEqual(['New York', 'York']);
    const repeated = findMabEntities('Is York near York?', ['York']);
    expect(repeated).toHaveLength(2);
    expect(findMabEntities('Nothing here', ['York'])).toEqual([]);
  });

  it('keeps the longer entity when two candidates overlap', () => {
    const mentions = findMabEntities('The author of Our Mutual Friend wrote it.', [
      'Mutual Friend',
      'Our Mutual Friend',
    ]);
    expect(mentions.map((mention) => mention.text)).toEqual(['Our Mutual Friend']);
  });
});

describe('answerMabQuestion', () => {
  const table = consolidateMabFacts(
    [
      fact(1, 'Book', 'author', 'Author'),
      fact(2, 'Author', 'spouse', 'Spouse'),
      fact(3, 'Spouse', 'citizenship', 'Country'),
      fact(4, 'Book', 'author', 'Older Author'),
    ],
    'newest',
  );
  const entities = ['Book', 'Author', 'Spouse', 'Country', 'Older Author'];

  it('answers a multi-hop chain with the newest fact', () => {
    const result = answerMabQuestion(
      'What is the country of citizenship of the spouse of the author of Book?',
      table,
      entities,
    );
    expect(result).toEqual({ answer: 'Country', reason: 'ok' });
  });

  it('walks the symmetric spouse edge backwards', () => {
    const result = answerMabQuestion('Who is married to Spouse?', table, entities);
    expect(result).toEqual({ answer: 'Author', reason: 'ok' });
  });

  it('reports no-entity, no-cue, and no-path', () => {
    expect(answerMabQuestion('Who wrote it?', table, entities)).toEqual({
      answer: null,
      reason: 'no-entity',
    });
    expect(answerMabQuestion('Book is here', table, entities)).toEqual({
      answer: null,
      reason: 'no-cue',
    });
    expect(answerMabQuestion('What is the sport of Book?', table, entities)).toEqual({
      answer: null,
      reason: 'no-path',
    });
  });

  it('tries the last two entity mentions and picks the higher-scoring path', () => {
    const local = consolidateMabFacts(
      [fact(1, 'Book', 'author', 'Author'), fact(2, 'Author', 'citizenship', 'Country')],
      'newest',
    );
    const result = answerMabQuestion('What is the citizenship of Author and Book?', local, [
      'Book',
      'Author',
    ]);
    expect(result).toEqual({ answer: 'Country', reason: 'ok' });
  });

  it('scores paths with uncued relations lower than fully cued ones', () => {
    const local = consolidateMabFacts(
      [
        fact(1, 'Book', 'author', 'Author'),
        fact(2, 'Book', 'spouse', 'Partner'),
        fact(3, 'Author', 'citizenship', 'Country'),
      ],
      'newest',
    );
    const result = answerMabQuestion(
      'What is the country of citizenship of the author of Book?',
      local,
      ['Book', 'Author'],
    );
    expect(result).toEqual({ answer: 'Country', reason: 'ok' });
  });

  it('stops enumerating paths at the cap on a dense graph', () => {
    const facts: MabFact[] = [];
    const relations = ['author', 'spouse', 'citizenship', 'sport', 'religion'];
    for (let outer = 0; outer < 5; outer += 1) {
      for (let inner = 0; inner < 5; inner += 1) {
        facts.push(
          fact(outer * 10 + inner, `Alpha${outer}`, relations[inner] as string, `Beta${outer}`),
        );
        facts.push(
          fact(
            100 + outer * 10 + inner,
            `Beta${outer}`,
            relations[inner] as string,
            `Gamma${outer}`,
          ),
        );
        facts.push(
          fact(
            200 + outer * 10 + inner,
            `Gamma${outer}`,
            relations[inner] as string,
            `Delta${outer}`,
          ),
        );
      }
    }
    const dense = consolidateMabFacts(facts, 'newest');
    const result = answerMabQuestion('What is the author of Alpha0?', dense, ['Alpha0']);
    expect(result.reason).toBe('ok');
  });
});

describe('official scoring helpers', () => {
  it('normalizes punctuation, articles, and whitespace', () => {
    expect(normalizeMabAnswer('The  United States of America!!')).toBe('united states of america');
    expect(normalizeMabAnswer('---')).toBe('');
  });

  it('computes exact and substring matches', () => {
    expect(mabExactMatch('The Paris', 'paris')).toBe(true);
    expect(mabExactMatch('Paris', 'London')).toBe(false);
    expect(mabSubstringMatch('Paris, France', 'France')).toBe(true);
    expect(mabSubstringMatch('Paris', 'France')).toBe(false);
  });

  it('computes token F1 with yes/no special handling and zero overlap', () => {
    expect(mabF1('yes', 'no')).toBe(0);
    expect(mabF1('yes', 'yes')).toBe(1);
    expect(mabF1('Paris', 'London')).toBe(0);
    expect(mabF1('Paris France', 'Paris')).toBeCloseTo(0.6667, 3);
    expect(mabF1('', '')).toBe(0);
    expect(mabF1('x y', 'x z')).toBeCloseTo(0.5, 3);
  });
});

describe('scoreMabRow and scoreMabDataset', () => {
  const row: MabRow = {
    source: 'factconsolidation_sh_6k',
    context: [
      '0. Alice was born in the city of Paris.',
      '1. Alice was born in the city of Lyon.',
      '2. Bob was born in the city of Rome.',
    ].join('\n'),
    questions: [
      'Which city was Alice born in?',
      'Which city was Bob born in?',
      'Which city was Carol born in?',
      'What is the sky color?',
      'Which city was Alice born in?',
      'Which city was Alice born in?',
      'Which city was Alice born in?',
      'Alice is here?',
      'What is the sport of Alice?',
    ],
    answers: [['Lyon'], ['Rome'], ['Nowhere'], ['Blue'], [], ['Lyon'], ['Lyon'], ['x'], ['x']],
  };

  it('scores exact, substring, F1, and failure stages on one row', () => {
    const score = scoreMabRow(row, 'newest');
    expect(score.kind).toBe('sh');
    expect(score.total).toBe(9);
    expect(score.exact).toBe(4);
    expect(score.parsedFacts).toBe(3);
    expect(score.totalFacts).toBe(3);
    expect(score.noEntity).toBe(2);
    expect(score.noCue).toBe(1);
    expect(score.noPath).toBe(1);
    expect(score.f1).toBeGreaterThan(0);
    expect(scoreMabRow(row, 'oldest').exact).toBeLessThan(score.exact);
  });

  it('handles a row with no questions and a missing answer entry', () => {
    const empty = scoreMabRow(
      { source: 'factconsolidation_mh_6k', context: '', questions: [], answers: [] },
      'newest',
    );
    expect(empty.kind).toBe('mh');
    expect(empty.f1).toBe(0);
    expect(empty.total).toBe(0);
    const missingAnswer = scoreMabRow(
      {
        source: 'factconsolidation_mh_6k',
        context: '0. Alice was born in the city of Paris.',
        questions: ['Which city was Alice born in?'],
        answers: [],
      },
      'newest',
    );
    expect(missingAnswer.exact).toBe(0);
  });

  it('aggregates single-hop, multi-hop, and overall for both consolidations', () => {
    const report = scoreMabDataset([
      row,
      {
        source: 'factconsolidation_mh_6k',
        context: '0. Alice was born in the city of Paris.',
        questions: ['Which city was Alice born in?'],
        answers: [['Paris']],
      },
    ]);
    expect(report.newest.sh.questions).toBe(9);
    expect(report.newest.mh.questions).toBe(1);
    expect(report.newest.overall.questions).toBe(10);
    expect(report.newest.rows).toHaveLength(2);
    expect(report.oldest.sh.questions).toBe(9);
    expect(report.oldest.mh.questions).toBe(1);
    expect(report.oldest.overall.questions).toBe(10);
    expect(report.newest.sh.substringAccuracy).toBeGreaterThan(0);
    const emptyReport = scoreMabDataset([]);
    expect(emptyReport.newest.overall.accuracy).toBe(0);
    expect(emptyReport.oldest.sh.meanF1).toBe(0);
  });
});
