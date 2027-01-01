# beagle-term-utils

Command-line views for [BeagleTerm](https://github.com/standardbeagle/beagle-term). Each one is a command: run it in a
BeagleTerm terminal and it prints the view, and also shows it as a live panel above that terminal, a line pinned above
it, or an item in BeagleTerm's status bar. Outside BeagleTerm they print text.

| command | shows | from |
|---|---|---|
| `fleet-queue` | the fleet's work grouped by agent and task: what is running, waiting (queue position, wait time) or stalled, and where | `beaglectl fleet top --json` and `beaglectl activity list --json` |
| `ai-usage` | what is left on every AI account the fleet is signed in to (Claude, Codex/ChatGPT, agy, opencode), each account once, with the hosts that use it | each machines-list host's own sign-ins, read by `src/ai-usage/probe.ts` on that host |
| `journal view` | this repository's running journal: the latest updates, every turn (a user message and what came of it) to jump to, each turn's message, summary and updates | `~/journal/<repo>/entries.jsonl`, which `journal add/summary/update` and the `journal hook` UserPromptSubmit hook write |

`ai-usage` works anywhere you have AI command-line tools signed in. `fleet-queue` needs a BeagleTerm with the fleet
scheduler (`beaglectl fleet top`). `journal` needs nothing but node.

## Install

You need node 26 or later (it runs the TypeScript directly, so there is no build step), `bash`, and, for reading other
machines, `ssh` that logs in without a prompt (keys or an agent).

```sh
git clone https://github.com/standardbeagle/beagle-term-utils.git
cd beagle-term-utils
./install.sh             # wrappers in ~/.local/bin: ai-usage, fleet-queue, journal
```

In BeagleTerm, Settings › Add-ons › Browse programs then offers `ai-usage` and `fleet-queue`, off until you add one: added,
it starts with BeagleTerm's session server and keeps its status-bar item up to date.

`./install.sh --remove` takes them out again. `BIN=/somewhere ./install.sh` puts the wrappers elsewhere. To pin a
version, check out a release tag before running `install.sh`; the wrappers run whatever the checkout holds.

## Pace

`ai-usage pace` answers "is the fleet over its AI budget, and which Claude account should a new session use?". A
Claude Max account's week is paced to last 5/7 of the week, and Codex's the whole week. The account it picks resets
soonest and still has room under its pace line (or comes first in your `claudeOrder`, see Config). `--json` for scripts, `--launch` for a launcher
(`CLAUDE_CONFIG_DIR=<dir>`). Exit 0: an account has room. Exit 1: over pace. Watching, an account projected to run
dry before its budget allows raises one notice, hours ahead. Each dir in `~/.claude-accounts/` (or
`$CLAUDE_ACCOUNTS_DIR`) is read as a Claude sign-in of its own (`CLAUDE_CONFIG_DIR=<that dir> claude`). The budget
math and what to do when over pace: [docs/pace.md](docs/pace.md).


`ai-usage tokens` answers "where do the tokens go, and what should change first?". It reads the logs Claude Code, Codex and
opencode keep on every machines-list host (the last 2 days; `--days <n>`, `--here` for this host only, `--json` for
scripts) and shows:

- **What to change first**: estimated savings, then the largest costs, each with the setting or habit to change;
- **Prompts**: what they were made of (tool output by tool, instruction files, skill and agent listings, replies), priced
  by how often each part was sent again, and prompts sent word for word again and again;
- **Compaction and context**: spend by prompt size, from what size to what size sessions compact, and what compacting at
  150k to 300k would have saved. That is a replay of the real calls; what the model would have to read again is not in it;
- **Cache**: prompts paid for twice, because a wait outlived the cache, the model changed or the prompt did;
- **Providers, models, projects and agents**: calls, prompt per call, share cached, cost, and very short subagent runs.

Prompts, replies and tool output are measured on their host and never leave it; names, sizes and session ids do. Cost is
the vendor's API list price (`PRICES` in `src/ai-usage/tokens-probe.ts`), a scale on which cached, fresh and output tokens
compare; a subscription does not bill it. A model without a price is counted and named as such. Codex sessions from before
it recorded usage per call, and agy, which records none, are not covered.

## Times

Times are shown in your own time zone and your own clock (12 or 24 hour). A panel uses the zone of the window it is
shown in. Text uses the formats of the BeagleTerm window in use, which `beaglectl formats` prints; without a window, or
with a BeagleTerm that has no such command, it uses this host's zone (`TZ`, else the system's) and the locale `LC_ALL`,
`LC_TIME` or `LANG` names. It says the zone once ("read Mon 1:55 PM CST"). Numbers and dollar amounts follow the same
locale. The journal's pages and reports still say this host's
time as `YYYY-MM-DD HH:MM`. `--json` keeps epoch milliseconds and ISO 8601 UTC.

## Config

Nothing about your machines is in the code. Two files hold it, both optional:

- `~/.config/beagle-term-utils/config.json` (or `$BEAGLE_TERM_UTILS_CONFIG`; `$XDG_CONFIG_HOME` is honoured):

  ```json
  { "machines": "~/fleet/machines.txt" }
  ```

  `machines` is the path of your machines list. `~` and paths relative to the config file work. Without it the list is
  `machines.txt` beside the config file. `./install.sh --machines <path>` writes this file for you; with `--force` it
  updates an existing one and keeps your other settings.
  `"partTime": ["box4"]` names hosts that are off by design part of the time (`./install.sh --part-time "box4"`):
  ai-usage shows one it cannot reach as asleep, not as an error.
  `"claudeOrder": ["alice", "bob"]` is the order you use your Claude accounts in (the start of each account's name is
  enough). `ai-usage` assumes it when it says which account comes next and how long they last together, and `ai-usage
  pace` picks by it among the accounts with room. Without it, and for accounts it does not name, the soonest reset
  comes first.
  `"claudeAccounts": ["alice@", "bob@"]` names the Claude accounts every view always lists, whether they are signed in,
  signed out, expired or on a host that cannot be reached (`./install.sh --claude-accounts "alice@ bob@"`). The start of
  a name is enough; end it with `@` so that it cannot match a longer one.
  `"claudeCaps": { "alice@": 85 }` is how much of an account's week agents may use (`./install.sh --claude-caps
  "alice@=85"`). For `ai-usage pace --agent` and the forecast the account is empty there; every view still shows what is
  really used, and your own sessions are not capped.

- `~/.config/beagle-term-utils/account-notes.json`, what only you know about an account, kept on this machine and never
  sent anywhere. Today, the one-time holiday reset each Claude account has or has not used yet (the panel lists the
  unused ones with their deadline, and drops the line once it has passed):

  ```json
  { "holidayReset": { "alice@example.com": "unused", "bob@example.com": "used" } }
  ```

- the machines list, one machine per line: a label, the ssh target, and an optional kind. `#` starts a comment.

  ```
  # label    ssh target          kind
  laptop     me@laptop.local
  runner1    runner1
  winbox     winbox              win
  ```

  `ai-usage` reads every row over ssh. `fleet-queue` uses a row's target to reach a machine it names. With no list
  (or an empty one), `ai-usage` reads only this host.

Environment overrides: `FLEET_VIEWS_MACHINES` (the list's path, ahead of the config), `FLEET_VIEWS_BEAGLECTL` (the
`beaglectl` to call), `SESSION_JOURNAL_DIR` (where `journal` keeps its files). The views keep their caches in
`~/.cache/fleet-views/` and their alert state in `~/.local/state/fleet-views/`.

`beaglectl fleet top` shows the same allocations arranged by machine and queue. `fleet-queue` arranges them by the agent
and task that asked for them.

Every command takes the same flags:

```
<cmd>              print; inside BeagleTerm also show the panel (a snapshot, marked as one)
<cmd> --watch [s]  keep it up to date (fleet-queue every 15 s, ai-usage every 300 s by default)
<cmd> --json       the model as JSON, for scripts and agents; with --max-age <s> the latest reading when it is at most
                   s seconds old, else a new one
<cmd> --no-panel   text only
<cmd> --pin        one line pinned above the terminal instead of the panel
<cmd> --status     the same line in BeagleTerm's status bar, kept up to date (watches; --watch [s] sets how often)
<cmd> --open       the full view at once from the latest reading, then live until you close it (the status click)
fleet-queue --prompt [dir]   the queue of the project dir is in, for a shell prompt ("q:2▶ 1⏳")
```

## Watching

With `--watch` in BeagleTerm the panel is the view, and the terminal keeps a single line, updated in place:

```
fleet-queue · 12 running · 3 waiting · 3 stalled · updated 11:20 · next in 15s · r refresh · q quit
```

`r` refreshes now; `q` or Ctrl-C stops. With `--no-panel`, or outside BeagleTerm, the terminal shows the full text
instead, redrawn on each refresh.

The panel's page is sent once and never changes; each refresh sends only its contents (`src/lib/page.ts`). It is
re-sent when what it shows changed, when you press `r`, and every 5 minutes as a heartbeat. The page keeps its
relative times ("waited 3m", "resets in 7h") current with its own clock, and says how live it is:

- `● live`: the watcher is running;
- `↻ refreshing…`: a refresh has taken more than 1.5 s (ai-usage's probes do), so the data shown is the previous one;
- `■ stopped 11:24`: you stopped watching; the panel keeps the last view, greyed out;
- `■ not live`: no heartbeat came, so the watcher died without saying so;
- `snapshot of 11:20`: a run without `--watch`.

## The pinned line

`--pin` puts the view in one line pinned above the terminal (BeagleTerm's pinned note, the strip `beaglectl surface
pin` makes, folded to one line and never scrolled away), for the planning glance without a panel taking room:

```
claude alice 47% wk · team 0% wk (resets 7h) │ codex 62% │ agy 95% · 11:20
fleet 12 running · 3 waiting · 1 stalled · stalled: lint-t1 on box2 · oldest wait 25m · 11:20
```

ai-usage names per tool the account with the most left and any under 10%, with its reset; a tool with one account
needs no name. With `--watch` the line follows the data like the panel does; stopping marks it `■ stopped 11:24`,
and a run without `--watch` says `snapshot`. A pinned line stays after its terminal exits, until you dismiss it.

## In the status bar

`--status` keeps the same one line as `--pin` in BeagleTerm's status bar instead (`beaglectl status set`). It watches
(a status item belongs to the terminal process that set it and goes when that process exits, so a one-shot would
vanish at once); `--watch <s>` sets how often:

```
ai-usage --status              # every 300 s
fleet-queue --status --watch 30
```

- the item's text is the pinned line as plain text, with the time it was read;
- its tone follows the view's alert threshold: `warn` for a task stalled `--alert` minutes or an account under
  `--alert` percent, `bad` for an account used up, `warn` when the refresh could not read everything, else `ok`;
- its tooltip (`--title`) has a few more lines: the headline, what stalls or runs low, busy machines or hosts not read;
  ai-usage lays its tooltip out as the account the item shows (a heading with the provider icon, plan and hosts, one
  status line, one detail line), then one line per other account (the one `ai-usage pace` picks first, marked
  `(use next)`), then what the tick means and when it was read, wrapped at 72 characters. BeagleTerm keeps a tooltip's
  line breaks but drops leading spaces and stops at 500 characters, so the accounts that do not fit are counted in the
  last line ("+2 more in the table");
- where BeagleTerm renders rich status items (`beaglectl capabilities` reports `status.items.rich`), ai-usage sends
  one: a segment per account with its own tone, meter and tooltip, a formatted tooltip (the summary, then a section
  per account with a row per window and the rate), and the narrow and wide lines as the short and long text the bar
  picks by its room. An older BeagleTerm gets the plain item above;
- `--status-width narrow|normal|wide|<n>` sets how much it shows (ai-usage; default `normal`, which fits BeagleTerm's
  260 px item). ai-usage shows the account this host uses: a provider icon (`✻` Claude, `◎` Codex, `◆` agy, `◇`
  opencode), a six-cell bar of how much of its week is used, the same amount as a number, and when it runs empty:
  `✻ alice ▰▰▰▰▰▱ 86% used · ~3-6h to empty`. Codex's bar has a `┃` tick where its pace says it should be by now; a
  Claude account's has none once there are readings to forecast from, because Claude accounts share one pace. Without a
  projection the last part is the state
  (`in use`, `not in use`, `under pace`, `on pace`, `over pace`, `empty`). One quantity, used,
  everywhere; the words are the same in the item, tooltip, `ai-usage pace`, the table and the alert (`words.ts`).
  `narrow` drops the bar, `normal` gives up letters of the name first (`✻ frede… ▰▰▰▰▰▱ 86% used · ~3-6h to empty`)
  and drops the bar only if that is still too long, `wide` is every account. The rate is measured, never guessed: it needs two readings of the same window, in the same period, at
  least 15 minutes apart, within the last 6 hours, else the week's average. The dot is that account's alone: `warn`
  over pace or projected empty before its reset, `bad` empty or projected empty within 6 hours;
- clicking it opens the full view (`fleet-queue --open`, `ai-usage --open`) in a new terminal.
- an item whose watcher is still alive but whose refresh has hung or keeps failing says so: past twice its interval
  (at least 10 minutes) it turns `warn` and leads with its age, `⌛ 2h old · ✻ alice …`, until a refresh lands.

### Keeping ai-usage's item up

A status item goes with the terminal that set it, so a watcher started from a shell is gone after a restart.
`ai-usage service install` makes keeping it ai-usage's own job:

```
ai-usage service install   # keep the item up from now on (and start it now)
ai-usage service check     # exit 0 when the item's watcher is running
ai-usage service restart   # replace a running watcher by one on the installed code
ai-usage service remove    # stop keeping it, and stop the watcher
```

It runs the watcher as a BeagleTerm operation (`beaglectl op start --tag ai-usage-status -- ai-usage --status`), which
lives in the session server rather than in a terminal. `install` hands it to BeagleTerm's add-on supervisor when this
BeagleTerm has one (`beaglectl addon`, as the add-on `ai-usage`): BeagleTerm may ask you first, and once the add-on
runs, the timer goes and the watcher it kept ends, so one is left. Declined, nothing changes. Otherwise, on Linux, a systemd user timer runs `ai-usage service ensure` every
minute (`~/.config/systemd/user/ai-usage-status.{service,timer}`). `ensure` is idempotent: a watcher already running
on this session server (the one it started, or one started by hand that owns the `ai-usage` item) is kept, and only a
missing one is started, so there is never more than one. The state model is `models/status-keeper.kdl`.

A watcher runs the code it was started with. `install.sh` therefore ends with `ai-usage service restart`, which replaces
a running one, whatever keeps it, and starts none where none runs. Two cases it does not reach: a watcher running
directly in a terminal, and a checkout updated without `install.sh`. Restart those yourself. Until then their readings
are not used: the latest-reading file names the code that wrote it, and `--max-age` and `--open` skip one from other code.

`--open` is the view as a click wants it: the panel shows at once, from the view's latest reading
(`~/.cache/fleet-views/<view>.latest.json`, which every collection writes, so the `--status` watcher keeps it a few
minutes old at most), marked as refreshing; the fresh reading replaces it when it lands, and it keeps watching until
you close the panel (or press `q`), which ends the terminal too. It raises no notices: the `--status` watcher does.
The click used to run the bare snapshot, which showed nothing until it had read every host itself (3-20 s, up to a
minute for a slow host) and then exited, and BeagleTerm drops a panel when the terminal that posted it exits.

Stopping the watcher (`q`, Ctrl-C, SIGTERM) clears the item. Where `beaglectl` has no `status set` yet (an older
BeagleTerm: its `status` verb is the terminal's cwd/git status), the view says so once and pins the line above the
terminal instead, as `--pin` does. `--status` and `--pin` together is refused.

### ai-usage's readings over time

Every ai-usage collection records each account's windows in `~/.local/state/fleet-views/ai-usage-samples.jsonl`
(one JSON reading per line: time, account id, window, percent used, reset time). The rates and the time to empty come
from it ([docs/pace.md](docs/pace.md) says how, and how far off they are), so a restarted watcher keeps its rate and an
opened view shares the watcher's readings. It is bounded: 30 days, thinned
to one reading per account, window and hour after 48 hours, and never more than 60,000 lines (about 3 MB for a month
of 10 accounts read every 5 minutes), beside the last reading of each account and window, which is always kept. It holds no tokens or emails, only account ids.
The names of the accounts are in `ai-usage-names.json` beside it, so an account signed out of everywhere is still
listed by name, with its last reading, and keeps its place in your `claudeOrder` (at most 100 names, and the ones in `claudeAccounts` are never the ones dropped).

Every 15 minutes the Claude estimate is recorded too, in `ai-usage-estimates.jsonl` beside it, and what was read 1, 3
and 6 hours later is filled in. `ai-usage score` (`--json`) prints how far off the estimates were, overall and in the
first 3 hours after a switch to another account. Bounded: 30 days, at most 3,000 rows.

## In your shell prompt

`fleet-queue --prompt [dir]` prints the queue of the project `dir` (default: the current directory) belongs to, in a
few characters, and nothing when the project has no queued or running work:

```
q:2▶ 1⏳ 1⚠      2 running, 1 waiting, 1 stalled
q:?             the cache is stale (over 3 minutes old); it had work for this project
```

The project is read from `.git` without running git: origin's repository name (`beagle-term`), the checkout's
directory name (`myapp-private`) and, in a worktree, the main checkout's. A task counts when its repository or
its agent's project is one of them. It never asks BeagleTerm and never waits on the network: every fleet-queue run
(any mode) writes `~/.cache/fleet-views/queue.json` after a good read of `fleet top`, and `--prompt` reads that. When
the cache is over a minute old, `--prompt` also starts one detached `fleet-queue --refresh-cache` in the background;
`~/.cache/fleet-views/queue.refresh.lock` keeps that to once a minute however many prompts are drawn
(`FLEET_QUEUE_PROMPT_REFRESH=0` turns it off). A stale cache never shows its numbers as current.

It costs one node start, ~30 ms with the compile cache the installed wrapper turns on (`NODE_COMPILE_CACHE`; without
it node loads its TypeScript stripper and takes ~70 ms). The shell hooks run it only when something changed:

- `shell/fleet-queue-prompt.bash`: a `PROMPT_COMMAND` hook that reruns it when `$PWD` changed, the cache file's
  mtime changed, or 30 s passed (`FLEET_QUEUE_PROMPT_EVERY`), and puts `$FLEET_QUEUE_PROMPT` dimmed in front of `PS1`
  (`FLEET_QUEUE_PROMPT_PS1=0` leaves PS1 alone for you to place it);
- `shell/fleet-queue-prompt.ps1`: the same for pwsh, wrapping your existing `prompt` function (the segment is also in
  `$global:FleetQueuePrompt`).

They are opt-in. To turn them on for new shells on this host:

```
./install.sh --prompt          # a fenced line in ~/.bashrc and the pwsh profile sourcing the snippets
./install.sh --remove-prompt   # take it out again (a .beagle-term-utils.bak of each file is kept)
```

or source the snippet yourself, after whatever else sets your prompt.

## The ai-usage panel

`ai-usage --open` (the status item's click) answers which account to use now, and what is about to run out or go to
waste, in that order:

- **Use now**: the Claude account `ai-usage pace` picks, how much it has used, when it refills (in your local time),
  how much of it will go unused at its refill at the current rate, why it is the pick and which comes after it, the
  account this host is on now, and how long all Claude accounts last together, against the next refill. With `claude-switch` on PATH, a **Switch to …** button.
- **Heads up**: accounts that run out before they refill, empty ones, the allowance going unused at the current rate
  and when it refills, and the one-time holiday resets still unused, with their deadline (`account-notes.json`).
- **Used**, the chart: all Claude accounts together (with two or more), then every window of every account as a bar on one 0-100% scale,
  Claude's first and the pick on top. The pace tick is on the row for all Claude accounts and on Codex's: Claude accounts
  are used one at a time, so one account's own line says nothing. Names, bars and percentages only.
- **Details**, the table: the same accounts in words. State and pace, when it runs out (an estimate, as a range, and
  only for the Claude account in use; the others say `not in use`), when
  it refills, what will go unused, where it is signed in (a count; the list behind it) and **Switch**. In a narrow
  panel it is a block per account; pay-as-you-go accounts share one row, each with its balance.
- **Hosts and providers**, folded at the bottom: every host with its ↻, hosts asleep by design, the accounts that
  could not be read and why, and the filters.

Colour is state only: green fine, blue going unused, amber over pace, red empty or about to be. The page uses
BeagleTerm's own colour tokens in dark and light, and nothing overflows from a phone to a wide window.

**Switch** opens `claude-switch <account>` (dev-setup's, not part of this repo) in a terminal beside the panel: it
signs every Linux machine that has Claude in to that account, waiting for your Authorize on each sign-in page in your browser, so it needs a
terminal of its own, not a button's spinner. The panel shows the button only where `claude-switch` is on PATH and
passes the account as ai-usage labels it; it never signs in or touches a token itself.

## Filtering the panel

The panel filters itself, with no round trip to the command: fleet-queue has only stalled / waiting / running, a
machine and a tool; ai-usage has a tool and a host (in its folded Hosts and providers section). Click a section's heading to fold it. A
refresh keeps the filters and folds: BeagleTerm reloads a frame only when its `html` changes, and each refresh sends
the same page with new contents, so the page's own state stays (the frame's sandbox gives it no localStorage to keep
it in, and needs none). Reloading the BeagleTerm window starts the page afresh.

## Buttons

While a view is watched, its panel's buttons act (a snapshot's or a stopped panel's hide, since nobody is listening):

- **↻ Refresh**, on both: refresh now, as `r` does in the terminal;
- fleet-queue **Go to terminal**: bring the agent's terminal forward (`beaglectl desktop focus`);
- fleet-queue **Cancel…**: asks in the panel first ("Cancel web-gate on runner3? It is waiting; cancelling ends the
  run.") and does nothing unless you confirm. It ends the task through `beaglectl fleet cancel`, the program inside a
  run before its booking. BeagleTerm refuses a terminal another agent's allocation; since you confirmed it in the
  window, a refused cancel of a tman run falls back to `tman kill <run> --reason "cancelled from fleet-queue by the
  user"` on its machine;
- ai-usage **↻** beside each host: read that host again now;
- ai-usage **Switch**: `claude-switch <account>`, see above.

The command hears the presses with `beaglectl surface wait` naming no surface: waiting on a surface by its id makes
BeagleTerm file it as a question for the user, which a live panel is not. Closing the panel stops the posts; `p` in
the terminal shows it again.

## Alerts

Watching inside BeagleTerm, the views raise BeagleTerm notices, so you do not have to watch the panel. They go to the
Inbox (and the phone), filed under this host:

- `fleet-queue`: a task stalled for 10 minutes (`--alert <minutes>`);
- `ai-usage`: an account over 90% used in its tightest window (`--alert <percent>`; a paced Claude or Codex account
  whose week reads is left to the pace alert until it is empty), again when it is empty, and "down to N% used" once it
  resets; and a paced account over pace and projected empty an hour or more early ("Claude alice: ~3-6h to
  empty"); and a signed-in account that could not be read for over half an hour ("Claude alice: usage unknown, it may
  be nearly empty"), withdrawn when it is read again. A script reads `leftPct` in `--json`: it is there only while the
  reading is under half an hour old, where `windows` may hold the last known numbers.

One notice per condition, never one per refresh: it is raised once, raised again only when it changes (low → used
up), and withdrawn (or, for ai-usage, replaced by the reset) when it clears. A refresh that could not read the data
(fleet top failing, a host not reached) leaves what is up alone. What is up is remembered in
`~/.local/state/fleet-views/alerts-<view>-<terminal>.json`, so a restarted watcher in the same terminal does not
raise it all again. `--no-alerts` turns them off.

## How ai-usage reads accounts

`collect.ts` pipes `probe.ts` over ssh to `node --input-type=module-typescript -` on every host, and runs it once on
this host too. The probe reads that host's sign-ins:

- the WSL home, and the Windows profiles under `/mnt/c/Users` (`~/.claude`, `~/.codex`, the agy token);
- CLIProxyAPI's ChatGPT logins;
- opencode's `auth.json`.

It asks each vendor's own usage endpoint, the same ones the CLIs use. Tokens stay on their host.
The probe prints only account ids, emails, plans and percentages. It never refreshes a token: refresh tokens rotate, so
a refresh here would sign out the CLI that owns the login. An expired token shows as "no new reading until <tool> next
refreshes it".

Only a file that is not there means "no sign-in". One that is there and cannot be read (no permission, half-written
JSON) is listed with the hosts not read, by its place (`box1 win`), path and error, never its content.

Equal account ids are one account. The best read of it is kept (no error, the most windows), along with any readable
name another host had for it. "Left" is the tightest window: the one with the least left, then the soonest reset.

## Developing

Node ≥ 26 runs the `.ts` files directly (type stripping), so there is no build step. The code is held to:

- `tsc --noEmit` with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and `erasableSyntaxOnly` (only
  syntax Node can strip);
- typescript-eslint `strictTypeChecked` and `stylisticTypeChecked`, with no warnings allowed;
- `node --test` over `src/**/*.test.ts`.

```
npm ci
npm run check        # typecheck + lint + test
```

CI runs the same on every push and pull request (`.github/workflows/ci.yml`), plus `tools/lint/check-private-names.sh`,
which fails on any name on its hashed list (machine names, private addresses, personal mailboxes): this repository is
public, so examples use neutral names (`hub`, `box1`, `runner3`, `alice@example.com`).

Layout: `src/lib` holds what both views share: the run loop and flags, `beaglectl` calls (`status.ts` for the status
bar), HTML escaping and the page shell, JSON narrowing, and time formatting. Each view has `model.ts` (pure: input JSON
to a model, unit-tested), `render.ts` (text and HTML) and `main.ts`. fleet-queue's `main.ts` only dispatches: `--prompt`
loads `prompt.ts`, `cache.ts` and `project.ts` (node built-ins only), everything else `cli.ts`. `shell/` holds the
prompt hooks; `src/fleet-queue/shell.test.ts` runs them in bash and pwsh.

## journal

`journal` keeps a running record per repository in `~/journal/<repo>/` (`$SESSION_JOURNAL_DIR` moves it): an
append-only `entries.jsonl`, rendered after every write to `journal.md` and a self-contained `journal.html` (pick with
`--format md|html|both`). A turn is one user message, the agent's summary of what came of it, and progress updates
in between; each has a status (`working`, `done`, `needs-you`, `blocked`, `dropped`). Every worktree of a repository
writes to the same journal.

```
journal add --message - <<<"$msg"      open a turn (the hook does this for every prompt when it is on)
journal update "PR opened" --link URL  a progress note on the newest turn of this session
journal summary "..." --status done    what came of it
journal list | path | render
journal hook                           UserPromptSubmit hook: records each message verbatim, never blocks a prompt
journal view [--watch] [--pin|--status] the panel
```

An agent skill or your own hook can tell agents when and how to write it.


## License

MIT, see [LICENSE](LICENSE).
