// The formats of the person looking, from BeagleTerm: its window reports them, and this host's session server says which
// window counts (`beaglectl formats`). Without a window's answer (no BeagleTerm, an older one, none connected yet) the
// host's own stay, formats.ts.

import { beaglectlJson } from "./beaglectl.ts";
import { tellFormats, windowFormats } from "./formats.ts";

/** Ask again, before a text is made: the user may have travelled or changed the setting since. A failed ask keeps the
 * last answer. True when the formats changed, so a text already shown is no longer right. */
export async function learnFormats(): Promise<boolean> {
  const v = await beaglectlJson(["formats"], 3000);
  return v instanceof Error ? false : tellFormats(windowFormats(v));
}
