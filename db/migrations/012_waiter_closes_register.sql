-- 012: kamarieri i fundit mund ta mbyllë arkën në darkë (numëron paratë; diferenca kërkon arsye).
-- Nuk e sheh shumën e pritshme para numërimit; s'mund ta mbyllë me tavolina të hapura; s'mund ta rihapë/ndryshojë.
BEGIN;
INSERT INTO permissions(code, description, grp) VALUES ('register.close', 'Mbyll arkën në darkë (kamarieri i fundit)', 'Arka') ON CONFLICT DO NOTHING;
INSERT INTO role_permissions SELECT r.id, 'register.close' FROM roles r WHERE r.code IN ('superadmin', 'owner', 'manager', 'waiter') ON CONFLICT DO NOTHING;
COMMIT;
