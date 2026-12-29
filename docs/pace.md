# Pacing AI accounts

The goal is a strong model available around the clock without ever finding every account used up at once. The rules are
in `src/ai-usage/pace.ts`. `ai-usage pace` and the over-pace alert both read them; nothing else decides pace.

## The budget

A weekly window resets at R, so its week began at R - 168 h. Each paced tool gets a share of that week to spread its
quota over:

| tool | share | lasts | target rate |
| --- | --- | --- | --- |
| Claude (Max) | 5/7 | 120 h | 100 / 120 = 0.83% of the account an hour |
| Codex (ChatGPT) | 7/7 | 168 h | 100 / 168 = 0.60% an hour |

The **deadline** is the week's start plus that share: the 5/7 point for Claude, the reset for Codex. The **pace line** at
time t is the share of the quota allowed by then, `100 * (t - start) / (deadline - start)`, capped at 100. After the
deadline the line is 100: whatever is left may all be used before the reset. That is use it or lose it.

An account is **over** pace when it is more than 5 points above its line, or above its line and projected to run dry
before its deadline. It is **under** when it is more than 5 points below its line with no early run-dry projected.
Anything in between is **on** pace. For Codex the projection uses the recent rate from the last 6 h of readings (burn.ts)
when there is one, and the week's average otherwise. For Claude it comes from the forecast below.

Why 5/7 for Claude: a Claude account that keeps to its line runs dry two days before its reset. With several accounts
whose weeks start on different days, one of the others is always mid-week with room. Codex is the overflow, so it is paced
to last the whole week.

The arithmetic for the fleet: n Claude accounts give n × 100% a week, or n × 0.60% an hour, used continuously. At 5/7
pacing each account may burn 0.83% an hour while it is the one in use. A single account burning 3.4% an hour is about four
times its pace. It is also nearly twice what three accounts can sustain together.

## How long the Claude accounts last

People use Claude accounts **one at a time**: one is worked hard until it is nearly empty, then they sign in to the next.
A line through one account's own readings is wrong for that. The account just switched to seems to last for days, the one
just left seems to run out, and the ones waiting get a time that means nothing. The work goes on across a switch, so
`src/ai-usage/forecast.ts` forecasts the accounts together:

- **The rate** is the use of all Claude accounts added up. For the next 6 h it is the mean of the last hour's and the last
  6 hours' rate. After that it is the last day's average, because a burst does not go on for days.
- **In use** is the account whose week rose last. A switch therefore shows with the first point used on the new account,
  and that account gets the rate the work already had.
- **The order** after it is yours (`claudeOrder` in the config file), else the soonest reset first among those with room.
  A nearly empty account (90 % used or more) takes the work only when no other can, and is never named as next: then
  the next is the first that will be worth it, `then bob once it resets Tue 00:00`.
- **The range** is the same forecast at 1.5 times the rate and at the rate divided by 1.5. Where the slower rate lasts to
  the refill, only the early end is said (`~3h+ to empty`).
- **A full 5 h limit** keeps an account out until it frees: the work goes to another one, or waits.

Only the account in use gets a time to empty. The others say `not in use`. One line says how long all of them last
together, against the next refill. With less than 15 minutes between readings, or none in the last day, there is no
forecast, and each account is said against its own pace line.

### How good the estimates are

Measured by replaying 35 hours of real readings of four accounts. At every reading the forecast was made from what was
known then, and compared with what was read later. "Before" is the line through each account's own last 6 h. The error is
in percentage points of an account, averaged over the accounts that were moving
(a reading comes about every five minutes):

| ahead | before | now | readings |
| --- | --- | --- | --- |
| 1 h | 2.2 | 1.8 | 555 |
| 3 h | 6.2 | 4.6 | 539 |
| 6 h | 12.6 | 9.5 | 458 |

Time to empty, for the two accounts worked until they were (nearly) empty: 1.8 h off before and 1.7 h now for the first
(177 readings), 9.5 h before and 6.1 h now for the second (307 readings; the median went from 1.0 h to 0.9 h). The true
time was inside the range in 72% and 65% of the readings.

What two days cannot show, and what is therefore not modelled or not proven:

- **Time of day.** The recording has two nights, and they differ. Nothing is assumed about nights or weekends.
- **Switches.** There are two in it, and only one could be scored: to an account with 3% left, after which the work
  slowed down. Just after that switch the forecast was worse than before 1 h and 3 h ahead (1.8 and 2.2 points against
  0.5 and 1.3) and better 6 h ahead (2.4 against 6.4).
- **All of them empty at once.** It did not happen, so that estimate has not been checked against an event.
- **Different allowances.** One account's percentage rose twice as fast as another's, but Codex use rose at the same time,
  so it was probably more work. All accounts count alike.
- **Early refills.** Two accounts were refilled ahead of time. No forecast can know that; the replay leaves them out.

The settings were tuned on that same recording, so its numbers flatter them. A running ai-usage therefore keeps score on
use it has not seen: every 15 minutes it records its estimate and the old one, and later what happened. `ai-usage score`
prints both errors, and the first 3 hours after a switch on their own, because that is where the one case above was
worse. It counts an account when it moved, or when either estimate said it would, by a point or more, so its numbers are
close to but not the same as the table's. Accounts used at the same time read as switching back and forth. A change to
the forecast raises `FORECAST_RULE`, and the score starts again.

The table's numbers come from a one-off script. `src/ai-usage/forecast.test.ts` repeats the comparison in a simpler form: it
replays an anonymous copy of the recording every 15 minutes, counts idle accounts too, and fails if the forecast is no
longer clearly closer than the line per account. It does not check the time to empty.

## The signal

`ai-usage pace` picks the Claude account a new session should use. It takes the account that **resets soonest and still
has room under its pace line**, skipping any that are over, used up, or blocked by their 5 h window. It exits 0 when such
an account exists and 1 when none does. That exit 1 is "the fleet is over pace". `--json` gives the full report (with each account's `windows`, the short limits too), and
`--launch` prints the `CLAUDE_CONFIG_DIR` that starts that account on this host. Each per-account config dir under
`~/.claude-accounts/<name>` is read as its own sign-in, so the launcher can find it.

With `claudeOrder` set, it takes the first of those in your order instead of the soonest reset. It passes over a nearly
empty account (90 % used or more) when another open one has at least 20 points more left. When that leaves
only accounts over their pace, it takes the roomier one and says so.

## Agents

`ai-usage pace --agent --launch` picks the account a new agent starts on (`src/ai-usage/agent-pick.ts`). Agents work on one
account at a time: the one that resets soonest with more than 10 points left, then the next. The pace line and
`claudeOrder` do not hold them, because the aim is to use every account up before it resets. When every account is down
to its last 10 points, those are used too.

`claudeCaps` (config) says how much of an account's week agents may use. For them, and for the forecast, the account is
empty at its cap. The views show both: `87% used, agents stop at 85%`. There is no fallback: with no account left it
exits 1 and says why on stderr, account by account, and the caller waits or sends the work elsewhere.

An idle account's access token runs out within hours, and only a session refreshes it. While the sign-in itself stands,
an agent may start there on the last reading (after a reset, on an unused week). A capped account needs a reading of
now, because the person may have used it from somewhere else. A sign-in that has ended is never started on; `ai-usage
--json` has the end of each sign-in in `loginEnds`.

An agent gets its account's own folder (`~/.claude-accounts/<name>`) before the default `~/.claude`, whose sign-in can be
changed under a running session.

## Accounts without a live reading

An account whose access token has expired, or whose read failed, shows what was last read of it with the reason:
`97% used, last read Wed 15:18 (~6h ago), access token expired · resets Fri 06:00 (in ~1d)`. The accounts named in
`claudeAccounts` (config) are listed in every view even when nothing was ever read of them (`never read, not signed
in`). An earlier reading is never taken for one of now: such an account is not picked, its alert neither goes up nor
comes down (one that is signed in and unread for over half an hour raises a notice that its usage is unknown), the estimate for all accounts together says how many it counts by their last reading, and one that has
reset since it was last read is left out of the used figure. `models/last-reading.kdl` is that rule as a state model;
`models/unprotected/last-reading.kdl` is the old one, where a failed read hid the stored number, and it must fail.

An account seen before also stays listed when no host is signed in to it, in every view and in `--json` (`away` on the
account): what was last read, when, and when it resets, `98% used, last read Tue 15:47 (~8h ago), not signed in · resets Thu
02:00 (in ~1d)`. After that reset it says `should have reset ...; not read since`, never 0 %. While a host cannot be
read it says `not found on the hosts read` instead. It is never picked or alerted about. `src/ai-usage/away.ts` decides
which these are: Claude and Codex accounts with their own id, and agy accounts with an address; an id made from a
token changes with every sign-in, so those are not remembered.

The alert works the same way, one notice per account per episode. It goes up when an account is projected to run dry an
hour or more before its deadline, which is hours ahead of the low alert's 10%. The notice stays unchanged while the
account remains over its line. It is replaced by "back on pace" once the account is under its line again, and withdrawn
when the account is used up, because the low alert takes over from there. `models/pace-alert.kdl` is that lifecycle as a
state model. `models/unprotected/` is the same model without the hold, and it must fail.

One account has one voice. While a paced account's week reads and it is not empty, the low alert stays quiet however
full it is (96% used and on pace near its reset is not an alarm), and the pace alert speaks. The low alert speaks for
"empty", and for a window it can judge when the week does not read. `models/low-alert.kdl` is that rule;
`models/unprotected/low-alert.kdl` is the old one, where a near-full window raised a second notice beside the pace
notice, and it must fail.

## Reading it

Every surface says the same thing in the same words (`src/ai-usage/words.ts`): how much of the window is **used**, the
state, and when it **runs empty** if that is before its reset. A Claude account is `in use`, `not in use` or `empty`, and
what its budget **expects by now** is said once, for all Claude accounts together. A Codex account is `under pace`,
`on pace`, `over pace` or `empty` against its own line:

```
✻ alice ▰▰▰▰▰▱ 86% used · ~3-6h to empty                         status item
in use · 86% used · 3.3%/h now                                  tooltip status line
~3-6h to empty, then carol · resets in ~5d                       tooltip detail line
✻ Claude bob (use next) · 96% used (4% left) · resets in ~8h    the account `ai-usage pace` picks
✻ Claude dana · not in use · 40% used · resets in ~3d           one that waits
◎ Codex dev · under pace · 15% used · resets in ~5d             Codex, against its own line
3 Claude accounts together: 94% used, 69% expected by now · all empty in ~4h+, next refill in ~8h
```

The bar fills with what is used; the `┃` tick, where there is one, is the pace line. Filled cells past the tick are over
pace. The time to empty is an estimate, so it is a range (`~3-6h`), or `~4h+` when at a slower rate it lasts until the
reset, or approximate (`~`) with its clock rounded to the
quarter hour where it comes from one account's own rate; a reset time is exact. The picked account says how much is left when that is under 15%, so a near-full account to move to does not
read as calm.

## What moves work off Opus when over pace

When `ai-usage pace` exits 1, or a launcher sees no room on its host:

1. **Routine agent work moves first.** This covers backlog items, reviews, dependency bumps, test fixes and fleet chores.
   - Sonnet on the picked (or fallback) account uses less of the week than Opus for the same work.
   - Codex is next, while it is under its own pace.
   - agy's "Claude models" pool comes after that. It is a 5 h pool, so whatever is unused when it resets is lost.
   - The launcher's `CLAUDE_PACED_OVER=sonnet` does the first of these step by itself.
2. **The user's own sessions and hard problems keep Opus.** A session the user starts always starts. Pace decides which
   account it runs under, never whether it may run.
3. **Burn tracks the line again.** Once an account is back under its line, routine work may return to it.

## What would change this

- **Worktrack tuning.** The number of agents running at once, and how much routine work is queued, set the fleet's burn.
  Fewer parallel routine agents is the cheapest correction.
- **Subscription limits or pricing.** Weekly caps, the 5 h window or the price of a plan can change. A plan that adds
  usage can change too. Any of these moves the share, or the count of accounts needed. The shares are one table
  (`PACE_SHARE`).
- **New models.** A cheaper Opus tier, a Sonnet that does routine work as well, or new limits per model would change
  what counts as routine.
- **Terms.** Anthropic's consumer terms and usage policy govern how accounts may be used. Read them before relying on
  several subscriptions.
- **More or fewer accounts.** The choice adapts by itself: it reads whatever accounts are signed in.
