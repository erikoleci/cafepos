-- 002: fiskalizimi (faturë tatimore) dhe hyrja me PIN për ekran me prekje
BEGIN;

ALTER TABLE users ADD COLUMN operator_code TEXT;   -- "Kodi i operatorit" nga portali i Tatimeve
ALTER TABLE users ADD COLUMN pin_hash TEXT;        -- hyrje e shpejtë me PIN në terminal

ALTER TABLE order_items ADD COLUMN invoiced_qty INT NOT NULL DEFAULT 0 CHECK (invoiced_qty >= 0);

-- Numëratori i faturave: rritet pa boshllëqe për çdo arkë (TCR) dhe vit
CREATE TABLE fiscal_counters (
  tcr_code TEXT NOT NULL,
  year     INT  NOT NULL,
  last     INT  NOT NULL DEFAULT 0,
  PRIMARY KEY (tcr_code, year)
);

CREATE TABLE fiscal_invoices (
  id              SERIAL PRIMARY KEY,
  order_id        INT REFERENCES orders(id),
  kind            TEXT NOT NULL CHECK (kind IN ('sale','corrective')),
  fiscal          BOOLEAN NOT NULL,                -- false = fiskalizimi ishte i çaktivizuar
  environment     TEXT,
  inv_ord_num     INT  NOT NULL,
  inv_num         TEXT NOT NULL,
  tcr_code        TEXT NOT NULL,
  bu_code         TEXT,
  operator_code   TEXT,
  soft_code       TEXT,
  issuer_nipt     TEXT,
  issue_datetime  TEXT NOT NULL,                   -- vargu i saktë i përdorur për NSLF
  type_of_inv     TEXT NOT NULL DEFAULT 'CASH',
  total           NUMERIC(12,2) NOT NULL,
  total_wo_vat    NUMERIC(12,2) NOT NULL,
  vat_amount      NUMERIC(12,2) NOT NULL,
  is_issuer_in_vat BOOLEAN NOT NULL,
  pay_methods     JSONB NOT NULL,
  items           JSONB NOT NULL,
  same_taxes      JSONB NOT NULL,
  seller          JSONB NOT NULL,
  iic             TEXT,                            -- NSLF
  iic_signature   TEXT,
  corrective_ref  INT REFERENCES fiscal_invoices(id),
  status          TEXT NOT NULL CHECK (status IN ('nonfiscal','pending','fiscalized','error')),
  fic             TEXT,                            -- NIVF
  attempts        INT NOT NULL DEFAULT 0,
  last_error      TEXT,
  sent_at         TIMESTAMPTZ,
  fiscalized_at   TIMESTAMPTZ,
  operator_id     INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tcr_code, inv_num)
);
CREATE INDEX fiscal_invoices_status_idx ON fiscal_invoices(status, created_at);
CREATE INDEX fiscal_invoices_order_idx ON fiscal_invoices(order_id);

CREATE TABLE fiscal_invoice_payments (
  invoice_id INT NOT NULL REFERENCES fiscal_invoices(id),
  payment_id INT NOT NULL UNIQUE REFERENCES payments(id),
  PRIMARY KEY (invoice_id, payment_id)
);

ALTER TABLE refunds ADD COLUMN corrective_invoice_id INT REFERENCES fiscal_invoices(id);
-- refunds është i pandryshueshëm; lidhja vendoset në INSERT

CREATE TABLE fiscal_cash_deposits (
  id              SERIAL PRIMARY KEY,
  register_id     INT REFERENCES cash_registers(id),
  operation       TEXT NOT NULL CHECK (operation IN ('INITIAL','WITHDRAW')),
  amount          NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  tcr_code        TEXT NOT NULL,
  change_datetime TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pending','registered','error')),
  fcdc            TEXT,
  attempts        INT NOT NULL DEFAULT 0,
  last_error      TEXT,
  user_id         INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Fatura e lëshuar nuk ndryshohet: lejohen vetëm fushat e statusit të dërgimit
CREATE FUNCTION fiscal_invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Faturat tatimore nuk fshihen.' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.id, NEW.order_id, NEW.kind, NEW.fiscal, NEW.inv_ord_num, NEW.inv_num, NEW.tcr_code, NEW.issue_datetime, NEW.total, NEW.total_wo_vat,
      NEW.vat_amount, NEW.items::text, NEW.pay_methods::text, NEW.iic, NEW.iic_signature, NEW.operator_id)
     IS DISTINCT FROM
     (OLD.id, OLD.order_id, OLD.kind, OLD.fiscal, OLD.inv_ord_num, OLD.inv_num, OLD.tcr_code, OLD.issue_datetime, OLD.total, OLD.total_wo_vat,
      OLD.vat_amount, OLD.items::text, OLD.pay_methods::text, OLD.iic, OLD.iic_signature, OLD.operator_id) THEN
    RAISE EXCEPTION 'Të dhënat e faturës tatimore nuk ndryshohen.' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'fiscalized' AND NEW.status <> 'fiscalized' THEN
    RAISE EXCEPTION 'Fatura e fiskalizuar nuk ndryshon status.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fiscal_invoices_guard BEFORE UPDATE OR DELETE ON fiscal_invoices FOR EACH ROW EXECUTE FUNCTION fiscal_invoice_guard();
CREATE TRIGGER fiscal_invoice_payments_immutable BEFORE UPDATE OR DELETE ON fiscal_invoice_payments FOR EACH ROW EXECUTE FUNCTION forbid_change();

INSERT INTO settings(key, value) VALUES ('fiscal', '{
  "enabled": false,
  "environment": "test",
  "endpoint_test": "https://efiskalizimi-test.tatime.gov.al/FiscalizationService-v3",
  "endpoint_prod": "https://efiskalizimi.tatime.gov.al/FiscalizationService-v3",
  "verify_url_test": "https://efiskalizimi-app-test.tatime.gov.al/invoice-check/#/verify",
  "verify_url_prod": "https://efiskalizimi-app.tatime.gov.al/invoice-check/#/verify",
  "bu_code": "", "tcr_code": "", "soft_code": "", "maintainer_code": "",
  "town": "Tiranë", "timeout_ms": 6000
}'::jsonb) ON CONFLICT (key) DO NOTHING;

INSERT INTO settings(key, value) VALUES ('receipt', '{"width": 80, "auto_print": true, "show_logo": false}'::jsonb) ON CONFLICT (key) DO NOTHING;
INSERT INTO settings(key, value) VALUES ('pin_login', 'true'::jsonb) ON CONFLICT (key) DO NOTHING;

INSERT INTO permissions(code, description, grp) VALUES
  ('fiscal.manage', 'Konfiguron fiskalizimin dhe certifikatën', 'Sistemi'),
  ('fiscal.view', 'Shikon faturat tatimore dhe statusin e tyre', 'Pagesat')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions SELECT r.id, 'fiscal.manage' FROM roles r WHERE r.code IN ('superadmin','manager') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions SELECT r.id, 'fiscal.view'   FROM roles r WHERE r.code IN ('superadmin','manager') ON CONFLICT DO NOTHING;

COMMIT;
