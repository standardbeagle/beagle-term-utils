# fleet-queue-prompt.bash — the fleet queue of the project you are in, in your bash prompt: "q:2▶ 1⏳ ~/work/agnt$ ".
# Opt-in: `./install.sh --prompt` adds a fenced line to ~/.bashrc that sources this file; or source it
# yourself, after anything else that sets PS1.
#
# Each prompt costs nothing unless something changed: `fleet-queue --prompt` (a node start, ~30 ms) runs only when
# the directory changed, the queue cache was rewritten, or FLEET_QUEUE_PROMPT_EVERY seconds (default 30) have passed
# (so a cache that went stale stops showing its numbers, and a background refresh gets started). The segment is the
# variable FLEET_QUEUE_PROMPT; it is put in front of PS1 dimmed, unless FLEET_QUEUE_PROMPT_PS1=0, which leaves PS1
# alone for you to place ${FLEET_QUEUE_PROMPT} yourself.

case $- in *i*) ;; *) return 0 2>/dev/null || exit 0 ;; esac
command -v "${FLEET_QUEUE_CMD:-fleet-queue}" >/dev/null 2>&1 || return 0

FLEET_QUEUE_PROMPT=
__fq_prompt_pwd=
__fq_prompt_mtime=
__fq_prompt_at=0

__fq_prompt_update() {
  local status=$? cache now mtime
  cache="${XDG_CACHE_HOME:-$HOME/.cache}/fleet-views/queue.json"
  printf -v now '%(%s)T' -1
  mtime=$(stat -c %Y "$cache" 2>/dev/null)
  if [[ $PWD != "$__fq_prompt_pwd" || $mtime != "$__fq_prompt_mtime" ]] \
     || (( now - __fq_prompt_at >= ${FLEET_QUEUE_PROMPT_EVERY:-30} )); then
    FLEET_QUEUE_PROMPT=$("${FLEET_QUEUE_CMD:-fleet-queue}" --prompt 2>/dev/null)
    __fq_prompt_pwd=$PWD __fq_prompt_mtime=$mtime __fq_prompt_at=$now
  fi
  return $status
}

case ";${PROMPT_COMMAND[*]:-};" in
  *";__fq_prompt_update;"*) ;;
  *) PROMPT_COMMAND="__fq_prompt_update${PROMPT_COMMAND:+;$PROMPT_COMMAND}" ;;
esac
if [[ ${FLEET_QUEUE_PROMPT_PS1:-1} != 0 && $PS1 != *'$FLEET_QUEUE_PROMPT'* ]]; then
  PS1='${FLEET_QUEUE_PROMPT:+\[\e[2m\]$FLEET_QUEUE_PROMPT\[\e[0m\] }'"$PS1"
fi
