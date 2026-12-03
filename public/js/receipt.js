// Fatura tatimore për printer termik (80 ose 58 mm), në formatin e faturës së fiskalizuar.
import { get } from './api.js';
import { html, raw, $, modal, toast } from './ui.js';

const n2 = v => Number(v || 0).toFixed(2);
const qn = v => (Number.isInteger(Number(v)) ? String(Number(v)) : Number(v).toFixed(2));
const dt = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : s; };

export function receiptHtml(r) {
  const corrective = r.kind === 'corrective';
  const title = r.fiscal ? (corrective ? 'FATURË TATIMORE KORRIGJUESE' : 'FATURË TATIMORE') : (corrective ? 'KTHIM' : 'FATURË');
  const row = (k, v) => html`<div class="rr"><span>${k}</span><b>${v}</b></div>`;
  return html`<div class="rcpt w${r.width}">
    <div class="c ttl">${title}</div>
    <div class="c strong">${r.business.name || ''}</div>
    ${r.business.address ? html`<div class="c strong">${r.business.address}</div>` : ''}
    ${r.business.town ? html`<div class="c strong">${r.business.town}</div>` : ''}
    <div class="sp"></div>
    ${row('NIPT:', r.business.nipt || '—')}
    ${row('Data/Ora:', dt(r.issue_datetime))}
    ${row('Fatura Nr:', r.inv_num)}
    ${r.operator_code ? row('Kodi i operatorit:', r.operator_code) : row('Operatori:', r.operator_name)}
    ${r.bu_code ? row('Njësia e biznesit:', r.bu_code) : ''}
    ${row('Mënyrat e pagesës', r.pay_methods.map(p => p.label).join(', '))}
    ${r.table ? row('Tavolina:', r.table) : ''}
    ${corrective && r.ref_inv_num ? row('Korrigjon faturën:', r.ref_inv_num) : ''}
    <hr>
    ${r.items.map(i => html`<div class="it"><div>${i.name}</div><div class="rr"><span>${qn(i.qty)} ${i.unit} x ${n2(i.upa)}</span><span>${n2(i.pa)}${r.is_issuer_in_vat ? ` ${i.letter}` : ''}</span></div></div>`)}
    <div class="sp"></div>
    <div class="rr tot"><span>TOTAL ${r.currency}</span><span>${n2(r.total)}</span></div>
    ${r.pay_methods.map(p => html`<div class="rr"><span>${p.label}</span><span>${n2(p.amt)}</span></div>`)}
    ${r.is_issuer_in_vat ? html`<hr>${r.same_taxes.map(t => html`<div class="rr"><span>Pa TVSH ${t.letter}</span><span>${n2(t.base)}</span></div><div class="rr"><span>TVSH ${t.letter} ${n2(t.rate)}%</span><span>${n2(t.vat)}</span></div>`)}` : ''}
    ${r.fiscal ? html`<hr>
      <div class="c">NSLF</div><div class="c code">${r.iic}</div>
      <div class="c" style="margin-top:6px">NIVF</div><div class="c code">${r.fic || 'Në pritje të fiskalizimit'}</div>
      ${r.qr_svg ? html`<div class="qr">${raw(r.qr_svg)}</div>` : ''}
      ${r.environment === 'test' ? html`<div class="c small">MJEDIS TESTIMI — PA VLERË TATIMORE</div>` : ''}` : html`<hr><div class="c small">Faturë jo-fiskale (fiskalizimi nuk është aktivizuar)</div>`}
    ${r.business.footer ? html`<div class="c" style="margin-top:8px">${r.business.footer}</div>` : ''}
  </div>`;
}

export async function printInvoice(id) {
  try {
    const r = await get(`/fiscal/invoices/${id}/receipt`);
    $('#print-area').innerHTML = receiptHtml(r).s;
    let st = document.getElementById('pagesize');
    if (!st) { st = document.createElement('style'); st.id = 'pagesize'; document.head.append(st); }
    st.textContent = r.width === 58 ? '@media print { @page { size: 58mm auto; margin: 2mm; } }' : '';
    await new Promise(res => setTimeout(res, 60));
    window.print();
  } catch (e) { toast(e.message, 'bad'); }
}

export async function showInvoice(id) {
  const r = await get(`/fiscal/invoices/${id}/receipt`);
  modal({ title: r.inv_num, body: html`${r.fiscal && r.status !== 'fiscalized' ? html`<p class="tag ${r.status === 'error' ? 'bad' : 'warn'}" style="margin:0">${r.status === 'error' ? 'CIS e refuzoi — shikoni Cilësimet → Fiskalizimi' : 'Pa NIVF ende — do të dërgohet automatikisht'}</p>` : ''}
    <div class="paper">${receiptHtml(r)}</div>`, actions: [{ label: 'Mbyll' }, { label: 'Printo', cls: 'pri', onClick: () => { printInvoice(id); return false; } }] });
}
