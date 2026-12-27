"""Scoped web queries. Each operation owns its connection and transaction."""

import os
from contextlib import contextmanager

import psycopg2
from psycopg2.extras import RealDictCursor


class Repository:
    @contextmanager
    def cursor(self):
        schema = os.environ.get("DB_SCHEMA", "public")
        if schema not in ("public", "drophunter"):
            raise ValueError("Unsupported database schema")
        dsn = os.environ.get("DATABASE_URL") or os.environ.get("LOCAL_DB_URL")
        if not dsn:
            raise ValueError("Database is not configured")
        conn = psycopg2.connect(dsn, connect_timeout=10)
        try:
            with conn:
                with conn.cursor(cursor_factory=RealDictCursor) as cur:
                    # Per transaction, because a transaction pooler (Supabase's port 6543) shares
                    # sessions between clients and need not honour connection options.
                    cur.execute(
                        f"SET LOCAL search_path TO pg_catalog,{schema};"
                        "SET LOCAL statement_timeout TO 10000"
                    )
                    yield cur
        finally:
            conn.close()

    def account(self, auth_id):
        with self.cursor() as cur:
            cur.execute(
                "SELECT discord_id, approved FROM dashboard.accounts "
                "WHERE auth_id=%s AND approved=true",
                (auth_id,),
            )
            return self._permitted(cur, cur.fetchone())

    @staticmethod
    def _permitted(cur, row):
        """The approved account, unless its Discord access has been revoked."""
        if not row:
            return None
        if row["discord_id"] != os.environ.get("OWNER_ID"):
            cur.execute("SELECT 1 FROM allowed_users WHERE user_id=%s", (row["discord_id"],))
            if not cur.fetchone():
                return None
        return dict(row)

    def token_account(self, token_hash):
        """The permitted account behind a live MCP token, checked on every request."""
        with self.cursor() as cur:
            cur.execute(
                """SELECT t.id,t.can_write,a.discord_id FROM dashboard.mcp_tokens t
                JOIN dashboard.accounts a ON a.auth_id=t.auth_id
                WHERE t.token_hash=%s AND t.expires_at>now() AND a.approved=true""",
                (token_hash,),
            )
            account = self._permitted(cur, cur.fetchone())
            if account:
                cur.execute(
                    """UPDATE dashboard.mcp_tokens SET last_used_at=now() WHERE id=%s AND
                    (last_used_at IS NULL OR last_used_at < now()-interval '1 minute')""",
                    (account["id"],),
                )
            return account

    def tokens(self, auth_id):
        with self.cursor() as cur:
            cur.execute(
                """SELECT id,name,can_write,created_at,expires_at,last_used_at
                FROM dashboard.mcp_tokens WHERE auth_id=%s ORDER BY created_at DESC,id""",
                (auth_id,),
            )
            return [dict(r) for r in cur.fetchall()]

    def add_token(self, auth_id, name, token_hash, can_write, days):
        with self.cursor() as cur:
            # Lock the account so parallel requests cannot exceed the limit.
            cur.execute(
                "SELECT 1 FROM dashboard.accounts WHERE auth_id=%s FOR UPDATE", (auth_id,)
            )
            cur.execute(
                "DELETE FROM dashboard.mcp_tokens WHERE auth_id=%s AND expires_at<=now()",
                (auth_id,),
            )
            cur.execute(
                "SELECT count(*) AS n FROM dashboard.mcp_tokens WHERE auth_id=%s", (auth_id,)
            )
            if cur.fetchone()["n"] >= 10:
                raise ValueError("You can have up to 10 tokens. Revoke one first.")
            cur.execute(
                """INSERT INTO dashboard.mcp_tokens (auth_id,name,token_hash,can_write,expires_at)
                VALUES (%s,%s,%s,%s,now()+%s*interval '1 day')
                RETURNING id,name,can_write,created_at,expires_at,last_used_at""",
                (auth_id, name, token_hash, can_write, days),
            )
            return dict(cur.fetchone())

    def remove_token(self, auth_id, token_id):
        with self.cursor() as cur:
            cur.execute(
                "DELETE FROM dashboard.mcp_tokens WHERE id=%s AND auth_id=%s RETURNING id",
                (token_id, auth_id),
            )
            return cur.fetchone() is not None

    def grant_account(self, token_hash):
        """The permitted account behind a live access token of a connected app."""
        with self.cursor() as cur:
            cur.execute(
                """SELECT c.id,c.can_write,a.discord_id FROM dashboard.mcp_grant_tokens t
                JOIN dashboard.mcp_grants c ON c.id=t.grant_id
                JOIN dashboard.accounts a ON a.auth_id=c.auth_id
                WHERE t.token_hash=%s AND t.kind='access' AND t.expires_at>now()
                AND a.approved=true""",
                (token_hash,),
            )
            account = self._permitted(cur, cur.fetchone())
            if account:
                cur.execute(
                    """UPDATE dashboard.mcp_grants SET last_used_at=now() WHERE id=%s AND
                    (last_used_at IS NULL OR last_used_at < now()-interval '1 minute')""",
                    (account["id"],),
                )
            return account

    def grants(self, auth_id):
        """Connected apps. One that never collected its tokens is left out."""
        with self.cursor() as cur:
            cur.execute(
                """SELECT c.id,c.client_name AS name,c.can_write,c.created_at,c.last_used_at,
                max(t.expires_at) AS expires_at FROM dashboard.mcp_grants c
                JOIN dashboard.mcp_grant_tokens t ON t.grant_id=c.id AND t.kind='refresh'
                AND t.used_at IS NULL AND t.expires_at>now()
                WHERE c.auth_id=%s GROUP BY c.id ORDER BY c.created_at DESC,c.id""",
                (auth_id,),
            )
            return [dict(r) for r in cur.fetchall()]

    def add_grant(self, auth_id, client_hash, name, redirect_uri, challenge, can_write, code_hash):
        with self.cursor() as cur:
            # Lock the account so parallel requests cannot exceed the limit.
            cur.execute(
                "SELECT 1 FROM dashboard.accounts WHERE auth_id=%s FOR UPDATE", (auth_id,)
            )
            cur.execute(
                """DELETE FROM dashboard.mcp_grants c WHERE auth_id=%s AND NOT EXISTS (
                SELECT 1 FROM dashboard.mcp_grant_tokens t
                WHERE t.grant_id=c.id AND t.used_at IS NULL AND t.expires_at>now())""",
                (auth_id,),
            )
            cur.execute(
                "SELECT count(*) AS n FROM dashboard.mcp_grants WHERE auth_id=%s", (auth_id,)
            )
            if cur.fetchone()["n"] >= 20:
                raise ValueError("You can connect up to 20 apps. Disconnect one in Settings first.")
            cur.execute(
                """INSERT INTO dashboard.mcp_grants
                (auth_id,client_hash,client_name,redirect_uri,code_challenge,can_write)
                VALUES (%s,%s,%s,%s,%s,%s) RETURNING id""",
                (auth_id, client_hash, name, redirect_uri, challenge, can_write),
            )
            cur.execute(
                """INSERT INTO dashboard.mcp_grant_tokens (token_hash,grant_id,kind,expires_at)
                VALUES (%s,%s,'code',now()+interval '1 minute')""",
                (code_hash, cur.fetchone()["id"]),
            )

    def redeem_code(self, code_hash, client_hash, redirect_uri, challenge, *issued):
        with self.cursor() as cur:
            grant = self._redeemable(cur, "code", code_hash, client_hash)
            if not grant or grant["code_challenge"] != challenge:
                return None
            if redirect_uri is not None and grant["redirect_uri"] != redirect_uri:
                return None
            return self._issue(cur, grant, code_hash, *issued)

    def redeem_refresh(self, refresh_hash, client_hash, *issued):
        with self.cursor() as cur:
            grant = self._redeemable(cur, "refresh", refresh_hash, client_hash)
            return self._issue(cur, grant, refresh_hash, *issued) if grant else None

    def _redeemable(self, cur, kind, token_hash, client_hash):
        """The grant behind an unused code or refresh token, locked. A replay means that someone
        else may hold a copy, so it disconnects the app."""
        cur.execute(
            """SELECT c.id,c.can_write,c.redirect_uri,c.code_challenge,a.discord_id,
            t.expires_at>now() AS live,t.used_at IS NOT NULL AS used,
            t.used_at>now()-interval '30 seconds' AS just_used
            FROM dashboard.mcp_grant_tokens t JOIN dashboard.mcp_grants c ON c.id=t.grant_id
            JOIN dashboard.accounts a ON a.auth_id=c.auth_id
            WHERE t.token_hash=%s AND t.kind=%s AND c.client_hash=%s AND a.approved=true
            FOR UPDATE OF t,c""",
            (token_hash, kind, client_hash),
        )
        grant = cur.fetchone()
        # An app may refresh twice at once, or retry after losing the answer.
        if not grant or not grant["live"]:
            return None
        if grant["used"] and not (kind == "refresh" and grant["just_used"]):
            cur.execute("DELETE FROM dashboard.mcp_grants WHERE id=%s", (grant["id"],))
            return None
        return self._permitted(cur, grant)

    @staticmethod
    def _issue(cur, grant, spent_hash, access_hash, refresh_hash, access_seconds):
        cur.execute(
            """UPDATE dashboard.mcp_grant_tokens SET used_at=coalesce(used_at,now())
            WHERE token_hash=%s""",
            (spent_hash,),
        )
        cur.execute(
            "DELETE FROM dashboard.mcp_grant_tokens WHERE grant_id=%s AND expires_at<=now()",
            (grant["id"],),
        )
        cur.execute(
            """INSERT INTO dashboard.mcp_grant_tokens (token_hash,grant_id,kind,expires_at)
            VALUES (%s,%s,'access',now()+%s*interval '1 second'),
            (%s,%s,'refresh',now()+interval '30 days')""",
            (access_hash, grant["id"], access_seconds, refresh_hash, grant["id"]),
        )
        return {"can_write": grant["can_write"]}

    def remove_grant(self, auth_id, grant_id):
        with self.cursor() as cur:
            cur.execute(
                "DELETE FROM dashboard.mcp_grants WHERE id=%s AND auth_id=%s RETURNING id",
                (grant_id, auth_id),
            )
            return cur.fetchone() is not None

    def revoke_grant(self, token_hash, client_hash):
        with self.cursor() as cur:
            cur.execute(
                """DELETE FROM dashboard.mcp_grants c USING dashboard.mcp_grant_tokens t
                WHERE t.grant_id=c.id AND t.token_hash=%s AND c.client_hash=%s""",
                (token_hash, client_hash),
            )

    def list_games(self, user, query="", status="all", sort="name", page=1, limit=10):
        orders = {
            "name": "lower(title),id",
            "price": "price ASC NULLS LAST,id",
            "gap": "(price-target_price) ASC NULLS LAST,id",
        }
        condition = {
            "all": "true",
            "deal": "price <= target_price",
            "watching": "(price > target_price OR target_price IS NULL)",
            "unknown": "price IS NULL",
        }[status]
        cte = """WITH latest AS (
          SELECT g.id,g.title,g.target_price,g.added_at,h.price,h.regular_price,h.store,h.fetched_at
          FROM games g LEFT JOIN LATERAL (
            SELECT price,regular_price,store,fetched_at FROM price_history
            WHERE game_id=g.id ORDER BY fetched_at DESC,id DESC LIMIT 1
          ) h ON true WHERE g.user_id=%s
        ), filtered AS (SELECT * FROM latest WHERE strpos(lower(title),lower(%s))>0 AND """
        with self.cursor() as cur:
            cur.execute(cte + condition + ") SELECT count(*) AS n FROM filtered", (user, query))
            total = cur.fetchone()["n"]
            cur.execute(
                cte
                + condition
                + ") SELECT * FROM filtered ORDER BY "
                + orders[sort]
                + " LIMIT %s OFFSET %s",
                (user, query, limit, (page - 1) * limit),
            )
            return {
                "items": [dict(r) for r in cur.fetchall()],
                "total": total,
                "page": page,
                "limit": limit,
            }

    def summary(self, user):
        with self.cursor() as cur:
            cur.execute(
                """SELECT count(*) AS games,
              count(*) FILTER (WHERE h.price<=g.target_price) AS at_target,
              count(*) FILTER (WHERE h.price IS NULL) AS unknown,
              count(*) FILTER (WHERE h.fetched_at < now()-interval '24 hours') AS stale,
              max(h.fetched_at) AS last_observed
              FROM games g LEFT JOIN LATERAL (
                SELECT price,fetched_at FROM price_history WHERE game_id=g.id
                ORDER BY fetched_at DESC,id DESC LIMIT 1
              ) h ON true WHERE g.user_id=%s""",
                (user,),
            )
            return dict(cur.fetchone())

    def game(self, user, game_id):
        with self.cursor() as cur:
            cur.execute(
                "SELECT id,title,target_price FROM games WHERE id=%s AND user_id=%s",
                (game_id, user),
            )
            row = cur.fetchone()
            return dict(row) if row else None

    def history(self, user, game_id, days):
        with self.cursor() as cur:
            cur.execute(
                """SELECT h.price,h.regular_price,h.store,h.fetched_at
              FROM price_history h JOIN games g ON g.id=h.game_id
              WHERE g.user_id=%s AND g.id=%s AND h.fetched_at>=now()-(%s*interval '1 day')
              ORDER BY h.fetched_at,h.id LIMIT 1000""",
                (user, game_id, days),
            )
            return [dict(r) for r in cur.fetchall()]

    def update_game(self, user, game_id, target):
        with self.cursor() as cur:
            cur.execute(
                "UPDATE games SET target_price=%s WHERE id=%s AND user_id=%s RETURNING id",
                (target, game_id, user),
            )
            return cur.fetchone() is not None

    def remove_game(self, user, game_id):
        with self.cursor() as cur:
            cur.execute(
                "DELETE FROM games WHERE id=%s AND user_id=%s RETURNING id", (game_id, user)
            )
            return cur.fetchone() is not None

    def add_game(self, user, title, itad_id, target):
        with self.cursor() as cur:
            # Serialize additions per user so parallel requests cannot exceed the limit.
            cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", ("dashboard:" + user,))
            cur.execute("SELECT id FROM games WHERE user_id=%s AND itad_id=%s", (user, itad_id))
            existing = cur.fetchone()
            if existing:
                return {"id": str(existing["id"]), "existing": True}
            cur.execute("SELECT count(*) AS n FROM games WHERE user_id=%s", (user,))
            if cur.fetchone()["n"] >= 100:
                raise ValueError("You can track up to 100 games.")
            cur.execute(
                """INSERT INTO games (user_id,title,itad_id,target_price)
              VALUES (%s,%s,%s,%s) RETURNING id""",
                (user, title, itad_id, target),
            )
            return dict(cur.fetchone())

    def watches(self, user):
        with self.cursor() as cur:
            cur.execute(
                """SELECT w.id,w.name,w.brand,w.target_price,h.swisstimehouse_price AS price,
                h.fetched_at FROM watches w LEFT JOIN LATERAL (
                SELECT swisstimehouse_price,fetched_at FROM watch_price_history WHERE watch_id=w.id
                ORDER BY fetched_at DESC,id DESC LIMIT 1) h ON true
                WHERE w.user_id=%s ORDER BY w.name LIMIT 100""",
                (user,),
            )
            return [dict(r) for r in cur.fetchall()]

    def update_watch(self, user, watch_id, target):
        with self.cursor() as cur:
            cur.execute(
                "UPDATE watches SET target_price=%s WHERE id=%s AND user_id=%s RETURNING id",
                (target, watch_id, user),
            )
            return cur.fetchone() is not None

    def remove_watch(self, user, watch_id):
        with self.cursor() as cur:
            cur.execute(
                "DELETE FROM watches WHERE id=%s AND user_id=%s RETURNING id", (watch_id, user)
            )
            return cur.fetchone() is not None

    def activity(self, user):
        with self.cursor() as cur:
            cur.execute(
                """SELECT 'game' AS kind,g.title,n.price,n.notified_at FROM notifications_log n
              JOIN games g ON g.id=n.game_id WHERE g.user_id=%s
              UNION ALL
              SELECT 'watch',w.name,n.price,n.notified_at FROM watch_notifications_log n
              JOIN watches w ON w.id=n.watch_id WHERE w.user_id=%s
              ORDER BY notified_at DESC LIMIT 50""",
                (user, user),
            )
            return [dict(r) for r in cur.fetchall()]

    def job_status(self):
        """Latest run of each sweep. Shared by all users, so only status and time are read."""
        latest = {}
        try:
            with self.cursor() as cur:
                cur.execute(
                    """SELECT DISTINCT ON (job_name) job_name,status,finished_at
                    FROM ops.job_runs WHERE job_name IN ('drophunter.games','drophunter.watches')
                    ORDER BY job_name,finished_at DESC"""
                )
                for row in cur.fetchall():
                    latest[row["job_name"]] = {
                        "status": row["status"],
                        "finished_at": row["finished_at"],
                    }
        except psycopg2.errors.UndefinedTable:
            pass  # Databases without the notifications migration have no run records.
        return {kind: latest.get("drophunter." + kind) for kind in ("games", "watches")}

    def export(self, user):
        with self.cursor() as cur:
            cur.execute(
                """SELECT 'game' AS type,g.title,h.price AS latest_price,g.target_price,h.store,
                h.fetched_at AS last_checked FROM games g LEFT JOIN LATERAL (
                SELECT price,store,fetched_at FROM price_history WHERE game_id=g.id
                ORDER BY fetched_at DESC,id DESC LIMIT 1) h ON true WHERE g.user_id=%s
                UNION ALL
                SELECT 'watch',w.name,h.swisstimehouse_price,w.target_price,
                CASE WHEN h.swisstimehouse_price IS NOT NULL THEN 'Swiss Time House' END,
                h.fetched_at FROM watches w LEFT JOIN LATERAL (
                SELECT swisstimehouse_price,fetched_at FROM watch_price_history WHERE watch_id=w.id
                ORDER BY fetched_at DESC,id DESC LIMIT 1) h ON true WHERE w.user_id=%s
                ORDER BY type,title""",
                (user, user),
            )
            return [dict(r) for r in cur.fetchall()]

    def settings(self, user):
        with self.cursor() as cur:
            cur.execute("SELECT email FROM allowed_users WHERE user_id=%s", (user,))
            row = cur.fetchone()
            return {"email": row["email"] if row else None}

    def set_email(self, user, email):
        with self.cursor() as cur:
            if user == os.environ.get("OWNER_ID"):
                cur.execute(
                    """INSERT INTO allowed_users (user_id,email) VALUES (%s,%s)
                    ON CONFLICT (user_id) DO UPDATE SET email=EXCLUDED.email""",
                    (user, email),
                )
            else:
                cur.execute("UPDATE allowed_users SET email=%s WHERE user_id=%s", (email, user))
                if not cur.rowcount:
                    raise PermissionError("Your access was revoked. Contact the owner.")
