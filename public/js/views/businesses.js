import { get, post, patch } from '../api.js';
import { html, raw, $, $$, icon, toast, modal, money, table, formData, dateTime, confirmDialog } from '../ui.js';
import { reloadMe, renderShell } from '../app.js';

// Paneli i superadminit: të gjitha lokalet, pronarët dhe xhiroja e tyre
export async function render(el) {
  const draw = async () => {
    const [list, use] = await Promise.all([get('/businesses'), get('/businesses/usage').catch(() => null)]);
    const act = list.filter(b => b.active);
    el.innerHTML = html`<div class="vhead"><h1>Lokalet</h1><button class="btn pri" id="nb">${icon('plus')} Lokal i ri + pronar</button></div>
      <div class="kpis">
        <div class="kpi hero"><span>Xhiroja sot (të gjitha)</span><b>${money(act.reduce((a, b) => a + b.today, 0))}</b><small>${act.length} lokale aktive</small></div>
        <div class="kpi"><span>Xhiroja këtë muaj</span><b>${money(act.reduce((a, b) => a + b.month, 0))}</b></div>
        <div class="kpi"><span>Tavolina të hapura tani</span><b>${act.reduce((a, b) => a + b.open_orders, 0)}</b></div>
        <div class="kpi"><span>Staf në turn</span><b>${act.reduce((a, b) => a + b.on_shift, 0)}</b></div>
        ${use ? (use.limit_mb ? html`<div class="kpi"><span>Databaza</span><b class="${use.db_mb > use.limit_mb * 0.8 ? 'neg' : ''}">${use.db_mb} MB</b><small>nga ${use.limit_mb} MB falas · ${Math.round((use.db_mb / use.limit_mb) * 100)}%</small></div>`
          : html`<div class="kpi"><span>Databaza</span><b>${use.db_mb} MB</b><small>${use.disk_total_gb ? `në serverin tuaj · disku: ${use.disk_free_gb} GB të lira nga ${use.disk_total_gb} GB` : 'në serverin tuaj'}</small></div>`) : ''}
      </div>
      <div class="card flat">${table([
        { h: 'Lokali', r: b => html`<b>${b.name}</b>${b.active ? '' : html` <span class="tag bad">Pezulluar</span>`}<div class="mut small">${b.city || ''} · /?lokal=${b.slug}</div>` },
        { h: 'Pronari', r: b => html`${b.owner_name || '—'}<div class="mut small">${b.owner_username ? '@' + b.owner_username : ''}</div>` },
        { h: 'Sot', cls: 'num', r: b => html`<b>${money(b.today)}</b>` },
        { h: 'Ky muaj', cls: 'num', r: b => money(b.month) },
        { h: 'Tani', r: b => html`<span class="small">${b.open_orders} tavolina · ${b.on_shift} në turn · ${b.staff} staf</span>` },
        { h: 'Aktiviteti i fundit', r: b => html`<span class="small mut">${dateTime(b.last_activity)}</span>` },
        { h: '', cls: 'act', r: b => html`<button class="btn sm pri" data-enter="${b.id}">Hyr</button><button class="btn sm icon" data-ed="${b.id}" aria-label="Ndrysho">${icon('edit')}</button>` },
      ], list, { empty: 'Ende asnjë lokal. Krijoni të parin me pronarin e tij.' })}</div>
      <p class="mut small">Çdo lokal ka menunë, inventarin, stafin, arkën dhe faturat e veta; pronari sheh vetëm lokalin e vet. Terminali i lokalit hapet me adresën <code>/?lokal=emri-i-lokalit</code> për hyrjen me PIN.</p>`;
    $('#nb', el).addEventListener('click', createModal);
    $$('[data-enter]', el).forEach(b => b.addEventListener('click', async () => {
      await post(`/businesses/${b.dataset.enter}/enter`); await reloadMe(); location.hash = '#/dashboard'; renderShell();
    }));
    $$('[data-ed]', el).forEach(b => b.addEventListener('click', () => editModal(list.find(x => x.id === +b.dataset.ed))));
  };
  function createModal() {
    const m = modal({ title: 'Lokal i ri', wide: true, body: html`
      <div class="grid2"><label class="f">Emri i lokalit<input name="name" placeholder="p.sh. Bar Kafe Lunder"></label><label class="f">Qyteti<input name="city" value="Tiranë"></label></div>
      <div class="grid3"><label class="f">Tavolina brenda<input name="tables_in" type="number" min="0" value="12"></label><label class="f">Tavolina jashtë<input name="tables_out" type="number" min="0" value="12"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="with_menu" checked> Me menunë fillestare</label></div>
      <h3 style="margin:6px 0 0">Pronari</h3>
      <div class="grid2"><label class="f">Emri dhe mbiemri<input name="full_name"></label><label class="f">Telefoni<input name="phone"></label></div>
      <div class="grid2"><label class="f">Emri i përdoruesit (për hyrje)<input name="username" autocapitalize="none" placeholder="p.sh. arben.lunder"></label>
        <label class="f">Fjalëkalimi fillestar (min. 8)<input name="password" type="text" autocomplete="off"></label></div>
      <p class="mut small" style="margin:0">Pronari e ndryshon fjalëkalimin në hyrjen e parë, pastaj krijon vetë kamarierët.</p>`,
    actions: [{ label: 'Anulo' }, { label: 'Krijo lokalin', cls: 'pri', onClick: async () => {
      const f = formData(m.el);
      const r = await post('/businesses', { name: f.name, city: f.city, tables_in: f.tables_in ?? 12, tables_out: f.tables_out ?? 12, with_menu: f.with_menu,
        owner: { full_name: f.full_name, phone: f.phone || undefined, username: f.username.toLowerCase(), password: f.password } });
      toast(`U krijua "${r.name}". Pronari hyn me: ${r.owner_username}`, 'ok', 8000); draw();
    } }] });
  }
  function editModal(b) {
    const m = modal({ title: b.name, body: html`
      <div class="grid2"><label class="f">Emri<input name="name" value="${b.name}"></label><label class="f">Qyteti<input name="city" value="${b.city || ''}"></label></div>
      <label class="f">Shënime<textarea name="notes">${b.notes || ''}</textarea></label>
      <label class="check"><input type="checkbox" name="active" ${b.active ? raw('checked') : ''}> Aktiv (çaktivizimi nxjerr menjëherë gjithë stafin e lokalit)</label>
      <h4>Fjalëkalim i ri për pronarin (${b.owner_username || '—'})</h4>
      <div class="row"><input name="pw" type="text" placeholder="min. 8 shenja" autocomplete="off" style="flex:1"><button class="btn" id="rpw">Rivendos</button></div>`,
    actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => {
      const f = formData(m.el);
      if (b.active && !f.active && !(await confirmDialog(`Ta pezulloj "${b.name}"? Stafi nuk do të mund të hyjë.`, { danger: true, label: 'Pezullo' }))) return false;
      await patch(`/businesses/${b.id}`, { name: f.name, city: f.city, notes: f.notes || null, active: f.active }); toast('U ruajt.', 'ok'); draw();
    } }] });
    $('#rpw', m.el).addEventListener('click', async () => {
      const pw = $('[name=pw]', m.el).value; if (pw.length < 8) return toast('Të paktën 8 shenja.', 'warn');
      try { await post(`/businesses/${b.id}/owner-password`, { password: pw }); toast('Fjalëkalimi u rivendos; pronari e ndryshon në hyrje.', 'ok'); } catch (e) { toast(e.message, 'bad'); }
    });
  }
  await draw();
}
