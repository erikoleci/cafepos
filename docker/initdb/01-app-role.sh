#!/bin/sh
# Krijon përdoruesin e aplikacionit pa të drejtë superuser (që RLS të zbatohet).
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE ROLE pos_app LOGIN PASSWORD '${APP_DB_PASSWORD}' NOSUPERUSER NOBYPASSRLS NOCREATEROLE;
CREATE DATABASE pos OWNER pos_app;
SQL
