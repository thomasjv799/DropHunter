# DropHunter dashboard

The web service is independent of the Discord bot. GitHub Actions continues checking prices while the web service handles interactive requests. It can run on a cloud container host or the home server; Actions itself cannot host an always-online dashboard.

## What works

- Google OAuth via Supabase, followed by explicit owner approval.
- Server-paginated game search, filters, sorting, targets, and additions (100-game web limit).
- Selected-game 7/30/90-day charts with exact timestamps/stores and visible observation gaps.
- Watch targets and removal, game and watch alerts, check status, CSV export, notification email, themes, sign out.
- [AI assistants](mcp.md) that read or change a watchlist, connected by signing in or with a token.
- Optional test SSO sign-in (`SSO_MODE=dummy`) that opens sample data only.
- Separate in-memory demo with 100 sample games, requiring no credentials.

PS5 tracking remains issue #13. Watch additions still use the existing bot; the web can change or remove existing ones. Web chat is not included. Charts show recorded best-store prices, not complete historical/all-time pricing. Prices older than 24 hours are marked stale. Summary “at target” counts use the last observation, which may be stale, and exclude historical-low trackers without explicit targets.

## Architecture

```text
Browser → Supabase Google OAuth (PKCE)
Browser → same-origin Flask API, Authorization: Bearer access-token
          → Supabase /auth/v1/user verifies identity
          → dashboard.accounts + existing Discord allowlist check
          → parameterized queries scoped to the approved Discord ID
GitHub Actions → existing Python tracker → same Postgres tables
```

Only the publishable Supabase key reaches the browser. Database, ITAD, and signing credentials stay on the server. DropHunter does not trust submitted Discord IDs, email matching, or user-editable metadata for authorization. Approval is checked for every API request; existing allowlist revocation also removes web access. Non-owner settings writes cannot recreate revoked permission rows.

The private `dashboard` schema is not exposed through Supabase's Data API. Keep direct browser table access disabled. The web service requires the trusted table-owner connection (as the existing tracker does); it enforces per-user access in every query. Use a dedicated limited server role with explicitly reviewed grants/policies if stricter database isolation is needed. Do not grant `anon` or `authenticated` blanket access. Other applications' tables in this project are untouched.

Each operation opens and closes its own connection; no shared bot connection is used. Connect via Supabase's session pooler, or its transaction pooler on [Vercel](hosting.md#vercel). History queries use `(game_id,fetched_at,id)` indexes; only the requested game/time range is loaded, with a 1,000-observation ceiling. The UI's 100-game fixture is a functional check, not a production load benchmark. The 100-game addition limit is enforced by the web API; existing bot behavior is unchanged.

## Local development

Requires Python 3.11 and Node 22.

```sh
python3.11 -m venv .venv
. .venv/bin/activate
pip install -r requirements-web.lock
npm --prefix frontend ci
npm --prefix frontend run build
flask --app 'web.app:create_app()' run --port 8081
```

Open http://127.0.0.1:8081 and choose **Explore with sample data**. Demo edits remain in memory and disappear on reload. For frontend hot reload, also run `npm --prefix frontend run dev`; `/api` is proxied to port 8081.

## Server configuration

Set these in the deployment environment or an uncommitted `.env`:

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | TLS PostgreSQL connection; `LOCAL_DB_URL` is a legacy fallback |
| `DB_SCHEMA` | `public` for Supabase, `drophunter` for home-server tables |
| `SUPABASE_URL` | Project HTTPS URL |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_...` key from Supabase API settings; never a secret/service-role key |
| `WEB_SECRET_KEY` | At least 32 random characters; signs expiring game selections and the client IDs of [connected apps](mcp.md#security), same value across workers |
| `OWNER_ID` | Existing owner Discord ID |
| `ITAD_API_KEY` | Game search key |
| `SSO_MODE` | Empty (off) or `dummy`; see [Test SSO](#test-sso) |

The web service does not need the Discord bot token or AI keys. It stores email preferences; the existing scheduler needs Resend credentials to deliver email. Generate the signing secret with `python -c 'import secrets; print(secrets.token_urlsafe(48))'` and save it privately.

`python -m web.admin check` tests the database, the game search key, Supabase and Google sign-in, and says what is wrong without showing any value.

## Apply the additive migration

Back up the database first. For existing cloud tracking, the earlier cloud-notifications migration must already be applied. Set the search path to the correct tracker schema:

```sh
PGOPTIONS='-c search_path=public' psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/migrations/20260926121657_dashboard_access.sql
```

For the home server substitute `search_path=drophunter`. Fresh databases also need the base schema and existing cloud-notifications migration described in the main README. This adds an empty approval table and indexes; it neither approves users nor alters tracked games.

## Google setup and first account

1. In Google Cloud, configure OAuth branding/audience and create a **Web application** OAuth client. Use the minimum `openid`, email, and profile scopes. If the app is in testing, add approved test users there too.
2. Set Google's authorized callback to `https://<project-ref>.supabase.co/auth/v1/callback`.
3. In Supabase **Authentication → Sign In / Providers → Google**, enable Google and save its client ID/secret. Keep these out of this repository and frontend.
4. In Supabase **Authentication → URL Configuration**, add the exact dashboard address, such as `https://dashboard.example.com/`, to the redirect URLs (and localhost during development). Avoid wildcard production redirects. The Site URL can stay as it is; another app in the same project may rely on it.
5. Sign in. The account remains pending with no data access. As the administrator, list who signed in, newest first, with their state (`owner`, `approved` or `waiting`), Supabase user UUID and email:

```sh
python -m web.admin accounts
```

6. Verify that the Google identity is who you expect, and which existing Discord user owns that watchlist. Then run:

```sh
python -m web.admin approve SUPABASE_USER_UUID --discord-id VERIFIED_DISCORD_ID --by OWNER_IDENTIFIER
```

Google only ever sees Supabase's callback address, so the authorized JavaScript origin that some guides mention is not needed. On a self-hosted server, put `docker exec drophunter-web-1` in front of these commands.

Non-owner Discord IDs must also be on the existing `allowed_users` list. The CLI requires trusted database credentials; it is intentionally not a public endpoint. One Google account maps to one Discord account and each Discord account maps to at most one Google account. Do not accept identity claims from an unverified requester. To revoke:

```sh
python -m web.admin revoke SUPABASE_USER_UUID --by OWNER_IDENTIFIER
```

To move a Discord account to another Google account, revoke the old one first, then approve the new one. Users can click **Check approval again** after approval. Revocation blocks subsequent API requests, including previously issued access tokens. The mapping stores current approval metadata; it is not an immutable audit trail.

Reference: [Supabase Google setup](https://supabase.com/docs/guides/auth/social-login/auth-google).

## Test SSO

Set `SSO_MODE=dummy` and `WEB_SECRET_KEY` to show **Continue with SSO**. It performs a real start → redirect → callback round trip, but it does not check who anyone is: any well-formed email is accepted. For that reason its sessions reach `GET /api/me` and nothing else. The server refuses them on every data endpoint before touching the database, and the browser shows the sample workspace. Any other `SSO_MODE` value, or a short secret, leaves SSO off.

To add a real provider, implement the interface in `web/sso.py` (`start`, `callback`, `verify`), return the provider's URL from `start`, and enforce one-time codes in `callback`. Then decide how its verified identities map to `dashboard.accounts`, and only then lift the sample-data restriction in `web/app.py`. The browser code already follows whatever URL `start` returns.

## Production hosting

For AWS, Cloudflare, or a home server, use the deploy command in [hosting](hosting.md), which also covers Vercel. To run the image yourself:

Build with `docker build -f Dockerfile.web -t drophunter-web .` and deploy behind an HTTPS reverse proxy on port 8080. The container runs as a non-root user with Uvicorn, which serves the dashboard and the [MCP endpoint](mcp.md). Configure health checks against `/healthz`; this is process liveness, not database readiness. Nothing is created in a cloud account until you run a deploy.

The API applies a basic per-process limit of 120 authenticated requests/minute/account. Put a shared rate limit at the reverse proxy for internet deployment, particularly before Supabase token verification and game-search calls. The process-local limiter is not a global abuse-prevention service. Search makes one bounded ITAD request; sweeps retain retry behavior. Tokens are kept by the Supabase browser client, so maintain the bundled-script CSP and do not add untrusted scripts. Configure Google as the only enabled sign-in method for dashboard users; approval remains required regardless of provider configuration.

## Checks and release

```sh
pip install -r requirements.txt -r requirements-dev.txt -r requirements-web.txt
python -m pytest -q
ruff check .
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run test:e2e
```

Database tests require a **disposable** `TEST_DATABASE_URL`. Never point tests at production. CI creates PostgreSQL 17 and tests public and drophunter schemas. Browser tests run the built app with no live credentials and use sample data. Real Google consent/callback and production identity linking require a configured project and user-assisted sign-in; they cannot be proven by demo tests.

Rollback: redeploy the previous web image or stop the web service. Keep the additive approval table/indexes; the existing tracker does not depend on them. Revoke dashboard approvals if suspending web access. Do not roll back by deleting production game/history tables.
