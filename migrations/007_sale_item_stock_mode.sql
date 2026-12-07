BEGIN;

ALTER TABLE sale_items
ADD COLUMN IF NOT EXISTS stock_mode VARCHAR(20);

-- Existing sales ကို backfill
UPDATE sale_items si
SET stock_mode =
    CASE
        WHEN EXISTS (
            SELECT 1
            FROM sale_item_ingredients sii
            WHERE sii.sale_item_id = si.id
        )
        THEN 'recipe'
        ELSE 'product'
    END
WHERE stock_mode IS NULL;

ALTER TABLE sale_items
ALTER COLUMN stock_mode SET DEFAULT 'product';

ALTER TABLE sale_items
ALTER COLUMN stock_mode SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'sale_items_stock_mode_check'
    ) THEN
        ALTER TABLE sale_items
        ADD CONSTRAINT sale_items_stock_mode_check
        CHECK (
            stock_mode IN (
                'product',
                'recipe'
            )
        );
    END IF;
END
$$;

COMMIT;
