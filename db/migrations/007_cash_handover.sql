-- 007: dorëzimi i parave nga çdo kamarier.
-- Çdo dorëzim mbulon pagesat cash të arkëtuara nga kamarieri (dhe rimbursimet cash që ka bërë)
-- pas dorëzimit të mëparshëm. Kufiri mbahet me id (jo me orë), që asnjë pagesë të mos humbasë ose të llogaritet dy herë.
BEGIN;
CREATE TABLE cash_handovers (
  id              SERIAL PRIMARY KEY,
  business_id     INT NOT NULL DEFAULT app_bid() REFERENCES businesses(id),
  user_id         INT NOT NULL REFERENCES users(id),
  register_id     INT REFERENCES cash_registers(id),
  last_payment_id INT NOT NULL DEFAULT 0,
  last_refund_id  INT NOT NULL DEFAULT 0,
  period_start    TIMESTAMPTZ,
  period_end      TIMESTAMPTZ NOT NULL DEFAULT now(),
  payments_count  INT NOT NULL DEFAULT 0,
  cash_sales      NUMERIC(12,2) NOT NULL DEFAULT 0,
  cash_refunds    NUMERIC(12,2) NOT NULL DEFAULT 0,
  card_total      NUMERIC(12,2) NOT NULL DEFAULT 0,
  expected_cash   NUMERIC(12,2) NOT NULL,
  counted         NUMERIC(12,2) NOT NULL CHECK (counted >= 0),
  difference      NUMERIC(12,2) NOT NULL,
  received_by     INT NOT NULL REFERENCES users(id),
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cash_handovers_user_idx ON cash_handovers(business_id, user_id, id DESC);
CREATE TRIGGER cash_handovers_immutable BEFORE UPDATE OR DELETE ON cash_handovers FOR EACH ROW EXECUTE FUNCTION forbid_change();

ALTER TABLE cash_handovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_handovers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON cash_handovers USING (app_all() OR business_id = app_bid()) WITH CHECK (app_all() OR business_id IS NOT DISTINCT FROM app_bid());

DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON cash_handovers FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE cash_handovers_id_seq FROM %I', r);
    END IF;
  END LOOP;
END $$;
COMMIT;
