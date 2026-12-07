BEGIN;

CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGSERIAL PRIMARY KEY,

    user_id BIGINT
        REFERENCES users(id)
        ON DELETE SET NULL,

    username VARCHAR(100),

    user_role VARCHAR(30),

    branch_id BIGINT
        REFERENCES branches(id)
        ON DELETE SET NULL,

    action VARCHAR(100) NOT NULL,

    entity_type VARCHAR(100) NOT NULL,

    entity_id BIGINT,

    before_data JSONB,

    after_data JSONB,

    metadata JSONB NOT NULL
        DEFAULT '{}'::jsonb,

    created_at TIMESTAMPTZ NOT NULL
        DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS
idx_audit_logs_created_at
ON audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS
idx_audit_logs_user_id
ON audit_logs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS
idx_audit_logs_branch_id
ON audit_logs (branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS
idx_audit_logs_action
ON audit_logs (action, created_at DESC);

CREATE INDEX IF NOT EXISTS
idx_audit_logs_entity
ON audit_logs (
    entity_type,
    entity_id,
    created_at DESC
);

COMMIT;
