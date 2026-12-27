"""Signing in to /mcp with OAuth: what is refused, and what an app is told."""

import base64
import hashlib
from unittest.mock import Mock
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4

import psycopg2
import pytest

from web.app import create_app
from web.mcp_tokens import ACCESS, CODE, REFRESH, hash_token, new_token
from web.oauth import challenge

UID = "b08b0d32-9b0d-4ac7-b45b-c460853d7023"
SESSION = {"Authorization": "Bearer session"}
BACK = "https://claude.ai/api/mcp/auth_callback"
VERIFIER = "v" * 43
PROOF = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).decode().rstrip("=")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("WEB_SECRET_KEY", "test-signing-secret-of-enough-length")
    monkeypatch.delenv("SSO_MODE", raising=False)
    repo = Mock()
    repo.account.return_value = {"discord_id": "123456789012345678", "approved": True}
    app = create_app(repository=repo, verifier=lambda token: {"id": UID, "email": "a@example.com"})
    return app.test_client(), repo


def register(http, *uris, **extra):
    data = {"client_name": "Claude", "redirect_uris": uris or [BACK], **extra}
    return http.post("/register", json=data)


def query(client_id, **changes):
    params = {
        "client_id": client_id,
        "redirect_uri": BACK,
        "response_type": "code",
        "code_challenge": PROOF,
        "code_challenge_method": "S256",
        "state": "s&1",
        "resource": "http://localhost/mcp",
        **changes,
    }
    return "?" + urlencode({k: v for k, v in params.items() if v is not None}, doseq=True)


def ask(http, text, path="/api/authorize/check", **data):
    return http.post(path, json={"query": text, **data}, headers=SESSION)


def decide(http, text, approve=True, **data):
    return ask(http, text, "/api/authorize", approve=approve, **data)


def sent_back(response):
    assert response.status_code == 200, response.json
    url = urlsplit(response.json["redirect_url"])
    return url, {k: v[0] for k, v in parse_qs(url.query).items()}


def test_discovery_leads_from_the_endpoint_to_the_server(client):
    http, _ = client
    host = {"Host": "Drops.example.com"}
    header = challenge("drops.example.com", rejected=False)
    path = urlsplit(header.split('"')[1]).path
    resource = http.get(path, headers=host).json
    assert resource["resource"] == "https://drops.example.com/mcp"
    assert resource["authorization_servers"] == ["https://drops.example.com"]
    server = http.get("/.well-known/oauth-authorization-server", headers=host).json
    assert server["issuer"] == "https://drops.example.com"
    assert server["code_challenge_methods_supported"] == ["S256"]
    for name in ("authorization", "token", "registration", "revocation"):
        assert server[name + "_endpoint"].startswith("https://drops.example.com/")
    assert "invalid_token" in challenge("drops.example.com", rejected=True)
    assert challenge('x", evil="', rejected=False) == "Bearer"


def test_off_without_a_signing_secret(client, monkeypatch):
    http, _ = client
    monkeypatch.setenv("WEB_SECRET_KEY", "short")
    assert challenge("drops.example.com", rejected=False) == "Bearer"
    assert http.get("/.well-known/oauth-authorization-server").status_code == 404
    assert register(http).status_code == 404
    assert http.post("/token", data={}).status_code == 404


def test_registration_stores_nothing_and_cleans_the_name(client):
    http, repo = client
    # A right-to-left override and a line break could make one name look like another.
    first = register(http, client_name="Cla\u202eude\n" + "x" * 200)
    assert first.status_code == 201
    assert first.json["client_name"] == ("Claude" + "x" * 200)[:80]
    assert first.json["token_endpoint_auth_method"] == "none"
    assert register(http).json["client_id"] != register(http).json["client_id"]
    assert register(http, client_name=None).json["client_name"] == "Unnamed app"
    assert repo.mock_calls == []


@pytest.mark.parametrize(
    "uri",
    [
        "http://evil.example/cb",
        "http://localhost.evil.example/cb",
        "javascript:alert(1)",
        "JavaScript://x/%0aalert(1)",
        "data:text/html,hi",
        "https://claude.ai@evil.example/cb",
        "https://claude.ai\\@evil.example/cb",
        "https:///evil.example",
        "https://claude.ai/cb#part",
        "https://claude.ai/ cb",
        "https://claude.ai:port/cb",
        "https://cl\u0430ude.ai/cb",
        "//evil.example",
        "",
        None,
        5,
    ],
)
def test_unsafe_return_addresses_cannot_be_registered(client, uri):
    http, _ = client
    for uris in ([uri], [BACK, uri]):
        response = register(http, *uris)
        assert response.status_code == 400 and response.json["error"] == "invalid_redirect_uri"


def test_malformed_registrations(client):
    http, _ = client
    for body in ([], "x", {}, {"redirect_uris": []}, {"redirect_uris": BACK}):
        assert http.post("/register", json=body).status_code == 400
    assert register(http, *[BACK] * 11).status_code == 400
    assert http.post("/register", data="{").status_code == 400


@pytest.mark.parametrize(
    "uri,shown",
    [
        (BACK, "claude.ai"),
        ("http://127.0.0.1:4000/cb", "an app on this computer"),
        ("http://[::1]:4000/cb", "an app on this computer"),
        ("cursor://anysphere.mcp/cb", "the app for cursor: links"),
        ("com.example.app:/cb", "the app for com.example.app: links"),
    ],
)
def test_consent_names_the_real_destination(client, uri, shown):
    http, _ = client
    client_id = register(http, uri).json["client_id"]
    asked = ask(http, query(client_id, redirect_uri=uri)).json
    assert asked == {"name": "Claude", "destination": shown, "may_write": True, "problem": None}


def test_only_a_loopback_port_may_differ_from_the_registration(client):
    http, _ = client
    local = register(http, "http://localhost:4000/cb").json["client_id"]
    assert ask(http, query(local, redirect_uri="http://localhost:5000/cb")).status_code == 200
    web = register(http, BACK).json["client_id"]
    for client_id, uri in (
        (local, "http://localhost:4000/other"),
        (local, "http://127.0.0.1:4000/cb"),
        (local, "https://localhost:4000/cb"),
        (local, BACK),
        (web, BACK + "/"),
        (web, BACK + "?x=1"),
        (web, "https://claude.ai:8443/api/mcp/auth_callback"),
        (web, "https://evil.example/"),
        (web, "javascript:alert(1)"),
        (web, ""),
    ):
        # Never sent back anywhere: the address itself is what cannot be trusted.
        response = decide(http, query(client_id, redirect_uri=uri))
        assert response.status_code == 400 and "redirect_url" not in response.json, uri


def test_forged_apps_are_refused(client, monkeypatch):
    http, repo = client
    client_id = register(http).json["client_id"]
    for bad in ("", "nope", client_id[:-2], client_id + "x"):
        assert decide(http, query(bad)).status_code == 400
    monkeypatch.setenv("WEB_SECRET_KEY", "another-signing-secret-of-enough-length")
    assert "add it again" in decide(http, query(client_id)).json["error"]
    repo.add_grant.assert_not_called()


@pytest.mark.parametrize(
    "changes,code",
    [
        ({"response_type": "token"}, "unsupported_response_type"),
        ({"code_challenge": None}, "invalid_request"),
        ({"code_challenge_method": "plain"}, "invalid_request"),
        ({"code_challenge_method": None}, "invalid_request"),
        ({"code_challenge": "short"}, "invalid_request"),
        ({"resource": "https://other.example/mcp"}, "invalid_target"),
        ({"resource": ["http://localhost/mcp", "https://other.example"]}, "invalid_target"),
        ({"scope": "admin"}, "invalid_scope"),
        ({"code_challenge": [PROOF, PROOF]}, "invalid_request"),
    ],
)
def test_invalid_requests_go_back_as_errors_even_if_approved(client, changes, code):
    http, repo = client
    text = query(register(http).json["client_id"], **changes)
    assert ask(http, text).json["problem"]
    url, params = sent_back(decide(http, text, approve=True))
    assert url.hostname == "claude.ai" and "code" not in params
    assert (params["error"], params["state"]) == (code, "s&1")
    repo.add_grant.assert_not_called()


def test_approval_records_the_choice_and_only_a_hash(client):
    http, repo = client
    client_id = register(http).json["client_id"]
    text = query(client_id, scope="watchlist:read watchlist:write offline_access")
    url, params = sent_back(decide(http, text, can_write=True))
    assert url.geturl().startswith(BACK + "?")
    assert (params["state"], params["iss"]) == ("s&1", "http://localhost")
    repo.add_grant.assert_called_once_with(
        UID, hash_token(client_id), "Claude", BACK, PROOF, True, hash_token(params["code"])
    )
    sent_back(decide(http, text))
    assert repo.add_grant.call_args.args[5] is False  # Read only unless chosen.


def test_denying_and_overreaching(client):
    http, repo = client
    text = query(register(http).json["client_id"], scope="watchlist:read")
    assert sent_back(decide(http, text, approve=False))[1]["error"] == "access_denied"
    assert ask(http, text).json["may_write"] is False
    assert decide(http, text, can_write=True).status_code == 400
    for data in ({"approve": "yes"}, {"approve": True, "can_write": 1}):
        assert ask(http, text, "/api/authorize", **data).status_code == 400
    repo.add_grant.assert_not_called()


def test_only_an_approved_dashboard_session_can_consent(client):
    http, repo = client
    body = {"query": query(register(http).json["client_id"]), "approve": True}
    assert http.post("/api/authorize", json=body).status_code == 401
    # A connected app must not be able to approve another one, or itself for more.
    for prefix in (ACCESS, REFRESH, CODE):
        headers = {"Authorization": "Bearer " + new_token(prefix)}
        assert http.post("/api/authorize", json=body, headers=headers).status_code == 401
        assert http.get("/api/games", headers=headers).status_code == 401
    repo.account.return_value = None
    assert http.post("/api/authorize", json=body, headers=SESSION).status_code == 403
    repo.add_grant.assert_not_called()


def test_the_consent_page_cannot_be_framed(client):
    http, _ = client
    assert "frame-ancestors 'none'" in http.get("/authorize").headers["Content-Security-Policy"]


def test_token_exchange_passes_only_hashes(client):
    http, repo = client
    code = new_token(CODE)
    repo.redeem_code.return_value = {"can_write": False}
    form = {
        "grant_type": "authorization_code",
        "client_id": "app",
        "code": code,
        "code_verifier": VERIFIER,
        "redirect_uri": BACK,
        "resource": "http://localhost/mcp",
    }
    response = http.post("/token", data=form)
    got = response.json
    assert response.headers["Cache-Control"] == "no-store"
    assert (got["token_type"], got["expires_in"]) == ("Bearer", 3600)
    assert got["scope"] == "watchlist:read"
    repo.redeem_code.assert_called_once_with(
        hash_token(code),
        hash_token("app"),
        BACK,
        PROOF,
        hash_token(got["access_token"]),
        hash_token(got["refresh_token"]),
        3600,
    )
    repo.redeem_code.return_value = None
    refused = http.post("/token", data=form)
    assert (refused.status_code, refused.json["error"]) == (400, "invalid_grant")
    repo.redeem_code.reset_mock()
    for changes, error in (
        ({"resource": "https://other.example"}, "invalid_target"),
        ({"code": "junk"}, "invalid_grant"),
        ({"code": new_token(REFRESH)}, "invalid_grant"),
        ({"grant_type": "password"}, "unsupported_grant_type"),
        ({"client_id": ["a", "b"]}, "invalid_request"),
    ):
        assert http.post("/token", data={**form, **changes}).json["error"] == error
    repo.redeem_code.assert_not_called()


def test_refresh_and_revoke(client):
    http, repo = client
    old = new_token(REFRESH)
    form = {"grant_type": "refresh_token", "client_id": "app", "refresh_token": old}
    repo.redeem_refresh.return_value = {"can_write": True}
    got = http.post("/token", data=form).json
    assert got["scope"] == "watchlist:read watchlist:write" and got["refresh_token"] != old
    assert repo.redeem_refresh.call_args.args[:2] == (hash_token(old), hash_token("app"))
    assert http.post("/revoke", data={"token": old, "client_id": "app"}).status_code == 200
    repo.revoke_grant.assert_called_once_with(hash_token(old), hash_token("app"))
    assert http.post("/revoke", data={"token": "junk"}).status_code == 200
    repo.revoke_grant.assert_called_once()


def test_connected_apps_are_scoped_to_the_account(client):
    http, repo = client
    repo.grants.return_value = [{"name": "Claude"}]
    assert http.get("/api/connections", headers=SESSION).json == {"items": [{"name": "Claude"}]}
    repo.grants.assert_called_once_with(UID)
    ident = str(uuid4())
    repo.remove_grant.return_value = False
    assert http.delete("/api/connections/" + ident, headers=SESSION).status_code == 404
    repo.remove_grant.assert_called_once_with(UID, ident)


def test_before_the_migration(client):
    http, repo = client
    missing = psycopg2.errors.UndefinedTable("relation dashboard.mcp_grants")
    repo.grants.side_effect = repo.add_grant.side_effect = missing
    text = query(register(http).json["client_id"])
    for response in (http.get("/api/connections", headers=SESSION), decide(http, text)):
        assert response.status_code == 503 and "set up" in response.json["error"]
