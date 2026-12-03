-- 003: shumë lokale (multi-tenant). Çdo lokal sheh vetëm të dhënat e veta;
-- ndarja zbatohet nga vetë PostgreSQL me Row Level Security.
BEGIN;

CREATE TABLE businesses (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       TEXT UNIQUE NOT NULL CHECK (slug ~ '^[a-z0-9-]{2,40}$'),
  city       TEXT,
  active     BOOLEAN NOT NULL DEFAULT true,
  notes      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Konteksti i lokalit vendoset për çdo lidhje nga aplikacioni (app.bid).
-- '*' = superadmini sheh të gjitha lokalet (vetëm për panelin e superadminit dhe proceset e brendshme).
CREATE FUNCTION app_bid() RETURNS INT LANGUAGE sql STABLE AS
$$ SELECT CASE WHEN current_setting('app.bid', true) ~ '^[0-9]+$' THEN current_setting('app.bid', true)::int END $$;
CREATE FUNCTION app_all() RETURNS BOOLEAN LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.bid', true), '') = '*' $$;

-- Instalim ekzistues: të dhënat e deritanishme bëhen lokali nr. 1. Instalim i ri: pa lokale.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM roles) THEN
    INSERT INTO businesses(id, name, slug, city) VALUES (1, 'Bar Kafe', 'bar-kafe', 'Tiranë');
    PERFORM setval('businesses_id_seq', 1);
  ELSE
    DELETE FROM settings;
  END IF;
END $$;

ALTER TABLE users ADD COLUMN business_id INT REFERENCES businesses(id);
UPDATE users u SET business_id = 1 FROM roles r WHERE r.id = u.role_id AND r.code <> 'superadmin' AND EXISTS (SELECT 1 FROM businesses WHERE id = 1);
CREATE INDEX users_business_idx ON users(business_id);
ALTER TABLE sessions ADD COLUMN active_business_id INT REFERENCES businesses(id);

-- Kolona business_id në çdo tabelë me të dhëna lokali.
-- ADD COLUMN ... DEFAULT 1 plotëson rreshtat ekzistues pa prekur trigger-at e pandryshueshmërisë.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['settings','sectors','tables','categories','inventory_items','products','product_recipes','suppliers','purchases',
    'purchase_items','stock_requests','inventory_movements','payment_methods','cash_registers','cash_movements','expenses','orders','order_items',
    'payments','payment_items','refunds','fiscal_counters','fiscal_invoices','fiscal_invoice_payments','fiscal_cash_deposits']
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN business_id INT NOT NULL DEFAULT 1 REFERENCES businesses(id)', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN business_id SET DEFAULT app_bid()', t);
    EXECUTE format('CREATE INDEX %I ON %I(business_id)', t || '_bid_idx', t);
  END LOOP;
  -- auditi dhe turnet mund të jenë edhe pa lokal (veprime të superadminit)
  FOREACH t IN ARRAY ARRAY['audit_logs','shifts'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN business_id INT REFERENCES businesses(id)', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN business_id SET DEFAULT app_bid()', t);
    EXECUTE format('CREATE INDEX %I ON %I(business_id)', t || '_bid_idx', t);
  END LOOP;
END $$;
UPDATE shifts s SET business_id = u.business_id FROM users u WHERE u.id = s.user_id;

-- Unike brenda lokalit, jo globalisht
ALTER TABLE settings DROP CONSTRAINT settings_pkey, ADD PRIMARY KEY (business_id, key);
ALTER TABLE sectors DROP CONSTRAINT sectors_name_key, ADD CONSTRAINT sectors_name_key UNIQUE (business_id, name);
ALTER TABLE sectors DROP CONSTRAINT sectors_code_key, ADD CONSTRAINT sectors_code_key UNIQUE (business_id, code);
ALTER TABLE suppliers DROP CONSTRAINT suppliers_name_key, ADD CONSTRAINT suppliers_name_key UNIQUE (business_id, name);
ALTER TABLE payment_methods DROP CONSTRAINT payment_methods_code_key, ADD CONSTRAINT payment_methods_code_key UNIQUE (business_id, code);
ALTER TABLE fiscal_counters DROP CONSTRAINT fiscal_counters_pkey, ADD PRIMARY KEY (business_id, tcr_code, year);
ALTER TABLE fiscal_invoices DROP CONSTRAINT fiscal_invoices_tcr_code_inv_num_key, ADD CONSTRAINT fiscal_invoices_num_key UNIQUE (business_id, tcr_code, inv_num);
DROP INDEX one_open_register;
CREATE UNIQUE INDEX one_open_register ON cash_registers(business_id) WHERE status = 'open';

-- Row Level Security: çdo pyetje sheh vetëm rreshtat e lokalit aktual
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['settings','sectors','tables','categories','inventory_items','products','product_recipes','suppliers','purchases',
    'purchase_items','stock_requests','inventory_movements','payment_methods','cash_registers','cash_movements','expenses','orders','order_items',
    'payments','payment_items','refunds','fiscal_counters','fiscal_invoices','fiscal_invoice_payments','fiscal_cash_deposits','audit_logs','shifts']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (app_all() OR business_id = app_bid()) WITH CHECK (app_all() OR business_id IS NOT DISTINCT FROM app_bid())', t);
  END LOOP;
END $$;

-- Produktet dhe artikujt e inventarit mund të "fshihen": zhduken nga menuja dhe nga lista,
-- por historia e shitjeve mbetet e plotë
ALTER TABLE products ADD COLUMN deleted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE inventory_items ADD COLUMN deleted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE categories DROP CONSTRAINT categories_name_key;
CREATE UNIQUE INDEX categories_name_key ON categories(business_id, name);
ALTER TABLE products DROP CONSTRAINT products_category_id_name_key;
CREATE UNIQUE INDEX products_name_key ON products(business_id, category_id, name) WHERE NOT deleted;
ALTER TABLE inventory_items DROP CONSTRAINT inventory_items_name_key;
CREATE UNIQUE INDEX inventory_items_name_key ON inventory_items(business_id, name) WHERE NOT deleted;

-- Roli i ri: pronari i lokalit
INSERT INTO permissions(code, description, grp) VALUES ('businesses.manage', 'Krijon dhe menaxhon lokalet dhe pronarët', 'Sistemi') ON CONFLICT DO NOTHING;
DO $$
DECLARE oid INT;
BEGIN
  IF EXISTS (SELECT 1 FROM roles) THEN
    INSERT INTO roles(code, name, rank) VALUES ('owner', 'Pronar', 60) RETURNING id INTO oid;
    INSERT INTO role_permissions SELECT oid, perm_code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.code = 'manager';
    INSERT INTO role_permissions VALUES (oid, 'employees.manage_admins') ON CONFLICT DO NOTHING;
    INSERT INTO role_permissions SELECT r.id, 'businesses.manage' FROM roles r WHERE r.code = 'superadmin';
  END IF;
END $$;

COMMIT;
