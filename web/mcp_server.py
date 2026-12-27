"""MCP tools over one user's watchlist. The caller's identity never comes from the model."""

import functools
import inspect
import logging
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

import anyio
import requests
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp_types import ToolAnnotations
from pydantic import Field

from utils.itad import get_all_prices, get_historical_low, search_game
from web.app import target_value

logger = logging.getLogger("drophunter.mcp")
SCOPE_KEY = "drophunter.user"  # Set by web.asgi once the token has been verified.
INSTRUCTIONS = (
    "DropHunter tracks PC game and watch prices for one person and alerts them on Discord. "
    "All prices are Indian rupees (INR). Stored prices come from checks that run about every 12 "
    "hours, so mention fetched_at when freshness matters; check_game_price is live. Tools that "
    "change something take ids from list_games or list_watches."
)

Title = Annotated[str, Field(min_length=2, max_length=150, description="Game title")]
Price = Annotated[float, Field(ge=0, le=1_000_000, description="Price in INR")]
READ = ToolAnnotations(read_only_hint=True, open_world_hint=False)
READ_LIVE = ToolAnnotations(read_only_hint=True, open_world_hint=True)
SAVE = ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=True)
REMOVE = ToolAnnotations(read_only_hint=False, destructive_hint=True, idempotent_hint=True)


def plain(value):
    """Database values as JSON types."""
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, list):
        return [plain(v) for v in value]
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value) if isinstance(value, UUID) else value


def find_game(title):
    # __wrapped__ skips the sweep's retries: one bounded lookup per request, as on the dashboard.
    match = search_game.__wrapped__(title.strip())
    if not match:
        raise ToolError("No matching PC game found.")
    return match


def build_server(repo, can_write, limiter):
    """Read-only tokens get a server without the changing tools, so they are neither listed
    nor callable."""
    server = MCPServer(
        "drophunter",
        title="DropHunter",
        instructions=INSTRUCTIONS,
        log_level=None,
        subscriptions=False,  # Nothing here pushes updates; do not hold connections open.
    )

    def tool(annotations):
        def register(fn):
            @functools.wraps(fn)
            async def run(ctx, **arguments):
                user = ctx.request_context.request.scope[SCOPE_KEY]
                try:
                    return plain(
                        await anyio.to_thread.run_sync(
                            functools.partial(fn, user, **arguments), limiter=limiter
                        )
                    )
                except ToolError:
                    raise
                except ValueError as exc:
                    raise ToolError(str(exc)) from None
                except Exception as exc:
                    # Messages can hold connection details or the ITAD key: log the type only.
                    logger.error("Tool %s failed (%s)", fn.__name__, type(exc).__name__)
                    source = "Price lookup" if isinstance(exc, requests.RequestException) else "It"
                    raise ToolError(f"{source} is temporarily unavailable. Try again.") from None

            # The SDK reads the signature: `user` becomes the injected context.
            run.__annotations__ = {**fn.__annotations__, "ctx": Context}
            run.__signature__ = _with_context(fn)
            server.tool(annotations=annotations)(run)
            return fn

        return register

    @tool(READ)
    def watchlist_summary(user) -> dict[str, Any]:
        """Counts of tracked games, how many are at target or stale, and when the price
        checks last ran."""
        return {**repo.summary(user), "checks": repo.job_status()}

    @tool(READ)
    def list_games(
        user,
        query: Annotated[str, Field(max_length=150, description="Part of a title")] = "",
        status: Annotated[
            Literal["all", "deal", "watching", "unknown"],
            Field(description="deal: at or below target. unknown: no price recorded yet."),
        ] = "all",
        sort: Annotated[
            Literal["name", "price", "gap"], Field(description="gap: closest to target first")
        ] = "name",
        page: Annotated[int, Field(ge=1, le=10000)] = 1,
        limit: Annotated[int, Field(ge=1, le=50)] = 25,
    ) -> dict[str, Any]:
        """Tracked games with their latest recorded price, store and target. A null
        target_price means alerts are sent at a historical low."""
        return repo.list_games(user, query.strip(), status, sort, page, limit)

    @tool(READ)
    def game_price_history(
        user, game_id: UUID, days: Literal[7, 30, 90] = 30
    ) -> dict[str, Any]:
        """Prices recorded for one tracked game, oldest first."""
        game = repo.game(user, str(game_id))
        if not game:
            raise ToolError("Game not found. Use an id from list_games.")
        return {"game": game, "points": repo.history(user, str(game_id), days)}

    @tool(READ)
    def list_watches(user) -> dict[str, Any]:
        """Tracked wristwatches with their latest recorded price and target."""
        return {"items": repo.watches(user)}

    @tool(READ)
    def recent_alerts(user) -> dict[str, Any]:
        """The latest price alerts sent to the user, newest first (up to 50)."""
        return {"items": repo.activity(user)}

    @tool(READ_LIVE)
    def check_game_price(user, title: Title) -> dict[str, Any]:
        """Live store prices and the all-time low for any PC game, tracked or not. Uses the
        closest title match, so check the returned title."""
        match = find_game(title)
        return {
            "title": match["title"],
            "prices": get_all_prices.__wrapped__(match["id"])[:10],
            "historical_low": get_historical_low.__wrapped__(match["id"]),
        }

    if not can_write:
        return server

    @tool(SAVE)
    def track_game(user, title: Title, target_price: Price | None = None) -> dict[str, Any]:
        """Start tracking a PC game. Uses the closest title match, so tell the user which title
        was added. Without a target_price, alerts are sent at a historical low. A game that is
        already tracked is left unchanged."""
        target = target_value({"target_price": target_price})
        match = find_game(title)
        added = repo.add_game(user, match["title"], match["id"], target)
        return {
            "id": added["id"],
            "title": match["title"],
            "already_tracked": bool(added.get("existing")),
        }

    @tool(SAVE)
    def set_game_target(user, game_id: UUID, target_price: Price | None) -> dict[str, Any]:
        """Change a tracked game's target. null switches to historical-low alerts."""
        if not repo.update_game(user, str(game_id), target_value({"target_price": target_price})):
            raise ToolError("Game not found. Use an id from list_games.")
        return {"ok": True}

    @tool(REMOVE)
    def untrack_game(user, game_id: UUID) -> dict[str, Any]:
        """Stop tracking a game and delete its recorded price history. Cannot be undone, so
        confirm with the user first."""
        if not repo.remove_game(user, str(game_id)):
            raise ToolError("Game not found. Use an id from list_games.")
        return {"ok": True}

    @tool(SAVE)
    def set_watch_target(user, watch_id: UUID, target_price: Price) -> dict[str, Any]:
        """Change a tracked wristwatch's target, which must be above zero."""
        target = target_value({"target_price": target_price})
        if not target:
            raise ToolError("A target price above ₹0 is required.")
        if not repo.update_watch(user, str(watch_id), target):
            raise ToolError("Watch not found. Use an id from list_watches.")
        return {"ok": True}

    @tool(REMOVE)
    def untrack_watch(user, watch_id: UUID) -> dict[str, Any]:
        """Stop tracking a wristwatch and delete its recorded price history. Cannot be undone,
        so confirm with the user first."""
        if not repo.remove_watch(user, str(watch_id)):
            raise ToolError("Watch not found. Use an id from list_watches.")
        return {"ok": True}

    return server


def _with_context(fn):
    """fn's signature with its first parameter (`user`) replaced by the request context."""
    signature = inspect.signature(fn)
    _, *rest = signature.parameters.values()
    context = inspect.Parameter(
        "ctx", inspect.Parameter.POSITIONAL_OR_KEYWORD, annotation=Context
    )
    return signature.replace(parameters=[context, *rest])


def http_app(server):
    """Stateless, so any worker or replica can answer any request."""
    return server.streamable_http_app(
        stateless_http=True,
        json_response=True,
        max_request_body_size=64 * 1024,
        # web.asgi checks Origin; the reverse proxy decides which hosts reach the app.
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
    )
