import { get, post, onEvent } from '../api.js';
import { html, raw, $, icon, toast, modal, money, table, formData, dateTime, time, confirmDialog, numpad, device } from '../ui.js';
import { can, state } from '../app.js';

export async function render(el) {
  const draw = async () => {
    const [cur, hist, methods, settings] = await Promise.all([get('/register/current'), can('register.view') ? get('/register/history') : [], get('/payment-methods'), get('/settings')]);
    if (!el.isConnected) return;
    const op = can('register.operate');
    if (!cur.open) {
      el.innerHTML = html`<div class="vhead"><h1>Arka</h1></div>
        <div class="card" style="max-width:520px">${op ? html`<h3>Hap arkën për turnin</h3><p class="mut">Numëroni paratë në arkë dhe shkruani shumën fillestare.</p>
          <form id="of" class="col"><label class="f">Cash fillestar<input name="opening_cash" type="number" min="0" step="any" inputmode="decimal" required></label>
          <label class="f">Shënim (opsional)<input name="notes" maxlength="300"></label><button class="btn ok lg">Hap arkën</button></form>` : html`<div class="empty">Arka është e mbyllur. Menaxheri duhet ta hapë para se të arkëtohen pagesat.</div>`}</div>
        ${hist.length ? html`<h2 style="margin:24px 0 12px">Historiku</h2>${histTable(hist)}` : ''}`;
      if (device.touch) numpad($('#of [name=opening_cash]', el));
      $('#of', el)?.addEventListener('submit', async e => { e.preventDefault(); const f = formData(e.target); try { const r = await post('/register/open', { opening_cash: f.opening_cash, notes: f.notes || undefined });
        toast(r.fiscal_deposit ? (r.fiscal_deposit.status === 'registered' ? 'Arka u hap dhe u deklarua te Tatimet.' : 'Arka u hap. Deklarimi te Tatimet do të ridërgohet automatikisht.') : 'Arka u hap.', r.fiscal_deposit && r.fiscal_deposit.status !== 'registered' ? 'warn' : 'ok', 6000); draw(); } catch (x) { toast(x.message, 'bad'); } });
      bindHist();
      return;
    }
    const t = cur.totals, r = cur.register;
    el.innerHTML = html`<div class="vhead"><h1>Arka · e hapur</h1>
      ${can('register.cash_moves') ? html`<button class="btn" id="mdep">Futje parash</button><button class="btn" id="mwd">Nxjerrje parash</button>` : ''}
      ${can('expenses.create') ? html`<button class="btn" id="mexp">${icon('receipt')} Shpenzim</button>` : ''}
      ${op ? html`<button class="btn pri" id="mclose">Mbyll arkën</button>` : ''}</div>
      <p class="mut" style="margin-top:-8px">Hapur nga ${r.opened_by_name} në ${dateTime(r.opened_at)}${cur.open_orders ? html` · <span class="tag warn">${cur.open_orders} tavolina të hapura</span>` : ''}</p>
      <div class="kpis">
        <div class="kpi hero"><span>Cash i pritshëm në arkë</span><b>${money(t.expected_cash)}</b><small>fillestar + shitje cash − dalje</small></div>
        <div class="kpi"><span>Shitje neto</span><b>${money(t.net_sales)}</b></div>
        ${cur.by_method.map(m => html`<div class="kpi"><span>${m.name}</span><b>${money(m.sales - m.refunds)}</b><small>${m.count} pagesa${m.refunds ? ` · −${money(m.refunds)} kthime` : ''}</small></div>`)}
      </div>
      <div class="cards">
        <div class="card"><h3>Llogaritja e cash-it</h3>${[['Cash fillestar', t.opening], ['+ Shitje cash', t.cash_sales], ['− Rimbursime cash', -t.cash_refunds], ['+ Futje', t.deposits], ['− Nxjerrje', -t.withdrawals], ['− Shpenzime cash', -t.cash_expenses], ['− Blerje nga arka', -t.purchases_cash]]
          .map(([k, v]) => html`<div class="row" style="padding:5px 0"><span>${k}</span><span class="grow"></span><span class="num">${money(v)}</span></div>`)}
          <div class="row" style="padding:8px 0;border-top:1px solid var(--line);margin-top:6px"><b>Pritet në arkë</b><span class="grow"></span><b class="num">${money(t.expected_cash)}</b></div></div>
        <div class="card"><h3>Futje / nxjerrje</h3>${cur.movements.length ? cur.movements.map(m => html`<div class="row" style="padding:5px 0"><span class="tag ${m.type === 'deposit' ? 'ok' : 'bad'}">${m.type === 'deposit' ? 'Futje' : 'Nxjerrje'}</span><span class="small">${m.reason} · ${m.user_name} · ${time(m.created_at)}</span><span class="grow"></span><b class="num">${money(m.amount)}</b></div>`) : html`<div class="empty">Asnjë.</div>`}</div>
        <div class="card"><h3>Shpenzimet e turnit</h3>${cur.expenses.length ? cur.expenses.map(x => html`<div class="row" style="padding:5px 0"><span class="tag">${x.category}</span><span class="small">${x.description || ''} · ${x.method} · ${time(x.created_at)}</span><span class="grow"></span><b class="num">${money(x.amount)}</b></div>`) : html`<div class="empty">Asnjë shpenzim.</div>`}</div>
      </div>
      ${hist.length ? html`<h2 style="margin:24px 0 12px">Historiku</h2>${histTable(hist)}` : ''}`;
    $('#mdep', el)?.addEventListener('click', () => moveModal('deposit'));
    $('#mwd', el)?.addEventListener('click', () => moveModal('withdrawal'));
    $('#mexp', el)?.addEventListener('click', () => expenseModal(methods.filter(m => m.active), settings.expense_categories || []));
    $('#mclose', el)?.addEventListener('click', () => closeModal(cur));
    bindHist();
  };
  const histTable = h => html`<div class="card flat">${table([
    { h: 'Arka', r: r => `#${r.id}` }, { h: 'Hapur', r: r => html`${dateTime(r.opened_at)}<div class="mut small">${r.opened_by_name}</div>` },
    { h: 'Mbyllur', r: r => r.closed_at ? html`${dateTime(r.closed_at)}<div class="mut small">${r.closed_by_name}</div>` : html`<span class="tag ok">E hapur</span>` },
    { h: 'Fillestar', cls: 'num', r: r => money(r.opening_cash) }, { h: 'Pritej', cls: 'num', r: r => r.expected_cash != null ? money(r.expected_cash) : '—' },
    { h: 'Numëruar', cls: 'num', r: r => r.counted_cash != null ? money(r.counted_cash) : '—' },
    { h: 'Diferenca', cls: 'num', r: r => r.difference != null ? html`<b class="${r.difference < 0 ? 'neg' : r.difference > 0 ? 'up' : ''}">${money(r.difference)}</b>` : '—' },
    { h: '', cls: 'act', r: r => html`<button class="btn sm" data-rep="${r.id}">Raporti</button>` }], h)}</div>`;
  const bindHist = () => el.querySelectorAll('[data-rep]').forEach(b => b.addEventListener('click', async () => {
    const s = await get(`/register/${b.dataset.rep}`), t = s.totals, g = s.register;
    modal({ title: `Raporti i arkës #${g.id}`, wide: true, body: html`<p class="mut" style="margin:0">${dateTime(g.opened_at)} – ${g.closed_at ? dateTime(g.closed_at) : 'e hapur'} · ${g.opened_by_name}${g.closed_by_name ? ` → ${g.closed_by_name}` : ''}</p>
      ${s.by_method.map(m => html`<div class="row"><span>${m.name} (${m.count})</span><span class="grow"></span><span class="num">${money(m.sales - m.refunds)}</span></div>`)}
      <hr style="border-color:var(--line);width:100%">${[['Cash fillestar', t.opening], ['Shitje cash', t.cash_sales], ['Rimbursime cash', -t.cash_refunds], ['Futje', t.deposits], ['Nxjerrje', -t.withdrawals], ['Shpenzime cash', -t.cash_expenses], ['Blerje nga arka', -t.purchases_cash], ['Cash i pritshëm', t.expected_cash]].map(([k, v]) => html`<div class="row"><span>${k}</span><span class="grow"></span><span class="num">${money(v)}</span></div>`)}
      ${g.counted_cash != null ? html`<div class="row"><b>Numëruar</b><span class="grow"></span><b class="num">${money(g.counted_cash)}</b></div><div class="row"><b>Diferenca</b><span class="grow"></span><b class="num ${g.difference < 0 ? 'neg' : ''}">${money(g.difference)}</b></div>` : ''}
      ${g.notes ? html`<p class="mut">${g.notes}</p>` : ''}`, actions: [{ label: 'Printo', onClick: () => { window.print(); return false; } }, { label: 'Mbyll', cls: 'pri' }] });
  }));
  function moveModal(type) {
    const m = modal({ title: type === 'deposit' ? 'Futje parash në arkë' : 'Nxjerrje parash nga arka', body: html`<label class="f">Shuma<input name="amount" type="number" min="0" step="any" inputmode="decimal"></label><label class="f">Arsyeja<input name="reason" maxlength="200" placeholder="${type === 'deposit' ? 'p.sh. kusur shtesë' : 'p.sh. derdhje në bankë'}"></label>`,
      actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => { const f = formData(m.el); if (!(f.amount > 0) || f.reason.length < 3) { toast('Plotësoni shumën dhe arsyen.', 'warn'); return false; } await post('/register/movements', { type, ...f }); toast('U regjistrua.', 'ok'); draw(); } }] });
  }
  function expenseModal(methods, cats) {
    const m = modal({ title: 'Shpenzim', body: html`<div class="grid2"><label class="f">Kategoria<select name="category">${cats.map(c => html`<option>${c}</option>`)}</select></label><label class="f">Shuma<input name="amount" type="number" min="0" step="any" inputmode="decimal"></label></div>
      <label class="f">Përshkrimi<input name="description" maxlength="200"></label><label class="f">Paguar me<select name="method_id">${methods.map(x => html`<option value="${x.id}">${x.name}</option>`)}</select></label>`,
    actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => { const f = formData(m.el); if (!(f.amount > 0)) { toast('Shkruani shumën.', 'warn'); return false; } await post('/expenses', { category: f.category, amount: f.amount, description: f.description || undefined, method_id: +f.method_id }); toast('Shpenzimi u regjistrua.', 'ok'); draw(); } }] });
  }
  function closeModal(cur) {
    const exp = cur.totals.expected_cash;
    const m = modal({ title: 'Mbyll arkën', body: html`<div class="paybig"><span class="mut">Cash i pritshëm</span><b>${money(exp)}</b></div>
      <label class="f">Cash i numëruar realisht<input name="counted_cash" type="number" min="0" step="any" inputmode="decimal"></label>
      <div class="change" id="diff"></div>${cur.open_orders ? html`<p class="tag warn" style="margin:0">Kujdes: ${cur.open_orders} tavolina janë ende të hapura pa paguar.</p>` : ''}
      <label class="f">Shënim<input name="notes" maxlength="300"></label>`,
    actions: [{ label: 'Anulo' }, { label: 'Mbyll arkën', cls: 'pri', onClick: async () => {
      const f = formData(m.el); if (f.counted_cash == null) { toast('Shkruani shumën e numëruar.', 'warn'); return false; }
      if (cur.open_orders && !(await confirmDialog(`Ka ${cur.open_orders} tavolina të hapura. Ta mbyll arkën gjithsesi?`, { label: 'Mbylle' }))) return false;
      const r = await post('/register/close', { counted_cash: f.counted_cash, notes: f.notes || undefined, force: true });
      toast(`Arka u mbyll. Diferenca: ${money(r.register.difference)}`, r.register.difference ? 'warn' : 'ok', 7000); draw();
    } }] });
    if (device.touch) numpad($('[name=counted_cash]', m.el));
    $('[name=counted_cash]', m.el).addEventListener('input', e => { const d = Number(e.target.value) - exp; $('#diff', m.el).innerHTML = e.target.value === '' ? '' : html`Diferenca: <span class="${d < 0 ? 'neg' : d > 0 ? 'up' : ''}">${money(d)}</span>${d < 0 ? ' (mungesë)' : d > 0 ? ' (tepricë)' : ' ✓'}`.s; });
  }
  await draw();
  void raw; void state;
  return onEvent(t => { if (['register', 'payments', 'reconnect'].includes(t) && el.isConnected && !document.querySelector('.modal-bg')) draw(); });
}
