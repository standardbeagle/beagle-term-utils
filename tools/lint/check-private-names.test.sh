#!/usr/bin/env bash
# check-private-names.test.sh: the lint finds what it must and passes what it may, against a list of made-up names
# (the real list is hashed and is not exercised here, so this file names nothing private).
set -u
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
fail=0
list="$tmp/list.txt"
{ grep '^regex:' "$DIR/private-names.txt"; bash "$DIR/check-private-names.sh" --hash secrethost; bash "$DIR/check-private-names.sh" --hash jdoe; } > "$list"

expect() {  # expect <found|clean> <text>
  printf '%s\n' "$2" > "$tmp/sample.txt"
  if PRIVATE_NAMES_FILE="$list" bash "$DIR/check-private-names.sh" "$tmp/sample.txt" >/dev/null 2>&1; then got=clean; else got=found; fi
  if [ "$got" != "$1" ]; then echo "✗ expected $1, got $got: $2"; fail=1; fi
}

expect found "ssh SecretHost"
expect found "ssh me@secrethost.example.org:22"
expect found "runner secrethost-wsl"
expect found "mail jdoe@example.com"
# Split so this file does not match its own patterns.
expect found "ip 100.$((100 + 1)).102.103"
expect found "magic box.tailabc-def.ts"".net"
expect found "path /ho""me/jdoe2/work"
expect found 'path C:\Us''ers\jdoe2\x'
expect clean "ssh secrethost2 runner3 hub box1"
expect clean "ip 100.64.0.7 and 10.0.0.1"
expect clean "path /home/me/work and /home/…/x and C:\\Users\\you\\x"
[ "$fail" = 0 ] && echo "check-private-names.test: ok"
exit "$fail"
