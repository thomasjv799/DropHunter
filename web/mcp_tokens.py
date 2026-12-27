"""Secrets for MCP clients. Random values, so a plain SHA-256 is enough to store."""

import hashlib
import re
import secrets

PREFIX = "dhmcp_"  # Created by hand in Settings.
CODE, ACCESS, REFRESH = "dhoac_", "dhoat_", "dhort_"  # Issued by signing in; see web.oauth.
SCOPE_KEY = "drophunter.user"  # Where web.asgi leaves the verified user for the tools.


def new_token(prefix=PREFIX):
    return prefix + secrets.token_urlsafe(32)


def is_mcp_token(token):
    return token.startswith((PREFIX, CODE, ACCESS, REFRESH))


def well_formed(token, prefix=PREFIX):
    """Reject junk before it costs a database query."""
    return re.fullmatch(prefix + r"[A-Za-z0-9_-]{43}", token) is not None


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()
