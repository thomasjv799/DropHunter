# shellcheck shell=bash
# Workers + Containers through the pinned Wrangler. Web dashboard only.

CF_DIR="$INFRA_DIR/cloudflare"
CF_NAME=drophunter-web
# Separate from the self-hosted image, which may be built for another processor.
CF_IMAGE=drophunter-web-cloudflare
# Uploaded as Worker secrets; must match secrets.required in wrangler.json.
CF_SECRET_KEYS="DATABASE_URL DB_SCHEMA SUPABASE_URL SUPABASE_PUBLISHABLE_KEY WEB_SECRET_KEY OWNER_ID ITAD_API_KEY"

target_check() {
  if bot_enabled && { [ "$ACTION" = plan ] || [ "$ACTION" = up ]; }; then
    problem "ENABLE_BOT=true is not supported on cloudflare: containers there sleep when idle, and the bot needs a permanent Discord connection. Set ENABLE_BOT=false and run the bot on aws or selfhosted."
  fi
}

wrangler() {
  (
    cd "$CF_DIR" || exit 1
    export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
    if [ -n "$(setting CLOUDFLARE_ACCOUNT_ID)" ]; then
      CLOUDFLARE_ACCOUNT_ID=$(setting CLOUDFLARE_ACCOUNT_ID)
      export CLOUDFLARE_ACCOUNT_ID
    fi
    ./node_modules/.bin/wrangler "$@"
  )
}

cf_setup() {
  need_tools node npm git
  if [ ! -x "$CF_DIR/node_modules/.bin/wrangler" ] ||
    [ "$CF_DIR/package-lock.json" -nt "$CF_DIR/node_modules/.package-lock.json" ]; then
    say "Installing the pinned Wrangler"
    npm --prefix "$CF_DIR" ci --ignore-scripts --no-audit --no-fund
  fi
  DOMAIN="$(setting DOMAIN)" SSO_MODE="$(setting SSO_MODE)" \
    IMAGE="registry.cloudflare.com/$CF_IMAGE:$SHA" node "$CF_DIR/render-config.mjs"
}

target_plan() {
  cf_setup
  # The image is named by registry address, so a dry run neither builds nor uploads it.
  wrangler deploy --config wrangler.deploy.json --dry-run
  say "Cloudflare plan for commit ${SHA:0:12} (nothing has been changed)"
  say "  Address:  https://$(setting DOMAIN)"
  say "  Secrets:  $CF_SECRET_KEYS"
}

target_up() {
  local secrets
  need_tools docker
  cf_setup
  confirm cloudflare "This deploys to your Cloudflare account and points $(setting DOMAIN) at it, replacing any DNS record that name has now. Containers need the paid Workers plan."
  build_image "$CF_IMAGE" Dockerfile.web --platform linux/amd64 --provenance=false
  wrangler containers push "$CF_IMAGE:$SHA"
  need_work_dir
  secrets="$WORK_DIR/secrets.json"
  # JSON, because Wrangler expands $NAME in dotenv-style files.
  (umask 077 && json_settings "$CF_SECRET_KEYS" >"$secrets")
  wrangler deploy --config wrangler.deploy.json --containers-rollout immediate --secrets-file "$secrets"
  rm -f "$secrets"
  say "Deployed commit ${SHA:0:12} to https://$(setting DOMAIN). The first request starts the container."
}

target_down() {
  local apps id
  cf_setup
  confirm cloudflare "This deletes the DropHunter Worker, its container and its secrets from Cloudflare. The database is not touched."
  # Deleting a Worker leaves its container application running and billing, so
  # delete that first. CI=1 answers Wrangler's own prompts; ours was above.
  apps=$(CI=1 wrangler containers list --config wrangler.deploy.json --json)
  id=$(printf '%s' "$apps" | node -e '
    const apps = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    console.log(apps.filter((app) => app.name === process.argv[1]).map((app) => app.id).join(""));
  ' "$CF_NAME")
  if [ -n "$id" ]; then
    CI=1 wrangler containers delete "$id" --config wrangler.deploy.json
  else
    say "No container application named $CF_NAME was found."
  fi
  CI=1 wrangler delete --config wrangler.deploy.json --force
  say "Images stay in Cloudflare's registry. List them with: cd infra/cloudflare && npx wrangler containers images list"
}

target_status() {
  cf_setup
  wrangler deployments status --config wrangler.deploy.json
  CI=1 wrangler containers list --config wrangler.deploy.json
  probe "https://$(setting DOMAIN)/healthz"
}
