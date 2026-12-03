-- Ekzekutojeni NJË HERË te Supabase → SQL Editor.
-- Krijon përdoruesin e aplikacionit pa BYPASSRLS, që ndarja mes lokaleve të zbatohet nga databaza.
-- Zëvendësoni FJALEKALIM-I-FORTE me një fjalëkalim të gjatë (pa thonjëza ' brenda).
CREATE ROLE pos_app LOGIN PASSWORD 'FJALEKALIM-I-FORTE' NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
GRANT USAGE, CREATE ON SCHEMA public TO pos_app;
-- Kontroll: duhet të dalë false, false
SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'pos_app';
