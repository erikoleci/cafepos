'use strict';
// Shumë lokale: izolimi i plotë i të dhënave, paneli i superadminit, xhiroja e çdo kamarieri, heqja e produkteve.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://pos:pos@localhost:5432/pos_test';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { pool, migrate, withAll, withBusiness, q } = require('../src/db');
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
  get(p) { return this.req('GET', p); } post(p, b) { return this.req('POST', p, b || {}); } patch(p, b) { return this.req('PATCH', p, b); } put(p, b) { return this.req('PUT', p, b); } del(p) { return this.req('DELETE', p); }
  async login(u, p, next) { ok(await this.post('/api/auth/login', { username: u, password: p })); if (next) ok(await this.post('/api/auth/change-password', { current: p, next })); }
}
const ok = (r, code = 200) => { assert.equal(r.status, code, `Prisja ${code}, mora ${r.status}: ${JSON.stringify(r.data)}`); return r.data; };
const key = () => crypto.randomUUID();
const sa = new Client(), ownA = new Client(), ownB = new Client(), ana = new Client(), beni = new Client(), dritan = new Client();
const C = {};

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(); await seed();
  server = createApp().listen(0); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await pool.end(); });

test('Superadmini hap dy lokale me pronarët e tyre', async () => {
  await sa.login('admin', 'admin1234', 'Admin-Sigurt-1');
  C.a = ok(await sa.post('/api/businesses', { name: 'Bar Kafe Lunder', owner: { username: 'pronar.a', password: 'Pronar-A-1', full_name: 'Arben' } }), 201);
  C.b = ok(await sa.post('/api/businesses', { name: 'Kafe Bllok', city: 'Tiranë', tables_in: 5, tables_out: 0, owner: { username: 'pronar.b', password: 'Pronar-B-1', full_name: 'Besa' } }), 201);
  assert.equal((await sa.post('/api/businesses', { name: 'Xx', owner: { username: 'pronar.a', password: 'Pronar-X-1', full_name: 'X Y' } })).status, 409, 'emri i përdoruesit unik');
  assert.equal((await sa.get('/api/tables')).status, 409, 'superadmini pa lokal të zgjedhur nuk sheh tavolina');
  await ownA.login('pronar.a', 'Pronar-A-1', 'Pronar-A-2');
  await ownB.login('pronar.b', 'Pronar-B-1', 'Pronar-B-2');
  const { roles } = ok(await ownA.get('/api/roles')); C.roles = Object.fromEntries(roles.map(r => [r.code, r.id]));
  assert.equal(C.roles.superadmin, undefined, 'pronari nuk sheh rolin superadmin');
  for (const [cl, u, n, pin] of [[ownA, 'ana', 'Ana', '4827'], [ownA, 'beni', 'Beni', '5938'], [ownB, 'dritan', 'Dritan', '4827']])
    ok(await cl.post('/api/employees', { username: u, password: 'Kamarier-1', full_name: n, role_id: C.roles.waiter, pin }), 201);
  assert.equal((await ownA.post('/api/employees', { username: 'kopje', password: 'Kamarier-1', full_name: 'Kopje', role_id: C.roles.waiter, pin: '5938' })).status, 409, 'kodi unik brenda lokalit');
  for (const pin of ['abcd', '123456789', '12a'])
    assert.equal((await ownA.post('/api/employees', { username: 'leht', password: 'Kamarier-1', full_name: 'Leht', role_id: C.roles.waiter, pin })).status, 400, 'kod jo i vlefshëm: ' + pin);
  // kodi me sa shifra të dojë lokali (edhe 1 shifër); unik brenda lokalit
  ok(await ownB.post('/api/employees', { username: 'shpejt', full_name: 'Shpejti', role_id: C.roles.waiter, pin: '7' }), 201);
  assert.equal((await ownB.post('/api/employees', { username: 'shpejt2', full_name: 'Shpejti 2', role_id: C.roles.waiter, pin: '7' })).status, 409, 'unik edhe 1 shifër');
  assert.equal(ok(await new Client().get(`/api/auth/pin-users?lokal=${C.b.slug}`)).pin_max, 4);
  assert.equal(ok(await new Client().post('/api/auth/pin-code', { pin: '7', lokal: C.b.slug })).user.username, 'shpejt');
  assert.equal((await new Client().post('/api/auth/pin-code', { pin: '7', lokal: C.a.slug })).status, 401, 'kodi vlen vetëm në lokalin e vet');
  await ana.login('ana', 'Kamarier-1', 'Kamarier-2'); await beni.login('beni', 'Kamarier-1', 'Kamarier-2'); await dritan.login('dritan', 'Kamarier-1', 'Kamarier-2');
  assert.equal(ok(await ownA.get('/api/tables')).tables.length, 24);
  assert.equal(ok(await ana.get('/api/auth/me')).receipt.auto_print, true, 'fatura printohet vetë pas pagesës');
  assert.equal(ok(await ownB.get('/api/tables')).tables.length, 5);
});

test('Izolimi: asnjë lokal nuk sheh as nuk prek të dhënat e tjetrit', async () => {
  for (const c of [ownA, ownB]) ok(await c.post('/api/register/open', { opening_cash: 1000 }), 201); // nga një arkë për lokal, njëkohësisht
  const pA = Object.fromEntries(ok(await ana.get('/api/products')).map(p => [p.name, p]));
  const pB = Object.fromEntries(ok(await dritan.get('/api/products')).map(p => [p.name, p]));
  assert.notEqual(pA.Kafe.id, pB.Kafe.id, 'secili lokal ka menunë e vet');
  ok(await ownB.patch(`/api/products/${pB.Kafe.id}`, { price: 90 }));
  assert.equal(ok(await ana.get('/api/products')).find(p => p.name === 'Kafe').price, 70, 'çmimi i B nuk prek A');
  const tA = ok(await ana.get('/api/tables')).tables, tB = ok(await dritan.get('/api/tables')).tables;
  C.tA = tA; C.pA = pA;
  assert.equal((await dritan.post('/api/orders', { table_id: tA[0].id })).status, 404, 'tavolina e A është e padukshme për B');
  assert.equal((await ownB.patch(`/api/products/${pA.Kafe.id}`, { price: 1 })).status, 404);
  const o = ok(await dritan.post('/api/orders', { table_id: tB[0].id }), 201);
  ok(await dritan.post(`/api/orders/${o.id}/items`, { product_id: pB.Kafe.id, quantity: 3 }));
  assert.equal((await ana.get(`/api/orders/${o.id}`)).status, 404, 'porosia e B nuk lexohet nga A');
  assert.equal((await ana.post(`/api/orders/${o.id}/items`, { product_id: pA.Kafe.id })).status, 404);
  ok(await dritan.post(`/api/orders/${o.id}/pay`, { method_id: ok(await dritan.get('/api/payment-methods'))[0].id, idempotency_key: key() }));
  const empA = ok(await ownA.get('/api/employees')).map(e => e.username).sort();
  assert.deepEqual(empA, ['ana', 'beni', 'pronar.a']);
  const dritanId = ok(await ownB.get('/api/employees')).find(e => e.username === 'dritan').id;
  assert.equal((await ownA.patch(`/api/employees/${dritanId}`, { full_name: 'Hack' })).status, 404, 'pronari A nuk prek stafin e B');
  assert.equal(ok(await ownA.get('/api/reports/summary?range=today')).kpi.revenue, 0, 'xhiroja e B nuk del te A');
  assert.equal(ok(await ownB.get('/api/reports/summary?range=today')).kpi.revenue, 270);
  // edhe në databazë, pa kontekst nuk shihet asgjë
  assert.equal((await q('SELECT count(*)::int n FROM orders')).rows[0].n, 0);
  assert.equal((await withBusiness(C.b.id, () => q('SELECT count(*)::int n FROM orders'))).rows[0].n, 1);
  assert.equal((await withBusiness(C.a.id, () => q('SELECT count(*)::int n FROM orders'))).rows[0].n, 0);
  await assert.rejects(withBusiness(C.a.id, () => q(`INSERT INTO categories(name, business_id) VALUES ('Hack', $1)`, [C.b.id])), /row-level security/);
});

test('Pronari: xhiro ditore dhe mujore për çdo kamarier, faturat, porositë, lëvizjet', async () => {
  const cash = ok(await ana.get('/api/payment-methods'))[0].id;
  const sell = async (cl, table, items) => {
    const o = ok(await cl.post('/api/orders', { table_id: table.id }), 201);
    for (const [p, qn] of items) ok(await cl.post(`/api/orders/${o.id}/items`, { product_id: C.pA[p].id, quantity: qn }));
    return ok(await cl.post(`/api/orders/${o.id}/pay`, { method_id: cash, idempotency_key: key() }));
  };
  await sell(ana, C.tA[0], [['Kafe', 2], ['Heineken', 1]]);   // 390
  await sell(ana, C.tA[1], [['Kapuçino', 1]]);                // 150
  await sell(beni, C.tA[2], [['Raki', 3]]);                   // 300
  const open = ok(await beni.post('/api/orders', { table_id: C.tA[3].id }), 201);
  ok(await beni.post(`/api/orders/${open.id}/items`, { product_id: C.pA.Kafe.id }));

  const day = ok(await ownA.get('/api/reports/staff?range=today'));
  const A = day.staff.find(s => s.username === 'ana'), B = day.staff.find(s => s.username === 'beni');
  assert.equal(A.revenue, 540); assert.equal(A.orders, 2); assert.equal(A.invoices, 2); assert.equal(A.items, 4); assert.equal(A.cash_collected, 540);
  assert.equal(B.revenue, 300); assert.equal(B.open_now, 1); assert.equal(B.open_total, 70);
  assert.equal(day.total, 840);
  assert.equal(day.staff.some(s => s.username === 'dritan'), false);
  const month = ok(await ownA.get(`/api/reports/staff?month=${new Date().toISOString().slice(0, 7)}`));
  assert.equal(month.staff.find(s => s.username === 'ana').revenue, 540);

  const anaId = A.id;
  const d = ok(await ownA.get(`/api/reports/staff/${anaId}?range=month`));
  assert.equal(d.invoices.length, 2); assert.match(d.invoices[0].inv_num, /^\d+\/\d{4}$/);
  assert.equal(d.orders.length, 2); assert.match(d.orders[0].items, /Kapuçino/);
  assert.ok(d.activity.some(a => a.action === 'payment.create') && d.activity.some(a => a.action === 'order.item_add'));
  assert.equal(d.days.reduce((a, x) => a + x.revenue, 0), 540);
  assert.equal((await ana.get('/api/reports/staff?range=today')).status, 403, 'kamarieri nuk sheh raportet e të tjerëve');
  const dritanId = ok(await ownB.get('/api/employees')).find(e => e.username === 'dritan').id;
  assert.equal((await ownA.get(`/api/reports/staff/${dritanId}`)).status, 400);
});

test('Produktet dhe artikujt e inventarit hiqen (historia mbetet)', async () => {
  const cats = ok(await ownA.get('/api/categories'));
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const withImg = ok(await ownA.post('/api/products', { name: 'Me foto', price: 100, category_id: cats[0].id, image: png }), 201);
  const listed = ok(await ana.get('/api/products')).find(p => p.id === withImg.id);
  assert.match(listed.image, /^\/api\/products\/\d+\/image\?v=[0-9a-f]{12}$/, 'lista dërgon vetëm adresën e fotos, jo foton');
  const imgRes = await fetch(base + listed.image, { headers: { Cookie: ana.cookie } });
  assert.equal(imgRes.status, 200); assert.equal(imgRes.headers.get('content-type'), 'image/png');
  ok(await ownA.patch(`/api/products/${withImg.id}`, { price: 120 }));
  assert.ok(ok(await ana.get('/api/products')).find(p => p.id === withImg.id).image, 'ndryshimi i çmimit nuk e fshin foton');
  const use = ok(await sa.get('/api/businesses/usage')); assert.ok(use.db_mb > 0);
  const np = ok(await ownA.post('/api/products', { name: 'Smoothie', price: 300, category_id: cats[0].id }), 201);
  assert.equal(ok(await ownA.del(`/api/products/${np.id}`)).archived, false, 'pa shitje → fshihet plotësisht');
  assert.equal((await ownA.del(`/api/products/${C.pA.Kafe.id}`)).status, 409, 'në tavolinë të hapur nuk hiqet');
  assert.equal(ok(await ownA.del(`/api/products/${C.pA.Raki.id}`)).archived, true, 'ka shitje → arkivohet');
  assert.equal(ok(await ownA.get('/api/products?all=1')).some(p => p.name === 'Raki'), false, 'zhduket nga menuja');
  assert.equal(ok(await ownA.get('/api/reports/staff?range=today')).staff.find(s => s.username === 'ana').revenue, 540, 'historia e shitjeve mbetet');
  ok(await ownA.post('/api/products', { name: 'Raki', price: 120, category_id: C.pA.Raki.category_id }), 201);
  const inv = ok(await ownA.get('/api/inventory')).items;
  const heineken = inv.find(i => i.name === 'Heineken');
  assert.equal((await ownA.del(`/api/inventory/${heineken.id}`)).status, 409, 'përdoret në recetë');
  ok(await ownA.del(`/api/products/${C.pA.Heineken.id}`));
  assert.equal(ok(await ownA.del(`/api/inventory/${heineken.id}`)).archived, true);
  assert.equal(ok(await ownA.get('/api/inventory')).items.some(i => i.name === 'Heineken'), false);
  assert.equal((await ana.del(`/api/products/${C.pA['Çaj'].id}`)).status, 403);
  // kamarieri e sheh inventarin, por nuk shton, nuk heq, nuk lëviz stok
  const seen = ok(await ana.get('/api/inventory')).items;
  assert.ok(seen.length > 0, 'kamarieri e sheh inventarin');
  ok(await ana.get('/api/inventory/movements'));
  assert.equal((await ana.del(`/api/inventory/${seen[0].id}`)).status, 403);
  assert.equal((await ana.post('/api/inventory', { name: 'Gota', unit: 'cope' })).status, 403);
  assert.equal((await ana.post(`/api/inventory/${seen[0].id}/movements`, { type: 'entry', quantity: 5 })).status, 403);
  assert.equal((await ana.patch(`/api/inventory/${seen[0].id}`, { min_qty: 1 })).status, 403);
  // menaxheri gjithashtu vetëm e shikon; pronari vendos dhe heq
  ok(await ownA.post('/api/employees', { username: 'menaxh', password: 'Menaxher-1', full_name: 'Menaxheri', role_id: C.roles.manager }), 201);
  const mg = new Client(); await mg.login('menaxh', 'Menaxher-1', 'Menaxher-2');
  ok(await mg.get('/api/inventory'));
  assert.equal((await mg.post(`/api/inventory/${seen[0].id}/movements`, { type: 'entry', quantity: 5 })).status, 403);
  assert.equal((await mg.del(`/api/inventory/${seen[0].id}`)).status, 403);
  ok(await ownA.post(`/api/inventory/${seen[0].id}/movements`, { type: 'entry', quantity: 5 }));
  const added = ok(await ownA.post('/api/inventory', { name: 'Gota letre', unit: 'cope' }), 201);
  ok(await ownA.del(`/api/inventory/${added.id}`));
});

test('Terminal i përbashkët: hyrje vetëm me kodin 4-shifror', async () => {
  const k = new Client();
  const me = ok(await k.post('/api/auth/pin-code', { pin: '5938', lokal: C.a.slug }));
  assert.equal(me.user.username, 'beni'); assert.equal(me.user.login_method, 'pin'); assert.equal(me.user.must_change_password, false);
  ok(await k.get('/api/tables'));
  // i njëjti kod në lokalin tjetër hap llogarinë e atij lokali, jo këtë
  assert.equal(ok(await new Client().post('/api/auth/pin-code', { pin: '4827', lokal: C.b.slug })).user.username, 'dritan');
  // kamarier i ri që s'ka ndryshuar kurrë fjalëkalimin hyn direkt me kod
  ok(await ownA.post('/api/employees', { username: 'eri', full_name: 'Eri', role_id: C.roles.waiter, pin: '6204' }), 201); // pa fjalëkalim
  assert.equal((await ownA.post('/api/employees', { username: 'pa.asgje', full_name: 'Pa Asgjë', role_id: C.roles.waiter })).status, 400, 'duhet kod ose fjalëkalim');
  const e = new Client(); ok(await e.post('/api/auth/pin-code', { pin: '6204', lokal: C.a.slug })); ok(await e.get('/api/tables'));
  // pronari i ndryshon kodin kamarierit
  const beniId = ok(await ownA.get('/api/employees')).find(x => x.username === 'beni').id;
  ok(await ownA.patch(`/api/employees/${beniId}`, { pin: '7315' }));
  assert.equal((await new Client().post('/api/auth/pin-code', { pin: '7315', lokal: C.a.slug })).status, 200);
  const bad = new Client();
  for (let i = 0; i < 10; i++) assert.equal((await bad.post('/api/auth/pin-code', { pin: '9090', lokal: C.a.slug })).status, 401);
  assert.equal((await bad.post('/api/auth/pin-code', { pin: '5938', lokal: C.a.slug })).status, 429, 'pas 10 gabimeve bllokohet një minutë');
});

test('Superadmini: lista me xhiro, hyrja në lokal, pezullimi', async () => {
  const cur = ok(await ownA.get('/api/settings'));
  ok(await ownA.put('/api/settings', { business: { ...cur.business, name: 'Bar Kafe Lunder 2' } }));
  const { sectors } = ok(await ownA.get('/api/sectors'));
  ok(await ownA.post('/api/tables', { sector_id: sectors[0].id, count: 2, capacity: 6 }), 201);
  assert.equal(ok(await ownA.get('/api/tables')).tables.length, 26, 'pronari shton tavolina vetë');
  const list = ok(await sa.get('/api/businesses'));
  assert.equal(list.find(b => b.id === C.a.id).name, 'Bar Kafe Lunder 2', 'emri i ri del edhe te superadmini');
  const A = list.find(b => b.id === C.a.id), B = list.find(b => b.id === C.b.id);
  assert.equal(A.today, 840); assert.equal(B.today, 270); assert.equal(A.owner_username, 'pronar.a'); assert.equal(A.open_orders, 1);
  assert.equal((await ownA.get('/api/businesses')).status, 403, 'pronari nuk sheh lokalet e tjera');
  ok(await sa.post(`/api/businesses/${C.b.id}/enter`));
  assert.equal(ok(await sa.get('/api/reports/summary?range=today')).kpi.revenue, 270);
  ok(await sa.post('/api/businesses/leave'));
  ok(await sa.patch(`/api/businesses/${C.b.id}`, { active: false }));
  assert.equal((await dritan.get('/api/tables')).status, 401, 'stafi i lokalit të pezulluar del menjëherë');
  assert.equal((await new Client().post('/api/auth/login', { username: 'dritan', password: 'Kamarier-2' })).status, 403);
  assert.equal(ok(await ana.get('/api/tables')).tables.length, 26, 'lokali tjetër vazhdon normalisht');
  ok(await sa.patch(`/api/businesses/${C.b.id}`, { active: true }));
  ok(await sa.post(`/api/businesses/${C.a.id}/owner-password`, { password: 'Rivendos-123' }));
  assert.equal((await ownA.get('/api/tables')).status, 401);
  const pu = ok(await new Client().get(`/api/auth/pin-users?lokal=${C.a.slug}`));
  assert.deepEqual(pu.users.map(u => u.name).sort(), ['Ana', 'Beni', 'Eri']);
  const audit = await withAll(() => q(`SELECT count(*)::int n FROM audit_logs WHERE action LIKE 'business.%'`));
  assert.ok(audit.rows[0].n >= 5);
});

