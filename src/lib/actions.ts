// Markup for buttons that act: the page sends window.beagle.action(id, args) to the watching command (page.ts),
// optionally after asking the user in the page first.

import { html, type Html } from "./html.ts";

export function actionButton(id: string, label: string, args?: Readonly<Record<string, string>>, confirm?: { question: string; yes: string },
  name?: string): Html {
  // `name` is the accessible name and tooltip, for a button whose label is a glyph ("↻").
  return html`<button type="button" data-action="${id}"${args === undefined ? "" : html` data-args="${JSON.stringify(args)}"`}${
    confirm === undefined ? "" : html` data-confirm="${confirm.question}" data-confirm-label="${confirm.yes}"`}${
    name === undefined ? "" : html` title="${name}" aria-label="${name}"`}>${label}</button>`;
}
