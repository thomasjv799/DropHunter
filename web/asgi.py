"""Production entry point: the dashboard, plus an MCP endpoint at /mcp.

Run with: uvicorn web.asgi:create_app --factory
"""

import logging
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

import anyio
from a2wsgi import WSGIMiddleware
from starlette.applications import Starlette
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route

from web.app import RateLimiter
from web.app import create_app as create_dashboard
from web.auth import AuthError
from web.mcp_server import SCOPE_KEY, build_server, http_app
from web.mcp_tokens import hash_token, well_formed
from web.repository import Repository

logger = logging.getLogger("drophunter.mcp")
# Database connections per worker process. Two workers stay within Supabase's
# default session pool of 15.
DASHBOARD_THREADS, MCP_THREADS = 4, 3


class McpEndpoint:
    """Authenticates a request, then hands it to the server for that token's access level."""

    def __init__(self, repo):
        self.repo, self.limits = repo, RateLimiter()
        self.threads = anyio.CapacityLimiter(MCP_THREADS)
        self.apps = {
            can_write: http_app(build_server(repo, can_write, self.threads))
            for can_write in (False, True)
        }

    async def authenticate(self, headers):
        origins = headers.getlist("origin")
        # Browsers always send Origin. Only pages served by this host may call the endpoint.
        if origins and [urlsplit(o).netloc for o in origins] != [headers.get("host")]:
            raise AuthError("Origin not allowed.", 403)
        scheme, _, token = headers.get("authorization", "").partition(" ")
        token = token.strip()
        account = None
        if scheme.lower() == "bearer" and well_formed(token):
            account = await anyio.to_thread.run_sync(
                self.repo.token_account, hash_token(token), limiter=self.threads
            )
        if not account:
            raise AuthError("A valid DropHunter MCP token is required.")
        self.limits.check(account["discord_id"])
        return account

    async def __call__(self, scope, receive, send):
        try:
            account = await self.authenticate(Headers(scope=scope))
        except AuthError as exc:
            status, message = exc.status, str(exc)
        except Exception as exc:
            logger.error("MCP sign-in failed (%s)", type(exc).__name__)
            status, message = 503, "Service temporarily unavailable. Please retry."
        else:
            app = self.apps[account["can_write"]]
            await app({**scope, SCOPE_KEY: account["discord_id"]}, receive, send)
            return
        extra = {401: {"WWW-Authenticate": "Bearer"}, 429: {"Retry-After": "60"}}
        await JSONResponse(
            {"error": message},
            status,
            {"Cache-Control": "no-store", **extra.get(status, {})},
        )(scope, receive, send)


def create_app(repository=None, verifier=None):
    repo = repository or Repository()
    dashboard = create_dashboard(repository=repo, verifier=verifier)
    mcp = McpEndpoint(repo)

    @asynccontextmanager
    async def lifespan(_):
        read, write = mcp.apps.values()
        async with read.router.lifespan_context(read), write.router.lifespan_context(write):
            yield

    return Starlette(
        routes=[
            Route("/mcp", mcp),
            Mount("/", WSGIMiddleware(dashboard, workers=DASHBOARD_THREADS)),
        ],
        lifespan=lifespan,
    )
