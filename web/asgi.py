"""Production entry point: the dashboard, plus an MCP endpoint at /mcp.

Run with: uvicorn web.asgi:create_app --factory
"""

import logging
from contextlib import asynccontextmanager

import anyio
from a2wsgi import WSGIMiddleware
from starlette.applications import Starlette
from starlette.datastructures import Headers
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route

from web.app import RateLimiter
from web.app import create_app as create_dashboard
from web.auth import AuthError
from web.mcp_tokens import ACCESS, SCOPE_KEY, hash_token, well_formed
from web.oauth import challenge
from web.repository import Repository

logger = logging.getLogger("drophunter.mcp")
# Each thread uses at most one database connection. Ten leaves room in Supabase's default
# session pool of 15 for the bot and the price checks.
DASHBOARD_THREADS, MCP_THREADS = 6, 4


class McpEndpoint:
    """Authenticates a request, then hands it to the server for that token's access level.

    The MCP library loads on first use. It is the slowest part of starting up, and a container
    that sleeps when idle mostly wakes to show the dashboard.
    """

    def __init__(self, repo):
        self.repo, self.limits = repo, RateLimiter()
        self.threads = anyio.CapacityLimiter(MCP_THREADS)
        self.loading, self.servers, self.tasks = anyio.Lock(), None, None

    @asynccontextmanager
    async def lifespan(self, _):
        async with anyio.create_task_group() as self.tasks:
            yield
            self.tasks.cancel_scope.cancel()

    def build(self):
        from web.mcp_server import build_server, http_app

        return [http_app(build_server(self.repo, write, self.threads)) for write in (False, True)]

    async def serve(self, *, task_status):
        """Runs both servers until shutdown."""
        read, write = await anyio.to_thread.run_sync(self.build)
        async with read.router.lifespan_context(read), write.router.lifespan_context(write):
            task_status.started({False: read, True: write})
            await anyio.sleep_forever()

    async def server_for(self, account):
        async with self.loading:  # Requests that arrive meanwhile wait for the same load.
            if not self.servers:
                self.servers = await self.tasks.start(self.serve)
        return self.servers[account["can_write"]]

    async def authenticate(self, headers):
        origins = headers.getlist("origin")
        # Browsers send Origin with every POST. Only pages served by this host may call.
        if origins and [o.partition("://")[2] for o in origins] != [headers.get("host")]:
            raise AuthError("Origin not allowed.", 403)
        scheme, _, token = headers.get("authorization", "").partition(" ")
        token = token.strip()
        account = lookup = None
        if scheme.lower() == "bearer":
            if well_formed(token):
                lookup = self.repo.token_account
            elif well_formed(token, ACCESS):
                lookup = self.repo.grant_account
        if lookup:
            account = await anyio.to_thread.run_sync(
                lookup, hash_token(token), limiter=self.threads
            )
        if not account:
            raise AuthError("Sign in to DropHunter, or use a valid DropHunter MCP token.")
        self.limits.check(account["discord_id"])
        return account

    async def __call__(self, scope, receive, send):
        headers = Headers(scope=scope)
        try:
            account = await self.authenticate(headers)
            server = await self.server_for(account)
        except AuthError as exc:
            status, message = exc.status, str(exc)
        except Exception as exc:
            logger.error("MCP request failed (%s)", type(exc).__name__)
            status, message = 503, "Service temporarily unavailable. Please retry."
        else:
            await server({**scope, SCOPE_KEY: account["discord_id"]}, receive, send)
            return
        sign_in = challenge(headers.get("host"), rejected="authorization" in headers)
        extra = {401: {"WWW-Authenticate": sign_in}, 429: {"Retry-After": "60"}}
        await JSONResponse(
            {"error": message},
            status,
            {"Cache-Control": "no-store", **extra.get(status, {})},
        )(scope, receive, send)


def create_app(repository=None, verifier=None):
    repo = repository or Repository()
    dashboard = create_dashboard(repository=repo, verifier=verifier)
    mcp = McpEndpoint(repo)
    # AWS's load balancer does not compress, so the dashboard does it on every host.
    pages = GZipMiddleware(WSGIMiddleware(dashboard, workers=DASHBOARD_THREADS), compresslevel=6)

    return Starlette(
        routes=[Route("/mcp", mcp), Mount("/", pages)],
        lifespan=mcp.lifespan,
    )
