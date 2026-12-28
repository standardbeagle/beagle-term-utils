#!/usr/bin/env node
import { runView } from "../lib/view.ts";
import { act } from "./act.ts";
import { paceMain } from "./pace-cmd.ts";
import { scoreMain } from "./score-cmd.ts";
import { tokensMain } from "./tokens-cmd.ts";
import { serviceMain } from "./service.ts";
import { DEFAULT_LOW_PERCENT, usageAlerts } from "./alerts.ts";
import { collect } from "./collect.ts";
import { parseLatest } from "./model.ts";
import { brief, pinSummary, renderBody, renderText, statusDetail, subText } from "./render.ts";
import { PANEL_CSS } from "./panel.ts";
import { statusText, statusTone } from "./status-line.ts";
import { statusTooltip } from "./tooltip.ts";
import { statusRich } from "./status-rich.ts";

const USAGE = `ai-usage — what is left on every AI account the fleet is signed in to (Claude, Codex/ChatGPT, agy, opencode)

  ai-usage                print it; inside BeagleTerm also show it as a panel above this terminal
  ai-usage --watch [s]    keep it up to date (default every 300 s; r refreshes now, q or Ctrl-C stops)
                          a Claude account is asked for at most every 15 min, by all of them together
  ai-usage --json         the model as JSON; --max-age <s>: the last reading if at most s seconds old, else read now
  ai-usage --no-panel     text only
  ai-usage --pin          one line pinned above this terminal instead of the panel:
                          "claude alice 47% wk · team 0% wk (resets 7h) │ codex 62% │ agy 95% · 11:20"
  ai-usage --status       the same line in BeagleTerm's status bar, kept up to date (watches; [--watch s] sets how
                          often), coloured by the low-account alert, cleared when it stops; clicking it opens
                          ai-usage --open. Falls back to --pin where beaglectl has no \`status set\`
  ai-usage --status --status-width narrow|normal|wide|<n>
                          how much the item shows: per account an icon, a bar of its tightest window, what is left
                          and when it runs out ("~3-6h to empty", an estimate, once readings at least 15 min apart
                          exist). narrow: the worst account; normal (default): what fits in 80
                          characters, worst first; wide: every account
  ai-usage --open         the full view at once from the last reading any ai-usage made (the --status watcher's),
                          then refreshed and kept up to date until you close its panel (q stops it too)

Watching in BeagleTerm, an account over 90% used raises a notice (Inbox, phone), once, again when it is empty,
and it turns into "down to N% used" when the account resets. --alert <percent> sets the room left that raises
it (default 10), --no-alerts turns them off. A paced account whose week reads is left to the pace notice until it
is empty.

Over pace: an account projected empty an hour or more before its budget allows (Claude: 5/7 of its week;
Codex: the whole week) raises one notice, hours ahead, and "back on pace" when it is. Claude accounts are used one at a
time, so only the one in use gets a time to empty; the others say "not in use", and one line says how long all of them
last together. Which one comes next: the soonest reset, or your own order ("claudeOrder" in the config file). \`ai-usage pace\` says which
Claude account a new session should use (ai-usage pace --help). \`ai-usage score\` says how far off those times were.

Where the tokens go: \`ai-usage tokens\` reads every host's agent logs and says what the prompts were made of, what
compaction, caching and subagents cost, per provider and model, and what to change first (ai-usage tokens --help).

Keeping the status item: \`ai-usage service install\` starts the --status watcher and keeps it running across
BeagleTerm restarts (a BeagleTerm add-on, else a systemd user timer); ai-usage service --help. An item whose numbers
stop refreshing says so: "⌛ 2h old · …" with a warn dot.

Each host in your machines list (README: Config) is read over ssh, with its own sign-ins, on that host: tokens
never leave it and are never refreshed. An account signed in on several hosts is one row.`;

const argv = process.argv.slice(2);
process.exitCode = argv[0] === "pace" ? await paceMain(argv.slice(1)) : argv[0] === "service" ? await serviceMain(argv.slice(1))
  : argv[0] === "tokens" ? await tokensMain(argv.slice(1)) : argv[0] === "score" ? scoreMain(argv.slice(1)) : await runView(
  {
    name: "ai-usage",
    title: "AI usage",
    defaultIntervalS: 300,
    usage: USAGE,
    collect,
    text: renderText,
    body: renderBody,
    css: PANEL_CSS,
    sub: subText,
    brief,
    pin: pinSummary,
    statusDetail,
    statusText,
    statusTooltip,
    statusRich,
    statusTone,
    statusToneOwn: true,
    unreadable: (m) => m.hostErrors.length > 0,
    act,
    alerts: { defaultThreshold: DEFAULT_LOW_PERCENT, read: usageAlerts },
    latest: { parse: parseLatest },
  },
  argv,
);
