-- Additive: apps connected to /mcp by signing in (OAuth). Requires dashboard_access.
-- Codes and tokens are stored as hashes only.
BEGIN;
CREATE TABLE IF NOT EXISTS dashboard.mcp_grants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    auth_id uuid NOT NULL REFERENCES dashboard.accounts (auth_id) ON DELETE CASCADE,
    client_hash text NOT NULL CHECK (client_hash ~ '^[0-9a-f]{64}$'),
    client_name text NOT NULL CHECK (char_length(client_name) BETWEEN 1 AND 80),
    redirect_uri text NOT NULL,
    code_challenge text NOT NULL,
    can_write boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_mcp_grants_auth_id ON dashboard.mcp_grants (auth_id);
-- Used codes and refresh tokens stay until they expire, so that a replay is recognised.
CREATE TABLE IF NOT EXISTS dashboard.mcp_grant_tokens (
    token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    grant_id uuid NOT NULL REFERENCES dashboard.mcp_grants (id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('code', 'access', 'refresh')),
    expires_at timestamptz NOT NULL,
    used_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_mcp_grant_tokens_grant ON dashboard.mcp_grant_tokens (grant_id);
ALTER TABLE dashboard.mcp_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard.mcp_grant_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dashboard.mcp_grants, dashboard.mcp_grant_tokens FROM PUBLIC;
-- A trusted server role/table owner is required; no client-facing policies.
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
        REVOKE ALL ON dashboard.mcp_grants, dashboard.mcp_grant_tokens FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
        REVOKE ALL ON dashboard.mcp_grants, dashboard.mcp_grant_tokens FROM authenticated;
    END IF;
END $$;
COMMIT;
