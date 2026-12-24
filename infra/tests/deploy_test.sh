#!/usr/bin/env bash
# Runs infra/deploy against stand-ins for docker, aws, terraform and wrangler.
# No network, no credentials. Needs bash, git, node and python3.
set -euo pipefail

SOURCE=$(cd "$(dirname "$0")/../.." && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/deploy-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
REPO="$TMP/repo" BIN="$TMP/bin" LOG="$TMP/calls.log" OUT="$TMP/out.log" CAPTURE="$TMP/capture" ENV_LOG="$TMP/env.log"
export LOG ENV_LOG CAPTURE TMPDIR="$TMP/tmp"
mkdir -p "$REPO" "$BIN" "$CAPTURE" "$TMPDIR"
PASSED=0

fail() { printf 'FAIL: %s\n--- output\n%s\n--- calls\n%s\n' "$1" "$(cat "$OUT")" "$(cut -c1-200 "$LOG")" >&2; exit 1; }
pass() { PASSED=$((PASSED + 1)); printf 'ok - %s\n' "$1"; }

# A throwaway repository, so nothing is written into the real one.
(cd "$SOURCE" && tar -cf - --exclude=node_modules --exclude=.terraform --exclude='*.tfstate*' \
  --exclude=drophunter.env --exclude=backend.hcl --exclude=backend_override.tf \
  infra Dockerfile Dockerfile.web .gitignore .dockerignore) | tar -xf - -C "$REPO"
git -C "$REPO" init -q
git -C "$REPO" add -A
git -C "$REPO" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm test
SHA=$(git -C "$REPO" rev-parse HEAD)

# Each stand-in records its arguments, and its environment in a separate file that is
# searched for leaks but never shown, because the caller's own environment is in it.
cat >"$TMP/record" <<'S'
printf '%s' "$NAME" >>"$LOG"
printf ' %s' "$@" >>"$LOG"
printf '\n' >>"$LOG"
env >>"$ENV_LOG"
env | grep '^TF_VAR_' >>"$LOG" || true
S
stub() { # name path; body on stdin
  { printf '#!/usr/bin/env bash\nNAME=%s\n' "$1"; cat "$TMP/record" -; } >"$2"
  chmod +x "$2"
}

stub docker "$BIN/docker" <<'S'
case "$*" in
  "image inspect"*) exit 1 ;;
  login*) cat >/dev/null ;;
  *" up "*) cp "$WEB_ENV_FILE" "$CAPTURE/web.env"; cp "$BOT_ENV_FILE" "$CAPTURE/bot.env" ;;
esac
S
stub terraform "$BIN/terraform" <<'S'
case "$*" in
  *"output -json repository_urls") echo '{"bot": "1.ecr.test/drophunter-bot", "web": "1.ecr.test/drophunter-web"}' ;;
  *"output -json task_definitions") echo '{"bot": "arn:task", "web": "arn:task"}' ;;
  *"output"*secret_version_id) echo old-version ;;
  *"output"*) echo stub-output ;;
esac
S
stub aws "$BIN/aws" <<'S'
for arg in "$@"; do
  case "$arg" in file://*)
    ls -l "${arg#file://}" | cut -c1-10 >"$CAPTURE/mode"
    cp "${arg#file://}" "$CAPTURE/secret.json" ;;
  esac
done
case "$*" in
  *put-secret-value*) echo new-version ;;
  *describe-images*) exit 1 ;;
  *get-login-password*) echo SENTINEL-ecr-password ;;
  *"services[0].status"*) echo ACTIVE ;;
  *PRIMARY*) echo "${STUB_TASK:-arn:task}" ;;
  *list-tasks*) echo arn:running-task ;;
  *get-caller-identity*) echo 123456789012 ;;
esac
S
printf '#!/bin/sh\nexit 1\n' >"$BIN/curl" && chmod +x "$BIN/curl"
mkdir -p "$REPO/infra/cloudflare/node_modules/.bin"
touch "$REPO/infra/cloudflare/node_modules/.package-lock.json"
stub wrangler "$REPO/infra/cloudflare/node_modules/.bin/wrangler" <<'S'
while [ $# -gt 0 ]; do
  if [ "$1" = --secrets-file ]; then ls -l "$2" | cut -c1-10 >"$CAPTURE/mode"; cp "$2" "$CAPTURE/secret.json"; fi
  if [ "$1 ${2-}" = "containers list" ]; then echo '[{"id":"other","name":"else"},{"id":"app-id","name":"drophunter-web"}]'; fi
  shift
done
S

ENV_FILE="$REPO/infra/drophunter.env"
cp "$SOURCE/infra/tests/fixture.env" "$ENV_FILE"
chmod 600 "$ENV_FILE"
set_env() { printf '%s\n' "$1" >>"$ENV_FILE"; } # The last line for a name wins.

run() { # expected-status args...
  local want=$1 got=0
  shift
  : >"$LOG"
  : >"$ENV_LOG"
  rm -f "${CAPTURE:?}"/*
  PATH="$BIN:$PATH" "${TEST_BASH:-bash}" "$REPO/infra/deploy" "$@" >"$OUT" 2>&1 </dev/null || got=$?
  [ "$got" = "$want" ] || fail "'$*' exited $got, expected $want"
  if grep -q SENTINEL "$OUT"; then fail "'$*' printed a secret value"; fi
  if grep -q SENTINEL "$LOG" "$ENV_LOG"; then fail "'$*' put a secret value in arguments or the environment"; fi
  [ -z "$(ls -A "$TMPDIR")" ] || fail "'$*' left temporary files behind"
}
shows() { grep -qF -- "$1" "$OUT" || fail "output should contain: $1"; }
called() { grep -qF -- "$1" "$LOG" || fail "should have called: $1"; }
not_called() { if grep -qF -- "$1" "$LOG"; then fail "should not have called: $1"; fi; }
in_order() { # Each call appears after the previous one.
  local after=0 line call
  for call in "$@"; do
    line=$(awk -v n="$after" -v s="$call" 'NR > n && index($0, s) { print NR; exit }' "$LOG")
    [ -n "$line" ] || fail "missing or out of order: $call"
    after=$line
  done
}
check_json() {
  grep -q '^-rw-------' "$CAPTURE/mode" || fail "the secret file must be private"
  python3 -I - "$CAPTURE/secret.json" "$@" <<'P' || fail "the secret JSON is wrong"
import json, sys
values = json.load(open(sys.argv[1]))
assert set(values) == set(sys.argv[2:]), sorted(values)
assert values["DATABASE_URL"] == "postgresql://app:SENTINEL%40=&$HOME$$x@db.example.com:5432/app?sslmode=require"
assert values["WEB_SECRET_KEY"] == "SENTINEL '=&$PATH $(touch pwned) `touch pwned` \\n \\ \" # % 0123456789"
assert values["OWNER_ID"] == "123456789"
P
}

# --- Settings
run 1 nowhere plan; shows "Choose a target"
run 1 selfhosted explode; shows "Choose an action"
pass "unknown targets and actions are refused"

printf 'ENABLE_BOT=true\nAI_PROVIDER=gemini\nITAD_API_KEY=SENTINEL\n' >"$REPO/infra/partial.env"
run 1 selfhosted up --env-file "$REPO/infra/partial.env"
for name in DATABASE_URL DB_SCHEMA SUPABASE_URL SUPABASE_PUBLISHABLE_KEY WEB_SECRET_KEY OWNER_ID DOMAIN \
  DISCORD_BOT_TOKEN GEMINI_API_KEY; do shows "$name"; done
if grep -q ITAD_API_KEY "$OUT"; then fail "a present setting was reported missing"; fi
[ ! -s "$LOG" ] || fail "tools ran before settings were complete"
pass "every missing setting is named before anything runs"

printf 'WEB_SECRET_KEY SENTINEL\n' >"$REPO/infra/partial.env"
run 1 selfhosted plan --env-file "$REPO/infra/partial.env"; shows "line 1 is not KEY=VALUE"
cp "$ENV_FILE" "$REPO/infra/partial.env"
printf 'WEB_SECRET_KEY=SENTINEL\nDATABASE_URL=postgresql://SENTINEL@localhost:5432/x\nDOMAIN=https://x.example\n' >>"$REPO/infra/partial.env"
run 1 selfhosted plan --env-file "$REPO/infra/partial.env"
shows "at least 32 characters"; shows "points at localhost"; shows "DOMAIN must be"
pass "invalid settings are explained without their values"

git -C "$REPO" check-ignore -q infra/drophunter.env || fail "the settings file must be ignored by Git"
if git -C "$REPO" check-ignore -q infra/drophunter.env.example; then fail "the example must be tracked"; fi
grep -qx 'infra/' "$REPO/.dockerignore" || fail "infra must be ignored by Docker"
pass "the settings file is ignored by Git and Docker"

# --- Self-hosted
run 0 selfhosted plan; not_called "docker build"; not_called " up "
run 0 selfhosted up
in_order "docker build" "docker compose" "--profile public up"
called "drophunter-web:$SHA"; not_called "drophunter-bot:$SHA"; not_called "--profile public --profile bot up"
[ ! -s "$CAPTURE/bot.env" ] || fail "bot settings written while the bot is off"
# shellcheck disable=SC2016 # Literal on purpose.
grep -qxF 'DATABASE_URL=postgresql://app:SENTINEL%40=&$HOME$$x@db.example.com:5432/app?sslmode=require' "$CAPTURE/web.env" || fail "DATABASE_URL changed"
run 1 selfhosted down; shows "Confirmation needed"; not_called " down"
run 0 selfhosted down --yes; called " down"; not_called "--volumes"
run 0 selfhosted status
pass "selfhosted plan, up, down, status"

set_env ENABLE_BOT=true
run 0 selfhosted up
called "--profile public --profile bot up"
grep -qx 'DISCORD_BOT_TOKEN=SENTINEL-discord' "$CAPTURE/bot.env" || fail "bot token missing"
if grep -q DISCORD "$CAPTURE/web.env"; then fail "the web container was given the bot token"; fi
pass "selfhosted runs the bot when asked"
set_env ENABLE_BOT=false

# --- AWS
WEB="DATABASE_URL DB_SCHEMA SUPABASE_URL SUPABASE_PUBLISHABLE_KEY WEB_SECRET_KEY OWNER_ID ITAD_API_KEY"
printf "ACM_CERTIFICATE_ARN=\n" >>"$REPO/infra/partial.env"
run 1 aws up --env-file "$REPO/infra/partial.env"; shows "ACM_CERTIFICATE_ARN"
run 0 aws plan; called "plan"; not_called "apply"; not_called "aws --region"
run 1 aws up; shows "Confirmation needed"; not_called "apply"
run 0 aws up --yes
in_order "terraform -chdir=$REPO/infra/aws plan" "-target=aws_secretsmanager_secret.app" \
  "docker push 1.ecr.test/drophunter-web:$SHA" "put-secret-value" "apply -input=false -auto-approve"
called "TF_VAR_secret_version_id=new-version"
# shellcheck disable=SC2086
check_json $WEB
STUB_TASK=arn:previous run 1 aws up --yes; shows "rolled back"
run 1 aws down; not_called "destroy"
run 0 aws down --yes; called "destroy"
run 0 aws status
pass "aws plan, up, down, status"

set_env ENABLE_BOT=true
run 0 aws up --yes
in_order "docker push 1.ecr.test/drophunter-bot:$SHA" "put-secret-value" "--desired-count 0" \
  "wait tasks-stopped --cluster stub-output --tasks arn:running-task" "apply -input=false -auto-approve"
# shellcheck disable=SC2086
check_json $WEB DISCORD_BOT_TOKEN AI_PROVIDER GROQ_API_KEY
pass "aws stops the old bot completely before starting a new one"
set_env ENABLE_BOT=false

# --- Cloudflare
set_env ENABLE_BOT=true
run 1 cloudflare up --yes; shows "ENABLE_BOT=true is not supported on cloudflare"; [ ! -s "$LOG" ] || fail "tools ran"
pass "cloudflare refuses the bot with an explanation"
set_env ENABLE_BOT=false
set_env SSO_MODE=dummy
run 0 cloudflare plan; called "--dry-run"; not_called "docker"
CONFIG="$REPO/infra/cloudflare/wrangler.deploy.json"
grep -q '"pattern": "drops.example.com"' "$CONFIG" || fail "domain missing from the Wrangler config"
grep -q '"SSO_MODE": "dummy"' "$CONFIG" || fail "SSO_MODE missing from the Wrangler config"
if grep -q SENTINEL "$CONFIG"; then fail "secret value in the Wrangler config"; fi
set_env SSO_MODE=
run 0 cloudflare up --yes
in_order "docker build" "wrangler containers push" "--secrets-file"
if grep -q SSO_MODE "$CONFIG"; then fail "SSO_MODE should be gone once it is turned off"; fi
# shellcheck disable=SC2046
check_json $(node -p 'require(process.argv[1]).secrets.required.join(" ")' "$REPO/infra/cloudflare/wrangler.json")
run 1 cloudflare down; not_called "delete"
run 0 cloudflare down --yes; in_order "wrangler containers delete app-id" "wrangler delete"
run 0 cloudflare status
pass "cloudflare plan, up, down, status"

# --- Everywhere
if [ -e pwned ] || [ -n "$(find "$TMP" -name pwned)" ]; then fail "a setting was executed as code"; fi
pass "settings are never executed"
printf '%s checks passed\n' "$PASSED"
