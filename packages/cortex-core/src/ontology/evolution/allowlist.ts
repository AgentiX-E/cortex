/**
 * A published tool surface: domains, each one enumerating the tools it exposes.
 *
 * ## The question this module answers
 *
 * "Which tools may this agent call, right now, for this domain?" The tempting answer is a filter over
 * one flat list, and it fails in a specific way: a filter that asks "is this name known?" answers yes
 * for every name in the registry, so each domain's surface is the union of all of them. The model is
 * then one prompt injection away from a tool it was never offered, and nothing in the transcript shows
 * the boundary being crossed -- the call simply succeeds.
 *
 * So a registry here is a **partition**, not a filter: `resolveToolCall` searches one domain, and a
 * name declared by a neighbour is refused with the neighbour named, because the refusal is for the
 * developer reading a trace and the listing is what the model sees.
 *
 * ## What the refusal is allowed to say
 *
 * `unlisted-tool` names the domain that does hold the tool: `"refund" is enumerated by "billing", not
 * by "research"`. That is a message to whoever is reading the log. `renderToolList` is the message to
 * the model, and it is built from one listing, so a second domain cannot enter it by accident.
 *
 * ## Why a shared name is allowed but a shared name with two schemas is not
 *
 * `search` in two domains is one tool offered twice, and forbidding it would force callers to rename
 * one of them, which is how two implementations of one meaning appear. The same *name* with two
 * different parameter lists is the opposite: whichever domain answered would decide the contract, and
 * the model's arguments would be validated against a schema nobody published. Equal name and equal
 * schema is a shared tool; equal name and unequal schema is a conflict, and the registry is refused
 * whole rather than resolved by ordering.
 */

import { admitTool, type ToolSchema } from '../session.js';
import { codePointCompare } from '../terms.js';

/** A domain as it was published: an identifier, a purpose, and the tools it enumerates. */
export type ToolDomain = {
  readonly id: string;
  readonly description: string;
  readonly tools: readonly ToolSchema[];
};

/** The registry. A `Map` and not a record, so a domain called `__proto__` is a domain. */
export type ToolRegistry = {
  readonly domains: ReadonlyMap<string, ToolDomain>;
};

/** Why one declared domain cannot be published. Closed, one sentence each. */
export type ToolDomainProblemKind =
  | 'not-a-list'
  | 'not-a-domain'
  | 'empty-id'
  | 'duplicate-domain'
  | 'empty-tools'
  | 'invalid-tool'
  | 'duplicate-tool'
  | 'conflicting-tool';

/** One sentence per problem, which is the definition of the enum. */
export const REGISTRY_PROBLEM_MEANING: Readonly<Record<ToolDomainProblemKind, string>> =
  Object.freeze({
    'not-a-list': 'the registry is not a list of domains, so there is nothing to publish',
    'not-a-domain':
      'the entry does not declare an identifier and a tool list, so it names no surface',
    'empty-id': 'a domain has no identifier, so nothing can refer to it',
    'duplicate-domain': 'two domains share an identifier, so one of them is silently unreachable',
    'empty-tools':
      'a domain enumerates no tools, so publishing it would expose nothing while claiming a surface',
    'invalid-tool':
      'a tool would not survive `admitTool`, so the domain it belongs to cannot be published',
    'duplicate-tool': 'one domain declares the same tool twice, so the second is unreachable',
    'conflicting-tool':
      'two domains declare one name with different parameters, so the contract would depend on which domain answered',
  });

/** Why a call was not resolved. Two members, because there are two ways to be outside a surface. */
export type ToolCallRefusal = 'unknown-domain' | 'unlisted-tool';

/** One sentence per refusal, which is the definition of the enum. */
export const ALLOWLIST_REFUSAL_MEANING: Readonly<Record<ToolCallRefusal, string>> = Object.freeze({
  'unknown-domain': 'the registry holds no such domain, so it publishes no surface to search',
  'unlisted-tool':
    'the domain does not enumerate that tool, so offering it would widen the surface',
});

/** One problem, at the path where the caller can fix it. */
export type ToolDomainProblem = {
  readonly path: string;
  readonly problem: ToolDomainProblemKind;
  readonly detail: string;
};

/** Either the registry, or every domain that stopped it. */
export type RegistryReading =
  | { readonly ok: true; readonly registry: ToolRegistry }
  | { readonly ok: false; readonly problems: readonly ToolDomainProblem[] };

/** Either the domain's tools, or why the registry has no such surface. */
export type ToolListing =
  | {
      readonly ok: true;
      readonly domain: string;
      readonly description: string;
      readonly tools: readonly ToolSchema[];
    }
  | { readonly ok: false; readonly reason: ToolCallRefusal; readonly detail: string };

/** Either the tool a call names, or why this domain does not offer it. */
export type ToolCall =
  | { readonly ok: true; readonly domain: string; readonly tool: ToolSchema }
  | { readonly ok: false; readonly reason: ToolCallRefusal; readonly detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value;
}

/** The schema two declarations of one name must agree on: the parameters, in order, with their types. */
function signatureOf(tool: ToolSchema): string {
  const parameters = tool.parameters.map(
    (one) => `${one.name}:${one.type ?? ''}:${one.required === true ? 'required' : 'optional'}`,
  );
  return `${tool.name}(${parameters.join(',')})`;
}

/** The listing sorted by name, so two runs over one registry render the same bytes. */
function sortedTools(tools: readonly ToolSchema[]): readonly ToolSchema[] {
  return Object.freeze([...tools].sort((left, right) => codePointCompare(left.name, right.name)));
}

/**
 * Publish a registry, or refuse it whole.
 *
 * Every domain is admitted through `admitTool`, which is the check that a tool cannot let the model
 * declare its own completion. Doing it here rather than at call time is the point: a tool that would
 * be refused at call time has no business being listed, and a listing that includes it is a surface
 * the model can see but not use.
 */
export function declareToolRegistry(input: unknown): RegistryReading {
  if (!Array.isArray(input)) {
    return {
      ok: false,
      problems: [
        {
          path: '$',
          problem: 'not-a-list',
          detail: `expected a list of domains, found ${describe(input)}. ${REGISTRY_PROBLEM_MEANING['not-a-list']}`,
        },
      ],
    };
  }
  const problems: ToolDomainProblem[] = [];
  const domains = new Map<string, ToolDomain>();
  /** Every signature published so far, by tool name, so a later domain can be compared with it. */
  const signatures = new Map<string, string>();
  for (const [index, entry] of input.entries()) {
    const path = `$[${index}]`;
    if (!isRecord(entry)) {
      problems.push({
        path,
        problem: 'not-a-domain',
        detail: `expected a record, found ${describe(entry)}. ${REGISTRY_PROBLEM_MEANING['not-a-domain']}`,
      });
      continue;
    }
    const id = entry['id'];
    if (typeof id !== 'string' || id.trim() === '') {
      problems.push({
        path: `${path}.id`,
        problem: 'empty-id',
        detail: `expected a non-empty string, found ${describe(id)}. ${REGISTRY_PROBLEM_MEANING['empty-id']}`,
      });
      continue;
    }
    if (domains.has(id)) {
      problems.push({
        path: `${path}.id`,
        problem: 'duplicate-domain',
        detail: `${JSON.stringify(id)} is declared twice. ${REGISTRY_PROBLEM_MEANING['duplicate-domain']}`,
      });
      continue;
    }
    const declared = entry['tools'];
    if (!Array.isArray(declared)) {
      problems.push({
        path: `${path}.tools`,
        problem: 'not-a-list',
        detail: `expected a list of tools, found ${describe(declared)}. ${REGISTRY_PROBLEM_MEANING['not-a-list']}`,
      });
      continue;
    }
    if (declared.length === 0) {
      problems.push({
        path: `${path}.tools`,
        problem: 'empty-tools',
        detail: `${JSON.stringify(id)} enumerates no tools. ${REGISTRY_PROBLEM_MEANING['empty-tools']}`,
      });
      continue;
    }
    const admitted: ToolSchema[] = [];
    const seen = new Set<string>();
    let refused = false;
    for (const [at, candidate] of declared.entries()) {
      const admission = admitTool(candidate);
      if (!admission.ok) {
        problems.push({
          path: `${path}.tools[${at}]`,
          problem: 'invalid-tool',
          detail: `${admission.refusal}: ${admission.detail}`,
        });
        refused = true;
        break;
      }
      if (seen.has(admission.tool.name)) {
        problems.push({
          path: `${path}.tools[${at}].name`,
          problem: 'duplicate-tool',
          detail: `${JSON.stringify(admission.tool.name)} is declared twice in ${JSON.stringify(id)}. ${REGISTRY_PROBLEM_MEANING['duplicate-tool']}`,
        });
        refused = true;
        break;
      }
      seen.add(admission.tool.name);
      admitted.push(admission.tool);
    }
    if (refused) continue;
    // One signature per name is all this can ever hold: a name declared twice with two different
    // parameter lists is refused below, so the loop that follows is a write, not a merge. Keeping a
    // list here would be a branch (`else if (!earlier.includes(...))`) that no registry can reach.
    const conflict = admitted.find((tool) => {
      const earlier = signatures.get(tool.name);
      return earlier !== undefined && earlier !== signatureOf(tool);
    });
    if (conflict !== undefined) {
      problems.push({
        path: `${path}.tools`,
        problem: 'conflicting-tool',
        detail: `${JSON.stringify(conflict.name)} is declared with a different parameter list by an earlier domain. ${REGISTRY_PROBLEM_MEANING['conflicting-tool']}`,
      });
      continue;
    }
    for (const tool of admitted) signatures.set(tool.name, signatureOf(tool));
    domains.set(id, {
      id,
      description: typeof entry['description'] === 'string' ? entry['description'] : '',
      tools: sortedTools(admitted),
    });
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, registry: Object.freeze({ domains }) };
}

/**
 * The surface one domain publishes.
 *
 * This is the only function that returns a tool list, and it takes one domain identifier: there is no
 * call that returns "all the tools", which is why a caller cannot assemble the union by accident.
 */
export function toolsOf(registry: ToolRegistry, domainId: string): ToolListing {
  const domain = registry.domains.get(domainId);
  if (domain === undefined) {
    return {
      ok: false,
      reason: 'unknown-domain',
      detail: `${JSON.stringify(domainId)} is not one of the ${registry.domains.size} published domains. ${ALLOWLIST_REFUSAL_MEANING['unknown-domain']}`,
    };
  }
  return {
    ok: true,
    domain: domain.id,
    description: domain.description,
    tools: domain.tools,
  };
}

/**
 * Resolve a call against one domain's surface.
 *
 * The refusal for a tool held elsewhere names that domain, because a trace saying "not in research"
 * sends its reader looking for a rename, and a trace saying "held by billing, not by research" sends
 * them to the right domain.
 */
export function resolveToolCall(
  registry: ToolRegistry,
  domainId: string,
  toolName: string,
): ToolCall {
  const listing = toolsOf(registry, domainId);
  if (!listing.ok) return listing;
  const tool = listing.tools.find((one) => one.name === toolName);
  if (tool !== undefined) return { ok: true, domain: listing.domain, tool };
  const holders = [...registry.domains.values()]
    .filter((domain) => domain.id !== domainId && domain.tools.some((one) => one.name === toolName))
    .map((domain) => domain.id)
    .sort(codePointCompare);
  const where =
    holders.length === 0
      ? 'no published domain enumerates it'
      : `it is enumerated by ${holders.map((one) => JSON.stringify(one)).join(', ')}`;
  return {
    ok: false,
    reason: 'unlisted-tool',
    detail: `${JSON.stringify(toolName)} is not offered by ${JSON.stringify(listing.domain)}: ${where}. ${ALLOWLIST_REFUSAL_MEANING['unlisted-tool']}`,
  };
}

/**
 * The listing as the text a prompt carries.
 *
 * One line per tool, sorted, with `?` on an optional parameter and no prose. Prose per tool is where
 * prompt budgets go: the model needs the signature to call it and the name to choose it, and every
 * extra sentence is paid for on every turn of every conversation.
 */
export function renderToolList(listing: ToolListing): string {
  if (!listing.ok) return '';
  return listing.tools
    .map((tool) => {
      const parameters = tool.parameters.map(
        (one) =>
          `${one.name}${one.required === true ? '' : '?'}${one.type === undefined ? '' : `: ${one.type}`}`,
      );
      return `${tool.name}(${parameters.join(', ')})`;
    })
    .join('\n');
}
