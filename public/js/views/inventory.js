import { get, post, patch, del, onEvent } from '../api.js';
import { html, raw, $, $$, icon, toast, modal, money, qty, table, formData, dateTime, confirmDialog } from '../ui.js';
import { can } from '../app.js';

const MT = { entry: 'Hyrje', purchase: 'Blerje', sale: 'Shitje', adjustment: 'Numërim', damaged: 'Dëmtuar', expired: 'Skaduar', deduction: 'Dalje', request_in: 'Kërkesë · hyrje', request_out: 'Kërkesë · dalje', refund: 'Kthim', opening: 'Fillestare' };
let tab = 'stock', D = {}, el;

export async function render(root) {
  el = root; tab = 'stock';
  await draw();
  const off = onEvent(t => { if (['inventory', 'reconnect'].includes(t) && el.isConnected && !document.querySelector('.modal-bg')) draw(); });
  return off;
}
async function draw() {
  const mg = can('inventory.manage'), sup = can('suppliers.manage');
  const tabs = [['stock', 'Stoku'], ['moves', 'Libri i lëvizjeve'], sup && ['purchases', 'Blerjet'], sup && ['suppliers', 'Furnitorët']].filter(Boolean);
  const inv = await get('/inventory'); D.inv = inv; D.units = D.units || await get('/units');
  el.innerHTML = html`<div class="vhead"><h1>Inventari</h1>${mg ? html`<button class="btn" id="nunit">Njësi e re</button><button class="btn pri" id="nitem">${icon('plus')} Artikull</button>` : ''}${sup ? html`<button class="btn ok" id="npur">${icon('cart')} Blerje e re</button>` : ''}</div>
    <div class="kpis">${mg ? html`<div class="kpi"><span>Vlera e stokut</span><b>${money(inv.value)}</b><small>me çmim mesatar blerjeje</small></div>` : ''}
      <div class="kpi"><span>Artikuj</span><b>${inv.items.filter(i => i.active).length}</b></div>
      <div class="kpi"><span>Nën minimum</span><b class="${inv.low ? 'neg' : ''}">${inv.low}</b></div></div>
    <div class="tabs">${tabs.map(([k, t]) => html`<button data-tab="${k}" class="${tab === k ? 'on' : ''}">${t}</button>`)}</div><div id="tb"></div>`;
  $$('[data-tab]', el).forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; draw(); }));
  $('#nitem', el)?.addEventListener('click', () => itemModal(null));
  $('#nunit', el)?.addEventListener('click', unitModal);
  $('#npur', el)?.addEventListener('click', purchaseModal);
  const tb = $('#tb', el);
  if (tab === 'stock') return stockTab(tb, mg);
  if (tab === 'moves') return movesTab(tb);
  if (tab === 'purchases') return purchasesTab(tb);
  if (tab === 'suppliers') return suppliersTab(tb);
}

function stockTab(tb, mg) {
  const items = D.inv.items;
  tb.innerHTML = html`<div class="card flat">${table([
    { h: 'Artikulli', r: i => html`<b>${i.name}</b>${i.active ? '' : html` <span class="tag">Joaktiv</span>`}<div class="mut small">${i.used_in || 'Nuk përdoret në asnjë produkt'}</div>` },
    { h: 'Gjendja', cls: 'num', r: i => html`<b class="${i.quantity < 0 ? 'neg' : ''}">${qty(i.quantity)}</b> <span class="mut">${i.unit_name}</span>` },
    { h: 'Minimumi', cls: 'num', r: i => html`${qty(i.min_qty)} ${i.low && i.active ? html`<span class="tag ${i.quantity <= 0 ? 'bad' : 'warn'}">${i.quantity <= 0 ? 'Mbaroi' : 'I ulët'}</span>` : ''}` },
    mg && { h: 'Kosto/njësi', cls: 'num', r: i => money(i.cost_price) },
    mg && { h: 'Vlera', cls: 'num', r: i => money(i.value) },
    mg && { h: '', cls: 'act', r: i => html`<button class="btn sm ok" data-mv="entry" data-i="${i.id}">+ Hyrje</button><button class="btn sm" data-mv="menu" data-i="${i.id}">Tjetër</button><button class="btn sm icon" data-ed="${i.id}" aria-label="Ndrysho">${icon('edit')}</button>` },
  ].filter(Boolean), items, { empty: 'Asnjë artikull inventari.' })}</div>`;
  $$('[data-mv]', tb).forEach(b => b.addEventListener('click', () => {
    const it = items.find(x => x.id === +b.dataset.i);
    if (b.dataset.mv === 'entry') return moveModal(it, 'entry');
    const m = modal({ title: it.name, body: html`<div class="col">${[['adjustment', 'Numërim (vendos gjendjen reale)'], ['deduction', 'Dalje / zbritje'], ['damaged', 'I dëmtuar'], ['expired', 'I skaduar'], ['history', 'Historiku i lëvizjeve']].map(([k, t]) => html`<button class="btn" data-k="${k}" style="justify-content:flex-start">${t}</button>`)}</div>` });
    $$('[data-k]', m.el).forEach(x => x.addEventListener('click', () => { m.close(); x.dataset.k === 'history' ? historyModal(it) : moveModal(it, x.dataset.k); }));
  }));
  $$('[data-ed]', tb).forEach(b => b.addEventListener('click', () => itemModal(items.find(x => x.id === +b.dataset.ed))));
}

function moveModal(it, type) {
  const titles = { entry: 'Hyrje në stok', adjustment: 'Numërim fizik', deduction: 'Dalje nga stoku', damaged: 'Produkt i dëmtuar', expired: 'Produkt i skaduar' };
  const m = modal({ title: `${titles[type]} · ${it.name}`, body: html`<p class="mut" style="margin:0">Gjendja aktuale: <b>${qty(it.quantity)} ${it.unit_name}</b></p>
    <label class="f">${type === 'adjustment' ? 'Sasia reale e numëruar' : 'Sasia'} (${it.unit_name})<input name="quantity" type="number" min="0" step="any" inputmode="decimal"></label>
    ${type === 'entry' ? html`<label class="f">Kosto për njësi (opsionale)<input name="unit_cost" type="number" min="0" step="any" value="${it.cost_price || ''}"></label>` : ''}
    <label class="f">Arsyeja ${type === 'entry' ? '(opsionale)' : '(detyrueshme)'}<input name="reason" maxlength="200"></label>
    <div id="adjp" class="mut small"></div>`,
  actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => {
    const f = formData(m.el);
    if (f.quantity == null || f.quantity < 0 || (type !== 'adjustment' && f.quantity <= 0)) { toast('Shkruani sasinë.', 'warn'); return false; }
    const r = await post(`/inventory/${it.id}/movements`, { type, quantity: f.quantity, unit_cost: f.unit_cost ?? undefined, reason: f.reason || undefined });
    toast(r.unchanged ? 'Gjendja është e njëjtë; asnjë ndryshim.' : `U ruajt. Gjendja e re: ${qty(r.item.quantity)} ${it.unit_name}`, 'ok'); draw();
  } }] });
  if (type === 'adjustment') $('[name=quantity]', m.el).addEventListener('input', e => { const d = Number(e.target.value) - it.quantity; $('#adjp', m.el).textContent = e.target.value === '' ? '' : `Diferenca: ${d > 0 ? '+' : ''}${qty(d)} ${it.unit_name}`; });
}
function itemModal(it) {
  const m = modal({ title: it ? `Ndrysho: ${it.name}` : 'Artikull i ri inventari', body: html`
    <label class="f">Emri<input name="name" value="${it?.name || ''}" maxlength="80"></label>
    <div class="grid2"><label class="f">Njësia<select name="unit">${D.units.map(u => html`<option value="${u.code}" ${u.code === it?.unit ? raw('selected') : ''}>${u.name}</option>`)}</select></label>
    <label class="f">Sasia minimale (alarm)<input name="min_qty" type="number" min="0" step="any" value="${it?.min_qty ?? 0}"></label></div>
    <div class="grid2"><label class="f">Kosto për njësi<input name="cost_price" type="number" min="0" step="any" value="${it?.cost_price ?? 0}"></label>
    ${it ? html`<label class="check" style="align-self:end"><input type="checkbox" name="active" ${it.active ? raw('checked') : ''}> Aktiv</label>` : html`<label class="f">Gjendja fillestare<input name="opening_qty" type="number" min="0" step="any" value="0"></label>`}</div>`,
  actions: [...(it ? [{ label: 'Hiqe artikullin', cls: 'bad', onClick: async () => {
    if (!(await confirmDialog(`Ta heq "${it.name}" nga inventari? Lëvizjet e mëparshme mbeten në histori.`, { danger: true, label: 'Hiqe' }))) return false;
    const r = await del(`/inventory/${it.id}`); toast(r.archived ? 'U hoq (historia mbetet).' : 'U fshi.', 'ok'); draw();
  } }] : []), { label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => {
    const f = formData(m.el); if (!f.name) { toast('Shkruani emrin.', 'warn'); return false; }
    const body = { name: f.name, unit: f.unit, min_qty: f.min_qty || 0, cost_price: f.cost_price || 0 };
    if (it) await patch(`/inventory/${it.id}`, { ...body, active: f.active }); else await post('/inventory', { ...body, opening_qty: f.opening_qty || 0 });
    toast('U ruajt.', 'ok'); draw();
  } }] });
}
function unitModal() {
  const m = modal({ title: 'Njësi e re', body: html`<div class="grid2"><label class="f">Kodi (p.sh. gote)<input name="code" maxlength="12"></label><label class="f">Emri<input name="name" maxlength="30"></label></div>
    <p class="mut small" style="margin:0">Ekzistuese: ${D.units.map(u => u.name).join(', ')}</p>`,
  actions: [{ label: 'Anulo' }, { label: 'Shto', cls: 'pri', onClick: async () => { const f = formData(m.el); await post('/units', f); D.units = await get('/units'); toast('Njësia u shtua.', 'ok'); } }] });
}
async function historyModal(it) {
  const mv = await get(`/inventory/movements?item_id=${it.id}&limit=200`);
  modal({ title: `Historiku · ${it.name}`, wide: true, body: movesTable(mv) });
}
function movesTable(mv) {
  return html`<div class="card flat">${table([
    { h: 'Data', r: m => dateTime(m.created_at) }, { h: 'Artikulli', r: m => m.item }, { h: 'Lloji', r: m => html`<span class="tag ${m.quantity < 0 ? 'bad' : 'ok'}">${MT[m.type] || m.type}</span>` },
    { h: 'Sasia', cls: 'num', r: m => html`<b class="${m.quantity < 0 ? 'neg' : 'up'}">${m.quantity > 0 ? '+' : ''}${qty(m.quantity)}</b> ${m.unit}` },
    { h: 'Pas', cls: 'num', r: m => qty(m.qty_after) }, { h: 'Nga', r: m => m.user_name },
    { h: 'Shënim', r: m => html`${m.reason || ''}${m.ref_type ? html` <span class="mut small">${m.ref_type === 'order' ? 'porosia' : m.ref_type === 'purchase' ? 'blerja' : 'kërkesa'} #${m.ref_id}</span>` : ''}` },
  ], mv, { empty: 'Asnjë lëvizje.' })}</div>`;
}
// Pamja e librit: sipas porosisë (gjithçka e një tavoline bashkë), totali për artikull, ose një nga një
function movesGrouped(mv, view) {
  if (view === 'items') {
    const g = new Map();
    for (const m of mv) {
      const k = m.item_id + '|' + m.type;
      const x = g.get(k) || g.set(k, { item: m.item, unit: m.unit, type: m.type, quantity: 0, n: 0, last: m.created_at }).get(k);
      x.quantity += Number(m.quantity); x.n++;
    }
    const rows = [...g.values()].sort((a, b) => a.item.localeCompare(b.item) || a.type.localeCompare(b.type));
    return html`<div class="card flat">${table([
      { h: 'Artikulli', r: x => html`<b>${x.item}</b>` }, { h: 'Lloji', r: x => html`<span class="tag ${x.quantity < 0 ? 'bad' : 'ok'}">${MT[x.type] || x.type}</span>` },
      { h: 'Gjithsej', cls: 'num', r: x => html`<b class="${x.quantity < 0 ? 'neg' : 'up'}">${x.quantity > 0 ? '+' : ''}${qty(+x.quantity.toFixed(3))}</b> ${x.unit}` },
      { h: 'Herë', cls: 'num', r: x => x.n },
    ], rows, { empty: 'Asnjë lëvizje.' })}</div>`;
  }
  if (view === 'orders') {
    const rows = [];
    for (const m of mv) {
      const prev = rows[rows.length - 1];
      if (m.ref_type === 'order' && prev && prev.ref === 'order' && prev.ref_id === m.ref_id) { prev.lines.push(m); continue; }
      rows.push({ ref: m.ref_type, ref_id: m.ref_id, lines: [m], m });
    }
    return html`<div class="card flat">${table([
      { h: 'Data', r: x => dateTime(x.m.created_at) },
      { h: 'Fatura', r: x => x.ref === 'order' ? html`<b>${x.m.table_label || ''}</b> <span class="mut small">${x.m.order_code || '#' + x.ref_id}</span>` : html`<span class="tag ${x.m.quantity < 0 ? 'bad' : 'ok'}">${MT[x.m.type] || x.m.type}</span>` },
      { h: 'Artikujt', r: x => html`<span style="white-space:normal">${x.lines.map(l => `${l.quantity > 0 ? '+' : ''}${qty(l.quantity)} ${l.item}`).join(', ')}</span>` },
      { h: 'Nga', r: x => x.m.user_name },
      { h: 'Shënim', r: x => x.ref === 'order' ? '' : (x.m.reason || '') },
    ], rows, { empty: 'Asnjë lëvizje.' })}</div>`;
  }
  return movesTable(mv);
}
async function movesTab(tb) {
  const f = D.mf || (D.mf = { type: '', item_id: '', from: '', to: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const mv = await get(`/inventory/movements?limit=500&${qs}`);
  const view = D.mview || (D.mview = 'orders');
  tb.innerHTML = html`<div class="seg" style="margin-bottom:10px">${[['orders', 'Sipas faturës'], ['items', 'Totali për artikull'], ['all', 'Një nga një']].map(([k, t]) => html`<button data-mv2="${k}" class="${view === k ? 'on' : ''}">${t}</button>`)}</div>
  <div class="row" style="margin-bottom:12px">
    <select id="ft" style="max-width:200px"><option value="">Të gjitha llojet</option>${Object.entries(MT).map(([k, t]) => html`<option value="${k}" ${f.type === k ? raw('selected') : ''}>${t}</option>`)}</select>
    <select id="fi" style="max-width:220px"><option value="">Të gjithë artikujt</option>${D.inv.items.map(i => html`<option value="${i.id}" ${String(i.id) === String(f.item_id) ? raw('selected') : ''}>${i.name}</option>`)}</select>
    <input type="date" id="ff" value="${f.from}" style="max-width:170px"><input type="date" id="fto" value="${f.to}" style="max-width:170px"></div>${movesGrouped(mv, view)}`;
  $$('[data-mv2]', tb).forEach(b => b.addEventListener('click', () => { D.mview = b.dataset.mv2; movesTab(tb); }));
  const upd = () => { Object.assign(f, { type: $('#ft', tb).value, item_id: $('#fi', tb).value, from: $('#ff', tb).value, to: $('#fto', tb).value }); movesTab(tb); };
  ['#ft', '#fi', '#ff', '#fto'].forEach(s => $(s, tb).addEventListener('change', upd));
}
async function purchasesTab(tb) {
  const ps = await get('/purchases');
  tb.innerHTML = html`<div class="card flat">${table([
    { h: 'Data', r: p => dateTime(p.created_at) }, { h: 'Furnitori', r: p => p.supplier || '—' }, { h: 'Fatura', r: p => p.invoice_no || '—' },
    { h: 'Artikujt', r: p => html`${(p.items || []).map(i => html`<div class="small">${qty(i.quantity)} ${i.unit} ${i.item} × ${money(i.unit_cost)}</div>`)}` },
    { h: 'Totali', cls: 'num', r: p => html`<b>${money(p.total)}</b>${p.paid_from_register ? html`<div class="tag">nga arka</div>` : ''}` }, { h: 'Nga', r: p => p.user_name },
  ], ps, { empty: 'Asnjë blerje e regjistruar.' })}</div>`;
}
async function suppliersTab(tb) {
  const ss = await get('/suppliers');
  tb.innerHTML = html`<div class="row" style="margin-bottom:12px"><button class="btn" id="nsup">${icon('plus')} Furnitor</button></div><div class="card flat">${table([
    { h: 'Emri', r: s => html`<b>${s.name}</b>${s.active ? '' : html` <span class="tag">Joaktiv</span>`}` }, { h: 'Telefoni', k: 'phone' }, { h: 'Email', k: 'email' }, { h: 'Adresa', k: 'address' },
    { h: '', cls: 'act', r: s => html`<button class="btn sm icon" data-s="${s.id}">${icon('edit')}</button>` }], ss, { empty: 'Asnjë furnitor.' })}</div>`;
  const ed = s => { const m = modal({ title: s ? s.name : 'Furnitor i ri', body: html`<label class="f">Emri<input name="name" value="${s?.name || ''}"></label>
      <div class="grid2"><label class="f">Telefoni<input name="phone" value="${s?.phone || ''}"></label><label class="f">Email<input name="email" value="${s?.email || ''}"></label></div>
      <label class="f">Adresa<input name="address" value="${s?.address || ''}"></label><label class="f">Shënime<textarea name="notes">${s?.notes || ''}</textarea></label>
      ${s ? html`<label class="check"><input type="checkbox" name="active" ${s.active ? raw('checked') : ''}> Aktiv</label>` : ''}`,
    actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => { const f = formData(m.el); if (s) await patch(`/suppliers/${s.id}`, f); else await post('/suppliers', f); toast('U ruajt.', 'ok'); suppliersTab(tb); } }] }); };
  $('#nsup', tb).addEventListener('click', () => ed(null));
  $$('[data-s]', tb).forEach(b => b.addEventListener('click', () => ed(ss.find(x => x.id === +b.dataset.s))));
}
async function purchaseModal() {
  const sups = (await get('/suppliers')).filter(s => s.active);
  const items = D.inv.items.filter(i => i.active);
  let lines = [{ item_id: items[0]?.id, quantity: '', unit_cost: items[0]?.cost_price || '' }];
  const linesHtml = () => html`${lines.map((l, i) => html`<div class="row"><select data-li="${i}" style="flex:3">${items.map(x => html`<option value="${x.id}" ${x.id === l.item_id ? raw('selected') : ''}>${x.name} (${x.unit_name})</option>`)}</select>
    <input data-lq="${i}" type="number" min="0" step="any" placeholder="Sasia" value="${l.quantity}" style="flex:1"><input data-lc="${i}" type="number" min="0" step="any" placeholder="Kosto/nj." value="${l.unit_cost}" style="flex:1">
    <button class="btn sm icon" data-lx="${i}">${icon('x')}</button></div>`)}<div class="row"><button class="btn sm" id="ladd">${icon('plus')} Rresht</button><span class="grow"></span><b id="ltot"></b></div>`;
  const m = modal({ title: 'Blerje nga furnitori', wide: true, body: html`<div class="grid2"><label class="f">Furnitori<select name="supplier_id"><option value="">— pa furnitor —</option>${sups.map(s => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
    <label class="f">Nr. i faturës<input name="invoice_no" maxlength="40"></label></div><div class="col" id="lines">${linesHtml()}</div>
    <label class="check"><input type="checkbox" name="paid_from_register"> U pagua me cash nga arka</label><label class="f">Shënime<input name="notes" maxlength="300"></label>`,
  actions: [{ label: 'Anulo' }, { label: 'Regjistro blerjen', cls: 'pri', onClick: async () => {
    const f = formData(m.el); const ls = lines.filter(l => l.item_id && Number(l.quantity) > 0).map(l => ({ item_id: +l.item_id, quantity: Number(l.quantity), unit_cost: Number(l.unit_cost) || 0 }));
    if (!ls.length) { toast('Shtoni të paktën një artikull me sasi.', 'warn'); return false; }
    await post('/purchases', { supplier_id: f.supplier_id ? +f.supplier_id : null, invoice_no: f.invoice_no || undefined, notes: f.notes || undefined, paid_from_register: f.paid_from_register, items: ls });
    toast('Blerja u regjistrua dhe stoku u përditësua.', 'ok'); draw();
  } }] });
  const tot = () => { $('#ltot', m.el).textContent = 'Totali: ' + money(lines.reduce((a, l) => a + (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0), 0)); };
  const bind = () => {
    $$('[data-li]', m.el).forEach(s => s.addEventListener('change', () => { const l = lines[+s.dataset.li]; l.item_id = +s.value; l.unit_cost = items.find(x => x.id === l.item_id)?.cost_price || ''; redraw(); }));
    $$('[data-lq]', m.el).forEach(s => s.addEventListener('input', () => { lines[+s.dataset.lq].quantity = s.value; tot(); }));
    $$('[data-lc]', m.el).forEach(s => s.addEventListener('input', () => { lines[+s.dataset.lc].unit_cost = s.value; tot(); }));
    $$('[data-lx]', m.el).forEach(b => b.addEventListener('click', () => { lines.splice(+b.dataset.lx, 1); redraw(); }));
    $('#ladd', m.el).addEventListener('click', () => { lines.push({ item_id: items[0]?.id, quantity: '', unit_cost: items[0]?.cost_price || '' }); redraw(); });
    tot();
  };
  const redraw = () => { $('#lines', m.el).innerHTML = linesHtml().s; bind(); };
  bind();
}
