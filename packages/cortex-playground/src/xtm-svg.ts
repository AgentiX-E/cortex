/**
 * The XTM topic map as a server-rendered SVG: topics on a ring, associations as typed connectors.
 *
 * ## What the picture is
 *
 * A topic map is a graph of topics joined by associations, each association naming a role for
 * every topic that plays in it. The drawing places topics on an ellipse in document order, one
 * diamond per association at the centroid of the players it resolved to, an edge from the diamond
 * to every player, and the role's type on that edge. The type of the association labels the
 * diamond. A name, an occurrence or a variant is not drawn: those are topic properties the cards
 * below the picture carry, and drawing them would turn a map into a second list.
 *
 * ## Why the ring has no trigonometry
 *
 * Layouts that call `Math.cos` are deterministic on one engine and not across engines: a cosine
 * differs in the last bit between JavaScript runtimes, and a byte-identical reading cannot rest on
 * that. The ring therefore uses a fixed table of twenty-four unit-circle slots, fifteen degrees
 * apart, and `n` topics take every `24 / n`-th slot (multiplied by the ellipse radii). The table
 * is written out as literals, so the same reading produces the same coordinates everywhere.
 *
 * ## What happens to a role that does not resolve
 *
 * A player is resolved by the reference kind the XTM adapter states: by topic id, by subject
 * identifier or by subject locator, against the topics this drawing placed. A role whose player
 * is not among them is counted in `unresolvedRoles` and not drawn — the map does not guess which
 * topic it meant, and an association with no resolved player is skipped and counted in
 * `placedAssociations` falling short of `totalAssociations`. Every cap and every skip is stated
 * in the caption and the description.
 */

import type {
  XtmAssociationView,
  XtmReading,
  XtmRefView,
  XtmRoleView,
  XtmTopicView,
} from './xtm.js';
import { escapeHtml } from './components.js';
import { fitText, localName, numberText, svgDocument } from './svg.js';

/** The most topics one map draws (the ring has this many slots). */
export const MAX_MAP_TOPICS = 24;

/** The most associations one map draws; the rest are counted in `truncated`. */
export const MAX_MAP_ASSOCIATIONS = 24;

const WIDTH = 640;
const HEIGHT = 420;
const CENTER_X = 320;
const CENTER_Y = 200;
const RADIUS_X = 232;
const RADIUS_Y = 156;
const TOPIC_RADIUS = 6;
const DIAMOND = 7;
const TOPIC_LABEL_WIDTH = 120;
const ASSOCIATION_LABEL_WIDTH = 96;
const ROLE_LABEL_WIDTH = 72;
const ROLE_FRACTION = 0.58;

/** Twenty-four unit-circle points, starting at the top and turning clockwise in 15° steps. */
const UNIT_CIRCLE: readonly (readonly [number, number])[] = [
  [0, -1],
  [0.2588, -0.9659],
  [0.5, -0.866],
  [0.7071, -0.7071],
  [0.866, -0.5],
  [0.9659, -0.2588],
  [1, 0],
  [0.9659, 0.2588],
  [0.866, 0.5],
  [0.7071, 0.7071],
  [0.5, 0.866],
  [0.2588, 0.9659],
  [0, 1],
  [-0.2588, 0.9659],
  [-0.5, 0.866],
  [-0.7071, 0.7071],
  [-0.866, 0.5],
  [-0.9659, 0.2588],
  [-1, 0],
  [-0.9659, -0.2588],
  [-0.866, -0.5],
  [-0.7071, -0.7071],
  [-0.5, -0.866],
  [-0.2588, -0.9659],
];

/** The projection of one topic-map reading into the ring drawing. */
export type XtmMapView = {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly placedTopics: number;
  readonly totalTopics: number;
  readonly placedAssociations: number;
  readonly totalAssociations: number;
  readonly unresolvedRoles: number;
  readonly truncated: number;
  readonly caption: string;
};

function displayNameOf(topic: XtmTopicView): string {
  const first = topic.names[0];
  if (first !== undefined) return first.value;
  if (topic.id !== undefined && topic.id !== '') return topic.id;
  const identity = topic.subjectIdentifiers[0] ?? topic.subjectLocators[0];
  if (identity !== undefined) return localName(identity);
  return `topic ${String(topic.ordinal)}`;
}

function titleOf(topic: XtmTopicView, display: string): string {
  const ids = [
    ...(topic.id === undefined || topic.id === '' ? [] : [topic.id]),
    ...topic.subjectIdentifiers,
    ...topic.subjectLocators,
  ];
  return ids.length === 0 ? display : `${display} — ${ids.join(', ')}`;
}

function typeLabel(refs: readonly XtmRefView[], fallback: string): string {
  const first = refs[0];
  return first === undefined ? fallback : localName(first.v);
}

function roleLabel(role: XtmRoleView): string {
  return typeLabel(role.types, 'role');
}

/**
 * Project one topic-map reading into the ring SVG, or `undefined` when there is no topic to
 * place (a refused upload, or a reading with no topics).
 */
export function xtmMapSvg(reading: XtmReading): XtmMapView | undefined {
  if (!reading.ok || reading.topics.length === 0) return undefined;

  const placedTopics = reading.topics.slice(0, MAX_MAP_TOPICS);
  const points = placedTopics.map((topic, index) => {
    const [unitX, unitY] = UNIT_CIRCLE[
      Math.floor((index * UNIT_CIRCLE.length) / placedTopics.length)
    ] as readonly [number, number];
    return {
      topic,
      x: CENTER_X + RADIUS_X * unitX,
      y: CENTER_Y + RADIUS_Y * unitY,
    };
  });

  const resolve = (ref: XtmRefView): number | undefined => {
    for (const [index, point] of points.entries()) {
      const topic = point.topic;
      if (ref.k === 'topic' && topic.id === ref.v) return index;
      if (ref.k === 'si' && topic.subjectIdentifiers.includes(ref.v)) return index;
      if (ref.k === 'sl' && topic.subjectLocators.includes(ref.v)) return index;
    }
    return undefined;
  };

  const associations = reading.associations.slice(0, MAX_MAP_ASSOCIATIONS);
  let placedAssociations = 0;
  let unresolvedRoles = 0;
  const edges: string[] = [];
  const diamonds: string[] = [];

  for (const association of associations) {
    const roles = association.roles.map((role) => ({ role, index: resolve(role.player) }));
    const resolved = roles.filter(
      (entry): entry is { role: XtmRoleView; index: number } => entry.index !== undefined,
    );
    unresolvedRoles += roles.length - resolved.length;
    if (resolved.length === 0) continue;
    placedAssociations += 1;
    const cx =
      resolved.reduce((sum, entry) => sum + (points[entry.index] as (typeof points)[number]).x, 0) /
      resolved.length;
    const cy =
      resolved.reduce((sum, entry) => sum + (points[entry.index] as (typeof points)[number]).y, 0) /
      resolved.length;
    edges.push(
      `<polygon class="pg-svg-association" points="${numberText(cx)},${numberText(cy - DIAMOND)} ` +
        `${numberText(cx + DIAMOND)},${numberText(cy)} ${numberText(cx)},${numberText(cy + DIAMOND)} ` +
        `${numberText(cx - DIAMOND)},${numberText(cy)}"/>`,
    );
    diamonds.push(
      `<g class="pg-svg-association-label"><title>${escapeHtml(associationTitle(association))}</title>` +
        `<text x="${numberText(cx + DIAMOND + 3)}" y="${numberText(cy + 4)}">` +
        `${escapeHtml(fitText(typeLabel(association.types, 'association'), ASSOCIATION_LABEL_WIDTH))}` +
        '</text></g>',
    );
    for (const entry of resolved) {
      const point = points[entry.index] as (typeof points)[number];
      edges.push(
        `<line class="pg-svg-edge" x1="${numberText(point.x)}" y1="${numberText(point.y)}" ` +
          `x2="${numberText(cx)}" y2="${numberText(cy)}"/>`,
      );
      const label = roleLabel(entry.role);
      const lx = point.x + (cx - point.x) * ROLE_FRACTION;
      const ly = point.y + (cy - point.y) * ROLE_FRACTION;
      diamonds.push(
        `<text class="pg-svg-role" x="${numberText(lx)}" y="${numberText(ly)}" text-anchor="middle">` +
          `${escapeHtml(fitText(label, ROLE_LABEL_WIDTH))}</text>`,
      );
    }
  }

  const nodes = points.map((point) => {
    const display = displayNameOf(point.topic);
    return (
      `<g class="pg-svg-topic">` +
      `<title>${escapeHtml(titleOf(point.topic, display))}</title>` +
      `<circle cx="${numberText(point.x)}" cy="${numberText(point.y)}" r="${numberText(TOPIC_RADIUS)}"/>` +
      `<text x="${numberText(point.x)}" y="${numberText(point.y + 20)}" text-anchor="middle">` +
      `${escapeHtml(fitText(display, TOPIC_LABEL_WIDTH))}</text>` +
      '</g>'
    );
  });

  const totalTopics = reading.topics.length;
  const totalAssociations = reading.associations.length;
  const truncated = totalTopics - placedTopics.length + (totalAssociations - placedAssociations);
  const parts = [
    `Topic map: ${String(placedTopics.length)} of ${String(totalTopics)} topic(s) and ` +
      `${String(placedAssociations)} of ${String(totalAssociations)} association(s) drawn.`,
  ];
  if (truncated > 0) {
    parts.push(
      `${String(truncated)} element(s) not drawn (caps: ${String(MAX_MAP_TOPICS)} topics, ` +
        `${String(MAX_MAP_ASSOCIATIONS)} associations).`,
    );
  }
  if (unresolvedRoles > 0) {
    parts.push(`${String(unresolvedRoles)} role(s) name a topic this drawing does not carry.`);
  }
  const caption = parts.join(' ');

  const svg = svgDocument({
    id: 'xtm-map',
    title: 'XTM topic map',
    description: caption,
    width: WIDTH,
    height: HEIGHT,
    body: edges.join('') + diamonds.join('') + nodes.join(''),
  });
  return {
    svg,
    width: WIDTH,
    height: HEIGHT,
    placedTopics: placedTopics.length,
    totalTopics,
    placedAssociations,
    totalAssociations,
    unresolvedRoles,
    truncated,
    caption,
  };
}

function associationTitle(association: XtmAssociationView): string {
  const type = typeLabel(association.types, 'association');
  return `association ${String(association.ordinal)}: ${type}`;
}
