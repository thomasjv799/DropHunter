# shellcheck shell=bash
# Docker Compose on a machine you own.

public_mode() { [ "$(setting SELFHOSTED_MODE)" = public ]; }

target_check() {
  local port
  case "$(setting SELFHOSTED_MODE)" in
    public | tunnel) ;;
    *) problem "SELFHOSTED_MODE must be public or tunnel." ;;
  esac
  port=$(setting LOCAL_PORT)
  if ! [[ $port =~ ^[1-9][0-9]{0,4}$ ]] || [ "$port" -gt 65535 ]; then
    problem "LOCAL_PORT must be a port number."
  fi
}

# Values reach containers through private env files, never through arguments.
WEB_ENV=/dev/null
BOT_ENV=/dev/null

write_env() { # path keys; read by Compose with format: raw, so values stay literal
  local key
  (
    umask 077
    for key in $(present_keys "$2"); do printf '%s=%s\n' "$key" "$(setting "$key")"; done >"$1"
  )
}

prepare() {
  need_work_dir
  WEB_ENV="$WORK_DIR/web.env"
  BOT_ENV="$WORK_DIR/bot.env"
  write_env "$WEB_ENV" "$WEB_KEYS"
  if bot_enabled; then write_env "$BOT_ENV" "$BOT_KEYS"; else BOT_ENV=/dev/null; fi
}

compose() {
  local dir="$INFRA_DIR/selfhosted"
  local args=(--env-file /dev/null --project-directory "$dir" -f "$dir/compose.yaml")
  public_mode || args+=(-f "$dir/compose.tunnel.yaml")
  env -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_PROJECT_NAME \
    DOMAIN="$(setting DOMAIN)" LOCAL_PORT="$(setting LOCAL_PORT)" IMAGE_TAG="$SHA" \
    WEB_ENV_FILE="$WEB_ENV" BOT_ENV_FILE="$BOT_ENV" \
    docker compose "${args[@]}" "$@"
}

compose_active() {
  local args=()
  if public_mode; then args+=(--profile public); fi
  if bot_enabled; then args+=(--profile bot); fi
  compose ${args[@]+"${args[@]}"} "$@"
}

compose_all() { compose --profile public --profile bot "$@"; }

url() {
  if public_mode; then printf 'https://%s' "$(setting DOMAIN)"
  else printf 'http://127.0.0.1:%s' "$(setting LOCAL_PORT)"; fi
}

target_plan() {
  local image state
  need_tools docker git
  prepare
  compose_active config --quiet
  say "Self-hosted plan for commit ${SHA:0:12} (nothing has been changed)"
  say "  Services: $(compose_active config --services | sort | tr '\n' ' ')"
  for image in web bot; do
    if [ "$image" = bot ] && ! bot_enabled; then continue; fi
    state="would be built"
    if docker image inspect "drophunter-$image:$SHA" >/dev/null 2>&1; then state="already built"; fi
    say "  Image:    drophunter-$image:${SHA:0:12} ($state)"
  done
  if public_mode; then say "  Address:  $(url) (Caddy uses ports 80 and 443)"
  else say "  Address:  $(url) on this machine only; point your tunnel here"; fi
  say "Currently running:"
  compose_all ps
}

target_up() {
  need_tools docker git
  prepare
  compose_active config --quiet
  build_image drophunter-web Dockerfile.web
  if bot_enabled; then build_image drophunter-bot Dockerfile; fi
  # Compose leaves containers of a switched-off profile running; remove them here.
  if ! bot_enabled; then compose_all rm --stop --force bot; fi
  if ! public_mode; then compose_all rm --stop --force caddy; fi
  if ! compose_active up --detach --wait --wait-timeout 180; then
    die "A service did not become healthy. Inspect it with: docker logs drophunter-web-1 (or -bot-1, -caddy-1)"
  fi
  say "Running commit ${SHA:0:12} at $(url)"
}

target_down() {
  need_tools docker git
  confirm selfhosted "This stops and removes the DropHunter containers on this machine. The database and Caddy's certificates are kept."
  compose_all down --remove-orphans
}

target_status() {
  need_tools docker git
  compose_all ps
  probe "$(url)/healthz"
}
