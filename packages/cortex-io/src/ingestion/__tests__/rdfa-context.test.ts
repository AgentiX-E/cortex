/**
 * The RDFa 1.1 initial contexts and host-language predicates.
 */
import { describe, expect, it } from 'vitest';
import { initialPrefixes, initialTerms } from '../rdfa/context.js';

describe('rdfa initial context', () => {
  it('fixes forty-six core prefixes with lower-case keys and the xhv default', () => {
    const prefixes = initialPrefixes();
    expect(prefixes.size).toBe(46);
    expect(prefixes.get('rdf')).toBe('http://www.w3.org/1999/02/22-rdf-syntax-ns#');
    expect(prefixes.get('xhv')).toBe('http://www.w3.org/1999/xhtml/vocab#');
    for (const key of prefixes.keys()) expect(key).toBe(key.toLowerCase());
    expect(prefixes).not.toBe(initialPrefixes());
  });

  it('maps the three core terms in every host and adds the twenty-five XHTML terms for xhtml1', () => {
    const html = initialTerms('html5');
    expect([...html.keys()]).toEqual(['describedby', 'license', 'role']);
    expect(html.get('license')).toBe('http://www.w3.org/1999/xhtml/vocab#license');
    const xhtml = initialTerms('xhtml1');
    expect(xhtml.size).toBe(27);
    expect(xhtml.get('alternate')).toBe('http://www.w3.org/1999/xhtml/vocab#alternate');
    expect(initialTerms('xml').size).toBe(3);
  });
});
