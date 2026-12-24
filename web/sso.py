"""Single sign-on seam: start -> browser redirect -> callback -> verify.

A provider is any object with this interface; a real OIDC/SAML one replaces only this module:

    mode                    public name reported by /api/config
    start(email, state)     URL the browser is sent to
    callback(code, state)   {"access_token", "expires_in"} for a returned code
    verify(token)           {"id", "email"} for a session token

DummySSO proves the flow, not an identity: anyone may claim any email address. Its sessions are
therefore contained by web.app, which accepts them for GET /api/me and nothing else.
"""

import hmac
import os
from urllib.parse import urlencode
from uuid import NAMESPACE_URL, uuid5

from itsdangerous import BadData, URLSafeTimedSerializer

from web.auth import AuthError

TOKEN_PREFIX = "dsso."
CODE_SECONDS = 60
SESSION_SECONDS = 3600


class DummySSO:
    mode = "dummy"

    def __init__(self, secret):
        # Separate salts, so a code can never be used as a session or the reverse.
        self._codes = URLSafeTimedSerializer(secret, salt="dummy-sso-code-v1")
        self._sessions = URLSafeTimedSerializer(secret, salt="dummy-sso-session-v1")

    def start(self, email, state):
        code = self._codes.dumps({"email": email, "state": state})
        return "/?" + urlencode({"sso_code": code, "state": state})

    def callback(self, code, state):
        try:
            claims = self._codes.loads(code, max_age=CODE_SECONDS)
        except BadData:
            raise ValueError("This sign-in link is invalid or has expired. Try again.") from None
        if not hmac.compare_digest(claims["state"].encode(), state.encode()):
            raise ValueError("This sign-in was started somewhere else. Try again.")
        token = TOKEN_PREFIX + self._sessions.dumps({"email": claims["email"]})
        return {"access_token": token, "expires_in": SESSION_SECONDS}

    def verify(self, token):
        try:
            claims = self._sessions.loads(token.removeprefix(TOKEN_PREFIX), max_age=SESSION_SECONDS)
        except BadData:
            raise AuthError("Your session expired. Please sign in again.") from None
        email = claims["email"]
        return {"id": str(uuid5(NAMESPACE_URL, "dummy-sso:" + email.lower())), "email": email}


def is_sso_token(token):
    """Recognise our tokens even when SSO is off, so they are never sent to Supabase."""
    return token.startswith(TOKEN_PREFIX)


def sso_provider():
    """The enabled provider, or None. Any unrecognised or weak configuration means off."""
    secret = os.environ.get("WEB_SECRET_KEY", "")
    if os.environ.get("SSO_MODE") != "dummy" or len(secret) < 32:
        return None
    return DummySSO(secret)
