"""Access tokens for MCP clients. Random secrets, so a plain SHA-256 is enough to store."""

import hashlib
import re
import secrets

PREFIX = "dhmcp_"
SCOPE_KEY = "drophunter.user"  # Where web.asgi leaves the verified user for the tools.


def new_token():
    return PREFIX + secrets.token_urlsafe(32)


def is_mcp_token(token):
    return token.startswith(PREFIX)


def well_formed(token):
    """Reject junk before it costs a database query."""
    return re.fullmatch(PREFIX + r"[A-Za-z0-9_-]{43}", token) is not None


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()
