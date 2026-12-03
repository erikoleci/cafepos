-- 006: hyrje e shpejtë me kod 4-shifror në terminal të përbashkët.
-- Kodi ruhet si HMAC (me çelësin e serverit), unik brenda lokalit, që të gjendet menjëherë pa zgjedhur emrin.
BEGIN;
ALTER TABLE users ADD COLUMN pin_lookup TEXT;
CREATE UNIQUE INDEX users_pin_unique ON users(business_id, pin_lookup) WHERE pin_lookup IS NOT NULL;
ALTER TABLE sessions ADD COLUMN method TEXT;
COMMIT;
