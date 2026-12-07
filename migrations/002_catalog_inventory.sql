BEGIN;

-- =========================================
-- PRODUCT VARIANTS
-- Small / Medium / Large / Hot / Iced SKU
-- =========================================

CREATE TABLE product_variants (
    id BIGSERIAL PRIMARY KEY,

    product_id BIGINT NOT NULL
        REFERENCES products(id) ON DELETE CASCADE,

    name VARCHAR(100) NOT NULL,

    sku VARCHAR(100) UNIQUE,
    barcode VARCHAR(100) UNIQUE,

    selling_price NUMERIC(14,2),
    cost_price NUMERIC(14,2),

    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (product_id, name),

    CONSTRAINT variant_selling_price_check
    CHECK (selling_price IS NULL OR selling_price >= 0),

    CONSTRAINT variant_cost_price_check
    CHECK (cost_price IS NULL OR cost_price >= 0)
);


-- =========================================
-- INGREDIENTS
-- Beans / Milk / Syrup / Cup / Pearl etc.
-- =========================================

CREATE TABLE ingredients (
    id BIGSERIAL PRIMARY KEY,

    name VARCHAR(150) NOT NULL UNIQUE,

    sku VARCHAR(100) UNIQUE,

    unit VARCHAR(20) NOT NULL,

    cost_per_unit NUMERIC(14,4) NOT NULL DEFAULT 0,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT ingredient_unit_check
    CHECK (
        unit IN (
            'g',
            'kg',
            'ml',
            'l',
            'pcs'
        )
    ),

    CONSTRAINT ingredient_cost_check
    CHECK (cost_per_unit >= 0)
);


-- =========================================
-- INGREDIENT STOCK PER BRANCH
-- =========================================

CREATE TABLE branch_ingredient_inventory (
    branch_id BIGINT NOT NULL
        REFERENCES branches(id) ON DELETE CASCADE,

    ingredient_id BIGINT NOT NULL
        REFERENCES ingredients(id) ON DELETE CASCADE,

    quantity NUMERIC(14,3) NOT NULL DEFAULT 0,

    reorder_level NUMERIC(14,3) NOT NULL DEFAULT 0,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (branch_id, ingredient_id),

    CONSTRAINT ingredient_inventory_quantity_check
    CHECK (quantity >= 0),

    CONSTRAINT ingredient_inventory_reorder_check
    CHECK (reorder_level >= 0)
);


-- =========================================
-- RECIPE HEADER
-- Product or specific variant recipe
-- =========================================

CREATE TABLE recipes (
    id BIGSERIAL PRIMARY KEY,

    product_id BIGINT NOT NULL
        REFERENCES products(id) ON DELETE CASCADE,

    variant_id BIGINT
        REFERENCES product_variants(id) ON DELETE CASCADE,

    name VARCHAR(150),

    yield_quantity NUMERIC(14,3) NOT NULL DEFAULT 1,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT recipe_yield_check
    CHECK (yield_quantity > 0)
);


-- =========================================
-- INGREDIENTS USED BY EACH RECIPE
-- =========================================

CREATE TABLE recipe_items (
    id BIGSERIAL PRIMARY KEY,

    recipe_id BIGINT NOT NULL
        REFERENCES recipes(id) ON DELETE CASCADE,

    ingredient_id BIGINT NOT NULL
        REFERENCES ingredients(id),

    quantity_required NUMERIC(14,3) NOT NULL,

    waste_percent NUMERIC(6,2) NOT NULL DEFAULT 0,

    UNIQUE (recipe_id, ingredient_id),

    CONSTRAINT recipe_quantity_check
    CHECK (quantity_required > 0),

    CONSTRAINT recipe_waste_check
    CHECK (waste_percent >= 0 AND waste_percent <= 100)
);


-- =========================================
-- MODIFIER GROUPS
-- e.g. Sugar Level / Topping / Extra Shot
-- =========================================

CREATE TABLE modifiers (
    id BIGSERIAL PRIMARY KEY,

    name VARCHAR(150) NOT NULL,

    selection_type VARCHAR(20) NOT NULL DEFAULT 'single',

    minimum_select INTEGER NOT NULL DEFAULT 0,
    maximum_select INTEGER NOT NULL DEFAULT 1,

    is_required BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT modifier_selection_type_check
    CHECK (selection_type IN ('single', 'multiple')),

    CONSTRAINT modifier_selection_count_check
    CHECK (
        minimum_select >= 0
        AND maximum_select >= minimum_select
    )
);


-- =========================================
-- OPTIONS INSIDE MODIFIER
-- e.g. 0%, 50%, 100%, Extra Shot
-- =========================================

CREATE TABLE modifier_options (
    id BIGSERIAL PRIMARY KEY,

    modifier_id BIGINT NOT NULL
        REFERENCES modifiers(id) ON DELETE CASCADE,

    name VARCHAR(150) NOT NULL,

    price_adjustment NUMERIC(14,2) NOT NULL DEFAULT 0,

    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    sort_order INTEGER NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (modifier_id, name)
);


-- =========================================
-- WHICH PRODUCTS CAN USE WHICH MODIFIERS
-- =========================================

CREATE TABLE product_modifiers (
    product_id BIGINT NOT NULL
        REFERENCES products(id) ON DELETE CASCADE,

    modifier_id BIGINT NOT NULL
        REFERENCES modifiers(id) ON DELETE CASCADE,

    sort_order INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (product_id, modifier_id)
);


-- =========================================
-- MODIFIER OPTION INGREDIENT USAGE
-- Extra Shot may consume 18g beans, etc.
-- =========================================

CREATE TABLE modifier_option_ingredients (
    modifier_option_id BIGINT NOT NULL
        REFERENCES modifier_options(id) ON DELETE CASCADE,

    ingredient_id BIGINT NOT NULL
        REFERENCES ingredients(id),

    quantity_required NUMERIC(14,3) NOT NULL,

    PRIMARY KEY (modifier_option_id, ingredient_id),

    CONSTRAINT modifier_ingredient_quantity_check
    CHECK (quantity_required > 0)
);


CREATE INDEX idx_variants_product
ON product_variants(product_id);

CREATE INDEX idx_recipes_product
ON recipes(product_id);

CREATE INDEX idx_recipes_variant
ON recipes(variant_id);

CREATE INDEX idx_recipe_items_ingredient
ON recipe_items(ingredient_id);

CREATE INDEX idx_ingredient_inventory_branch
ON branch_ingredient_inventory(branch_id);

COMMIT;
