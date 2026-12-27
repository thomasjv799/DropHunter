# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

DropHunter is a Python-powered, multi-user Discord game and watch price tracker. It monitors game prices via the [IsThereAnyDeal API](https://isthereanydeal.com/) and watch prices from Swiss Time House product pages (fetched with `cloudscraper` to pass Cloudflare, parsed from `schema.org` Product JSON-LD), uses [Groq](https://groq.com/) (Llama-3) for AI-driven buy recommendations via function calling, persists state in Supabase (PostgreSQL), runs background price sweeps via a cron daemon, and delivers notifications via Discord. It is **DM-only and access-gated**: an owner (`OWNER_ID`) permits users via `/allow`, and each user's watchlist/history/alerts are isolated by their Discord `user_id`.

**Phase 1 is complete.** Phase 2 targets LangGraph-based agentic rewrite, conversational memory, custom target pricing, and Langfuse observability. See `docs/superpowers/plans/2026-04-05-drophunter-phase-2-roadmap.md`.

## Directory Structure

```
ai/           # AIProvider ABC + Groq and Gemini provider implementations
bot/          # Discord bot client and tool function definitions
cron/         # Background price sweep daemon (price_check.py)
db/           # Supabase client and schema.sql (game + watch tables, chat memory)
frontend/     # React + TypeScript + Tailwind dashboard (Vite), Playwright e2e
infra/        # `infra/deploy <aws|cloudflare|selfhosted> <plan|up|down|status>`
docs/         # Architectural specs and roadmap plans
tests/        # Pytest unit tests
utils/        # ITAD API helpers, Swiss Time House watch fetcher (watches.py), Discord webhook utilities
web/          # Flask dashboard API, auth, SSO seam, scoped queries
main.py       # Discord bot entrypoint
pyproject.toml
```

## Common Commands

```bash
# Install dependencies
pip install -r requirements.txt

# Run main script
python main.py

# Run tests
pytest

# Run a single test
pytest tests/path/to/test_file.py::test_function_name

# Dashboard: unit tests, type check and build, browser tests
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run test:e2e

# Lint
ruff check .

# Format
ruff format .
```

## Architecture Notes

- **Entry point:** `main.py` starts the Discord bot, which listens for user messages and dispatches them to the AI layer.
- **AI layer (`ai/`):** `AIProvider` is an abstract base class. `groq_provider.py` implements Groq/Llama-3 tool calling with a self-healing fallback for malformed LLM responses. `gemini_provider.py` is an alternative provider.
- **Bot layer (`bot/`):** Discord bot client (`bot/client.py`) handles events. It is **DM-only** and gates every message through `is_user_allowed(author.id)` (owner via `OWNER_ID`, or a row in `allowed_users`); owner-only slash commands `/allow`, `/revoke`, `/listusers` manage access. `bot/functions.py` defines the tools exposed to the LLM — game tools (`add_game`, `list_games`, `get_current_price`, `get_recent_deals`) and watch tools (`add_watch`, `list_watches`, `get_watch_price`, `set_watch_target`, `remove_watch`). Every tool takes `user_id` as its first argument; `dispatch(name, args, user_id)` injects the caller's id server-side (the LLM never supplies it).
- **Dashboard (`web/`, `frontend/`):** Flask API plus a React app built into `web/static`. The CSP forbids inline and injected styles, so overlays use native `<dialog>` instead of Radix; keep it that way. Colours are `light-dark()` tokens in `frontend/src/styles.css`. Green means "at target" only. Google sign-in goes through Supabase and owner approval. `SSO_MODE=dummy` sessions are refused by every data endpoint; never map them to a real account. See `docs/dashboard.md`.
- **MCP (`web/asgi.py`, `web/mcp_server.py`):** production runs `uvicorn web.asgi:create_app --factory`, which serves the Flask dashboard plus a stateless `/mcp` endpoint. Per-user tokens live hashed in `dashboard.mcp_tokens`. Tools take the user from the verified token, never from arguments; changing tools are registered only for tokens with write access. Apps can also sign in: `web/oauth.py` is the OAuth 2.1 server (signed, stateless client IDs; grants in `dashboard.mcp_grants`, secrets hashed in `dashboard.mcp_grant_tokens`), and `/authorize` is the React consent page (`Connect.tsx`). OAuth tokens never open `/api/*`. See `docs/mcp.md`.
- **Hosting (`infra/`):** three separate targets behind one deploy command and one environment file. `infra/selfhosted/setup.sh` guides the owner through a private Tailscale deployment; never edit its library above the `STAGES` marker, and run `infra/tests/setup_test.sh` after a change. Vercel hosts the dashboard separately: `vercel.json` builds it and `web/vercel.py` is the entry point. See `docs/hosting.md`.
- **Database (`db/`):** Local homelab Postgres (`homelab` DB, `drophunter` schema) via psycopg2 in `db/client.py`. Game tables: `games`, `price_history`, `notifications_log`. Watch tables: `watches`, `watch_price_history`, `watch_notifications_log`. Chat memory (`chat_messages`, `chat_summary`) and the access allowlist (`allowed_users`). All tables are schema-qualified (`drophunter.*`). `games`/`watches` carry a `user_id` owner column (composite-unique per user: `(user_id, itad_id)`, `(user_id, swisstimehouse_url)`). Schema DDL lives in `db/migrations/001_drophunter_schema.sql`. Supabase is a cold backup only — synced every 3 days by `cron/supabase_backup.py`.
- **Scheduler (`cron/`):** `cron/price_check.py` runs the price sweep — `process_game` sweeps tracked games (compares against historical lows) and `process_watch` sweeps tracked watches (compares the lowest available price against the watch's required target). Both DM the owning user (`send_dm`) with AI commentary, skipping rows whose owner is no longer permitted. The entrypoint accepts `--games`/`--watches` flags (no flag = both). Sweeps run every 12h via two GitHub Actions workflows: `price_check.yml` (`--games`, GitHub-hosted runner) and `watch_check.yml` (`--watches`, **self-hosted runner on the Mac mini** — Swiss Time House's Cloudflare blocks GitHub's datacenter IPs, so the watch sweep must run from a residential IP).
- **Notifications (`utils/`):** `utils/discord.py` `send_dm(user_id, message)` DMs a user via the bot token + Discord REST (open DM channel → post). `utils/itad.py` wraps the ITAD v3 API (`IN` region, INR). `utils/watches.py` fetches Swiss Time House product pages via `cloudscraper` (Cloudflare bypass) and parses the embedded `schema.org` Product JSON-LD into `{name, brand, reference, price}`.
- **Environment variables:** `LOCAL_DB_URL` (primary DB), `SUPABASE_URL`/`SUPABASE_KEY` (backup only), `ITAD_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `AI_PROVIDER`, `DISCORD_BOT_TOKEN`, `OWNER_ID`, `LANGFUSE_*` — use `.env` locally; GitHub Actions secrets in CI. (`DISCORD_CHANNEL_ID`/`DISCORD_WEBHOOK_URL` are no longer used — DM-only.)
