"""The MCP endpoint over real HTTP, through the official client."""

import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import Mock
from uuid import UUID, uuid4

import httpx2
import psycopg2
import pytest
import requests
import uvicorn
from mcp.client import Client
from mcp.client.streamable_http import streamable_http_client

from web import mcp_server
from web.asgi import create_app
from web.mcp_tokens import ACCESS, CODE, REFRESH, hash_token, new_token

USER = "123456789012345678"
GAME = UUID("0b0c9e5e-7a0e-4f0c-9d55-111111111111")
READ_TOKEN, WRITE_TOKEN = new_token(), new_token()
READ_TOOLS = {
    "watchlist_summary",
    "list_games",
    "game_price_history",
    "list_watches",
    "recent_alerts",
    "check_game_price",
}
WRITE_TOOLS = {
    "track_game",
    "set_game_target",
    "untrack_game",
    "set_watch_target",
    "untrack_watch",
}


@pytest.fixture
def server():
    accounts = {
        hash_token(READ_TOKEN): {"discord_id": USER, "can_write": False},
        hash_token(WRITE_TOKEN): {"discord_id": USER, "can_write": True},
    }
    repo = Mock()
    repo.token_account.side_effect = accounts.get
    repo.list_games.return_value = {
        "items": [
            {
                "id": GAME,
                "title": "Hades",
                "price": Decimal("499.50"),
                "fetched_at": datetime(2026, 12, 1, tzinfo=timezone.utc),
            }
        ],
        "total": 1,
    }
    repo.grant_account.return_value = None
    app = create_app(repository=repo, verifier=Mock(side_effect=AssertionError("not for MCP")))
    with serve(app) as url:
        yield url, repo


@contextmanager
def serve(app):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    running = uvicorn.Server(uvicorn.Config(app, port=port, log_level="warning"))
    thread = threading.Thread(target=running.run)
    thread.start()
    while not running.started:
        assert thread.is_alive()
        time.sleep(0.01)
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        running.should_exit = True
        thread.join()


async def with_client(url, token, action, mode="auto"):
    headers = {"Authorization": "Bearer " + token}
    async with httpx2.AsyncClient(headers=headers) as http:
        async with Client(
            streamable_http_client(url + "/mcp", http_client=http), mode=mode
        ) as client:
            return await action(client)


async def call(url, token, name, arguments=None, mode="auto"):
    return await with_client(url, token, lambda c: c.call_tool(name, arguments or {}), mode)


def rpc(url, token=READ_TOKEN, method="tools/list", **headers):
    return requests.post(
        url + "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": method},
        headers={
            "Accept": "application/json, text/event-stream",
            **({"Authorization": "Bearer " + token} if token else {}),
            **headers,
        },
        timeout=5,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["auto", "legacy"])
async def test_both_protocol_generations_list_and_call(server, mode):
    url, repo = server
    tools = await with_client(url, READ_TOKEN, lambda c: c.list_tools(), mode)
    assert {t.name for t in tools.tools} == READ_TOOLS
    assert all(t.annotations.read_only_hint and t.description for t in tools.tools)
    assert not any("user" in t.input_schema["properties"] for t in tools.tools)
    result = await call(url, READ_TOKEN, "list_games", {"query": " had "}, mode)
    assert not result.is_error
    assert result.structured_content["items"] == [
        {
            "id": str(GAME),
            "title": "Hades",
            "price": 499.5,
            "fetched_at": "2026-12-01T00:00:00+00:00",
        }
    ]
    repo.list_games.assert_called_once_with(USER, "had", "all", "name", 1, 25)


@pytest.mark.asyncio
async def test_read_only_tokens_cannot_change_anything(server):
    url, repo = server
    for name in WRITE_TOOLS:
        result = await call(url, READ_TOKEN, name, {"game_id": str(GAME), "target_price": 1})
        assert result.is_error and "Unknown tool" in result.content[0].text
    repo.update_game.assert_not_called()
    repo.remove_game.assert_not_called()
    tools = await with_client(url, WRITE_TOKEN, lambda c: c.list_tools())
    assert {t.name for t in tools.tools} == READ_TOOLS | WRITE_TOOLS
    removing = {t.name for t in tools.tools if t.annotations.destructive_hint}
    assert removing == {"untrack_game", "untrack_watch"}


@pytest.mark.asyncio
async def test_changes_apply_to_the_token_owner(server):
    url, repo = server
    # A model that supplies an identity cannot make it count.
    args = {"game_id": str(GAME), "target_price": 450, "user": "999999999999999999"}
    assert not (await call(url, WRITE_TOKEN, "set_game_target", args)).is_error
    repo.update_game.assert_called_once_with(USER, str(GAME), 450.0)
    args = {"game_id": str(GAME), "target_price": None}
    assert not (await call(url, WRITE_TOKEN, "set_game_target", args)).is_error
    assert repo.update_game.call_args.args == (USER, str(GAME), None)
    repo.remove_game.return_value = False
    missing = await call(url, WRITE_TOKEN, "untrack_game", {"game_id": str(uuid4())})
    assert missing.is_error and "not found" in missing.content[0].text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "name,arguments",
    [
        ("set_game_target", {"game_id": "1; DROP", "target_price": 5}),
        ("set_game_target", {"game_id": str(GAME), "target_price": -1}),
        ("set_game_target", {"game_id": str(GAME)}),
        ("set_watch_target", {"watch_id": str(GAME), "target_price": 0}),
        ("list_games", {"limit": 500}),
        ("game_price_history", {"game_id": str(GAME), "days": 9999}),
    ],
)
async def test_bad_arguments_never_reach_the_database(server, name, arguments):
    url, repo = server
    assert (await call(url, WRITE_TOKEN, name, arguments)).is_error
    assert {c[0] for c in repo.method_calls} == {"token_account"}


@pytest.mark.asyncio
async def test_tracking_and_live_prices_use_the_matched_title(server, monkeypatch):
    url, repo = server
    lookup = {
        "search_game": lambda title: {"id": "itad-1", "title": "Hades II"},
        "get_all_prices": lambda ident: [{"store": "Steam", "price": 999.0}] * 12,
        "get_historical_low": lambda ident: 750.0,
    }
    for name, fn in lookup.items():
        monkeypatch.setattr(mcp_server, name, Mock(__wrapped__=fn))
    repo.add_game.return_value = {"id": GAME}
    added = await call(url, WRITE_TOKEN, "track_game", {"title": "hades 2", "target_price": 800})
    assert added.structured_content == {
        "id": str(GAME),
        "title": "Hades II",
        "already_tracked": False,
    }
    repo.add_game.assert_called_once_with(USER, "Hades II", "itad-1", 800.0)
    result = await call(url, READ_TOKEN, "check_game_price", {"title": "hades 2"})
    live = result.structured_content
    assert (live["title"], live["historical_low"], len(live["prices"])) == ("Hades II", 750.0, 10)
    repo.add_game.side_effect = ValueError("You can track up to 100 games.")
    full = await call(url, WRITE_TOKEN, "track_game", {"title": "hades 2"})
    assert full.is_error and "up to 100 games" in full.content[0].text


@pytest.mark.asyncio
async def test_failures_leak_nothing(server, caplog, monkeypatch):
    url, repo = server
    repo.summary.side_effect = psycopg2.OperationalError("host=db.secret password=hunter2")
    monkeypatch.setattr(
        mcp_server,
        "search_game",
        Mock(__wrapped__=Mock(side_effect=requests.HTTPError("https://itad/?key=hunter2"))),
    )
    for name, arguments in (("watchlist_summary", {}), ("check_game_price", {"title": "Hades"})):
        result = await call(url, READ_TOKEN, name, arguments)
        assert result.is_error and "temporarily unavailable" in result.content[0].text
        assert "hunter2" not in str(result)
    assert "OperationalError" in caplog.text and "hunter2" not in caplog.text


@pytest.mark.parametrize(
    "token",
    [None, "junk", "dhmcp_short", "a.jwt.token", "dhoat_x", new_token(REFRESH), new_token(CODE)],
)
def test_malformed_tokens_are_refused_without_a_query(server, token, monkeypatch):
    url, repo = server
    monkeypatch.setenv("WEB_SECRET_KEY", "")
    response = rpc(url, token)
    assert response.status_code == 401
    assert response.headers["WWW-Authenticate"] == "Bearer"
    repo.token_account.assert_not_called()
    repo.grant_account.assert_not_called()


def test_refusals_point_to_sign_in(server, monkeypatch):
    url, repo = server
    monkeypatch.setenv("WEB_SECRET_KEY", "test-signing-secret-of-enough-length")
    metadata = f'resource_metadata="{url}/.well-known/oauth-protected-resource/mcp"'
    assert rpc(url, None).headers["WWW-Authenticate"] == "Bearer " + metadata
    expired = rpc(url, new_token(ACCESS))
    assert expired.status_code == 401
    assert expired.headers["WWW-Authenticate"] == 'Bearer error="invalid_token", ' + metadata
    assert requests.get(metadata.split('"')[1], timeout=5).json()["resource"] == url + "/mcp"
    repo.grant_account.return_value = {"discord_id": USER, "can_write": False}
    assert rpc(url, new_token(ACCESS)).status_code == 200


def test_unknown_or_revoked_token_is_refused(server):
    url, repo = server
    assert rpc(url).status_code == 200
    repo.token_account.side_effect = lambda _: None  # Revoked between two requests.
    assert rpc(url).status_code == 401
    assert rpc(url, new_token()).status_code == 401


def test_only_same_origin_pages_may_call(server):
    url, repo = server
    assert rpc(url, Origin="https://evil.example").status_code == 403
    assert rpc(url, Origin="null").status_code == 403
    assert rpc(url, Origin="http://[").status_code == 403
    repo.token_account.assert_not_called()
    assert rpc(url, Origin=url).status_code == 200


def test_transport_limits(server):
    url, repo = server
    auth = {"Authorization": "Bearer " + READ_TOKEN}
    assert requests.get(url + "/mcp", headers=auth, timeout=5).status_code == 405
    big = requests.post(url + "/mcp", data=b"x" * 70000, headers=auth, timeout=5)
    assert big.status_code == 413
    repo.token_account.side_effect = psycopg2.OperationalError("password=hunter2")
    down = rpc(url)
    assert down.status_code == 503 and "hunter2" not in down.text


def test_rate_limit_is_per_user(server):
    url, _ = server
    with requests.Session() as http:
        codes = [
            http.get(
                url + "/mcp", headers={"Authorization": "Bearer " + READ_TOKEN}, timeout=5
            ).status_code
            for _ in range(121)
        ]
    assert codes[:120] == [405] * 120 and codes[120] == 429
    assert rpc(url, WRITE_TOKEN).status_code == 429  # A second token adds no allowance.


def test_dashboard_is_served_next_to_it(server):
    url, repo = server
    assert requests.get(url + "/healthz", timeout=5).json() == {"status": "ok"}
    page = requests.get(url + "/api/games", timeout=5)
    assert page.status_code == 401 and "script-src 'self'" in page.headers[
        "Content-Security-Policy"
    ]
    # An MCP token is no dashboard session, and is never sent to the sign-in service.
    auth = {"Authorization": "Bearer " + WRITE_TOKEN}
    assert requests.get(url + "/api/games", headers=auth, timeout=5).status_code == 401
    assert requests.post(url + "/api/tokens", json={}, headers=auth, timeout=5).status_code == 401
    repo.add_token.assert_not_called()


def test_starting_the_dashboard_does_not_load_the_mcp_library():
    # It more than doubles start-up time, which a sleeping container pays on every wake-up.
    code = "import sys, web.asgi; web.asgi.create_app(); sys.exit('mcp' in sys.modules)"
    root = Path(__file__).resolve().parents[1]
    assert subprocess.run([sys.executable, "-c", code], cwd=root, timeout=30).returncode == 0


def test_parallel_first_requests_share_one_load(server, monkeypatch):
    url, _ = server
    build = Mock(side_effect=mcp_server.build_server)
    monkeypatch.setattr(mcp_server, "build_server", build)
    assert rpc(url, "junk").status_code == 401
    build.assert_not_called()  # Strangers cannot trigger the load.
    with ThreadPoolExecutor(8) as pool:
        codes = list(pool.map(lambda _: rpc(url).status_code, range(8)))
    assert codes == [200] * 8
    assert [call.args[1] for call in build.call_args_list] == [False, True]


def test_a_failed_load_is_retried(server, monkeypatch):
    url, _ = server
    with monkeypatch.context() as patch:
        patch.setattr(mcp_server, "build_server", Mock(side_effect=RuntimeError("hunter2")))
        failed = rpc(url)
        assert failed.status_code == 503 and "hunter2" not in failed.text
        assert requests.get(url + "/healthz", timeout=5).status_code == 200
    assert rpc(url).status_code == 200
