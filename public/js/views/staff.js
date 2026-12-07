import { get, post, onEvent } from '../api.js';
import { html, $, $$, icon, money, table, dateTime, time, since, todayISO, modal, confirmDialog, toast } from '../ui.js';
import { showInvoice } from '../receipt.js';
import { can } from '../app.js';

// Pronari: xhiroja, faturat, porositë dhe lëvizjet e çdo kamarieri — ditore ose mujore
let mode = 'day', day = '', month = '';
const ACT = {
  'auth.login': a => `Hyri në sistem${a.new_value?.method === 'pin' ? ' me PIN' : ''}`, 'auth.logout': () => 'Doli nga sistemi', 'auth.logout_end_shift': () => 'Mbylli turnin',
  'shift.start': () => 'Filloi turnin', 'auth.login_failed': () => 'Provë e dështuar hyrjeje',
  'order.open': a => `Hapi tavolinën ${a.new_value?.table || ''}`, 'order.item_add': a => `Shtoi ${a.new_value?.qty || 1}× ${a.new_value?.product || ''}`,
  'order.item_qty': a => `Ndryshoi sasinë: ${a.old_value?.item || ''} ${a.old_value?.qty ?? ''} → ${a.new_value?.qty ?? ''}`,
  'order.item_remove': a => `Hoqi (pa dërguar) ${a.old_value?.item || ''}`, 'order.item_void': a => `Anuloi ${a.new_value?.voided || ''}× ${a.old_value?.item || ''}`,
  'order.send': a => `Dërgoi porosinë (${a.new_value?.items || ''} rreshta)`, 'order.request_bill': () => 'Kërkoi faturën', 'order.reopen': () => 'Rihapi porosinë',
  'order.transfer': a => `Kaloi tavolinën ${a.old_value?.table || ''} → ${a.new_value?.table || ''}`, 'order.void': a => `Anuloi porosinë e ${a.old_value?.table || ''}`,
  'order.close': a => `Mbylli ${a.new_value?.table || 'porosinë'} · ${money(a.new_value?.total)}`,
  'payment.create': a => `Arkëtoi ${money(a.new_value?.amount)} (${a.new_value?.method === 'cash' ? 'cash' : a.new_value?.method === 'card' ? 'kartë' : a.new_value?.method || ''}) · ${a.new_value?.table || ''}`,
  'payment.refund': a => `Rimbursoi ${money(a.new_value?.refunded)}`, 'stock_request.create': a => `Kërkoi mall: ${a.new_value?.quantity || ''} ${a.new_value?.unit || ''} ${a.new_value?.description || ''}`,
  'register.open': a => `Hapi arkën me ${money(a.new_value?.opening_cash)}`, 'register.close': a => `Mbylli arkën · diferenca ${money(a.new_value?.difference)}`,
};
export const describe = a => (ACT[a.action] ? ACT[a.action](a) : a.action);

export async function render(el) {
  day = day || todayISO(); month = month || todayISO().slice(0, 7);
  const qs = () => (mode === 'day' ? `date=${day}` : `month=${month}`);
  const draw = async () => {
    const d = await get(`/reports/staff?${qs()}`);
    if (!el.isConnected) return;
    // pronari/menaxheri shfaqen vetëm nëse kanë shërbyer vetë në këtë periudhë
    d.staff = d.staff.filter(s => s.role === 'Kamarier / Arkëtar' || s.revenue || s.orders || s.open_now);
    const max = Math.max(1, ...d.staff.map(s => s.revenue));
    el.innerHTML = html`<div class="vhead"><h1>Kamarierët</h1>
      <div class="seg"><button data-m="day" class="${mode === 'day' ? 'on' : ''}">Ditore</button><button data-m="month" class="${mode === 'month' ? 'on' : ''}">Mujore</button></div>
      ${mode === 'day' ? html`<input type="date" id="pd" value="${day}" style="max-width:180px">` : html`<input type="month" id="pm" value="${month}" style="max-width:180px">`}</div>
      <div class="kpis"><div class="kpi hero"><span>Xhiroja ${mode === 'day' ? 'e ditës' : 'e muajit'} (të gjithë)</span><b>${money(d.total)}</b><small>${d.from === d.to ? d.from : `${d.from} – ${d.to}`}</small></div>
        <div class="kpi"><span>Porosi të paguara</span><b>${d.staff.reduce((a, s) => a + s.orders, 0)}</b></div>
        <div class="kpi"><span>Fatura</span><b>${d.staff.reduce((a, s) => a + s.invoices, 0)}</b></div>
        <div class="kpi"><span>Në turn tani</span><b>${d.staff.filter(s => s.on_shift_since).length}</b></div></div>
      <div class="staffgrid">${d.staff.map(s => html`<button class="scard" data-u="${s.id}">
        <div class="row"><span class="av">${s.name[0]}</span><div style="text-align:left"><b>${s.name}</b><div class="mut small">${s.role}${s.active ? '' : ' · pezulluar'}</div></div><span class="grow"></span>
          ${s.on_shift_since ? html`<span class="tag ok">Në turn ${time(s.on_shift_since)}</span>` : ''}</div>
        <div class="sbig">${money(s.revenue)}</div><div class="tr"><i style="width:${(s.revenue / max) * 100}%"></i></div>
        <div class="sgrid"><span><b>${s.orders}</b> porosi</span><span><b>${s.invoices}</b> fatura</span><span><b>${s.items}</b> artikuj</span>
          <span>mesatare <b>${money(Math.round(s.avg))}</b></span><span>cash <b>${money(s.cash_collected)}</b></span><span>kartë <b>${money(s.card_collected)}</b></span>
          <span><b>${s.hours}</b> orë</span><span class="${s.voids ? 'neg' : ''}"><b>${s.voids}</b> anulime</span>
          <span class="${s.open_now ? 'neg' : ''}"><b>${s.open_now}</b> hapur (${money(s.open_total)})</span></div>
        <div class="mut small" style="text-align:left">Lëvizja e fundit: ${s.last_activity ? dateTime(s.last_activity) : '—'}</div></button>`)}</div>`;
    $$('[data-m]', el).forEach(b => b.addEventListener('click', () => { mode = b.dataset.m; draw(); }));
    $('#pd', el)?.addEventListener('change', e => { day = e.target.value; draw(); });
    $('#pm', el)?.addEventListener('change', e => { month = e.target.value; draw(); });
    $$('[data-u]', el).forEach(b => b.addEventListener('click', () => detail(+b.dataset.u)));
  };
  async function detail(uid) {
    let tab = 'activity';
    const d = await get(`/reports/staff/${uid}?${qs()}`), s = d.staff;
    const maxD = Math.max(1, ...d.days.map(x => x.revenue));
    const m = modal({ title: s.name, wide: true, body: html`<div id="sd"></div>` });
    const body = () => html`
      <div class="kpis" style="margin:0"><div class="kpi hero"><span>Xhiroja</span><b>${money(s.revenue)}</b><small>${d.from === d.to ? d.from : `${d.from} – ${d.to}`}</small></div>
        <div class="kpi"><span>Porosi</span><b>${s.orders}</b></div><div class="kpi"><span>Fatura</span><b>${s.invoices}</b></div><div class="kpi"><span>Orë pune</span><b>${s.hours}</b></div></div>
      ${d.days.length > 1 ? html`<div class="card"><h3>Xhiroja ditë për ditë</h3><div class="bars" style="grid-template-columns:repeat(${d.days.length},minmax(0,1fr))">${d.days.map(x => html`<div style="height:${(x.revenue / maxD) * 100}%" title="${x.day} · ${money(x.revenue)} · ${x.orders} porosi"></div>`)}</div>
        <div class="bars-x" style="grid-template-columns:repeat(${d.days.length},minmax(0,1fr))">${d.days.map((x, i) => html`<span>${i % 5 === 0 ? x.day.slice(8) : ''}</span>`)}</div></div>` : ''}
      <div class="tabs" style="margin:0">${[['activity', `Lëvizjet (${d.activity.length})`], ['invoices', `Faturat (${d.invoices.length})`], ['orders', `Porositë (${d.orders.length})`]].map(([k, t]) => html`<button data-t="${k}" class="${tab === k ? 'on' : ''}">${t}</button>`)}</div>
      ${tab === 'activity' ? table([{ h: 'Koha', r: a => dateTime(a.created_at) }, { h: 'Veprimi', r: a => html`${describe(a)}${a.reason ? html`<div class="mut small">Arsyeja: ${a.reason}</div>` : ''}` }], d.activity, { empty: 'Asnjë lëvizje në këtë periudhë.' }) : ''}
      ${tab === 'invoices' ? table([{ h: 'Nr. i faturës', r: i => html`<b>${i.inv_num}</b>${i.kind === 'corrective' ? html` <span class="tag bad">korrigjuese</span>` : ''}` }, { h: 'Koha', r: i => dateTime(i.created_at) },
        { h: 'Tavolina', k: 'table_label' }, { h: 'Shuma', cls: 'num', r: i => html`<b>${money(i.total)}</b>` }, { h: 'Statusi', r: i => html`<span class="tag ${i.status === 'fiscalized' ? 'ok' : i.status === 'error' ? 'bad' : i.status === 'pending' ? 'warn' : ''}">${{ fiscalized: 'Fiskalizuar', pending: 'Në pritje', error: 'Gabim', nonfiscal: 'Jo-fiskale' }[i.status]}</span>` },
        { h: '', cls: 'act', r: i => html`<button class="btn sm" data-inv="${i.id}">Shiko</button>` }], d.invoices, { empty: 'Asnjë faturë.' }) : ''}
      ${tab === 'orders' ? table([{ h: 'Tavolina', r: o => html`<b>${o.table_label}</b><div class="mut small">${o.code}</div>` }, { h: 'Hapur', r: o => time(o.opened_at) },
        { h: 'Mbyllur', r: o => (o.closed_at ? time(o.closed_at) : html`<span class="tag bad">e hapur · ${since(o.opened_at)}</span>`) }, { h: 'Çfarë mori', r: o => html`<span class="small">${o.items || '—'}</span>` },
        { h: 'Totali', cls: 'num', r: o => html`<b>${money(o.total)}</b>${o.status === 'void' ? html` <span class="tag">anuluar</span>` : deleted(o) ? html` <span class="tag bad">e fshirë</span>` : ''}` },
        { h: '', cls: 'act', r: o => canDel(o) ? html`<button class="btn sm bad" data-del="${o.id}">Fshi</button>` : '' }], d.orders, { empty: 'Asnjë porosi.' }) : ''}`;
    // Pronari fshin një porosi: e hapura anulohet; e paguara rimbursohet e gjitha (paratë dalin nga arka, stoku kthehet).
    const left = o => (o.payments || []).reduce((a, p) => a + Number(p.left), 0);
    const deleted = o => o.status === 'paid' && (o.payments || []).length && left(o) < 0.01;
    const free = o => o.status === 'paid' && !(o.payments || []).length && Number(o.total) === 0;
    const canDel = o => can('payments.refund') && can('orders.void_order') && o.status !== 'void' && !deleted(o) && (o.status !== 'paid' || left(o) > 0 || free(o));
    async function delOrder(o) {
      const paid = o.status === 'paid' && !free(o);
      const r = await confirmDialog(free(o) ? `Fshi porosinë 0 L të ${o.table_label} (${o.items || ''})? Artikujt kthehen në stok.` : paid
        ? `Fshi porosinë e ${o.table_label} (${money(left(o))})? Shuma hiqet nga xhiroja dhe nga arka e sotme si rimbursim, stoku kthehet. Lëshohet faturë korrigjuese.`
        : `Fshi porosinë e hapur të ${o.table_label} (${money(o.total)})? Tavolina lirohet.`, { title: 'Fshi porosinë', danger: true, reason: true, label: 'Fshi' });
      if (!r) return;
      try {
        if (paid) { for (const p of o.payments) if (Number(p.left) > 0.004) await post(`/payments/${p.id}/refund`, { reason: r, restock: true }); }
        else if (free(o)) await post(`/orders/${o.id}/void-free`, { reason: r });
        else await post(`/orders/${o.id}/void`, { reason: r });
        toast('Porosia u fshi.', 'ok');
        Object.assign(d, await get(`/reports/staff/${uid}?${qs()}`)); Object.assign(s, d.staff); redraw();
      } catch (e) { toast(e.message, 'bad', 8000); }
    }
    const redraw = () => { $('#sd', m.el).innerHTML = body().s; $$('[data-t]', m.el).forEach(b => b.addEventListener('click', () => { tab = b.dataset.t; redraw(); })); $$('[data-inv]', m.el).forEach(b => b.addEventListener('click', () => showInvoice(+b.dataset.inv)));
      $$('[data-del]', m.el).forEach(b => b.addEventListener('click', () => delOrder(d.orders.find(o => o.id === +b.dataset.del)))); };
    redraw();
  }
  await draw();
  let t;
  const off = onEvent(type => { if (['tables', 'payments', 'reconnect'].includes(type) && el.isConnected && !document.querySelector('.modal-bg')) { clearTimeout(t); t = setTimeout(draw, 800); } });
  return () => { off(); clearTimeout(t); };
}
void icon;
