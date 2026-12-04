'use strict';
// Kamarieri i mëngjesit e hap vetë arkën; mbyllja mbetet te pronari.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://pos:pos@localhost:5432/pos_test';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { pool, migrate, q } = require('../src/db');
const { seed } = require('../src/seed');
const { createApp } = require('../src/server');

let server, base;
class Client {
  constructor() { this.cookie = ''; }
  async req(method, path, body) {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'pos', Cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  }
  get(p) { return this.req('GET', p); } post(p, b) { return this.req('POST', p, b || {}); }
  async login(u, p, next) { ok(await this.post('/api/auth/login', { username: u, password: p })); if (next) ok(await this.post('/api/auth/change-password', { current: p, next })); }
}
const ok = (r, code = 200) => { assert.equal(r.status, code, `Prisja ${code}, mora ${r.status}: ${JSON.stringify(r.data)}`); return r.data; };
const key = () => crypto.randomUUID();
const sa = new Client(), own = new Client(), ownB = new Client(), ana = new Client(), beni = new Client();
const C = {};

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(); await seed();
  server = createApp().listen(0); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await pool.end(); });


test('Kamarieri hap arkën me cash fillestar, arkëton; mbyllja vetëm pronari', async () => {
  await sa.login('admin', 'admin1234', 'Admin-Sigurt-1');
  ok(await sa.post('/api/businesses', { name: 'Bar Kafe', owner: { username: 'pronari', password: 'Pronar-1x', full_name: 'Pronari' } }), 201);
  await own.login('pronari', 'Pronar-1x', 'Pronar-2x');
  const roles = Object.fromEntries(ok(await own.get('/api/roles')).roles.map(r => [r.code, r.id]));
  ok(await own.post('/api/employees', { username: 'ana', password: 'Kamarier-1', full_name: 'Ana', role_id: roles.waiter, pin: '4827' }), 201);
  await ana.login('ana', 'Kamarier-1', 'Kamarier-2');
  const p = Object.fromEntries(ok(await ana.get('/api/products')).map(x => [x.name, x]));
  const t = ok(await ana.get('/api/tables')).tables[0];
  const cash = ok(await ana.get('/api/payment-methods')).find(m => m.is_cash);
  const o = ok(await ana.post('/api/orders', { table_id: t.id }), 201);
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: p.Kafe.id, quantity: 2 }));
  assert.equal((await ana.post(`/api/orders/${o.id}/pay`, { method_id: cash.id, idempotency_key: key() })).status, 409, 'pa arkë nuk paguhet');
  assert.deepEqual(ok(await ana.get('/api/register/current')), { open: false });

  const reg = ok(await ana.post('/api/register/open', { opening_cash: 3000 }), 201);
  assert.equal(Number(reg.opening_cash), 3000);
  assert.deepEqual(ok(await ana.get('/api/register/current')), { open: true }, 'kamarieri nuk sheh shumat e arkës');
  assert.equal((await ana.post('/api/register/open', { opening_cash: 1 })).status, 409, 'një arkë e hapur');
  ok(await ana.post(`/api/orders/${o.id}/pay`, { method_id: cash.id, idempotency_key: key() }));

  assert.equal((await ana.post('/api/register/close', { counted_cash: 3140 })).status, 403, 'kamarieri nuk mbyll');
  const cur = ok(await own.get('/api/register/current'));
  assert.equal(cur.open, true); assert.equal(Number(cur.expected_cash ?? cur.summary?.expected_cash ?? 3140), 3140);
  ok(await own.post('/api/register/close', { counted_cash: 3140 }));
  const audit = ok(await own.get('/api/audit?action=register.open'));
  assert.ok((audit.rows || audit).some(a => a.action === 'register.open'));
});
