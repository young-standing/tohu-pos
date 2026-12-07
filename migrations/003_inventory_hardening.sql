BEGIN;

-- Ingredient stock movement history
CREATE TABLE ingredient_stock_movements (
    id BIGSERIAL PRIMARY KEY,

    branch_id BIGINT NOT NULL
        REFERENCES branches(id),

    ingredient_id BIGINT NOT NULL
        REFERENCES ingredients(id),

    movement_type VARCHAR(30) NOT NULL,

    quantity_change NUMERIC(14,3) NOT NULL,

    reference_type VARCHAR(50),
    reference_id BIGINT,

    note TEXT,

    created_by BIGINT
        REFERENCES users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT ingredient_movement_type_check
    CHECK (
        movement_type IN (
            'purchase',
            'sale',
            'adjustment',
            'transfer_in',
            'transfer_out',
            'return',
            'waste'
        )
    ),

    CONSTRAINT ingredient_quantity_change_check
    CHECK (quantity_change <> 0)
);

CREATE INDEX idx_ingredient_movements_branch
ON ingredient_stock_movements(branch_id, created_at);

CREATE INDEX idx_ingredient_movements_ingredient
ON ingredient_stock_movements(ingredient_id, created_at);


-- Product တစ်ခုမှာ default variant တစ်ခုပဲရှိစေမယ်
CREATE UNIQUE INDEX idx_product_one_default_variant
ON product_variants(product_id)
WHERE is_default = TRUE;


-- Variant တစ်ခုအတွက် active recipe တစ်ခုပဲရှိစေမယ်
CREATE UNIQUE INDEX idx_recipe_one_active_variant
ON recipes(variant_id)
WHERE variant_id IS NOT NULL AND is_active = TRUE;


-- Variant မရှိတဲ့ base product recipe တစ်ခုပဲရှိစေမယ်
CREATE UNIQUE INDEX idx_recipe_one_active_base
ON recipes(product_id)
WHERE variant_id IS NULL AND is_active = TRUE;

COMMIT;

