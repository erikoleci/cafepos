// Shitjet e kaluara: pronari hedh çfarë ka shitur çdo kamarier para se lokali të niste me POS-in.
import { get, post } from '../api.js';
import { html, $, $$, icon, toast, money, todayISO, uuid, dateTime, confirmDialog, device, numpad } from '../ui.js';

let cart = new Map(); // product_id -> { p, qty, price }
let form = { date: '', time: '20:00', waiter_id: '', method_id: '', deduct_stock: false, notes: '' };
let key = uuid();
let search = '', activeCat = '';

export async function render(el) {
  const [products, staff, methods] = await Promise.all([get('/products'), get('/employees'), get('/payment-methods')]);
  const people = staff.filter(u => u.role !== 'superadmin').sort((a, b) => (a.rank - b.rank) || (b.active - a.active));
  const today = todayISO();
  if (!form.date) {
    const d = new Date(Date.now() - 86400000); // dje
    form.date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  if (!form.method_id) form.method_id = String((methods.find(m => m.is_cash) || methods[0] || {}).id || '');
  const cats = [...new Set(products.map(p => p.category).filter(Boolean))];

  const total = () => [...cart.values()].reduce((a, x) => a + x.qty * x.price, 0);

  const drawCart = () => {
    const box = $('#bf-cart', el); if (!box) return;
    const lines = [...cart.values()];
    box.innerHTML = lines.length ? html`${lines.map(x => html`<div class="bf-line">
        <div class="grow"><b>${x.p.name}</b><div class="mut small">${money(x.price)} / copë</div></div>
        <button class="btn icon" data-dec="${x.p.id}" aria-label="Pakëso">−</button>
        <input class="bf-qty" type="number" min="1" step="1" inputmode="numeric" value="${x.qty}" data-q="${x.p.id}">
        <button class="btn icon" data-inc="${x.p.id}" aria-label="Shto">+</button>
        <b class="num bf-sum">${money(x.qty * x.price)}</b></div>`)}
      <div class="bf-total"><span>Totali</span><b>${money(total())}</b></div>`.s
      : html`<div class="empty">Shtypni produktet majtas për t'i shtuar.</div>`.s;
    $$('[data-inc]', box).forEach(b => b.onclick = () => { cart.get(+b.dataset.inc).qty++; drawCart(); });
    $$('[data-dec]', box).forEach(b => b.onclick = () => { const x = cart.get(+b.dataset.dec); if (--x.qty <= 0) cart.delete(x.p.id); drawCart(); });
    $$('[data-q]', box).forEach(i => {
      i.onchange = () => { const v = Math.floor(Number(i.value)); const x = cart.get(+i.dataset.q); if (v > 0) x.qty = v; else cart.delete(x.p.id); drawCart(); };
      if (device.touch) i.addEventListener('focus', () => numpad(i, { decimal: false, onEnter: () => i.onchange() }), { once: true });
    });
    const sb = $('#bf-save', el); if (sb) sb.disabled = !lines.length;
  };

  const drawProducts = () => {
    const box = $('#bf-prods', el); if (!box) return;
    const s = search.trim().toLowerCase();
    const list = products.filter(p => (!activeCat || p.category === activeCat) && (!s || p.name.toLowerCase().includes(s)));
    box.innerHTML = list.length ? list.map(p => html`<button class="bf-prod" data-p="${p.id}"><span>${p.name}</span><b>${money(p.price)}</b>${cart.has(p.id) ? html`<i>${cart.get(p.id).qty}</i>` : ''}</button>`.s).join('')
      : html`<div class="empty">Asnjë produkt.</div>`.s;
    $$('[data-p]', box).forEach(b => b.onclick = () => {
      const p = products.find(x => x.id === +b.dataset.p);
      const x = cart.get(p.id); if (x) x.qty++; else cart.set(p.id, { p, qty: 1, price: Number(p.price) });
      drawCart(); drawProducts();
    });
  };

  const drawList = async () => {
    const box = $('#bf-list', el); if (!box) return;
    const rows = await get('/backfill');
    if (!el.isConnected) return;
    const byDay = new Map();
    for (const r of rows) { if (!byDay.has(r.day)) byDay.set(r.day, []); byDay.get(r.day).push(r); }
    box.innerHTML = rows.length ? [...byDay.entries()].map(([day, rs]) => {
      const sum = rs.filter(r => r.status !== 'void').reduce((a, r) => a + Number(r.total), 0);
      return html`<div class="card flat" style="margin-bottom:10px">
        <div class="row" style="margin-bottom:6px"><b>${day.split('-').reverse().join('.')}</b><span class="grow"></span><b class="num">${money(sum)}</b></div>
        ${rs.map(r => html`<div class="bf-entry ${r.status === 'void' ? 'void' : ''}">
          <div class="grow"><b>${r.waiter}</b> · <span class="mut">${r.method}</span>${r.status === 'void' ? html` <span class="tag bad">Anuluar</span>` : ''}
            <div class="mut small">${(r.items || []).map(i => `${i.qty}× ${i.name}`).join(', ')}${r.notes ? ` · ${r.notes}` : ''}</div></div>
          <b class="num">${money(r.total)}</b>
          ${r.status !== 'void' ? html`<button class="btn ghost sm" data-cancel="${r.id}">Anulo</button>` : ''}</div>`)}</div>`.s;
    }).join('') : html`<div class="card"><div class="empty">Ende asnjë shitje e kaluar e hedhur.</div></div>`.s;
    $$('[data-cancel]', box).forEach(b => b.onclick = async () => {
      const reason = await confirmDialog('Kjo hyrje do të anulohet dhe do të hiqet nga raporti i asaj dite.', { title: 'Anulo hyrjen', label: 'Anuloje', danger: true, reason: true, placeholder: 'p.sh. u hodh dy herë' });
      if (!reason) return;
      await post(`/backfill/${b.dataset.cancel}/cancel`, { reason });
      toast('Hyrja u anulua.', 'ok'); drawList();
    });
  };

  el.innerHTML = html`<div class="vhead"><h1>Shitjet e kaluara</h1></div>
    <p class="mut" style="margin:-6px 0 16px;max-width:760px">Hidhni këtu çfarë ka shitur çdo kamarier në ditët para se të nisnit me POS-in. Shitjet dalin në raportet e asaj dite, te xhiroja e kamarierit dhe te raporti mujor. Nuk prekin arkën e sotme, as dorëzimin e parave, dhe nuk lëshojnë faturë tatimore.</p>
    <div class="card" style="margin-bottom:14px"><div class="bf-form">
      <label class="f">Data<input type="date" name="date" max="${today}" value="${form.date}"></label>
      <label class="f">Ora (përafërsisht)<input type="time" name="time" value="${form.time}"></label>
      <label class="f">Kamarieri<select name="waiter_id"><option value="">Zgjidhni…</option>${people.map(u => html`<option value="${u.id}" ${String(u.id) === String(form.waiter_id) ? 'selected' : ''}>${u.full_name || u.username}${u.active ? '' : ' (jo aktiv)'}</option>`)}</select></label>
      <label class="f">Pagesa<select name="method_id">${methods.map(m => html`<option value="${m.id}" ${String(m.id) === String(form.method_id) ? 'selected' : ''}>${m.name}</option>`)}</select></label>
    </div></div>
    <div class="bf-grid">
      <div class="card"><div class="row" style="gap:8px;margin-bottom:10px;flex-wrap:wrap">
          <input id="bf-search" placeholder="Kërko produkt…" value="${search}" style="flex:1;min-width:160px">
        </div>
        <div class="seg" style="margin-bottom:10px;flex-wrap:wrap"><button data-cat="" class="${!activeCat ? 'on' : ''}">Të gjitha</button>${cats.map(c => html`<button data-cat="${c}" class="${activeCat === c ? 'on' : ''}">${c}</button>`)}</div>
        <div id="bf-prods" class="bf-prods"></div></div>
      <div class="card"><h3 style="margin-top:0">Çfarë u shit</h3><div id="bf-cart"></div>
        <label class="f" style="margin-top:10px">Shënim (opsional)<input name="notes" maxlength="300" value="${form.notes}" placeholder="p.sh. turni i mbrëmjes"></label>
        <label class="check" style="margin:8px 0 12px"><input type="checkbox" name="deduct_stock" ${form.deduct_stock ? 'checked' : ''}> Zbrit edhe nga inventari <span class="mut small">(vetëm nëse inventarin e keni hedhur para këtyre shitjeve)</span></label>
        <button class="btn pri lg" id="bf-save" style="width:100%">${icon('check')} Regjistro shitjen</button></div>
    </div>
    <h2 style="margin:26px 0 12px">Të hedhura më parë</h2><div id="bf-list"></div>`;

  $$('.bf-form [name]', el).forEach(i => i.onchange = () => { form[i.name] = i.value; });
  $('[name=notes]', el).oninput = e => { form.notes = e.target.value; };
  $('[name=deduct_stock]', el).onchange = e => { form.deduct_stock = e.target.checked; };
  $('#bf-search', el).oninput = e => { search = e.target.value; drawProducts(); };
  $$('[data-cat]', el).forEach(b => b.onclick = () => { activeCat = b.dataset.cat; $$('[data-cat]', el).forEach(x => x.classList.toggle('on', x === b)); drawProducts(); });
  $('#bf-save', el).onclick = async () => {
    if (!form.date || form.date > today) return toast('Zgjidhni një datë të kaluar.', 'warn');
    if (!form.waiter_id) return toast('Zgjidhni kamarierin.', 'warn');
    if (!cart.size) return toast('Shtoni produktet.', 'warn');
    const btn = $('#bf-save', el); btn.disabled = true;
    try {
      const r = await post('/backfill', { date: form.date, time: form.time || '20:00', waiter_id: +form.waiter_id, method_id: +form.method_id,
        deduct_stock: form.deduct_stock, notes: form.notes || undefined, idempotency_key: key,
        items: [...cart.values()].map(x => ({ product_id: x.p.id, quantity: x.qty, unit_price: x.price })) });
      const w = people.find(u => String(u.id) === String(form.waiter_id));
      toast(`U regjistrua: ${money(r.total)} · ${w ? (w.full_name || w.username) : ''} · ${form.date.split('-').reverse().join('.')}`, 'ok', 6000);
      cart = new Map(); key = uuid(); form.notes = '';
      $('[name=notes]', el).value = '';
      drawCart(); drawProducts(); drawList();
    } finally { btn.disabled = !cart.size; }
  };
  drawProducts(); drawCart(); drawList();
}
