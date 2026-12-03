import { get, onEvent } from '../api.js';
import { html, $, money, qty, icon, since } from '../ui.js';
import { can, state, go } from '../app.js';

export async function render(el) {
  const draw = async () => {
    const [s, tb, reg, req] = await Promise.all([
      get('/reports/summary?range=today'), get('/tables'),
      can('register.view', 'register.operate') ? get('/register/current') : null,
      can('requests.manage') ? get('/requests?status=pending') : [],
    ]);
    if (!el.isConnected) return;
    const k = s.kpi, open = tb.tables.filter(t => t.order_id), openSum = open.reduce((a, t) => a + t.total, 0);
    const maxH = Math.max(1, ...s.hours.map(h => h.amount)), nowH = new Date().getHours();
    const top = s.products.slice(0, 6), maxP = Math.max(1, ...top.map(p => p.amount));
    el.innerHTML = html`<div class="vhead"><h1>${greet()}, ${state.me.full_name?.split(' ')[0] || ''}</h1>
      <button class="btn" data-go="tables">${icon('tables')} Tavolinat</button><button class="btn ok" data-go="pos">${icon('plus')} Porosi e re</button></div>
      <div class="kpis">
        <div class="kpi hero"><span>Xhiroja sot</span><b>${money(k.revenue)}</b><small>${k.orders} porosi · mesatarja ${money(k.avg_order)}</small></div>
        <div class="kpi"><span>Cash</span><b>${money(k.cash)}</b><small>Kartë: ${money(k.card)}</small></div>
        <div class="kpi"><span>Tavolina të hapura</span><b>${open.length}</b><small>${money(openSum)} pa paguar</small></div>
        <div class="kpi"><span>Arka</span><b>${reg ? (reg.open ? money(reg.totals.expected_cash) : 'Mbyllur') : '—'}</b><small>${reg?.open ? `cash i pritshëm · hapur nga ${reg.register.opened_by_name}` : 'Hapni arkën për të arkëtuar'}</small></div>
        <div class="kpi"><span>Shpenzime sot</span><b>${money(k.expenses)}</b><small>Neto: ${money(k.net)}</small></div>
      </div>
      <div class="cards">
        <div class="card"><h3>Xhiroja sipas orës</h3><div class="bars">${s.hours.map(h => html`<div class="${h.hour === nowH ? 'on' : ''}" style="height:${(h.amount / maxH) * 100}%" title="${h.hour}:00 · ${money(h.amount)}"></div>`)}</div>
          <div class="bars-x">${s.hours.map(h => html`<span>${h.hour % 3 ? '' : h.hour}</span>`)}</div></div>
        <div class="card"><h3>Më të shiturat sot</h3>${top.length ? top.map(p => html`<div class="hbar"><span>${p.name}</span><span class="tr"><i style="width:${(p.amount / maxP) * 100}%"></i></span><span class="num">${p.qty}× · ${money(p.amount)}</span></div>`) : html`<div class="empty">Ende asnjë shitje sot.</div>`}</div>
        <div class="card"><h3>Kamarierët sot</h3>${s.waiters.length ? s.waiters.map(w => html`<div class="row" style="padding:6px 0"><span>${w.name}</span><span class="grow"></span><span class="mut small">${w.orders} porosi</span><b class="num">${money(w.revenue)}</b></div>`) : html`<div class="empty">—</div>`}</div>
        <div class="card"><h3>Tavolinat e hapura</h3>${open.length ? open.slice(0, 8).map(t => html`<div class="row" style="padding:6px 0"><span class="tag ${t.status === 'awaiting_payment' ? 'info' : 'bad'}">${tb.sectors.find(x => x.id === t.sector_id)?.name} ${t.number}</span><span class="mut small">${t.waiter_name} · ${since(t.opened_at)}</span><span class="grow"></span><b class="num">${money(t.total)}</b></div>`) : html`<div class="empty">Asnjë tavolinë e hapur.</div>`}</div>
        ${can('requests.manage') ? html`<div class="card"><h3>Çfarë duhet të marrim? <span class="tag ${req.length ? 'warn' : ''}">${req.length}</span></h3>${req.length ? req.slice(0, 6).map(r => html`<div class="row" style="padding:6px 0"><span>${qty(r.quantity)} ${r.unit || ''} · ${r.description}</span><span class="grow"></span><span class="mut small">${r.requested_by_name}</span></div>`) : html`<div class="empty">Asnjë kërkesë në pritje.</div>`}<button class="btn sm" data-go="requests">Hap kërkesat</button></div>` : ''}
        <div class="card"><h3>Mungesa në stok <span class="tag ${s.shortages.length ? 'bad' : 'ok'}">${s.shortages.length}</span></h3>${s.shortages.length ? s.shortages.slice(0, 8).map(x => html`<div class="row" style="padding:5px 0"><span>${x.name}</span><span class="grow"></span><span class="${x.quantity < 0 ? 'neg' : 'mut'} num">${qty(x.quantity)} ${x.unit}</span><span class="mut small">min ${qty(x.min_qty)}</span></div>`) : html`<div class="empty">Stoku është në rregull.</div>`}${can('inventory.view', 'inventory.manage') ? html`<button class="btn sm" data-go="inventory">Hap inventarin</button>` : ''}</div>
      </div>`;
    el.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
  };
  await draw();
  let t = null;
  const off = onEvent(type => { if (['tables', 'payments', 'register', 'requests', 'inventory', 'reconnect'].includes(type)) { clearTimeout(t); t = setTimeout(() => el.isConnected && draw(), 600); } });
  return () => { off(); clearTimeout(t); };
}
void $;
function greet() { const h = new Date().getHours(); return h < 12 ? 'Mirëmëngjes' : h < 18 ? 'Mirëdita' : 'Mirëmbrëma'; }
