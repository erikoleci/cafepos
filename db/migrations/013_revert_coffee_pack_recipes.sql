-- 013: kthim prapa i 011 me kërkesë të pronarit. Kafja dhe qumështi NUK zbriten vetë nga shitjet;
-- pakot shënohen me dorë (Hyrje / Dalje / Numërim), si pas migrimit 009. Artikujt e inventarit mbeten.
BEGIN;
DO $$
DECLARE pid INT;
BEGIN
  FOR pid IN SELECT DISTINCT r.product_id FROM product_recipes r JOIN inventory_items i ON i.id = r.item_id
              WHERE i.unit = 'pako' AND i.name IN ('Kafe', 'Qumësht')
  LOOP
    DELETE FROM product_recipes r USING inventory_items i
     WHERE r.product_id = pid AND i.id = r.item_id AND i.unit = 'pako' AND i.name IN ('Kafe', 'Qumësht');
    UPDATE products SET track_stock = false
     WHERE id = pid AND NOT EXISTS (SELECT 1 FROM product_recipes WHERE product_id = pid);
  END LOOP;
END $$;
COMMIT;
