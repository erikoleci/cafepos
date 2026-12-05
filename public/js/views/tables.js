import { get, post, patch, onEvent } from '../api.js';
import { html, raw, $, $$, esc, icon, toast, modal, confirmDialog, money, time, dateTime, since, uuid, numpad, device } from '../ui.js';
import { state, can, logoutNow } from '../app.js';
import { printInvoice, showInvoice } from '../receipt.js';

const ST = { available: 'E lirë', in_progress: 'Porosi në proces', occupied: 'E zënë', awaiting_payment: 'Pret pagesën', reserved: 'E rezervuar' };
const TAG = { available: 'ok', in_progress: 'warn', occupied: 'bad', awaiting_payment: 'info', reserved: 'res' };
let data = { sectors: [], tables: [] }, filter = 'all', reserveMode = false, root = null;

export async function render(el, { arg } = {}) {
  root = el; reserveMode = false;
  await load();
  const off = onEvent(t => { if ((t === 'tables' || t === 'register' || t === 'reconnect') && root?.isConnected) load(); });
  if (arg === 'new') pickFreeTable();
  return () => { off(); root = null; };
}

let regOpen = true;
async function load() {
  const canOpenReg = can('register.open', 'register.operate');
  const [d, reg] = await Promise.all([get('/tables'), canOpenReg ? get('/register/current').catch(() => ({ open: true })) : { open: true }]);
  data = d; regOpen = !!reg.open;
  draw();
}
// Arka e mbyllur: kamarieri i mëngjesit e hap vetë me cash-in fillestar; pastaj arkëton normalisht
function openRegisterModal(after) {
  const m = modal({ title: 'Hap arkën', body: html`<p style="margin:0">Arka është e mbyllur. Numëroni paratë që janë në sirtar (kusuri) dhe shkruani shumën.</p>
    <label class="f">Cash fillestar<input name="opening" type="number" min="0" step="any" inputmode="decimal" placeholder="p.sh. 3000"></label>
    <p class="mut small" style="margin:0">Mbyllja e arkës dhe diferenca bëhen nga pronari.</p>`,
  actions: [{ label: 'Anulo' }, { label: 'Hap arkën', cls: 'pri', onClick: async () => {
    const v = $('[name=opening]', m.el).value;
    if (v === '' || Number(v) < 0) { toast('Shkruani cash-in fillestar (0 nëse sirtari është bosh).', 'warn'); return false; }
    try { await post('/register/open', { opening_cash: Number(v) }); }
    catch (e) { if (!/tashmë e hapur/.test(e.message)) throw e; }
    regOpen = true; toast('Arka u hap. Mund të arkëtoni.', 'ok');
    if (root) draw();
    if (after) setTimeout(after, 50);
  } }] });
  if (device.touch) numpad($('[name=opening]', m.el), { quick: [0, 1000, 2000, 3000, 5000] });
}
function draw() {
  if (!root) return;
  const mine = data.tables.filter(t => t.mine).length;
  const counts = Object.fromEntries(Object.keys(ST).map(k => [k, data.tables.filter(t => t.status === k).length]));
  root.innerHTML = html`<div class="vhead"><h1>Tavolinat</h1>
    <div class="seg"><button data-f="all" class="${filter === 'all' ? 'on' : ''}">Të gjitha</button><button data-f="mine" class="${filter === 'mine' ? 'on' : ''}">Të miat (${mine})</button><button data-f="busy" class="${filter === 'busy' ? 'on' : ''}">Të zëna</button></div>
    ${can('tables.reserve') && state.reservations ? html`<button class="btn ${reserveMode ? 'pri' : ''}" id="resv">${reserveMode ? 'Mbaro rezervimet' : 'Rezervo'}</button>` : ''}
    ${can('tables.open') ? html`<button class="btn ok" id="newo">${icon('plus')} Porosi e re</button>` : ''}</div>
    <div class="legend" style="margin-bottom:18px">${Object.keys(ST).filter(k => k !== 'reserved' || state.reservations).map(k => html`<span class="tag ${TAG[k]}"><i class="dot"></i>${ST[k]} · ${counts[k]}</span>`)}</div>
    ${!regOpen ? html`<div class="card" style="margin:-4px 0 16px;border-color:var(--warn,#e0a030);display:flex;gap:12px;align-items:center;flex-wrap:wrap"><b class="grow">Arka është e mbyllur: hapeni para se të merrni pagesa.</b><button class="btn pri lg" id="openreg">${icon('cash')} Hap arkën</button></div>` : ''}
    ${reserveMode ? html`<p class="tag res" style="margin:-6px 0 16px">Prekni një tavolinë të lirë për ta rezervuar ose një të rezervuar për ta liruar.</p>` : ''}
    ${data.sectors.map(s => sectorHtml(s))}`;
  $$('[data-f]', root).forEach(b => b.addEventListener('click', () => { filter = b.dataset.f; draw(); }));
  $('#resv', root)?.addEventListener('click', () => { reserveMode = !reserveMode; draw(); });
  $('#newo', root)?.addEventListener('click', pickFreeTable);
  $('#openreg', root)?.addEventListener('click', () => openRegisterModal());
  $$('[data-t]', root).forEach(b => b.addEventListener('click', () => onTable(data.tables.find(t => t.id === +b.dataset.t))));
}
function sectorHtml(s) {
  let ts = data.tables.filter(t => t.sector_id === s.id);
  const total = ts.length, busy = ts.filter(t => t.order_id).length;
  if (filter === 'mine') ts = ts.filter(t => t.mine);
  if (filter === 'busy') ts = ts.filter(t => t.order_id);
  const layout = filter === 'all' && ts.length && ts.every(t => t.pos_x != null && t.pos_y != null);
  const cols = layout ? Math.max(...ts.map(t => t.pos_x)) + 1 : 0;
  return html`<section class="sector"><div class="sector-h"><h2>${s.name}</h2><span class="mut small">${busy} të zëna nga ${total}</span></div>
    ${ts.length ? html`<div class="floor ${layout ? 'layout' : ''}" style="${layout ? `--cols:${cols}` : ''}">${ts.map(t => tableHtml(t, layout))}</div>` : html`<div class="mut small">Asnjë tavolinë.</div>`}</section>`;
}
function tableHtml(t, layout) {
  const locked = t.order_id && !t.mine && !can('orders.edit_any', 'payments.process', 'orders.view_all');
  const pos = layout ? `grid-column:${t.pos_x + 1};grid-row:${t.pos_y + 1}` : '';
  return html`<button class="tbl ${t.status} ${t.mine ? 'mine' : ''} ${locked ? 'locked' : ''}" data-t="${t.id}" style="${pos}" aria-label="Tavolina ${t.number}, ${ST[t.status]}">
    <span class="cap">${t.capacity} vende</span>
    <span class="n">${t.number}</span>
    ${t.order_id ? html`<span><span class="tot">${money(t.total)}</span><span class="meta">${t.waiter_name} · ${since(t.opened_at)}</span></span>` : t.reserved ? html`<span class="meta">${t.reserved_note || 'Rezervuar'}</span>` : html`<span></span>`}
    <span class="st"><i class="dot"></i>${ST[t.status]}${t.pending ? ` · ${t.pending} pa dërguar` : ''}</span></button>`;
}

async function onTable(t) {
  if (!t) return;
  if (reserveMode) {
    if (t.order_id) return toast('Tavolina është e zënë.', 'warn');
    if (t.reserved) { await post(`/tables/${t.id}/reserve`, { reserved: false }).catch(e => toast(e.message, 'bad')); return load(); }
    modal({ title: `Rezervo tavolinën ${t.number}`, body: html`<label class="f">Shënim (emri, ora)<input name="note" maxlength="120" placeholder="p.sh. Arben, ora 20:00"></label>`,
      actions: [{ label: 'Anulo' }, { label: 'Rezervo', cls: 'pri', onClick: async m => { await post(`/tables/${t.id}/reserve`, { reserved: true, note: $('[name=note]', m.el).value.trim() }); load(); } }] });
    return;
  }
  if (t.order_id) {
    if (!t.mine && !can('orders.edit_any', 'payments.process', 'orders.view_all')) return toast(`E zënë nga ${t.waiter_name}. Vetëm ai ose menaxheri mund ta hapë.`, 'warn');
    return openPos(t.order_id);
  }
  if (!can('tables.open')) return toast('Nuk keni leje të hapni tavolina.', 'warn');
  if (t.reserved && !(await confirmDialog(`Tavolina ${t.number} është e rezervuar (${t.reserved_note || 'pa shënim'}). Ta hapni gjithsesi?`, { label: 'Hape' }))) return;
  try { const o = await post('/orders', { table_id: t.id }); openPos(o.id, o); }
  catch (e) { toast(e.message, 'bad'); load(); }
}
async function pickFreeTable() {
  const d = await get('/tables');
  const free = d.tables.filter(t => !t.order_id);
  modal({ title: 'Porosi e re — zgjidhni tavolinën', wide: true, body: html`${d.sectors.map(s => html`<h4>${s.name}</h4><div class="floor">${free.filter(t => t.sector_id === s.id).map(t => html`<button class="tbl ${t.status}" data-pick="${t.id}" style="min-height:80px"><span class="n">${t.number}</span><span class="st"><i class="dot"></i>${ST[t.status]}</span></button>`)}</div>`)}
    ${free.length ? '' : html`<div class="empty">Të gjitha tavolinat janë të zëna.</div>`}` });
  $$('[data-pick]').forEach(b => b.addEventListener('click', async () => {
    b.closest('.modal-bg').remove();
    const t = free.find(x => x.id === +b.dataset.pick);
    try { const o = await post('/orders', { table_id: t.id }); openPos(o.id, o); } catch (e) { toast(e.message, 'bad'); load(); }
  }));
}

// =================== Ekrani i porosisë ===================
let P = null; // { order, products, cats, cat, search, tab, el, off }
export async function openPos(orderId, preloaded) {
  closePos();
  const el = document.createElement('div'); el.className = 'pos'; el.dataset.tab = 'menu';
  document.body.append(el);
  P = { el, order: preloaded || null, products: [], cats: [], cat: null, search: '', tab: 'menu' };
  el.innerHTML = html`<div class="pos-top"><span class="mut">Duke u ngarkuar…</span></div>`;
  try {
    const [order, products, cats] = await Promise.all([preloaded ? preloaded : get(`/orders/${orderId}`), get('/products'), get('/categories')]);
    Object.assign(P, { order, products, cats: cats.filter(c => c.active && products.some(p => p.category_id === c.id)) });
    P.cat = P.cats[0]?.id;
    // tavolinë që ka porosi: në telefon hapet te Fatura, që kamarieri të shohë çfarë është porositur
    if (order.items.some(i => i.status !== 'void')) P.tab = 'bill';
  } catch (e) { toast(e.message, 'bad'); return closePos(); }
  P.off = onEvent(async (t, d) => {
    if (!P) return;
    if (t === 'menu') { P.products = await get('/products'); drawPos(); }
    if ((t === 'tables' && d.order_id === P.order.id) || t === 'reconnect') {
      const o = await get(`/orders/${P.order.id}`).catch(() => null);
      if (!o || !P) return;
      if (['paid', 'void'].includes(o.status) && !P.paying) { toast(o.status === 'paid' ? `${o.table_label} u pagua.` : `${o.table_label} u anulua.`, 'info'); return closePos(); }
      if (o.version !== P.order.version) { P.order = o; drawPos(); }
    }
  });
  drawPos();
}
function closePos() {
  if (!P) return;
  P.off && P.off(); P.el.remove(); P = null;
  if (root?.isConnected) load();
}
const editable = () => P && ['open', 'awaiting_payment'].includes(P.order.status) && (can('orders.edit_any') || (P.order.waiter_id === state.me.id && can('orders.edit_own')));

function drawPos() {
  if (!P) return;
  const o = P.order, ed = editable();
  const q = P.search.toLowerCase();
  const list = P.products.filter(p => (q ? p.name.toLowerCase().includes(q) : p.category_id === P.cat));
  const counts = {}; o.items.filter(i => i.status !== 'void').forEach(i => { counts[i.product_id] = (counts[i.product_id] || 0) + i.quantity; });
  const pending = o.items.filter(i => i.status === 'pending');
  const active = o.items.filter(i => i.status !== 'void');
  const voided = o.items.filter(i => i.status === 'void');
  P.el.dataset.tab = P.tab;
  P.el.innerHTML = html`
  <div class="pos-top">
    <button class="btn ghost icon" id="pback" aria-label="Kthehu">${icon('back')}</button>
    <div><h2>${o.table_label}</h2><div class="mut small">${o.code} · ${o.waiter_name} · hapur ${time(o.opened_at)}</div></div>
    <span class="grow"></span>
    ${o.status === 'awaiting_payment' ? html`<span class="tag info">Pret pagesën</span>` : ''}
    ${!ed ? html`<span class="tag warn">Vetëm shikim</span>` : ''}
    <button class="btn ghost" id="pmore">Më shumë</button>
  </div>
  <div class="cats">${P.cats.map(c => html`<button data-c="${c.id}" class="${!q && c.id === P.cat ? 'on' : ''}">${c.name}</button>`)}</div>
  <div class="prods">
    <div class="search"><input id="psearch" placeholder="Kërko produkt…" value="${P.search}" autocomplete="off"></div>
    ${ed ? '' : html`<p class="mut small">Kjo tavolinë është e ${o.waiter_name}. Mund ta shikoni${can('payments.process') ? ' dhe ta arkëtoni' : ''}, por jo ta ndryshoni.</p>`}
    <div class="pgrid">${list.map(p => html`<button class="prod ${p.image ? 'img' : ''} ${!p.available || !ed ? 'na' : ''}" data-p="${p.id}" ${!p.available || !ed ? raw('disabled') : ''}>
      ${p.image ? html`<img src="${p.image}" alt=""><span class="pb"><span class="pn">${p.name}</span><span class="pp">${money(p.price)}</span></span>` : html`<span class="pn">${p.name}</span><span class="pp">${money(p.price)}</span>`}
      ${!p.available ? html`<span class="tag bad stk">Mbaroi</span>` : p.track_stock && p.recipe.some(r => r.stock <= 0) ? html`<span class="tag warn stk">Pa stok</span>` : ''}
      ${counts[p.id] ? html`<span class="qbadge">${counts[p.id]}</span>` : ''}</button>`)}</div>
    ${list.length ? '' : html`<div class="empty">Asnjë produkt.</div>`}
  </div>
  <aside class="ticket">
    <div class="ticket-h"><h3 style="margin:0">Fatura</h3><span class="grow"></span><span class="mut small">${active.reduce((a, i) => a + i.quantity, 0)} artikuj</span></div>
    <div class="lines">
      ${active.length ? '' : html`<div class="empty">Prekni produktet për t’i shtuar.<br><span class="small">Çdo artikull ruhet menjëherë.</span></div>`}
      ${active.map(i => lineHtml(i, ed))}
      ${voided.length ? html`<details style="margin-top:10px"><summary class="mut small" style="cursor:pointer;padding:6px 8px">${voided.length} të anuluar</summary>${voided.map(i => html`<div class="ln void"><span class="nm">${i.quantity}× ${i.name}</span><span class="amt">${money(i.unit_price * i.quantity)}</span><span class="sub">${i.void_reason || ''}</span></div>`)}</details>` : ''}
    </div>
    <div class="ticket-f">
      ${o.paid > 0 ? html`<div class="totline"><span class="mut">Paguar</span><span class="num up">${money(o.paid)}</span></div>` : ''}
      <div class="totline"><span class="mut">${o.paid > 0 ? 'Mbetet' : 'Totali'}</span><b>${money(o.paid > 0 ? o.remaining : o.total)}</b></div>
      ${state.tax?.enabled && o.tax_amount ? html`<div class="mut small" style="margin-top:-8px">përfshirë ${state.tax.label} ${money(o.tax_amount)}</div>` : ''}
      <div class="grid2">
        ${ed && pending.length ? html`<button class="btn pri lg" id="psend">${icon('send')} Dërgo (${pending.reduce((a, i) => a + i.quantity, 0)})</button>` : ed && o.status === 'open' && active.length ? html`<button class="btn lg" id="pbill">${icon('receipt')} Kërko faturën</button>` : html`<span></span>`}
        ${can('payments.process') && active.length ? html`<button class="btn ok lg" id="ppay">${icon('cash')} Paguaj</button>` : html`<span></span>`}
      </div>
    </div>
  </aside>
  <div class="pos-tabs"><button class="btn ${P.tab === 'menu' ? 'pri' : ''}" data-tab="menu">Menuja</button><button class="btn ${P.tab === 'bill' ? 'pri' : ''}" data-tab="bill">Fatura · ${money(o.total)}</button></div>`;

  $('#pback', P.el).addEventListener('click', leavePos);
  $('#pmore', P.el).addEventListener('click', moreMenu);
  $$('[data-c]', P.el).forEach(b => b.addEventListener('click', () => { P.cat = +b.dataset.c; P.search = ''; drawPos(); }));
  $$('[data-tab]', P.el).forEach(b => b.addEventListener('click', () => { P.tab = b.dataset.tab; drawPos(); }));
  const s = $('#psearch', P.el);
  s.addEventListener('input', () => { P.search = s.value; const pos = s.selectionStart; drawPos(); const n = $('#psearch', P.el); n.focus(); n.setSelectionRange(pos, pos); });
  $$('[data-p]', P.el).forEach(b => b.addEventListener('click', () => addItem(+b.dataset.p, b)));
  $$('[data-inc]', P.el).forEach(b => b.addEventListener('click', () => setQty(+b.dataset.inc, 1)));
  $$('[data-dec]', P.el).forEach(b => b.addEventListener('click', () => setQty(+b.dataset.dec, -1)));
  $$('[data-void]', P.el).forEach(b => b.addEventListener('click', () => voidItem(+b.dataset.void)));
  $('#psend', P.el)?.addEventListener('click', async () => { await act(`/orders/${o.id}/send`, 'Porosia u dërgua.'); quickLock(); });
  $('#pbill', P.el)?.addEventListener('click', () => act(`/orders/${o.id}/request-bill`, 'Fatura u kërkua.'));
  $('#ppay', P.el)?.addEventListener('click', payModal);
}
function lineHtml(i, ed) {
  const paid = i.paid_qty >= i.quantity;
  return html`<div class="ln ${i.status} ${paid ? 'paid' : ''}">
    <span class="nm">${i.status === 'pending' ? '' : `${i.quantity}× `}${i.name}</span><span class="amt">${money(i.unit_price * i.quantity)}</span>
    <span class="sub">${money(i.unit_price)}/copë${i.status === 'pending' ? ' · pa dërguar' : ` · ${time(i.sent_at)}`}${i.paid_qty && !paid ? ` · ${i.paid_qty} paguar` : ''}${i.note ? ` · ${i.note}` : ''}</span>
    ${ed && i.status === 'pending' ? html`<div class="ctl"><button class="btn sm icon" data-dec="${i.id}" aria-label="Pakëso">${icon('minus')}</button><span class="qty">${i.quantity}</span><button class="btn sm icon" data-inc="${i.id}" aria-label="Shto">${icon('plus')}</button></div>` : ''}
    ${ed && i.status === 'sent' && can('orders.void_item') && i.paid_qty < i.quantity ? html`<div class="ctl"><span class="grow"></span><button class="btn sm bad" data-void="${i.id}">Anulo</button></div>` : ''}
  </div>`;
}
async function run(fn) {
  try { const o = await fn(); if (o && o.id && P) { P.order = o; if (o.warning) toast(o.warning, 'warn', 6000); drawPos(); } return o; }
  catch (e) { toast(e.message, 'bad'); if (P) { P.order = await get(`/orders/${P.order.id}`).catch(() => P.order); drawPos(); } }
}
function addItem(pid, btn) { btn.disabled = true; run(() => post(`/orders/${P.order.id}/items`, { product_id: pid, quantity: 1 })); }
function setQty(itemId, d) {
  const it = P.order.items.find(i => i.id === itemId); const nq = it.quantity + d;
  if (nq <= 0) return run(() => post(`/orders/${P.order.id}/items/${itemId}/void`, {}));
  return run(() => patch(`/orders/${P.order.id}/items/${itemId}`, { quantity: nq }));
}
async function voidItem(itemId) {
  const it = P.order.items.find(i => i.id === itemId), max = it.quantity - it.paid_qty;
  modal({ title: `Anulo: ${it.name}`, body: html`<label class="f">Sasia për anulim<input name="q" type="number" min="1" max="${max}" value="${max}"></label><label class="f">Arsyeja (detyrueshme)<input name="r" maxlength="200" placeholder="p.sh. klienti ndërroi mendje"></label>`,
    actions: [{ label: 'Kthehu' }, { label: 'Anulo artikullin', cls: 'bad', onClick: async m => {
      const qn = +$('[name=q]', m.el).value, r = $('[name=r]', m.el).value.trim();
      if (!(qn >= 1 && qn <= max)) { toast(`Sasia 1–${max}.`, 'warn'); return false; }
      if (r.length < 3) { toast('Shkruani arsyen.', 'warn'); return false; }
      await run(() => post(`/orders/${P.order.id}/items/${itemId}/void`, { quantity: qn, reason: r }));
    } }] });
}
async function act(path, msg) { const o = await run(() => post(path)); if (o) toast(msg, 'ok'); }
async function leavePos() {
  if (!P) return;
  const pend = P.order.items.filter(i => i.status === 'pending').length;
  const empty = !P.order.items.some(i => i.status !== 'void');
  if (empty && editable() && can('orders.void_order')) {
    if (await confirmDialog('Tavolina nuk ka asnjë artikull. Ta mbyll (liroj)?', { label: 'Po, liroje' })) await post(`/orders/${P.order.id}/void`, { reason: 'Tavolinë bosh – u mbyll pa porosi' }).catch(e => toast(e.message, 'bad'));
    return closePos();
  }
  if (pend && editable()) {
    modal({ title: 'Artikuj pa dërguar', body: html`<p style="margin:0">Ka ${pend} artikuj që s’janë dërguar. Janë ruajtur në tavolinë.</p>`,
      actions: [{ label: 'Dil pa dërguar', onClick: () => closePos() }, { label: 'Dërgo dhe dil', cls: 'pri', onClick: async () => { await post(`/orders/${P.order.id}/send`); toast('Porosia u dërgua.', 'ok'); closePos(); } }] });
    return;
  }
  closePos();
}
function moreMenu() {
  const o = P.order, ed = editable();
  const items = [
    ['print', 'Printo parafaturën (jo tatimore)', () => printReceipt(o)],
    ed && o.status === 'awaiting_payment' && ['swap', 'Rihap porosinë (shto artikuj)', () => act(`/orders/${o.id}/reopen`, 'Porosia u rihap.')],
    (can('tables.transfer') || (can('tables.transfer_own') && o.waiter_id === state.me.id)) && ['swap', 'Kalo në tavolinë / kamarier tjetër', transferModal],
    can('orders.void_order') && o.paid <= 0 && ['trash', 'Anulo të gjithë porosinë', voidOrder],
  ].filter(Boolean);
  const m = modal({ title: o.table_label, body: html`<div class="col">${items.map(([ic, t], i) => html`<button class="btn" data-mi="${i}" style="justify-content:flex-start">${icon(ic)} ${t}</button>`)}</div>
    ${o.invoices?.length ? html`<h4>Faturat</h4>${o.invoices.map(i => html`<div class="row small"><span>${i.kind === 'corrective' ? 'Korrigjuese ' : ''}<b>${i.inv_num}</b></span><span class="tag ${FST[i.status][1]}">${FST[i.status][0]}</span><span class="grow"></span><b>${money(i.total)}</b><button class="btn sm" data-ri="${i.id}">Printo</button></div>`)}` : ''}
    ${o.payments.length ? html`<h4>Pagesat</h4>${o.payments.map(p => html`<div class="row small"><span>${time(p.created_at)} · ${p.method} · ${p.cashier}</span><span class="grow"></span><b>${money(p.amount)}</b>${p.refunded ? html`<span class="tag bad">−${money(p.refunded)}</span>` : ''}</div>`)}` : ''}` });
  $$('[data-mi]', m.el).forEach(b => b.addEventListener('click', () => { m.close(); items[+b.dataset.mi][2](); }));
  $$('[data-ri]', m.el).forEach(b => b.addEventListener('click', () => printInvoice(+b.dataset.ri)));
}
async function voidOrder() {
  const r = await confirmDialog(`Të anulohet e gjithë porosia e ${P.order.table_label} (${money(P.order.total)})? Tavolina lirohet.`, { title: 'Anulo porosinë', danger: true, reason: true, label: 'Anulo porosinë' });
  if (!r) return;
  try { await post(`/orders/${P.order.id}/void`, { reason: r }); toast('Porosia u anulua.', 'ok'); closePos(); } catch (e) { toast(e.message, 'bad'); }
}
async function transferModal() {
  const o = P.order;
  const [tb, emps] = await Promise.all([get('/tables'), can('tables.transfer') ? get('/employees').catch(() => []) : []]);
  const free = tb.tables.filter(t => !t.order_id);
  const secName = id => tb.sectors.find(s => s.id === id)?.name || '';
  modal({ title: `Kalo ${o.table_label}`, body: html`
    <label class="f">Tavolina e re<select name="table_id"><option value="">— e njëjta tavolinë —</option>${free.map(t => html`<option value="${t.id}">${secName(t.sector_id)} ${t.number}${t.reserved ? ' (rezervuar)' : ''}</option>`)}</select></label>
    ${can('tables.transfer') ? html`<label class="f">Kamarieri<select name="waiter_id">${emps.filter(e => e.active).map(e => html`<option value="${e.id}" ${e.id === o.waiter_id ? raw('selected') : ''}>${e.full_name || e.username}</option>`)}</select></label>` : ''}
    <label class="f">Arsyeja (opsionale)<input name="reason" maxlength="200"></label>`,
  actions: [{ label: 'Anulo' }, { label: 'Kalo', cls: 'pri', onClick: async m => {
    const t = $('[name=table_id]', m.el).value, w = $('[name=waiter_id]', m.el)?.value;
    const body = { reason: $('[name=reason]', m.el).value.trim() || undefined };
    if (t) body.table_id = +t; if (w && +w !== o.waiter_id) body.waiter_id = +w;
    if (!body.table_id && !body.waiter_id) { toast('Nuk ndryshuat asgjë.', 'warn'); return false; }
    const n = await post(`/orders/${o.id}/transfer`, body); P.order = n; drawPos(); toast(`U kalua te ${n.table_label}.`, 'ok');
  } }] });
}

// ---------- Pagesa ----------
async function payModal() {
  if (can('register.open', 'register.operate')) {
    const reg = await get('/register/current').catch(() => ({ open: true }));
    if (!reg.open) return openRegisterModal(payModal);
  }
  const methods = (await get('/payment-methods')).filter(m => m.active);
  const o = P.order;
  if (o.total <= 0 && o.items.some(i => i.status !== 'void')) {
    // porosi 0 L (p.sh. kafe stafi): mbyllet pa pagesë
    if (!(await confirmDialog(`${o.table_label}: totali është 0 L (p.sh. kafe stafi). Ta mbyll pa pagesë?`, { label: 'Mbyll me 0 L' }))) return;
    try { afterPay(await post(`/orders/${o.id}/pay`, { method_id: methods[0]?.id, idempotency_key: uuid() })); } catch (e) { toast(e.message, 'bad'); }
    return;
  }
  P.paying = true;
  let method = methods[0]?.id, mode = 'all', parts = 2, sel = {}, key = uuid();
  const unpaid = o.items.filter(i => i.status !== 'void' && i.paid_qty < i.quantity);
  const factor = state.tax?.enabled && !state.tax?.included ? 1 + state.tax.rate / 100 : 1;
  const amountNow = () => {
    if (mode === 'all') return o.remaining;
    if (mode === 'split') return Math.min(o.remaining, Math.ceil((o.remaining / parts) * 100) / 100);
    if (mode === 'items') return Math.min(o.remaining, Math.round(unpaid.reduce((a, i) => a + (sel[i.id] || 0) * i.unit_price, 0) * factor * 100) / 100);
    return Number($('[name=custom]', m.el)?.value || 0);
  };
  const isCash = () => methods.find(x => x.id === method)?.is_cash;
  const body = () => html`<div class="paybox">
    <div class="paybig"><span class="mut">Për t’u paguar</span><b id="pamt">${money(amountNow())}</b></div>
    <div class="seg">${[['all', 'E gjitha'], ['items', 'Sipas artikujve'], ['split', 'Ndaj në pjesë'], ['custom', 'Shumë tjetër']].map(([k, t]) => html`<button data-mode="${k}" class="${mode === k ? 'on' : ''}">${t}</button>`)}</div>
    ${mode === 'split' ? html`<div class="row"><span>Numri i personave</span><button class="btn sm icon" id="pm">${icon('minus')}</button><b style="min-width:24px;text-align:center">${parts}</b><button class="btn sm icon" id="pp">${icon('plus')}</button><span class="mut small">${money(o.remaining / parts)} secili</span></div>` : ''}
    ${mode === 'custom' ? html`<label class="f">Shuma<input name="custom" type="number" min="1" max="${o.remaining}" step="any" inputmode="decimal" value="${o.remaining}"></label>` : ''}
    ${mode === 'items' ? html`<div class="splitlist">${unpaid.map(i => html`<div class="ln"><span class="row"><button class="btn sm icon" data-sm="${i.id}">${icon('minus')}</button><b style="min-width:20px;text-align:center">${sel[i.id] || 0}</b><button class="btn sm icon" data-sp="${i.id}">${icon('plus')}</button></span><span class="nm">${i.name} <span class="mut small">/ ${i.quantity - i.paid_qty}</span></span><span class="amt">${money(i.unit_price)}</span></div>`)}</div>` : ''}
    <div class="seg">${methods.map(x => html`<button data-m="${x.id}" class="${x.id === method ? 'on' : ''}" style="min-width:110px">${x.name}</button>`)}</div>
    ${isCash() ? html`<label class="f">Klienti dha<input name="tendered" type="number" min="0" step="any" inputmode="decimal" placeholder="${amountNow()}"></label>
      <div class="quick">${[...new Set([amountNow(), ...[500, 1000, 2000, 5000].filter(v => v > amountNow())])].slice(0, 5).map(v => html`<button class="btn" data-q="${v}">${money(v)}</button>`)}</div>
      <div class="change" id="chg"></div>` : ''}
  </div>`;
  const m = modal({ title: `Pagesa · ${o.table_label}`, body: body(), dismiss: false, wide: device.touch, onClose: () => { if (P && P.order.status !== 'paid') P.paying = false; },
    actions: [{ label: 'Anulo' }, { label: 'Konfirmo pagesën', cls: 'ok lg', id: 'payok', onClick: async mm => {
      const amt = amountNow();
      if (!(amt > 0)) { toast('Shuma duhet të jetë pozitive.', 'warn'); return false; }
      const body2 = { method_id: method, idempotency_key: key };
      if (mode === 'items') { const items = Object.entries(sel).filter(([, v]) => v > 0).map(([k, v]) => ({ order_item_id: +k, quantity: v })); if (!items.length) { toast('Zgjidhni artikujt.', 'warn'); return false; } body2.items = items; }
      else if (mode !== 'all') body2.amount = amt;
      if (isCash()) { const t = $('[name=tendered]', mm.el).value; body2.tendered = t === '' ? amt : Number(t); if (body2.tendered < amt) { toast('Klienti dha më pak se shuma.', 'warn'); return false; } }
      const r = await post(`/orders/${o.id}/pay`, body2);
      key = uuid();
      afterPay(r);
    } }] });
  const redraw = () => { $('.modal-b', m.el).innerHTML = body().s; bind(); };
  const updChange = () => {
    const c = $('#chg', m.el); if (!c) return; const t = $('[name=tendered]', m.el).value; const a = amountNow();
    c.innerHTML = t === '' ? '' : Number(t) >= a ? html`Kusuri: <span class="up">${money(Number(t) - a)}</span>`.s : html`<span class="neg">Mungojnë ${money(a - Number(t))}</span>`.s;
  };
  function bind() {
    $$('[data-mode]', m.el).forEach(b => b.addEventListener('click', () => { mode = b.dataset.mode; redraw(); }));
    $$('[data-m]', m.el).forEach(b => b.addEventListener('click', () => { method = +b.dataset.m; redraw(); }));
    $('#pm', m.el)?.addEventListener('click', () => { parts = Math.max(2, parts - 1); redraw(); });
    $('#pp', m.el)?.addEventListener('click', () => { parts = Math.min(20, parts + 1); redraw(); });
    $$('[data-sp]', m.el).forEach(b => b.addEventListener('click', () => { const i = unpaid.find(x => x.id === +b.dataset.sp); sel[i.id] = Math.min(i.quantity - i.paid_qty, (sel[i.id] || 0) + 1); redraw(); }));
    $$('[data-sm]', m.el).forEach(b => b.addEventListener('click', () => { const k = +b.dataset.sm; sel[k] = Math.max(0, (sel[k] || 0) - 1); redraw(); }));
    $$('[data-q]', m.el).forEach(b => b.addEventListener('click', () => { $('[name=tendered]', m.el).value = b.dataset.q; updChange(); }));
    $('[name=tendered]', m.el)?.addEventListener('input', updChange);
    $('[name=custom]', m.el)?.addEventListener('input', () => { $('#pamt', m.el).textContent = money(amountNow()); });
    if (device.touch) { numpad($('[name=tendered]', m.el)); numpad($('[name=custom]', m.el)); }
  }
  bind();
}
const FST = { fiscalized: ['Fiskalizuar', 'ok'], pending: ['Në pritje të NIVF', 'warn'], error: ['Refuzuar nga CIS', 'bad'], nonfiscal: ['Jo-fiskale', ''] };
function afterPay(o) {
  if (!P) return;
  P.order = o;
  const lp = o.last_payment || {};
  const issued = (o.invoices || []).filter(i => (o.issued_invoices || []).includes(i.id));
  if (state.receipt?.auto_print) issued.forEach((i, k) => setTimeout(() => printInvoice(i.id), k * 1500));
  const invHtml = issued.length ? html`<div class="col" style="gap:6px">${issued.map(i => html`<div class="row"><span>Fatura <b>${i.inv_num}</b></span><span class="tag ${FST[i.status][1]}">${FST[i.status][0]}</span><span class="grow"></span><button class="btn sm" data-pi="${i.id}">Printo</button><button class="btn sm" data-vi="${i.id}">Shiko</button></div>`)}</div>` : '';
  const bindInv = m => { $$('[data-pi]', m.el).forEach(b => b.addEventListener('click', () => printInvoice(+b.dataset.pi))); $$('[data-vi]', m.el).forEach(b => b.addEventListener('click', () => showInvoice(+b.dataset.vi))); };
  const staff = o.status === 'paid' && Number(o.total) === 0;
  if (staff && state.receipt?.auto_print) setTimeout(() => printReceipt(o, { staff: true }), 300);
  if (o.status === 'paid') {
    P.paying = false;
    const m = modal({ title: 'Pagesa u krye', body: html`<div class="paybig"><span class="mut">Paguar</span><b>${money(lp.amount ?? o.total)}</b></div>
      ${lp.change ? html`<div class="paybig"><span class="mut">Kusuri për klientin</span><b class="up">${money(lp.change)}</b></div>` : ''}
      ${invHtml}${staff ? html`<div class="row"><span>Konsum stafi · 0 L</span><span class="grow"></span><button class="btn sm" id="pstaff">Printo</button></div>` : ''}<p class="mut" style="margin:0">${o.table_label} u lirua.</p>`,
    actions: [{ label: 'Mbaro', cls: 'pri lg' }], onClose: () => { closePos(); quickLock(); } });
    bindInv(m);
    $('#pstaff', m.el)?.addEventListener('click', () => printReceipt(o, { staff: true }));
    return;
  }
  if (issued.length) { const m = modal({ title: 'Pagesë e pjesshme', body: html`<p style="margin:0">U paguan ${money(lp.amount)}${lp.change ? ` · kusuri ${money(lp.change)}` : ''}. Mbeten <b>${money(o.remaining)}</b>.</p>${invHtml}`, actions: [{ label: 'Vazhdo', cls: 'pri' }] }); bindInv(m); }
  else toast(`U paguan ${money(lp.amount)}${lp.change ? ` · kusuri ${money(lp.change)}` : ''}. Mbeten ${money(o.remaining)}.`, 'ok', 6000);
  P.paying = false; drawPos();
}

// Terminal i përbashkët: pasi kamarieri mbaron, ekrani kthehet te kodi për tjetrin
function quickLock() {
  if (state.me?.login_method === 'pin' && device.lockAfter) setTimeout(() => { closePos(); logoutNow(false); }, 700);
}

// ---------- Fatura për printim ----------
export function printReceipt(o, opt = {}) {
  const b = state.business || {};
  const items = o.items.filter(i => i.status !== 'void');
  $('#print-area').innerHTML = html`<div class="rcpt w${state.receipt?.width || 80}">
    <div class="c ttl">${opt.staff ? 'KONSUM STAFI · 0 L' : 'PARAFATURË'}</div><div class="c strong">${b.name || ''}</div>${b.address ? html`<div class="c">${b.address}</div>` : ''}
    <div class="sp"></div><div class="rr"><span>Tavolina:</span><span>${o.table_label}</span></div><div class="rr"><span>Kamarieri:</span><span>${o.waiter_name}</span></div>
    <div class="rr"><span>Data/Ora:</span><span>${dateTime(new Date())}</span></div><hr>
    ${items.map(i => html`<div class="it"><div>${i.name}</div><div class="rr"><span>${i.quantity} copë x ${money(i.unit_price, false)}</span><span>${money(i.unit_price * i.quantity, false)}</span></div></div>`)}
    <hr><div class="rr tot"><span>TOTALI</span><span>${money(o.total)}</span></div>${o.paid > 0 ? html`<div class="rr"><span>Paguar</span><span>${money(o.paid)}</span></div><div class="rr tot"><span>Mbetet</span><span>${money(o.remaining)}</span></div>` : ''}
    <hr><div class="c small">NUK ËSHTË FATURË TATIMORE<br>${opt.staff ? 'Pa pagesë (stafi).' : 'Fatura tatimore lëshohet pas pagesës.'}</div></div>`.s;
  setTimeout(() => window.print(), 50);
}
