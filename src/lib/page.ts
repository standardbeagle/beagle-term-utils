// The page a view shows in its BeagleTerm frame surface, and the data it is sent.
//
// BeagleTerm reloads a frame only when its `html` changes; every other field of the surface's data is handed to the
// running page (window.beagle.onData). So the page is fixed per view and the view's contents travel as data: a
// refresh redraws the contents without reloading the page, and whatever the page keeps in its own variables (the
// user's filters, collapsed sections) survives every refresh. The frame is sandboxed with an opaque origin, so
// localStorage and sessionStorage are not available to keep such state; the page's variables are where it lives.
//
// The page keeps relative times (`data-ago`, `data-in`, see html.ts) and the live/stale status current with its
// own clock, so an unchanged view needs no post to stay correct, and shows `data-local` times in the reader's zone.
//
// Filters and collapsing are the page's, with no round trip (markup from filter.ts):
//   [data-filter=<name>]          a <select> (value) or a <button data-value=v> (toggles v) that sets filter <name>
//   [data-f-<name>="a b"]         an element's values for filter <name>, on a row or any ancestor of it
//   [data-row]                    a row the filters show or hide ("again": one counted already, drawn a second way);
//                                 [data-key] a section, hidden when none of its rows show, collapsed and expanded by clicking its [data-collapse] heading
//   [data-filter-clear]           clears every filter; [data-shown] says how many rows show of how many
//
// Buttons that act (markup from actions.ts) send window.beagle.action(id, args) to the watching command:
//   [data-action=<id>]            with [data-args] (JSON) as the values
//   [data-confirm=<question>]     asks first, in the page: the action is sent only when the user confirms

import { CSS, esc, type Html } from "./html.ts";
import type { Liveness } from "./live.ts";

/** What each post sends besides the fixed `html`. */
export interface PanelData {
  readonly sub: string;
  readonly body: string;
  readonly live: Liveness;
  /** What the last button press did: "runner3: cancelled sa-unit". */
  readonly flash?: Flash;
  /** The view's one-line summary, for --pin (markdown). The page does not use it. */
  readonly pin?: string;
}

export interface Flash {
  readonly text: string;
  readonly tone: "ok" | "info" | "warn" | "bad";
  readonly at: number;
}

export function panelData(sub: string, body: Html, live: Liveness, flash?: Flash, pin?: string): PanelData {
  return { sub, body: body.value, live, ...(flash === undefined ? {} : { flash }), ...(pin === undefined ? {} : { pin }) };
}

// Plain JavaScript: it runs in the frame, not in node. duration() mirrors lib/time.ts, the times lib/formats.ts.
const SCRIPT = String.raw`
(() => {
  const $ = (id) => document.getElementById(id);
  const duration = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + "s";
    const m = Math.floor(s / 60);
    if (m < 60) return m + "m";
    const h = Math.floor(m / 60);
    if (h < 48) return m % 60 === 0 ? h + "h" : h + "h " + (m % 60) + "m";
    const d = Math.floor(h / 24);
    return h % 24 === 0 ? d + "d" : d + "d " + (h % 24) + "h";
  };
  // The window's own zone, language and clock; the same words as formats.ts, which cannot be imported here.
  const hour = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ? "numeric" : "2-digit";
  const hourMinute = (d) => d.toLocaleTimeString(undefined, { hour, minute: "2-digit" });
  const inFull = (at) => new Date(at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour, minute: "2-digit", timeZoneName: "short" });
  // On hover: the date and zone in full. Set only when it changes, so an open tooltip is not redrawn each second.
  const hover = (el, at) => { const t = inFull(at); if (el.title !== t) el.title = t; };
  // Six days or more away: with its date, so it cannot be read as this week's.
  const dayOf = (d, now) => d.toLocaleDateString(undefined, Math.abs(d - now) >= 6 * 864e5 ? { weekday: "short", day: "numeric", month: "short" } : { weekday: "short" }).replace(",", "");
  const clock = (at, now) => {
    const d = new Date(at);
    const hm = hourMinute(d);
    if (new Date(now).toDateString() === d.toDateString()) return hm;
    return dayOf(d, now) + " " + hm;
  };
  let data = null;
  // The user's view of the data: kept across refreshes because the page itself is never reloaded.
  const filters = {};
  const collapsed = new Set();

  const valuesOf = (el, name) => {
    const holder = el.closest("[data-f-" + name + "]");
    return holder ? holder.getAttribute("data-f-" + name).split(" ") : [];
  };

  function applyView() {
    const body = $("body");
    const active = Object.entries(filters).filter(([, v]) => v !== "");
    let shown = 0, all = 0;
    for (const row of body.querySelectorAll("[data-row]")) {
      const ok = active.every(([name, v]) => valuesOf(row, name).includes(v));
      row.hidden = !ok;
      if (row.dataset.row === "again") continue;
      all++;
      if (ok) shown++;
    }
    for (const h of body.querySelectorAll("[data-collapse]")) {
      // A heading that collapses its section is a control: reachable by Tab, worked by Enter or Space.
      h.tabIndex = 0;
      h.setAttribute("role", "button");
    }
    for (const sec of body.querySelectorAll("[data-key]")) {
      const rows = sec.querySelectorAll("[data-row]");
      sec.hidden = rows.length > 0 && [...rows].every((r) => r.hidden);
      const closed = collapsed.has(sec.dataset.key);
      sec.classList.toggle("collapsed", closed);
      const h = sec.querySelector("[data-collapse]");
      if (h) h.setAttribute("aria-expanded", String(!closed));
    }
    for (const el of body.querySelectorAll("[data-filter]")) {
      const v = filters[el.dataset.filter] ?? "";
      if (el.tagName === "SELECT") {
        if (v !== "" && ![...el.options].some((o) => o.value === v)) el.add(new Option(v + " (none now)", v));
        el.value = v;
      } else {
        el.setAttribute("aria-pressed", String(v !== "" && v === el.dataset.value));
      }
    }
    for (const el of body.querySelectorAll("[data-shown]")) {
      el.textContent = active.length === 0 ? "" : shown + " of " + all + " shown";
    }
    for (const el of body.querySelectorAll("[data-filter-clear]")) el.hidden = active.length === 0;
  }

  // Asks in place of the button's row; nothing is sent unless the user presses the confirming button.
  function confirmFirst(btn, send) {
    const bar = document.createElement("div");
    bar.className = "confirm";
    const q = document.createElement("span");
    q.textContent = btn.dataset.confirm;
    const yes = document.createElement("button");
    yes.type = "button"; yes.className = "danger"; yes.textContent = btn.dataset.confirmLabel || "Yes";
    const no = document.createElement("button");
    no.type = "button"; no.textContent = "Keep it";
    yes.addEventListener("click", (ev) => { ev.stopPropagation(); bar.remove(); send(); });
    no.addEventListener("click", (ev) => { ev.stopPropagation(); bar.remove(); });
    bar.append(q, yes, no);
    for (const old of document.querySelectorAll(".confirm")) old.remove();
    $("confirm").append(bar);
    yes.focus();
  }

  function act(btn) {
    let args = null;
    try { args = btn.dataset.args ? JSON.parse(btn.dataset.args) : null; } catch { args = null; }
    const send = () => {
      window.beagle.action(btn.dataset.action, args);
      btn.disabled = true;
      btn.classList.add("sent");
    };
    if (btn.dataset.confirm) confirmFirst(btn, send); else send();
  }

  document.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const btn = t && t.closest("[data-action]");
    if (btn && !btn.disabled) { e.stopPropagation(); act(btn); }
  }, true);

  $("body").addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t || t.closest("[data-action]")) return;
    const btn = t.closest("button[data-filter]");
    if (btn) {
      const name = btn.dataset.filter;
      filters[name] = filters[name] === btn.dataset.value ? "" : btn.dataset.value;
      applyView();
      return;
    }
    if (t.closest("[data-filter-clear]")) {
      for (const k of Object.keys(filters)) filters[k] = "";
      applyView();
      return;
    }
    const head = t.closest("[data-collapse]");
    if (head && !t.closest("button, a, select")) {
      const key = head.closest("[data-key]").dataset.key;
      if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
      applyView();
    }
  });
  $("body").addEventListener("keydown", (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if ((e.key === "Enter" || e.key === " ") && t && t.matches("[data-collapse]")) {
      e.preventDefault();
      t.click();
    }
  });
  $("body").addEventListener("change", (e) => {
    const t = e.target;
    if (t instanceof HTMLSelectElement && t.dataset.filter) {
      filters[t.dataset.filter] = t.value;
      applyView();
    }
  });

  function status(now) {
    const l = data && data.live;
    const el = $("live");
    if (!l) { el.textContent = ""; return; }
    let text, tone, old = false;
    if (l.mode === "stopped") {
      text = "■ stopped " + clock(l.stoppedAt ?? l.checkedAt, now) + " · not updating · data from " + clock(l.checkedAt, now);
      tone = "warn"; old = true;
    } else if (l.mode === "snapshot") {
      text = "snapshot of " + clock(l.checkedAt, now) + " · not updating (--watch keeps it live)";
      tone = "muted";
    } else if (l.liveUntil !== undefined && now > l.liveUntil) {
      text = "■ not live · no word from the watcher since " + clock(l.checkedAt, now);
      tone = "bad"; old = true;
    } else if (l.refreshing) {
      text = "↻ refreshing… · showing data from " + clock(l.checkedAt, now);
      tone = "info";
    } else {
      text = "● live · every " + duration((l.intervalS ?? 0) * 1000) + " · last change " + clock(l.changedAt, now);
      tone = "ok";
    }
    // Only the glyph carries the tone: a whole green line reads as decoration, and the words stay readable in muted.
    const glyph = document.createElement("span");
    glyph.className = "glyph " + tone;
    glyph.textContent = /^[●■↻]/.test(text) ? text[0] : "";
    el.replaceChildren(glyph, document.createTextNode(glyph.textContent ? text.slice(1).trimStart() : text));
    el.className = tone === "bad" || tone === "warn" ? tone : "";
    document.body.classList.toggle("old", old);
    // Nobody listens to a snapshot's or a stopped watcher's buttons.
    document.body.classList.toggle("inert", l.mode !== "watch" || old);
  }

  function tick() {
    const now = Date.now();
    for (const el of document.querySelectorAll("[data-ago]")) {
      el.textContent = (el.dataset.pre || "") + duration(now - Number(el.dataset.ago));
      hover(el, Number(el.dataset.ago));
    }
    // [data-local]: a time in the reader's own time zone ("Fri 18:00"; six days or more away, with its date:
    // "Mon 28 Dec 22:00", so it cannot be read as this week's); the text sent is in the watcher's zone.
    for (const el of document.querySelectorAll("[data-local]")) {
      const at = Number(el.dataset.local);
      const d = new Date(at);
      el.textContent = dayOf(d, Date.now()) + " " + hourMinute(d);
      hover(el, at);
    }
    for (const el of document.querySelectorAll("[data-in]")) {
      const at = Number(el.dataset.in);
      el.textContent = (el.dataset.pre || "") + (at <= now ? "now" : "in " + duration(at - now));
      hover(el, at);
    }
    status(now);
  }

  window.beagle.onData((d) => {
    data = d;
    $("sub").textContent = d.sub || "";
    $("body").innerHTML = d.body || "";
    const f = $("flash");
    f.textContent = d.flash ? clock(d.flash.at, Date.now()) + " · " + d.flash.text : "";
    f.className = d.flash ? d.flash.tone : "";
    applyView();
    tick();
  });
  setInterval(tick, 5000);
})();
`;

/** The fixed page of a view: header, live status, the contents slot, and the script that fills it; `css` is the view's
 * own stylesheet, after the shared one. */
export function pageHtml(title: string, css = ""): string {
  return `<style>${CSS}${css}</style><div class="app"><header><h1>${esc(title)}</h1><span class="sub" id="sub"></span>`
    + `<span id="live"></span><span class="actions"><button type="button" data-action="refresh">↻ Refresh</button></span>`
    + `</header><div id="flash"></div><div id="confirm"></div><div id="body"></div></div><script>${SCRIPT}</script>`;
}

/** The script, for tests to check it parses. */
export const pageScript = SCRIPT;
