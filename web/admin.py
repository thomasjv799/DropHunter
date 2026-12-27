"""Trusted owner-only CLI. No public account-linking endpoint."""

import argparse
import os
import re
import sys
from uuid import UUID

import psycopg2
import requests
from dotenv import load_dotenv

from utils.itad import search_game
from web.auth import google_config
from web.repository import Repository

# --- Checks: each returns (working, what to tell the owner) --------------------
# Reasons are written here instead of passing on a library's own message, which can
# repeat a password or a key.


def database_problem(error):
    if isinstance(error, psycopg2.ProgrammingError):
        return "DATABASE_URL is not a valid PostgreSQL address"
    text = str(error).lower()
    if "tenant" in text or "does not exist" in text:
        return "the server does not know this user name or database; copy the address again"
    if "password" in text or "authentication" in text:
        return "it refused the password"
    if "translate host name" in text:
        return "its host name was not found; copy the address again"
    return "it could not be reached (on Supabase, use the Session pooler address)"


def check_database():
    try:
        with Repository().cursor() as cur:
            cur.execute(
                """SELECT to_regclass('games') IS NOT NULL AS tracker,
                to_regclass('dashboard.accounts') IS NOT NULL
                AND to_regclass('dashboard.mcp_tokens') IS NOT NULL AS dashboard"""
            )
            found = cur.fetchone()
            if not found["tracker"]:
                return False, "connected, but the tracker's tables are not in DB_SCHEMA"
            if not found["dashboard"]:
                return False, "connected, but supabase/migrations has not been applied"
            owner = os.environ.get("OWNER_ID")
            if not owner:
                return True, "working"
            cur.execute(
                """SELECT (SELECT count(*) FROM games WHERE user_id=%s) AS games,
                (SELECT count(*) FROM watches WHERE user_id=%s) AS watches""",
                (owner, owner),
            )
            return True, "working (the owner's games: {games}, watches: {watches})".format(
                **cur.fetchone()
            )
    except ValueError as exc:
        return False, str(exc)
    except psycopg2.Error as exc:
        return False, database_problem(exc)


def check_prices():
    if not os.environ.get("ITAD_API_KEY"):
        return False, "ITAD_API_KEY is not set"
    try:
        search_game.__wrapped__("Portal")
        return True, "working"
    except requests.HTTPError as exc:
        if exc.response.status_code in (400, 401, 403):
            return False, "IsThereAnyDeal refused the key (ITAD_API_KEY)"
    except (requests.RequestException, ValueError, LookupError, TypeError):
        pass
    return False, "IsThereAnyDeal could not be reached; try again later"


def sign_in_settings():
    """Supabase's public sign-in settings, or the reason why they can't be read."""
    config = google_config()
    if not config:
        return None, "needs SUPABASE_URL (https://) and the sb_publishable_ key"
    try:
        response = requests.get(
            config["url"] + "/auth/v1/settings",
            headers={"apikey": config["key"]},
            timeout=(5, 10),
        )
        if response.status_code in (401, 403):
            return None, "refused the publishable key (SUPABASE_PUBLISHABLE_KEY)"
        if response.status_code == 200:
            return response.json()["external"], ""
    except (requests.RequestException, ValueError, LookupError, TypeError):
        pass
    return None, "could not be reached; check SUPABASE_URL"


def check_supabase():
    providers, problem = sign_in_settings()
    return (False, problem) if providers is None else (True, "working")


def check_google():
    providers, problem = sign_in_settings()
    if providers is None:
        return False, "Supabase " + problem
    if not providers.get("google"):
        return False, "turned off in Supabase, under Authentication → Sign In / Providers"
    return True, "turned on"


CHECKS = {
    "database": ("Database", check_database),
    "prices": ("Price lookups", check_prices),
    "supabase": ("Supabase", check_supabase),
    "google": ("Google sign-in", check_google),
}


def check(names):
    working = True
    for name in names or CHECKS:
        label, test = CHECKS[name]
        passed, message = test()
        print(f"{label}: {message}")
        working = working and passed
    return 0 if working else 1


# --- Accounts ------------------------------------------------------------------


def accounts():
    """Everyone who signed in with Google, newest first: state, UUID and email."""
    try:
        with Repository().cursor() as cur:
            cur.execute(
                """SELECT u.id,u.email,CASE WHEN a.discord_id=%s THEN 'owner'
                  WHEN a.auth_id IS NOT NULL THEN 'approved' ELSE 'waiting' END AS state
                FROM auth.users u LEFT JOIN dashboard.accounts a ON a.auth_id=u.id AND a.approved
                WHERE u.email_confirmed_at IS NOT NULL AND EXISTS (
                  SELECT 1 FROM auth.identities i WHERE i.user_id=u.id AND i.provider='google')
                ORDER BY u.created_at DESC LIMIT 50""",
                (os.environ.get("OWNER_ID"),),
            )
            for row in cur.fetchall():
                print(row["state"], row["id"], row["email"], sep="\t")
    except (psycopg2.errors.UndefinedTable, psycopg2.errors.InsufficientPrivilege):
        print(
            "This database has no Supabase user list. Look under Authentication → Users.",
            file=sys.stderr,
        )
        return 1
    return 0


def change_access(args):
    try:
        with Repository().cursor() as cur:
            if args.action == "approve":
                # A revoked account gives up its Discord ID; an approved one keeps it.
                cur.execute(
                    """DELETE FROM dashboard.accounts
                    WHERE discord_id=%s AND auth_id<>%s AND NOT approved""",
                    (args.discord_id, str(args.auth_id)),
                )
                cur.execute(
                    """INSERT INTO dashboard.accounts
                    (auth_id,discord_id,approved,approved_at,approved_by)
                    VALUES (%s,%s,true,now(),%s) ON CONFLICT (auth_id) DO UPDATE
                    SET discord_id=EXCLUDED.discord_id,approved=true,approved_at=now(),
                    approved_by=EXCLUDED.approved_by,updated_at=now()""",
                    (str(args.auth_id), args.discord_id, args.by),
                )
            else:
                cur.execute(
                    """UPDATE dashboard.accounts SET approved=false,
                    approved_by=%s,updated_at=now() WHERE auth_id=%s""",
                    (args.by, str(args.auth_id)),
                )
            changed = cur.rowcount
    except psycopg2.errors.UniqueViolation:
        print(
            "Another approved account already has this Discord ID. Revoke that one first.",
            file=sys.stderr,
        )
        return 1
    print(f"{args.action}: {changed} account(s) updated")
    return 0


def main(argv=None):
    load_dotenv()
    parser = argparse.ArgumentParser(description="Manage DropHunter web access")
    actions = parser.add_subparsers(dest="action", required=True)
    checking = actions.add_parser("check", help="Test the settings without showing them")
    checking.add_argument("names", nargs="*", metavar="NAME", help=", ".join(CHECKS))
    actions.add_parser("accounts", help="List who signed in with Google and who is waiting")
    for action in ("approve", "revoke"):
        changing = actions.add_parser(action)
        changing.add_argument("auth_id", type=UUID, help="Verified UUID from `accounts`")
        changing.add_argument(
            "--by", required=True, help="Administrator identifier for the audit record"
        )
        if action == "approve":
            changing.add_argument(
                "--discord-id", help="Existing permitted Discord ID; verify ownership first"
            )
    args = parser.parse_args(argv)
    if args.action == "check":
        if unknown := set(args.names) - set(CHECKS):
            parser.error(f"unknown check: {', '.join(sorted(unknown))}")
        return check(args.names)
    if args.action == "accounts":
        return accounts()
    if args.action == "approve" and not re.fullmatch(r"[0-9]{5,25}", args.discord_id or ""):
        parser.error("--discord-id must be an existing verified Discord user ID")
    return change_access(args)


if __name__ == "__main__":
    sys.exit(main())
