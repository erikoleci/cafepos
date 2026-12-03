'use strict';
// Lëshimi i faturave tatimore, dërgimi te CIS, radha offline (48 orë) dhe deklarimi i arkës.
const QRCode = require('qrcode');
const { q, withAll, withBusiness, currentBid } = require('../db');
const { settings, conflict, money, emit } = require('../core');
const cis = require('./cis');
const { decrypt, parseP12 } = require('./cert');

// certifikata e secilit lokal, në memorie sipas lokalit
const certCache = new Map();
async function loadCert() {
  const { rows: [r] } = await q(`SELECT value, updated_at FROM settings WHERE key='fiscal_cert'`);
  if (!r) return null;
  const bid = currentBid(), k = String(r.updated_at), c = certCache.get(bid);
  if (c && c.key === k) return c.cert;
  const v = r.value;
  const cert = parseP12(decrypt(v.p12), decrypt(v.password).toString('utf8'));
  certCache.set(bid, { key: k, cert });
  return cert;
}
const clearCertCache = () => { certCache.delete(currentBid()); };

const VAT_LETTER = { 0: 'A', 20: 'B', 6: 'C', 10: 'D' };
const vatLetter = r => VAT_LETTER[Number(r)] || 'E';
const NIPT_RE = /^[A-Z]\d{8}[A-Z]$/;

/** Kontrollon që gjithçka është gati për fiskalizim, para se të merren paratë. */
async function assertReady(user) {
  const s = await settings(); const f = s.fiscal || {};
  if (!f.enabled) return { enabled: false };
  const miss = [];
  if (!NIPT_RE.test(String(s.business?.nipt || '').toUpperCase())) miss.push('NIPT i biznesit');
  if (!f.bu_code) miss.push('Kodi i njësisë së biznesit');
  if (!f.tcr_code) miss.push('Kodi i arkës (TCR)');
  if (!f.soft_code) miss.push('Kodi i softuerit');
  let cert = null;
  try { cert = await loadCert(); } catch (e) { miss.push('certifikata (' + e.message + ')'); }
  if (!cert && !miss.some(m => m.startsWith('certifikata'))) miss.push('certifikata elektronike (.p12)');
  if (cert && new Date(cert.validTo) < new Date()) miss.push('certifikatë e vlefshme (ka skaduar)');
  const { rows: [u] } = await q('SELECT operator_code FROM users WHERE id=$1', [user.id]);
  if (!u.operator_code) miss.push(`Kodi i operatorit për ${user.full_name || user.username}`);
  if (miss.length) throw conflict(`Fiskalizimi është aktiv, por mungon: ${miss.join(', ')}. Plotësojeni te Cilësimet → Fiskalizimi.`);
  return { enabled: true, cert, operatorCode: u.operator_code };
}

const payType = m => (m.is_cash ? 'BANKNOTE' : m.code === 'card' ? 'CARD' : 'OTHER');

/** Llogarit rreshtat me TVSH të përfshirë në çmim (ose të shtuar). */
function buildLines(lines, tax) {
  const inVat = !!tax?.enabled, rate = inVat ? Number(tax.rate) : 0, included = tax?.included !== false;
  const items = lines.map((l, idx) => {
    const qty = Number(l.qty);
    let pa, pb, upa, upb;
    if (!inVat) { upa = upb = l.price; pa = pb = money(l.price * qty); }
    else if (included) { upa = l.price; upb = money(l.price / (1 + rate / 100)); pa = money(l.price * qty); pb = money(pa / (1 + rate / 100)); }
    else { upb = l.price; upa = money(l.price * (1 + rate / 100)); pb = money(l.price * qty); pa = money(pb * (1 + rate / 100)); }
    return { name: l.name.slice(0, 50), code: String(l.code || idx + 1), unit: l.unit || 'copë', qty, upa, upb, pa, pb, vr: rate, va: money(pa - pb) };
  });
  const groups = {};
  for (const i of items) { const g = groups[i.vr] || (groups[i.vr] = { rate: i.vr, count: 0, base: 0, vat: 0 }); g.count++; g.base = money(g.base + i.pb); g.vat = money(g.vat + i.va); }
  return { items, same: Object.values(groups), inVat,
    total: money(items.reduce((a, i) => a + i.pa, 0)), base: money(items.reduce((a, i) => a + i.pb, 0)), vat: money(items.reduce((a, i) => a + i.va, 0)) };
}

/**
 * Lëshon një faturë brenda transaksionit të pagesës. Gjeneron numrin pa boshllëqe dhe NSLF-në.
 * Dërgimi te CIS bëhet pas COMMIT me sendInvoice().
 */
async function issueInvoice(c, user, { orderId, lines, payMethods, paymentIds = [], kind = 'sale', correctiveOf = null, ready }) {
  const s = await settings(); const f = s.fiscal || {};
  const fiscal = !!(ready && ready.enabled);
  const tz = s.timezone || 'Europe/Tirane';
  const issue = cis.isoLocal(new Date(), tz);
  const year = Number(issue.slice(0, 4));
  const tcr = fiscal ? f.tcr_code : 'POS';
  const { rows: [{ last }] } = await c.query(`INSERT INTO fiscal_counters(tcr_code,year,last) VALUES ($1,$2,1)
      ON CONFLICT (business_id,tcr_code,year) DO UPDATE SET last=fiscal_counters.last+1 RETURNING last`, [tcr, year]);
  const invNum = fiscal ? `${last}/${year}/${tcr}` : `${last}/${year}`;
  const b = buildLines(lines, s.tax);
  const nipt = String(s.business?.nipt || '').toUpperCase();
  const seller = { nipt, name: s.business?.name || '', address: s.business?.address || '', town: f.town || '' };
  let iic = null, iicSig = null;
  if (fiscal) ({ iic, iicSignature: iicSig } = cis.computeIIC(ready.cert.keyPem, { nipt, issueDateTime: issue, invOrdNum: last, buCode: f.bu_code, tcrCode: tcr, softCode: f.soft_code, totPrice: b.total }));
  const { rows: [inv] } = await c.query(`INSERT INTO fiscal_invoices(order_id,kind,fiscal,environment,inv_ord_num,inv_num,tcr_code,bu_code,operator_code,soft_code,issuer_nipt,
      issue_datetime,type_of_inv,total,total_wo_vat,vat_amount,is_issuer_in_vat,pay_methods,items,same_taxes,seller,iic,iic_signature,corrective_ref,status,operator_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'CASH',$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) RETURNING id`,
  [orderId, kind, fiscal, fiscal ? f.environment : null, last, invNum, tcr, fiscal ? f.bu_code : null, fiscal ? ready.operatorCode : null, fiscal ? f.soft_code : null, nipt,
    issue, b.total, b.base, b.vat, b.inVat, JSON.stringify(payMethods), JSON.stringify(b.items), JSON.stringify(b.same), JSON.stringify(seller),
    iic, iicSig, correctiveOf, fiscal ? 'pending' : 'nonfiscal', user.id]);
  for (const pid of paymentIds) await c.query('INSERT INTO fiscal_invoice_payments VALUES ($1,$2)', [inv.id, pid]);
  return inv.id;
}

/** Dërgon faturën te CIS. I sigurt për thirrje të njëkohshme (e "merr" rreshtin me UPDATE). */
async function sendInvoice(id) {
  const s = await settings(); const f = s.fiscal || {};
  const { rows: [inv] } = await q(`UPDATE fiscal_invoices SET attempts=attempts+1, sent_at=now()
      WHERE id=$1 AND status='pending' AND (sent_at IS NULL OR sent_at < now() - interval '20 seconds') RETURNING *`, [id]);
  if (!inv) return null;
  try {
    const cert = await loadCert();
    const ref = inv.corrective_ref ? (await q('SELECT iic, issue_datetime FROM fiscal_invoices WHERE id=$1', [inv.corrective_ref])).rows[0] : null;
    const xml = cis.sign(cis.invoiceXml(inv, { subsequent: inv.attempts > 1, correctiveRef: ref, tz: s.timezone }), cert);
    const endpoint = inv.environment === 'prod' ? f.endpoint_prod : f.endpoint_test;
    const r = await cis.send(endpoint, 'RegisterInvoice', xml, f.timeout_ms || 6000);
    if (r.ok) await q(`UPDATE fiscal_invoices SET status='fiscalized', fic=$1, fiscalized_at=now(), last_error=NULL WHERE id=$2`, [r.fic, id]);
    else await q(`UPDATE fiscal_invoices SET status='error', last_error=$1 WHERE id=$2`, [`[${r.code}] ${r.message}`.slice(0, 500), id]);
  } catch (e) {
    // pa internet: mbetet "pending" dhe ridërgohet automatikisht (afati ligjor 48 orë)
    await q('UPDATE fiscal_invoices SET last_error=$1 WHERE id=$2', [String(e.message).slice(0, 500), id]);
  }
  const { rows: [out] } = await q('SELECT id, status, fic, last_error FROM fiscal_invoices WHERE id=$1', [id]);
  emit('fiscal', { id, status: out.status }, 'fiscal.view');
  return out;
}

async function registerCashDeposit(c, user, { registerId, operation, amount }) {
  const s = await settings(); const f = s.fiscal || {};
  if (!f.enabled || !f.tcr_code) return null;
  const { rows: [d] } = await c.query(`INSERT INTO fiscal_cash_deposits(register_id,operation,amount,tcr_code,change_datetime,status,user_id)
      VALUES ($1,$2,$3,$4,$5,'pending',$6) RETURNING id`, [registerId, operation, amount, f.tcr_code, cis.isoLocal(new Date(), s.timezone || 'Europe/Tirane'), user.id]);
  return d.id;
}
async function sendCashDeposit(id) {
  const s = await settings(); const f = s.fiscal || {};
  const { rows: [d] } = await q(`UPDATE fiscal_cash_deposits SET attempts=attempts+1 WHERE id=$1 AND status='pending' RETURNING *`, [id]);
  if (!d) return null;
  try {
    const cert = await loadCert();
    const xml = cis.sign(cis.cashDepositXml(d, { nipt: String(s.business?.nipt || '').toUpperCase(), subsequent: d.attempts > 1, tz: s.timezone }), cert);
    const r = await cis.send(f.environment === 'prod' ? f.endpoint_prod : f.endpoint_test, 'RegisterCashDeposit', xml, f.timeout_ms || 6000);
    if (r.ok) await q(`UPDATE fiscal_cash_deposits SET status='registered', fcdc=$1, last_error=NULL WHERE id=$2`, [r.fcdc || 'OK', id]);
    else await q(`UPDATE fiscal_cash_deposits SET status='error', last_error=$1 WHERE id=$2`, [`[${r.code}] ${r.message}`.slice(0, 500), id]);
  } catch (e) { await q('UPDATE fiscal_cash_deposits SET last_error=$1 WHERE id=$2', [String(e.message).slice(0, 500), id]); }
  emit('fiscal', { deposit: id }, 'fiscal.view');
  return (await q('SELECT * FROM fiscal_cash_deposits WHERE id=$1', [id])).rows[0];
}

/** Ridërgon automatikisht çdo minutë faturat dhe deklarimet e arkës që s’kanë arritur te CIS. */
let timer = null;
function startWorker(intervalMs = 60000) {
  if (timer) return;
  timer = setInterval(async () => {
    try {
      const { rows: d } = await withAll(() => q(`SELECT id, business_id FROM fiscal_cash_deposits WHERE status='pending' ORDER BY id LIMIT 20`));
      for (const r of d) await withBusiness(r.business_id, () => sendCashDeposit(r.id));
      const { rows } = await withAll(() => q(`SELECT id, business_id FROM fiscal_invoices WHERE status='pending' AND (sent_at IS NULL OR sent_at < now() - interval '50 seconds') ORDER BY id LIMIT 50`));
      for (const r of rows) await withBusiness(r.business_id, () => sendInvoice(r.id));
    } catch (e) { console.error('Fiskalizimi (radha):', e.message); }
  }, intervalMs);
  timer.unref();
}

/** Të dhënat e plota për printimin e faturës. */
async function receipt(id) {
  const s = await settings(); const f = s.fiscal || {};
  const { rows: [inv] } = await q(`SELECT fi.*, o.table_label, o.code order_code, coalesce(e.full_name,u.username) operator_name,
      ref.inv_num ref_inv_num, ref.iic ref_iic
      FROM fiscal_invoices fi LEFT JOIN orders o ON o.id=fi.order_id JOIN users u ON u.id=fi.operator_id LEFT JOIN employees e ON e.user_id=u.id
      LEFT JOIN fiscal_invoices ref ON ref.id=fi.corrective_ref WHERE fi.id=$1`, [id]);
  if (!inv) return null;
  let url = null, qr = null;
  if (inv.fiscal && inv.iic) {
    url = cis.verifyUrl(inv.environment === 'prod' ? f.verify_url_prod : f.verify_url_test, inv);
    qr = await QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  }
  const methodNames = { BANKNOTE: 'Para në dorë', CARD: 'Me kartë', OTHER: 'Tjetër' };
  return {
    id: inv.id, kind: inv.kind, fiscal: inv.fiscal, status: inv.status, environment: inv.environment,
    business: { name: s.business?.name, address: s.business?.address, town: f.town, nipt: inv.issuer_nipt, phone: s.business?.phone, footer: s.business?.receipt_footer },
    inv_num: inv.inv_num, issue_datetime: inv.issue_datetime, operator_code: inv.operator_code, operator_name: inv.operator_name, bu_code: inv.bu_code, tcr_code: inv.tcr_code,
    table: inv.table_label, order_code: inv.order_code,
    pay_methods: inv.pay_methods.map(p => ({ ...p, label: methodNames[p.type] || p.type })),
    items: inv.items.map(i => ({ ...i, letter: vatLetter(i.vr) })),
    same_taxes: inv.same_taxes.map(t => ({ ...t, letter: vatLetter(t.rate) })), is_issuer_in_vat: inv.is_issuer_in_vat,
    total: inv.total, total_wo_vat: inv.total_wo_vat, vat_amount: inv.vat_amount, currency: s.currency?.code === 'ALL' ? 'LEK' : s.currency?.code,
    iic: inv.iic, fic: inv.fic, verify_url: url, qr_svg: qr, ref_inv_num: inv.ref_inv_num, ref_iic: inv.ref_iic,
    width: s.receipt?.width || 80,
  };
}

module.exports = { assertReady, issueInvoice, sendInvoice, registerCashDeposit, sendCashDeposit, startWorker, receipt, payType, loadCert, clearCertCache, buildLines };
