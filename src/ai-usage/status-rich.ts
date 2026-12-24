// The --status item as BeagleTerm's rich item (status.items.rich): one segment per account the line shows, each with
// its icon, what is used, a meter of what is used, its tone and a tooltip of its own; a structured tooltip — the
// account this host uses as the first section (status row, when row), then a row per other account — in place of the
// plain one; and the narrow and wide lines as the item's short and long text. The plain text and tooltip stay what an
// older BeagleTerm shows. Every word is words.ts's, as on every other surface.
//
// BeagleTerm's bounds (StatusItemRich.cs) shape it: at most 6 segments, 8 tooltip sections, 12 rows a section and 40
// in all, a 160-character long text. What does not fit is counted in a last note, never cut mid-way by the daemon.

import { TOOL_NAME, type UsageModel } from "./model.ts";
import { claudeTogether } from "./pace.ts";
import { ICON, lineReadings, readingTone, segment, statusText, textWidth } from "./status-line.ts";
import { declaredFirst, otherParts, othersOf, placesText } from "./tooltip.ts";
import { blockedWords, leadOf, LEGEND, ordered, type Reading, rateWords, shortName, togetherLine, usedLine, whenLine, waitWords } from "./words.ts";
import { timesIn } from "../lib/formats.ts";
import { NARROW, NORMAL, WIDE, type StatusRich, type StatusSegment, type StatusTooltipRow, type StatusTooltipSection } from "../lib/status.ts";

export const MAX_SEGMENTS = 6;
export const MAX_SECTIONS = 8;
export const MAX_ROWS_PER_SECTION = 12;
export const MAX_ROWS = 40;
export const MAX_LONG = 160;
const MAX_HEADING = 80;
const NO_LIVE = "No live reading";

const used = (pct: number): { value: number; max: number } => ({ value: Math.max(0, Math.min(100, pct)), max: 100 });

function clip(s: string, n: number): string {
  return textWidth(s) <= n ? s : `${Array.from(s).slice(0, n - 1).join("")}…`;
}

function heading(r: Reading, here: string | undefined): string {
  const a = r.account;
  return clip(`${ICON[a.tool]} ${TOOL_NAME[a.tool]} ${shortName(a.label)}${a.plan === undefined ? "" : ` · ${a.plan}`}${a.hosts.length === 0 ? "" : ` · ${placesText(r, here)}`}`, MAX_HEADING);
}

function rowsOf(r: Reading, now: number): StatusTooltipRow[] {
  if (r.away !== undefined) return [{ label: NO_LIVE, value: r.away }];
  if (r.error !== undefined) return [{ label: "not read", value: r.error, tone: "warn" }];
  if (r.usedPct === undefined) return [{ label: "usage", value: "no usage reported" }];
  const tone = readingTone(r, now);
  const when = [whenLine(r, now), rateWords(r), blockedWords(r, now)].filter((x) => x !== undefined && x !== "").join(" · ");
  return [
    { label: r.state ?? r.window ?? "used", value: usedLine(r), ...(tone === undefined ? {} : { tone }), meter: used(r.usedPct) },
    ...(when === "" ? [] : [{ label: "when", value: when }]),
  ];
}

function segmentOf(r: Reading, now: number): StatusSegment {
  const tone = readingTone(r, now);
  return {
    text: segment(r, now, false),
    ...(tone === undefined ? {} : { tone }),
    title: [heading(r, undefined), ...rowsOf(r, now).map((x) => `${x.label}: ${x.value ?? ""}`), timesIn(now)].join("\n"),
    ...(r.usedPct === undefined ? {} : { meter: used(r.usedPct) }),
  };
}

export function statusRich(m: UsageModel, now: number, width: number): StatusRich {
  const lead = leadOf(m, now);
  const all = ordered(m, now, lead);
  const inLine = lineReadings(m, now, lead);
  const shownInLine = width === NARROW || width === NORMAL ? 1 : statusText(m, now, width).split("   ").length;
  const segments = inLine.slice(0, Math.min(MAX_SEGMENTS, Math.max(1, shownInLine))).map((r) => segmentOf(r, now));

  const sections: StatusTooltipSection[] = [];
  if (lead !== undefined) sections.push({ heading: heading(lead, m.here), rows: rowsOf(lead, now) });
  const others = othersOf(m, now, lead);
  const awayRows = declaredFirst(others.filter(({ r }) => r.away !== undefined)).map(({ r }): StatusTooltipRow => ({ label: otherParts(r, now).who, value: r.away ?? "" }));
  const otherRows = others.filter(({ r }) => r.away === undefined).map(({ r, next }): StatusTooltipRow => {
    const { who, what } = otherParts(r, now, next);
    const tone = readingTone(r, now);
    return { label: who, value: what, ...(tone === undefined ? {} : { tone }), ...(r.usedPct === undefined ? {} : { meter: used(r.usedPct) }) };
  });
  const room = Math.min(MAX_ROWS_PER_SECTION, MAX_ROWS - (sections[0]?.rows?.length ?? 0));
  const shown = otherRows.length > room ? otherRows.slice(0, room - 1) : otherRows;
  if (shown.length > 0) sections.push({ heading: "Other accounts", rows: shown });
  if (awayRows.length > 0) sections.push({ heading: NO_LIVE, rows: awayRows.slice(0, MAX_ROWS_PER_SECTION) });
  const together = claudeTogether(m, now);
  const wait = waitWords(m, now);
  const notes = [
    ...(wait === undefined ? [] : [wait]),
    ...(together === undefined ? [] : [togetherLine(together, now)]),
    ...(otherRows.length > shown.length ? [`+${String(otherRows.length - shown.length)} more in the table`] : []),
    ...(m.hostErrors.length === 0 ? [] : [`Not read: ${m.hostErrors.map((e) => e.host).join(", ")}`]),
    ...(together !== undefined || all.some((r) => r.expectedPct !== undefined) ? [LEGEND] : []),
  ];
  sections.push({ note: [...notes, timesIn(now)].join(" · ") });

  // BeagleTerm refuses a longer one: then as many accounts as fit it.
  const wide = statusText(m, now, WIDE);
  const long = textWidth(wide) <= MAX_LONG ? wide : statusText(m, now, MAX_LONG);
  return {
    short: statusText(m, now, NARROW),
    ...(textWidth(long) <= MAX_LONG ? { long } : {}),
    segments,
    tooltip: sections.slice(0, MAX_SECTIONS),
  };
}
