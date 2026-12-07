BEGIN;

-- =========================================
-- SALES STATUS
-- Add partially_refunded
-- =========================================

ALTER TABLE sales
DROP CONSTRAINT IF EXISTS sales_status_check;

ALTER TABLE sales
ADD CONSTRAINT sales_status_check
CHECK (
    status IN (
        'pending',
        'completed',
        'partially_refunded',
        'cancelled',
        'refunded'
    )
);


-- =========================================
-- REFUND HEADER
-- =========================================

CREATE TABLE refunds (
    id BIGSERIAL PRIMARY KEY,

    sale_id BIGINT NOT NULL
        REFERENCES sales(id),

    processed_by BIGINT
        REFERENCES users(id)
        ON DELETE SET NULL,

    reason TEXT,

    refund_amount NUMERIC(14,2)
        NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW(),

    CONSTRAINT refunds_amount_check
    CHECK (refund_amount >= 0)
);


-- =========================================
-- REFUND ITEMS
-- =========================================

CREATE TABLE refund_items (
    id BIGSERIAL PRIMARY KEY,

    refund_id BIGINT NOT NULL
        REFERENCES refunds(id)
        ON DELETE CASCADE,

    sale_item_id BIGINT NOT NULL
        REFERENCES sale_items(id),

    quantity NUMERIC(14,3)
        NOT NULL,

    refund_amount NUMERIC(14,2)
        NOT NULL DEFAULT 0,

    restore_stock BOOLEAN
        NOT NULL DEFAULT FALSE,

    CONSTRAINT refund_items_quantity_check
    CHECK (quantity > 0),

    CONSTRAINT refund_items_amount_check
    CHECK (refund_amount >= 0)
);


-- =========================================
-- REFUND PAYMENTS
-- Money returned to customer
-- =========================================

CREATE TABLE refund_payments (
    id BIGSERIAL PRIMARY KEY,

    refund_id BIGINT NOT NULL
        REFERENCES refunds(id)
        ON DELETE CASCADE,

    method VARCHAR(30)
        NOT NULL,

    amount NUMERIC(14,2)
        NOT NULL,

    reference VARCHAR(150),

    created_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW(),

    CONSTRAINT refund_payment_method_check
    CHECK (
        method IN (
            'cash',
            'card',
            'mobile',
            'bank',
            'other'
        )
    ),

    CONSTRAINT refund_payment_amount_check
    CHECK (amount > 0)
);


-- =========================================
-- INDEXES
-- =========================================

CREATE INDEX idx_refunds_sale
ON refunds(sale_id, created_at);

CREATE INDEX idx_refund_items_sale_item
ON refund_items(sale_item_id);

CREATE INDEX idx_refund_payments_refund
ON refund_payments(refund_id);

COMMIT;

