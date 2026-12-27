"""OAuth 2.1 sign-in for MCP apps: discovery, registration, consent, and tokens.

The dashboard's own sign-in proves who the user is; this module only lets that user hand an app
limited access to /mcp. Every app is a public client with PKCE. A client ID is the app's signed
registration, so strangers can register without writing to the database.
"""

import base64
import hashlib
import os
import re
import secrets
import time
from urllib.parse import parse_qs, parse_qsl, urlencode, urlsplit

from flask import g, jsonify, request
from itsdangerous import BadData, URLSafeSerializer

from web.auth import AuthError
from web.mcp_tokens import ACCESS, CODE, REFRESH, hash_token, new_token, well_formed

READ, WRITE = "watchlist:read", "watchlist:write"
RESOURCE_METADATA = "/.well-known/oauth-protected-resource/mcp"
CONSENT, CONNECTIONS = "/api/authorize", "/api/connections"
ACCESS_SECONDS = 3600
LOOPBACK = ("localhost", "127.0.0.1", "::1")
# Schemes that run or open something in the browser instead of handing over to an app.
UNSAFE_SCHEMES = {
    "about", "blob", "data", "file", "filesystem", "ftp", "javascript", "mailto", "view-source",
    "vbscript", "ws", "wss",
}  # fmt: skip


class OAuthError(Exception):
    def __init__(self, code, description):
        super().__init__(description)
        self.code = code


def enabled():
    return len(os.environ.get("WEB_SECRET_KEY", "")) >= 32


def origin_of(host):
    """This server's public address. Every host terminates HTTPS in front of the app and passes
    the Host header on, so no setting is needed."""
    if not re.fullmatch(r"([A-Za-z0-9.-]+|\[::1\])(:\d{1,5})?", host or ""):
        raise ValueError("Invalid host.")
    local = re.sub(r":\d+$", "", host).strip("[]") in LOOPBACK
    return ("http://" if local else "https://") + host.lower()


def challenge(host, rejected):
    """The WWW-Authenticate value that tells an app where to sign in."""
    try:
        origin = origin_of(host) if enabled() else None
    except ValueError:
        origin = None
    if not origin:
        return "Bearer"
    error = 'error="invalid_token", ' if rejected else ""
    return f'Bearer {error}resource_metadata="{origin}{RESOURCE_METADATA}"'


# Clients


def signer():
    return URLSafeSerializer(os.environ["WEB_SECRET_KEY"], salt="mcp-client-v1")


def check_redirect(uri):
    """Accept HTTPS, an app's own scheme, and plain HTTP only on the user's own computer."""
    # Printable ASCII without backslashes: browsers and Python then agree on the host.
    if isinstance(uri, str) and re.fullmatch(r"[!-\[\]-~]{1,500}", uri) and "#" not in uri:
        try:
            parts = urlsplit(uri)
            host, _ = parts.hostname, parts.port
        except ValueError:
            parts = None
        if parts and "@" not in parts.netloc:
            if parts.scheme in ("https", "http"):
                if host and (parts.scheme == "https" or host in LOOPBACK):
                    return uri
            elif parts.scheme not in UNSAFE_SCHEMES and re.match(r"[a-z][a-z0-9+.-]*:/", uri):
                return uri
    raise OAuthError(
        "invalid_redirect_uri",
        "Redirect URIs must use https, a loopback http address, or a private-use scheme.",
    )


def without_loopback_port(uri):
    """Apps on the user's computer listen on whichever port is free (RFC 8252, 7.3)."""
    parts = urlsplit(uri)
    if parts.scheme != "http":
        return uri
    host = f"[{parts.hostname}]" if ":" in parts.hostname else parts.hostname
    return parts._replace(netloc=host).geturl()


def register(data):
    uris = data.get("redirect_uris")
    if not isinstance(uris, list) or not 1 <= len(uris) <= 10:
        raise OAuthError("invalid_redirect_uri", "Provide between 1 and 10 redirect URIs.")
    uris = [check_redirect(uri) for uri in uris]
    name = data.get("client_name")
    # Invisible and direction-changing characters could disguise a name on the consent page.
    name = "".join(c for c in name if c.isprintable()) if isinstance(name, str) else ""
    name = name.strip()[:80].strip() or "Unnamed app"
    client_id = signer().dumps({"id": secrets.token_hex(8), "name": name, "uris": uris})
    if len(client_id) > 3000:
        raise OAuthError("invalid_client_metadata", "The redirect URIs are too long.")
    return {
        "client_id": client_id,
        "client_id_issued_at": int(time.time()),
        "client_name": name,
        "redirect_uris": uris,
        "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "scope": f"{READ} {WRITE}",
    }


# Authorization


def add_params(uri, **params):
    parts = urlsplit(uri)
    query = parse_qsl(parts.query, keep_blank_values=True)
    query += [(k, v) for k, v in params.items() if v is not None]
    return parts._replace(query=urlencode(query)).geturl()


def single(params):
    """Repeated parameters are ambiguous, so OAuth forbids them. `resource` may repeat."""
    if any(len(v) > 1 for k, v in params.items() if k != "resource"):
        raise OAuthError("invalid_request", "A parameter was sent more than once.")
    return {k: v[0] for k, v in params.items()}


def check_resource(values, origin):
    if any(v.rstrip("/") != origin + "/mcp" for v in values):
        raise OAuthError("invalid_target", "This server only grants access to its own /mcp.")


class Authorization:
    """A validated request from an app. `problem` is an error the app may be told about; one
    that leaves the app itself in doubt raises ValueError and is shown to the user only."""

    def __init__(self, query, origin):
        if not isinstance(query, str):
            raise ValueError("Invalid connection request.")
        params = parse_qs(query.removeprefix("?"), keep_blank_values=True)
        first = {k: v[0] for k, v in params.items()}
        self.origin, self.client_id = origin, first.get("client_id", "")
        try:
            client = signer().loads(self.client_id)
        except BadData:
            raise ValueError(
                "DropHunter doesn’t recognise this app. Remove DropHunter from the app, then add "
                "it again."
            ) from None
        uris = client["uris"]
        self.redirect_uri = first.get("redirect_uri", uris[0] if len(uris) == 1 else "")
        # Compared as text: anything looser is how codes end up at the wrong address.
        if self.redirect_uri not in uris:
            try:
                bare = without_loopback_port(check_redirect(self.redirect_uri))
            except OAuthError:
                bare = None
            if bare not in [without_loopback_port(u) for u in uris if u.startswith("http://")]:
                raise ValueError("This app asked to return to an address it didn’t register.")
        self.name, self.state = client["name"], first.get("state")
        self.code_challenge = first.get("code_challenge", "")
        self.may_write, self.problem = False, None
        try:
            self._check(params)
        except OAuthError as exc:
            self.problem = exc

    def _check(self, params):
        first = single(params)
        if first.get("response_type") != "code":
            raise OAuthError("unsupported_response_type", "Only the code response is supported.")
        if first.get("code_challenge_method") != "S256" or not re.fullmatch(
            r"[A-Za-z0-9_-]{43}", self.code_challenge
        ):
            raise OAuthError("invalid_request", "PKCE with S256 is required.")
        check_resource(params.get("resource", []), self.origin)
        scopes = first.get("scope", "").split()
        # Others, such as offline_access, are ignored: the token response states what was given.
        if scopes and not {READ, WRITE} & set(scopes):
            raise OAuthError("invalid_scope", f"Supported scopes: {READ} {WRITE}")
        self.may_write = not scopes or WRITE in scopes

    @property
    def destination(self):
        """Where the user is sent afterwards. Unlike the name, the app cannot make this up."""
        parts = urlsplit(self.redirect_uri)
        if parts.hostname in LOOPBACK and parts.scheme == "http":
            return "an app on this computer"
        return parts.hostname if parts.scheme == "https" else f"the app for {parts.scheme}: links"

    def back(self, **params):
        return add_params(self.redirect_uri, **params, state=self.state, iss=self.origin)

    def refuse(self):
        if self.problem:
            return self.back(error=self.problem.code, error_description=str(self.problem))
        return self.back(error="access_denied")


# Routes


def add_routes(app, repo):
    def available():
        if not enabled():
            raise AuthError("App sign-in is not configured on this server.", 404)
        return origin_of(request.host)

    def refused(exc):
        return jsonify(error=exc.code, error_description=str(exc)), 400

    @app.get(RESOURCE_METADATA)
    def resource_metadata():
        origin = available()
        return jsonify(
            resource=origin + "/mcp",
            authorization_servers=[origin],
            scopes_supported=[READ, WRITE],
            bearer_methods_supported=["header"],
            resource_name="DropHunter",
        )

    @app.get("/.well-known/oauth-authorization-server")
    def server_metadata():
        origin = available()
        return jsonify(
            issuer=origin,
            authorization_endpoint=origin + "/authorize",
            token_endpoint=origin + "/token",
            registration_endpoint=origin + "/register",
            revocation_endpoint=origin + "/revoke",
            scopes_supported=[READ, WRITE],
            response_types_supported=["code"],
            response_modes_supported=["query"],
            grant_types_supported=["authorization_code", "refresh_token"],
            token_endpoint_auth_methods_supported=["none"],
            revocation_endpoint_auth_methods_supported=["none"],
            code_challenge_methods_supported=["S256"],
            authorization_response_iss_parameter_supported=True,
        )

    @app.post("/register")
    def register_client():
        available()
        data = request.get_json(silent=True)
        try:
            if not isinstance(data, dict):
                raise OAuthError("invalid_client_metadata", "Expected a JSON object.")
            return jsonify(register(data)), 201
        except OAuthError as exc:
            return refused(exc)

    # The page at /authorize is the dashboard. It signs the user in, then asks these two. Both
    # need the user's session in a header, so another site cannot approve on their behalf.

    def pending():
        origin = available()
        data = request.get_json()
        if not isinstance(data, dict):
            raise ValueError("Expected a JSON object.")
        return data, Authorization(data.get("query"), origin)

    @app.post(CONSENT + "/check")
    def check_authorization():
        _, asked = pending()
        return jsonify(
            name=asked.name,
            destination=asked.destination,
            may_write=asked.may_write,
            problem=str(asked.problem) if asked.problem else None,
        )

    @app.post(CONSENT)
    def decide():
        data, asked = pending()
        approve, write = data.get("approve"), data.get("can_write", False)
        if not isinstance(approve, bool) or not isinstance(write, bool):
            raise ValueError("Invalid decision.")
        if not approve or asked.problem:
            return jsonify(redirect_url=asked.refuse())
        if write and not asked.may_write:
            raise ValueError("This app only asked to read.")
        code = new_token(CODE)
        repo.add_grant(
            g.auth_user["id"],
            hash_token(asked.client_id),
            asked.name,
            asked.redirect_uri,
            asked.code_challenge,
            write,
            hash_token(code),
        )
        return jsonify(redirect_url=asked.back(code=code))

    @app.post("/token")
    def token():
        origin = available()
        try:
            form = single(request.form.to_dict(flat=False))
            check_resource(request.form.getlist("resource"), origin)
            kind, client = form.get("grant_type"), hash_token(form.get("client_id", ""))
            access, refresh = new_token(ACCESS), new_token(REFRESH)
            issued = (hash_token(access), hash_token(refresh), ACCESS_SECONDS)
            if kind == "authorization_code":
                code, verifier = form.get("code", ""), form.get("code_verifier", "")
                digest = hashlib.sha256(verifier.encode()).digest()
                proof = base64.urlsafe_b64encode(digest).decode().rstrip("=")
                granted = well_formed(code, CODE) and repo.redeem_code(
                    hash_token(code), client, form.get("redirect_uri"), proof, *issued
                )
            elif kind == "refresh_token":
                old = form.get("refresh_token", "")
                granted = well_formed(old, REFRESH) and repo.redeem_refresh(
                    hash_token(old), client, *issued
                )
            else:
                raise OAuthError(
                    "unsupported_grant_type", "Use authorization_code or refresh_token."
                )
            if not granted:
                raise OAuthError("invalid_grant", "This code or token is invalid or expired.")
        except OAuthError as exc:
            return refused(exc)
        return jsonify(
            access_token=access,
            token_type="Bearer",
            expires_in=ACCESS_SECONDS,
            refresh_token=refresh,
            scope=f"{READ} {WRITE}" if granted["can_write"] else READ,
        )

    @app.post("/revoke")
    def revoke():
        available()
        value = request.form.get("token", "")
        if well_formed(value, ACCESS) or well_formed(value, REFRESH):
            repo.revoke_grant(hash_token(value), hash_token(request.form.get("client_id", "")))
        return jsonify({})  # The same answer whether or not the token existed (RFC 7009).
