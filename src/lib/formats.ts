// The one place this repository turns an instant into words for a person. Everything else keeps epoch ms (and says ISO
// 8601 UTC in --json, files and logs) and asks here for the text: formats.test.ts fails on a toLocale*/Intl date
// format anywhere else. The panel's page has a copy that runs in the window (lib/page.ts), with the window's own zone.
//
// Whose formats: those of the BeagleTerm window in use, once it has told them (lib/viewer.ts), else this host's. There the zone is what node reads from the system (or TZ); the locale is the first of LC_ALL,
// LC_TIME and LANG, as `date` reads them, else the system's.

import { isRecord } from "./json.ts";

export interface Formats {
  /** BCP 47. */
  readonly locale: string;
  /** IANA. */
  readonly timeZone: string;
  /** The clock the user chose; without it, the locale's own. */
  readonly hourCycle?: "h12" | "h23";
}

/** "de_DE.UTF-8" as "de-DE"; the C locale, which asks for no country's habits, as "en-GB" (24-hour, day first). */
export function localeOfPosix(v: string | undefined): string | undefined {
  const name = (v ?? "").replace(/[.@].*$/, "");
  if (name === "") return undefined;
  if (name === "C" || name === "POSIX") return "en-GB";
  try {
    return Intl.getCanonicalLocales(name.replaceAll("_", "-"))[0];
  } catch {
    return undefined;
  }
}

/** node names a zone it could not read (an empty TZ) "Etc/Unknown", and then refuses that name itself. */
function usableZone(zone: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

export function hostFormats(env: Readonly<Record<string, string | undefined>> = process.env): Formats {
  const sys = Intl.DateTimeFormat().resolvedOptions();
  // As POSIX reads them: the first that is set decides, whatever it holds.
  const posix = [env["LC_ALL"], env["LC_TIME"], env["LANG"]].find((v) => v !== undefined && v !== "");
  return { locale: localeOfPosix(posix) ?? sys.locale, timeZone: usableZone(sys.timeZone) };
}

/** What `beaglectl formats --json` answered, or undefined when no window has reported or node cannot use it. */
export function windowFormats(v: unknown): Formats | undefined {
  if (!isRecord(v) || v["source"] === "host") return undefined;
  const { locale, timeZone, hourCycle } = v;
  if (typeof locale !== "string" || typeof timeZone !== "string" || timeZone === "" || usableZone(timeZone) !== timeZone) return undefined;
  try {
    const tag = Intl.getCanonicalLocales(locale)[0];
    return tag === undefined ? undefined : { locale: tag, timeZone, ...(hourCycle === "h12" || hourCycle === "h23" ? { hourCycle } : {}) };
  } catch {
    return undefined;
  }
}

let told: Formats | undefined;

/** Use what the window told from now on. True when that changes how a time is said. */
export function tellFormats(f: Formats | undefined): boolean {
  const before = JSON.stringify(formats());
  told = f;
  return JSON.stringify(formats()) !== before;
}

let forced: Formats | undefined;

/** Tests: say every time as `f` would read it. */
export function useFormats(f: Formats | undefined): void {
  forced = f;
}

export function formats(): Formats {
  return forced ?? told ?? hostFormats();
}

const made = new Map<string, Intl.DateTimeFormat>();

function say(at: number, o: Intl.DateTimeFormatOptions): string {
  const f = formats();
  const key = JSON.stringify([f, o]);
  let d = made.get(key);
  if (d === undefined) made.set(key, d = new Intl.DateTimeFormat(f.locale, { ...o, ...(f.hourCycle !== undefined && (o.hour ?? o.timeStyle) !== undefined ? { hourCycle: f.hourCycle } : {}), timeZone: f.timeZone }));
  // ICU puts a narrow no-break space before AM/PM, which many terminal fonts lack.
  return d.format(at).replaceAll("\u202f", " ");
}

const halfDay = new Map<string, boolean>();

/** "1:55 PM" on a 12-hour clock, "05:00" on a 24-hour one: "numeric" alone would say "5:00" there. */
function time(): Intl.DateTimeFormatOptions {
  const { locale, hourCycle } = formats();
  if (hourCycle !== undefined) return { hour: hourCycle === "h12" ? "numeric" : "2-digit", minute: "2-digit" };
  let h12 = halfDay.get(locale);
  if (h12 === undefined) halfDay.set(locale, h12 = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12 === true);
  return { hour: h12 ? "numeric" : "2-digit", minute: "2-digit" };
}

/** From here on a weekday alone could be read as the wrong week's. */
const FAR_MS = 6 * 86_400_000;

function near(at: number, now: number): Intl.DateTimeFormatOptions {
  return Math.abs(at - now) < FAR_MS ? { weekday: "short", ...time() } : { weekday: "short", day: "numeric", month: "short", ...time() };
}

/** "Mon 1:55 PM" / "Mon 13:55"; with its date once it is six days away or more. */
export function dayClock(at: number, now: number): string {
  return say(at, near(at, now));
}

/** The zone's short name at that instant: "CST", "GMT+5:30". */
export function zoneName(at: number): string {
  const { locale, timeZone } = formats();
  return new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? timeZone;
}

/** dayClock and the zone it is in, "Mon 1:55 PM CST": once per text that may be read somewhere else. */
export function dayClockZone(at: number, now: number): string {
  return `${dayClock(at, now)} ${zoneName(at)}`;
}

/** The time alone while it is today, else dayClock. */
export function clock(at: number, now: number): string {
  const day = { year: "numeric", month: "numeric", day: "numeric" } as const;
  return say(at, day) === say(now, day) ? say(at, time()) : dayClock(at, now);
}

/** clock and the zone it is in: for a line read in a window that may be elsewhere. */
export function clockZone(at: number, now: number): string {
  return `${clock(at, now)} ${zoneName(at)}`;
}

/** "times in CST": said once in a text with several times. */
export function timesIn(at: number): string {
  return `times in ${zoneName(at)}`;
}

/** Date and time in full, for a list that goes back months. */
export function dateClock(at: number): string {
  return say(at, { dateStyle: "medium", timeStyle: "short" });
}

/** A text from another host (its probe's error) cut at each ISO instant in it: words as text, instants as epoch ms. */
export function splitInstants(text: string): (string | number)[] {
  return text.split(/\b(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z)/).map((s, i) => {
    const at = i % 2 === 1 ? Date.parse(s) : NaN;
    return Number.isNaN(at) ? s : at;
  });
}

/** The same text with each instant said as dayClock. */
export function localInstants(text: string, now: number): string {
  return splitInstants(text).map((s) => typeof s === "number" ? dayClock(s, now) : s).join("");
}

const numbers = new Map<string, Intl.NumberFormat>();

function sayNumber(x: number, o: Intl.NumberFormatOptions): string {
  const { locale } = formats();
  const key = JSON.stringify([locale, o]);
  let n = numbers.get(key);
  if (n === undefined) numbers.set(key, n = new Intl.NumberFormat(locale, o));
  return n.format(x);
}

/** "12,345.6" with exactly `digits` decimals. */
export function number(x: number, digits = 0): string {
  return sayNumber(x, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** An amount in US dollars, "$1,234" or "1.234 $", with exactly `digits` decimals. */
export function dollars(x: number, digits = 0): string {
  return sayNumber(x, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: digits, maximumFractionDigits: digits });
}
