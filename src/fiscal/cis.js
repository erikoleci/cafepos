'use strict';
// Ndërtimi, nënshkrimi dhe dërgimi i mesazheve te Sistemi Qendror i Faturave (CIS) i DPT-së.
const crypto = require('crypto');
const { SignedXml } = require('xml-crypto');

const NS = 'https://eFiskalizimi.tatime.gov.al/FiscalizationService/schema';
const DSIG = 'http://www.w3.org/2000/09/xmldsig#';
const ACTION = 'https://eFiskalizimi.tatime.gov.al/FiscalizationService/';

const x = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attrs = o => Object.keys(o).filter(k => o[k] !== undefined && o[k] !== null && o[k] !== '').sort().map(k => `${k}="${x(o[k])}"`).join(' ');
const f2 = n => (Math.round(Number(n) * 100) / 100).toFixed(2);

/** Data/ora me zonën kohore të biznesit: 2026-12-02T22:15:03+01:00 (pa milisekonda, siç e kërkon CIS). */
function isoLocal(date, tz) {
  const d = new Date(date);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map(z => [z.type, z.value]));
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const off = Math.round((local - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  const sign = off >= 0 ? '+' : '-', a = Math.abs(off);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/**
 * NSLF (IIC): nënshkrim RSA-SHA256 i vargut
 * NIPT|DataOra|NrRendor|KodiNjësisë|KodiArkës|KodiSoftuerit|Totali
 * IICSignature = nënshkrimi në hex; IIC = MD5 i nënshkrimit, në hex me shkronja të mëdha.
 */
function computeIIC(keyPem, { nipt, issueDateTime, invOrdNum, buCode, tcrCode, softCode, totPrice }) {
  const input = [nipt, issueDateTime, invOrdNum, buCode, tcrCode, softCode, f2(totPrice)].join('|');
  const sig = crypto.createSign('RSA-SHA256').update(input, 'utf8').sign(keyPem);
  return { input, iicSignature: sig.toString('hex').toUpperCase(), iic: crypto.createHash('md5').update(sig).digest('hex').toUpperCase() };
}

function header({ subsequent, tz = 'Europe/Tirane' } = {}) {
  return `<Header ${attrs({ SendDateTime: isoLocal(new Date(), tz), UUID: crypto.randomUUID(),
    IsSubseqDeliv: subsequent ? 'true' : undefined, SubseqDelivType: subsequent ? 'NOINTERNET' : undefined })}/>`;
}

/** Mesazhi RegisterInvoiceRequest (pa nënshkrim). inv = rreshti nga fiscal_invoices. */
function invoiceXml(inv, { subsequent = false, version = '3', correctiveRef = null, tz } = {}) {
  const vat = inv.is_issuer_in_vat;
  const items = inv.items.map(i => `<I ${attrs({
    N: i.name, C: i.code, U: i.unit, Q: f2(i.qty), UPB: f2(i.upb), UPA: f2(i.upa), R: '0.00', RR: 'true',
    PB: f2(i.pb), VR: vat ? f2(i.vr) : undefined, VA: vat ? f2(i.va) : undefined, PA: f2(i.pa) })}/>`).join('');
  const same = vat && inv.same_taxes.length ? `<SameTaxes>${inv.same_taxes.map(t => `<SameTax ${attrs({ NumOfItems: t.count, PriceBefVAT: f2(t.base), VATRate: f2(t.rate), VATAmt: f2(t.vat) })}/>`).join('')}</SameTaxes>` : '';
  const pay = `<PayMethods>${inv.pay_methods.map(p => `<PayMethod ${attrs({ Type: p.type, Amt: f2(p.amt) })}/>`).join('')}</PayMethods>`;
  const s = inv.seller;
  const corr = correctiveRef ? `<CorrectiveInv ${attrs({ IICRef: correctiveRef.iic, IssueDateTime: correctiveRef.issue_datetime, Type: 'CORRECTIVE' })}/>` : '';
  return `<RegisterInvoiceRequest xmlns="${NS}" xmlns:ns2="${DSIG}" Id="Request" Version="${x(version)}">${header({ subsequent, tz })}`
    + `<Invoice ${attrs({ BusinUnitCode: inv.bu_code, IIC: inv.iic, IICSignature: inv.iic_signature, InvNum: inv.inv_num, InvOrdNum: inv.inv_ord_num,
      IsIssuerInVAT: vat ? 'true' : 'false', IsReverseCharge: 'false', IsSimplifiedInv: 'false', IssueDateTime: inv.issue_datetime,
      OperatorCode: inv.operator_code, SoftCode: inv.soft_code, TCRCode: inv.tcr_code, TotPrice: f2(inv.total), TotPriceWoVAT: f2(inv.total_wo_vat),
      TotVATAmt: vat ? f2(inv.vat_amount) : undefined, TypeOfInv: inv.type_of_inv })}>`
    + corr + pay
    + `<Seller ${attrs({ IDType: 'NUIS', IDNum: s.nipt, Name: s.name, Address: s.address, Town: s.town, Country: 'ALB' })}/>`
    + `<Items>${items}</Items>${same}</Invoice></RegisterInvoiceRequest>`;
}

function cashDepositXml(d, { nipt, subsequent = false, version = '3', tz }) {
  return `<RegisterCashDepositRequest xmlns="${NS}" xmlns:ns2="${DSIG}" Id="Request" Version="${x(version)}">${header({ subsequent, tz })}`
    + `<CashDeposit ${attrs({ CashAmt: f2(d.amount), ChangeDateTime: d.change_datetime, IssuerNUIS: nipt, Operation: d.operation, TCRCode: d.tcr_code })}/>`
    + `</RegisterCashDepositRequest>`;
}

/** Nënshkrim XMLDSig i mbështjellë: RSA-SHA256, exc-c14n, Reference="#Request", certifikata në KeyInfo. */
function sign(xml, cert) {
  const sig = new SignedXml({ privateKey: cert.keyPem, publicCert: cert.certPem,
    canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#', signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256' });
  sig.addReference({ xpath: "/*[@Id='Request']", digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'] });
  sig.getKeyInfoContent = () => `<X509Data><X509Certificate>${cert.certB64}</X509Certificate></X509Data>`;
  sig.computeSignature(xml, { location: { reference: "/*[@Id='Request']", action: 'append' } });
  return sig.getSignedXml();
}

const envelope = body => `<?xml version="1.0" encoding="UTF-8"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Header/><SOAP-ENV:Body>${body}</SOAP-ENV:Body></SOAP-ENV:Envelope>`;

class NetworkError extends Error {}
/** Dërgon te CIS. Kthen {ok, fic|fcdc} ose {ok:false, code, message}. Hedh NetworkError kur s’ka lidhje. */
async function send(endpoint, action, signedBody, timeoutMs = 6000) {
  let r, text;
  try {
    r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${ACTION}${action}"` },
      body: envelope(signedBody), signal: AbortSignal.timeout(timeoutMs) });
    text = await r.text();
  } catch (e) { throw new NetworkError(e.name === 'TimeoutError' ? 'CIS nuk u përgjigj në kohë.' : `Pa lidhje me CIS: ${e.message}`); }
  const tag = n => (text.match(new RegExp(`<(?:[\\w-]+:)?${n}[^>]*>([^<]*)</(?:[\\w-]+:)?${n}>`)) || [])[1];
  if (tag('FIC')) return { ok: true, fic: tag('FIC').trim(), raw: text };
  if (tag('FCDC')) return { ok: true, fcdc: tag('FCDC').trim(), raw: text };
  const fault = tag('faultstring');
  if (fault || r.status >= 400) {
    if (!fault && r.status >= 500) throw new NetworkError(`CIS ktheu gabim ${r.status}.`);
    return { ok: false, code: tag('code') || tag('faultcode') || String(r.status), message: (fault || text.slice(0, 300)).trim(), raw: text };
  }
  return { ok: false, code: 'UNKNOWN', message: 'Përgjigje e panjohur nga CIS.', raw: text };
}

function verifyUrl(base, inv) {
  const q = new URLSearchParams({ iic: inv.iic, tin: inv.issuer_nipt, crtd: inv.issue_datetime, ord: String(inv.inv_ord_num), bu: inv.bu_code, cr: inv.tcr_code, sw: inv.soft_code, prc: f2(inv.total) });
  return `${base}?${q.toString()}`;
}

module.exports = { isoLocal, computeIIC, invoiceXml, cashDepositXml, sign, send, verifyUrl, NetworkError, f2, envelope };
