#!/usr/bin/env bash
# Kalon TË GJITHA të dhënat e POS-it nga Supabase në databazën e këtij serveri.
# Supabase vetëm lexohet. Përdorim:  SOURCE_URL='postgresql://...' bash migrate-from-supabase.sh
set -euo pipefail
cd /opt/cafepos/deploy/contabo
: "${SOURCE_URL:?Jepni SOURCE_URL}"
set -a; . ./.env; set +a
TS=$(date +%Y%m%d-%H%M%S); mkdir -p /opt/backups; chmod 700 /opt/backups; DUMP=/opt/backups/supabase-$TS.sql
PG17=(docker run --rm -i -e PGSSLMODE=require -v "$PWD/dump-data.sql:/dump-data.sql:ro" postgres:17)

echo "==> 1/5 Kopja nga Supabase (vetëm lexim)"
# Struktura (pa të dhëna) me pg_dump; të dhënat me COPY në një lidhje ku app.bid='*'
# (PGOPTIONS nuk kalon përmes pooler-it të Supabase, prandaj pg_dump --enable-row-security do të jepte tabela bosh)
"${PG17[@]}" pg_dump --section=pre-data --no-owner --no-privileges -n public "$SOURCE_URL" > "$DUMP.pre"
"${PG17[@]}" psql -X -At -q -v ON_ERROR_STOP=1 "$SOURCE_URL" -f /dump-data.sql > "$DUMP.data"
"${PG17[@]}" pg_dump --section=post-data --no-owner --no-privileges -n public "$SOURCE_URL" > "$DUMP.post"
cat "$DUMP.pre" "$DUMP.data" "$DUMP.post" > "$DUMP" && rm -f "$DUMP.pre" "$DUMP.data" "$DUMP.post"
[ -s "$DUMP" ] && grep -q "CREATE TABLE public.businesses" "$DUMP" && grep -q "COPY public.orders" "$DUMP" || { echo "Kopja doli e paplotë. Ndalova pa prekur asgjë."; exit 1; }
echo "Kopja: $(du -h "$DUMP" | cut -f1)"

echo "==> 2/5 Ndal POS-in e serverit gjatë kalimit"
docker compose stop app

echo "==> 3/5 Ruaj kopje të databazës aktuale të serverit"
docker compose exec -T db pg_dump -U postgres pos > /opt/backups/server-before-migration-$TS.sql || true

echo "==> 4/5 Rikthe të dhënat"
docker compose exec -T db psql -q -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS pos WITH (FORCE)" -c "CREATE DATABASE pos OWNER pos_app"
docker compose exec -T -e PGPASSWORD="$DB_PASSWORD" db psql -q -h 127.0.0.1 -U pos_app -d pos -v ON_ERROR_STOP=1 \
  -c "DROP SCHEMA public CASCADE" -f - < "$DUMP"

echo "==> 5/5 Krahaso numrin e rreshtave për çdo tabelë"
COUNT="select set_config('app.bid','*',false); select string_agg(table_name||'='||(xpath('/row/c/text()', query_to_xml('select count(*) c from public.'||quote_ident(table_name), false, true, '')))[1]::text, ' ' order by table_name) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'"
SRC=$("${PG17[@]}" psql -At "$SOURCE_URL" -c "$COUNT" | tail -1)
DST=$(docker compose exec -T -e PGPASSWORD="$DB_PASSWORD" db psql -At -h 127.0.0.1 -U pos_app -d pos -c "$COUNT" | tail -1)
docker compose start app
echo "Serveri: $DST"
if [ -n "$SRC" ] && [ "$SRC" = "$DST" ]; then echo "OK: të gjitha tabelat kanë të njëjtin numër rreshtash si në Supabase."; else echo "KUJDES: ka ndryshim!"; echo "Supabase: $SRC"; exit 2; fi
