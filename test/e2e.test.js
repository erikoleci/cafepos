'use strict';
// Test i plotë i rrjedhës së punës kundër një databaze testi të vërtetë PostgreSQL.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://pos:pos@localhost:5432/pos_test';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { pool, migrate, withAll, q } = require('../src/db');
const asAll = (t, p) => withAll(() => q(t, p));
const { seed } = require('../src/seed');
const { createApp } = require('../src/server');

let server, base;
class Client {
  constructor() { this.cookie = ''; }
  async req(method, path, body) {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'pos', Cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, type: ct };
  }
  get(p) { return this.req('GET', p); } post(p, b) { return this.req('POST', p, b || {}); }
  patch(p, b) { return this.req('PATCH', p, b); } put(p, b) { return this.req('PUT', p, b); }
  async login(u, p) { const r = await this.post('/api/auth/login', { username: u, password: p }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; }
}
const ok = (r, code = 200) => { assert.equal(r.status, code, `Prisja ${code}, mora ${r.status}: ${JSON.stringify(r.data)}`); return r.data; };
const key = () => crypto.randomUUID();

const admin = new Client(), mgr = new Client(), ana = new Client(), ben = new Client();
const ctx = {};

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(); await seed();
  server = createApp().listen(0); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await pool.end(); });

test('0. Superadmini krijon menaxherin; menaxheri hap arkën dhe fut stok', async () => {
  const me = await admin.login('admin', 'admin1234');
  assert.equal(me.user.must_change_password, true);
  assert.equal((await admin.get('/api/tables')).status, 428, 'duhet të ndryshojë fjalëkalimin');
  ok(await admin.post('/api/auth/change-password', { current: 'admin1234', next: 'Admin-Sigurt-1' }));
  const { roles } = ok(await admin.get('/api/roles'));
  ctx.roles = Object.fromEntries(roles.map(r => [r.code, r.id]));
  ctx.biz = ok(await admin.post('/api/businesses', { name: 'Bar Kafe', city: 'Tiranë', owner: { username: 'menaxheri', password: 'Fillim-123', full_name: 'Mira Menaxhere' } }), 201);
  assert.equal(ctx.biz.slug, 'bar-kafe');
  await mgr.login('menaxheri', 'Fillim-123');
  ok(await mgr.post('/api/auth/change-password', { current: 'Fillim-123', next: 'Mira-Sigurt-1' }));

  ok(await mgr.post('/api/register/open', { opening_cash: 5000 }), 201);
  assert.equal((await mgr.post('/api/register/open', { opening_cash: 1 })).status, 409, 'vetëm një arkë e hapur');

  const inv = ok(await mgr.get('/api/inventory')).items;
  ctx.inv = Object.fromEntries(inv.map(i => [i.name, i.id]));
  ok(await mgr.post(`/api/inventory/${ctx.inv.Heineken}/movements`, { type: 'entry', quantity: 24, unit_cost: 120 }));
  // kafja ndiqet në pako me dorë (jo me gram për filxhan)
  ok(await mgr.post(`/api/inventory/${ctx.inv.Kafe}/movements`, { type: 'entry', quantity: 1, unit_cost: 2000 }));
  const prods = ok(await mgr.get('/api/products'));
  assert.equal(prods.length, 23, '21 rreshta të menusë (Ujë/Glina/Glina Limon si 3 produkte)');
  ctx.p = Object.fromEntries(prods.map(p => [p.name, p]));
  assert.equal(ctx.p.Kafe.price, 70); assert.equal(ctx.p.Paulaner.price, 350);
});

test('1. Menaxheri krijon llogari kamarieri', async () => {
  ok(await mgr.post('/api/employees', { username: 'ana', password: 'Ana-12345', full_name: 'Ana Kamariere', role_id: ctx.roles.waiter }), 201);
  ok(await mgr.post('/api/employees', { username: 'ben', password: 'Ben-12345', full_name: 'Ben Kamarieri', role_id: ctx.roles.waiter }), 201);
  ok(await mgr.post('/api/employees', { username: 'shefi2', password: 'Shefi-12345', full_name: 'Shefi Dy', role_id: ctx.roles.manager }), 201);
  assert.equal((await mgr.post('/api/employees', { username: 'pronar2', password: 'Pronar-12345', full_name: 'Pronar Dy', role_id: ctx.roles.owner })).status, 403, 'pronari s’krijon pronar tjetër');
});

test('2. Kamarieri hyn me llogarinë e vet', async () => {
  const me = await ana.login('ana', 'Ana-12345');
  assert.equal(me.user.role, 'waiter');
  ok(await ana.post('/api/auth/change-password', { current: 'Ana-12345', next: 'Ana-Sigurt-1' }));
  await ben.login('ben', 'Ben-12345');
  ok(await ben.post('/api/auth/change-password', { current: 'Ben-12345', next: 'Ben-Sigurt-1' }));
  assert.equal((await new Client().post('/api/auth/login', { username: 'ana', password: 'gabim' })).status, 401);
});

test('3–6. Hap tavolinë brenda, shton produkte, porosia ruhet, tavolina mbetet e zënë', async () => {
  const { sectors, tables } = ok(await ana.get('/api/tables'));
  const brenda = sectors.find(s => s.name === 'Brenda');
  ctx.t1 = tables.find(t => t.sector_id === brenda.id && t.number === 1);
  ctx.t2 = tables.find(t => t.sector_id === brenda.id && t.number === 2);
  assert.equal(ctx.t1.status, 'available');

  const o = ok(await ana.post('/api/orders', { table_id: ctx.t1.id }), 201);
  ctx.order = o.id;
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: ctx.p.Heineken.id, quantity: 2 }));
  let d = ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: ctx.p.Kafe.id }));
  assert.equal(d.total, 570);
  assert.equal(d.items.filter(i => i.status === 'pending').length, 2);

  // ruhet automatikisht: lexohet nga një sesion tjetër
  d = ok(await mgr.get(`/api/orders/${o.id}`));
  assert.equal(d.items.length, 2); assert.equal(d.total, 570);
  ok(await ana.post(`/api/orders/${o.id}/send`));

  let t = ok(await ben.get('/api/tables')).tables.find(x => x.id === ctx.t1.id);
  assert.equal(t.status, 'occupied'); assert.equal(t.waiter_name, 'Ana Kamariere');
  assert.equal((await ben.post('/api/orders', { table_id: ctx.t1.id })).status, 409, 'tavolina e zënë');
  assert.equal((await ben.post(`/api/orders/${o.id}/items`, { product_id: ctx.p.Kafe.id })).status, 403, 'kamarier tjetër s’e ndryshon');

  // del nga sistemi → tavolina mbetet e zënë
  ok(await ana.post('/api/auth/logout', {}));
  t = ok(await mgr.get('/api/tables')).tables.find(x => x.id === ctx.t1.id);
  assert.equal(t.status, 'occupied');
  await ana.login('ana', 'Ana-Sigurt-1');

  // kamarieri s'heq artikuj të dërguar
  const sentItem = d.items[0];
  assert.equal((await ana.post(`/api/orders/${o.id}/items/${sentItem.id}/void`, { reason: 'gabim' })).status, 403);
});

test('Konflikt i njëkohshëm: dy kamarierë hapin të njëjtën tavolinë', async () => {
  const [a, b] = await Promise.all([ana.post('/api/orders', { table_id: ctx.t2.id }), ben.post('/api/orders', { table_id: ctx.t2.id })]);
  const codes = [a.status, b.status].sort();
  assert.deepEqual(codes, [201, 409]);
  ctx.order2 = (a.status === 201 ? a : b).data.id; ctx.order2Owner = a.status === 201 ? ana : ben;
});

test('Kamarieri nuk ka akses në çmime, inventar, raporte, cilësime', async () => {
  assert.equal((await ana.patch(`/api/products/${ctx.p.Kafe.id}`, { price: 1 })).status, 403);
  assert.equal((await ana.post(`/api/inventory/${ctx.inv.Heineken}/movements`, { type: 'entry', quantity: 100 })).status, 403);
  assert.equal((await ana.get('/api/reports/summary')).status, 403);
  assert.equal((await ana.put('/api/settings', { stock_policy: 'allow' })).status, 403);
  assert.equal((await ana.post('/api/employees', { username: 'zz1', password: 'Zz-123456', full_name: 'Z', role_id: ctx.roles.superadmin })).status, 403);
  assert.equal((await ana.get('/api/audit')).status, 403);
  const csrf = await fetch(base + '/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: ana.cookie }, body: '{}' });
  assert.equal(csrf.status, 403, 'pa header CSRF refuzohet');
});

test('7–9. Klienti paguan, pagesa regjistrohet, tavolina lirohet (pa pagesë të dyfishtë)', async () => {
  const methods = ok(await ana.get('/api/payment-methods'));
  ctx.cash = methods.find(m => m.code === 'cash').id; ctx.card = methods.find(m => m.code === 'card').id;
  const k = key();
  const [p1, p2] = await Promise.all([
    ana.post(`/api/orders/${ctx.order}/pay`, { method_id: ctx.cash, tendered: 1000, idempotency_key: k }),
    ana.post(`/api/orders/${ctx.order}/pay`, { method_id: ctx.cash, tendered: 1000, idempotency_key: k }),
  ]);
  assert.equal(p1.status, 200, JSON.stringify(p1.data)); assert.equal(p2.status, 200, JSON.stringify(p2.data));
  const d = ok(await mgr.get(`/api/orders/${ctx.order}`));
  assert.equal(d.status, 'paid'); assert.equal(d.payments.length, 1, 'vetëm një pagesë');
  assert.equal(d.payments[0].change_given, 430); assert.match(d.payments[0].code, /^TRX-\d{8}-\d{6}$/);
  assert.equal(d.payments[0].cashier, 'Ana Kamariere');
  assert.equal((await ana.post(`/api/orders/${ctx.order}/pay`, { method_id: ctx.cash, idempotency_key: key() })).status, 409, 'nuk paguhet dy herë');

  const t = ok(await ana.get('/api/tables')).tables.find(x => x.id === ctx.t1.id);
  assert.equal(t.status, 'available');
  const tx = ok(await mgr.get('/api/reports/transactions?range=today'));
  assert.equal(tx.length, 1); assert.equal(tx[0].waiter, 'Ana Kamariere'); assert.equal(tx[0].table_label, 'Brenda 1');
});

test('10–11. Raporti i xhiros përditësohet, inventari zbret saktë', async () => {
  const s = ok(await mgr.get('/api/reports/summary?range=today'));
  assert.equal(s.kpi.revenue, 570); assert.equal(s.kpi.cash, 570); assert.equal(s.kpi.orders, 1);
  assert.equal(s.waiters.find(w => w.name === 'Ana Kamariere').revenue, 570);
  assert.equal(s.sectors.find(x => x.sector === 'Brenda').revenue, 570);
  assert.equal(s.products.find(p => p.name === 'Heineken').qty, 2);
  const inv = ok(await mgr.get('/api/inventory')).items;
  assert.equal(inv.find(i => i.name === 'Heineken').quantity, 22);
  assert.equal(inv.find(i => i.name === 'Kafe').quantity, 1, 'pakoja e kafes nuk zbritet vetë nga shitjet');
  assert.equal(inv.find(i => i.name === 'Kafe').unit, 'pako');
  assert.ok(!inv.some(i => i.name === 'Kafe kokërr'), 'pa gram kafeje');
  const mv = ok(await mgr.get(`/api/inventory/movements?item_id=${ctx.inv.Heineken}`));
  assert.equal(mv[0].type, 'sale'); assert.equal(mv[0].quantity, -2); assert.equal(mv[0].ref_type, 'order');
});

test('Ndarje fature, pagesë e pjesshme, kartë, anulim me arsye nga menaxheri', async () => {
  const c = ctx.order2Owner, oid = ctx.order2;
  ok(await c.post(`/api/orders/${oid}/items`, { product_id: ctx.p.Kapuçino.id, quantity: 2 }));
  ok(await c.post(`/api/orders/${oid}/items`, { product_id: ctx.p.Raki.id, quantity: 1 }));
  let d = ok(await c.post(`/api/orders/${oid}/send`));
  const raki = d.items.find(i => i.name === 'Raki');
  assert.equal((await mgr.post(`/api/orders/${oid}/items/${raki.id}/void`, {})).status, 400, 'arsyeja e detyrueshme');
  d = ok(await mgr.post(`/api/orders/${oid}/items/${raki.id}/void`, { reason: 'Klienti ndërroi mendje' }));
  assert.equal(d.total, 300);
  const kap = d.items.find(i => i.name === 'Kapuçino');
  d = ok(await c.post(`/api/orders/${oid}/pay`, { method_id: ctx.cash, items: [{ order_item_id: kap.id, quantity: 1 }], tendered: 200, idempotency_key: key() }));
  assert.equal(d.status, 'open'); assert.equal(d.remaining, 150);
  assert.equal((await c.post(`/api/orders/${oid}/pay`, { method_id: ctx.card, amount: 999, idempotency_key: key() })).status, 400, 's’paguhet më shumë se detyrimi');
  d = ok(await c.post(`/api/orders/${oid}/pay`, { method_id: ctx.card, idempotency_key: key() }));
  assert.equal(d.status, 'paid'); assert.equal(d.payments.length, 2);
  // rimbursim i autorizuar
  assert.equal((await c.post(`/api/payments/${d.payments[1].id}/refund`, { reason: 'test' })).status, 403);
  ok(await mgr.post(`/api/payments/${d.payments[1].id}/refund`, { amount: 50, reason: 'Kapuçino e ftohtë' }));
  const s = ok(await mgr.get('/api/reports/summary?range=today'));
  assert.equal(s.kpi.revenue, 570 + 300 - 50); assert.equal(s.kpi.card, 100); assert.equal(s.kpi.void_items, 1);
});

test('Politika "block": shitje pa stok ndalohet për kamarierin', async () => {
  ok(await mgr.put('/api/settings', { stock_policy: 'block' }));
  const o = ok(await ana.post('/api/orders', { table_id: ctx.t1.id }), 201);
  const r = await ana.post(`/api/orders/${o.id}/items`, { product_id: ctx.p.Corona.id });
  assert.equal(r.status, 409); assert.ok(r.data.shortages);
  ok(await mgr.put('/api/settings', { stock_policy: 'warn' }));
  const w = ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: ctx.p.Corona.id }));
  assert.match(w.warning, /Stok i pamjaftueshëm/);
  ok(await mgr.post(`/api/orders/${o.id}/void`, { reason: 'Test i stokut' }));
  assert.equal(ok(await ana.get('/api/tables')).tables.find(x => x.id === ctx.t1.id).status, 'available');
});

test('12–14. Kërkesë malli nga kamarieri → menaxheri aprovon → lëvizja regjistrohet', async () => {
  const r = ok(await ana.post('/api/requests', { description: '1 arkë Heineken', quantity: 24, unit: 'shishe', item_id: ctx.inv.Heineken }), 201);
  let inv = ok(await mgr.get('/api/inventory')).items;
  assert.equal(inv.find(i => i.name === 'Heineken').quantity, 22, 'kërkesa nuk ndryshon inventarin');
  assert.equal((await ana.post(`/api/requests/${r.id}/approve`, {})).status, 403);
  const list = ok(await mgr.get('/api/requests?status=pending'));
  assert.equal(list.length, 1); assert.equal(list[0].requested_by_name, 'Ana Kamariere');
  ok(await mgr.post(`/api/requests/${r.id}/approve`, { note: 'Porositur te furnitori' }));
  const f = ok(await mgr.post(`/api/requests/${r.id}/fulfill`, { supplied_qty: 24, direction: 'in', unit_cost: 120 }));
  assert.equal(f.status, 'fulfilled'); assert.equal(f.supplied_qty, 24);
  assert.equal((await mgr.post(`/api/requests/${r.id}/fulfill`, {})).status, 409, 's’përmbushet dy herë');
  inv = ok(await mgr.get('/api/inventory')).items;
  assert.equal(inv.find(i => i.name === 'Heineken').quantity, 46);
  const mv = ok(await mgr.get(`/api/inventory/movements?item_id=${ctx.inv.Heineken}`));
  assert.equal(mv[0].type, 'request_in'); assert.equal(mv[0].quantity, 24); assert.equal(mv[0].ref_type, 'stock_request'); assert.equal(mv[0].user_name, 'Mira Menaxhere');
  const mine = ok(await ana.get('/api/requests'));
  assert.equal(mine[0].status, 'fulfilled');
  const x = ok(await ana.post('/api/requests', { description: 'diçka e panevojshme', quantity: 1 }), 201);
  assert.equal((await ana.req('DELETE', `/api/requests/${x.id}`)).status, 403, 'kamarieri s’fshin');
  ok(await mgr.req('DELETE', `/api/requests/${x.id}`));
  assert.ok(!ok(await mgr.get('/api/requests')).some(q => q.id === x.id), 'u fshi fare');
  assert.equal((await mgr.req('DELETE', `/api/requests/${x.id}`)).status, 404);
  assert.equal(ok(await mgr.get('/api/inventory')).items.find(i => i.name === 'Heineken').quantity, 46, 'stoku s’preket');
});

test('15. Mbyllja e arkës dhe raporti ditor i mbylljes (JSON, PDF, Excel, CSV)', async () => {
  ok(await mgr.post('/api/expenses', { category: 'Furnizim', amount: 300, description: 'Akull', method_id: ctx.cash }), 201);
  ok(await mgr.post('/api/register/movements', { type: 'withdrawal', amount: 200, reason: 'Derdhje në bankë' }), 201);
  const cur = ok(await mgr.get('/api/register/current'));
  // 5000 + 570 + 150 cash − 300 shpenzim − 200 nxjerrje
  assert.equal(cur.totals.expected_cash, 5220);
  const closed = ok(await mgr.post('/api/register/close', { counted_cash: 5200, notes: 'Mungojnë 20' }));
  assert.equal(closed.register.difference, -20);
  assert.equal((await ana.post(`/api/orders/${ctx.order}/pay`, { method_id: ctx.cash, idempotency_key: key() })).status, 409);

  const dc = ok(await mgr.get('/api/reports/daily-closing'));
  assert.equal(dc.summary.kpi.revenue, 820); assert.equal(dc.summary.kpi.expenses, 300);
  assert.equal(dc.registers.length, 1); assert.equal(dc.cash_difference, -20); assert.equal(dc.transactions.length, 3);
  const pdf = await mgr.get('/api/reports/daily-closing?format=pdf');
  assert.equal(pdf.status, 200); assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');
  const xlsx = await mgr.get('/api/reports/export?format=xlsx&range=today');
  assert.equal(xlsx.status, 200); assert.equal(xlsx.data.subarray(0, 2).toString(), 'PK');
  const csv = await mgr.get('/api/reports/export?format=csv&range=month');
  assert.match(csv.data.toString(), /Transaksioni,Data/);
  const pdf2 = await mgr.get('/api/reports/export?format=pdf&range=week');
  assert.equal(pdf2.data.subarray(0, 4).toString(), '%PDF');
});

test('Auditi: çdo veprim me përdorues; regjistrat financiarë të pandryshueshëm', async () => {
  const { rows } = ok(await mgr.get('/api/audit?limit=500'));
  const actions = new Set(rows.map(r => r.action));
  for (const a of ['auth.login', 'employee.create', 'order.open', 'order.item_add', 'payment.create', 'order.close', 'order.item_void', 'payment.refund',
    'stock_request.fulfill', 'register.open', 'register.close', 'settings.update', 'inventory.entry', 'order.void'])
    assert.ok(actions.has(a), 'mungon ' + a);
  assert.ok(rows.filter(r => r.action !== 'system.seed' && r.action !== 'auth.login_failed').every(r => r.user_id), 'çdo veprim ka përdorues');
  await assert.rejects(asAll('UPDATE audit_logs SET action=$1 WHERE id=1', ['x']), /pandryshueshëm/);
  await assert.rejects(asAll('DELETE FROM payments'), /pandryshueshëm/);
  await assert.rejects(asAll('DELETE FROM orders'), /nuk fshihen/);
  ok(await mgr.patch(`/api/products/${ctx.p.Kafe.id}`, { price: 80 }));
  const pc = ok(await mgr.get('/api/audit?action=product.price_change'));
  assert.equal(pc.rows[0].old_value.price, 70); assert.equal(pc.rows[0].new_value.price, 80);
});

test('Kopje rezervë dhe rikthim', async () => {
  const b = await admin.get('/api/system/backup');
  assert.equal(b.status, 200);
  const bk = b.data;
  assert.equal(bk.app, 'cafe-pos'); assert.ok(bk.tables.payments.length === 3);
  assert.equal((await mgr.get('/api/system/backup')).status, 403);
  ok(await admin.req('POST', '/api/system/restore', bk));
  await mgr.login('menaxheri', 'Mira-Sigurt-1');
  const s = ok(await mgr.get('/api/reports/summary?range=today'));
  assert.equal(s.kpi.revenue, 820);
  const o = ok(await (await (async () => { await ana.login('ana', 'Ana-Sigurt-1'); return ana; })()).post('/api/orders', { table_id: ctx.t1.id }), 201);
  assert.ok(o.id > ctx.order2, 'sekuencat vazhdojnë pas rikthimit');
});
