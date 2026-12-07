import { get, post, del, onEvent } from '../api.js';
import { html, raw, $, $$, icon, toast, modal, qty, table, formData, dateTime, confirmDialog } from '../ui.js';
import { can } from '../app.js';

const ST = { pending: ['Në pritje', 'warn'], approved: ['Aprovuar', 'info'], rejected: ['Refuzuar', 'bad'], fulfilled: ['Përmbushur', 'ok'] };
let filter = 'open';

export async function render(el) {
  const mg = can('requests.manage');
  let items = [], units = [];
  try { items = can('inventory.view', 'inventory.manage') ? (await get('/inventory')).items.filter(i => i.active) : []; } catch { /* kamarieri nuk ka akses */ }
  units = await get('/units').catch(() => []);
  const draw = async () => {
    const status = filter === 'open' ? 'pending,approved' : filter === 'done' ? 'fulfilled,rejected' : '';
    const list = await get(`/requests${status ? `?status=${status}` : ''}`);
    if (!el.isConnected) return;
    el.innerHTML = html`<div class="vhead"><h1>Çfarë duhet të marrim?</h1></div>
      ${can('requests.create') ? html`<form class="card" id="rf" style="margin-bottom:18px"><h3>Shëno diçka që mungon</h3>
        <div class="row"><input name="description" placeholder="p.sh. Coca-Cola, kafe, gota letre…" maxlength="200" style="flex:3;min-width:200px" ${items.length ? raw('list="ritems"') : ''} required>
        <input name="quantity" type="number" min="0.001" step="any" placeholder="Sasia" style="flex:1;min-width:90px" required>
        <select name="unit" style="flex:1;min-width:110px">${units.map(u => html`<option value="${u.name}">${u.name}</option>`)}</select>
        <button class="btn pri">${icon('plus')} Dërgo te menaxheri</button></div>
        ${items.length ? html`<datalist id="ritems">${items.map(i => html`<option value="${i.name}">`)}</datalist>` : ''}
        <p class="mut small" style="margin:8px 0 0">Kërkesa nuk e ndryshon inventarin. Menaxheri e shikon, e aprovon dhe regjistron sasinë që u furnizua.</p></form>` : ''}
      <div class="seg" style="margin-bottom:14px">${[['open', 'Të hapura'], ['done', 'Të mbyllura'], ['all', 'Të gjitha']].map(([k, t]) => html`<button data-f="${k}" class="${filter === k ? 'on' : ''}">${t}</button>`)}</div>
      <div class="card flat">${table([
        { h: 'Data', r: r => dateTime(r.created_at) },
        { h: 'Çfarë', r: r => html`<b>${qty(r.quantity)} ${r.unit || ''} · ${r.description}</b>${r.item_name ? html`<div class="mut small">Artikulli: ${r.item_name}</div>` : ''}` },
        { h: 'Nga', r: r => r.requested_by_name },
        { h: 'Statusi', r: r => html`<span class="tag ${ST[r.status][1]}">${ST[r.status][0]}</span>${r.supplied_qty ? html`<div class="small mut">Furnizuar: ${qty(r.supplied_qty)} ${r.direction === 'out' ? '(nga magazina)' : '(hyrje)'}</div>` : ''}` },
        { h: 'Shënim', r: r => html`${r.manager_note || ''}${r.handled_by_name ? html`<div class="mut small">${r.handled_by_name} · ${dateTime(r.handled_at)}</div>` : ''}` },
        mg && { h: '', cls: 'act', r: r => html`${['pending', 'approved'].includes(r.status) ? html`${r.status === 'pending' ? html`<button class="btn sm" data-ap="${r.id}">Aprovo</button>` : ''}<button class="btn sm ok" data-fu="${r.id}">Përmbush</button><button class="btn sm bad" data-rj="${r.id}">Refuzo</button>` : ''}<button class="btn sm bad" data-del="${r.id}">Fshi</button>` },
      ].filter(Boolean), list, { empty: 'Asnjë kërkesë.' })}</div>`;
    $$('[data-f]', el).forEach(b => b.addEventListener('click', () => { filter = b.dataset.f; draw(); }));
    $('#rf', el)?.addEventListener('submit', async e => {
      e.preventDefault(); const f = formData(e.target);
      const it = items.find(i => i.name.toLowerCase() === f.description.toLowerCase());
      try { await post('/requests', { description: f.description, quantity: f.quantity, unit: f.unit, item_id: it?.id }); toast('Kërkesa u dërgua.', 'ok'); e.target.reset(); draw(); } catch (x) { toast(x.message, 'bad'); }
    });
    const find = id => list.find(r => r.id === id);
    $$('[data-ap]', el).forEach(b => b.addEventListener('click', () => noteModal(find(+b.dataset.ap), 'approve')));
    $$('[data-rj]', el).forEach(b => b.addEventListener('click', () => noteModal(find(+b.dataset.rj), 'reject')));
    $$('[data-fu]', el).forEach(b => b.addEventListener('click', () => fulfillModal(find(+b.dataset.fu))));
    $$('[data-del]', el).forEach(b => b.addEventListener('click', async () => {
      const r = find(+b.dataset.del);
      if (!(await confirmDialog(`Ta fshij fare kërkesën "${qty(r.quantity)} ${r.unit || ''} · ${r.description}"? Inventari nuk preket.`, { title: 'Fshi kërkesën', danger: true, label: 'Fshi' }))) return;
      try { await del(`/requests/${r.id}`); toast('Kërkesa u fshi.', 'ok'); draw(); } catch (x) { toast(x.message, 'bad'); }
    }));
  };
  function noteModal(r, action) {
    const m = modal({ title: action === 'approve' ? 'Aprovo kërkesën' : 'Refuzo kërkesën', body: html`<p style="margin:0"><b>${qty(r.quantity)} ${r.unit || ''} · ${r.description}</b> — ${r.requested_by_name}</p><label class="f">Shënim (opsional)<input name="note" maxlength="300"></label>`,
      actions: [{ label: 'Anulo' }, { label: action === 'approve' ? 'Aprovo' : 'Refuzo', cls: action === 'approve' ? 'pri' : 'bad', onClick: async () => { await post(`/requests/${r.id}/${action}`, { note: $('[name=note]', m.el).value.trim() || undefined }); toast('U ruajt.', 'ok'); draw(); } }] });
  }
  function fulfillModal(r) {
    const m = modal({ title: 'Përmbush kërkesën', body: html`<p style="margin:0"><b>${qty(r.quantity)} ${r.unit || ''} · ${r.description}</b> — ${r.requested_by_name}</p>
      <label class="f">Artikulli i inventarit<select name="item_id"><option value="">— mos e ndrysho inventarin —</option>${items.map(i => html`<option value="${i.id}" ${i.id === r.item_id ? raw('selected') : ''}>${i.name} (ka ${qty(i.quantity)} ${i.unit_name})</option>`)}</select></label>
      <div class="grid2"><label class="f">Sasia e furnizuar<input name="supplied_qty" type="number" min="0.001" step="any" value="${r.quantity}"></label>
      <label class="f">Lëvizja<select name="direction"><option value="in">Hyrje në stok (u ble / erdhi malli)</option><option value="out">Dalje nga stoku (u nxor nga magazina)</option></select></label></div>
      <label class="f">Kosto për njësi (opsionale)<input name="unit_cost" type="number" min="0" step="any"></label>
      <label class="f">Shënim<input name="note" maxlength="300"></label>`,
    actions: [{ label: 'Anulo' }, { label: 'Përmbush', cls: 'ok', onClick: async () => {
      const f = formData(m.el);
      if (!(f.supplied_qty > 0)) { toast('Shkruani sasinë.', 'warn'); return false; }
      await post(`/requests/${r.id}/fulfill`, { supplied_qty: f.supplied_qty, item_id: f.item_id ? +f.item_id : null, direction: f.direction, unit_cost: f.unit_cost ?? undefined, note: f.note || undefined });
      toast(f.item_id ? 'U përmbush dhe inventari u përditësua.' : 'U shënua si e përmbushur.', 'ok'); draw();
    } }] });
  }
  await draw();
  return onEvent(t => { if (t === 'requests' && el.isConnected && !document.querySelector('.modal-bg')) draw(); });
}
