#!/usr/bin/env bash
# Kalon TË GJITHA të dhënat e POS-it nga Supabase në databazën e këtij serveri.
# Supabase nuk preket (vetëm lexohet). Përdorim:
#   SOURCE_URL='postgresql://pos_app.<ref>:<fjalëkalimi>@<pooler>:5432/postgres?sslmode=require' bash migrate-from-supabase.sh
set -euo pipefail
cd /opt/cafepos/deploy/contabo
: "${SOURCE_URL:?Jepni SOURCE_URL (lidhja me Supabase)}"
set -a; . ./.env; set +a
TS=$(date +%Y%m%d-%H%M%S); mkdir -p /opt/backups; DUMP=/opt/backups/supabase-$TS.sql

echo "==> 1/5 Kopja nga Supabase"
# app.bid='*' lejon përdoruesin e aplikacionit të lexojë të gjitha lokalet (RLS); pa të pg_dump ndalon me gabim
PGOPTIONS='-c app.bid=*' pg_dump --enable-row-security --no-owner --no-privileges -n public "$SOURCE_URL" > "$DUMP"
[ -s "$DUMP" ] || { echo "Kopja doli bosh. Ndalova."; exit 1; }

echo "==> 2/5 Ndal POS-in në server gjatë kalimit"
docker compose stop app

echo "==> 3/5 Ruaj kopje të databazës aktuale të serverit (për çdo rast)"
docker compose exec -T db pg_dump -U postgres pos > /opt/backups/server-before-migration-$TS.sql || true

echo "==> 4/5 Rikthe të dhënat"
docker compose exec -T db psql -q -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS pos WITH (FORCE)" -c "CREATE DATABASE pos OWNER pos_app"
docker compose exec -T -e PGPASSWORD="$DB_PASSWORD" db psql -q -h 127.0.0.1 -U pos_app -d pos -v ON_ERROR_STOP=1 \
  -c "DROP SCHEMA public CASCADE" -f - < "$DUMP"

echo "==> 5/5 Krahaso numrin e rreshtave"
COUNT="select set_config('app.bid','*',false); select string_agg(table_name||'='||(xpath('/row/c/text()', query_to_xml('select count(*) c from public.'||quote_ident(table_name), false, true, '')))[1]::text, ' ' order by table_name) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'"
SRC=$(PGOPTIONS='-c app.bid=*' psql -At "$SOURCE_URL" -c "$COUNT" | tail -1)
DST=$(docker compose exec -T -e PGPASSWORD="$DB_PASSWORD" db psql -At -h 127.0.0.1 -U pos_app -d pos -c "$COUNT" | tail -1)
docker compose start app
if [ "$SRC" = "$DST" ]; then echo "OK: të gjitha tabelat kanë të njëjtin numër rreshtash."; else echo "KUJDES: ndryshim!"; echo "Supabase: $SRC"; echo "Serveri:  $DST"; exit 2; fi
