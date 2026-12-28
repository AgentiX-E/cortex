/**
 * Vocabulary probes shared by the SKOS and SHACL detectors: prefix binding, term use in syntax,
 * masking of comments and literals, and the TriG/tokenizer guard.
 */
import { describe, expect, it } from 'vitest';
import { mentionsVocabularyTerm, outsideTurtleProjection } from '../rdf/vocabulary.js';

const NS = 'http://example.org/ns#';

describe('vocabulary probes', () => {
  it('honours every prefix bound to the namespace, including PREFIX and the empty prefix', () => {
    const terms = ['term'];
    const binding = [
      '@prefix ex: <http://example.org/ns#> .',
      '@prefix e2: <http://example.org/ns#> .',
      '@prefix other: <http://example.org/other#> .',
      'PREFIX S: <http://example.org/ns#>',
      '@prefix : <http://example.org/ns#> .',
    ].join('\n');
    expect(mentionsVocabularyTerm(binding + '\nother:a other:term other:b .', NS, terms)).toBe(
      false,
    );
    expect(mentionsVocabularyTerm(binding + '\nex:a ex:term ex:b .', NS, terms)).toBe(true);
    expect(mentionsVocabularyTerm(binding + '\nS:a S:term S:b .', NS, terms)).toBe(true);
    expect(mentionsVocabularyTerm(binding + '\n:term :p :o .', NS, terms)).toBe(true);
    expect(
      mentionsVocabularyTerm('PREFIX P: <http://example.org/ns#>\nP:a P:term P:b .', NS, terms),
    ).toBe(true);
    expect(
      mentionsVocabularyTerm('PREFIX P: <http://example.org/ns#>\nP:a P:b P:c .', NS, terms),
    ).toBe(false);
    expect(mentionsVocabularyTerm('no bindings here', NS, terms)).toBe(false);
  });

  it('ignores prefix bindings written inside comments, strings or IRIs', () => {
    const terms = ['term'];
    const hidden = [
      '@prefix ex: <http://example.org/ns#> .',
      '# PREFIX bad: <http://example.org/ns#>',
      'bad:a bad:term bad:b .',
    ].join('\n');
    expect(mentionsVocabularyTerm(hidden, NS, terms)).toBe(false);
    const quoted = [
      '@prefix ex: <http://example.org/ns#> .',
      'ex:a ex:p "PREFIX str: <http://example.org/ns#>" .',
      'str:a str:term str:b .',
    ].join('\n');
    expect(mentionsVocabularyTerm(quoted, NS, terms)).toBe(false);
    const iri = [
      '@prefix ex: <http://example.org/ns#> .',
      'ex:a ex:p <http://x/PREFIX:term> .',
      'ex:c ex:term ex:d .',
    ].join('\n');
    expect(mentionsVocabularyTerm(iri, NS, terms)).toBe(true);
  });

  it('matches terms by prefix or full IRI with name boundaries, ignoring comments and literals', () => {
    const terms = ['term', 'other'];
    const binding = '@prefix ex: <http://example.org/ns#> .\n';
    expect(mentionsVocabularyTerm(binding + 'ex:a ex:term ex:b .', NS, terms)).toBe(true);
    expect(
      mentionsVocabularyTerm(
        '<http://example.org/ns#term> <http://example.org/p> "x" .',
        NS,
        terms,
      ),
    ).toBe(true);
    expect(
      mentionsVocabularyTerm('@prefix : <http://example.org/ns#> .\n:term :p :o .', NS, terms),
    ).toBe(true);
    expect(mentionsVocabularyTerm(binding + 'ex:a ex:term2 ex:b .', NS, terms)).toBe(false);
    expect(mentionsVocabularyTerm(binding + 'ex:a ex:term-x ex:b .', NS, terms)).toBe(false);
    expect(mentionsVocabularyTerm(binding + 'other:term other:p other:o .', NS, terms)).toBe(false);
    expect(mentionsVocabularyTerm(binding + 'ex:a ex:term ex:b .', NS, ['missing'])).toBe(false);
    expect(
      mentionsVocabularyTerm('<http://other.org/ns#term> <http://example.org/p> "x" .', NS, terms),
    ).toBe(false);
    expect(
      mentionsVocabularyTerm(binding + '# ex:term in a comment\nex:a ex:b ex:c .', NS, terms),
    ).toBe(false);
    expect(mentionsVocabularyTerm(binding + 'ex:a ex:b "ex:term" .', NS, terms)).toBe(false);
    expect(mentionsVocabularyTerm(binding + "ex:a ex:b 'ex:term' .", NS, terms)).toBe(false);
    expect(mentionsVocabularyTerm(binding + 'ex:a ex:b """ex:term""" .', NS, terms)).toBe(false);
    expect(
      mentionsVocabularyTerm(binding + 'ex:a ex:b """line\nex:term\nline""" .', NS, terms),
    ).toBe(false);
    expect(mentionsVocabularyTerm(binding + "ex:a ex:b '''ex:term''' .", NS, terms)).toBe(false);
    expect(mentionsVocabularyTerm(binding + 'ex:a ex:b "hawk \\"ex:term" .', NS, terms)).toBe(
      false,
    );
    expect(
      mentionsVocabularyTerm(
        binding + 'ex:a ex:b <http://x/#hash> .\nex:c ex:term ex:d .',
        NS,
        terms,
      ),
    ).toBe(true);
    expect(mentionsVocabularyTerm(binding + '<http://x/\\u0041> ex:term ex:b .', NS, terms)).toBe(
      true,
    );
  });

  it('keeps scanning past malformed or unterminated constructs', () => {
    const binding = '@prefix ex: <http://example.org/ns#> .\n';
    expect(mentionsVocabularyTerm(binding + 'ex:a "unterminated ex:term', NS, ['term'])).toBe(
      false,
    );
    expect(
      mentionsVocabularyTerm(binding + 'ex:a <http://unterminated/ex:term\n ex:b', NS, ['term']),
    ).toBe(false);
    expect(mentionsVocabularyTerm(binding + '# comment to the end ex:term', NS, ['term'])).toBe(
      false,
    );
    expect(mentionsVocabularyTerm('@prefix ex: <http://example.org/ns#> .\n', NS, ['term'])).toBe(
      false,
    );
  });

  it('flags graph blocks and text the tokenizer refuses', () => {
    expect(outsideTurtleProjection('@prefix ex: <http://example.org/> .\nex:a ex:b ex:c .')).toBe(
      false,
    );
    expect(
      outsideTurtleProjection('@prefix ex: <http://example.org/> .\nex:g { ex:a ex:b ex:c . }'),
    ).toBe(true);
    expect(outsideTurtleProjection('ex:a "unterminated')).toBe(true);
  });
});
