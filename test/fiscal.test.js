'use strict';
// Fiskalizimi kundër një simulatori të CIS: verifikon nënshkrimin XML, NSLF-në, NIVF-në,
// radhën offline (dërgim i mëvonshëm), faturat korrigjuese, deklarimin e arkës dhe hyrjen me PIN.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://pos:pos@localhost:5432/pos_test';
process.env.APP_SECRET = 'test-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const forge = require('node-forge');
const { SignedXml } = require('xml-crypto');
const { pool, migrate, withAll, q } = require('../src/db');
const asAll = (t, p) => withAll(() => q(t, p));
const { seed } = require('../src/seed');
const { createApp } = require('../src/server');

// ---------- Certifikatë testi (vetë-nënshkruar) ----------
function makeP12(password) {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey; cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 864e5); cert.validity.notAfter = new Date(Date.now() + 365 * 864e5);
  const attrs = [{ name: 'commonName', value: 'L12345678A TEST' }, { name: 'countryName', value: 'AL' }];
  cert.setSubject(attrs); cert.setIssuer(attrs); cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' });
  return { b64: forge.util.encode64(forge.asn1.toDer(p12).getBytes()), certPem: forge.pki.certificateToPem(cert) };
}
const CERT = makeP12('sekret-123');

// ---------- Simulatori i CIS ----------
const cis = { mode: 'ok', requests: [] };
const cisServer = http.createServer((req, res) => {
  let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
    if (cis.mode === 'offline') return req.socket.destroy();
    const action = String(req.headers.soapaction || '').replace(/"/g, '').split('/').pop();
    const inner = body.match(/<(RegisterInvoiceRequest|RegisterCashDepositRequest)[\s\S]*<\/\1>/)[0];
    const sigXml = inner.match(/<Signature[\s\S]*<\/Signature>/)[0];
    const sv = new SignedXml({ publicCert: CERT.certPem }); sv.loadSignature(sigXml);
    let valid = false; try { valid = sv.checkSignature(inner); } catch { valid = false; }
    cis.requests.push({ action, body, inner, valid });
    res.setHeader('Content-Type', 'text/xml');
    if (cis.mode === 'fault') return res.end(`<?xml version="1.0"?><env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body><env:Fault><faultcode>env:Server</faultcode><faultstring>Kodi i operatorit nuk është i regjistruar</faultstring><detail><code>61</code></detail></env:Fault></env:Body></env:Envelope>`);
    if (!valid) { res.statusCode = 500; return res.end('<faultstring>Nënshkrim i pavlefshëm</faultstring>'); }
    const ans = action === 'RegisterInvoice' ? `<FIC>${crypto.randomUUID()}</FIC>` : `<FCDC>${crypto.randomUUID()}</FCDC>`;
    res.end(`<?xml version="1.0"?><env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body><ns2:${action}Response xmlns:ns2="https://eFiskalizimi.tatime.gov.al/FiscalizationService/schema">${ans}</ns2:${action}Response></env:Body></env:Envelope>`);
  });
});

let server, base;
class Client {
  constructor() { this.cookie = ''; }
  async req(method, path, body) {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'pos', Cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  }
  get(p) { return this.req('GET', p); } post(p, b) { return this.req('POST', p, b || {}); } patch(p, b) { return this.req('PATCH', p, b); } put(p, b) { return this.req('PUT', p, b); }
}
const ok = (r, code = 200) => { assert.equal(r.status, code, `Prisja ${code}, mora ${r.status}: ${JSON.stringify(r.data)}`); return r.data; };
const key = () => crypto.randomUUID();
const admin = new Client(), mgr = new Client(), ana = new Client(), kiosk = new Client();
const C = {};
const attr = (xml, tag, a) => (xml.match(new RegExp(`<${tag}\\b[^>]*\\s${a}="([^"]*)"`)) || [])[1];

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(); await seed();
  await new Promise(r => cisServer.listen(0, r));
  server = createApp().listen(0); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  C.cisUrl = `http://127.0.0.1:${cisServer.address().port}/FiscalizationService-v3`;
});
test.after(async () => { server.close(); cisServer.close(); await pool.end(); });

test('Konfigurimi: certifikata, kodet, aktivizimi', async () => {
  await admin.post('/api/auth/login', { username: 'admin', password: 'admin1234' });
  ok(await admin.post('/api/auth/change-password', { current: 'admin1234', next: 'Admin-Sigurt-1' }));
  const { roles } = ok(await admin.get('/api/roles')); C.roles = Object.fromEntries(roles.map(r => [r.code, r.id]));
  C.biz = ok(await admin.post('/api/businesses', { name: 'ESDP', owner: { username: 'mira', password: 'Mira-12345', full_name: 'Mira' } }), 201);
  await mgr.post('/api/auth/login', { username: 'mira', password: 'Mira-12345' });
  ok(await mgr.post('/api/auth/change-password', { current: 'Mira-12345', next: 'Mira-Sigurt-1' }));

  assert.equal((await mgr.put('/api/fiscal/config', { enabled: true, environment: 'test', bu_code: 'gm278xs280', tcr_code: 'nr041pe446', soft_code: 'sw123ab456', town: 'Tiranë' })).status, 400, 'pa NIPT/certifikatë nuk aktivizohet');
  const s = ok(await mgr.get('/api/settings'));
  ok(await mgr.put('/api/settings', { business: { ...s.business, name: 'ESDP sh.p.k.', nipt: 'L52101183A', address: 'Rr Bernoca' } }));
  assert.equal((await mgr.post('/api/fiscal/certificate', { p12_base64: CERT.b64, password: 'gabim' })).status, 400);
  const ci = ok(await mgr.post('/api/fiscal/certificate', { p12_base64: CERT.b64, password: 'sekret-123' }));
  assert.match(ci.subject, /L12345678A/);
  assert.equal((await mgr.put('/api/fiscal/config', { enabled: true, environment: 'test', bu_code: 'gm278', tcr_code: 'nr041pe446', soft_code: 'sw123ab456', town: 'Tiranë' })).status, 400, 'format kodi i gabuar');
  ok(await mgr.put('/api/fiscal/config', { enabled: true, environment: 'test', bu_code: 'gm278xs280', tcr_code: 'nr041pe446', soft_code: 'sw123ab456', town: 'Tiranë', endpoint_test: C.cisUrl, timeout_ms: 3000 }));
  const st = ok(await mgr.get('/api/fiscal/status'));
  assert.equal(st.config.enabled, true); assert.ok(st.cert.valid_to);
  const plain = ok(await mgr.get('/api/settings'));
  assert.equal(plain.fiscal_cert, undefined, 'certifikata nuk del kurrë nga API');
});

test('Arka hapet → deklarim INITIAL te CIS', async () => {
  const r = ok(await mgr.post('/api/register/open', { opening_cash: 3000 }), 201);
  assert.equal(r.fiscal_deposit.status, 'registered');
  const dep = cis.requests.find(x => x.action === 'RegisterCashDeposit');
  assert.ok(dep.valid, 'nënshkrimi i vlefshëm');
  assert.equal(attr(dep.inner, 'CashDeposit', 'Operation'), 'INITIAL');
  assert.equal(attr(dep.inner, 'CashDeposit', 'CashAmt'), '3000.00');
  assert.equal(attr(dep.inner, 'CashDeposit', 'IssuerNUIS'), 'L52101183A');
});

test('Pagesa pa kod operatori bllokohet para se të merren paratë', async () => {
  ok(await mgr.post('/api/employees', { username: 'ana', password: 'Ana-123456', full_name: 'Ana', role_id: C.roles.waiter, pin: '4321' }), 201);
  await ana.post('/api/auth/login', { username: 'ana', password: 'Ana-123456' });
  ok(await ana.post('/api/auth/change-password', { current: 'Ana-123456', next: 'Ana-Sigurt-1' }));
  const { tables } = ok(await ana.get('/api/tables')); C.tables = tables;
  C.p = Object.fromEntries(ok(await ana.get('/api/products')).map(p => [p.name, p]));
  C.methods = Object.fromEntries(ok(await ana.get('/api/payment-methods')).map(m => [m.code, m.id]));
  const o = ok(await ana.post('/api/orders', { table_id: tables[0].id }), 201); C.o1 = o.id;
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: C.p.Kakao.id }));
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: C.p.Heineken.id, quantity: 2 }));
  const r = await ana.post(`/api/orders/${o.id}/pay`, { method_id: C.methods.cash, tendered: 1000, idempotency_key: key() });
  assert.equal(r.status, 409); assert.match(r.data.error, /Kodi i operatorit/);
  const d = ok(await mgr.get(`/api/orders/${o.id}`)); assert.equal(d.payments.length, 0, 'asnjë pagesë nuk u regjistrua');
  const emps = ok(await mgr.get('/api/employees'));
  ok(await mgr.patch(`/api/employees/${emps.find(e => e.username === 'ana').id}`, { operator_code: 'yv791xd353' }));
  ok(await mgr.patch(`/api/employees/${emps.find(e => e.username === 'mira').id}`, { operator_code: 'aa111bb222' }));
});

test('Faturë tatimore: NSLF e saktë, XML i nënshkruar, NIVF nga CIS, QR', async () => {
  const before = cis.requests.length;
  const d = ok(await ana.post(`/api/orders/${C.o1}/pay`, { method_id: C.methods.cash, tendered: 1000, idempotency_key: key() }));
  assert.equal(d.status, 'paid'); assert.equal(d.invoices.length, 1);
  const inv = d.invoices[0];
  assert.equal(inv.status, 'fiscalized'); assert.match(inv.fic, /^[0-9a-f-]{36}$/); assert.match(inv.iic, /^[0-9A-F]{32}$/);
  assert.match(inv.inv_num, /^1\/\d{4}\/nr041pe446$/);
  const req = cis.requests[before]; assert.equal(req.action, 'RegisterInvoice'); assert.ok(req.valid, 'nënshkrimi XML verifikohet');
  // rillogarit NSLF-në me çelësin publik: nënshkrimi verifikohet mbi vargun zyrtar
  const sigHex = attr(req.inner, 'Invoice', 'IICSignature'), issue = attr(req.inner, 'Invoice', 'IssueDateTime');
  assert.match(issue, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  const input = ['L52101183A', issue, '1', 'gm278xs280', 'nr041pe446', 'sw123ab456', '650.00'].join('|');
  assert.ok(crypto.createVerify('RSA-SHA256').update(input).verify(CERT.certPem, Buffer.from(sigHex, 'hex')), 'IICSignature përputhet');
  assert.equal(crypto.createHash('md5').update(Buffer.from(sigHex, 'hex')).digest('hex').toUpperCase(), inv.iic, 'IIC = MD5(nënshkrimit)');
  assert.equal(attr(req.inner, 'Invoice', 'TotPrice'), '650.00'); assert.equal(attr(req.inner, 'Invoice', 'TotPriceWoVAT'), '541.67'); assert.equal(attr(req.inner, 'Invoice', 'TotVATAmt'), '108.33');
  assert.equal(attr(req.inner, 'Invoice', 'OperatorCode'), 'yv791xd353'); assert.equal(attr(req.inner, 'PayMethod', 'Type'), 'BANKNOTE');
  assert.equal(attr(req.inner, 'SameTax', 'VATRate'), '20.00'); assert.equal(attr(req.inner, 'Header', 'IsSubseqDeliv'), undefined);
  const rc = ok(await ana.get(`/api/fiscal/invoices/${inv.id}/receipt`));
  assert.match(rc.verify_url, /invoice-check\/#\/verify\?iic=[0-9A-F]{32}&tin=L52101183A&crtd=.+&ord=1&bu=gm278xs280&cr=nr041pe446&sw=sw123ab456&prc=650\.00$/);
  assert.match(rc.qr_svg, /^<svg/); assert.equal(rc.items[0].letter, 'B'); assert.equal(rc.total, 650);
});

test('Pa internet: fatura printohet me NSLF, del në radhë dhe dërgohet më vonë (IsSubseqDeliv)', async () => {
  const o = ok(await ana.post('/api/orders', { table_id: C.tables[1].id }), 201);
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: C.p.Kafe.id, quantity: 2 }));
  cis.mode = 'offline';
  const d = ok(await ana.post(`/api/orders/${o.id}/pay`, { method_id: C.methods.card, idempotency_key: key() }));
  assert.equal(d.status, 'paid', 'shitja nuk ndalet');
  const inv = d.invoices[0]; assert.equal(inv.status, 'pending'); assert.ok(inv.iic); assert.equal(inv.fic, null);
  const rc = ok(await ana.get(`/api/fiscal/invoices/${inv.id}/receipt`)); assert.ok(rc.qr_svg, 'QR edhe pa NIVF');
  cis.mode = 'ok';
  const before = cis.requests.length;
  const r = ok(await mgr.post(`/api/fiscal/invoices/${inv.id}/retry`));
  assert.equal(r.status, 'fiscalized');
  const req = cis.requests[before];
  assert.equal(attr(req.inner, 'Header', 'IsSubseqDeliv'), 'true'); assert.equal(attr(req.inner, 'Header', 'SubseqDelivType'), 'NOINTERNET');
  assert.equal(attr(req.inner, 'Invoice', 'IIC'), inv.iic, 'NSLF mbetet e njëjtë'); assert.equal(attr(req.inner, 'PayMethod', 'Type'), 'CARD');
});

test('Ndarje fature sipas artikujve → një faturë tatimore për çdo klient', async () => {
  const o = ok(await ana.post('/api/orders', { table_id: C.tables[2].id }), 201);
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: C.p.Kapuçino.id, quantity: 2 }));
  let d = ok(await ana.post(`/api/orders/${o.id}/send`));
  const it = d.items[0];
  d = ok(await ana.post(`/api/orders/${o.id}/pay`, { method_id: C.methods.cash, items: [{ order_item_id: it.id, quantity: 1 }], idempotency_key: key() }));
  assert.equal(d.invoices.length, 1); assert.equal(d.invoices[0].total, 150);
  d = ok(await ana.post(`/api/orders/${o.id}/pay`, { method_id: C.methods.card, idempotency_key: key() }));
  assert.equal(d.invoices.length, 2); assert.equal(d.invoices[1].total, 150);
  assert.ok(d.invoices.every(i => i.status === 'fiscalized'));
  const nums = d.invoices.map(i => Number(i.inv_num.split('/')[0]));
  assert.equal(nums[1], nums[0] + 1, 'numërim pa boshllëqe');
});

test('Gabim nga CIS ruhet dhe ridërgohet pasi rregullohet', async () => {
  const o = ok(await ana.post('/api/orders', { table_id: C.tables[3].id }), 201);
  ok(await ana.post(`/api/orders/${o.id}/items`, { product_id: C.p.Raki.id }));
  cis.mode = 'fault';
  const d = ok(await ana.post(`/api/orders/${o.id}/pay`, { method_id: C.methods.cash, idempotency_key: key() }));
  assert.equal(d.invoices[0].status, 'error');
  const list = ok(await mgr.get('/api/fiscal/invoices?status=error'));
  assert.match(list[0].last_error, /\[61\].*operatorit/);
  cis.mode = 'ok';
  assert.equal(ok(await mgr.post(`/api/fiscal/invoices/${d.invoices[0].id}/retry`)).status, 'fiscalized');
});

test('Rimbursim → faturë korrigjuese negative me referencë te origjinalja', async () => {
  const d = ok(await mgr.get(`/api/orders/${C.o1}`));
  const before = cis.requests.length;
  const r = ok(await mgr.post(`/api/payments/${d.payments[0].id}/refund`, { reason: 'Klienti ktheu porosinë', restock: true }));
  assert.ok(r.corrective_invoice_id);
  const corr = r.invoices.find(i => i.kind === 'corrective');
  assert.equal(corr.status, 'fiscalized'); assert.equal(corr.total, -650);
  const req = cis.requests[before];
  assert.equal(attr(req.inner, 'CorrectiveInv', 'IICRef'), d.invoices[0].iic); assert.equal(attr(req.inner, 'CorrectiveInv', 'Type'), 'CORRECTIVE');
  assert.equal(attr(req.inner, 'Invoice', 'TotPrice'), '-650.00');
});

test('Fatura e lëshuar nuk ndryshohet as nga databaza', async () => {
  await assert.rejects(asAll('UPDATE fiscal_invoices SET total=1 WHERE id=1'), /nuk ndryshohen/);
  await assert.rejects(asAll('DELETE FROM fiscal_invoices WHERE id=1'), /nuk fshihen/);
});

test('Hyrja me PIN në terminalin me prekje', async () => {
  assert.equal(ok(await kiosk.get('/api/auth/pin-users')).enabled, false, 'pa lokal nuk shfaqet asnjë emër');
  const pu = ok(await kiosk.get(`/api/auth/pin-users?lokal=${C.biz.slug}`));
  assert.equal(pu.enabled, true);
  const a = pu.users.find(u => u.name === 'Ana'); assert.ok(a); assert.equal(pu.users.some(u => u.name === 'Administratori'), false, 'superadmini nuk del');
  assert.equal((await kiosk.post('/api/auth/pin-login', { user_id: a.id, pin: '0000', lokal: C.biz.slug })).status, 401);
  const me = ok(await kiosk.post('/api/auth/pin-login', { user_id: a.id, pin: '4321', lokal: C.biz.slug }));
  assert.equal(me.user.username, 'ana');
  ok(await kiosk.get('/api/tables'));
  ok(await mgr.put('/api/settings', { pin_login: false }));
  assert.equal((await new Client().post('/api/auth/pin-login', { user_id: a.id, pin: '4321', lokal: C.biz.slug })).status, 403);
});
