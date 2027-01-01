#!/usr/bin/env bash
# install.sh — install the beagle-term-utils commands on this host: `ai-usage`, `fleet-queue` and `journal`.
#
# Each command is a small wrapper in ~/.local/bin that runs the TypeScript in this checkout with node (>= 26 runs .ts
# itself; there is no build step), so updating the checkout updates the commands. A running ai-usage --status watcher
# keeps the code it was started with, so this restarts it (ai-usage service restart). See README.md.
#
#   ./install.sh                     install or update the commands
#   ./install.sh --machines <path>   the same, and point the config at your machines list (writes config.json once;
#                                    an existing config is left alone unless you pass --force, which sets the machines
#                                    list and the part-time hosts in it and keeps every other setting)
#   --part-time "<host> ..."         with --machines: hosts that are off by design part of the time (ai-usage says
#                                    "asleep" for them, not an error)
#   --claude-accounts "<name> ..."   the Claude accounts ai-usage always lists, by name or the start of one ("alice@");
#                                    sets only that in the config, also without --machines. Not given: they stay
#   --claude-caps "<name>=<pct> ..." how much of an account's week agents may use, by name or the start of one ("alice@=85");
#                                    sets only that in the config, as --claude-accounts does
#   ./install.sh --remove            remove the commands
#   ./install.sh --prompt            opt in: show the current project's fleet queue in your bash and pwsh prompts
#                                    ("q:2▶ 1⏳"; shell/). Adds one fenced line to ~/.bashrc and to the pwsh profile
#                                    (if pwsh is here) that sources the snippet from this checkout
#   ./install.sh --remove-prompt     take those lines out again
#
# BIN (default ~/.local/bin) chooses where the wrappers go.
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN="${BIN:-$HOME/.local/bin}"
CMDS=(fleet-queue ai-usage journal)
# What BeagleTerm's Settings > Add-ons > Browse programs offers (its docs/features/addons.md). Offered only: nothing starts
# until you choose it there.
OFFERS="${BEAGLE_PLUGINS_DIR:-$HOME/.beagleterm/plugins}/addon-offers"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/beagle-term-utils"

BEGIN_MARK='# BEGIN beagle-term-utils fleet-queue-prompt'
END_MARK='# END beagle-term-utils fleet-queue-prompt'
BASHRC="$HOME/.bashrc"
PWSH_PROFILE="${XDG_CONFIG_HOME:-$HOME/.config}/powershell/Microsoft.PowerShell_profile.ps1"

# Remove this script's fenced block from a file, keeping a .bak of the file as it was.
strip_block() {
  local f=$1
  grep -qF "$BEGIN_MARK" "$f" 2>/dev/null || return 0
  cp -p "$f" "$f.beagle-term-utils.bak" || return 1
  sed -i "/^$BEGIN_MARK\$/,/^$END_MARK\$/d" "$f"
}

# Put the block at the end of a file (after whatever sets PS1 / prompt), replacing an older copy.
add_block() {
  local f=$1 line=$2
  mkdir -p "$(dirname "$f")" && touch "$f" || return 1
  strip_block "$f" || return 1
  printf '%s\n%s\n%s\n' "$BEGIN_MARK" "$line" "$END_MARK" >> "$f"
}

prompt_install() {
  local sh="$DIR/shell"
  [ -f "$sh/fleet-queue-prompt.bash" ] && [ -f "$sh/fleet-queue-prompt.ps1" ] || { echo "✗ missing $sh/fleet-queue-prompt.*" >&2; return 1; }
  command -v fleet-queue >/dev/null 2>&1 || [ -x "$BIN/fleet-queue" ] \
    || echo "! fleet-queue is not installed yet: run ./install.sh too (the hook shows nothing until then)" >&2
  add_block "$BASHRC" "[ -r $(printf %q "$sh/fleet-queue-prompt.bash") ] && . $(printf %q "$sh/fleet-queue-prompt.bash")" || return 1
  echo "✓ $BASHRC sources fleet-queue-prompt.bash (new shells)"
  if command -v pwsh >/dev/null 2>&1; then
    local ps1="$sh/fleet-queue-prompt.ps1"
    add_block "$PWSH_PROFILE" "if (Test-Path -LiteralPath '${ps1//\'/\'\'}') { . '${ps1//\'/\'\'}' }" || return 1
    echo "✓ $PWSH_PROFILE dot-sources fleet-queue-prompt.ps1 (new pwsh sessions)"
  else
    echo "· no pwsh here: bash only"
  fi
}

prompt_remove() {
  strip_block "$BASHRC" && strip_block "$PWSH_PROFILE" || return 1
  echo "✓ the fleet-queue prompt hook is out of $BASHRC and $PWSH_PROFILE"
}

# set_config <key> <value> ...: puts those settings in config.json (`machines` a path, the others lists of words; an
# empty list takes the setting out) and keeps every other one (claudeOrder). A file that is not a JSON object is the user's to fix, not to replace.
set_config() {
  node -e 'const fs = require("fs"); const [cfg, ...set] = process.argv.slice(1);
    let old = {};
    if (fs.existsSync(cfg)) {
      try { old = JSON.parse(fs.readFileSync(cfg, "utf8")); } catch { old = undefined; }
      if (typeof old !== "object" || old === null || Array.isArray(old)) { console.error(`✗ ${cfg} is not a JSON object; fix it or remove it`); process.exit(1); }
    }
    const next = { ...old };
    for (let i = 0; i < set.length; i += 2) {
      const [key, value] = [set[i], set[i + 1]];
      const words = value.split(/\s+/).filter(Boolean);
      if (key === "machines") next[key] = value;
      else if (key === "claudeCaps" && words.length) next[key] = Object.fromEntries(words.map((w) => [w.slice(0, w.lastIndexOf("=")), Number(w.slice(w.lastIndexOf("=") + 1))]));
      else if (words.length) next[key] = words;
      else delete next[key];
    }
    const tmp = `${cfg}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
    fs.renameSync(tmp, cfg);' "$CONFIG_DIR/config.json" "$@"
}

machines="" force=0 part_time=""; unset claude_accounts claude_caps
while [ $# -gt 0 ]; do
  case "$1" in
    --remove) for c in "${CMDS[@]}"; do rm -f "$BIN/$c" "$OFFERS/$c.json"; done; echo "✓ removed ${CMDS[*]} from $BIN"; exit 0 ;;
    --prompt) prompt_install; exit $? ;;
    --remove-prompt) prompt_remove; exit $? ;;
    --machines) [ $# -ge 2 ] || { echo "--machines needs a path" >&2; exit 2; }; machines=$2; shift ;;
    --part-time) [ $# -ge 2 ] || { echo "--part-time needs a list of hosts" >&2; exit 2; }; part_time=$2; shift ;;
    --claude-accounts) [ $# -ge 2 ] || { echo "--claude-accounts needs a list of names" >&2; exit 2; }; claude_accounts=$2; shift ;;
    --claude-caps) [ $# -ge 2 ] || { echo "--claude-caps needs a list of <name>=<percent>" >&2; exit 2; }; claude_caps=$2; shift
      for c in $claude_caps; do [[ $c =~ ^[^=]+=([1-9][0-9]?|100)$ ]] || { echo "--claude-caps: '$c' is not <name>=<1-100>" >&2; exit 2; }; done ;;
    --force) force=1 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
  shift
done

major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$major" -ge 26 ] || { echo "✗ node $(node --version 2>/dev/null || echo none) here; these commands need node >= 26" >&2; exit 1; }

if [ -n "$machines" ]; then
  cfg="$CONFIG_DIR/config.json"
  if [ -e "$cfg" ] && [ "$force" != 1 ]; then
    echo "· $cfg exists; left alone (--force sets the machines list in it)"
  else
    mkdir -p "$CONFIG_DIR" || exit 1
    set_config machines "$machines" partTime "$part_time" || exit 1
    echo "✓ $cfg: machines list $machines"
  fi
fi

if [ -n "${claude_accounts+given}" ]; then
  mkdir -p "$CONFIG_DIR" || exit 1
  set_config claudeAccounts "$claude_accounts" || exit 1
  echo "✓ $CONFIG_DIR/config.json: always lists ${claude_accounts:-no account by name}"
fi

if [ -n "${claude_caps+given}" ]; then
  mkdir -p "$CONFIG_DIR" || exit 1
  set_config claudeCaps "$claude_caps" || exit 1
  echo "✓ $CONFIG_DIR/config.json: caps for agents: ${claude_caps:-none}"
fi

mkdir -p "$BIN"
for c in "${CMDS[@]}"; do
  src="$DIR/src/$c/main.ts"
  [ -f "$src" ] || { echo "✗ missing $src" >&2; exit 1; }
  tmp=$(mktemp "$BIN/.$c.XXXXXX")
  # NODE_COMPILE_CACHE: node keeps the type-stripped modules and skips its TypeScript stripper, which halves the
  # start (~70 → ~32 ms), which is what `fleet-queue --prompt` costs a shell prompt.
  printf '#!/usr/bin/env bash\n# beagle-term-utils install.sh: %s from %s\nexport NODE_COMPILE_CACHE="${NODE_COMPILE_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/fleet-views/node-compile-cache}"\nexec node %q "$@"\n' "$c" "$DIR" "$src" > "$tmp"
  chmod 0755 "$tmp" && mv -f "$tmp" "$BIN/$c"
  "$BIN/$c" --help >/dev/null || { echo "✗ $c does not start" >&2; exit 1; }
done
echo "✓ installed ${CMDS[*]} in $BIN (run one in a BeagleTerm terminal; --watch keeps its panel live)"

# The commands that keep a status-bar item up to date.
offer() {
  local tmp
  mkdir -p "$OFFERS" && tmp=$(mktemp "$OFFERS/.$1.XXXXXX") || return 1
  node -e 'const [f, name, command, about] = process.argv.slice(1);
    require("fs").writeFileSync(f, JSON.stringify({ name, command, args: ["--status"], about }, null, 2) + "\n")' "$tmp" "$1" "$BIN/$1" "$2" \
    && chmod 0644 "$tmp" && mv -f "$tmp" "$OFFERS/$1.json"
}
if offer ai-usage "What is left on each AI account you are signed in to, kept up to date on the status bar" \
  && offer fleet-queue "What your machines are building and testing, and what waits, on the status bar"; then
  echo "✓ BeagleTerm offers ai-usage and fleet-queue in Settings > Add-ons (off until you add them)"
else
  echo "! could not write the add-on offers in $OFFERS; the commands work without them" >&2
fi

# A running watcher is still on the code from before; where none runs, this starts none.
AI_USAGE_BIN="${AI_USAGE_BIN:-$BIN/ai-usage}" "$BIN/ai-usage" service restart \
  || echo "! a running ai-usage --status watcher may still be on the earlier code; try: ai-usage service restart" >&2
exit 0
