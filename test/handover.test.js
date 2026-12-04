'use strict';
// Dorëzimi i parave nga çdo kamarier: shuma e pritshme, diferenca, historiku, izolimi mes lokaleve.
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

async function sell(cl, tableIdx, product, qty, method) {
  const o = ok(await cl.post('/api/orders', { table_id: C.tables[tableIdx].id }), 201);
  ok(await cl.post(`/api/orders/${o.id}/items`, { product_id: C.p[product].id, quantity: qty }));
  return ok(await cl.post(`/api/orders/${o.id}/pay`, { method_id: method.id, idempotency_key: key() }));
}

test('Përgatitja: lokal, pronar, dy kamarierë, arka e hapur', async () => {
  await sa.login('admin', 'admin1234', 'Admin-Sigurt-1');
  ok(await sa.post('/api/businesses', { name: 'Bar Kafe', owner: { username: 'pronari', password: 'Pronar-1x', full_name: 'Pronari' } }), 201);
  ok(await sa.post('/api/businesses', { name: 'Tjetri', owner: { username: 'pronarib', password: 'Pronar-1x', full_name: 'Pronari B' } }), 201);
  await own.login('pronari', 'Pronar-1x', 'Pronar-2x'); await ownB.login('pronarib', 'Pronar-1x', 'Pronar-2x');
  const roles = Object.fromEntries(ok(await own.get('/api/roles')).roles.map(r => [r.code, r.id]));
  for (const [u, n, pin] of [['ana', 'Ana', '4827'], ['beni', 'Beni', '5938']]) ok(await own.post('/api/employees', { username: u, password: 'Kamarier-1', full_name: n, role_id: roles.waiter, pin }), 201);
  await ana.login('ana', 'Kamarier-1', 'Kamarier-2'); await beni.login('beni', 'Kamarier-1', 'Kamarier-2');
  ok(await own.post('/api/register/open', { opening_cash: 2000 }), 201);
  C.p = Object.fromEntries(ok(await ana.get('/api/products')).map(p => [p.name, p]));
  C.tables = ok(await ana.get('/api/tables')).tables;
  const m = ok(await ana.get('/api/payment-methods'));
  C.cash = m.find(x => x.is_cash); C.card = m.find(x => !x.is_cash);
  assert.ok(C.cash && C.card);
});

test('Secili kamarier sheh sa duhet të dorëzojë; pronari e sheh për të gjithë', async () => {
  await sell(ana, 0, 'Kafe', 3, C.cash);        // 210 cash
  await sell(ana, 1, 'Birra', 2, C.cash);      // 340 cash
  await sell(ana, 2, 'Kapuçino', 1, C.card);    // 150 kartë — nuk dorëzohet
  await sell(beni, 3, 'Makiato', 2, C.cash);    // 160 cash
  const me = ok(await ana.get('/api/reports/me')).handover;
  assert.equal(me.expected_cash, 550); assert.equal(me.payments_count, 3); assert.equal(me.card_total, 150);
  assert.equal((await ana.get('/api/handovers/pending')).status, 403, 'kamarieri nuk sheh të tjerët');
  assert.equal((await ana.post('/api/handovers', { user_id: 1, counted: 0 })).status, 403, 'kamarieri nuk regjistron dorëzime');
  const pend = ok(await own.get('/api/handovers/pending'));
  const by = Object.fromEntries(pend.map(p => [p.name, p]));
  assert.equal(by.Ana.expected_cash, 550); assert.equal(by.Beni.expected_cash, 160);
  assert.equal(by.Pronari, undefined, 'pronari nuk del në listë');
  C.ana = by.Ana.user_id; C.beni = by.Beni.user_id;
  // lokali tjetër nuk sheh asgjë
  assert.equal(ok(await ownB.get('/api/handovers/pending')).length, 0);
  assert.equal((await ownB.post('/api/handovers', { user_id: C.ana, counted: 550 })).status, 404, 'pronari B nuk merr paratë e kamarierit të A');
});

test('Dorëzimi: diferenca kërkon shënim; pas dorëzimit numërimi fillon nga zero', async () => {
  assert.equal((await own.post('/api/handovers', { user_id: C.ana, counted: 500 })).status, 400, 'mungesa pa shënim refuzohet');
  const h = ok(await own.post('/api/handovers', { user_id: C.ana, counted: 500, notes: 'Mungojnë 50 lekë' }), 201);
  assert.equal(h.expected_cash, 550); assert.equal(h.difference, -50); assert.equal(h.payments_count, 3);
  assert.equal(ok(await ana.get('/api/reports/me')).handover.expected_cash, 0);
  assert.equal((await own.post('/api/handovers', { user_id: C.ana, counted: 0 })).status, 409, 's\'ka çfarë të dorëzojë');
  await sell(ana, 0, 'Kafe', 1, C.cash);
  assert.equal(ok(await ana.get('/api/reports/me')).handover.expected_cash, 70, 'vetëm pagesat pas dorëzimit');
  ok(await own.post('/api/handovers', { user_id: C.beni, counted: 160 }), 201);
  const hist = ok(await own.get('/api/handovers'));
  assert.equal(hist.length, 2); assert.equal(hist[0].name, 'Beni'); assert.equal(hist[0].difference, 0);
  assert.equal(ok(await own.get(`/api/handovers?user_id=${C.ana}`)).length, 1);
  assert.equal(ok(await ownB.get('/api/handovers')).length, 0, 'historiku i A nuk shihet nga B');
  await assert.rejects(q(`UPDATE cash_handovers SET counted=0`).then(r => { if (r.rowCount === 0) throw new Error('pa konteks RLS'); }), 'dorëzimet nuk ndryshohen');
  const audit = ok(await own.get('/api/audit?action=cash.handover'));
  assert.ok((audit.rows || audit).some(a => a.action === 'cash.handover'));
});

test('Dy dorëzime njëkohësisht për të njëjtin kamarier: vetëm një kalon', async () => {
  const r = await Promise.all([own.post('/api/handovers', { user_id: C.ana, counted: 70 }), own.post('/api/handovers', { user_id: C.ana, counted: 70 })]);
  assert.deepEqual(r.map(x => x.status).sort(), [201, 409]);
});

test('Shëno të gjitha si të dorëzuara: numërimi nis nga zero për të gjithë', async () => {
  await sell(ana, 1, 'Kafe', 2, C.cash);
  await sell(beni, 2, 'Kafe', 1, C.cash);
  assert.equal((await ana.post('/api/handovers/settle-all', { notes: 'provë' })).status, 403);
  assert.equal((await own.post('/api/handovers/settle-all', {})).status, 400, 'shënimi kërkohet');
  const r = ok(await own.post('/api/handovers/settle-all', { notes: 'U morën në mbylljen e djeshme' }));
  assert.equal(r.settled.length, 2);
  const pend = ok(await own.get('/api/handovers/pending'));
  assert.ok(pend.every(p => p.expected_cash === 0 && p.payments_count === 0));
  assert.equal(ok(await ana.get('/api/reports/me')).handover.expected_cash, 0);
  assert.ok(ok(await own.get('/api/handovers')).filter(h => h.notes === 'U morën në mbylljen e djeshme').every(h => Number(h.difference) === 0));
  assert.equal(ok(await own.post('/api/handovers/settle-all', { notes: 'përsëri' })).settled.length, 0);
});
