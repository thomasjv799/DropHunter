"""Real PostgreSQL authorization and 100-game query contracts (CI disposable DB)."""

import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx2
import psycopg2
import pytest
import requests
from mcp.client import Client
from mcp.client.auth import OAuthClientProvider
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.auth import AuthorizationCodeResult, OAuthClientMetadata

from tests.test_mcp import READ_TOOLS, WRITE_TOOLS, rpc, serve
from web import admin
from web.asgi import create_app
from web.mcp_tokens import hash_token
from web.repository import Repository

pytestmark = pytest.mark.skipif(not os.environ.get("TEST_DATABASE_URL"), reason="No test Postgres")
ROOT = Path(__file__).resolve().parents[1]
OWNER = "111111111111111111"
OTHER = "222222222222222222"


@pytest.fixture(params=["public", "drophunter"])
def repo(request, monkeypatch):
    schema = request.param
    dsn = os.environ["TEST_DATABASE_URL"]
    conn = psycopg2.connect(dsn)
    conn.autocommit = True
    with conn.cursor() as cur:
        base = "db/schema.sql" if schema == "public" else "db/migrations/001_drophunter_schema.sql"
        cur.execute((ROOT / base).read_text())
        cur.execute(f"SET search_path TO {schema}")
        cur.execute((ROOT / "db/migrations/20260915180826_cloud_notifications.sql").read_text())
        migration = (ROOT / "supabase/migrations/20260926121657_dashboard_access.sql").read_text()
        tokens = (ROOT / "supabase/migrations/20261224213000_mcp_tokens.sql").read_text()
        oauth = (ROOT / "supabase/migrations/20261227090000_mcp_oauth.sql").read_text()
        for sql in (migration, migration, tokens, tokens, oauth, oauth):
            cur.execute(sql)
        cur.execute(
            "INSERT INTO allowed_users (user_id) VALUES (%s),(%s) ON CONFLICT DO NOTHING",
            (OWNER, OTHER),
        )
    monkeypatch.setenv("DATABASE_URL", dsn)
    monkeypatch.setenv("DB_SCHEMA", schema)
    monkeypatch.setenv("OWNER_ID", OWNER)
    yield Repository()
    with conn.cursor() as cur:
        cur.execute("DELETE FROM games WHERE user_id IN (%s,%s)", (OWNER, OTHER))
        cur.execute("DELETE FROM ops.job_runs WHERE job_name LIKE 'drophunter.%'")
        cur.execute("DELETE FROM watches WHERE user_id IN (%s,%s)", (OWNER, OTHER))
        cur.execute("DELETE FROM allowed_users WHERE user_id IN (%s,%s)", (OWNER, OTHER))
        cur.execute("DELETE FROM dashboard.accounts WHERE discord_id IN (%s,%s)", (OWNER, OTHER))
    conn.close()


def test_scoped_pagination_and_history(repo):
    ids = []
    for i in range(100):
        ids.append(repo.add_game(OWNER, f"Game {i:03}", f"itad-{i}", 500)["id"])
    other = repo.add_game(OTHER, "Other secret game", "itad-secret", 99)["id"]
    assert repo.list_games(OWNER, page=10)["items"][-1]["title"] == "Game 099"
    assert repo.list_games(OWNER)["total"] == 100
    assert len(repo.list_games(OWNER)["items"]) == 10
    assert repo.list_games(OWNER, query="09")["total"] == 11
    with pytest.raises(ValueError, match="100"):
        repo.add_game(OWNER, "Over limit", "over-limit", 1)
    assert repo.add_game(OWNER, "Game 000", "itad-0", 999)["existing"] is True
    assert repo.game(OWNER, ids[0])["target_price"] == 500
    assert repo.game(OWNER, other) is None
    assert repo.update_game(OWNER, other, 1) is False
    assert repo.remove_game(OWNER, other) is False
    with repo.cursor() as cur:
        for game in (ids[0], other):
            cur.execute(
                """INSERT INTO price_history
                (game_id,price,regular_price,store,fetched_at) VALUES
                (%s,300,999,'Steam',now()),(%s,600,999,'GOG',now()-interval '45 days')""",
                (game, game),
            )
    assert len(repo.history(OWNER, ids[0], 30)) == 1
    assert len(repo.history(OWNER, ids[0], 90)) == 2
    assert repo.history(OWNER, other, 90) == []
    assert repo.list_games(OWNER, status="deal")["total"] == 1
    assert repo.summary(OWNER)["unknown"] == 99
    assert repo.summary(OWNER)["at_target"] == 1
    assert repo.list_games(OWNER, sort="price")["items"][0]["id"] == ids[0]
    assert repo.update_game(OWNER, ids[0], 200) is True
    assert repo.summary(OWNER)["at_target"] == 0


def test_account_revocation_and_private_mapping(repo):
    auth_id = str(uuid4())
    with repo.cursor() as cur:
        cur.execute(
            """INSERT INTO dashboard.accounts
            (auth_id,discord_id,approved,approved_by) VALUES (%s,%s,true,'test')""",
            (auth_id, OTHER),
        )
        cur.execute("SELECT relrowsecurity FROM pg_class WHERE oid='dashboard.accounts'::regclass")
        assert cur.fetchone()["relrowsecurity"] is True
    assert repo.account(auth_id)["discord_id"] == OTHER
    with repo.cursor() as cur:
        cur.execute("DELETE FROM allowed_users WHERE user_id=%s", (OTHER,))
    assert repo.account(auth_id) is None
    with repo.cursor() as cur:
        cur.execute("INSERT INTO allowed_users(user_id) VALUES (%s)", (OTHER,))
        cur.execute("UPDATE dashboard.accounts SET approved=false WHERE auth_id=%s", (auth_id,))
    assert repo.account(auth_id) is None


def test_email_save_cannot_restore_revoked_permission(repo):
    # The permission can disappear after API authentication but before saving settings.
    with repo.cursor() as cur:
        cur.execute("DELETE FROM allowed_users WHERE user_id=%s", (OTHER,))
    with pytest.raises(PermissionError):
        repo.set_email(OTHER, "person@example.com")
    with repo.cursor() as cur:
        cur.execute("SELECT 1 FROM allowed_users WHERE user_id=%s", (OTHER,))
        assert cur.fetchone() is None
    repo.set_email(OWNER, "owner@example.com")
    assert repo.settings(OWNER)["email"] == "owner@example.com"


def add_watch(repo, user, name, target=5000):
    with repo.cursor() as cur:
        cur.execute(
            "INSERT INTO watches (user_id,name,target_price) VALUES (%s,%s,%s) RETURNING id",
            (user, name, target),
        )
        return cur.fetchone()["id"]


def test_watch_changes_are_scoped_to_the_owner(repo):
    mine, other = add_watch(repo, OWNER, "Mine"), add_watch(repo, OTHER, "Theirs")
    assert repo.update_watch(OWNER, mine, 4000) is True
    assert repo.watches(OWNER)[0]["target_price"] == 4000
    assert repo.update_watch(OWNER, other, 1) is False
    assert repo.remove_watch(OWNER, other) is False
    assert [w["target_price"] for w in repo.watches(OTHER)] == [5000]
    assert repo.remove_watch(OWNER, mine) is True
    assert repo.remove_watch(OWNER, mine) is False
    assert repo.watches(OWNER) == []


def test_activity_merges_both_kinds_newest_first(repo):
    game = repo.add_game(OWNER, "Hades", "itad-hades", 500)["id"]
    watch = add_watch(repo, OWNER, "PRX")
    game_log = """INSERT INTO notifications_log (game_id,price,notified_at)
        VALUES (%s,%s,now()-%s*interval '1 hour')"""
    watch_log = """INSERT INTO watch_notifications_log (watch_id,price,seller,notified_at)
        VALUES (%s,%s,'Swiss Time House',now()-%s*interval '1 hour')"""
    with repo.cursor() as cur:
        cur.execute(game_log, (game, 300, 3))
        cur.execute(watch_log, (watch, 4500, 2))
        cur.execute(game_log, (game, 250, 1))
        cur.execute(game_log, (repo.add_game(OTHER, "Secret", "itad-s", 1)["id"], 1, 0))
        cur.execute(watch_log, (add_watch(repo, OTHER, "Secret"), 1, 0))
    items = repo.activity(OWNER)
    assert [(i["kind"], i["title"], i["price"]) for i in items] == [
        ("game", "Hades", 250),
        ("watch", "PRX", 4500),
        ("game", "Hades", 300),
    ]
    assert all(set(i) == {"kind", "title", "price", "notified_at"} for i in items)
    with repo.cursor() as cur:
        for hours in range(4, 34):
            cur.execute(game_log, (game, 300, hours))
            cur.execute(watch_log, (watch, 4500, hours))
    assert len(repo.activity(OWNER)) == 50


def test_job_status_is_the_latest_run_of_each_sweep(repo):
    assert repo.job_status() == {"games": None, "watches": None}
    with repo.cursor() as cur:
        for job, status, hours in (
            ("drophunter.games", "ok", 1),
            ("drophunter.games", "error", 13),
            ("drophunter.watches", "ok", 14),
            ("drophunter.watches", "error", 2),
            ("drophunter.other", "ok", 0),
        ):
            cur.execute(
                """INSERT INTO ops.job_runs
                (job_name,started_at,finished_at,status,error_text,counts) VALUES
                (%s,now()-interval '1 day',now()-%s*interval '1 hour',%s,'secret','{"n":7}')""",
                (job, hours, status),
            )
    status = repo.job_status()
    assert {k: v["status"] for k, v in status.items()} == {"games": "ok", "watches": "error"}
    assert status["games"]["finished_at"] > status["watches"]["finished_at"]
    assert all(set(v) == {"status", "finished_at"} for v in status.values())


@pytest.mark.parametrize("target", ["SCHEMA ops", "TABLE ops.job_runs"])
def test_job_status_without_the_table(repo, target):
    old = target.split()[1].split(".")[-1]
    with repo.cursor() as cur:
        cur.execute(f"ALTER {target} RENAME TO {old}_away")
    try:
        assert repo.job_status() == {"games": None, "watches": None}
    finally:
        with repo.cursor() as cur:
            cur.execute(f"ALTER {target}_away RENAME TO {old}")


def test_export_holds_every_row_of_one_user(repo):
    ids = [repo.add_game(OWNER, f"Game {i:03}", f"itad-{i}", None)["id"] for i in range(60)]
    watches = [add_watch(repo, OWNER, f"Watch {i:03}") for i in range(101)]
    repo.add_game(OTHER, "Secret", "itad-secret", 1)
    add_watch(repo, OTHER, "Secret")
    with repo.cursor() as cur:
        cur.execute(
            """INSERT INTO price_history (game_id,price,regular_price,store,fetched_at) VALUES
            (%s,300,999,'Steam',now()),(%s,600,999,'GOG',now()-interval '1 day')""",
            (ids[0], ids[0]),
        )
        cur.execute(
            "INSERT INTO watch_price_history (watch_id,swisstimehouse_price) VALUES (%s,4500)",
            (watches[0],),
        )
    rows = repo.export(OWNER)
    assert [r["type"] for r in rows] == ["game"] * 60 + ["watch"] * 101
    assert "Secret" not in {r["title"] for r in rows}
    game, unchecked, watch = rows[0], rows[1], rows[60]
    assert (game["title"], game["latest_price"], game["store"]) == ("Game 000", 300, "Steam")
    assert game["target_price"] is None and game["last_checked"]
    assert (unchecked["latest_price"], unchecked["store"]) == (None, None)
    assert (watch["title"], watch["latest_price"], watch["target_price"], watch["store"]) == (
        "Watch 000",
        4500,
        5000,
        "Swiss Time House",
    )


def link_account(repo, discord_id):
    auth_id = str(uuid4())
    with repo.cursor() as cur:
        cur.execute(
            """INSERT INTO dashboard.accounts (auth_id,discord_id,approved,approved_by)
            VALUES (%s,%s,true,'test')""",
            (auth_id, discord_id),
        )
    return auth_id


def test_mcp_tokens_follow_the_accounts_permission(repo):
    mine, other = link_account(repo, OWNER), link_account(repo, OTHER)
    first, second = hash_token("one"), hash_token("two")
    item = repo.add_token(mine, "Laptop", first, True, 30)
    repo.add_token(other, "Phone", second, False, 90)
    assert "token_hash" not in item and item["last_used_at"] is None
    account = repo.token_account(first)
    assert (account["discord_id"], account["can_write"]) == (OWNER, True)
    assert repo.tokens(mine)[0]["last_used_at"] is not None
    assert [t["name"] for t in repo.tokens(other)] == ["Phone"]
    assert repo.token_account(hash_token("unknown")) is None
    # Someone else's token cannot be revoked; your own stops working at once.
    assert repo.remove_token(other, item["id"]) is False
    assert repo.remove_token(mine, item["id"]) is True
    assert repo.token_account(first) is None
    # Losing Discord access, dashboard approval, or time each disables a token.
    for off, on in (
        (
            "DELETE FROM allowed_users WHERE user_id=%s",
            "INSERT INTO allowed_users (user_id) VALUES (%s)",
        ),
        (
            "UPDATE dashboard.accounts SET approved=false WHERE discord_id=%s",
            "UPDATE dashboard.accounts SET approved=true WHERE discord_id=%s",
        ),
    ):
        assert repo.token_account(second)
        with repo.cursor() as cur:
            cur.execute(off, (OTHER,))
        assert repo.token_account(second) is None
        with repo.cursor() as cur:
            cur.execute(on, (OTHER,))
    with repo.cursor() as cur:
        cur.execute("UPDATE dashboard.mcp_tokens SET expires_at=now() WHERE auth_id=%s", (other,))
    assert repo.token_account(second) is None


def test_mcp_token_limit_ignores_expired_ones(repo):
    account = link_account(repo, OWNER)
    for i in range(10):
        repo.add_token(account, f"Token {i}", hash_token(str(i)), False, 30)
    with pytest.raises(ValueError, match="up to 10"):
        repo.add_token(account, "Extra", hash_token("extra"), False, 30)
    with repo.cursor() as cur:
        cur.execute("UPDATE dashboard.mcp_tokens SET expires_at=now() WHERE name='Token 0'")
        cur.execute(
            "SELECT relrowsecurity FROM pg_class WHERE oid='dashboard.mcp_tokens'::regclass"
        )
        assert cur.fetchone()["relrowsecurity"] is True
    repo.add_token(account, "Extra", hash_token("extra"), False, 30)
    assert len(repo.tokens(account)) == 10


APP, BACK = hash_token("app"), "https://claude.ai/cb"


def connect(repo, account, name="Claude", code="code", can_write=False):
    repo.add_grant(account, APP, name, BACK, "proof", can_write, hash_token(code))


def collect(repo, code="code", access="access", refresh="refresh", **changes):
    args = {"client": APP, "back": BACK, "proof": "proof", **changes}
    return repo.redeem_code(
        hash_token(code), args["client"], args["back"], args["proof"], *pair(access, refresh)
    )


def pair(access, refresh):
    return hash_token(access), hash_token(refresh), 3600


def refresh(repo, old, new, client=APP):
    return repo.redeem_refresh(hash_token(old), client, *pair("access-" + new, new))


def test_a_code_works_once_and_only_for_its_app(repo):
    account = link_account(repo, OWNER)
    connect(repo, account, can_write=True)
    assert repo.grants(account) == []  # Not connected until the app collects its tokens.
    for wrong in ({"client": hash_token("b")}, {"back": BACK + "/x"}, {"proof": "guess"}):
        assert collect(repo, **wrong) is None
    assert collect(repo) == {"can_write": True}
    live = repo.grant_account(hash_token("access"))
    assert (live["discord_id"], live["can_write"]) == (OWNER, True)
    # The three kinds of secret are not interchangeable.
    for other in ("code", "refresh"):
        assert repo.grant_account(hash_token(other)) is None
    assert refresh(repo, "access", "x") is None
    (item,) = repo.grants(account)
    assert item["name"] == "Claude" and item["last_used_at"] and item["expires_at"]
    assert not {"client_hash", "redirect_uri", "code_challenge"} & set(item)
    # A second use means the code leaked: the app is disconnected.
    assert collect(repo, access="a2", refresh="r2") is None
    assert repo.grant_account(hash_token("access")) is None
    assert repo.grants(account) == []


def test_old_codes_neither_work_nor_disconnect_anything(repo):
    account = link_account(repo, OWNER)
    connect(repo, account)
    assert collect(repo)
    connect(repo, account, code="late")
    with repo.cursor() as cur:
        cur.execute("UPDATE dashboard.mcp_grant_tokens SET expires_at=now() WHERE kind='code'")
    assert collect(repo, code="late", access="a2", refresh="r2") is None
    assert collect(repo, access="a3", refresh="r3") is None
    assert repo.grant_account(hash_token("access"))


def test_refresh_tokens_rotate_and_a_replay_disconnects(repo):
    account = link_account(repo, OWNER)
    connect(repo, account)
    collect(repo)
    assert refresh(repo, "refresh", "r1", client=hash_token("b")) is None
    assert refresh(repo, "refresh", "r1") == {"can_write": False}
    assert refresh(repo, "refresh", "r2")  # A lost answer may be asked for again.
    assert repo.grant_account(hash_token("access-r1"))
    with repo.cursor() as cur:
        cur.execute(
            "UPDATE dashboard.mcp_grant_tokens SET used_at=now()-interval '1 minute' "
            "WHERE used_at IS NOT NULL AND kind='refresh'"
        )
    assert refresh(repo, "refresh", "r3") is None
    assert repo.grant_account(hash_token("access-r1")) is None
    assert refresh(repo, "r1", "r4") is None


def test_parallel_use_of_one_code_issues_tokens_once(repo):
    connect(repo, link_account(repo, OWNER))
    with ThreadPoolExecutor(6) as pool:
        results = list(
            pool.map(lambda i: collect(repo, access=f"a{i}", refresh=f"r{i}"), range(6))
        )
    assert len([r for r in results if r]) == 1


def test_connected_apps_follow_the_accounts_permission(repo):
    mine, other = link_account(repo, OWNER), link_account(repo, OTHER)
    connect(repo, other)
    collect(repo)
    (item,) = repo.grants(other)
    assert repo.grants(mine) == [] and repo.remove_grant(mine, item["id"]) is False
    for off, on in (
        (
            "DELETE FROM allowed_users WHERE user_id=%s",
            "INSERT INTO allowed_users (user_id) VALUES (%s)",
        ),
        (
            "UPDATE dashboard.accounts SET approved=false WHERE discord_id=%s",
            "UPDATE dashboard.accounts SET approved=true WHERE discord_id=%s",
        ),
    ):
        with repo.cursor() as cur:
            cur.execute(off, (OTHER,))
        assert repo.grant_account(hash_token("access")) is None
        assert refresh(repo, "refresh", "r1") is None
        with repo.cursor() as cur:
            cur.execute(on, (OTHER,))
        assert repo.grant_account(hash_token("access"))
    repo.revoke_grant(hash_token("refresh"), hash_token("b"))
    assert repo.grants(other)
    repo.revoke_grant(hash_token("refresh"), APP)
    assert repo.grants(other) == [] and repo.grant_account(hash_token("access")) is None


def test_connection_limit_ignores_abandoned_ones(repo):
    account = link_account(repo, OWNER)
    for i in range(20):
        connect(repo, account, code=f"c{i}")
    with pytest.raises(ValueError, match="up to 20"):
        connect(repo, account, code="extra")
    with repo.cursor() as cur:
        cur.execute(
            "UPDATE dashboard.mcp_grant_tokens SET expires_at=now() WHERE token_hash=%s",
            (hash_token("c0"),),
        )
        cur.execute(
            "SELECT bool_and(relrowsecurity) AS on FROM pg_class WHERE relname LIKE 'mcp_grant%' "
            "AND relkind='r'"
        )
        assert cur.fetchone()["on"] is True
    connect(repo, account, code="extra")


class Storage:
    tokens = client = None

    async def get_tokens(self):
        return self.tokens

    async def set_tokens(self, tokens):
        self.tokens = tokens

    async def get_client_info(self):
        return self.client

    async def set_client_info(self, client):
        self.client = client


@pytest.mark.asyncio
@pytest.mark.parametrize("can_write", [False, True])
async def test_the_official_client_signs_in_by_itself(repo, monkeypatch, can_write):
    """Discovery, registration, consent, PKCE, use, refresh and disconnecting, over HTTP."""
    monkeypatch.setenv("WEB_SECRET_KEY", "test-signing-secret-of-enough-length")
    account, storage, answer = link_account(repo, OWNER), Storage(), {}
    session = {"Authorization": "Bearer session"}
    app = create_app(repository=repo, verifier=lambda token: {"id": account})
    with serve(app) as url:

        async def browser(address):
            response = requests.post(
                url + "/api/authorize",
                json={"query": urlsplit(address).query, "approve": True, "can_write": can_write},
                headers=session,
                timeout=5,
            )
            query = parse_qs(urlsplit(response.json()["redirect_url"]).query)
            answer.update({k: v[0] for k, v in query.items()})

        async def callback():
            return AuthorizationCodeResult(**answer)

        async def tools():
            auth = OAuthClientProvider(
                url + "/mcp",
                OAuthClientMetadata(client_name="Test", redirect_uris=["http://127.0.0.1:9/cb"]),
                storage,
                browser,
                callback,
            )
            async with httpx2.AsyncClient(auth=auth) as http:
                async with Client(streamable_http_client(url + "/mcp", http_client=http)) as mcp:
                    return {t.name for t in (await mcp.list_tools()).tools}

        assert await tools() == (READ_TOOLS | WRITE_TOOLS if can_write else READ_TOOLS)
        first = storage.tokens
        form = {
            "grant_type": "refresh_token",
            "client_id": storage.client.client_id,
            "refresh_token": first.refresh_token,
            "resource": url + "/mcp",
        }
        renewed = requests.post(url + "/token", data=form, timeout=5).json()
        assert renewed["scope"] == first.scope
        assert rpc(url, renewed["access_token"]).status_code == 200
        (item,) = requests.get(url + "/api/connections", headers=session, timeout=5).json()["items"]
        assert (item["name"], item["can_write"]) == ("Test", can_write)
        path = url + "/api/connections/" + item["id"]
        assert requests.delete(path, headers=session, timeout=5).status_code == 200
        assert rpc(url, renewed["access_token"]).status_code == 401
        form["refresh_token"] = renewed["refresh_token"]
        gone = requests.post(url + "/token", data=form, timeout=5)
        assert gone.json()["error"] == "invalid_grant"


@pytest.fixture
def signed_in(repo):
    """A stand-in for Supabase's user list, which the plain test database lacks."""
    people = {name: str(uuid4()) for name in ("owner", "email-only", "unconfirmed")}
    with repo.cursor() as cur:
        cur.execute(
            """CREATE SCHEMA auth;
            CREATE TABLE auth.users (id uuid PRIMARY KEY, email text,
              email_confirmed_at timestamptz, created_at timestamptz DEFAULT now());
            CREATE TABLE auth.identities (user_id uuid REFERENCES auth.users, provider text)"""
        )
        for name, auth_id in people.items():
            cur.execute(
                "INSERT INTO auth.users VALUES (%s,%s,CASE WHEN %s THEN now() END)",
                (auth_id, f"{name}@example.com", name != "unconfirmed"),
            )
            cur.execute(
                "INSERT INTO auth.identities VALUES (%s,%s)",
                (auth_id, "email" if name == "email-only" else "google"),
            )
    yield people["owner"]
    with repo.cursor() as cur:
        cur.execute("DROP SCHEMA auth CASCADE")


def test_admin_approves_a_waiting_google_account(repo, signed_in, monkeypatch, capsys):
    monkeypatch.setattr(admin, "load_dotenv", lambda: None)

    def run(*args):
        return admin.main(list(args)), capsys.readouterr().out

    waiting = f"waiting\t{signed_in}\towner@example.com\n"
    assert run("accounts") == (0, waiting)
    assert repo.account(signed_in) is None
    assert run("approve", signed_in, "--discord-id", OWNER, "--by", "test")[0] == 0
    assert run("accounts") == (0, waiting.replace("waiting", "owner"))
    assert repo.account(signed_in)["discord_id"] == OWNER
    assert run("revoke", signed_in, "--by", "test")[0] == 0
    assert run("accounts") == (0, waiting)
    assert repo.account(signed_in) is None
    assert run("approve", signed_in, "--discord-id", OTHER, "--by", "test")[0] == 0
    assert run("accounts") == (0, waiting.replace("waiting", "approved"))


def test_a_discord_id_moves_only_after_its_old_account_is_revoked(repo, monkeypatch, capsys):
    monkeypatch.setattr(admin, "load_dotenv", lambda: None)
    first, second = str(uuid4()), str(uuid4())

    def approve(account):
        return admin.main(["approve", account, "--discord-id", OWNER, "--by", "test"])

    assert approve(first) == 0
    assert approve(second) == 1
    assert "Revoke that one first" in capsys.readouterr().err
    assert repo.account(first)["discord_id"] == OWNER and repo.account(second) is None

    assert admin.main(["revoke", first, "--by", "test"]) == 0
    assert approve(second) == 0
    assert repo.account(second)["discord_id"] == OWNER and repo.account(first) is None


def test_admin_checks_the_database(repo, monkeypatch, capsys):
    monkeypatch.setattr(admin, "load_dotenv", lambda: None)
    repo.add_game(OWNER, "Mine", "itad-mine", 500)
    repo.add_game(OTHER, "Not mine", "itad-other", 500)
    assert admin.main(["check", "database"]) == 0
    assert "(the owner's games: 1, watches: 0)" in capsys.readouterr().out
    # Without Supabase's user list, the owner is told where to look instead.
    assert admin.main(["accounts"]) == 1
    assert "Authentication → Users" in capsys.readouterr().err


def test_the_database_check_needs_only_the_dashboards_own_migration(repo, monkeypatch, capsys):
    monkeypatch.setattr(admin, "load_dotenv", lambda: None)
    with repo.cursor() as cur:
        cur.execute(
            "DROP TABLE dashboard.mcp_grant_tokens, dashboard.mcp_grants, dashboard.mcp_tokens"
        )
    assert admin.main(["check", "database"]) == 0  # AI assistants are optional.
    with repo.cursor() as cur:
        cur.execute("ALTER TABLE dashboard.accounts RENAME TO moved")
    result = admin.main(["check", "database"])
    with repo.cursor() as cur:
        cur.execute("ALTER TABLE dashboard.moved RENAME TO accounts")
    assert result == 1
    assert "the dashboard migration has not been applied" in capsys.readouterr().out


def test_settings_last_for_one_transaction(repo):
    """A transaction pooler hands the same session to other clients afterwards."""
    with repo.cursor() as cur:
        cur.execute("SHOW search_path")
        assert cur.fetchone()["search_path"] == f"pg_catalog, {os.environ['DB_SCHEMA']}"
        cur.execute("SHOW statement_timeout")
        assert cur.fetchone()["statement_timeout"] == "10s"
        cur.connection.commit()
        cur.execute("SHOW statement_timeout")
        assert cur.fetchone()["statement_timeout"] != "10s"
