#!/usr/bin/env bash
# Runs infra/selfhosted/setup.sh against stand-ins for docker, tailscale, sudo and curl.
# No network, no credentials. Needs bash, git and python3.
set -euo pipefail

SOURCE=$(cd "$(dirname "$0")/../.." && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/setup-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
export STATE="$TMP/state" LOG="$TMP/calls.log"
REPO="$TMP/repo" BIN="$TMP/bin" OUT="$TMP/out.log" ENV_FILE="$TMP/repo/infra/drophunter.env"
mkdir -p "$REPO" "$BIN" "$STATE"
PASSED=0

fail() { printf 'FAIL: %s\n--- output\n%s\n--- calls\n%s\n' "$1" "$(cat "$OUT")" "$(cut -c1-200 "$LOG")" >&2; exit 1; }
pass() { PASSED=$((PASSED + 1)); printf 'ok - %s\n' "$1"; }

# A throwaway repository, so nothing is written into the real one.
(cd "$SOURCE" && tar -cf - --exclude=node_modules --exclude=.terraform --exclude='*.tfstate*' \
  --exclude=drophunter.env infra Dockerfile Dockerfile.web .gitignore .dockerignore) | tar -xf - -C "$REPO"
git -C "$REPO" init -q
git -C "$REPO" add -A
git -C "$REPO" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm test

# Each stand-in records its arguments. Its body is on stdin.
stub() {
  { printf '#!/usr/bin/env bash\nNAME=%s\n' "$1"; cat "$TMP/record" -; } >"$BIN/$1"
  chmod +x "$BIN/$1"
}
cat >"$TMP/record" <<'S'
printf '%s\n' "$NAME $*" >>"$LOG"
S
stub docker <<'S'
case "$*" in
  version*) [ ! -e "$STATE/no-docker" ] || [ -n "${AS_ROOT-}" ] || exit 1; echo 27.0.0 ;;
  "compose version"*) echo 2.30.0 ;;
  ps*) cat "$STATE/others" 2>/dev/null || true ;;
  port* | "image inspect"*) exit 1 ;;
  *" up "*) cp "$WEB_ENV_FILE" "$STATE/web.env" ;;
  *"check database") grep -q 'SENTINEL%20p%40ss%2Fw' <<<"$DATABASE_URL" && echo "Database: working" ||
    { echo "Database: it refused the password"; exit 1; } ;;
  *"check google") [ -e "$STATE/google" ] && echo "Google sign-in: turned on" || { echo "Google sign-in: turned off"; exit 1; } ;;
  *" check "*) echo "working" ;;
  *" accounts") cat "$STATE/accounts" ;;
  *" approve "*) [ ! -e "$STATE/taken" ] || exit 1; sed -i.bak '/owner@/s/^waiting/owner/' "$STATE/accounts" ;;
esac
S
stub tailscale <<'S'
case "$*" in
  "status --json") cat "$STATE/tailscale.json" ;;
  "serve status --json") cat "$STATE/serve.json" ;;
  "serve --bg --https="*) python3 - "$3" "$4" "$STATE/serve.json" <<'P' ;;
import json, sys
port, target, path = sys.argv[1].split("=")[1], sys.argv[2], sys.argv[3]
config = json.load(open(path))
config.setdefault("TCP", {})[port] = {"HTTPS": True}
config.setdefault("Web", {})[f"mini.tail1.ts.net:{port}"] = {"Handlers": {"/": {"Proxy": target}}}
json.dump(config, open(path, "w"))
P
esac
S
stub sudo <<'S'
AS_ROOT=yes exec env "$@"
S
stub id <<'S' # The same result whether or not the test itself runs as root.
case "$1" in -u) if [ -n "${AS_ROOT-}" ]; then echo 0; else echo 1000; fi ;; *) echo tester ;; esac
S
stub curl </dev/null

setup() { # expected-status; the answers on stdin
  local want=$1 got=0
  : >"$LOG"
  PATH="$BIN:$PATH" timeout 120 "$REPO/infra/selfhosted/setup.sh" >"$OUT" 2>&1 || got=$?
  [ "$got" = "$want" ] || fail "setup exited $got, expected $want"
  if grep -q SENTINEL "$OUT" "$LOG"; then fail "setup showed a secret value"; fi
}
shows() { grep -qF -- "$1" "$OUT" || fail "output should contain: $1"; }
called() { grep -qF -- "$1" "$LOG" || fail "should have called: $1"; }
not_called() { if grep -qF -- "$1" "$LOG"; then fail "should not have called: $1"; fi; }
fresh() {
  rm -rf "${STATE:?}"/* "$ENV_FILE"
  echo '{"BackendState": "Running", "Self": {"DNSName": "mini.tail1.ts.net.", "TailscaleIPs": ["fd7a::1", "127.0.0.1"]}, "CurrentTailnet": {"MagicDNSEnabled": true}}' >"$STATE/tailscale.json"
  echo '{"TCP": {"443": {"HTTPS": true}}, "Web": {"mini.tail1.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8096"}}}}}' >"$STATE/serve.json"
  printf 'waiting\tid-2\tstranger@example.com\nwaiting\tid-1\towner@example.com\n' >"$STATE/accounts"
}
enter() { local i; for ((i = 0; i < $1; i++)); do echo; done; }

export OWNER_ID=123456789 SUPABASE_URL=https://abcdefghij.supabase.co SUPABASE_PUBLISHABLE_KEY=sb_publishable_test
ADDRESS='postgresql://postgres.abcdefghij:[YOUR-PASSWORD]@pooler.supabase.com:5432/postgres'

# --- From nothing to a running dashboard
fresh
touch "$STATE/google"
{
  enter 2                                                 # start, server is ready
  echo 'postgresql://postgres.other:SENTINEL@pooler.supabase.com:5432/postgres' # another project
  printf '%s\n' "$ADDRESS" 'SENTINEL wrong'               # refused
  printf '%s\n' "$ADDRESS" "SENTINEL p@ss/w#1&x'y%41\$x"  # accepted
  enter 1
  printf '%s\n' 'SENTINEL key' SENTINELkey                # a space is a copying mistake
  enter 6                                                 # keys, page, Google, Supabase, check, sign-in
  printf 'n\ny\n'                                         # not the stranger, but the owner
  enter 1
} | setup 0
shows "another Supabase project"; shows "it refused the password"; shows "doesn't look right"
called "approve id-1 --discord-id 123456789"; not_called "approve id-2"
pass "the guided setup finishes, and only the owner is approved"

[ -n "$(find "$ENV_FILE" -perm 600)" ] || fail "the settings file must be private"
python3 -I - "$STATE/web.env" <<'P' || fail "the dashboard got wrong settings"
import sys
from urllib.parse import unquote, urlsplit
values = dict(line.rstrip("\n").split("=", 1) for line in open(sys.argv[1]))
url = urlsplit(values.pop("DATABASE_URL"))
assert unquote(url.password) == "SENTINEL p@ss/w#1&x'y%41$x", url.password
assert (url.hostname, url.path, url.query) == ("pooler.supabase.com", "/postgres", "sslmode=require")
assert len(values.pop("WEB_SECRET_KEY")) >= 32
assert values == {
    "DB_SCHEMA": "public", "OWNER_ID": "123456789", "ITAD_API_KEY": "SENTINELkey",
    "SUPABASE_URL": "https://abcdefghij.supabase.co", "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
}, sorted(values)
P
pass "the settings are private, and reach the dashboard unchanged"

grep -q '"mini.tail1.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8096"}}}' "$STATE/serve.json" ||
  fail "an address that leads to another service was taken over"
called "sudo tailscale serve --bg --https=8443 http://127.0.0.1:"
shows "https://mini.tail1.ts.net:8443/"
pass "an HTTPS address that is in use is left alone"

# --- Again: nothing to type, nothing changes
cp "$ENV_FILE" "$TMP/before.env"
cp "$STATE/serve.json" "$TMP/before.json"
enter 20 | (unset OWNER_ID SUPABASE_URL SUPABASE_PUBLISHABLE_KEY; setup 0)
cmp -s "$ENV_FILE" "$TMP/before.env" || fail "a second run changed the settings"
cmp -s "$STATE/serve.json" "$TMP/before.json" || fail "a second run changed the address"
if grep -q "Paste it here" "$OUT"; then fail "a second run asked for a saved value"; fi
not_called "sudo"; not_called " approve "
pass "a second run keeps everything"

# --- Trouble
printf 'waiting\tid-3\towner@example.com\n' >"$STATE/accounts"
touch "$STATE/taken"
{ enter 9; echo y; } | setup 1; called "approve id-3"
if grep -q "Approved" "$OUT"; then fail "it claimed an approval that had failed"; fi
pass "a refused approval is not reported as done"

fresh
enter 3 | setup 1; shows "Not finished"
pass "it stops at the end of input instead of asking forever"

sed -i.bak s/true/false/ "$STATE/tailscale.json"
enter 1 | setup 1; shows "Turn on MagicDNS first"; not_called " build"
sed -i.bak s/Running/Stopped/ "$STATE/tailscale.json"
enter 1 | setup 1; shows "Tailscale isn't connected"; not_called " build"
pass "it explains when Tailscale or its names are off"

fresh
touch "$STATE/no-docker"
enter 2 | setup 1; called "sudo OWNER_ID=123456789 SUPABASE_URL="; shows "This server is ready"
pass "it uses sudo where Docker needs it"

printf '%s passed\n' "$PASSED"
