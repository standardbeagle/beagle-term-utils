# fleet-queue-prompt.ps1 — the fleet queue of the project you are in, in your PowerShell prompt: "q:2▶ 1⏳ PS /home/…> ".
# Opt-in: `./install.sh --prompt` adds a fenced line to your pwsh profile that dot-sources this file; or
# dot-source it yourself, after anything else that defines `prompt`.
#
# It wraps the `prompt` function you already have. `fleet-queue --prompt` (a node start, ~30 ms) runs only when the
# directory changed, the queue cache was rewritten, or $env:FLEET_QUEUE_PROMPT_EVERY seconds (default 30) have
# passed; every other prompt reuses the last segment. The segment is also in $global:FleetQueuePrompt; set
# $env:FLEET_QUEUE_PROMPT_PS1 = '0' before loading to leave the prompt alone and place it yourself.

$__fqCmd = if ($env:FLEET_QUEUE_CMD) { $env:FLEET_QUEUE_CMD } else { 'fleet-queue' }
if (-not (Get-Command $__fqCmd -CommandType Application -ErrorAction Ignore)) { return }

$global:FleetQueuePrompt = ''
$global:__fqState = @{ Cmd = $__fqCmd; Pwd = $null; MTime = $null; At = [datetime]::MinValue }
# Loaded twice (a profile reloaded), keep wrapping the original prompt, not our own wrapper.
if (-not (Get-Variable -Name __fqOrigPrompt -Scope Global -ErrorAction Ignore)) {
    $global:__fqOrigPrompt = $function:prompt
}

function global:Update-FleetQueuePrompt {
    $st = $global:__fqState
    $cacheHome = if ($env:XDG_CACHE_HOME) { $env:XDG_CACHE_HOME } else { Join-Path $HOME '.cache' }
    $cache = Join-Path $cacheHome 'fleet-views/queue.json'
    $mtime = if (Test-Path -LiteralPath $cache) { (Get-Item -LiteralPath $cache).LastWriteTimeUtc } else { $null }
    $every = if ($env:FLEET_QUEUE_PROMPT_EVERY) { [int]$env:FLEET_QUEUE_PROMPT_EVERY } else { 30 }
    $here = $PWD.ProviderPath
    $now = [datetime]::UtcNow
    if ($here -ne $st.Pwd -or $mtime -ne $st.MTime -or ($now - $st.At).TotalSeconds -ge $every) {
        $out = & $st.Cmd --prompt $here 2>$null
        $global:FleetQueuePrompt = if ($out) { "$out".Trim() } else { '' }
        $st.Pwd = $here; $st.MTime = $mtime; $st.At = $now
    }
}

function global:prompt {
    # The wrapped prompt runs first, so it still sees $? and $LASTEXITCODE of your last command.
    $inner = if ($global:__fqOrigPrompt) { & $global:__fqOrigPrompt } else { "PS $($PWD.ProviderPath)> " }
    $code = $global:LASTEXITCODE
    try { Update-FleetQueuePrompt } catch { $global:FleetQueuePrompt = '' }
    $global:LASTEXITCODE = $code
    if ($env:FLEET_QUEUE_PROMPT_PS1 -eq '0' -or -not $global:FleetQueuePrompt) { return $inner }
    "$([char]27)[2m$($global:FleetQueuePrompt)$([char]27)[0m $inner"
}
