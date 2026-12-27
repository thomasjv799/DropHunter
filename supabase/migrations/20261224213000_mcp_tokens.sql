-- Additive: access tokens for MCP clients. Requires dashboard_access. Only hashes are stored.
BEGIN;
CREATE TABLE IF NOT EXISTS dashboard.mcp_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    auth_id uuid NOT NULL REFERENCES dashboard.accounts (auth_id) ON DELETE CASCADE,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
    token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    can_write boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_auth_id ON dashboard.mcp_tokens (auth_id);
ALTER TABLE dashboard.mcp_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dashboard.mcp_tokens FROM PUBLIC;
-- A trusted server role/table owner is required; no client-facing policies.
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
        REVOKE ALL ON dashboard.mcp_tokens FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
        REVOKE ALL ON dashboard.mcp_tokens FROM authenticated;
    END IF;
END $$;
COMMIT;
