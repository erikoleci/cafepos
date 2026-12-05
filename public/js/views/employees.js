import { get, post, patch, del } from '../api.js';
import { html, raw, $, $$, icon, toast, modal, table, formData, dateTime, confirmDialog, esc } from '../ui.js';
import { can, state } from '../app.js';

let tab = 'list';
const ACT = { 'auth.login': 'Hyrje', 'auth.logout': 'Dalje', 'auth.logout_end_shift': 'Dalje + mbyllje turni', 'order.open': 'Hapi tavolinë', 'order.item_add': 'Shtoi artikull', 'order.send': 'Dërgoi porosi',
  'payment.create': 'Arkëtoi', 'order.close': 'Mbylli porosi', 'order.item_void': 'Anuloi artikull', 'order.void': 'Anuloi porosi', 'order.transfer': 'Kaloi tavolinë', 'stock_request.create': 'Kërkesë malli' };

export async function render(el) {
  const draw = async () => {
    const [emps, rolesData] = await Promise.all([get('/employees'), get('/roles')]);
    const roles = rolesData.roles;
    const manageable = roles.filter(r => state.me.role === 'superadmin' || (r.rank < state.me.rank && (r.rank < 50 || can('employees.manage_admins'))));
    el.innerHTML = html`<div class="vhead"><h1>Punonjësit</h1><button class="btn pri" id="add">${icon('plus')} Punonjës i ri</button></div>
      <div class="tabs"><button data-tab="list" class="${tab === 'list' ? 'on' : ''}">Llogaritë</button>${can('roles.manage') ? html`<button data-tab="roles" class="${tab === 'roles' ? 'on' : ''}">Rolet & lejet</button>` : ''}</div><div id="eb"></div>`;
    $$('[data-tab]', el).forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; draw(); }));
    $('#add', el).addEventListener('click', () => edit(null, manageable));
    const eb = $('#eb', el);
    if (tab === 'roles') return rolesTab(eb, rolesData);
    const canEdit = e => e.id === state.me.id || manageable.some(r => r.id === e.role_id);
    eb.innerHTML = html`<div class="card flat">${table([
      { h: 'Punonjësi', r: e => html`<b>${e.full_name || e.username}</b><div class="mut small">@${e.username}${e.position ? ` · ${e.position}` : ''}</div>` },
      { h: 'Roli', r: e => html`<span class="tag ${e.rank >= 50 ? 'info' : ''}">${e.role_name}</span>${e.operator_code ? html`<div class="mut small">Op: ${e.operator_code}</div>` : ''}${e.has_pin ? html` <span class="tag">PIN</span>` : ''}` },
      { h: 'Statusi', r: e => html`${e.active ? html`<span class="tag ok">Aktiv</span>` : html`<span class="tag bad">Pezulluar</span>`} ${e.on_shift_since ? html`<span class="tag warn">Në turn</span>` : ''}${e.locked_until && new Date(e.locked_until) > new Date() ? html` <span class="tag bad">Bllokuar</span>` : ''}` },
      { h: 'Hyrja e fundit', r: e => dateTime(e.last_login) },
      { h: '', cls: 'act', r: e => canEdit(e) ? html`${e.rank < 100 ? html`<button class="btn sm pri" data-pin="${e.id}">Kodi</button>` : ''}<button class="btn sm icon" data-ed="${e.id}" aria-label="Ndrysho">${icon('edit')}</button><button class="btn sm" data-act="${e.id}">Aktiviteti</button><button class="btn sm" data-pw="${e.id}">Fjalëkalimi</button>` : '' },
    ], emps)}</div>`.s;
    const find = id => emps.find(e => e.id === +id);
    $$('[data-ed]', eb).forEach(b => b.addEventListener('click', () => edit(find(b.dataset.ed), manageable)));
    $$('[data-pw]', eb).forEach(b => b.addEventListener('click', () => resetPw(find(b.dataset.pw))));
    $$('[data-pin]', eb).forEach(b => b.addEventListener('click', () => pinModal(find(b.dataset.pin))));
    $$('[data-act]', eb).forEach(b => b.addEventListener('click', () => activity(find(b.dataset.act))));
  };

  // Pronari i ndryshon kamarierit kodin e hyrjes (1–8 shifra, unik në lokal)
  function pinModal(e) {
    const m = modal({ title: `Kodi i hyrjes · ${e.full_name || e.username}`, body: html`
      <p class="mut" style="margin:0">${e.has_pin ? 'Ka kod. Shkruani kodin e ri; i vjetri nuk vlen më.' : 'Nuk ka ende kod. Shkruani një kod që të hyjë pa fjalëkalim.'}</p>
      <label class="f">Kodi i ri (sa shifra të doni, p.sh. 7 ose 4827)<input name="pin" inputmode="numeric" maxlength="8" autocomplete="off"></label>
      ${e.has_pin ? html`<label class="check"><input type="checkbox" name="pin_remove"> Hiq kodin (hyn vetëm me fjalëkalim)</label>` : ''}`,
    actions: [{ label: 'Anulo' }, { label: 'Ruaj kodin', cls: 'pri', onClick: async () => {
      const f = formData(m.el);
      const pin = String(f.pin ?? '').trim();
      if (!pin && !f.pin_remove) { toast('Shkruani kodin e ri.', 'warn'); return false; }
      if (pin && !/^\d{1,8}$/.test(pin)) { toast('Kodi ka vetëm shifra (1 deri 8).', 'warn'); return false; }
      try { await patch(`/employees/${e.id}`, { pin: pin || '' }); }
      catch (x) { toast(x.message, 'bad', 7000); return false; }
      toast(pin ? `${e.full_name || e.username} hyn tani me kodin ${pin}.` : 'Kodi u hoq.', 'ok', 7000); draw();
    } }] });
    $('[name=pin]', m.el).focus();
  }

  function edit(e, roles) {
    const self = e && e.id === state.me.id;
    const m = modal({ title: e ? (e.full_name || e.username) : 'Punonjës i ri', wide: true, body: html`
      <div class="grid2"><label class="f">Emri dhe mbiemri<input name="full_name" value="${e?.full_name || ''}" maxlength="80"></label>
        <label class="f">Emri i përdoruesit (për hyrje)<input name="username" value="${e?.username || ''}" ${e ? raw('disabled') : ''} autocapitalize="none" placeholder="p.sh. ana.k"></label></div>
      ${e ? '' : html`<label class="f">Fjalëkalimi (opsional — kamarieri me kod nuk ka nevojë; min. 8 nëse e vendosni)<input name="password" type="text" autocomplete="off" placeholder="bosh = hyn vetëm me kod"></label>`}
      <div class="grid2"><label class="f">Roli<select name="role_id" ${self ? raw('disabled') : ''}>${(self ? [{ id: e.role_id, name: e.role_name }] : roles).map(r => html`<option value="${r.id}" ${r.id === e?.role_id ? raw('selected') : ''}>${r.name}</option>`)}</select></label>
        <label class="f">Pozicioni<input name="position" value="${e?.position || ''}" maxlength="40" placeholder="p.sh. Kamarier, Banakier"></label></div>
      <div class="grid2"><label class="f">Kodi i operatorit (Tatimet)<input name="operator_code" value="${e?.operator_code || ''}" placeholder="p.sh. yv791xd353" autocapitalize="none"></label>
        <label class="f">Kodi i hyrjes (sa shifra të doni, unik në lokal)${e?.has_pin ? ' · ka kod' : ''}<input name="pin" inputmode="numeric" maxlength="8" pattern="\d{1,8}" placeholder="${e?.has_pin ? 'bosh = mbaje kodin' : 'p.sh. 4827'}" autocomplete="off"></label></div>
      ${e?.has_pin ? html`<label class="check"><input type="checkbox" name="pin_remove"> Hiq kodin e hyrjes</label>` : ''}
      <div class="grid2"><label class="f">Telefoni<input name="phone" value="${e?.phone || ''}" maxlength="40"></label><label class="f">Data e punësimit<input name="hire_date" type="date" value="${e?.hire_date ? String(e.hire_date).slice(0, 10) : ''}"></label></div>
      <label class="f">Shënime<textarea name="notes" maxlength="300">${e?.notes || ''}</textarea></label>
      ${e && !self ? html`<label class="check"><input type="checkbox" name="active" ${e.active ? raw('checked') : ''}> Llogaria aktive (çaktivizimi e nxjerr menjëherë nga sistemi)</label>` : ''}`,
    actions: [...(e && !self ? [{ label: 'Fshi', cls: 'bad', onClick: async () => {
      if (!(await confirmDialog(`Ta fshij përfundimisht ${e.full_name || e.username}? Nëse ka transaksione, duhet ta pezulloni.`, { danger: true, label: 'Fshi' }))) return false;
      await del(`/employees/${e.id}`); toast('U fshi.', 'ok'); draw();
    } }] : []), { label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => {
      const f = formData(m.el);
      const body = { full_name: f.full_name, position: f.position || null, phone: f.phone || null, hire_date: f.hire_date || null, notes: f.notes || null, operator_code: f.operator_code ? f.operator_code.toLowerCase() : null };
      if (f.pin) body.pin = f.pin; else if (f.pin_remove) body.pin = '';
      if (!self) body.role_id = +f.role_id;
      if (e) { if (!self) body.active = f.active; await patch(`/employees/${e.id}`, body); }
      else {
        if (!f.pin && !f.password) { toast('Vendosni kodin e hyrjes ose një fjalëkalim.', 'warn'); return false; }
        await post('/employees', { ...body, username: f.username.toLowerCase(), ...(f.password ? { password: f.password } : {}) });
      }
      toast(e ? 'U ruajt.' : f.pin ? `U krijua. ${f.full_name} hyn me kodin ${f.pin}.` : `Llogaria u krijua. Hyrja: ${f.username.toLowerCase()}`, 'ok', 7000); draw();
    } }] });
  }
  function resetPw(e) {
    const m = modal({ title: `Fjalëkalim i ri · ${e.full_name || e.username}`, body: html`<label class="f">Fjalëkalimi i përkohshëm (min. 8)<input name="password" type="text" minlength="8" autocomplete="off"></label><p class="mut small" style="margin:0">Punonjësi del nga të gjitha pajisjet dhe do ta ndryshojë në hyrjen e radhës.</p>`,
      actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => { const p = $('[name=password]', m.el).value; if (p.length < 8) { toast('Të paktën 8 shenja.', 'warn'); return false; } await post(`/employees/${e.id}/reset-password`, { password: p }); toast('Fjalëkalimi u ndryshua.', 'ok'); } }] });
  }
  async function activity(e) {
    const d = await get(`/employees/${e.id}/activity`);
    modal({ title: `Aktiviteti · ${e.full_name || e.username}`, wide: true, body: html`
      <h4>Turnet</h4>${table([{ h: 'Fillimi', r: s => dateTime(s.started_at) }, { h: 'Mbarimi', r: s => s.ended_at ? dateTime(s.ended_at) : html`<span class="tag ok">Në turn</span>` }], d.shifts.slice(0, 15), { empty: 'Asnjë turn.' })}
      <h4>Hyrjet</h4>${table([{ h: 'Hyrja', r: s => dateTime(s.created_at) }, { h: 'Dalja', r: s => dateTime(s.ended_at) }, { h: 'IP', k: 'ip' }], d.sessions.slice(0, 15), { empty: '—' })}
      <h4>Veprimet e fundit</h4>${table([{ h: 'Koha', r: l => dateTime(l.created_at) }, { h: 'Veprimi', r: l => ACT[l.action] || l.action }, { h: 'Detaje', r: l => html`<span class="small mut">${l.entity || ''} ${l.entity_id || ''} ${l.new_value ? esc(JSON.stringify(l.new_value)).slice(0, 120) : ''}</span>` }], d.logs.slice(0, 80), { empty: '—' })}` });
  }
  function rolesTab(eb, { roles, permissions }) {
    const groups = [...new Set(permissions.map(p => p.grp))];
    eb.innerHTML = html`<p class="mut" style="margin-top:0">Lejet kontrollohen në server për çdo veprim. Superadmini ka gjithmonë të gjitha lejet.</p>
      ${roles.filter(r => r.code !== 'superadmin').map(r => html`<div class="card" style="margin-bottom:16px"><div class="row" style="margin-bottom:10px"><h3 style="margin:0">${r.name}</h3><span class="grow"></span><button class="btn sm pri" data-save="${r.id}">Ruaj lejet</button></div>
        ${groups.map(g => html`<h4 style="margin:10px 0 4px">${g}</h4><div class="perm-grid">${permissions.filter(p => p.grp === g).map(p => html`<label class="check small"><input type="checkbox" data-r="${r.id}" value="${p.code}" ${r.perms.includes(p.code) ? raw('checked') : ''}> ${p.description}</label>`)}</div>`)}</div>`)}`.s;
    $$('[data-save]', eb).forEach(b => b.addEventListener('click', async () => {
      const id = +b.dataset.save, perms = $$(`[data-r="${id}"]`, eb).filter(c => c.checked).map(c => c.value);
      try { await fetchPut(`/roles/${id}/permissions`, { perms }); toast('Lejet u ruajtën. Vlejnë menjëherë.', 'ok'); } catch (x) { toast(x.message, 'bad'); }
    }));
  }
  await draw();
}
async function fetchPut(p, b) { const { put } = await import('../api.js'); return put(p, b); }
