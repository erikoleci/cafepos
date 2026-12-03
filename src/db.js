'use strict';
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const { Pool, types } = require('pg');

// NUMERIC -> Number, BIGINT -> Number (vlerat tona janë larg kufijve të JS)
types.setTypeParser(1700, v => (v === null ? null : parseFloat(v)));
types.setTypeParser(20, v => (v === null ? null : parseInt(v, 10)));

const url = process.env.DATABASE_URL || 'postgres://pos:pos@localhost:5432/pos';
// SSL për databaza në internet (Supabase, Render, etj.); lokalisht pa SSL
const useSsl = process.env.DB_SSL ? process.env.DB_SSL === '1' : !/@(localhost|127\.0\.0\.1|db)(:|\/)/.test(url);
const pool = new Pool({
  connectionString: url,
  max: Number(process.env.DB_POOL_MAX || 10),
  ssl: useSsl ? { rejectUnauthorized: false } : undefined,
});

/**
 * Konteksti i lokalit për kërkesën aktuale. Çdo pyetje në databazë e vendos këtë në app.bid,
 * dhe politikat RLS të PostgreSQL lejojnë vetëm rreshtat e këtij lokali.
 *   bid = numër  → një lokal;  '*' → të gjitha (vetëm superadmin/procese të brendshme);  '' → asnjë.
 */
const ctx = new AsyncLocalStorage();
const currentBid = () => { const s = ctx.getStore(); return s && s.bid != null ? String(s.bid) : ''; };
const withBusiness = (bid, fn) => ctx.run({ bid: bid == null ? '' : String(bid) }, fn);
const withAll = fn => ctx.run({ bid: '*' }, fn);

/**
 * Çdo pyetje ekzekutohet brenda një transaksioni të shkurtër me app.bid lokal.
 * Kështu konteksti i lokalit nuk humbet as me "transaction pooler" (p.sh. Supabase, PgBouncer).
 */
async function q(text, params) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.bid', $1, true)`, [currentBid()]);
    const r = await client.query(text, params);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally { client.release(); }
}

/** Siguria: ndarja mes lokaleve mbështetet te RLS. Një përdorues që e anashkalon RLS nuk lejohet. */
async function assertSafeRole() {
  const { rows: [r] } = await pool.query(`SELECT current_user u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
  if (r && (r.rolsuper || r.rolbypassrls)) {
    throw new Error(`Përdoruesi i databazës "${r.u}" anashkalon Row Level Security (superuser/BYPASSRLS). `
      + 'Lidheni aplikacionin me një përdorues të zakonshëm (shih README → Supabase/Docker), përndryshe lokalet do të shihnin të dhënat e njëri-tjetrit.');
  }
}

/** Ekzekuton fn brenda një transaksioni, në kontekstin e lokalit aktual. */
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.bid', $1, true)`, [currentBid()]);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally {
    client.release();
  }
}

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query(`SELECT set_config('app.bid', '*', false)`);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const dir = path.join(__dirname, '..', 'db', 'migrations');
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
    const { rows } = await client.query('SELECT name FROM schema_migrations');
    const done = new Set(rows.map(r => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      await client.query(fs.readFileSync(path.join(dir, f), 'utf8')); // çdo skedar ka BEGIN/COMMIT të vetin
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
      console.log('Migrimi u aplikua:', f);
    }
  } finally { await client.query(`SELECT set_config('app.bid', '', false)`).catch(() => {}); client.release(); }
}

module.exports = { pool, q, tx, migrate, ctx, currentBid, withBusiness, withAll, assertSafeRole };
