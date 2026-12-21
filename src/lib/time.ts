/** A duration as people read it in a queue: 45s, 12m, 3h 20m, 2d 4h. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d}d` : `${d}d ${h % 24}h`;
}

/** "in 3h 20m" for a future instant, "now" for a past one. */
export function until(at: number, now: number): string {
  return at <= now ? "now" : `in ${duration(at - now)}`;
}

/** An ISO string or epoch (s or ms) as epoch ms, or undefined. */
export function toEpochMs(v: string | number | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

/** Local wall-clock time, with the weekday once it is not today. */
export function clock(at: number, now: number): string {
  const d = new Date(at);
  const hm = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (new Date(now).toDateString() === d.toDateString()) return hm;
  return `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${hm}`;
}
