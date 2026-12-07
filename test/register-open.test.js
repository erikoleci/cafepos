'use strict';
// Kamarieri i mëngjesit e hap vetë arkën; kamarieri i fundit e mbyll; pronari sheh diferencën.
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


test('Kamarieri hap arkën në mëngjes dhe e mbyll në darkë (verbërisht, me arsye për diferencën)', async () => {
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

  // tavolinë e hapur → kamarieri s'e mbyll dot (as me force)
  const o2 = ok(await ana.post('/api/orders', { table_id: ok(await ana.get('/api/tables')).tables[1].id }), 201);
  ok(await ana.post(`/api/orders/${o2.id}/items`, { product_id: p.Kafe.id, quantity: 1 }));
  assert.equal((await ana.post('/api/register/close', { counted_cash: 3140, force: true })).status, 409, 'me tavolina të hapura nuk mbyllet');
  ok(await ana.post(`/api/orders/${o2.id}/pay`, { method_id: cash.id, idempotency_key: key() }));  // pritet 3210

  // diferencë pa arsye → kërkohet arsyeja, pa e treguar shumën e pritshme
  const r1 = await ana.post('/api/register/close', { counted_cash: 3150 });
  assert.equal(r1.status, 409); assert.equal(r1.data.need_reason, true);
  assert.ok(!JSON.stringify(r1.data).includes('3210'), 'kamarieri s’e sheh shumën e pritshme');
  const r2 = ok(await ana.post('/api/register/close', { counted_cash: 3150, notes: 'kusur gabim' }));
  assert.deepEqual(r2.register.matched, false); assert.equal(r2.register.expected_cash, undefined);
  assert.equal((await ana.get('/api/register/history')).status, 403, 'kamarieri s’e sheh historikun');

  // pronari e sheh: kush, sa, diferenca, arsyeja
  const h = ok(await own.get('/api/register/history'))[0];
  assert.equal(h.status, 'closed'); assert.equal(h.closed_by_name, 'Ana');
  assert.equal(Number(h.expected_cash), 3210); assert.equal(Number(h.counted_cash), 3150); assert.equal(Number(h.difference), -60);
  assert.equal(h.notes, 'kusur gabim');
  assert.equal((await ana.post('/api/register/close', { counted_cash: 1 })).status, 409, 's’ka arkë të hapur');

  // ditën tjetër: hap kamarieri, mbyll pronari si më parë (me shumë të saktë kamarieri s'ka nevojë për arsye)
  ok(await ana.post('/api/register/open', { opening_cash: 2000 }), 201);
  assert.equal(ok(await ana.post('/api/register/close', { counted_cash: 2000 })).register.matched, true);
  ok(await ana.post('/api/register/open', { opening_cash: 2000 }), 201);
  ok(await own.post('/api/register/close', { counted_cash: 2000 }));
  const audit = ok(await own.get('/api/audit?action=register.open'));
  assert.ok((audit.rows || audit).some(a => a.action === 'register.open'));
});

test('Porosia 0 L (kafe stafi) mbyllet pa pagesë, pa ndikuar arkën', async () => {
  const p = ok(await own.get('/api/products')).find(x => x.name === 'Kafe');
  ok(await own.post('/api/products', { name: 'Kafe Staf', price: 0, category_id: p.category_id, active: true, available: true, track_stock: false, recipe: [] }), 201);
  const staf = ok(await ana.get('/api/products')).find(x => x.name === 'Kafe Staf');
  ok(await ana.post('/api/register/open', { opening_cash: 500 }), 201);
  const cash = ok(await ana.get('/api/payment-methods')).find(m => m.is_cash);
  const t = ok(await ana.get('/api/tables')).tables[2];
  const o = ok(await ana.post('/api/orders', { table_id: t.id }), 201);
  assert.equal((await ana.post(`/api/orders/${o.id}/pay`, { method_id: cash.id, idempotency_key: key() })).status, 400, 'bosh nuk mbyllet');
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: staf.id, quantity: 2 }));
  const d = ok(await ana.post(`/api/orders/${o.id}/pay`, { method_id: cash.id, idempotency_key: key() }));
  assert.equal(d.status, 'paid'); assert.equal(d.last_payment.amount, 0);
  const tb = ok(await ana.get('/api/tables')).tables.find(x => x.id === t.id);
  assert.ok(!tb.order_id, 'tavolina u lirua');
  assert.equal((await ana.post(`/api/orders/${o.id}/void-free`, { reason: 'gabim' })).status, 403, 'kamarieri s’fshin');
  assert.equal(ok(await own.post(`/api/orders/${o.id}/void-free`, { reason: 'u shënua gabim' })).status, 'void');
  assert.equal((await own.post(`/api/orders/${o.id}/void-free`, { reason: 'përsëri' })).status, 409);
  assert.equal(ok(await ana.post('/api/register/close', { counted_cash: 500 })).register.matched, true, 'arka s’preket');
});

test('Pronari fshin një porosi të paguar (rimbursim i plotë) dhe xhiroja e kamarierit zbret', async () => {
  ok(await ana.post('/api/register/open', { opening_cash: 0 }), 201);
  const cash = ok(await ana.get('/api/payment-methods')).find(m => m.is_cash);
  const kafe = ok(await ana.get('/api/products')).find(x => x.name === 'Kafe');
  const o = ok(await ana.post('/api/orders', { table_id: ok(await ana.get('/api/tables')).tables[3].id }), 201);
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: kafe.id, quantity: 2 }));
  ok(await ana.post(`/api/orders/${o.id}/pay`, { method_id: cash.id, idempotency_key: key() }));
  const anaId = ok(await own.get('/api/employees')).find(e => e.username === 'ana').id;
  let d = ok(await own.get(`/api/reports/staff/${anaId}?period=today`));
  const row = d.orders.find(x => x.id === o.id);
  const before = d.days.at(-1).revenue;
  assert.equal(row.payments.length, 1); assert.equal(Number(row.payments[0].left), Number(o.total || row.total));
  ok(await own.post(`/api/payments/${row.payments[0].id}/refund`, { reason: 'porosi gabim', restock: true }));
  d = ok(await own.get(`/api/reports/staff/${anaId}?period=today`));
  assert.equal(Number(d.orders.find(x => x.id === o.id).payments[0].left), 0, 'e fshirë');
  assert.equal(d.days.at(-1).revenue, before - Number(row.total), 'xhiroja e ditës zbret');
});
