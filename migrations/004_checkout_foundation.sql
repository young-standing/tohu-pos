BEGIN;

-- =========================================
-- SALE ITEM: VARIANT + NOTES
-- =========================================

ALTER TABLE sale_items
ADD COLUMN IF NOT EXISTS variant_id BIGINT
    REFERENCES product_variants(id) ON DELETE SET NULL;

ALTER TABLE sale_items
ADD COLUMN IF NOT EXISTS variant_name VARCHAR(100);

ALTER TABLE sale_items
ADD COLUMN IF NOT EXISTS note TEXT;


-- =========================================
-- MODIFIERS SELECTED ON EACH SOLD ITEM
-- Snapshot names/prices so old receipts remain correct
-- =========================================

CREATE TABLE IF NOT EXISTS sale_item_modifiers (
    id BIGSERIAL PRIMARY KEY,

    sale_item_id BIGINT NOT NULL
        REFERENCES sale_items(id) ON DELETE CASCADE,

    modifier_id BIGINT
        REFERENCES modifiers(id) ON DELETE SET NULL,

    modifier_name VARCHAR(150) NOT NULL,

    option_id BIGINT
        REFERENCES modifier_options(id) ON DELETE SET NULL,

    option_name VARCHAR(150) NOT NULL,

    price_adjustment NUMERIC(14,2) NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- =========================================
-- EXACT INGREDIENT USAGE SNAPSHOT
-- Used for audit + future refunds
-- =========================================

CREATE TABLE IF NOT EXISTS sale_item_ingredients (
    id BIGSERIAL PRIMARY KEY,

    sale_item_id BIGINT NOT NULL
        REFERENCES sale_items(id) ON DELETE CASCADE,

    ingredient_id BIGINT
        REFERENCES ingredients(id) ON DELETE SET NULL,

    ingredient_name VARCHAR(150) NOT NULL,

    unit VARCHAR(20) NOT NULL,

    quantity_used NUMERIC(14,3) NOT NULL,

    CONSTRAINT sale_item_ingredient_quantity_check
    CHECK (quantity_used > 0)
);


-- =========================================
-- SAFE DAILY RECEIPT COUNTER PER BRANCH
-- =========================================

CREATE TABLE IF NOT EXISTS receipt_sequences (
    branch_id BIGINT NOT NULL
        REFERENCES branches(id) ON DELETE CASCADE,

    business_date DATE NOT NULL,

    last_number BIGINT NOT NULL DEFAULT 0,

    PRIMARY KEY (branch_id, business_date),

    CONSTRAINT receipt_sequence_number_check
    CHECK (last_number >= 0)
);


-- =========================================
-- SALE EXTRA INFO
-- =========================================

ALTER TABLE sales
ADD COLUMN IF NOT EXISTS customer_name VARCHAR(150);

ALTER TABLE sales
ADD COLUMN IF NOT EXISTS note TEXT;


-- =========================================
-- INDEXES
-- =========================================

CREATE INDEX IF NOT EXISTS idx_sale_items_variant
ON sale_items(variant_id);

CREATE INDEX IF NOT EXISTS idx_sale_item_modifiers_item
ON sale_item_modifiers(sale_item_id);

CREATE INDEX IF NOT EXISTS idx_sale_item_ingredients_item
ON sale_item_ingredients(sale_item_id);

CREATE INDEX IF NOT EXISTS idx_sale_item_ingredients_ingredient
ON sale_item_ingredients(ingredient_id);

COMMIT;
