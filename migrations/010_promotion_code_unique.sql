BEGIN;

DROP INDEX IF EXISTS idx_promotions_code_unique;

CREATE UNIQUE INDEX idx_promotions_code_unique
ON promotions (LOWER(code))
WHERE code IS NOT NULL;

COMMIT;
