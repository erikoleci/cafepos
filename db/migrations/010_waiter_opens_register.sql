-- 010: kamarieri i mëngjesit e hap vetë arkën (shkruan cash-in fillestar). Mbyllja mbetet te pronari/menaxheri.
BEGIN;
INSERT INTO permissions(code, description, grp) VALUES ('register.open', 'Hap arkën në mëngjes (cash fillestar)', 'Arka') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions SELECT r.id, 'register.open' FROM roles r WHERE r.code IN ('superadmin', 'owner', 'manager', 'waiter') ON CONFLICT DO NOTHING;
COMMIT;
