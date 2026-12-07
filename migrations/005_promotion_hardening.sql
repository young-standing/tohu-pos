BEGIN;

-- Optional promo/coupon code
ALTER TABLE promotions
ADD COLUMN IF NOT EXISTS code VARCHAR(50);

-- Maximum discount cap
ALTER TABLE promotions
ADD COLUMN IF NOT EXISTS max_discount_amount NUMERIC(14,2);

-- all / dine_in / take_away
ALTER TABLE promotions
ADD COLUMN IF NOT EXISTS order_scope VARCHAR(20)
NOT NULL DEFAULT 'all';


-- Promotion code must be unique when provided
CREATE UNIQUE INDEX IF NOT EXISTS idx_promotions_code_unique
ON promotions(code)
WHERE code IS NOT NULL;


-- Percentage promotion cannot exceed 100%
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'promotions_percentage_max_check'
    ) THEN
        ALTER TABLE promotions
        ADD CONSTRAINT promotions_percentage_max_check
        CHECK (
            discount_type <> 'percentage'
            OR discount_value <= 100
        );
    END IF;
END
$$;


-- Minimum spend cannot be negative
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'promotions_minimum_spend_check'
    ) THEN
        ALTER TABLE promotions
        ADD CONSTRAINT promotions_minimum_spend_check
        CHECK (minimum_spend >= 0);
    END IF;
END
$$;


-- Maximum discount cannot be negative
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'promotions_max_discount_check'
    ) THEN
        ALTER TABLE promotions
        ADD CONSTRAINT promotions_max_discount_check
        CHECK (
            max_discount_amount IS NULL
            OR max_discount_amount >= 0
        );
    END IF;
END
$$;


-- Restrict order scope
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'promotions_order_scope_check'
    ) THEN
        ALTER TABLE promotions
        ADD CONSTRAINT promotions_order_scope_check
        CHECK (
            order_scope IN (
                'all',
                'dine_in',
                'take_away'
            )
        );
    END IF;
END
$$;

COMMIT;
