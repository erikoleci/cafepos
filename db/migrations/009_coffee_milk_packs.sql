-- 009: kafja dhe qumështi nuk ndiqen më me gram/litra për çdo filxhan.
-- Për çdo lokal: hiqen recetat me "Kafe kokërr" / "Qumësht"; artikujt bëhen "Kafe" dhe "Qumësht" në PAKO,
-- me sasi 0 (pa minus). Pakot shtohen me Hyrje dhe hiqen me Zbritje, me dorë. Shitjet nuk preken.
BEGIN;
DO $$
DECLARE it RECORD; uid INT; newname TEXT;
BEGIN
  FOR it IN SELECT * FROM inventory_items
             WHERE NOT deleted AND ((name = 'Kafe kokërr' AND unit = 'kg') OR (name = 'Qumësht' AND unit = 'l'))
  LOOP
    -- produktet që përdornin këtë artikull: hiqet receta; nëse s'u mbet asnjë përbërës, s'ndiqen më
    UPDATE products p SET track_stock = false
     WHERE p.id IN (SELECT product_id FROM product_recipes WHERE item_id = it.id)
       AND NOT EXISTS (SELECT 1 FROM product_recipes r2 WHERE r2.product_id = p.id AND r2.item_id <> it.id
                         AND r2.item_id NOT IN (SELECT id FROM inventory_items WHERE business_id = it.business_id
                                                  AND ((name = 'Kafe kokërr' AND unit = 'kg') OR (name = 'Qumësht' AND unit = 'l'))));
    DELETE FROM product_recipes WHERE item_id = it.id;

    -- sasia → 0, me lëvizje "rregullim" që të mbetet gjurma
    IF it.quantity <> 0 THEN
      SELECT u.id INTO uid FROM users u JOIN roles r ON r.id = u.role_id
       WHERE (u.business_id = it.business_id AND r.code = 'owner') OR r.code = 'superadmin'
       ORDER BY (u.business_id = it.business_id) DESC NULLS LAST, u.id LIMIT 1;
      INSERT INTO inventory_movements(business_id, item_id, type, quantity, qty_after, reason, user_id)
      VALUES (it.business_id, it.id, 'adjustment', -it.quantity, 0, 'Kalim në pako (pa gram/litra)', uid);
    END IF;

    newname := CASE WHEN it.name = 'Kafe kokërr' THEN 'Kafe' ELSE it.name END;
    IF newname <> it.name AND EXISTS (SELECT 1 FROM inventory_items WHERE business_id = it.business_id AND name = newname AND NOT deleted AND id <> it.id) THEN
      newname := it.name; -- ka tashmë një "Kafe": mbetet emri i vjetër
    END IF;
    UPDATE inventory_items SET name = newname, unit = 'pako', quantity = 0, min_qty = 2 WHERE id = it.id;
  END LOOP;
END $$;
COMMIT;
