-- 001_init.sql — skema fillestare e POS-it
BEGIN;

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Rolet, lejet, përdoruesit ----------
CREATE TABLE roles (
  id         SERIAL PRIMARY KEY,
  code       TEXT UNIQUE NOT NULL,
  name       TEXT NOT NULL,
  rank       INT  NOT NULL            -- 100 superadmin, 50 manager, 10 waiter
);

CREATE TABLE permissions (
  code        TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  grp         TEXT NOT NULL
);

CREATE TABLE role_permissions (
  role_id   INT  NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  perm_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, perm_code)
);

CREATE TABLE users (
  id                   SERIAL PRIMARY KEY,
  username             TEXT UNIQUE NOT NULL,
  password_hash        TEXT NOT NULL,
  role_id              INT  NOT NULL REFERENCES roles(id),
  active               BOOLEAN NOT NULL DEFAULT true,
  must_change_password BOOLEAN NOT NULL DEFAULT false,
  failed_logins        INT NOT NULL DEFAULT 0,
  locked_until         TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by           INT REFERENCES users(id),
  CHECK (username ~ '^[a-z0-9._-]{3,32}$')
);

CREATE TABLE employees (
  id         SERIAL PRIMARY KEY,
  user_id    INT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  full_name  TEXT NOT NULL,
  phone      TEXT,
  position   TEXT,
  hire_date  DATE,
  notes      TEXT
);

CREATE TABLE sessions (
  token      TEXT PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  ip         TEXT,
  user_agent TEXT,
  ended_at   TIMESTAMPTZ
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE shifts (
  id         SERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX shifts_one_open ON shifts(user_id) WHERE ended_at IS NULL;
CREATE INDEX shifts_started_idx ON shifts(started_at);

-- ---------- Salla ----------
CREATE TABLE sectors (
  id     SERIAL PRIMARY KEY,
  name   TEXT UNIQUE NOT NULL,
  code   TEXT UNIQUE NOT NULL,
  sort   INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE tables (
  id        SERIAL PRIMARY KEY,
  sector_id INT NOT NULL REFERENCES sectors(id),
  number    INT NOT NULL CHECK (number > 0),
  capacity  INT NOT NULL DEFAULT 4 CHECK (capacity > 0),
  pos_x     INT, pos_y INT,
  reserved  BOOLEAN NOT NULL DEFAULT false,
  reserved_note TEXT,
  active    BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (sector_id, number)
);

-- ---------- Produktet & inventari ----------
CREATE TABLE units (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE categories (
  id     SERIAL PRIMARY KEY,
  name   TEXT UNIQUE NOT NULL,
  sort   INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE inventory_items (
  id         SERIAL PRIMARY KEY,
  name       TEXT UNIQUE NOT NULL,
  unit       TEXT NOT NULL REFERENCES units(code),
  quantity   NUMERIC(14,3) NOT NULL DEFAULT 0,
  min_qty    NUMERIC(14,3) NOT NULL DEFAULT 0,
  cost_price NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  active     BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id          SERIAL PRIMARY KEY,
  category_id INT NOT NULL REFERENCES categories(id),
  name        TEXT NOT NULL,
  price       NUMERIC(12,2) NOT NULL CHECK (price >= 0),
  image       TEXT,
  active      BOOLEAN NOT NULL DEFAULT true,   -- i shfaqur në menu
  available   BOOLEAN NOT NULL DEFAULT true,   -- false = "mbaroi"
  track_stock BOOLEAN NOT NULL DEFAULT false,
  sort        INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (category_id, name)
);

CREATE TABLE product_recipes (
  product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  item_id    INT NOT NULL REFERENCES inventory_items(id),
  quantity   NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (product_id, item_id)
);

CREATE TABLE suppliers (
  id     SERIAL PRIMARY KEY,
  name   TEXT UNIQUE NOT NULL,
  phone  TEXT, email TEXT, address TEXT, notes TEXT,
  active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE purchases (
  id          SERIAL PRIMARY KEY,
  supplier_id INT REFERENCES suppliers(id),
  invoice_no  TEXT,
  total       NUMERIC(12,2) NOT NULL DEFAULT 0,
  paid_from_register BOOLEAN NOT NULL DEFAULT false,
  register_id INT,
  notes       TEXT,
  user_id     INT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE purchase_items (
  id          SERIAL PRIMARY KEY,
  purchase_id INT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  item_id     INT NOT NULL REFERENCES inventory_items(id),
  quantity    NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_cost   NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0)
);

CREATE TABLE stock_requests (
  id            SERIAL PRIMARY KEY,
  requested_by  INT NOT NULL REFERENCES users(id),
  item_id       INT REFERENCES inventory_items(id),
  description   TEXT NOT NULL,
  quantity      NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit          TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','fulfilled')),
  supplied_qty  NUMERIC(14,3),
  direction     TEXT CHECK (direction IN ('in','out')),
  manager_note  TEXT,
  handled_by    INT REFERENCES users(id),
  handled_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX stock_requests_status_idx ON stock_requests(status, created_at);

CREATE TABLE inventory_movements (
  id         BIGSERIAL PRIMARY KEY,
  item_id    INT NOT NULL REFERENCES inventory_items(id),
  type       TEXT NOT NULL CHECK (type IN ('entry','purchase','sale','adjustment','damaged','expired','deduction','request_in','request_out','refund','opening')),
  quantity   NUMERIC(14,3) NOT NULL,          -- me shenjë: + hyrje, − dalje
  qty_after  NUMERIC(14,3) NOT NULL,
  unit_cost  NUMERIC(12,2),
  ref_type   TEXT, ref_id INT,
  reason     TEXT,
  user_id    INT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX inv_mov_item_idx ON inventory_movements(item_id, created_at);
CREATE INDEX inv_mov_created_idx ON inventory_movements(created_at);

-- ---------- Arka & pagesat ----------
CREATE TABLE payment_methods (
  id      SERIAL PRIMARY KEY,
  code    TEXT UNIQUE NOT NULL,
  name    TEXT NOT NULL,
  is_cash BOOLEAN NOT NULL DEFAULT false,
  active  BOOLEAN NOT NULL DEFAULT true,
  sort    INT NOT NULL DEFAULT 0
);

CREATE TABLE cash_registers (
  id            SERIAL PRIMARY KEY,
  opened_by     INT NOT NULL REFERENCES users(id),
  opened_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  opening_cash  NUMERIC(12,2) NOT NULL CHECK (opening_cash >= 0),
  closed_by     INT REFERENCES users(id),
  closed_at     TIMESTAMPTZ,
  expected_cash NUMERIC(12,2),
  counted_cash  NUMERIC(12,2),
  difference    NUMERIC(12,2),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  notes         TEXT
);
CREATE UNIQUE INDEX one_open_register ON cash_registers((true)) WHERE status = 'open';
ALTER TABLE purchases ADD CONSTRAINT purchases_register_fk FOREIGN KEY (register_id) REFERENCES cash_registers(id);

CREATE TABLE cash_movements (
  id          SERIAL PRIMARY KEY,
  register_id INT NOT NULL REFERENCES cash_registers(id),
  type        TEXT NOT NULL CHECK (type IN ('deposit','withdrawal')),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reason      TEXT NOT NULL,
  user_id     INT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE expenses (
  id          SERIAL PRIMARY KEY,
  register_id INT REFERENCES cash_registers(id),
  category    TEXT NOT NULL,
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  description TEXT,
  method_id   INT NOT NULL REFERENCES payment_methods(id),
  user_id     INT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX expenses_created_idx ON expenses(created_at);

-- ---------- Porositë ----------
CREATE TABLE orders (
  id          SERIAL PRIMARY KEY,
  code        TEXT UNIQUE NOT NULL,
  table_id    INT NOT NULL REFERENCES tables(id),
  table_label TEXT NOT NULL,
  sector_name TEXT NOT NULL,
  waiter_id   INT NOT NULL REFERENCES users(id),
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','awaiting_payment','paid','void')),
  guests      INT,
  notes       TEXT,
  total       NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_amount  NUMERIC(12,2) NOT NULL DEFAULT 0,
  opened_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at   TIMESTAMPTZ,
  closed_by   INT REFERENCES users(id),
  void_reason TEXT,
  version     INT NOT NULL DEFAULT 0
);
-- vetëm NJË porosi aktive për tavolinë: mbron nga konfliktet e njëkohshme
CREATE UNIQUE INDEX orders_one_active_per_table ON orders(table_id) WHERE status IN ('open','awaiting_payment');
CREATE INDEX orders_closed_idx ON orders(closed_at);
CREATE INDEX orders_waiter_idx ON orders(waiter_id, opened_at);

CREATE TABLE order_items (
  id          SERIAL PRIMARY KEY,
  order_id    INT NOT NULL REFERENCES orders(id),
  product_id  INT NOT NULL REFERENCES products(id),
  name        TEXT NOT NULL,
  unit_price  NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  quantity    INT NOT NULL CHECK (quantity > 0),
  paid_qty    INT NOT NULL DEFAULT 0 CHECK (paid_qty >= 0),
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','void')),
  note        TEXT,
  added_by    INT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ,
  voided_by   INT REFERENCES users(id),
  void_reason TEXT,
  CHECK (paid_qty <= quantity)
);
CREATE INDEX order_items_order_idx ON order_items(order_id);
CREATE INDEX order_items_product_idx ON order_items(product_id);

CREATE TABLE payments (
  id              SERIAL PRIMARY KEY,
  code            TEXT UNIQUE NOT NULL,
  order_id        INT NOT NULL REFERENCES orders(id),
  register_id     INT NOT NULL REFERENCES cash_registers(id),
  method_id       INT NOT NULL REFERENCES payment_methods(id),
  amount          NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  tendered        NUMERIC(12,2),
  change_given    NUMERIC(12,2) NOT NULL DEFAULT 0,
  cashier_id      INT NOT NULL REFERENCES users(id),
  idempotency_key TEXT UNIQUE NOT NULL,    -- mbron nga pagesat e dyfishta
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payments_created_idx ON payments(created_at);
CREATE INDEX payments_order_idx ON payments(order_id);

CREATE TABLE payment_items (
  payment_id    INT NOT NULL REFERENCES payments(id),
  order_item_id INT NOT NULL REFERENCES order_items(id),
  quantity      INT NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (payment_id, order_item_id)
);

CREATE TABLE refunds (
  id          SERIAL PRIMARY KEY,
  code        TEXT UNIQUE NOT NULL,
  payment_id  INT NOT NULL REFERENCES payments(id),
  register_id INT NOT NULL REFERENCES cash_registers(id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reason      TEXT NOT NULL,
  restock     BOOLEAN NOT NULL DEFAULT false,
  user_id     INT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refunds_created_idx ON refunds(created_at);

-- ---------- Auditi ----------
CREATE TABLE audit_logs (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT REFERENCES users(id),
  username   TEXT,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  old_value  JSONB,
  new_value  JSONB,
  reason     TEXT,
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_created_idx ON audit_logs(created_at);
CREATE INDEX audit_user_idx ON audit_logs(user_id, created_at);
CREATE INDEX audit_action_idx ON audit_logs(action);

-- Regjistrat financiarë dhe auditi nuk ndryshohen dhe nuk fshihen kurrë
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Ky regjistër është i pandryshueshëm (%).', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER payments_immutable   BEFORE UPDATE OR DELETE ON payments   FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER refunds_immutable    BEFORE UPDATE OR DELETE ON refunds    FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER inv_mov_immutable    BEFORE UPDATE OR DELETE ON inventory_movements FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER payment_items_immutable BEFORE UPDATE OR DELETE ON payment_items FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE FUNCTION forbid_order_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Porositë dhe artikujt e tyre nuk fshihen; përdorni anulimin.' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER orders_no_delete      BEFORE DELETE ON orders      FOR EACH ROW EXECUTE FUNCTION forbid_order_delete();
CREATE TRIGGER order_items_no_delete BEFORE DELETE ON order_items FOR EACH ROW EXECUTE FUNCTION forbid_order_delete();

COMMIT;
