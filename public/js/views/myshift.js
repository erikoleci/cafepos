import { get, post, onEvent } from '../api.js';
import { html, $, money, table, time, dateTime, since, confirmDialog, toast, modal, formData, numpad, device } from '../ui.js';
import { state, can } from '../app.js';

// Kamarieri i fundit e mbyll arkën: numëron paratë pa e parë shumën e pritshme.
function closeRegisterModal(done) {
  let needReason = false;
  const m = modal({ title: 'Mbyll arkën e ditës', body: html`<p class="mut" style="margin:0">Numëroni <b>të gjitha</b> paratë cash në arkë dhe shkruani shumën. Pronari e sheh raportin kur të hyjë.</p>
    <label class="f">Cash i numëruar<input name="counted_cash" type="number" min="0" step="any" inputmode="decimal"></label>
    <p class="tag warn hide" id="cr-msg" style="margin:0;white-space:normal"></p>
    <label class="f hide" id="cr-why">Arsyeja e diferencës<input name="notes" maxlength="300" placeholder="p.sh. u dha kusur gabim, u pagua furnitori…"></label>`,
  actions: [{ label: 'Anulo' }, { label: 'Mbyll arkën', cls: 'pri', onClick: async () => {
    const f = formData(m.el);
    if (f.counted_cash == null) { toast('Shkruani shumën e numëruar.', 'warn'); return false; }
    if (needReason && (!f.notes || f.notes.trim().length < 3)) { toast('Shkruani arsyen.', 'warn'); return false; }
    try {
      const r = await post('/register/close', { counted_cash: f.counted_cash, notes: f.notes || undefined });
      toast(r.register.matched ? 'Arka u mbyll. Shuma përputhet.' : 'Arka u mbyll. Diferenca dhe arsyeja iu dërguan pronarit.', r.register.matched ? 'ok' : 'warn', 7000);
      done();
    } catch (e) {
      if (e.data?.need_reason) {
        needReason = true;
        $('#cr-msg', m.el).textContent = e.message; $('#cr-msg', m.el).classList.remove('hide'); $('#cr-why', m.el).classList.remove('hide');
        $('[name=notes]', m.el).focus();
      } else toast(e.message, 'bad', 7000);
      return false;
    }
  } }] });
  if (device.touch) numpad($('[name=counted_cash]', m.el));
}

export async function render(el) {
  const draw = async () => {
    const canClose = can('register.close') && !can('register.operate');
    const [d, reg] = await Promise.all([get('/reports/me'), canClose ? get('/register/current').catch(() => ({ open: false })) : { open: false }]);
    if (!el.isConnected) return;
    el.innerHTML = html`<div class="vhead"><h1>Turni im</h1>${d.shift && !d.shift.ended_at ? html`<button class="btn pri" id="endsh">Mbyll turnin</button>` : html`<button class="btn ok" id="startsh">Fillo turnin</button>`}</div>
      <p class="mut" style="margin-top:-8px">${d.shift ? (d.shift.ended_at ? `Turni i fundit: ${dateTime(d.shift.started_at)} – ${time(d.shift.ended_at)}` : `Në turn që nga ${time(d.shift.started_at)} (${since(d.shift.started_at)})`) : 'Nuk keni turn të hapur.'}</p>
      ${d.handover && d.handover.payments_count ? html`<div class="card" style="margin-bottom:14px;border-color:var(--acc)"><div class="row"><span>Para cash për t'i dorëzuar pronarit / menaxherit</span><span class="grow"></span><b style="font-size:26px" class="num">${money(d.handover.expected_cash)}</b></div>
        <div class="mut small">${d.handover.payments_count} pagesa${d.handover.last_handover_at ? ` pas dorëzimit të ${dateTime(d.handover.last_handover_at)}` : ''}${d.handover.card_total ? ` · me kartë ${money(d.handover.card_total)} (nuk dorëzohet)` : ''}</div></div>` : ''}
      ${canClose && reg.open ? html`<div class="card" style="margin-bottom:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div class="grow"><b>Arka e ditës është e hapur</b><div class="mut small">Nëse jeni i fundit në darkë: paguani/mbyllni tavolinat, numëroni paratë dhe mbylleni arkën.</div></div><button class="btn" id="closereg">Mbyll arkën</button></div>` : ''}
      <div class="kpis"><div class="kpi hero"><span>Shitjet e tavolinave të mia</span><b>${money(d.as_waiter.amount)}</b><small>${d.as_waiter.orders} porosi të paguara</small></div>
        <div class="kpi"><span>Arkëtuar nga unë · cash</span><b>${money(d.as_cashier.cash)}</b><small>${d.as_cashier.payments} pagesa</small></div>
        <div class="kpi"><span>Arkëtuar nga unë · kartë</span><b>${money(d.as_cashier.card)}</b></div>
        <div class="kpi"><span>Tavolina të hapura</span><b>${d.open_orders.length}</b><small>${money(d.open_orders.reduce((a, o) => a + o.total, 0))}</small></div></div>
      <h2 style="margin:8px 0 12px">Tavolinat e mia të hapura</h2><div class="card flat">${table([{ h: 'Tavolina', k: 'table_label' }, { h: 'Hapur', r: o => `${time(o.opened_at)} (${since(o.opened_at)})` }, { h: 'Çfarë porositi', r: o => html`<span class="small" style="white-space:normal">${o.items || '—'}</span>` }, { h: 'Statusi', r: o => html`<span class="tag ${o.status === 'awaiting_payment' ? 'info' : 'bad'}">${o.status === 'awaiting_payment' ? 'Pret pagesën' : 'E zënë'}</span>` }, { h: 'Totali', cls: 'num', r: o => money(o.total) }], d.open_orders, { empty: 'Asnjë tavolinë e hapur.' })}</div>
      <h2 style="margin:24px 0 12px">Të paguara në këtë turn</h2><div class="card flat">${table([{ h: 'Ora', r: o => time(o.closed_at) }, { h: 'Porosia', k: 'code' }, { h: 'Tavolina', k: 'table_label' }, { h: 'Çfarë porositi', r: o => html`<span class="small" style="white-space:normal">${o.items || '—'}</span>` }, { h: 'Totali', cls: 'num', r: o => money(o.total) }], d.recent, { empty: 'Ende asnjë.' })}</div>`;
    $('#endsh', el)?.addEventListener('click', async () => {
      let msg = d.open_orders.length ? `Keni ${d.open_orders.length} tavolina të hapura. Ato mbeten të zëna derisa të paguhen. Ta mbyllni turnin dhe të dilni?` : 'Ta mbyllni turnin dhe të dilni?';
      if (d.handover && d.handover.expected_cash > 0) msg = `Dorëzoni ${money(d.handover.expected_cash)} cash te pronari ose menaxheri. ` + msg;
      if (!(await confirmDialog(msg, { label: 'Mbyll turnin' }))) return;
      await post('/auth/logout', { end_shift: true }); location.hash = ''; location.reload();
    });
    $('#closereg', el)?.addEventListener('click', () => closeRegisterModal(draw));
    $('#startsh', el)?.addEventListener('click', async () => { await post('/auth/shift/start'); toast('Turni filloi.', 'ok'); draw(); });
  };
  await draw();
  void state;
  return onEvent(t => { if (['tables', 'payments', 'register', 'reconnect'].includes(t) && el.isConnected) draw(); });
}
