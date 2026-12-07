BEGIN;

ALTER TABLE refunds
ADD COLUMN IF NOT EXISTS client_refund_id VARCHAR(100);

ALTER TABLE refunds
ADD COLUMN IF NOT EXISTS request_fingerprint VARCHAR(64);

ALTER TABLE refunds
ADD COLUMN IF NOT EXISTS refund_response JSONB;

CREATE UNIQUE INDEX IF NOT EXISTS
idx_refunds_sale_client_refund_id
ON refunds(sale_id, client_refund_id)
WHERE client_refund_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS
idx_refunds_client_refund_id
ON refunds(client_refund_id)
WHERE client_refund_id IS NOT NULL;

COMMIT;
