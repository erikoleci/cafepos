-- 011: kafja dhe qumështi zbriten vetë nga pakot.
-- 1 pako kafe = 100 kafe (0.01); 1 pako qumësht = 30 makiato (0.033) ose 20 kapuçino (0.05).
-- Prek vetëm produktet që s'kanë asnjë recetë; recetat që pronari ka vendosur me dorë nuk preken.
BEGIN;
DO $$
DECLARE p RECORD; n TEXT; kafe INT; qum INT; qk NUMERIC; qq NUMERIC;
BEGIN
  FOR p IN SELECT pr.* FROM products pr
            WHERE NOT pr.deleted AND NOT EXISTS (SELECT 1 FROM product_recipes r WHERE r.product_id = pr.id)
  LOOP
    n := translate(lower(p.name), 'çë', 'ce');
    qk := NULL; qq := NULL;
    IF n ~ '(kapu|cappu)' THEN qk := 0.01; qq := 0.05;
    ELSIF n ~ '(makiat|macchiat)' THEN qk := 0.01; qq := 0.033;
    ELSIF n ~ '^(kafe|espres|ekspres)' AND n !~ '(turke|frap|ftohte|freddo|ice|late|latte)' THEN
      qk := 0.01; IF n ~ 'qumesht' THEN qq := 0.033; END IF;
    END IF;
    CONTINUE WHEN qk IS NULL;
    SELECT id INTO kafe FROM inventory_items WHERE business_id = p.business_id AND NOT deleted AND unit = 'pako' AND name = 'Kafe' LIMIT 1;
    SELECT id INTO qum  FROM inventory_items WHERE business_id = p.business_id AND NOT deleted AND unit = 'pako' AND name = 'Qumësht' LIMIT 1;
    CONTINUE WHEN kafe IS NULL OR (qq IS NOT NULL AND qum IS NULL);
    INSERT INTO product_recipes(business_id, product_id, item_id, quantity) VALUES (p.business_id, p.id, kafe, qk);
    IF qq IS NOT NULL THEN INSERT INTO product_recipes(business_id, product_id, item_id, quantity) VALUES (p.business_id, p.id, qum, qq); END IF;
    UPDATE products SET track_stock = true WHERE id = p.id;
  END LOOP;
END $$;
COMMIT;
