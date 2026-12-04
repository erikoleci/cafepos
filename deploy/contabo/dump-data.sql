-- Eksporton të dhënat e çdo tabele brenda NJË lidhjeje ku app.bid=* (RLS lejon të gjitha lokalet).
-- PGOPTIONS nuk funksionon përmes pooler-it të Supabase, prandaj vendoset këtu me set_config.
\set ON_ERROR_STOP 1
SELECT set_config('app.bid', '*', false) \g /dev/null
SELECT cmd FROM (
  SELECT t.relname, o, CASE o
      WHEN 1 THEN format('SELECT %L', format('COPY public.%I (%s) FROM stdin;', t.relname, t.cols))
      WHEN 2 THEN format('COPY (SELECT %s FROM public.%I) TO STDOUT', t.cols, t.relname)
      ELSE $q$SELECT '\.'$q$ END AS cmd
  FROM (SELECT c.relname, string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) cols
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated=''
         WHERE n.nspname='public' AND c.relkind='r' GROUP BY c.relname) t
  CROSS JOIN generate_series(1,3) o
) x ORDER BY relname, o \gexec
SELECT format('SELECT pg_catalog.setval(%L, %s, %s);', schemaname||'.'||quote_ident(sequencename), coalesce(last_value, start_value), CASE WHEN last_value IS NULL THEN 'false' ELSE 'true' END)
  FROM pg_sequences WHERE schemaname='public' ORDER BY 1;
