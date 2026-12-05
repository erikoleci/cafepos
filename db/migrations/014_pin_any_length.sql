-- 014: kodi i hyrjes mund të ketë 1–8 shifra (vendim i pronarit). Ruajmë vetëm gjatësinë,
-- që ekrani i kodit të hyjë vetë kur arrihet gjatësia më e madhe në lokal; kodet e vjetra janë 4-shifrore.
BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_len SMALLINT;
UPDATE users SET pin_len = 4 WHERE pin_hash IS NOT NULL AND pin_len IS NULL;
COMMIT;
