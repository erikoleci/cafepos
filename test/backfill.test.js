'use strict';
// Shitjet e kaluara (para fillimit me POS) + ndryshimi i fjalëkalimit nga vetë pronari.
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


const daysAgo = n => { const d = new Date(Date.now() - n * 86400000); return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Tirane' }); };

test('Përgatitja', async () => {
  await sa.login('admin', 'admin1234', 'Admin-Sigurt-1');
  ok(await sa.post('/api/businesses', { name: 'Bar Kafe', owner: { username: 'pronari', password: 'Pronar-1x', full_name: 'Pronari' } }), 201);
  ok(await sa.post('/api/businesses', { name: 'Tjetri', owner: { username: 'pronarib', password: 'Pronar-1x', full_name: 'Pronari B' } }), 201);
  await own.login('pronari', 'Pronar-1x', 'Pronar-2x'); await ownB.login('pronarib', 'Pronar-1x', 'Pronar-2x');
  const roles = Object.fromEntries(ok(await own.get('/api/roles')).roles.map(r => [r.code, r.id]));
  ok(await own.post('/api/employees', { username: 'ana', password: 'Kamarier-1', full_name: 'Ana', role_id: roles.waiter, pin: '4827' }), 201);
  ok(await own.post('/api/employees', { username: 'beni', password: 'Menaxher-1', full_name: 'Beni', role_id: roles.manager }), 201);
  await ana.login('ana', 'Kamarier-1', 'Kamarier-2'); await beni.login('beni', 'Menaxher-1', 'Menaxher-2');
  ok(await own.post('/api/register/open', { opening_cash: 1000 }), 201);
  C.p = Object.fromEntries(ok(await own.get('/api/products')).map(p => [p.name, p]));
  const m = ok(await own.get('/api/payment-methods')); C.cash = m.find(x => x.is_cash); C.card = m.find(x => !x.is_cash);
  C.ana = ok(await own.get('/api/employees')).find(u => u.username === 'ana').id;
  C.kafe = C.p['Kafe']; C.birra = C.p['Birra'];
});

test('Pronari hedh shitjet e kaluara; dalin në raportin e asaj dite dhe te kamarieri', async () => {
  const d = daysAgo(3);
  const body = { date: d, time: '21:30', waiter_id: C.ana, method_id: C.cash.id, idempotency_key: key(),
    items: [{ product_id: C.kafe.id, quantity: 10 }, { product_id: C.birra.id, quantity: 4 }] };
  const r = ok(await own.post('/api/backfill', body), 201);
  assert.equal(r.total, 10 * 70 + 4 * 170);
  // dërgimi i dyfishtë (rrjet i ngadaltë) nuk e dyfishon
  const again = ok(await own.post('/api/backfill', body));
  assert.equal(again.duplicate, true);
  ok(await own.post('/api/backfill', { date: daysAgo(2), waiter_id: C.ana, method_id: C.card.id, idempotency_key: key(), items: [{ product_id: C.kafe.id, quantity: 2, unit_price: 60 }] }), 201);

  const s3 = ok(await own.get(`/api/reports/summary?date=${d}`));
  assert.equal(s3.kpi.revenue, 1380, 'xhiroja e ditës');
  const st = ok(await own.get(`/api/reports/staff?date=${d}`)).staff.find(x => x.id === C.ana);
  assert.equal(st.revenue, 1380);
  const month = d.slice(0, 7) === daysAgo(2).slice(0, 7);
  if (month) assert.equal(ok(await own.get(`/api/reports/staff?month=${d.slice(0, 7)}`)).staff.find(x => x.id === C.ana).revenue >= 1500, true);

  // arka e sotme dhe dorëzimi i parave nuk preken
  const today = ok(await own.get('/api/reports/summary?range=today'));
  assert.equal(today.kpi.revenue, 0);
  const pend = ok(await own.get('/api/handovers/pending')).find(x => x.user_id === C.ana);
  assert.ok(!pend || pend.expected_cash === 0, 'shitjet e kaluara nuk i kërkohen kamarierit sot');
  const list = ok(await own.get('/api/backfill'));
  assert.equal(list.length, 2); assert.equal(list.find(x => x.day === d).items.length, 2);
});

test('Vetëm pronari; jo data të ardhshme; izolim mes lokaleve', async () => {
  const b = { date: daysAgo(1), waiter_id: C.ana, method_id: C.cash.id, idempotency_key: key(), items: [{ product_id: C.kafe.id, quantity: 1 }] };
  assert.equal((await beni.post('/api/backfill', b)).status, 403, 'menaxheri jo');
  assert.equal((await ana.post('/api/backfill', b)).status, 403, 'kamarieri jo');
  assert.equal((await own.post('/api/backfill', { ...b, date: daysAgo(-2) })).status, 400, 'e ardhmja jo');
  assert.equal((await ownB.post('/api/backfill', b)).status, 404, 'lokali tjetër nuk përdor kamarierin e këtij');
  assert.equal(ok(await ownB.get('/api/backfill')).length, 0);
  const id = ok(await own.get('/api/backfill'))[0].id;
  assert.equal((await ownB.post(`/api/backfill/${id}/cancel`, { reason: 'provë' })).status, 404);
});

test('Anulimi korrigjon raportin e asaj dite; stoku kthehet nëse ishte zbritur', async () => {
  const d = daysAgo(5);
  const r = ok(await own.post('/api/backfill', { date: d, waiter_id: C.ana, method_id: C.cash.id, deduct_stock: true, idempotency_key: key(), items: [{ product_id: C.birra.id, quantity: 3 }] }), 201);
  const items = ok(await own.get('/api/inventory')).items;
  const beer = items.find(i => i.name === 'Birra');
  assert.ok(beer, 'artikulli i birrës');
  const before = Number(beer.quantity);
  assert.equal(ok(await own.get(`/api/reports/summary?date=${d}`)).kpi.revenue, 510);
  ok(await own.post(`/api/backfill/${r.order_id}/cancel`, { reason: 'U hodh gabim' }));
  assert.equal(ok(await own.get(`/api/reports/summary?date=${d}`)).kpi.revenue, 0);
  const after = Number(ok(await own.get('/api/inventory')).items.find(i => i.name === 'Birra').quantity);
  assert.equal(after, before + 3);
  assert.equal((await own.post(`/api/backfill/${r.order_id}/cancel`, { reason: 'përsëri' })).status, 409);
});

test('Pronari e ndryshon vetë fjalëkalimin', async () => {
  assert.equal((await own.post('/api/auth/change-password', { current: 'gabim-123', next: 'Pronar-3x-ri' })).status, 400);
  ok(await own.post('/api/auth/change-password', { current: 'Pronar-2x', next: 'Pronar-3x-ri' }));
  const fresh = new Client();
  assert.equal((await fresh.post('/api/auth/login', { username: 'pronari', password: 'Pronar-2x' })).status, 401);
  ok(await fresh.post('/api/auth/login', { username: 'pronari', password: 'Pronar-3x-ri' }));
});
