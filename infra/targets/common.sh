# shellcheck shell=bash
# Shared by infra/deploy and every target. Works with bash 3.2 (macOS) and later.

# Settings each process receives. Nothing outside these lists reaches a container.
readonly WEB_KEYS="DATABASE_URL DB_SCHEMA SUPABASE_URL SUPABASE_PUBLISHABLE_KEY WEB_SECRET_KEY OWNER_ID ITAD_API_KEY SSO_MODE"
readonly BOT_KEYS="DATABASE_URL DB_SCHEMA OWNER_ID ITAD_API_KEY DISCORD_BOT_TOKEN AI_PROVIDER GROQ_API_KEY GEMINI_API_KEY OMNIROUTE_BASE_URL OMNIROUTE_API_KEY OMNIROUTE_MODEL OMNIROUTE_TIMEOUT_SECONDS LANGFUSE_PUBLIC_KEY LANGFUSE_SECRET_KEY LANGFUSE_HOST LANGFUSE_TRACING_ENABLED"
readonly DEPLOY_KEYS="DOMAIN ENABLE_BOT SELFHOSTED_MODE LOCAL_PORT AWS_REGION ACM_CERTIFICATE_ARN CLOUDFLARE_ACCOUNT_ID"

PROBLEMS=""
WORK_DIR=""

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

cleanup() { if [ -n "$WORK_DIR" ]; then rm -rf "$WORK_DIR"; fi; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# A private (0700) directory, deleted on exit, for anything that holds a secret.
need_work_dir() {
  if [ -z "$WORK_DIR" ]; then
    WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/drophunter.XXXXXX")
    chmod 700 "$WORK_DIR"
  fi
}

need_tools() {
  local tool missing=""
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
  done
  [ -z "$missing" ] || die "Install these first:$missing"
}

# --- Settings -----------------------------------------------------------------

in_list() { case " $2 " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }

setting() { local name="CFG_$1"; printf '%s' "${!name-}"; }

# Read KEY=VALUE lines as data. The file is never sourced, so $, &, =, spaces and
# quotes in a value are literal. One pair of surrounding quotes is removed.
load_settings() {
  local line key value number=0
  [ -f "$ENV_FILE" ] || die "Settings file not found: $ENV_FILE
Copy infra/drophunter.env.example to infra/drophunter.env and fill it in."
  if [ -n "$(find -L "$ENV_FILE" \( -perm -040 -o -perm -004 \) 2>/dev/null)" ]; then
    warn "$ENV_FILE is readable by other users. Run: chmod 600 '$ENV_FILE'"
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    number=$((number + 1))
    line=${line%$'\r'}
    line=${line#"${line%%[![:space:]]*}"}
    case "$line" in '' | '#'*) continue ;; esac
    line=${line#export }
    # Never echo the line itself: it may hold a secret.
    case "$line" in *=*) ;; *) die "$ENV_FILE line $number is not KEY=VALUE." ;; esac
    key=${line%%=*}
    value=${line#*=}
    key=${key%"${key##*[![:space:]]}"}
    value=${value#"${value%%[![:space:]]*}"}
    value=${value%"${value##*[![:space:]]}"}
    case "$value" in
      \"*\") if [ ${#value} -ge 2 ]; then value=${value#\"}; value=${value%\"}; fi ;;
      \'*\') if [ ${#value} -ge 2 ]; then value=${value#\'}; value=${value%\'}; fi ;;
    esac
    if ! [[ $key =~ ^[A-Z][A-Z0-9_]*$ ]]; then
      die "$ENV_FILE line $number has an invalid setting name."
    fi
    if ! in_list "$key" "$WEB_KEYS $BOT_KEYS $DEPLOY_KEYS"; then
      warn "Ignoring unknown setting $key (line $number)."
      continue
    fi
    case "$value" in *[[:cntrl:]]*) die "$key contains a control character." ;; esac
    printf -v "CFG_$key" '%s' "$value"
  done <"$ENV_FILE"

  : "${CFG_ENABLE_BOT:=false}" "${CFG_SELFHOSTED_MODE:=public}" "${CFG_LOCAL_PORT:=8080}"
  : "${CFG_AWS_REGION:=ap-south-1}"
  if bot_enabled; then : "${CFG_AI_PROVIDER:=groq}"; fi
}

bot_enabled() { [ "$(setting ENABLE_BOT)" = true ]; }

problem() { PROBLEMS="$PROBLEMS
  - $*"; }

require() {
  local key missing=""
  for key in "$@"; do
    [ -n "$(setting "$key")" ] || missing="$missing $key"
  done
  [ -z "$missing" ] || problem "Missing required settings:$missing"
}

# Report every problem together, by name. Values are never printed.
check_settings() {
  local required="DOMAIN" value
  if [ "$ACTION" = plan ] || [ "$ACTION" = up ]; then
    required="DATABASE_URL DB_SCHEMA SUPABASE_URL SUPABASE_PUBLISHABLE_KEY WEB_SECRET_KEY OWNER_ID ITAD_API_KEY DOMAIN"
    if bot_enabled; then
      required="$required DISCORD_BOT_TOKEN"
      case "$(setting AI_PROVIDER)" in
        groq) required="$required GROQ_API_KEY" ;;
        gemini) required="$required GEMINI_API_KEY" ;;
        omniroute) required="$required OMNIROUTE_BASE_URL OMNIROUTE_API_KEY OMNIROUTE_MODEL" ;;
        *) problem "AI_PROVIDER must be groq, gemini, or omniroute." ;;
      esac
    fi
  fi
  # shellcheck disable=SC2086 # Space-separated setting names.
  require $required

  value=$(setting DOMAIN)
  if [ -n "$value" ] && ! [[ $value =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z0-9]$ ]]; then
    problem "DOMAIN must be a lowercase host name such as drops.example.com, without https:// or a path."
  fi
  case "$(setting ENABLE_BOT)" in true | false) ;; *) problem "ENABLE_BOT must be true or false." ;; esac

  if [ "$ACTION" = plan ] || [ "$ACTION" = up ]; then
    value=$(setting WEB_SECRET_KEY)
    if [ -n "$value" ] && [ ${#value} -lt 32 ]; then
      problem "WEB_SECRET_KEY must be at least 32 characters."
    fi
    case "$(setting DB_SCHEMA)" in '' | public | drophunter) ;; *) problem "DB_SCHEMA must be public or drophunter." ;; esac
    case "$(setting SSO_MODE)" in '' | dummy) ;; *) problem "SSO_MODE must be dummy or empty." ;; esac
    case "$(setting SUPABASE_URL)" in '' | https://*) ;; *) problem "SUPABASE_URL must start with https://." ;; esac
    case "$(setting SUPABASE_PUBLISHABLE_KEY)" in
      '' | sb_publishable_*) ;;
      *) problem "SUPABASE_PUBLISHABLE_KEY must be the sb_publishable_ key, never a secret or service-role key." ;;
    esac
    value=$(setting OWNER_ID)
    if [ -n "$value" ] && ! [[ $value =~ ^[0-9]{5,25}$ ]]; then
      problem "OWNER_ID must be a numeric Discord user ID."
    fi
    value=$(setting DATABASE_URL)
    case "$value" in
      '' | postgresql://* | postgres://*) ;;
      *) problem "DATABASE_URL must start with postgresql://." ;;
    esac
    case "$value" in
      *@localhost[:/]* | *@127.0.0.1[:/]* | *://localhost[:/]*)
        problem "DATABASE_URL points at localhost, which inside a container is the container itself. Self-hosted: use host.docker.internal. Cloud: use a database reachable from the internet." ;;
      *@host.docker.internal[:/]*)
        [ "$TARGET" = selfhosted ] || problem "DATABASE_URL uses host.docker.internal, which only works on the selfhosted target." ;;
    esac
  fi

  target_check
  [ -z "$PROBLEMS" ] || die "Fix these settings in $ENV_FILE:$PROBLEMS"
}

# --- Output formats -----------------------------------------------------------

# Names from a list that have a value.
present_keys() {
  local key
  for key in $1; do
    if [ -n "$(setting "$key")" ]; then printf '%s\n' "$key"; fi
  done
}

# One character at a time: ${value//x/y} treats backslashes differently across bash versions.
json_string() {
  local value=$1 char i
  printf '"'
  for ((i = 0; i < ${#value}; i++)); do
    char=${value:i:1}
    case "$char" in \" | \\) printf "\\\\" ;; esac
    printf '%s' "$char"
  done
  printf '"'
}

# {"KEY":"value",...} for the named settings. Redirect to a private file only.
json_settings() {
  local key separator=""
  printf '{'
  for key in $(present_keys "$1"); do
    printf '%s"%s":' "$separator" "$key"
    json_string "$(setting "$key")"
    separator=,
  done
  printf '}\n'
}

# ["A","B"]
json_names() {
  local name separator=""
  printf '['
  for name in "$@"; do printf '%s"%s"' "$separator" "$name"; separator=,; done
  printf ']'
}

# --- Images -------------------------------------------------------------------

resolve_commit() {
  need_tools git
  SHA=$(git -C "$ROOT_DIR" rev-parse --verify --quiet "$REF^{commit}") || die "Unknown commit: $REF"
  if [ "$ACTION" = up ] && [ -n "$(git -C "$ROOT_DIR" status --porcelain 2>/dev/null)" ]; then
    warn "Uncommitted changes are not included in the image; it is built from commit ${SHA:0:12}."
  fi
  readonly SHA
}

# Build from the committed files only, so local files can never leak into an image
# and the SHA tag always tells the truth.
build_image() { # name dockerfile [docker build options]
  local name=$1 dockerfile=$2 source
  shift 2
  if docker image inspect "$name:$SHA" >/dev/null 2>&1; then
    say "Image $name:${SHA:0:12} already exists; not rebuilding."
    return
  fi
  need_work_dir
  source="$WORK_DIR/source"
  if [ ! -d "$source" ]; then
    mkdir "$source"
    git -C "$ROOT_DIR" archive --format=tar "$SHA" | (umask 022 && tar -xf - -C "$source")
  fi
  say "Building $name:${SHA:0:12}"
  docker build "$@" --label "org.opencontainers.image.revision=$SHA" \
    -f "$source/$dockerfile" -t "$name:$SHA" "$source"
}

# --- Interaction --------------------------------------------------------------

confirm() { # word message
  local answer
  if [ "$ASSUME_YES" = true ]; then return; fi
  [ -t 0 ] || die "Confirmation needed. Re-run in a terminal, or pass --yes."
  printf '%s\nType "%s" to continue: ' "$2" "$1"
  read -r answer || true
  [ "$answer" = "$1" ] || die "Cancelled. Nothing was changed."
}

probe() { # url
  command -v curl >/dev/null 2>&1 || return 0
  if curl -fsS --max-time 15 -o /dev/null "$1" 2>/dev/null; then
    say "Health check $1: ok"
  else
    say "Health check $1: not reachable from here"
  fi
}
