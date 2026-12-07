BEGIN;

ALTER TABLE sales
ADD COLUMN IF NOT EXISTS client_order_id VARCHAR(100);

ALTER TABLE sales
ADD COLUMN IF NOT EXISTS request_fingerprint VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS
idx_sales_branch_client_order_id
ON sales(branch_id, client_order_id)
WHERE client_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS
idx_sales_client_order_id
ON sales(client_order_id)
WHERE client_order_id IS NOT NULL;

COMMIT;

