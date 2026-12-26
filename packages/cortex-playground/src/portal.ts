/**
 * A standalone portal page: the capability map rendered through the closed component catalogue.
 *
 * The page is a single static document with no script, no external resource and a denying Content
 * Security Policy. Tiles are the components the catalogue validated, so the portal has no second
 * template that could disagree with the rendered tile.
 */

import { capabilityMapComponent } from './capability-map.js';
import type { CapabilityTile } from './capability-map.js';
import { escapeHtml, renderComponent } from './components.js';

/** What one portal page shows. */
export type PortalPage = {
  readonly title: string;
  readonly tiles: readonly CapabilityTile[];
  readonly notes?: readonly string[];
};

const STYLE =
  'body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.5}' +
  '.pg-panel{border:1px solid #d0d7de;border-radius:8px;padding:1rem}' +
  '.pg-badge{display:inline-block;margin:.15rem;padding:.1rem .5rem;border-radius:999px;font-size:.85rem}' +
  '.pg-badge-product{background:#dafbe1}.pg-badge-instrument{background:#ddf4ff}' +
  '.pg-badge-blocked{background:#fff8c5}.pg-badge-gap{background:#ffebe9}';

/**
 * Render a portal page to HTML.
 *
 * Throws when a tile cannot pass the component catalogue — for example a capability label that
 * carries markup characters. Printing a page around a refused tile would hide the refusal, which is
 * the one thing the portal contract says it never does.
 */
export function renderPortalPage(page: PortalPage): string {
  const map = renderComponent(capabilityMapComponent(page.tiles));
  if (!map.ok) {
    throw new Error(
      `portal refused the capability map: ${map.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const notes = (page.notes ?? []).map((note) => `<li>${escapeHtml(note)}</li>`).join('');
  const aside = notes.length > 0 ? `<aside class="pg-notes"><ul>${notes}</ul></aside>` : '';
  return (
    '<!doctype html>\n' +
    '<html lang="en">\n' +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    '<meta http-equiv="Content-Security-Policy" ' +
    "content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">\n" +
    `<title>${escapeHtml(page.title)}</title>\n` +
    `<style>${STYLE}</style>\n` +
    '</head>\n' +
    '<body>\n' +
    `<main class="pg-portal"><h1>${escapeHtml(page.title)}</h1>${map.html}${aside}</main>\n` +
    '</body>\n' +
    '</html>\n'
  );
}
