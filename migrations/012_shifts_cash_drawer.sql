BEGIN;

-- =====================================================
-- SHIFTS
-- =====================================================

CREATE TABLE IF NOT EXISTS shifts (
    id BIGSERIAL PRIMARY KEY,

    branch_id BIGINT NOT NULL
        REFERENCES branches(id)
        ON DELETE RESTRICT,

    user_id BIGINT NOT NULL
        REFERENCES users(id)
        ON DELETE RESTRICT,

    status VARCHAR(20)
        NOT NULL DEFAULT 'open',

    opening_cash NUMERIC(14,2)
        NOT NULL DEFAULT 0,

    expected_cash NUMERIC(14,2),

    closing_cash NUMERIC(14,2),

    difference NUMERIC(14,2),

    opening_note TEXT,

    closing_note TEXT,

    opened_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW(),

    closed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW(),

    CONSTRAINT shifts_status_check
    CHECK (
        status IN (
            'open',
            'closed'
        )
    ),

    CONSTRAINT shifts_opening_cash_check
    CHECK (
        opening_cash >= 0
    ),

    CONSTRAINT shifts_closing_cash_check
    CHECK (
        closing_cash IS NULL
        OR closing_cash >= 0
    ),

    CONSTRAINT shifts_closed_state_check
    CHECK (
        (
            status = 'open'
            AND closed_at IS NULL
        )
        OR
        (
            status = 'closed'
            AND closed_at IS NOT NULL
        )
    )
);


-- User တစ်ယောက်မှာ open shift တစ်ခုပဲရှိနိုင်
CREATE UNIQUE INDEX IF NOT EXISTS
idx_shifts_one_open_per_user
ON shifts(user_id)
WHERE status = 'open';


CREATE INDEX IF NOT EXISTS
idx_shifts_branch_status
ON shifts(
    branch_id,
    status,
    opened_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_shifts_user_opened
ON shifts(
    user_id,
    opened_at DESC
);


-- =====================================================
-- CASH MOVEMENTS
--
-- Cash drawer ထဲကို manual money ဝင်/ထွက်
-- =====================================================

CREATE TABLE IF NOT EXISTS cash_movements (
    id BIGSERIAL PRIMARY KEY,

    shift_id BIGINT NOT NULL
        REFERENCES shifts(id)
        ON DELETE RESTRICT,

    movement_type VARCHAR(20)
        NOT NULL,

    amount NUMERIC(14,2)
        NOT NULL,

    reason TEXT NOT NULL,

    created_by BIGINT
        REFERENCES users(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ
        NOT NULL DEFAULT NOW(),

    CONSTRAINT cash_movements_type_check
    CHECK (
        movement_type IN (
            'cash_in',
            'cash_out'
        )
    ),

    CONSTRAINT cash_movements_amount_check
    CHECK (
        amount > 0
    )
);


CREATE INDEX IF NOT EXISTS
idx_cash_movements_shift
ON cash_movements(
    shift_id,
    created_at
);


-- =====================================================
-- LINK SALES TO SHIFT
-- =====================================================

ALTER TABLE sales
ADD COLUMN IF NOT EXISTS shift_id BIGINT;


DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname =
            'sales_shift_id_fkey'
    ) THEN

        ALTER TABLE sales

        ADD CONSTRAINT
            sales_shift_id_fkey

        FOREIGN KEY (shift_id)
        REFERENCES shifts(id)
        ON DELETE SET NULL;

    END IF;
END
$$;


CREATE INDEX IF NOT EXISTS
idx_sales_shift
ON sales(shift_id)
WHERE shift_id IS NOT NULL;


-- =====================================================
-- LINK REFUNDS TO SHIFT
-- =====================================================

ALTER TABLE refunds
ADD COLUMN IF NOT EXISTS shift_id BIGINT;


DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname =
            'refunds_shift_id_fkey'
    ) THEN

        ALTER TABLE refunds

        ADD CONSTRAINT
            refunds_shift_id_fkey

        FOREIGN KEY (shift_id)
        REFERENCES shifts(id)
        ON DELETE SET NULL;

    END IF;
END
$$;


CREATE INDEX IF NOT EXISTS
idx_refunds_shift
ON refunds(shift_id)
WHERE shift_id IS NOT NULL;


COMMIT;
