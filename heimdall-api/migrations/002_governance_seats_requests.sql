-- =============================================================================
-- Heimdall API - Migration 002: Governance, Seat Limits & Access Requests
-- =============================================================================

ALTER TABLE workspaces
    ADD COLUMN IF NOT EXISTS max_users INT CHECK (max_users IS NULL OR max_users > 0);

ALTER TABLE workspace_modules
    ADD COLUMN IF NOT EXISTS max_seats INT NOT NULL DEFAULT 5 CHECK (max_seats >= 0);

-- 1. WORKSPACE MEMBERS (invited / active / suspended — no self-registration)
CREATE TABLE IF NOT EXISTS workspace_members (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL REFERENCES workspaces(org_id) ON DELETE CASCADE,
    user_id         VARCHAR(64),
    email           VARCHAR(255) NOT NULL,
    display_name    VARCHAR(120),
    org_role        VARCHAR(32) NOT NULL DEFAULT 'org:member'
                    CHECK (org_role IN ('org:owner', 'org:admin', 'org:member')),
    status          VARCHAR(16) NOT NULL DEFAULT 'invited'
                    CHECK (status IN ('invited', 'active', 'suspended')),
    invited_by      VARCHAR(64) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, email)
);

CREATE INDEX IF NOT EXISTS idx_workspace_members_org
    ON workspace_members (org_id, status);

-- 2. MODULE SEAT ASSIGNMENTS (hard transactional seat limit per org + module)
CREATE TABLE IF NOT EXISTS module_seat_assignments (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL,
    module_id       VARCHAR(64) NOT NULL,
    user_id         VARCHAR(64) NOT NULL,
    assigned_by     VARCHAR(64) NOT NULL,
    assigned_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, module_id, user_id),
    FOREIGN KEY (org_id, module_id)
        REFERENCES workspace_modules(org_id, module_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_seat_assignments_org_mod
    ON module_seat_assignments (org_id, module_id);

-- 3. ACCESS REQUESTS (approval queue for new users, seats, modules, permissions)
DO $$ BEGIN
    CREATE TYPE access_request_type AS ENUM (
        'new_user',
        'module_access',
        'seat_upgrade',
        'resource_permission'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE access_request_status AS ENUM ('pending', 'approved', 'rejected');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS access_requests (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL REFERENCES workspaces(org_id) ON DELETE CASCADE,
    requested_by    VARCHAR(64) NOT NULL,
    request_type    access_request_type NOT NULL,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    justification   TEXT,
    status          access_request_status NOT NULL DEFAULT 'pending',
    reviewed_by     VARCHAR(64),
    review_note     TEXT,
    reviewed_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_access_requests_status
    ON access_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_access_requests_org
    ON access_requests (org_id, created_at DESC);
