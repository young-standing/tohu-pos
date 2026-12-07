CREATE TABLE branches (
    id BIGSERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    code VARCHAR(50) NOT NULL UNIQUE,
    address TEXT,
    phone VARCHAR(30),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
    id BIGSERIAL PRIMARY KEY,
    branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
    username VARCHAR(100) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role VARCHAR(30) NOT NULL DEFAULT 'cashier',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT users_role_check
    CHECK (role IN ('owner', 'admin', 'manager', 'cashier'))
);

CREATE TABLE categories (
    id BIGSERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE products (
    id BIGSERIAL PRIMARY KEY,
    category_id BIGINT REFERENCES categories(id) ON DELETE SET NULL,
    name VARCHAR(150) NOT NULL,
    sku VARCHAR(100) UNIQUE,
    barcode VARCHAR(100) UNIQUE,

    selling_price NUMERIC(14,2) NOT NULL DEFAULT 0,
    cost_price NUMERIC(14,2) NOT NULL DEFAULT 0,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT products_selling_price_check
    CHECK (selling_price >= 0),

    CONSTRAINT products_cost_price_check
    CHECK (cost_price >= 0)
);

CREATE TABLE inventory (
    id BIGSERIAL PRIMARY KEY,
    branch_id BIGINT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,

    quantity NUMERIC(14,3) NOT NULL DEFAULT 0,
    reorder_level NUMERIC(14,3) NOT NULL DEFAULT 0,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (branch_id, product_id)
);

CREATE TABLE promotions (
    id BIGSERIAL PRIMARY KEY,

    name VARCHAR(150) NOT NULL,
    description TEXT,

    discount_type VARCHAR(20) NOT NULL DEFAULT 'percentage',
    discount_value NUMERIC(10,2) NOT NULL,

    minimum_spend NUMERIC(14,2) NOT NULL DEFAULT 0,

    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT promotions_discount_type_check
    CHECK (discount_type IN ('percentage', 'fixed')),

    CONSTRAINT promotions_discount_value_check
    CHECK (discount_value >= 0)
);

CREATE TABLE promotions (
    id BIGSERIAL PRIMARY KEY,

    name VARCHAR(150) NOT NULL,
    code VARCHAR(50) UNIQUE,
    description TEXT,

    discount_type VARCHAR(20) NOT NULL DEFAULT 'percentage',
    discount_value NUMERIC(10,2) NOT NULL,

    minimum_spend NUMERIC(14,2) NOT NULL DEFAULT 0,
    max_discount_amount NUMERIC(14,2),

    order_scope VARCHAR(20) NOT NULL DEFAULT 'all',

    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,

    is_stackable BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT promotions_discount_type_check
    CHECK (discount_type IN ('percentage', 'fixed')),

    CONSTRAINT promotions_discount_value_check
    CHECK (discount_value >= 0),

    CONSTRAINT promotions_percentage_check
    CHECK (
        discount_type <> 'percentage'
        OR discount_value <= 100
    ),

    CONSTRAINT promotions_order_scope_check
    CHECK (order_scope IN ('all', 'dine_in', 'take_away'))
);

CREATE TABLE promotion_branches (
    promotion_id BIGINT NOT NULL
        REFERENCES promotions(id) ON DELETE CASCADE,

    branch_id BIGINT NOT NULL
        REFERENCES branches(id) ON DELETE CASCADE,

    PRIMARY KEY (promotion_id, branch_id)
);

CREATE TABLE promotion_categories (
    promotion_id BIGINT NOT NULL
        REFERENCES promotions(id) ON DELETE CASCADE,

    category_id BIGINT NOT NULL
        REFERENCES categories(id) ON DELETE CASCADE,

    PRIMARY KEY (promotion_id, category_id)
);

CREATE TABLE promotion_products (
    promotion_id BIGINT NOT NULL
        REFERENCES promotions(id) ON DELETE CASCADE,

    product_id BIGINT NOT NULL
        REFERENCES products(id) ON DELETE CASCADE,

    PRIMARY KEY (promotion_id, product_id)
);

CREATE TABLE sales (
    id BIGSERIAL PRIMARY KEY,

    branch_id BIGINT NOT NULL REFERENCES branches(id),
    cashier_id BIGINT REFERENCES users(id) ON DELETE SET NULL,

    promotion_id BIGINT REFERENCES promotions(id) ON DELETE SET NULL,

    receipt_no VARCHAR(100) NOT NULL,

    order_type VARCHAR(20) NOT NULL DEFAULT 'dine_in',

    subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,

    discount_percent NUMERIC(10,2) NOT NULL DEFAULT 0,
    discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0,

    tax NUMERIC(14,2) NOT NULL DEFAULT 0,
    total NUMERIC(14,2) NOT NULL DEFAULT 0,

    status VARCHAR(30) NOT NULL DEFAULT 'completed',

    sold_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (branch_id, receipt_no),

    CONSTRAINT sales_order_type_check
    CHECK (order_type IN ('dine_in', 'take_away')),

    CONSTRAINT sales_status_check
    CHECK (status IN ('pending', 'completed', 'cancelled', 'refunded')),

    CONSTRAINT sales_discount_percent_check
    CHECK (discount_percent >= 0 AND discount_percent <= 100)
);

CREATE TABLE sales (
    id BIGSERIAL PRIMARY KEY,

    branch_id BIGINT NOT NULL REFERENCES branches(id),
    cashier_id BIGINT REFERENCES users(id) ON DELETE SET NULL,

    receipt_no VARCHAR(100) NOT NULL,

    subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
    discount NUMERIC(14,2) NOT NULL DEFAULT 0,
    tax NUMERIC(14,2) NOT NULL DEFAULT 0,
    total NUMERIC(14,2) NOT NULL DEFAULT 0,

    status VARCHAR(30) NOT NULL DEFAULT 'completed',

    sold_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (branch_id, receipt_no),

    CONSTRAINT sales_status_check
    CHECK (status IN ('pending', 'completed', 'cancelled', 'refunded'))
);

CREATE TABLE sale_items (
    id BIGSERIAL PRIMARY KEY,

    sale_id BIGINT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id BIGINT REFERENCES products(id) ON DELETE SET NULL,

    product_name VARCHAR(150) NOT NULL,

    quantity NUMERIC(14,3) NOT NULL,
    unit_price NUMERIC(14,2) NOT NULL,
    unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
    discount NUMERIC(14,2) NOT NULL DEFAULT 0,
    line_total NUMERIC(14,2) NOT NULL,

    CONSTRAINT sale_items_quantity_check
    CHECK (quantity > 0)
);

CREATE TABLE payments (
    id BIGSERIAL PRIMARY KEY,

    sale_id BIGINT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,

    method VARCHAR(30) NOT NULL,
    amount NUMERIC(14,2) NOT NULL,

    reference VARCHAR(150),
    paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT payments_method_check
    CHECK (method IN ('cash', 'card', 'mobile', 'bank', 'other')),

    CONSTRAINT payments_amount_check
    CHECK (amount >= 0)
);

CREATE TABLE stock_movements (
    id BIGSERIAL PRIMARY KEY,

    branch_id BIGINT NOT NULL REFERENCES branches(id),
    product_id BIGINT NOT NULL REFERENCES products(id),

    movement_type VARCHAR(30) NOT NULL,

    quantity_change NUMERIC(14,3) NOT NULL,

    reference_type VARCHAR(50),
    reference_id BIGINT,

    note TEXT,

    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT stock_movement_type_check
    CHECK (
        movement_type IN (
            'purchase',
            'sale',
            'adjustment',
            'transfer_in',
            'transfer_out',
            'return'
        )
    )
);

CREATE INDEX idx_sales_branch_sold_at
ON sales(branch_id, sold_at);

CREATE INDEX idx_stock_movements_product
ON stock_movements(product_id, created_at);

CREATE INDEX idx_stock_movements_branch
ON stock_movements(branch_id, created_at);
