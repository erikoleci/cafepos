import { get } from '../api.js';
import { html, $, $$, icon, money, qty, table, dateTime, time, todayISO, download } from '../ui.js';
import { can } from '../app.js';

let range = 'today', from = '', to = '', tab = 'overview', closingDate = '';

export async function render(el) {
  closingDate = closingDate || todayISO();
  const qs = () => `range=${range}${range === 'custom' ? `&from=${from}&to=${to}` : ''}`;
  const draw = async () => {
    el.innerHTML = html`<div class="vhead"><h1>Raportet</h1>
      <a class="btn" id="xx">${icon('download')} Excel</a><a class="btn" id="xc">CSV</a><a class="btn" id="xp">PDF</a></div>
      <div class="row" style="margin-bottom:14px"><div class="seg">${[['today', 'Sot'], ['yesterday', 'Dje'], ['week', 'Këtë javë'], ['month', 'Këtë muaj'], ['year', 'Këtë vit'], ['custom', 'Periudhë']].map(([k, t]) => html`<button data-r="${k}" class="${range === k ? 'on' : ''}">${t}</button>`)}</div>
        ${range === 'custom' ? html`<input type="date" id="rf" value="${from}" style="max-width:170px"><span class="mut">deri</span><input type="date" id="rt" value="${to}" style="max-width:170px"><button class="btn" id="rgo">Shfaq</button>` : ''}</div>
      <div class="tabs">${[['overview', 'Përmbledhje'], ['tx', 'Transaksionet'], ['staff', 'Stafi & turnet'], ['closing', 'Mbyllja ditore']].map(([k, t]) => html`<button data-tab="${k}" class="${tab === k ? 'on' : ''}">${t}</button>`)}</div>
      <div id="rb"><div class="empty">Duke u ngarkuar…</div></div>`;
    $$('[data-r]', el).forEach(b => b.addEventListener('click', () => { range = b.dataset.r; if (range === 'custom' && !from) { from = to = todayISO(); } draw(); }));
    $$('[data-tab]', el).forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; draw(); }));
    $('#rgo', el)?.addEventListener('click', () => { from = $('#rf', el).value; to = $('#rt', el).value; draw(); });
    $('#xx', el).addEventListener('click', () => download(`/api/reports/export?format=xlsx&${qs()}`));
    $('#xc', el).addEventListener('click', () => download(`/api/reports/export?format=csv&${qs()}`));
    $('#xp', el).addEventListener('click', () => download(`/api/reports/export?format=pdf&${qs()}`));
    const rb = $('#rb', el);
    try {
      if (tab === 'overview') overview(rb, await get(`/reports/summary?${qs()}`));
      if (tab === 'tx') txTab(rb, await get(`/reports/transactions?${qs()}`));
      if (tab === 'staff') staffTab(rb, await get(`/reports/summary?${qs()}`), can('reports.view') ? await get(`/reports/shifts?${qs()}`) : []);
      if (tab === 'closing') closingTab(rb);
    } catch (e) { rb.innerHTML = html`<div class="empty">${e.message}</div>`.s; }
  };
  await draw();
}

function overview(rb, s) {
  const k = s.kpi, maxH = Math.max(1, ...s.hours.map(h => h.amount)), maxP = Math.max(1, ...s.products.map(p => p.amount)), maxS = Math.max(1, ...s.sectors.map(x => x.revenue));
  rb.innerHTML = html`<p class="mut" style="margin:-6px 0 14px">${s.label} · ${s.from === s.to ? s.from : `${s.from} – ${s.to}`}</p>
    <div class="kpis">
      <div class="kpi hero"><span>Xhiroja neto</span><b>${money(k.revenue)}</b><small>${k.orders} porosi · mesatarja ${money(k.avg_order)}</small></div>
      <div class="kpi"><span>Cash</span><b>${money(k.cash)}</b></div><div class="kpi"><span>Kartë / të tjera</span><b>${money(k.card)}</b></div>
      <div class="kpi"><span>Shpenzime</span><b>${money(k.expenses)}</b><small>Kosto malli: ${money(k.cogs)}</small></div>
      <div class="kpi"><span>Rezultati operativ neto</span><b class="${k.net < 0 ? 'neg' : ''}">${money(k.net)}</b><small>xhiro − shpenzime − kosto malli</small></div>
      <div class="kpi"><span>Vlera e inventarit</span><b>${money(k.inventory_value)}</b><small>${k.low_stock} nën minimum</small></div>
      <div class="kpi"><span>Rimbursime</span><b>${money(k.refunds)}</b></div>
      <div class="kpi"><span>Anulime</span><b>${k.void_items + k.void_orders}</b><small>${k.void_items} artikuj (${money(k.void_items_amount)}) · ${k.void_orders} porosi</small></div>
    </div>
    <div class="cards">
      <div class="card"><h3>Xhiroja sipas orës</h3><div class="bars">${s.hours.map(h => html`<div style="height:${(h.amount / maxH) * 100}%" title="${h.hour}:00 · ${money(h.amount)} · ${h.payments} pagesa"></div>`)}</div><div class="bars-x">${s.hours.map(h => html`<span>${h.hour % 3 ? '' : h.hour}</span>`)}</div></div>
      <div class="card"><h3>Sipas sektorit</h3>${s.sectors.length ? s.sectors.map(x => html`<div class="hbar"><span>${x.sector}</span><span class="tr"><i style="width:${(x.revenue / maxS) * 100}%"></i></span><span class="num">${money(x.revenue)}</span></div>`) : html`<div class="empty">—</div>`}
        <h3 style="margin-top:16px">Sipas mënyrës së pagesës</h3>${s.methods.map(m => html`<div class="row" style="padding:4px 0"><span>${m.name}</span><span class="grow"></span><span class="num">${money(m.net)}</span></div>`)}</div>
      <div class="card"><h3>Shpenzimet</h3>${s.expenses_by_category.length ? s.expenses_by_category.map(x => html`<div class="row" style="padding:4px 0"><span>${x.category}</span><span class="mut small">${x.n}×</span><span class="grow"></span><span class="num">${money(x.amount)}</span></div>`) : html`<div class="empty">Asnjë shpenzim.</div>`}</div>
    </div>
    <h2 style="margin:24px 0 12px">Produktet më të shitura</h2>
    <div class="card flat">${table([{ h: 'Produkti', r: p => html`<b>${p.name}</b><div class="mut small">${p.category}</div>` }, { h: '', r: p => html`<span class="hbar" style="display:block"><span class="tr" style="display:block"><i style="width:${(p.amount / maxP) * 100}%"></i></span></span>` },
      { h: 'Sasia', cls: 'num', k: 'qty' }, { h: 'Shuma', cls: 'num', r: p => html`<b>${money(p.amount)}</b>` }], s.products, { empty: 'Asnjë shitje në këtë periudhë.' })}</div>
    <h2 style="margin:24px 0 12px">Mungesat në stok</h2>
    <div class="card flat">${table([{ h: 'Artikulli', k: 'name' }, { h: 'Gjendja', cls: 'num', r: x => html`<span class="${x.quantity < 0 ? 'neg' : ''}">${qty(x.quantity)} ${x.unit}</span>` }, { h: 'Minimumi', cls: 'num', r: x => `${qty(x.min_qty)} ${x.unit}` }], s.shortages, { empty: 'Asnjë mungesë.' })}</div>`.s;
}
function txTab(rb, tx) {
  const sum = tx.reduce((a, t) => a + t.amount - t.refunded, 0);
  rb.innerHTML = html`<p class="mut" style="margin:-6px 0 14px">${tx.length} transaksione · ${money(sum)} neto</p><div class="card flat">${table([
    { h: 'Ora', r: t => html`${time(t.created_at)}<div class="mut small">${dateTime(t.created_at).split(' ')[0]}</div>` }, { h: 'Transaksioni', r: t => html`<b>${t.code}</b><div class="mut small">${t.order_code}</div>` },
    { h: 'Tavolina', k: 'table_label' }, { h: 'Kamarieri', k: 'waiter' }, { h: 'Arkëtari', k: 'cashier' }, { h: 'Metoda', k: 'method' },
    { h: 'Artikujt', r: t => html`<span class="small">${t.items}</span>` },
    { h: 'Shuma', cls: 'num', r: t => html`<b>${money(t.amount)}</b>${t.refunded ? html`<div class="neg small">−${money(t.refunded)}</div>` : ''}` }], tx, { empty: 'Asnjë transaksion.' })}</div>`.s;
}
function staffTab(rb, s, shifts) {
  rb.innerHTML = html`<h2 style="margin:0 0 12px">Performanca e kamarierëve</h2><div class="card flat">${table([{ h: 'Kamarieri', r: w => html`<b>${w.name}</b>` }, { h: 'Porosi', cls: 'num', k: 'orders' },
    { h: 'Xhiro', cls: 'num', r: w => html`<b>${money(w.revenue)}</b>` }, { h: 'Mesatarja', cls: 'num', r: w => money(w.avg) }, { h: 'Anulime', cls: 'num', r: w => html`<span class="${w.voids ? 'neg' : ''}">${w.voids}</span>` }], s.waiters, { empty: 'Asnjë aktivitet.' })}</div>
    <h2 style="margin:24px 0 12px">Arkëtarët</h2><div class="card flat">${table([{ h: 'Arkëtari', k: 'name' }, { h: 'Pagesa', cls: 'num', k: 'payments' }, { h: 'Shuma', cls: 'num', r: c => money(c.amount) }], s.cashiers, { empty: '—' })}</div>
    <h2 style="margin:24px 0 12px">Turnet</h2><div class="card flat">${table([{ h: 'Punonjësi', r: x => html`<b>${x.name}</b><div class="mut small">${x.role}</div>` }, { h: 'Fillimi', r: x => dateTime(x.started_at) },
    { h: 'Mbarimi', r: x => x.ended_at ? dateTime(x.ended_at) : html`<span class="tag ok">Në turn</span>` }, { h: 'Orë', cls: 'num', r: x => x.hours.toFixed(1) }, { h: 'Porosi', cls: 'num', k: 'orders' }, { h: 'Shitje', cls: 'num', r: x => money(x.sales) }], shifts, { empty: 'Asnjë turn.' })}</div>`.s;
}
async function closingTab(rb) {
  rb.innerHTML = html`<div class="row" style="margin-bottom:14px"><input type="date" id="cd" value="${closingDate}" style="max-width:180px"><button class="btn" id="cgo">Shfaq</button><button class="btn pri" id="cpdf">${icon('download')} PDF i mbylljes</button></div><div id="cb"><div class="empty">Duke u ngarkuar…</div></div>`.s;
  $('#cgo', rb).addEventListener('click', () => { closingDate = $('#cd', rb).value; closingTab(rb); });
  $('#cpdf', rb).addEventListener('click', () => download(`/api/reports/daily-closing?format=pdf&date=${$('#cd', rb).value}`));
  const d = await get(`/reports/daily-closing?date=${closingDate}`), k = d.summary.kpi;
  $('#cb', rb).innerHTML = html`<div class="kpis"><div class="kpi hero"><span>Xhiroja e ditës</span><b>${money(k.revenue)}</b><small>${k.orders} porosi</small></div>
      ${d.summary.methods.map(m => html`<div class="kpi"><span>${m.name}</span><b>${money(m.net)}</b></div>`)}
      <div class="kpi"><span>Shpenzime</span><b>${money(k.expenses)}</b></div><div class="kpi"><span>Diferenca e arkës</span><b class="${d.cash_difference < 0 ? 'neg' : ''}">${money(d.cash_difference)}</b></div>
      <div class="kpi"><span>Tavolina të hapura tani</span><b>${d.open_orders.n}</b><small>${money(d.open_orders.total)}</small></div></div>
    <h2 style="margin:8px 0 12px">Arkat e ditës</h2><div class="card flat">${table([{ h: 'Arka', r: r => `#${r.register.id}` }, { h: 'Hapur', r: r => html`${time(r.register.opened_at)} · ${r.register.opened_by_name}` },
      { h: 'Mbyllur', r: r => r.register.closed_at ? html`${time(r.register.closed_at)} · ${r.register.closed_by_name}` : html`<span class="tag warn">E hapur</span>` },
      { h: 'Pritej', cls: 'num', r: r => money(r.totals.expected_cash) }, { h: 'Numëruar', cls: 'num', r: r => r.register.counted_cash != null ? money(r.register.counted_cash) : '—' },
      { h: 'Diferenca', cls: 'num', r: r => r.register.difference != null ? html`<b class="${r.register.difference < 0 ? 'neg' : ''}">${money(r.register.difference)}</b>` : '—' }], d.registers, { empty: 'Asnjë arkë e hapur këtë ditë.' })}</div>
    <h2 style="margin:24px 0 12px">Shpenzimet</h2><div class="card flat">${table([{ h: 'Ora', r: x => time(x.created_at) }, { h: 'Kategoria', k: 'category' }, { h: 'Përshkrimi', k: 'description' }, { h: 'Metoda', k: 'method' }, { h: 'Shuma', cls: 'num', r: x => money(x.amount) }], d.expenses, { empty: 'Asnjë.' })}</div>
    <h2 style="margin:24px 0 12px">Shitjet (${d.transactions.length})</h2><div class="card flat">${table([{ h: 'Ora', r: t => time(t.created_at) }, { h: 'Kodi', k: 'code' }, { h: 'Tavolina', k: 'table_label' }, { h: 'Kamarieri', k: 'waiter' }, { h: 'Metoda', k: 'method' }, { h: 'Shuma', cls: 'num', r: t => money(t.amount - t.refunded) }], d.transactions, { empty: 'Asnjë shitje.' })}</div>`.s;
}
