-- 004: inventari — kamarierët dhe menaxheri vetëm e shikojnë; vetëm pronari shton, heq dhe lëviz stokun
BEGIN;
INSERT INTO role_permissions SELECT r.id, 'inventory.view' FROM roles r WHERE r.code IN ('waiter', 'manager') ON CONFLICT DO NOTHING;
DELETE FROM role_permissions rp USING roles r WHERE r.id = rp.role_id AND r.code IN ('waiter', 'manager') AND rp.perm_code IN ('inventory.manage', 'suppliers.manage');
COMMIT;
