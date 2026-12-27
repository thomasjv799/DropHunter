"""Real PostgreSQL authorization and 100-game query contracts (CI disposable DB)."""

import os
from pathlib import Path
from uuid import uuid4

import psycopg2
import pytest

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
        for sql in (migration, migration, tokens, tokens):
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
