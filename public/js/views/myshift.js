import { get, post, onEvent } from '../api.js';
import { html, $, money, table, time, dateTime, since, confirmDialog, toast } from '../ui.js';
import { state } from '../app.js';

export async function render(el) {
  const draw = async () => {
    const d = await get('/reports/me');
    if (!el.isConnected) return;
    el.innerHTML = html`<div class="vhead"><h1>Turni im</h1>${d.shift && !d.shift.ended_at ? html`<button class="btn pri" id="endsh">Mbyll turnin</button>` : html`<button class="btn ok" id="startsh">Fillo turnin</button>`}</div>
      <p class="mut" style="margin-top:-8px">${d.shift ? (d.shift.ended_at ? `Turni i fundit: ${dateTime(d.shift.started_at)} – ${time(d.shift.ended_at)}` : `Në turn që nga ${time(d.shift.started_at)} (${since(d.shift.started_at)})`) : 'Nuk keni turn të hapur.'}</p>
      ${d.handover && d.handover.payments_count ? html`<div class="card" style="margin-bottom:14px;border-color:var(--acc)"><div class="row"><span>Para cash për t'i dorëzuar pronarit / menaxherit</span><span class="grow"></span><b style="font-size:26px" class="num">${money(d.handover.expected_cash)}</b></div>
        <div class="mut small">${d.handover.payments_count} pagesa${d.handover.last_handover_at ? ` pas dorëzimit të ${dateTime(d.handover.last_handover_at)}` : ''}${d.handover.card_total ? ` · me kartë ${money(d.handover.card_total)} (nuk dorëzohet)` : ''}</div></div>` : ''}
      <div class="kpis"><div class="kpi hero"><span>Shitjet e tavolinave të mia</span><b>${money(d.as_waiter.amount)}</b><small>${d.as_waiter.orders} porosi të paguara</small></div>
        <div class="kpi"><span>Arkëtuar nga unë · cash</span><b>${money(d.as_cashier.cash)}</b><small>${d.as_cashier.payments} pagesa</small></div>
        <div class="kpi"><span>Arkëtuar nga unë · kartë</span><b>${money(d.as_cashier.card)}</b></div>
        <div class="kpi"><span>Tavolina të hapura</span><b>${d.open_orders.length}</b><small>${money(d.open_orders.reduce((a, o) => a + o.total, 0))}</small></div></div>
      <h2 style="margin:8px 0 12px">Tavolinat e mia të hapura</h2><div class="card flat">${table([{ h: 'Tavolina', k: 'table_label' }, { h: 'Hapur', r: o => `${time(o.opened_at)} (${since(o.opened_at)})` }, { h: 'Statusi', r: o => html`<span class="tag ${o.status === 'awaiting_payment' ? 'info' : 'bad'}">${o.status === 'awaiting_payment' ? 'Pret pagesën' : 'E zënë'}</span>` }, { h: 'Totali', cls: 'num', r: o => money(o.total) }], d.open_orders, { empty: 'Asnjë tavolinë e hapur.' })}</div>
      <h2 style="margin:24px 0 12px">Të paguara në këtë turn</h2><div class="card flat">${table([{ h: 'Ora', r: o => time(o.closed_at) }, { h: 'Porosia', k: 'code' }, { h: 'Tavolina', k: 'table_label' }, { h: 'Totali', cls: 'num', r: o => money(o.total) }], d.recent, { empty: 'Ende asnjë.' })}</div>`;
    $('#endsh', el)?.addEventListener('click', async () => {
      let msg = d.open_orders.length ? `Keni ${d.open_orders.length} tavolina të hapura. Ato mbeten të zëna derisa të paguhen. Ta mbyllni turnin dhe të dilni?` : 'Ta mbyllni turnin dhe të dilni?';
      if (d.handover && d.handover.expected_cash > 0) msg = `Dorëzoni ${money(d.handover.expected_cash)} cash te pronari ose menaxheri. ` + msg;
      if (!(await confirmDialog(msg, { label: 'Mbyll turnin' }))) return;
      await post('/auth/logout', { end_shift: true }); location.hash = ''; location.reload();
    });
    $('#startsh', el)?.addEventListener('click', async () => { await post('/auth/shift/start'); toast('Turni filloi.', 'ok'); draw(); });
  };
  await draw();
  void state;
  return onEvent(t => { if (['tables', 'payments', 'register', 'reconnect'].includes(t) && el.isConnected) draw(); });
}
