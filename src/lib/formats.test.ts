import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { clock, dateClock, dayClock, dayClockZone, dollars, hostFormats, localeOfPosix, localInstants, number, tellFormats, useFormats, windowFormats } from "./formats.ts";

const NOW = Date.parse("2026-12-21T16:00:00Z");
const H = 3_600_000;
afterEach(() => { useFormats(undefined); tellFormats(undefined); });

test("an instant is said in the viewer's zone, clock and language", () => {
  const says = (locale: string, timeZone: string): string => {
    useFormats({ locale, timeZone });
    return dayClock(NOW + 3 * H, NOW);
  };
  assert.equal(says("en-US", "America/Chicago"), "Mon 1:00 PM");
  assert.equal(says("en-GB", "Europe/London"), "Mon 19:00");
  assert.equal(says("en-GB", "Asia/Kolkata"), "Tue 00:30", "a half-hour zone, and the next day there");
  useFormats({ locale: "en-GB", timeZone: "UTC" });
  assert.equal(dayClock(Date.parse("2026-12-22T05:00:00Z"), NOW), "Tue 05:00", "two digits on a 24-hour clock");
  assert.equal(says("de-DE", "Europe/Berlin"), "Mo., 20:00");
  assert.match(says("ar-EG", "Africa/Cairo"), /٩:٠٠/, "its own digits");
});

test("a window's report decides, its clock over the locale's; what node cannot use is ignored", () => {
  const f = windowFormats({ locale: "en-US", timeZone: "Asia/Kolkata", hourCycle: "h23", firstDay: 7, source: "window", at: "2026-12-21T16:00:00Z" });
  assert.equal(tellFormats(f), true);
  assert.equal(dayClock(NOW - 10 * H, NOW), "Mon 11:30");
  assert.equal(dateClock(NOW - 10 * H), "Dec 21, 2026, 11:30");
  assert.equal(tellFormats(f), false, "the same again changes nothing");
  tellFormats(windowFormats({ locale: "en-GB", timeZone: "Europe/London", hourCycle: "h12", source: "stale" }));
  assert.match(dayClock(NOW, NOW), /^Mon,? 4:00 pm$/i);
  for (const v of [undefined, {}, { ...f, source: "host" }, { locale: "en", timeZone: "No/Where", source: "window" }, { locale: "!", timeZone: "UTC", source: "window" }]) assert.equal(windowFormats(v), undefined);
});

test("numbers and dollars are written as the locale does", () => {
  const says = (locale: string): string[] => {
    useFormats({ locale, timeZone: "UTC" });
    return [number(12345.67, 1), number(1234), dollars(1234.4), dollars(0.5, 2)].map((s) => s.replaceAll("\u00a0", " "));
  };
  assert.deepEqual(says("en-US"), ["12,345.7", "1,234", "$1,234", "$0.50"]);
  assert.deepEqual(says("de-DE"), ["12.345,7", "1.234", "1.234 $", "0,50 $"]);
});

test("the zone is named on request, and follows daylight saving", () => {
  useFormats({ locale: "en-US", timeZone: "America/Chicago" });
  assert.equal(dayClockZone(NOW, NOW), "Mon 10:00 AM CST");
  const july = Date.parse("2026-07-06T16:00:00Z");
  assert.equal(dayClockZone(july, july), "Mon 11:00 AM CDT");
});

test("a day six days off carries its date, and today only the time", () => {
  useFormats({ locale: "en-GB", timeZone: "UTC" });
  assert.equal(dayClock(NOW - 7 * 24 * H, NOW), "Mon 14 Dec, 16:00");
  assert.equal(clock(NOW - 2 * H, NOW), "14:00");
  assert.equal(clock(NOW + 9 * H, NOW), "Tue 01:00");
  useFormats({ locale: "en-GB", timeZone: "Asia/Kolkata" });
  assert.equal(clock(NOW - 2 * H, NOW), "19:30", "today as the viewer's zone has it");
  assert.equal(clock(NOW + 3 * H, NOW), "Tue 00:30");
  assert.equal(dateClock(NOW), "21 Dec 2026, 21:30");
});

test("the locale is read as POSIX says: LC_ALL, then LC_TIME, then LANG", () => {
  assert.equal(localeOfPosix("de_DE.UTF-8@euro"), "de-DE");
  assert.equal(localeOfPosix("C.UTF-8"), "en-GB");
  assert.equal(localeOfPosix("not a locale"), undefined);
  assert.equal(hostFormats({ LANG: "en_US.UTF-8", LC_TIME: "de_DE.UTF-8" }).locale, "de-DE");
  assert.equal(hostFormats({ LANG: "en_US.UTF-8", LC_TIME: "de_DE.UTF-8", LC_ALL: "fr_FR.UTF-8" }).locale, "fr-FR");
});

test("a zone node cannot name is UTC, not a crash", () => {
  const r = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(import.meta.dirname + "/formats.ts")}).then((f) => console.log(f.dayClockZone(${String(NOW)}, ${String(NOW)})))`],
    { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", TZ: "", LC_ALL: "en_GB.UTF-8" } });
  assert.equal(r.stdout.trim(), "Mon 16:00 UTC", r.stderr);
});

test("the instants in another host's text are said locally", () => {
  useFormats({ locale: "en-GB", timeZone: "Asia/Kolkata" });
  assert.equal(localInstants("access token expired 2026-12-21T14:00Z; usage unknown", NOW), "access token expired Mon 19:30; usage unknown");
  assert.equal(localInstants("model 2026-12-21 at 9999-99-99T99:99Z", NOW), "model 2026-12-21 at 9999-99-99T99:99Z");
});

// Where a date is made into text without formats.ts, and why. Shrink only.
const ALLOWED: Readonly<Record<string, string>> = {
  "lib/formats.ts": "the owner",
  "lib/page.ts": "runs in the window, with the window's own zone and locale",
  "ai-usage/panel.ts": "the machine-readable datetime attribute",
  "journal/store.ts": "debt: the journal's pages and reports say this host's time as YYYY-MM-DD HH:MM",
  "ai-usage/probe.ts": "wire: ISO UTC, which localInstants says locally where it is shown",
};

test("lint: no other file formats a date itself", () => {
  const root = join(import.meta.dirname, "..");
  const found = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => f.endsWith(".ts") && !/\.test(-util)?\.ts$/.test(f))
    .filter((f) => /\.toLocale\w*String\(|\.toISOString\(|\.to(Date|Time|UTC)String\(|\.get(Hours|Minutes|Date|Month|Day)\(|DateTimeFormat|RelativeTimeFormat/.test(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(found.sort(), Object.keys(ALLOWED).sort(), "say times through lib/formats.ts; drop an entry that no longer matches");
});
