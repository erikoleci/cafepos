-- 008: shitjet e kaluara (para se lokali të niste me POS-in), të hedhura nga pronari.
-- Shënohen me backfill=true: s'kanë tavolinë, s'hyjnë në arkën e sotme dhe as në dorëzimin e parave.
BEGIN;
ALTER TABLE orders ADD COLUMN backfill BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE orders ALTER COLUMN table_id DROP NOT NULL;
ALTER TABLE orders ADD CONSTRAINT orders_table_or_backfill CHECK (table_id IS NOT NULL OR backfill);

ALTER TABLE payments ADD COLUMN backfill BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE payments ALTER COLUMN register_id DROP NOT NULL;
ALTER TABLE payments ADD CONSTRAINT payments_register_or_backfill CHECK (register_id IS NOT NULL OR backfill);

ALTER TABLE refunds ADD COLUMN backfill BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE refunds ALTER COLUMN register_id DROP NOT NULL;
ALTER TABLE refunds ADD CONSTRAINT refunds_register_or_backfill CHECK (register_id IS NOT NULL OR backfill);

CREATE INDEX orders_backfill_idx ON orders(business_id, closed_at) WHERE backfill;

INSERT INTO permissions(code, description, grp) VALUES ('sales.backfill', 'Hedh shitjet e kaluara (para fillimit me POS)', 'Raportet') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions SELECT r.id, 'sales.backfill' FROM roles r WHERE r.code IN ('superadmin', 'owner') ON CONFLICT DO NOTHING;
COMMIT;
