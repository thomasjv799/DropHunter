# AI assistants (MCP)

[Back to the README](../README.md) · [Dashboard setup](dashboard.md) · [Hosting](hosting.md)

The production web server also answers at `https://<DOMAIN>/mcp`, a [Model Context Protocol](https://modelcontextprotocol.io) endpoint. Claude Code and other MCP apps can use it to read one person's watchlist, and to change it if that person allows it. People connect an app by signing in (OAuth) or with a token. It has no extra service, port, or setting, and works on every [hosting target](hosting.md).

## Turn it on

1. Back up the database. The [dashboard migration](dashboard.md#apply-the-additive-migration) must already be applied; without it this one stops with `schema "dashboard" does not exist` and changes nothing. Then create the token and connected-app tables, which does not touch tracked items:

   ```sh
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261224213000_mcp_tokens.sql
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261227090000_mcp_oauth.sql
   ```

2. Deploy with `infra/deploy <target> up`.

Signing in also needs `WEB_SECRET_KEY` (32 characters or more), which game search already uses, and the [Google sign-in](dashboard.md#google-setup-and-first-account) of the dashboard. Google and Supabase need no new redirect address.

Without the migrations the dashboard works as before, `/mcp` answers 503 to any well-formed token, and Settings says assistant access isn't set up.

## Connect an app

### By signing in

Give the app the address `https://<DOMAIN>/mcp` and nothing else. It opens DropHunter in the browser, where you sign in with Google and choose **Read only** or **Read and change**.

- **Claude Code:** `claude mcp add --transport http drophunter https://<DOMAIN>/mcp`, then `/mcp` to sign in.
- **Claude on the web, desktop, or phone:** add a custom connector with that address. Leave the client ID and secret empty. Claude [connects from Anthropic's servers](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), so this needs a public address on port 443. It cannot reach a [private Tailscale address](hosting.md#self-hosted); Claude Code on your own device can.

The person must already have an approved dashboard account. **Settings → AI assistants** lists connected apps and disconnects them. An app stays connected until it goes unused for 30 days.

### With a token

For apps and scripts that can't sign in. In the dashboard, open **Settings → AI assistants**, name a token, choose its access and expiry, and copy it. It is shown once. For Claude Code:

```sh
claude mcp add --transport http drophunter https://<DOMAIN>/mcp --header "Authorization: Bearer <TOKEN>"
```

Any other app needs the address, the Streamable HTTP transport, and that `Authorization` header.

## Tools

| Tool | Access | Does |
|---|---|---|
| `watchlist_summary` | Read | Counts, stale prices, last check times |
| `list_games`, `list_watches` | Read | Tracked items with latest price and target |
| `game_price_history` | Read | Recorded prices for 7, 30, or 90 days |
| `recent_alerts` | Read | Last 50 alerts |
| `check_game_price` | Read | Live store prices and all-time low for any PC game |
| `track_game`, `set_game_target`, `untrack_game` | Change | Manage games (100-game limit applies) |
| `set_watch_target`, `untrack_watch` | Change | Manage watches; adding one still needs the Discord bot |

Removing an item also deletes its price history. Those tools are marked destructive so that apps can ask first, but whether they do is up to the app. Prefer read-only tokens.

## Security

- Tokens are 256-bit random values. Only a SHA-256 hash is stored, with an expiry of 30, 90, or 365 days and at most 10 per account.
- Every request rechecks the token, dashboard approval, and the Discord allowlist, so revoking any of them takes effect on the next request. Approving an account again also brings back its unexpired tokens.
- The user comes from the token, never from the model. Read-only tokens are served without the changing tools.
- A token works only at `/mcp`. It cannot open the dashboard API, create more tokens, or approve apps.
- Signing in follows OAuth 2.1: PKCE (S256) is required, codes last one minute and work once, access tokens last an hour, and refresh tokens are replaced on every use. Using an old code or refresh token again while it is still valid disconnects the app. Refresh tokens allow 30 seconds for retries.
- Apps register themselves and choose their own names, so the consent page also shows where the user will be sent. Access is read only unless the user picks more. Return addresses must match the registration exactly, except for the port of an app on the user's own computer.
- A client ID is the app's registration, signed with `WEB_SECRET_KEY`, so registering stores nothing. After that key is replaced, connected apps keep working, but an app that wants to sign in again must be removed and added again.
- The server's address comes from the `Host` header, so the proxy must pass it on unchanged. All [hosting targets](hosting.md) do.
- Requests from web pages on other origins are refused. Bodies are limited to 64 KB and each account to 120 requests a minute per container; add a shared limit at the proxy for wider use.
- Errors and logs name the kind of failure only, not database or API details.

### OAuth endpoints

| Path | Purpose |
|---|---|
| `/.well-known/oauth-protected-resource/mcp` | Which server signs people in (RFC 9728); `/mcp` names it in its 401 answer |
| `/.well-known/oauth-authorization-server` | The addresses below (RFC 8414) |
| `/register` | Dynamic client registration (RFC 7591); public clients only |
| `/authorize` | Sign-in and consent page |
| `/token`, `/revoke` | Exchange, refresh, and revoke (RFC 7009) |

Scopes are `watchlist:read` and `watchlist:write`. Client ID metadata documents are not supported. These endpoints have no rate limit of their own; add one at the proxy.

## How it runs

`uvicorn web.asgi:create_app --factory` serves the Flask dashboard and `/mcp` from one process. The MCP library loads on the first authenticated `/mcp` request, so it does not slow down starting the dashboard; that first request takes a few seconds longer on a small host. `/mcp` keeps no sessions, so any container can answer any request.

The process opens at most 10 database connections. That leaves room in Supabase's default 15-connection session pool for the bot and the price checks, so check the pool size before running several containers.

`flask run` in [local development](dashboard.md#local-development) has no `/mcp`. Use this instead:

```sh
uvicorn web.asgi:create_app --factory --port 8081
```
