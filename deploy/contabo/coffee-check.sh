#!/usr/bin/env bash
# Vetëm lexim: a janë lidhur produktet e kafesë me pakot "Kafe" / "Qumësht" në çdo lokal. Pa shuma parash.
cd /opt/cafepos/deploy/contabo
docker compose exec -T db psql -U postgres pos -q -P pager=off <<'SQL'
\echo == Migrimet e fundit
SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 4;
\echo == Artikujt Kafe/Qumësht në inventar
SELECT b.id lokali, i.name, i.unit, i.deleted FROM inventory_items i JOIN businesses b ON b.id=i.business_id
 WHERE translate(lower(i.name),'çë','ce') ~ '(kafe|qumesht|milk|lat)' ORDER BY 1,2;
\echo == Produktet e kafesë dhe receta
SELECT p.business_id lokali, p.name, p.track_stock ndiqet, coalesce(string_agg(i.name||' '||r.quantity, ', '),'—') receta
  FROM products p LEFT JOIN product_recipes r ON r.product_id=p.id LEFT JOIN inventory_items i ON i.id=r.item_id
 WHERE NOT p.deleted AND translate(lower(p.name),'çë','ce') ~ '(kafe|makiat|macchiat|kapu|cappu|espres|ekspres|late|latte)'
 GROUP BY 1,2,3 ORDER BY 1,2;
SQL
