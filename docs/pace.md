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
Anything in between is **on** pace. The projection uses the recent rate from the last 6 h of readings (burn.ts) when
there is one, and the week's average otherwise.

Why 5/7 for Claude: a Claude account that keeps to its line runs dry two days before its reset. With several accounts
whose weeks start on different days, one of the others is always mid-week with room. Codex is the overflow, so it is paced
to last the whole week.

The arithmetic for the fleet: n Claude accounts give n × 100% a week, or n × 0.60% an hour, used continuously. At 5/7
pacing each account may burn 0.83% an hour while it is the one in use. A single account burning 3.4% an hour is about four
times its pace. It is also nearly twice what three accounts can sustain together.

## The signal

`ai-usage pace` picks the Claude account a new session should use. It takes the account that **resets soonest and still
has room under its pace line**, skipping any that are over, used up, or blocked by their 5 h window. It exits 0 when such
an account exists and 1 when none does. That exit 1 is "the fleet is over pace". `--json` gives the full report (with each account's `windows`, the short limits too), and
`--launch` prints the `CLAUDE_CONFIG_DIR` that starts that account on this host. Each per-account config dir under
`~/.claude-accounts/<name>` is read as its own sign-in, so the launcher can find it.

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

Every surface says the same thing in the same words (`src/ai-usage/words.ts`): how much of the window is **used**, how
much its pace line **expects by now**, the state (`under pace`, `on pace`, `over pace`, `empty`), and when it **runs
empty** at its rate if that is before its reset:

```
✻ alice ▰▰▰┃▰▰▱ 86% used · ~4h to empty                          status item
over pace · 86% used, 44% expected by now · 3.3%/h now          tooltip status line
~4h to empty, est. Mon 20:15Z · resets in ~5d                    tooltip detail line
✻ Claude bob (use next) · on pace · 96% used (4% left) · …      the account `ai-usage pace` picks
```

The bar fills with what is used; the `┃` tick is the pace line. Filled cells past the tick are over pace. The time to
empty is a projection from a rate, so it is approximate (`~`) and its clock is rounded to the quarter hour; a reset time
is exact. The picked account says how much is left when that is under 15%, so a near-full account to move to does not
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
