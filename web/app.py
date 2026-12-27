"""Same-origin dashboard API. Production serves it together with /mcp from web.asgi."""

import csv
import io
import logging
import math
import os
import re
import time
from collections import OrderedDict, deque
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from threading import Lock
from uuid import UUID

import psycopg2
from dotenv import load_dotenv
from flask import Flask, Response, g, jsonify, request, send_from_directory
from flask.json.provider import DefaultJSONProvider
from itsdangerous import BadSignature, URLSafeTimedSerializer
from werkzeug.exceptions import HTTPException

from utils.itad import search_game
from web import oauth
from web.auth import AuthError, google_config, verify_token
from web.mcp_tokens import hash_token, is_mcp_token, new_token
from web.repository import Repository
from web.sso import is_sso_token, sso_provider

SSO_PATHS = ("/api/sso/start", "/api/sso/callback")
TOKENS = "/api/tokens"
ASSISTANT_PATHS = (TOKENS, oauth.CONNECTIONS, oauth.CONSENT)
MAX_BUCKETS = 2000
EXPORT_COLUMNS = ("type", "title", "latest_price", "target_price", "store", "last_checked")


class JSONProvider(DefaultJSONProvider):
    @staticmethod
    def default(value):
        if isinstance(value, Decimal):
            return float(value)
        if isinstance(value, datetime):
            return value.isoformat()
        return DefaultJSONProvider.default(value)


def target_value(body):
    value = body.get("target_price")
    if value is None:
        return None
    if isinstance(value, bool):
        raise ValueError("Enter a valid price.")
    try:
        value = float(value)
    except (ValueError, TypeError, OverflowError):
        raise ValueError("Enter a valid price.") from None
    if not math.isfinite(value) or not 0 <= value <= 1000000:
        raise ValueError("Price must be between ₹0 and ₹1,000,000.")
    return round(value, 2)


def email_value(value):
    if not isinstance(value, str):
        raise ValueError("Enter a valid email address.")
    value = value.strip()
    if len(value) > 254 or not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+", value):
        raise ValueError("Enter a valid email address.")
    return value


def state_value(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{16,128}", value):
        raise ValueError("Invalid sign-in state.")
    return value


def csv_cell(value):
    if isinstance(value, datetime):
        return value.isoformat()
    # Spreadsheets run text that starts with these characters as a formula.
    if isinstance(value, str) and value.startswith(("=", "+", "-", "@", "\t", "\r", "\n")):
        return "'" + value
    return value


class RateLimiter:
    """120 requests a minute per key, remembering at most MAX_BUCKETS keys."""

    def __init__(self):
        self.lock, self.buckets = Lock(), OrderedDict()

    def check(self, key):
        now = time.monotonic()
        with self.lock:
            bucket = self.buckets.pop(key, deque())
            while bucket and bucket[0] < now - 60:
                bucket.popleft()
            limited = len(bucket) >= 120
            if not limited:
                bucket.append(now)
            self.buckets[key] = bucket
            while len(self.buckets) > MAX_BUCKETS:
                self.buckets.popitem(last=False)
        if limited:
            raise AuthError("Too many requests. Try again in a minute.", 429)


def create_app(repository=None, verifier=None):
    load_dotenv()
    app = Flask(__name__, static_folder=None)
    app.json = JSONProvider(app)
    app.config["MAX_CONTENT_LENGTH"] = 8192
    repo = repository or Repository()
    verify = verifier or verify_token
    static = Path(__file__).parent / "static"
    # Anyone can mint sandbox identities, so they must not share (and evict) real users' buckets.
    real_limits, sandbox_limits = RateLimiter(), RateLimiter()

    def body():
        value = request.get_json()
        if not isinstance(value, dict):
            raise ValueError("Expected a JSON object.")
        return value

    def item_id(value, kind):
        try:
            return str(UUID(value))
        except ValueError:
            raise ValueError(f"Invalid {kind} ID.") from None

    def signer():
        secret = os.environ.get("WEB_SECRET_KEY", "")
        if len(secret) < 32:
            raise AuthError("Game search is not configured yet.", 503)
        return URLSafeTimedSerializer(secret, salt="game-selection-v1")

    @app.before_request
    def authenticate():
        if not request.path.startswith("/api/") or request.path == "/api/config":
            return
        if request.path in SSO_PATHS:
            g.sso = sso_provider()
            if not g.sso:
                return jsonify(error="SSO sign-in is not available."), 404
            sandbox_limits.check(("address", request.remote_addr))
            return
        header = request.headers.get("Authorization", "")
        token = header[7:].strip()
        if not header.startswith("Bearer ") or not token:
            raise AuthError("Please sign in.")
        g.sandbox = is_sso_token(token)
        if g.sandbox:
            sso = sso_provider()
            if not sso:
                raise AuthError("Your session expired. Please sign in again.")
            g.auth_user = sso.verify(token)
            if (request.method, request.path) != ("GET", "/api/me"):
                raise AuthError("Test sign-in has no access to stored data.", 403)
            sandbox_limits.check(("user", g.auth_user["id"]))
            return
        if is_mcp_token(token):  # Never forward one to the sign-in service.
            raise AuthError("MCP tokens only work at /mcp.")
        user = verify(token)
        g.auth_user = user
        real_limits.check(user["id"])
        account = repo.account(user["id"])
        if not account:
            raise AuthError("Your account is awaiting owner approval.", 403)
        g.user_id = account["discord_id"]

    @app.after_request
    def headers(response):
        # Vite names these files after their content, so browsers can keep them for good.
        kept = request.endpoint == "assets" and response.status_code < 400
        response.headers["Cache-Control"] = (
            "public, max-age=31536000, immutable" if kept else "no-store"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        # Auth requests are made only to Supabase HTTPS endpoints; no third-party scripts.
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
            "connect-src 'self' https://*.supabase.co; frame-ancestors 'none'; "
            "base-uri 'none'; form-action 'self'; object-src 'none'"
        )
        return response

    @app.errorhandler(Exception)
    def error(exc):
        if isinstance(exc, AuthError):
            return jsonify(error=str(exc)), exc.status
        if isinstance(exc, PermissionError):
            return jsonify(error=str(exc)), 403
        if isinstance(exc, ValueError):
            return jsonify(error=str(exc)), 400
        if isinstance(exc, psycopg2.errors.UndefinedTable) and request.path.startswith(
            ASSISTANT_PATHS
        ):
            return jsonify(error="Assistant access isn’t set up on this server yet."), 503
        if isinstance(exc, HTTPException):
            return jsonify(error=exc.name), exc.code
        logging.getLogger("drophunter.web").error("Request failed (%s)", type(exc).__name__)
        return jsonify(error="Service temporarily unavailable. Please retry."), 503

    @app.get("/healthz")
    def health():
        return jsonify(status="ok")

    @app.get("/api/config")
    def config():
        google, sso = google_config(), sso_provider()
        if not google and not sso:
            raise AuthError("Sign-in is not configured yet.", 503)
        return jsonify(google=google, sso={"mode": sso.mode} if sso else None)

    @app.post("/api/sso/start")
    def sso_start():
        data = body()
        email, state = email_value(data.get("email")), state_value(data.get("state"))
        return jsonify(redirect_url=g.sso.start(email, state))

    @app.post("/api/sso/callback")
    def sso_callback():
        data = body()
        code, state = data.get("code"), state_value(data.get("state"))
        if not isinstance(code, str):
            raise ValueError("Invalid sign-in code.")
        return jsonify(g.sso.callback(code, state))

    @app.get("/api/me")
    def me():
        return jsonify(email=g.auth_user.get("email"), auth_id=g.auth_user["id"], sandbox=g.sandbox)

    @app.get("/api/summary")
    def summary():
        return jsonify(repo.summary(g.user_id))

    @app.get("/api/games")
    def games():
        page, limit = int(request.args.get("page", 1)), int(request.args.get("limit", 10))
        sort, status = request.args.get("sort", "name"), request.args.get("status", "all")
        query = request.args.get("q", "").strip()
        if not 1 <= page <= 10000 or not 1 <= limit <= 50 or len(query) > 150:
            raise ValueError("Invalid pagination or search.")
        if sort not in ("name", "price", "gap") or status not in (
            "all",
            "deal",
            "watching",
            "unknown",
        ):
            raise ValueError("Invalid filter or sort.")
        return jsonify(repo.list_games(g.user_id, query, status, sort, page, limit))

    @app.get("/api/games/<value>/history")
    def history(value):
        ident = item_id(value, "game")
        days = int(request.args.get("days", 30))
        if days not in (7, 30, 90):
            raise ValueError("Choose 7, 30, or 90 days.")
        game = repo.game(g.user_id, ident)
        if not game:
            return jsonify(error="Game not found."), 404
        return jsonify(game=game, points=repo.history(g.user_id, ident, days))

    @app.patch("/api/games/<value>")
    def update(value):
        data = body()
        if "target_price" not in data:
            raise ValueError("A target price is required; use null for historical-low alerts.")
        target = target_value(data)
        if not repo.update_game(g.user_id, item_id(value, "game"), target):
            return jsonify(error="Game not found."), 404
        return jsonify(ok=True)

    @app.delete("/api/games/<value>")
    def remove(value):
        if not repo.remove_game(g.user_id, item_id(value, "game")):
            return jsonify(error="Game not found."), 404
        return jsonify(ok=True)

    @app.post("/api/search")
    def search():
        title = body().get("title", "")
        if not isinstance(title, str) or not 2 <= len(title.strip()) <= 150:
            raise ValueError("Enter a game title between 2 and 150 characters.")
        serializer = signer()
        match = search_game.__wrapped__(title.strip())  # One bounded lookup for web requests.
        if not match:
            return jsonify(error="No matching PC game found."), 404
        token = serializer.dumps(
            {"user": g.auth_user["id"], "id": match["id"], "title": match["title"]}
        )
        return jsonify(title=match["title"], selection=token)

    @app.post("/api/games")
    def add():
        data = body()
        target = target_value(data)
        try:
            match = signer().loads(data.get("selection", ""), max_age=600)
        except BadSignature:
            raise ValueError("Search for the game again; this selection has expired.") from None
        if match["user"] != g.auth_user["id"]:
            raise AuthError("This game selection belongs to a different account.", 403)
        return jsonify(repo.add_game(g.user_id, match["title"], match["id"], target)), 201

    @app.get("/api/watches")
    def watches():
        return jsonify(items=repo.watches(g.user_id))

    @app.patch("/api/watches/<value>")
    def update_watch(value):
        target = target_value(body())
        if not target:  # Unlike games, watches have no historical-low alert to fall back to.
            raise ValueError("A target price above ₹0 is required.")
        if not repo.update_watch(g.user_id, item_id(value, "watch"), target):
            return jsonify(error="Watch not found."), 404
        return jsonify(ok=True)

    @app.delete("/api/watches/<value>")
    def remove_watch(value):
        if not repo.remove_watch(g.user_id, item_id(value, "watch")):
            return jsonify(error="Watch not found."), 404
        return jsonify(ok=True)

    @app.get("/api/activity")
    def activity():
        return jsonify(items=repo.activity(g.user_id))

    @app.get("/api/status")
    def status():
        return jsonify(repo.job_status())

    @app.get("/api/export")
    def export():
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(EXPORT_COLUMNS)
        for row in repo.export(g.user_id):
            writer.writerow([csv_cell(row[column]) for column in EXPORT_COLUMNS])
        return Response(
            output.getvalue(),
            mimetype="text/csv",
            headers={"Content-Disposition": "attachment; filename=drophunter-watchlist.csv"},
        )

    @app.get("/api/settings")
    def settings():
        return jsonify(repo.settings(g.user_id))

    @app.patch("/api/settings")
    def save_settings():
        email = body().get("email")
        if email is not None:
            email = email_value(email)
        repo.set_email(g.user_id, email)
        return jsonify(ok=True)

    @app.get(TOKENS)
    def tokens():
        return jsonify(items=repo.tokens(g.auth_user["id"]))

    @app.post(TOKENS)
    def add_token():
        data = body()
        name, write, days = data.get("name"), data.get("can_write", False), data.get("days", 90)
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
            raise ValueError("Enter a name of up to 60 characters.")
        if not isinstance(write, bool) or days not in (30, 90, 365):
            raise ValueError("Invalid access or expiry.")
        token = new_token()
        item = repo.add_token(g.auth_user["id"], name.strip(), hash_token(token), write, days)
        return jsonify(token=token, item=item), 201

    @app.delete(TOKENS + "/<value>")
    def remove_token(value):
        if not repo.remove_token(g.auth_user["id"], item_id(value, "token")):
            return jsonify(error="Token not found."), 404
        return jsonify(ok=True)

    @app.get(oauth.CONNECTIONS)
    def connections():
        return jsonify(items=repo.grants(g.auth_user["id"]))

    @app.delete(oauth.CONNECTIONS + "/<value>")
    def disconnect(value):
        if not repo.remove_grant(g.auth_user["id"], item_id(value, "app")):
            return jsonify(error="App not found."), 404
        return jsonify(ok=True)

    oauth.add_routes(app, repo)

    @app.get("/")
    @app.get("/authorize")
    def index():
        return send_from_directory(static, "index.html")

    @app.get("/assets/<path:filename>")
    def assets(filename):
        return send_from_directory(static / "assets", filename)

    return app
