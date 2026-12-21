// The --status item as BeagleTerm's rich item (status.items.rich): one segment per account the line shows, each with
// its icon, % left, a meter of what is used, its tone and a tooltip of its own; a structured tooltip — the summary,
// then a section per account with a row per window and the rate — in place of the plain one; and the narrow and wide
// lines as the item's short and long text. The plain text and tooltip stay what an older BeagleTerm shows.
//
// BeagleTerm's bounds (StatusItemRich.cs) shape it: at most 6 segments, 8 tooltip sections, 12 rows a section and 40
// in all, a 160-character long text. What does not fit is counted in a last note, never cut mid-way by the daemon.

import { etaText, rateText } from "./burn.ts";
import { leftOf, TOOL_NAME, type AccountView, type UsageModel } from "./model.ts";
import { ICON, statusText, textWidth, worstFirst } from "./status-line.ts";
import { summaryParts } from "./tooltip.ts";
import { NARROW, WIDE, type StatusRich, type StatusSegment, type StatusTone, type StatusTooltipRow, type StatusTooltipSection } from "../lib/status.ts";
import { until } from "../lib/time.ts";

export const MAX_SEGMENTS = 6;
export const MAX_SECTIONS = 8;
export const MAX_ROWS_PER_SECTION = 12;
export const MAX_ROWS = 40;
export const MAX_LONG = 160;
const MAX_HEADING = 80;
/** Under this much left an account is "low", as for the alerts' default. */
const LOW = 10;
const HOUR = 3_600_000;

function readable(m: UsageModel): AccountView[] {
  return worstFirst(m.accounts.filter((a) => a.error === undefined && a.leftPct !== undefined));
}

function shortLabel(label: string): string {
  const at = label.indexOf("@");
  return at > 0 ? label.slice(0, at) : label;
}

/** An account's tone: bad when used up or out within the hour, warn when low or out before its reset. */
export function accountTone(a: AccountView, now: number): StatusTone | undefined {
  const left = a.leftPct ?? 100;
  const out = a.burn?.verdict === "out" && left > 0;
  if (left <= 0 || (out && (a.burn.outAt ?? now) - now <= HOUR)) return "bad";
  if (left < LOW || out) return "warn";
  return undefined;
}

const used = (leftPct: number): { value: number; max: number } => ({ value: Math.max(0, Math.min(100, 100 - leftPct)), max: 100 });

function heading(a: AccountView): string {
  const h = `${ICON[a.tool]} ${TOOL_NAME[a.tool]} · ${a.label}${a.plan === undefined ? "" : ` (${a.plan})`}`;
  return textWidth(h) <= MAX_HEADING ? h : `${Array.from(h).slice(0, MAX_HEADING - 1).join("")}…`;
}

function rateLine(a: AccountView, now: number): string | undefined {
  const eta = etaText(a.burn, now);
  if (eta === "" || a.burn === undefined || (a.leftPct ?? 0) <= 0) return undefined;
  const rate = rateText(a.burn);
  return rate === eta ? eta : `${eta} · ${rate}`;
}

function segmentOf(a: AccountView, named: boolean, now: number): StatusSegment {
  const left = Math.round(a.leftPct ?? 0);
  const eta = etaText(a.burn, now);
  const outSoon = a.burn?.verdict === "out" && left > 0;
  const tone = accountTone(a, now);
  const title = [
    heading(a),
    ...a.windows.map((w) => {
      const l = leftOf(w);
      return [w.name, l === undefined ? w.remaining : `${String(Math.round(l))}% left`, w.resetsAt === undefined ? undefined : `resets ${until(w.resetsAt, now)}`]
        .filter((x) => x !== undefined).join(" · ");
    }),
    rateLine(a, now),
  ].filter((x): x is string => x !== undefined && x !== "").join("\n");
  return {
    text: `${ICON[a.tool]} ${named ? `${shortLabel(a.label)} ` : ""}${String(left)}%${outSoon ? ` ${eta}` : ""}`,
    ...(tone === undefined ? {} : { tone }),
    title,
    meter: used(left),
  };
}

function rowsOf(a: AccountView, now: number): StatusTooltipRow[] {
  const rows: StatusTooltipRow[] = a.windows.map((w) => {
    const l = leftOf(w);
    const value = [l === undefined ? w.remaining : `${String(Math.round(l))}% left`, w.resetsAt === undefined ? undefined : `resets ${until(w.resetsAt, now)}`]
      .filter((x) => x !== undefined).join(" · ");
    const tone: StatusTone | undefined = l === undefined ? undefined : l <= 0 ? "bad" : l < LOW ? "warn" : undefined;
    return { label: w.name, ...(value === "" ? {} : { value }), ...(tone === undefined ? {} : { tone }), ...(l === undefined ? {} : { meter: used(l) }) };
  });
  const rate = rateLine(a, now);
  if (rate !== undefined) {
    const tone = a.burn?.verdict === "out" ? accountTone(a, now) : undefined;
    rows.push({ label: "rate", value: rate, ...(tone === undefined ? {} : { tone }) });
  }
  return rows;
}

export function statusRich(m: UsageModel, now: number, width: number): StatusRich {
  const accounts = readable(m);
  const perTool = new Map<string, number>();
  for (const a of accounts) perTool.set(a.tool, (perTool.get(a.tool) ?? 0) + 1);
  const named = (a: AccountView): boolean => (perTool.get(a.tool) ?? 0) > 1;

  // As many segments as the plain line shows accounts (one for narrow), at most BeagleTerm's six.
  const shownInLine = width === NARROW ? 1 : statusText(m, now, width).split(" │ ").length;
  const segments = accounts.slice(0, Math.min(MAX_SEGMENTS, Math.max(1, shownInLine))).map((a) => segmentOf(a, named(a), now));

  const summary = summaryParts(m);
  const sections: StatusTooltipSection[] = [{ heading: summary.slice(0, 3).join(" · "), ...(summary.length > 3 ? { note: summary.slice(3).join(" · ") } : {}) }];
  const failed = m.accounts.filter((a) => !accounts.includes(a));
  const blocks: StatusTooltipSection[] = [
    ...accounts.map((a) => ({ heading: heading(a), rows: rowsOf(a, now).slice(0, MAX_ROWS_PER_SECTION) })),
    ...failed.map((a) => ({ heading: heading(a), note: `! ${a.error ?? "no usage reported"}` })),
  ];
  if (m.hostErrors.length > 0) {
    blocks.push({ heading: "Not read", rows: m.hostErrors.slice(0, MAX_ROWS_PER_SECTION).map((e) => ({ label: e.host, value: e.error, tone: "warn" as const })) });
  }
  let rows = 0;
  for (const [i, b] of blocks.entries()) {
    const n = b.rows?.length ?? 0;
    const left = blocks.length - i;
    // Keep the last section free for the count of what did not fit.
    if (sections.length >= MAX_SECTIONS - (left > 1 ? 1 : 0) || rows + n > MAX_ROWS) {
      sections.push({ note: `+${String(left)} more · click for the full table` });
      break;
    }
    sections.push(b);
    rows += n;
  }

  const long = statusText(m, now, WIDE);
  return {
    short: statusText(m, now, NARROW),
    ...(textWidth(long) <= MAX_LONG ? { long } : {}),
    segments,
    tooltip: sections,
  };
}
