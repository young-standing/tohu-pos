BEGIN;

ALTER TABLE users
DROP CONSTRAINT IF EXISTS users_username_key;

CREATE UNIQUE INDEX IF NOT EXISTS
idx_users_username_lower_unique
ON users (LOWER(username));

COMMIT;
