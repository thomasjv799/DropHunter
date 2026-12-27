"""API boundary tests: rejection must happen before any private data access."""

import csv
import io
import time
from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import psycopg2
import pytest
from itsdangerous import URLSafeTimedSerializer

from web.app import create_app
from web.mcp_tokens import hash_token

UID = "b08b0d32-9b0d-4ac7-b45b-c460853d7023"


@pytest.fixture
def client():
    repo = Mock()
    repo.account.return_value = {"discord_id": "123456789012345678", "approved": True}
    repo.list_games.return_value = {"items": [], "total": 0}
    repo.game.return_value = None
    app = create_app(repository=repo, verifier=lambda token: {"id": UID, "email": "a@example.com"})
    app.config["TESTING"] = True
    return app.test_client(), repo


def test_missing_token_cannot_read_data(client):
    http, repo = client
    assert http.get("/api/games").status_code == 401
    repo.list_games.assert_not_called()


def test_unapproved_account_cannot_read_data(client):
    http, repo = client
    repo.account.return_value = None
    assert http.get("/api/games", headers={"Authorization": "Bearer test"}).status_code == 403
    repo.list_games.assert_not_called()


def test_revocation_takes_effect_next_request(client):
    http, repo = client
    headers = {"Authorization": "Bearer test"}
    assert http.get("/api/games", headers=headers).status_code == 200
    repo.account.return_value = None
    assert http.get("/api/games", headers=headers).status_code == 403


@pytest.mark.parametrize("query", ["limit=500", "page=0", "sort=sql", "status=bad"])
def test_invalid_pagination_rejected(client, query):
    http, _ = client
    assert http.get("/api/games?" + query, headers={"Authorization": "Bearer t"}).status_code == 400


def test_foreign_game_history_is_not_found(client):
    http, _ = client
    assert (
        http.get(
            "/api/games/" + str(uuid4()) + "/history", headers={"Authorization": "Bearer t"}
        ).status_code
        == 404
    )


@pytest.mark.parametrize("target", [-1, "NaN", "Infinity", True, "oops"])
def test_invalid_targets_rejected(client, target):
    http, _ = client
    response = http.patch(
        "/api/games/" + str(uuid4()),
        json={"target_price": target},
        headers={"Authorization": "Bearer t"},
    )
    assert response.status_code == 400


def test_malformed_json_is_safe(client):
    http, _ = client
    response = http.patch(
        "/api/settings",
        data="{bad",
        content_type="application/json",
        headers={"Authorization": "Bearer t"},
    )
    assert response.status_code == 400
    assert response.is_json


def test_sensitive_error_not_returned(client):
    http, repo = client
    repo.list_games.side_effect = RuntimeError("postgres://password@private-host")
    response = http.get("/api/games", headers={"Authorization": "Bearer t"})
    assert response.status_code == 503
    assert b"password" not in response.data


def test_auth_verifier_rejects_invalid_token():
    from web.auth import AuthError

    def reject(token):
        raise AuthError("Session expired", 401)

    http = create_app(repository=Mock(), verifier=reject).test_client()
    assert http.get("/api/games", headers={"Authorization": "Bearer bad"}).status_code == 401


def test_supabase_identity_must_be_google_and_confirmed(monkeypatch):
    from web.auth import AuthError, verify_token

    monkeypatch.setenv("SUPABASE_URL", "https://test.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
    response = Mock(status_code=200)
    response.json.return_value = {
        "id": UID,
        "email_confirmed_at": "now",
        "identities": [{"provider": "email"}],
    }
    monkeypatch.setattr("web.auth.requests.get", lambda *a, **k: response)
    with pytest.raises(AuthError):
        verify_token("token")
    response.json.return_value["identities"] = [{"provider": "google"}]
    assert verify_token("token")["id"] == UID


def test_email_repository_cannot_insert_non_owner(monkeypatch):
    from contextlib import contextmanager

    from web.repository import Repository

    cursor = Mock(rowcount=0)
    cursor.fetchone.return_value = None

    @contextmanager
    def connection():
        yield cursor

    monkeypatch.setenv("OWNER_ID", "999999")
    repo = Repository()
    monkeypatch.setattr(repo, "cursor", connection)
    with pytest.raises(PermissionError):
        repo.set_email("123456", "person@example.com")
    assert "INSERT" not in cursor.execute.call_args[0][0]


def test_search_confirmation_is_bound_to_authenticated_account(client, monkeypatch):
    http, repo = client
    monkeypatch.setenv("WEB_SECRET_KEY", "x" * 40)
    signer = URLSafeTimedSerializer("x" * 40, salt="game-selection-v1")
    token = signer.dumps({"user": str(uuid4()), "id": "game", "title": "Hades"})
    response = http.post(
        "/api/games",
        json={"selection": token, "target_price": 5},
        headers={"Authorization": "Bearer t"},
    )
    assert response.status_code == 403
    repo.add_game.assert_not_called()


def test_search_confirmation_cannot_be_forged(client, monkeypatch):
    http, repo = client
    monkeypatch.setenv("WEB_SECRET_KEY", "x" * 40)
    response = http.post(
        "/api/games",
        json={"selection": "forged", "target_price": 5},
        headers={"Authorization": "Bearer t"},
    )
    assert response.status_code == 400
    repo.add_game.assert_not_called()


def test_config_never_falls_back_to_service_key(monkeypatch):
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)
    monkeypatch.delenv("SSO_MODE", raising=False)
    monkeypatch.setenv("SUPABASE_KEY", "secret-service-role")
    response = create_app(repository=Mock()).test_client().get("/api/config")
    assert response.status_code == 503
    assert response.json["error"]
    assert b"secret-service-role" not in response.data
    enable_sso(monkeypatch)
    response = create_app(repository=Mock()).test_client().get("/api/config")
    assert response.status_code == 200
    assert response.json == {"google": None, "sso": {"mode": "dummy"}}
    assert b"secret-service-role" not in response.data


SECRET = "s" * 32
STATE = "state-abc_DEF-0123456789"
BEARER = {"Authorization": "Bearer t"}


def enable_sso(monkeypatch, mode="dummy", secret=SECRET):
    monkeypatch.setenv("SSO_MODE", mode)
    monkeypatch.setenv("WEB_SECRET_KEY", secret)


@pytest.fixture
def sso(monkeypatch):
    """HTTP client with SSO on, plus the repo and Supabase verifier it must not touch."""
    enable_sso(monkeypatch)
    repo, verifier = Mock(), Mock()
    return create_app(repository=repo, verifier=verifier).test_client(), repo, verifier


def sso_code(http, email="person@example.com", state=STATE):
    response = http.post("/api/sso/start", json={"email": email, "state": state})
    assert response.status_code == 200
    redirect = urlsplit(response.json["redirect_url"])
    assert (redirect.scheme, redirect.netloc, redirect.path) == ("", "", "/")
    params = parse_qs(redirect.query)
    assert params["state"] == [state]
    return params["sso_code"][0]


def sso_session(http, email="person@example.com"):
    response = http.post("/api/sso/callback", json={"code": sso_code(http, email), "state": STATE})
    assert response.status_code == 200
    assert response.json["expires_in"] == 3600
    return response.json["access_token"]


def later(monkeypatch, seconds):
    now = time.time()
    monkeypatch.setattr("itsdangerous.timed.time.time", lambda: now + seconds)


def test_config_reports_google_and_sso_independently(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://test.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
    monkeypatch.delenv("SSO_MODE", raising=False)
    http = create_app(repository=Mock()).test_client()
    google = {"url": "https://test.supabase.co", "key": "sb_publishable_test"}
    assert http.get("/api/config").json == {"google": google, "sso": None}
    enable_sso(monkeypatch)
    assert http.get("/api/config").json == {"google": google, "sso": {"mode": "dummy"}}


@pytest.mark.parametrize(
    "mode,secret",
    [("", SECRET), ("true", SECRET), ("DUMMY", SECRET), ("oidc", SECRET), ("dummy", "s" * 31)],
)
def test_sso_fails_closed(sso, monkeypatch, mode, secret):
    http, repo, verifier = sso
    token, code = sso_session(http), sso_code(http)
    enable_sso(monkeypatch, mode, secret)
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)
    assert http.get("/api/config").status_code == 503
    assert http.post("/api/sso/start", json={}).status_code == 404
    response = http.post("/api/sso/callback", json={"code": code, "state": STATE})
    assert response.status_code == 404
    response = http.get("/api/me", headers={"Authorization": "Bearer " + token})
    assert response.status_code == 401
    verifier.assert_not_called()
    assert repo.mock_calls == []


def test_sso_round_trip_gives_sandbox_identity_only(sso):
    http, repo, verifier = sso
    token = sso_session(http, " first.last+tag@example.com ")
    assert token.startswith("dsso.")
    me = http.get("/api/me", headers={"Authorization": "Bearer " + token})
    assert me.status_code == 200
    assert me.json["email"] == "first.last+tag@example.com"
    assert me.json["sandbox"] is True
    assert me.json["auth_id"]
    verifier.assert_not_called()
    assert repo.mock_calls == []


def test_sandbox_session_is_refused_everywhere_else_before_repository(sso):
    http, repo, verifier = sso
    headers = {"Authorization": "Bearer " + sso_session(http)}
    rules = [
        (method, rule.rule.replace("<value>", str(uuid4())))
        for rule in http.application.url_map.iter_rules()
        if rule.rule.startswith("/api/") and rule.rule != "/api/config"
        for method in rule.methods - {"OPTIONS"}
        if not rule.rule.startswith("/api/sso/") and (method, rule.rule) != ("GET", "/api/me")
    ]
    assert len(rules) > 10
    for method, path in rules + [("PATCH", "/api/me"), ("GET", "/api/unknown")]:
        response = http.open(path, method=method, headers=headers, json={})
        assert response.status_code == 403, (method, path)
    verifier.assert_not_called()
    assert repo.mock_calls == []


def test_sso_code_state_must_match(sso):
    http, _, _ = sso
    response = http.post("/api/sso/callback", json={"code": sso_code(http), "state": "z" * 24})
    assert response.status_code == 400
    assert "access_token" not in response.json


def test_sso_code_and_session_expire(sso, monkeypatch):
    http, _, _ = sso
    code, token = sso_code(http), sso_session(http)
    later(monkeypatch, 62)
    response = http.post("/api/sso/callback", json={"code": code, "state": STATE})
    assert response.status_code == 400
    headers = {"Authorization": "Bearer " + token}
    assert http.get("/api/me", headers=headers).status_code == 200
    later(monkeypatch, 3602)
    assert http.get("/api/me", headers=headers).status_code == 401


def test_sso_codes_and_sessions_cannot_be_forged_or_swapped(sso):
    http, repo, verifier = sso
    code, token = sso_code(http), sso_session(http)
    forged = URLSafeTimedSerializer("f" * 32, salt="dummy-sso-code-v1").dumps(
        {"email": "a@example.com", "state": STATE}
    )
    for bad in ("forged", "", None, 5, code[:-2], forged, token, token[5:]):
        response = http.post("/api/sso/callback", json={"code": bad, "state": STATE})
        assert response.status_code == 400, bad
    # A leading space must not smuggle one of our tokens to the Google verifier.
    for bad in ("dsso.", "dsso.forged", "dsso." + code, " dsso.forged", token[:-2]):
        response = http.get("/api/me", headers={"Authorization": "Bearer " + bad})
        assert response.status_code == 401, bad
    verifier.assert_not_called()
    assert repo.mock_calls == []


@pytest.mark.parametrize(
    "change",
    [
        {"email": "nope"},
        {"email": None},
        {"email": 5},
        {"email": "a" * 250 + "@example.com"},
        {"state": "short"},
        {"state": "x" * 129},
        {"state": "not url safe & long enough"},
        {"state": "x" * 20 + "\n"},
        {"state": None},
    ],
)
def test_sso_start_validates_input(sso, change):
    http, _, _ = sso
    body = {"email": "a@example.com", "state": STATE} | change
    assert http.post("/api/sso/start", json=body).status_code == 400


def test_real_session_is_not_sandbox(client, monkeypatch):
    http, _ = client
    enable_sso(monkeypatch)
    me = http.get("/api/me", headers=BEARER)
    assert me.json == {"email": "a@example.com", "auth_id": UID, "sandbox": False}


def test_sso_traffic_is_limited_without_resetting_real_limits(client, monkeypatch):
    http, _ = client
    enable_sso(monkeypatch)
    monkeypatch.setattr("web.app.MAX_BUCKETS", 3)
    for _ in range(120):
        assert http.get("/api/me", headers=BEARER).status_code == 200
    assert http.get("/api/me", headers=BEARER).status_code == 429
    for i in range(5):  # More sandbox identities than either pool can hold.
        token = sso_session(http, f"person{i}@example.com")
        headers = {"Authorization": "Bearer " + token}
        assert http.get("/api/me", headers=headers).status_code == 200
    assert http.get("/api/me", headers=BEARER).status_code == 429
    for i in range(130):
        response = http.post("/api/sso/start", json={"email": "a@example.com", "state": STATE})
    assert response.status_code == 429


@pytest.mark.parametrize("target", [None, 0, 0.001, -1, 1000001, "NaN", True, "oops", [], 10**400])
def test_watch_target_must_be_a_positive_price(client, target):
    http, repo = client
    response = http.patch(f"/api/watches/{uuid4()}", json={"target_price": target}, headers=BEARER)
    assert response.status_code == 400
    assert http.patch(f"/api/watches/{uuid4()}", json={}, headers=BEARER).status_code == 400
    repo.update_watch.assert_not_called()


def test_watch_update_and_removal(client):
    http, repo = client
    ident, user = str(uuid4()), "123456789012345678"
    path = "/api/watches/" + ident
    response = http.patch(path, json={"target_price": 1000000}, headers=BEARER)
    assert (response.status_code, response.json) == (200, {"ok": True})
    repo.update_watch.assert_called_once_with(user, ident, 1000000)
    response = http.delete(path, headers=BEARER)
    assert (response.status_code, response.json) == (200, {"ok": True})
    repo.remove_watch.assert_called_once_with(user, ident)


def test_foreign_or_malformed_watch_is_rejected(client):
    http, repo = client
    repo.update_watch.return_value = repo.remove_watch.return_value = False
    path = f"/api/watches/{uuid4()}"
    assert http.patch(path, json={"target_price": 5}, headers=BEARER).status_code == 404
    assert http.delete(path, headers=BEARER).status_code == 404
    response = http.patch("/api/watches/1", json={"target_price": 5}, headers=BEARER)
    assert response.status_code == 400
    assert http.delete("/api/watches/1", headers=BEARER).status_code == 400


def test_check_status(client):
    http, repo = client
    finished = datetime(2026, 12, 24, 6, 30, tzinfo=timezone.utc)
    repo.job_status.return_value = {
        "games": {"status": "ok", "finished_at": finished},
        "watches": None,
    }
    assert http.get("/api/status", headers=BEARER).json == {
        "games": {"status": "ok", "finished_at": "2026-12-24T06:30:00+00:00"},
        "watches": None,
    }


def export_row(title, **values):
    empty = dict.fromkeys(("latest_price", "target_price", "store", "last_checked"))
    return {"type": "game", "title": title} | empty | values


def test_export_is_a_csv_attachment(client):
    http, repo = client
    repo.export.return_value = [
        export_row(
            'Ori, "Definitive"',
            latest_price=Decimal("299.50"),
            target_price=Decimal("300"),
            store="Steam",
            last_checked=datetime(2026, 12, 24, 6, 30, tzinfo=timezone.utc),
        ),
        export_row("Pokémon"),
    ]
    response = http.get("/api/export", headers=BEARER)
    assert response.status_code == 200
    assert response.headers["Content-Type"] == "text/csv; charset=utf-8"
    disposition = response.headers["Content-Disposition"]
    assert disposition == "attachment; filename=drophunter-watchlist.csv"
    repo.export.assert_called_once_with("123456789012345678")
    assert list(csv.reader(io.StringIO(response.data.decode(), newline=""))) == [
        ["type", "title", "latest_price", "target_price", "store", "last_checked"],
        ["game", 'Ori, "Definitive"', "299.50", "300", "Steam", "2026-12-24T06:30:00+00:00"],
        ["game", "Pokémon", "", "", "", ""],
    ]


@pytest.mark.parametrize("lead", ["=", "+", "-", "@", "\t", "\r", "\n"])
def test_export_neutralises_spreadsheet_formulas(client, lead):
    http, repo = client
    text = lead + "HYPERLINK(1)"
    repo.export.return_value = [export_row(text, store=text)]
    response = http.get("/api/export", headers=BEARER)
    row = list(csv.reader(io.StringIO(response.data.decode(), newline="")))[1]
    assert row[1] == row[4] == "'" + text


def test_token_is_shown_once_and_stored_as_a_hash(client):
    http, repo = client
    repo.add_token.return_value = {"id": UID, "name": "Laptop"}
    headers = {"Authorization": "Bearer t"}
    response = http.post("/api/tokens", json={"name": " Laptop "}, headers=headers)
    assert response.status_code == 201
    token = response.json["token"]
    auth_id, name, stored, can_write, days = repo.add_token.call_args.args
    assert (auth_id, name, can_write, days) == (UID, "Laptop", False, 90)
    assert stored == hash_token(token) and token not in str(repo.add_token.call_args)
    assert response.json["item"] == {"id": UID, "name": "Laptop"}


@pytest.mark.parametrize(
    "data",
    [
        {},
        {"name": "  "},
        {"name": "x" * 61},
        {"name": 5},
        {"name": "a", "can_write": "yes"},
        {"name": "a", "days": 9999},
        {"name": "a", "days": None},
        {"name": "a", "days": [30]},
    ],
)
def test_invalid_token_requests_rejected(client, data):
    http, repo = client
    response = http.post("/api/tokens", json=data, headers={"Authorization": "Bearer t"})
    assert response.status_code == 400
    repo.add_token.assert_not_called()


def test_revoking_a_token_is_scoped_to_the_account(client):
    http, repo = client
    ident, headers = str(uuid4()), {"Authorization": "Bearer t"}
    repo.remove_token.return_value = False
    assert http.delete("/api/tokens/" + ident, headers=headers).status_code == 404
    repo.remove_token.assert_called_once_with(UID, ident)
    assert http.delete("/api/tokens/nope", headers=headers).status_code == 400


def test_tokens_before_the_migration_explain_themselves(client):
    http, repo = client
    repo.tokens.side_effect = psycopg2.errors.UndefinedTable("relation dashboard.mcp_tokens")
    response = http.get("/api/tokens", headers={"Authorization": "Bearer t"})
    assert response.status_code == 503 and "set up" in response.json["error"]
    assert "relation" not in response.text
