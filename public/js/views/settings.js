import { get, post, patch, put, del } from '../api.js';
import { html, raw, $, $$, icon, toast, modal, table, formData, imageToDataUrl, confirmDialog, dateTime, download } from '../ui.js';
import { can, state } from '../app.js';
import { showInvoice } from '../receipt.js';

let tab = null;

export async function render(el) {
  const tabs = [can('settings.manage') && ['biz', 'Biznesi'], can('fiscal.manage', 'fiscal.view') && ['fiscal', 'Fiskalizimi'], can('tables.manage') && ['tables', 'Sektorët & tavolinat'], can('settings.manage') && ['pay', 'Mënyrat e pagesës'], can('system.manage') && ['sys', 'Sistemi & siguria']].filter(Boolean);
  if (state.isSuper && !state.lokal) tabs.splice(0, tabs.length, ['sys', 'Sistemi & siguria']);
  if (!tab || !tabs.some(t => t[0] === tab)) tab = tabs[0][0];
  const draw = async () => {
    el.innerHTML = html`<div class="vhead"><h1>Cilësimet</h1></div><div class="tabs">${tabs.map(([k, t]) => html`<button data-tab="${k}" class="${tab === k ? 'on' : ''}">${t}</button>`)}</div><div id="sb"></div>`;
    $$('[data-tab]', el).forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; draw(); }));
    const sb = $('#sb', el);
    if (tab === 'biz') return biz(sb);
    if (tab === 'fiscal') return fiscalTab(sb);
    if (tab === 'tables') return tablesTab(sb);
    if (tab === 'pay') return payTab(sb);
    if (tab === 'sys') return sysTab(sb);
  };
  await draw();
}

async function biz(sb) {
  const s = await get('/settings');
  let logo = s.business.logo || null;
  sb.innerHTML = html`<form id="bf" class="col" style="max-width:820px">
    <div class="card stack"><h3>Biznesi</h3>
      <div class="grid2"><label class="f">Emri i biznesit<input name="name" value="${s.business.name}" maxlength="80"></label><label class="f">NIPT<input name="nipt" value="${s.business.nipt || ''}" maxlength="20"></label></div>
      <div class="grid2"><label class="f">Adresa<input name="address" value="${s.business.address || ''}"></label><label class="f">Telefoni<input name="phone" value="${s.business.phone || ''}"></label></div>
      <label class="f">Teksti në fund të faturës<input name="receipt_footer" value="${s.business.receipt_footer || ''}" maxlength="160"></label>
      <div class="drop"><span id="lg">${logo ? html`<img src="${logo}" alt="">` : html`<span class="thumb">Logo</span>`}</span><div class="col" style="gap:6px"><input type="file" id="lf" accept="image/png,image/jpeg,image/webp"><button type="button" class="btn sm" id="lrm">Hiq logon</button></div></div></div>
    <div class="card stack"><h3>Monedha & tatimi</h3>
      <div class="grid3"><label class="f">Kodi<input name="ccode" value="${s.currency.code}" maxlength="3"></label><label class="f">Simboli<input name="csym" value="${s.currency.symbol}" maxlength="5"></label><label class="f">Decimale<input name="cdec" type="number" min="0" max="2" value="${s.currency.decimals}"></label></div>
      <div class="grid3"><label class="f">Emri i tatimit<input name="tlabel" value="${s.tax.label}" maxlength="20"></label><label class="f">Norma %<input name="trate" type="number" min="0" max="100" step="any" value="${s.tax.rate}"></label>
        <div class="col" style="gap:0;justify-content:end"><label class="check"><input type="checkbox" name="tenabled" ${s.tax.enabled ? raw('checked') : ''}> Aktiv</label><label class="check"><input type="checkbox" name="tincluded" ${s.tax.included ? raw('checked') : ''}> I përfshirë në çmim</label></div></div></div>
    <div class="card stack"><h3>Orari & operimi</h3>
      <div class="grid3"><label class="f">Hapet<input name="open" type="time" value="${s.hours.open}"></label><label class="f">Mbyllet<input name="close" value="${s.hours.close}" pattern="\\d{2}:\\d{2}"></label>
        <label class="f">Dita e punës fillon në orën<input name="dsh" type="number" min="0" max="12" value="${s.hours.day_start_hour}"></label></div>
      <p class="mut small" style="margin:0">Shitjet pas mesnate deri në këtë orë llogariten në xhiron e ditës së mëparshme.</p>
      <div class="grid2"><label class="f">Zona kohore<input name="timezone" value="${s.timezone}"></label>
        <label class="f">Kur stoku nuk mjafton<select name="stock_policy">${[['allow', 'Lejo shitjen pa paralajmërim'], ['warn', 'Lejo, por paralajmëro menaxherin'], ['block', 'Blloko (vetëm menaxheri e lejon)']].map(([k, t]) => html`<option value="${k}" ${s.stock_policy === k ? raw('selected') : ''}>${t}</option>`)}</select></label></div>
      <label class="check"><input type="checkbox" name="reservations_enabled" ${s.reservations_enabled ? raw('checked') : ''}> Rezervimet e tavolinave aktive</label>
      <label class="f">Kategoritë e shpenzimeve (të ndara me presje)<input name="expcats" value="${(s.expense_categories || []).join(', ')}"></label></div>
    <div class="card stack"><h3>Printimi & terminali</h3>
      <div class="grid2"><label class="f">Gjerësia e letrës së printerit<select name="rwidth"><option value="80" ${s.receipt?.width !== 58 ? raw('selected') : ''}>80 mm</option><option value="58" ${s.receipt?.width === 58 ? raw('selected') : ''}>58 mm</option></select></label>
        <div class="col" style="gap:0;justify-content:end"><label class="check"><input type="checkbox" name="rauto" ${s.receipt?.auto_print !== false ? raw('checked') : ''}> Printo faturën automatikisht pas pagesës</label>
        <label class="check"><input type="checkbox" name="pin_login" ${s.pin_login !== false ? raw('checked') : ''}> Hyrje me PIN (prekni emrin + PIN) në ekranin e hyrjes</label></div></div>
      <p class="mut small" style="margin:0">Për printim pa dritaren e konfirmimit, hapni Chrome me <code>--kiosk-printing</code> dhe vendosni printerin termik si të paracaktuar.</p></div>
    <div><button class="btn pri lg">Ruaj cilësimet</button></div></form>`.s;
  $('#lf', sb).addEventListener('change', async e => { try { logo = await imageToDataUrl(e.target.files[0], 256); $('#lg', sb).innerHTML = html`<img src="${logo}" alt="">`.s; } catch (x) { toast(x.message, 'bad'); } });
  $('#lrm', sb).addEventListener('click', () => { logo = null; $('#lg', sb).innerHTML = '<span class="thumb">Logo</span>'; });
  $('#bf', sb).addEventListener('submit', async e => {
    e.preventDefault(); const f = formData(e.target);
    try {
      await put('/settings', {
        business: { name: f.name, address: f.address, nipt: f.nipt, phone: f.phone, receipt_footer: f.receipt_footer, logo },
        currency: { code: f.ccode.toUpperCase(), symbol: f.csym, decimals: f.cdec ?? 0 },
        tax: { enabled: f.tenabled, rate: f.trate ?? 0, included: f.tincluded, label: f.tlabel || 'TVSH' },
        hours: { open: f.open, close: f.close, day_start_hour: f.dsh ?? 0 }, timezone: f.timezone, stock_policy: f.stock_policy,
        reservations_enabled: f.reservations_enabled, expense_categories: f.expcats.split(',').map(x => x.trim()).filter(Boolean),
        receipt: { width: Number(f.rwidth), auto_print: f.rauto }, pin_login: f.pin_login,
      });
      toast('Cilësimet u ruajtën.', 'ok'); setTimeout(() => location.reload(), 700);
    } catch (x) { toast(x.message, 'bad'); }
  });
}

async function tablesTab(sb) {
  const d = await get('/sectors');
  sb.innerHTML = html`<div class="row" style="margin-bottom:14px"><button class="btn" id="nsec">${icon('plus')} Sektor</button><span class="mut small">Rreshti/Kolona përcaktojnë vendosjen në planin e sallës (bosh = renditje automatike).</span></div>
    ${d.sectors.map(s => { const ts = d.tables.filter(t => t.sector_id === s.id); return html`<div class="card" style="margin-bottom:16px">
      <div class="row" style="margin-bottom:12px"><h3 style="margin:0">${s.name}</h3>${s.active ? '' : html`<span class="tag">Joaktiv</span>`}<span class="mut small">${ts.filter(t => t.active).length} tavolina aktive</span><span class="grow"></span>
        <button class="btn sm" data-es="${s.id}">Ndrysho sektorin</button><button class="btn sm ok" data-at="${s.id}">${icon('plus')} Shto tavolina</button></div>
      ${table([{ h: 'Nr.', r: t => html`<b>${t.number}</b>` }, { h: 'Vende', k: 'capacity' }, { h: 'Rreshti', r: t => t.pos_y != null ? t.pos_y + 1 : '—' }, { h: 'Kolona', r: t => t.pos_x != null ? t.pos_x + 1 : '—' },
        { h: 'Statusi', r: t => t.active ? html`<span class="tag ok">Aktive</span>` : html`<span class="tag">Joaktive</span>` },
        { h: '', cls: 'act', r: t => html`<button class="btn sm icon" data-et="${t.id}" aria-label="Ndrysho">${icon('edit')}</button><button class="btn sm icon" data-dt="${t.id}" aria-label="Fshi">${icon('trash')}</button>` }], ts, { empty: 'Asnjë tavolinë.' })}</div>`; })}`.s;
  const reload = () => tablesTab(sb);
  $('#nsec', sb).addEventListener('click', () => { const m = modal({ title: 'Sektor i ri', body: html`<div class="grid2"><label class="f">Emri<input name="name" placeholder="p.sh. Tarraca"></label><label class="f">Kodi (1–3 shkronja)<input name="code" maxlength="3" placeholder="T"></label></div>`,
    actions: [{ label: 'Anulo' }, { label: 'Krijo', cls: 'pri', onClick: async () => { const f = formData(m.el); await post('/sectors', { name: f.name, code: f.code, sort: d.sectors.length + 1 }); toast('Sektori u krijua.', 'ok'); reload(); } }] }); });
  $$('[data-es]', sb).forEach(b => b.addEventListener('click', () => { const s = d.sectors.find(x => x.id === +b.dataset.es); const m = modal({ title: s.name, body: html`<div class="grid2"><label class="f">Emri<input name="name" value="${s.name}"></label><label class="f">Renditja<input name="sort" type="number" value="${s.sort}"></label></div><label class="check"><input type="checkbox" name="active" ${s.active ? raw('checked') : ''}> Aktiv</label>`,
    actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => { await patch(`/sectors/${s.id}`, formData(m.el)); toast('U ruajt.', 'ok'); reload(); } }] }); }));
  $$('[data-at]', sb).forEach(b => b.addEventListener('click', () => { const m = modal({ title: 'Shto tavolina', body: html`<div class="grid2"><label class="f">Sa tavolina?<input name="count" type="number" min="1" max="50" value="1"></label><label class="f">Vende për tavolinë<input name="capacity" type="number" min="1" value="4"></label></div><p class="mut small" style="margin:0">Numërohen automatikisht pas numrit më të madh ekzistues.</p>`,
    actions: [{ label: 'Anulo' }, { label: 'Shto', cls: 'pri', onClick: async () => { const f = formData(m.el); await post('/tables', { sector_id: +b.dataset.at, count: f.count || 1, capacity: f.capacity || 4 }); toast('Tavolinat u shtuan.', 'ok'); reload(); } }] }); }));
  $$('[data-et]', sb).forEach(b => b.addEventListener('click', () => { const t = d.tables.find(x => x.id === +b.dataset.et); const m = modal({ title: `Tavolina ${t.number}`, body: html`
      <div class="grid2"><label class="f">Numri<input name="number" type="number" min="1" value="${t.number}"></label><label class="f">Vende<input name="capacity" type="number" min="1" value="${t.capacity}"></label></div>
      <div class="grid2"><label class="f">Rreshti në plan<input name="row" type="number" min="1" value="${t.pos_y != null ? t.pos_y + 1 : ''}"></label><label class="f">Kolona në plan<input name="col" type="number" min="1" value="${t.pos_x != null ? t.pos_x + 1 : ''}"></label></div>
      <label class="f">Sektori<select name="sector_id">${d.sectors.map(s => html`<option value="${s.id}" ${s.id === t.sector_id ? raw('selected') : ''}>${s.name}</option>`)}</select></label>
      <label class="check"><input type="checkbox" name="active" ${t.active ? raw('checked') : ''}> Aktive</label>`,
    actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => { const f = formData(m.el);
      await patch(`/tables/${t.id}`, { number: f.number, capacity: f.capacity, sector_id: +f.sector_id, active: f.active, pos_y: f.row ? f.row - 1 : null, pos_x: f.col ? f.col - 1 : null }); toast('U ruajt.', 'ok'); reload(); } }] }); }));
  $$('[data-dt]', sb).forEach(b => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Ta heq këtë tavolinë? Nëse ka histori porosish, do të çaktivizohet.', { danger: true, label: 'Hiqe' }))) return;
    try { const r = await del(`/tables/${b.dataset.dt}`); toast(r.deactivated ? 'Tavolina u çaktivizua (ka histori).' : 'Tavolina u fshi.', 'ok'); reload(); } catch (x) { toast(x.message, 'bad'); }
  }));
}

async function payTab(sb) {
  const ms = await get('/payment-methods');
  sb.innerHTML = html`<div class="row" style="margin-bottom:14px"><button class="btn" id="nm">${icon('plus')} Mënyrë pagese</button></div><div class="card flat">${table([
    { h: 'Emri', r: m => html`<b>${m.name}</b> <span class="mut small">${m.code}</span>` }, { h: 'Lloji', r: m => m.is_cash ? 'Cash (në arkë)' : 'Jo-cash' },
    { h: 'Statusi', r: m => m.active ? html`<span class="tag ok">Aktive</span>` : html`<span class="tag">Joaktive</span>` },
    { h: '', cls: 'act', r: m => html`<button class="btn sm" data-tg="${m.id}" ${m.is_cash ? raw('disabled') : ''}>${m.active ? 'Çaktivizo' : 'Aktivizo'}</button>` }], ms)}</div>`.s;
  $('#nm', sb).addEventListener('click', () => { const m = modal({ title: 'Mënyrë e re pagese', body: html`<div class="grid2"><label class="f">Emri<input name="name" placeholder="p.sh. Transfertë bankare"></label><label class="f">Kodi<input name="code" placeholder="bank"></label></div><label class="check"><input type="checkbox" name="is_cash"> Futet në arkë si cash</label>`,
    actions: [{ label: 'Anulo' }, { label: 'Shto', cls: 'pri', onClick: async () => { await post('/payment-methods', formData(m.el)); toast('U shtua.', 'ok'); payTab(sb); } }] }); });
  $$('[data-tg]', sb).forEach(b => b.addEventListener('click', async () => { const m = ms.find(x => x.id === +b.dataset.tg); try { await patch(`/payment-methods/${m.id}`, { active: !m.active }); payTab(sb); } catch (x) { toast(x.message, 'bad'); } }));
}

async function sysTab(sb) {
  const ss = await get('/system/sessions');
  sb.innerHTML = html`<div class="cards"><div class="card stack"><h3>Kopje rezervë</h3><p class="mut" style="margin:0">Shkarkon të gjitha të dhënat (menu, porosi, pagesa, inventar, audit) në një skedar JSON. Ruajeni jashtë kompjuterit të lokalit.</p>
      <button class="btn pri" id="bk">${icon('download')} Shkarko kopjen</button></div>
    <div class="card stack"><h3>Rikthim nga kopja</h3><p class="mut" style="margin:0">Zëvendëson <b>të gjitha</b> të dhënat aktuale me ato të kopjes. Të gjithë dalin nga sistemi.</p>
      <input type="file" id="rs" accept="application/json,.json"></div></div>
    <h2 style="margin:24px 0 12px">Sesionet aktive</h2><div class="card flat">${table([{ h: 'Përdoruesi', k: 'username' }, { h: 'Hyrja', r: s => dateTime(s.created_at) }, { h: 'Aktiviteti i fundit', r: s => dateTime(s.last_seen) }, { h: 'IP', k: 'ip' },
      { h: 'Pajisja', r: s => html`<span class="small mut">${(s.user_agent || '').slice(0, 60)}</span>` }, { h: '', cls: 'act', r: s => html`<button class="btn sm bad" data-rv="${s.user_id}">Nxirr</button>` }], ss, { empty: 'Asnjë.' })}</div>`.s;
  $('#bk', sb).addEventListener('click', () => download('/api/system/backup'));
  $('#rs', sb).addEventListener('change', async e => {
    const file = e.target.files[0]; if (!file) return;
    let data; try { data = JSON.parse(await file.text()); } catch { return toast('Skedari nuk është JSON i vlefshëm.', 'bad'); }
    if (!(await confirmDialog(`Të rikthehen të dhënat nga kopja e ${data.created_at ? dateTime(data.created_at) : 'panjohur'}? Të dhënat aktuale do të zëvendësohen.`, { danger: true, label: 'Rikthe' }))) return;
    try {
      const r = await fetch('/api/system/restore', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'pos' }, body: JSON.stringify(data) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error);
      toast(j.message, 'ok'); setTimeout(() => location.reload(), 1200);
    } catch (x) { toast(x.message, 'bad'); }
  });
  $$('[data-rv]', sb).forEach(b => b.addEventListener('click', async () => { if (!(await confirmDialog('Ta nxjerr këtë përdorues nga të gjitha pajisjet?', { danger: true, label: 'Nxirr' }))) return; await post(`/system/sessions/${b.dataset.rv}/revoke`); toast('U nxor.', 'ok'); sysTab(sb); }));
}

const FST = { fiscalized: ['Fiskalizuar', 'ok'], pending: ['Në pritje', 'warn'], error: ['Gabim', 'bad'], nonfiscal: ['Jo-fiskale', ''] };
async function fiscalTab(sb) {
  const st = await get('/fiscal/status'), c = st.config, mg = can('fiscal.manage');
  const inv = await get('/fiscal/invoices?limit=100');
  sb.innerHTML = html`
    <div class="kpis">
      <div class="kpi ${c.enabled ? 'hero' : ''}"><span>Fiskalizimi</span><b>${c.enabled ? 'Aktiv' : 'Joaktiv'}</b><small>${c.environment === 'prod' ? 'Mjedisi i punës (prodhim)' : 'Mjedisi i testimit'}</small></div>
      <div class="kpi"><span>Të fiskalizuara</span><b>${st.counts.fiscalized || 0}</b></div>
      <div class="kpi"><span>Në pritje (pa internet)</span><b class="${st.counts.pending ? 'neg' : ''}">${st.counts.pending || 0}</b><small>${st.near_deadline ? `${st.near_deadline} afër afatit 48 orë!` : 'dërgohen automatikisht çdo minutë'}</small></div>
      <div class="kpi"><span>Të refuzuara</span><b class="${st.counts.error ? 'neg' : ''}">${st.counts.error || 0}</b></div>
      <div class="kpi"><span>Certifikata</span><b style="font-size:18px">${st.cert ? `deri ${st.cert.valid_to.slice(0, 10)}` : 'Mungon'}</b><small>${st.cert ? st.cert.subject : st.cert_error || 'Ngarkoni skedarin .p12'}</small></div>
    </div>
    ${st.missing_operator_codes.length ? html`<p class="tag warn" style="margin:0 0 16px;white-space:normal">Pa kod operatori (nuk mund të arkëtojnë kur fiskalizimi është aktiv): ${st.missing_operator_codes.map(u => u.name).join(', ')} — plotësojeni te Punonjësit.</p>` : ''}
    ${mg ? html`<div class="cards" style="margin-bottom:18px">
      <form class="card stack" id="ff"><h3>Kodet nga portali i Tatimeve (e-Albania / self-care)</h3>
        <label class="check"><input type="checkbox" name="enabled" ${c.enabled ? raw('checked') : ''}> Aktivizo fiskalizimin</label>
        <div class="grid2"><label class="f">Mjedisi<select name="environment"><option value="test" ${c.environment !== 'prod' ? raw('selected') : ''}>Testim</option><option value="prod" ${c.environment === 'prod' ? raw('selected') : ''}>Prodhim (fatura reale)</option></select></label>
          <label class="f">NIPT<input value="${st.nipt || ''}" disabled title="Ndryshohet te Biznesi"></label></div>
        <div class="grid2"><label class="f">Kodi i njësisë së biznesit<input name="bu_code" value="${c.bu_code || ''}" placeholder="gm278xs280"></label>
          <label class="f">Kodi i arkës (TCR)<input name="tcr_code" value="${c.tcr_code || ''}" placeholder="nr041pe446"></label></div>
        <div class="grid2"><label class="f">Kodi i softuerit<input name="soft_code" value="${c.soft_code || ''}"></label>
          <label class="f">Kodi i mirëmbajtësit<input name="maintainer_code" value="${c.maintainer_code || ''}"></label></div>
        <label class="f">Qyteti (në faturë)<input name="town" value="${c.town || ''}"></label>
        <details><summary class="mut small" style="cursor:pointer">Të avancuara</summary><div class="col" style="margin-top:10px">
          <label class="f">Adresa e CIS (testim)<input name="endpoint_test" value="${c.endpoint_test}"></label><label class="f">Adresa e CIS (prodhim)<input name="endpoint_prod" value="${c.endpoint_prod}"></label>
          <label class="f">Verifikimi QR (testim)<input name="verify_url_test" value="${c.verify_url_test}"></label><label class="f">Verifikimi QR (prodhim)<input name="verify_url_prod" value="${c.verify_url_prod}"></label>
          <label class="f">Koha e pritjes (ms)<input name="timeout_ms" type="number" value="${c.timeout_ms || 6000}"></label></div></details>
        <button class="btn pri">Ruaj</button></form>
      <div class="card stack"><h3>Certifikata elektronike</h3>
        <p class="mut" style="margin:0">Skedari <b>.p12</b> që merrni nga portali i Tatimeve. Ruhet i enkriptuar në server dhe nuk shfaqet më.</p>
        <input type="file" id="cf" accept=".p12,.pfx,application/x-pkcs12"><label class="f">Fjalëkalimi i certifikatës<input type="password" id="cp" autocomplete="off"></label>
        <button class="btn" id="cup">Ngarko certifikatën</button>
        <h3 style="margin-top:12px">Deklarimet e arkës</h3>
        ${st.deposits.length ? st.deposits.slice(0, 6).map(d => html`<div class="row small"><span class="tag ${d.status === 'registered' ? 'ok' : d.status === 'error' ? 'bad' : 'warn'}">${d.operation}</span><span>${d.amount} · ${d.change_datetime.slice(0, 16).replace('T', ' ')}</span><span class="grow"></span>${d.status !== 'registered' ? html`<button class="btn sm" data-dr="${d.id}">Ridërgo</button>` : ''}</div>${d.last_error && d.status !== 'registered' ? html`<div class="mut small">${d.last_error}</div>` : ''}`) : html`<div class="mut small">Asnjë deklarim ende. Bëhet automatikisht kur hapet arka.</div>`}
      </div></div>` : ''}
    <h2 style="margin:6px 0 12px">Faturat e fundit</h2>
    <div class="card flat">${table([
      { h: 'Nr.', r: i => html`<b>${i.inv_num}</b>${i.kind === 'corrective' ? html`<div class="mut small">korrigjon ${i.ref_inv_num}</div>` : ''}` },
      { h: 'Data', r: i => i.issue_datetime.slice(0, 16).replace('T', ' ') }, { h: 'Tavolina', r: i => i.table_label || '' }, { h: 'Operatori', k: 'operator_name' },
      { h: 'Totali', cls: 'num', r: i => html`<b>${i.total}</b>` },
      { h: 'Statusi', r: i => html`<span class="tag ${FST[i.status][1]}">${FST[i.status][0]}</span>${i.near_deadline ? html` <span class="tag bad">afati 48h</span>` : ''}${i.last_error && i.status !== 'fiscalized' ? html`<div class="mut small">${i.last_error}</div>` : ''}${i.fic ? html`<div class="mut small">NIVF ${i.fic}</div>` : ''}` },
      { h: '', cls: 'act', r: i => html`${['pending', 'error'].includes(i.status) ? html`<button class="btn sm" data-rt="${i.id}">Ridërgo</button>` : ''}<button class="btn sm" data-sh="${i.id}">Shiko</button>` },
    ], inv, { empty: 'Asnjë faturë ende.' })}</div>`.s;
  $$('[data-sh]', sb).forEach(b => b.addEventListener('click', () => showInvoice(+b.dataset.sh)));
  $$('[data-rt]', sb).forEach(b => b.addEventListener('click', async () => { b.disabled = true; try { const r = await post(`/fiscal/invoices/${b.dataset.rt}/retry`); toast(r?.status === 'fiscalized' ? 'U fiskalizua.' : `Ende: ${r?.status}. ${r?.last_error || ''}`, r?.status === 'fiscalized' ? 'ok' : 'warn', 7000); fiscalTab(sb); } catch (e) { toast(e.message, 'bad'); b.disabled = false; } }));
  $$('[data-dr]', sb).forEach(b => b.addEventListener('click', async () => { try { const r = await post(`/fiscal/deposits/${b.dataset.dr}/retry`); toast(r.status === 'registered' ? 'U deklarua.' : (r.last_error || r.status), r.status === 'registered' ? 'ok' : 'warn'); fiscalTab(sb); } catch (e) { toast(e.message, 'bad'); } }));
  $('#ff', sb)?.addEventListener('submit', async e => {
    e.preventDefault(); const f = formData(e.target);
    const body = { enabled: f.enabled, environment: f.environment, bu_code: f.bu_code.toLowerCase(), tcr_code: f.tcr_code.toLowerCase(), soft_code: f.soft_code.toLowerCase(), maintainer_code: f.maintainer_code.toLowerCase(), town: f.town,
      endpoint_test: f.endpoint_test, endpoint_prod: f.endpoint_prod, verify_url_test: f.verify_url_test, verify_url_prod: f.verify_url_prod, timeout_ms: f.timeout_ms || 6000 };
    if (body.enabled && body.environment === 'prod' && !(await confirmDialog('Në mjedisin e prodhimit çdo faturë dërgohet si faturë reale te Tatimet. Vazhdoni?', { label: 'Po, aktivizo' }))) return;
    try { await put('/fiscal/config', body); toast('U ruajt.', 'ok'); fiscalTab(sb); } catch (x) { toast(x.message, 'bad'); }
  });
  $('#cup', sb)?.addEventListener('click', async () => {
    const file = $('#cf', sb).files[0], pw = $('#cp', sb).value;
    if (!file || !pw) return toast('Zgjidhni skedarin dhe shkruani fjalëkalimin.', 'warn');
    const b64 = await new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(file); });
    try { const r = await post('/fiscal/certificate', { p12_base64: b64, password: pw }); toast(`Certifikata u ngarkua (deri ${r.valid_to.slice(0, 10)}).`, 'ok'); fiscalTab(sb); } catch (x) { toast(x.message, 'bad'); }
  });
}
