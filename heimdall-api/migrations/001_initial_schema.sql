-- =============================================================================
-- Heimdall API - Initial Schema (v0.1.0)
-- Multi-tenant strict isolation by org_id
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN
    CREATE TYPE workspace_type AS ENUM ('personal', 'enterprise');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE workspace_status AS ENUM ('active', 'suspended', 'archived');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- 1. WORKSPACES (synced with Zitadel Organizations)
CREATE TABLE IF NOT EXISTS workspaces (
    org_id          VARCHAR(64) PRIMARY KEY,
    slug            VARCHAR(80) NOT NULL UNIQUE,
    name            VARCHAR(120) NOT NULL,
    type            workspace_type NOT NULL,
    owner_user_id   VARCHAR(64) NOT NULL,
    status          workspace_status NOT NULL DEFAULT 'active',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces (owner_user_id, type);

-- 2. WORKSPACE MODULES (Entitlements synced with Zitadel Project Grants)
CREATE TABLE IF NOT EXISTS workspace_modules (
    org_id          VARCHAR(64) NOT NULL REFERENCES workspaces(org_id) ON DELETE CASCADE,
    module_id       VARCHAR(64) NOT NULL,
    enabled         BOOLEAN NOT NULL DEFAULT TRUE,
    plan_tier       VARCHAR(32) NOT NULL DEFAULT 'standard',
    granted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (org_id, module_id)
);

-- 3. RESOURCE GRANTS (Layer 2 AuthZ PDP — per-resource permissions)
CREATE TABLE IF NOT EXISTS resource_grants (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL REFERENCES workspaces(org_id) ON DELETE CASCADE,
    user_id         VARCHAR(64) NOT NULL,
    module_id       VARCHAR(64) NOT NULL,
    resource_type   VARCHAR(64) NOT NULL,
    resource_id     VARCHAR(128) NOT NULL,
    action          VARCHAR(64) NOT NULL,
    effect          VARCHAR(8) NOT NULL DEFAULT 'allow' CHECK (effect IN ('allow', 'deny')),
    granted_by      VARCHAR(64) NOT NULL,
    expires_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, user_id, module_id, resource_type, resource_id, action)
);

CREATE INDEX IF NOT EXISTS idx_resource_grants_lookup
    ON resource_grants (org_id, user_id, module_id, resource_type, resource_id, action);

-- 4. SCOPED PERSONAL ACCESS TOKENS (MCP Local / CLI / Headless)
CREATE TABLE IF NOT EXISTS personal_access_tokens (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL REFERENCES workspaces(org_id) ON DELETE CASCADE,
    user_id         VARCHAR(64) NOT NULL,
    name            VARCHAR(100) NOT NULL,
    token_prefix    VARCHAR(32) NOT NULL UNIQUE,
    token_hash      VARCHAR(128) NOT NULL,
    allowed_modules TEXT[] NOT NULL,
    scopes          TEXT[] NOT NULL,
    resource_filter JSONB,
    last_used_at    TIMESTAMPTZ,
    expires_at      TIMESTAMPTZ NOT NULL,
    revoked_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pats_user_org
    ON personal_access_tokens (org_id, user_id) WHERE revoked_at IS NULL;

-- 5. AUDIT LOGS
CREATE TABLE IF NOT EXISTS audit_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL,
    actor_user_id   VARCHAR(64) NOT NULL,
    actor_module    VARCHAR(64),
    event_type      VARCHAR(80) NOT NULL,
    target_type     VARCHAR(64),
    target_id       VARCHAR(128),
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_org_time ON audit_logs (org_id, created_at DESC);
