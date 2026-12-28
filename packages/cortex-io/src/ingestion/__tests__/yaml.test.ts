/**
 * The positioned YAML block reader: the subset the OBO Graphs fixtures use, its spans, and the
 * named refusals for constructs outside the subset.
 */
import { describe, expect, it } from 'vitest';
import { parseYamlBlock, YamlSyntaxError } from '../text/yaml.js';
import { plainValue } from '../derived/support.js';

function parse(text: string): unknown {
  return plainValue(parseYamlBlock(text));
}

function failure(text: string): string {
  try {
    parseYamlBlock(text);
  } catch (error) {
    expect(error).toBeInstanceOf(YamlSyntaxError);
    return (error as Error).message;
  }
  throw new Error('expected a YamlSyntaxError');
}

describe('parseYamlBlock', () => {
  it('reads block mappings, nested mappings, sequences and the document start marker', () => {
    const text = [
      '---',
      'id: "http://example.org/test.owl"',
      'meta:',
      '  version: "1.2"',
      '  deprecated: true',
      'nodes:',
      '- id: "A"',
      '  lbl: "alpha"',
      '  nested:',
      '    list:',
      '      - one',
      '      - two',
      '- id: "B"',
      'edges:',
      '  - sub: "A"',
      '    pred: "is_a"',
      '    obj: "B"',
      'tail: []',
      'empty: {}',
    ].join('\n');
    expect(parse(text)).toEqual({
      id: 'http://example.org/test.owl',
      meta: { version: '1.2', deprecated: true },
      nodes: [{ id: 'A', lbl: 'alpha', nested: { list: ['one', 'two'] } }, { id: 'B' }],
      edges: [{ sub: 'A', pred: 'is_a', obj: 'B' }],
      tail: [],
      empty: {},
    });
  });

  it('classifies plain scalars as strings, numbers, booleans and null', () => {
    const text = [
      'text: part_of',
      'url: http://example.org/obo/X_1',
      'integer: 42',
      'negative: -7',
      'decimal: 3.5',
      'yes: true',
      'no: false',
      'nothing: null',
      'tilde: ~',
      'blank:',
      'zero: 0',
    ].join('\n');
    expect(parse(text)).toEqual({
      text: 'part_of',
      url: 'http://example.org/obo/X_1',
      integer: 42,
      negative: -7,
      decimal: 3.5,
      yes: true,
      no: false,
      nothing: null,
      tilde: null,
      blank: null,
      zero: 0,
    });
  });

  it('drops comments on their own line and after whitespace, keeping a hash inside a value', () => {
    const text = [
      '# leading comment',
      '',
      'first: one # trailing comment',
      'second: "two # inside"',
      'third: hash#inside',
      'fourth: # only a comment',
      '  nested: 1',
      'list:',
      '  # comment between items',
      '  - a',
      '  - b # after item',
    ].join('\n');
    expect(parse(text)).toEqual({
      first: 'one',
      second: 'two # inside',
      third: 'hash#inside',
      fourth: { nested: 1 },
      list: ['a', 'b'],
    });
  });

  it('reads double-quoted escapes, escaped spaces and escaped line breaks', () => {
    const text = [
      'escapes: "line\\nbreak\\ttab \\"quote\\" back\\\\slash slash\\/nbsp\\_ nul\\0"',
      'folded: "one\\',
      '  \\ two\\',
      '  \\ three"',
      'continued: "alpha',
      '  beta"',
      'blankLine: "first',
      '',
      '  second"',
      'trailing: "value" # comment',
    ].join('\n');
    expect(parse(text)).toEqual({
      escapes: 'line\nbreak\ttab "quote" back\\slash slash/nbsp\u00a0 nul\0',
      folded: 'one two three',
      continued: 'alpha beta',
      blankLine: 'first\nsecond',
      trailing: 'value',
    });
  });

  it('reads single-quoted scalars with doubled quotes and folding', () => {
    const text = ["plain: 'it''s here'", "multi: 'one", "  two'", 'single: "quote"'].join('\n');
    expect(parse(text)).toEqual({ plain: "it's here", multi: 'one two', single: 'quote' });
  });

  it('reads sequence items of every shape: scalar, mapping, nested block and empty', () => {
    const text = [
      'items:',
      '- one',
      '- key: value',
      '  next: 2',
      '-',
      '  nested: true',
      '-',
      '- deep:',
      '    - a',
    ].join('\n');
    expect(parse(text)).toEqual({
      items: ['one', { key: 'value', next: 2 }, { nested: true }, null, { deep: ['a'] }],
    });
  });

  it('reads a root sequence and a root mapping with no leading document marker', () => {
    expect(parse('- a\n- b')).toEqual(['a', 'b']);
    expect(parse('a: 1\nb: 2')).toEqual({ a: 1, b: 2 });
  });

  it('handles CRLF line endings and a value-less key followed by a sibling', () => {
    expect(parse('a: 1\r\nb:\r\nc: 2\r\n')).toEqual({ a: 1, b: null, c: 2 });
    expect(parse('a:')).toEqual({ a: null });
    expect(parse('a:\n  b:\nc: 1')).toEqual({ a: { b: null }, c: 1 });
  });

  it('tracks UTF-16 spans for mappings, sequences and scalars', () => {
    const text = 'root:\n  child: "value"\n  list:\n    - 1\n    - 2\n';
    const node = parseYamlBlock(text);
    expect(node.kind).toBe('object');
    if (node.kind !== 'object') return;
    const root = node.members[0];
    expect(root?.key).toBe('root');
    expect(root?.value.kind).toBe('object');
    if (root?.value.kind !== 'object') return;
    expect(text.slice(root.value.start, root.value.end)).toBe(
      'child: "value"\n  list:\n    - 1\n    - 2',
    );
    const child = root.value.members[0];
    expect(child?.value.kind).toBe('string');
    if (child?.value.kind !== 'string') return;
    expect(text.slice(child.value.start, child.value.end)).toBe('"value"');
    const list = root.value.members[1];
    expect(list?.value.kind).toBe('array');
    if (list?.value.kind !== 'array') return;
    expect(list.value.items.map((item) => text.slice(item.start, item.end))).toEqual(['1', '2']);
  });

  it('refuses an empty document, including a lone document marker', () => {
    expect(failure('')).toContain('document is empty at line 1');
    expect(failure('\n# only a comment\n')).toContain('document is empty at line 1');
    expect(failure('---\n')).toContain('document is empty at line 1');
  });

  it('refuses tab indentation and inconsistent indentation', () => {
    expect(failure('a:\n\tb: 1')).toContain('indentation uses a tab at line 2');
    expect(failure('a: 1\n  b: 2')).toContain('unexpected indentation at line 2');
  });

  it('refuses a line without a mapping entry and a missing key', () => {
    expect(failure('a: 1\nplain line')).toContain('expected "key: value" at line 2');
    expect(failure('a: 1\n: value')).toContain('missing mapping key at line 2');
    expect(failure('"quoted": 1')).toContain('expected "key: value" at line 1');
  });

  it('reads one-line flow sequences and mappings, nested and quoted items', () => {
    const text = [
      'tags: [stackoverflow, posts, questions]',
      'generated: { by: human:jsmith@acme, at: 2026-01-05T10:00:00Z }',
      'verified:',
      '  - { by: "human:kliu@acme", at: \'2026-07-01T16:00:00Z\' }',
      'executor: { resource: /skills/run.md, receipt: [job_id, executed_sql, result] }',
      'empty: []',
      'trailing: [a, b, ]',
    ].join('\n');
    expect(parse(text)).toEqual({
      tags: ['stackoverflow', 'posts', 'questions'],
      generated: { by: 'human:jsmith@acme', at: '2026-01-05T10:00:00Z' },
      verified: [{ by: 'human:kliu@acme', at: '2026-07-01T16:00:00Z' }],
      executor: { resource: '/skills/run.md', receipt: ['job_id', 'executed_sql', 'result'] },
      empty: [],
      trailing: ['a', 'b'],
    });
    const node = parseYamlBlock('a: [1, 2]');
    expect(node.kind).toBe('object');
    if (node.kind === 'object') {
      const first = node.members[0];
      if (first === undefined) throw new Error('missing member');
      expect(first.key).toBe('a');
      if (first.value.kind !== 'array') throw new Error('expected an array');
      expect(first.value.start).toBe(3);
      expect(first.value.end).toBe(9);
    }
    expect(parse('a: [1, true, null, "x", {}]')).toEqual({ a: [1, true, null, 'x', {}] });
  });

  it('reads quoted items and escapes inside flow collections', () => {
    expect(parse("a: ['it''s', \"line\\nbreak\", ok]")).toEqual({
      a: ["it's", 'line\nbreak', 'ok'],
    });
    expect(parse('a: {b: [1, {c: 2}], d: {}}')).toEqual({ a: { b: [1, { c: 2 }], d: {} } });
    expect(parse('a: {b: 1, }')).toEqual({ a: { b: 1 } });
  });

  it('refuses unterminated flow collections in each position and an item under a scalar', () => {
    expect(failure('a: [')).toContain('unterminated flow collection at line 1');
    expect(failure('a: {')).toContain('unterminated flow collection at line 1');
    expect(failure('a: {b:')).toContain('unterminated flow collection at line 1');
    expect(failure('a: {b')).toContain('unterminated flow collection at line 1');
    expect(failure('a: {b c}')).toContain('expected "key: value" at line 1');
    expect(failure('a: {: 1}')).toContain('missing mapping key at line 1');
    expect(failure('a: hello\n  - item')).toContain('unexpected indentation at line 2');
  });

  it('folds a plain scalar across consecutive deeper-indented lines', () => {
    const text = [
      'description: Contains information about tags used on Stack Overflow, including their',
      '  names and usage counts.',
      'title: Tags',
    ].join('\n');
    expect(parse(text)).toEqual({
      description:
        'Contains information about tags used on Stack Overflow, including their names and usage counts.',
      title: 'Tags',
    });
    const folded = parseYamlBlock(text);
    if (folded.kind === 'object') {
      const first = folded.members[0];
      if (first === undefined) throw new Error('missing member');
      if (first.value.kind !== 'string') throw new Error('expected a string');
      expect(first.value.end).toBe(text.indexOf('counts.') + 'counts.'.length);
    }
    expect(parse('a: one\n  two\n\n  three')).toEqual({ a: 'one two three' });
  });

  it('refuses malformed flow collections and quoted flow keys by name', () => {
    expect(failure('a: [1, 2')).toContain('unterminated flow collection at line 1');
    expect(failure('a: {b: 1')).toContain('unterminated flow collection at line 1');
    expect(failure('a: [1, 2}')).toContain('expected "," or "]" in flow sequence at line 1');
    expect(failure('a: {b: 1]')).toContain('expected "," or "}" in flow mapping at line 1');
    expect(parse('a: [1 2]')).toEqual({ a: ['1 2'] });
    expect(failure("a: {'b': 1}")).toContain('quoted keys are not supported at line 1');
    expect(failure('a: [1] trailing')).toContain('unexpected text after flow collection at line 1');
    expect(failure('a: [1, "open]')).toContain('unterminated quoted scalar starting at line 1');
    expect(failure('a: [1, "bad \\q"]')).toContain('unknown escape "\\q" at line 1');
    expect(parse('a: {b: }')).toEqual({ a: { b: null } });
  });

  it('refuses constructs outside the subset by name', () => {
    expect(failure('a: |')).toContain('block scalars are not supported at line 1');
    expect(failure('a: >')).toContain('block scalars are not supported at line 1');
    expect(failure('a: &anchor')).toContain('anchors and aliases are not supported at line 1');
    expect(failure('a: *alias')).toContain('anchors and aliases are not supported at line 1');
    expect(failure('a: "bad \\q"')).toContain('unknown escape "\\q" at line 1');
  });

  it('refuses unterminated quoted scalars, trailing text and trailing content', () => {
    expect(failure('a: "open\nb: 2')).toContain('unterminated quoted scalar starting at line 1');
    expect(failure("a: 'open")).toContain('unterminated quoted scalar starting at line 1');
    expect(failure('a: "escaped \\')).toContain('unterminated quoted scalar starting at line 1');
    expect(failure('a: "closed" trailing')).toContain(
      'unexpected text after quoted scalar at line 1',
    );
    expect(failure('a: 1\n- b')).toContain('unexpected content at line 2');
    expect(failure('- a\n  b: 1')).toContain('unexpected content at line 2');
  });

  it('handles a quoted scalar continued onto a blank line at end of input', () => {
    expect(failure('a: "first\n\n')).toContain('unterminated quoted scalar starting at line 1');
    expect(failure('a: "first\n\nb: 2')).toContain('unterminated quoted scalar starting at line 1');
  });
});
