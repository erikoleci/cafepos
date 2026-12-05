import { api, get, post, setAuthLost, connectEvents, disconnectEvents, onEvent } from './api.js';
import { html, raw, $, $$, esc, icon, toast, modal, fmt, time, device, numpad, toggleFullscreen } from './ui.js';

export const state = { me: null, perms: new Set(), business: {}, pending: 0 };
export const can = (...p) => p.some(x => state.perms.has(x));

// ---------- Aplikacioni (PWA): instalimi në Windows / Android ----------
let installPrompt = null;
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; document.querySelectorAll('.installbtn').forEach(b => b.classList.remove('hide')); });
window.addEventListener('appinstalled', () => { installPrompt = null; document.querySelectorAll('.installbtn').forEach(b => b.classList.add('hide')); toast('Aplikacioni u instalua. E gjeni në desktop dhe në menunë Start.', 'ok', 7000); });
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
async function installApp() {
  if (installPrompt) { installPrompt.prompt(); const r = await installPrompt.userChoice; if (r.outcome === 'accepted') installPrompt = null; return; }
  modal({ title: 'Instalo si aplikacion', body: html`${isInstalled() ? html`<p>Po e përdorni tashmë si aplikacion. ✓</p>` : html`
    <p style="margin:0"><b>Windows (Chrome ose Edge):</b> në shiritin e adresës, djathtas, shtypni ikonën <b>Instalo</b> (monitor me shigjetë), ose menuja <b>⋮ → Ruaj dhe ndaj → Instalo faqen si aplikacion</b>.</p>
    <p style="margin:0"><b>Android (Chrome):</b> menuja <b>⋮ → Shto në ekranin kryesor / Instalo aplikacionin</b>.</p>
    <p style="margin:0"><b>iPhone/iPad (Safari):</b> butoni <b>Ndaj</b> → <b>Shto në ekranin bazë</b>.</p>`}
    <p class="mut small" style="margin:0">Aplikacioni hapet në dritaren e vet, pa shiritin e browser-it, dhe përditësohet vetë. Nuk kërkon pagesë ose shkarkim nga dyqani.</p>`,
  actions: [{ label: 'Mbyll', cls: 'pri' }] });
}

const VIEWS = {
  businesses: { t: 'Lokalet', i: 'home', p: ['businesses.manage'], m: () => import('./views/businesses.js') },
  dashboard: { t: 'Paneli', i: 'home', p: ['reports.view'], m: () => import('./views/dashboard.js') },
  tables: { t: 'Tavolinat', i: 'tables', p: ['tables.view'], m: () => import('./views/tables.js') },
  pos: { t: 'Porosi e re', i: 'pos', p: ['tables.open'], m: () => import('./views/tables.js'), arg: 'new' },
  products: { t: 'Produktet', i: 'list', p: ['products.manage'], m: () => import('./views/products.js') },
  inventory: { t: 'Inventari', i: 'box', p: ['inventory.view', 'inventory.manage'], m: () => import('./views/inventory.js') },
  requests: { t: 'Çfarë duhet të marrim?', short: 'Kërkesat', i: 'cart', p: ['requests.create', 'requests.manage'], m: () => import('./views/requests.js') },
  register: { t: 'Arka', i: 'cash', p: ['register.view', 'register.operate'], m: () => import('./views/register.js') },
  staff: { t: 'Kamarierët', i: 'users', p: ['reports.view'], m: () => import('./views/staff.js') },
  backfill: { t: 'Shitjet e kaluara', short: 'Të kaluarat', i: 'clock', p: ['sales.backfill'], m: () => import('./views/backfill.js') },
  reports: { t: 'Raportet', i: 'chart', p: ['reports.view'], m: () => import('./views/reports.js') },
  myshift: { t: 'Turni im', i: 'clock', p: ['reports.own'], hideIf: ['reports.view'], m: () => import('./views/myshift.js') },
  employees: { t: 'Punonjësit', i: 'users', p: ['employees.manage', 'employees.manage_admins'], m: () => import('./views/employees.js') },
  audit: { t: 'Auditi', i: 'shield', p: ['audit.view'], m: () => import('./views/audit.js') },
  settings: { t: 'Cilësimet', i: 'cog', p: ['settings.manage', 'tables.manage', 'system.manage', 'fiscal.manage', 'fiscal.view'], m: () => import('./views/settings.js') },
};
// superadmini pa lokal të zgjedhur sheh vetëm Lokalet dhe Sistemin
const allowed = k => {
  const v = VIEWS[k]; if (!v || !can(...v.p) || (v.hideIf && can(...v.hideIf))) return false;
  if (state.isSuper && !state.lokal) return k === 'businesses' || k === 'settings';
  return k !== 'businesses' || !state.lokal;
};

let current = { key: null, mod: null, cleanup: null };
let clockTimer = null;

// ---------- Nisja ----------
setAuthLost(status => { if (status === 428) return renderChangePassword(); state.me = null; disconnectEvents(); renderLogin(); });
document.body.classList.toggle('touch', device.touch);
boot();
async function boot() {
  try { applyMe(await get('/auth/me')); } catch { return renderLogin(); }
  if (state.me.must_change_password) return renderChangePassword();
  renderShell();
}
function applyMe(d) {
  state.me = d.user; state.perms = new Set(d.perms); state.isSuper = !!d.is_superadmin; state.lokal = d.lokal || null;
  if (d.lokal && !d.is_superadmin) { try { localStorage.setItem('pos_lokal', d.lokal.slug); } catch { /* */ } } state.business = d.business || {}; state.tax = d.tax; state.shift = d.shift;
  state.reservations = d.reservations_enabled; state.stockPolicy = d.stock_policy; state.receipt = d.receipt || { width: 80, auto_print: true }; state.fiscal = d.fiscal_enabled;
  if (d.currency) fmt.currency = d.currency;
  if (d.timezone) fmt.tz = d.timezone;
  document.title = `POS · ${state.business.name || 'Bar Kafe'}`;
}
const logoHtml = (cls = 'logo') => state.business.logo ? html`<img src="${state.business.logo}" alt="">` : html`<div class="${cls}">${(state.business.name || 'K')[0]}</div>`;

// ---------- Hyrja ----------
let forcePassword = false;
async function renderLogin(msg, explicit = false) {
  clearInterval(clockTimer); clearTimeout(lockTimer);
  let why = null; // pse nuk mund të hapet ekrani me kod (tregohet kur përdoruesi e kërkon vetë)
  if (!forcePassword) {
    try {
      const slug = new URLSearchParams(location.search).get('lokal') || (() => { try { return localStorage.getItem('pos_lokal'); } catch { return null; } })();
      if (!slug) why = 'Ky kompjuter nuk është lidhur ende me një lokal. Hyni një herë këtu si pronar (ose hapeni me linkun e lokalit që del te "Lokalet"), pastaj hyrja me kod del vetë.';
      else {
        state.pinSlug = slug;
        const pu = await get(`/auth/pin-users?lokal=${encodeURIComponent(slug)}`);
        if (pu.business) state.business = { ...state.business, ...pu.business };
        state.pinMax = pu.pin_max;
        if (pu.enabled && pu.users.length) return renderPinLogin(pu.users, msg);
        why = !pu.business ? 'Lokali nuk u gjet ose është pezulluar.'
          : !pu.enabled ? 'Hyrja me kod është çaktivizuar te Cilësimet → Biznesi.'
            : 'Ky lokal nuk ka ende asnjë kamarier me kod. Hyni si pronar dhe vendosni "Kodi i hyrjes" te Punonjësit.';
      }
    } catch { why = 'Nuk u lidh dot me serverin. Provoni përsëri pas pak.'; }
  }
  forcePassword = false;
  renderPasswordLogin(explicit && why ? why : msg);
}
// Terminal i përbashkët: kamarieri shkruan vetëm kodin (1–8 shifra); hyn vetë te gjatësia më e madhe, ose me "Hyr"
function renderPinLogin(users, msg) {
  let pin = '', busy = false;
  const MAX = Math.min(8, Math.max(1, state.pinMax || 4));
  const draw = (err, shake) => {
    $('#app').innerHTML = html`<div class="login"><div class="card stack codecard">
      <div class="brandbig">${logoHtml()}<div><h1>${state.business.name || 'POS'}</h1><div class="mut small">Shkruani kodin tuaj</div></div></div>
      <div class="pindots big ${shake ? 'shake' : ''}">${Array.from({ length: Math.max(MAX, pin.length) }, (_, i) => html`<i class="${i < pin.length ? 'f' : ''}"></i>`)}</div>
      <div class="err ${err || msg ? '' : 'hide'}" style="text-align:center">${err || msg || ''}</div>
      <input id="pinv" type="password" inputmode="none" autocomplete="off" value="${pin}" style="position:absolute;opacity:0;pointer-events:none;width:1px" aria-label="Kodi">
      <div id="padhost"></div>
      <button class="btn pri lg" id="pinok" style="width:100%" ${pin.length ? '' : raw('disabled')}>Hyr</button>
      <button class="btn ghost" id="pwlogin">Hyr me emër përdoruesi dhe fjalëkalim</button></div></div>`;
    $('#pwlogin').addEventListener('click', () => { document.removeEventListener('keydown', onKey); forcePassword = true; renderPasswordLogin(); });
    const inp = $('#pinv');
    numpad(inp, { decimal: false });
    $('#padhost').append(inp.nextElementSibling);
    inp.addEventListener('input', () => { pin = inp.value.replace(/\D/g, '').slice(0, MAX); draw(); if (pin.length === MAX) submit(); });
    $('#pinok').addEventListener('click', () => { if (pin.length) submit(); });
  };
  const onKey = e => {
    if (!document.getElementById('pinv')) return document.removeEventListener('keydown', onKey);
    if (/^\d$/.test(e.key) && pin.length < MAX) { pin += e.key; draw(); if (pin.length === MAX) submit(); }
    else if (e.key === 'Enter' && pin.length) submit();
    else if (e.key === 'Backspace') { pin = pin.slice(0, -1); draw(); }
  };
  document.addEventListener('keydown', onKey);
  async function submit() {
    if (busy) return; busy = true;
    try {
      applyMe(await post('/auth/pin-code', { pin, lokal: state.pinSlug }));
      document.removeEventListener('keydown', onKey);
      location.hash = ''; renderShell();
    } catch (x) { pin = ''; draw(x.message, true); }
    finally { busy = false; }
  }
  void users;
  draw();
}
function renderPasswordLogin(msg) {
  $('#app').innerHTML = html`<div class="login"><form class="card stack" id="lf" autocomplete="on">
    <div class="brandbig">${logoHtml()}<div><h1>${state.business.name || 'Bar Kafe'}</h1><div class="mut small">Hyni në turnin tuaj</div></div></div>
    ${msg ? html`<div class="err">${msg}</div>` : ''}
    <label class="f">Emri i përdoruesit<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
    <label class="f">Fjalëkalimi<input name="password" type="password" autocomplete="current-password" required></label>
    <div class="err hide" id="lerr"></div>
    <button class="btn pri lg" style="width:100%">Hyr</button><button type="button" class="btn ghost" id="pinback" style="width:100%">Hyrje me PIN</button></form></div>`;
  $('#pinback').addEventListener('click', () => { forcePassword = false; renderLogin(null, true); });
  $('#lf').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, b = $('button', f), er = $('#lerr');
    b.disabled = true; er.classList.add('hide');
    try {
      applyMe(await post('/auth/login', { username: f.username.value.trim().toLowerCase(), password: f.password.value }));
      if (state.me.must_change_password) return renderChangePassword();
      location.hash = ''; renderShell();
    } catch (x) { er.textContent = x.message; er.classList.remove('hide'); b.disabled = false; f.password.select(); }
  });
  setTimeout(() => $('[name=username]')?.focus(), 30);
}
function renderChangePassword() {
  $('#app').innerHTML = html`<div class="login"><form class="card stack" id="pf">
    <div class="brandbig">${logoHtml()}<div><h1>Fjalëkalim i ri</h1><div class="mut small">Për sigurinë tuaj, vendosni një fjalëkalim personal.</div></div></div>
    <label class="f">Fjalëkalimi aktual<input name="current" type="password" autocomplete="current-password" required></label>
    <label class="f">Fjalëkalimi i ri (min. 8 shenja)<input name="next" type="password" minlength="8" autocomplete="new-password" required></label>
    <label class="f">Përsërite<input name="again" type="password" minlength="8" autocomplete="new-password" required></label>
    <div class="err hide" id="perr"></div>
    <button class="btn pri lg">Ruaj dhe vazhdo</button>
    <button type="button" class="btn ghost" id="pout">Dil</button></form></div>`;
  $('#pout').addEventListener('click', logoutNow);
  $('#pf').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target, er = $('#perr');
    if (f.next.value !== f.again.value) { er.textContent = 'Fjalëkalimet nuk përputhen.'; return er.classList.remove('hide'); }
    try { await post('/auth/change-password', { current: f.current.value, next: f.next.value }); applyMe(await get('/auth/me')); toast('Fjalëkalimi u ndryshua.', 'ok'); renderShell(); }
    catch (x) { er.textContent = x.message; er.classList.remove('hide'); }
  });
}
export async function logoutNow(endShift = false) {
  try { await post('/auth/logout', { end_shift: endShift === true }); } catch { /* vazhdo */ }
  disconnectEvents(); state.me = null; location.hash = ''; forcePassword = false;
  document.querySelectorAll('.pos, .modal-bg').forEach(x => x.remove());
  renderLogin();
}
function askLogout() {
  modal({ title: 'Dalje', body: html`<p style="margin:0">Dëshironi të mbyllni edhe turnin? Tavolinat tuaja të hapura mbeten të zëna derisa të paguhen.</p>`,
    actions: [{ label: 'Anulo' }, { label: 'Dil (turni vazhdon)', onClick: () => logoutNow(false) }, { label: 'Mbyll turnin dhe dil', cls: 'pri', onClick: () => logoutNow(true) }] });
}

// ---------- Korniza ----------
function navHtml() {
  const keys = Object.keys(VIEWS).filter(allowed);
  const groups = [['businesses'], ['dashboard', 'tables', 'pos'], ['staff', 'reports', 'backfill', 'products', 'inventory', 'requests', 'register', 'myshift'], ['employees', 'audit', 'settings']];
  const narrow = matchMedia('(max-width:900px)').matches;
  const link = k => html`<a href="#/${k}" data-k="${k}">${icon(VIEWS[k].i)}<span>${narrow && VIEWS[k].short ? VIEWS[k].short : VIEWS[k].t}</span>${k === 'requests' && can('requests.manage') ? html`<b class="badge ${state.pending ? '' : 'hide'}" id="reqbadge">${state.pending}</b>` : ''}</a>`.s;
  const ordered = groups.flat().filter(k => keys.includes(k));
  // telefon: 4 faqet kryesore + "Më shumë" për të tjerat (Punonjësit, Arka, Cilësimet...)
  if (narrow && ordered.length > 5) {
    navMore = ordered.slice(4);
    return raw(ordered.slice(0, 4).map(link).join('') + html`<a href="#" id="navmore" data-more="1">${icon('list')}<span>Më shumë</span>${can('requests.manage') ? html`<b class="badge ${state.pending ? '' : 'hide'}" id="morebadge">${state.pending}</b>` : ''}</a>`.s);
  }
  navMore = [];
  return raw(groups.map(g => g.filter(k => keys.includes(k))).filter(g => g.length).map(g => g.map(link).join('')).join('<div class="sep"></div>'));
}
let navMore = [];
function moreMenu() {
  const cur = (location.hash.match(/^#\/([\w-]+)/) || [])[1];
  const m = modal({ title: 'Më shumë', body: html`<div class="moregrid">${navMore.map(k => html`<a href="#/${k}" class="${k === cur ? 'on' : ''}">${icon(VIEWS[k].i)}<span>${VIEWS[k].t}</span>${k === 'requests' && state.pending ? html`<b class="badge">${state.pending}</b>` : ''}</a>`)}</div>`,
    actions: [{ label: 'Mbyll' }] });
  m.el.querySelectorAll('.moregrid a').forEach(a => a.addEventListener('click', () => m.close()));
}
function renderShell() {
  $('#app').innerHTML = html`<div class="shell">
    <header class="topbar"><div class="brand">${logoHtml()}<span>${state.isSuper && !state.lokal ? 'Administrimi' : state.business.name || state.lokal?.name || 'Bar Kafe'}</span></div>
      <span class="live" id="live" title="Lidhja në kohë reale"></span><span class="clock" id="clock"></span>
      ${state.isSuper && state.lokal ? html`<span class="tag info">Po shikoni: ${state.lokal.name}</span><button class="btn sm" id="leavelokal">Dil nga lokali</button>` : ''}<span class="grow"></span>
      <div class="who"><b>${state.me.full_name || state.me.username}</b><small>${state.me.role_name}${state.shift ? ` · në turn nga ${time(state.shift.started_at)}` : ''}</small></div>
      <button class="btn ghost installbtn ${installPrompt ? '' : 'hide'}" id="instbtn" title="Instalo si aplikacion në këtë kompjuter">${icon('download')}<span class="hide-sm">Instalo</span></button>
      <button class="btn ghost icon" id="devbtn" title="Kjo pajisje">${icon('pos')}</button>
      <button class="btn ghost" id="switchu" title="Ndërro përdorues (turni vazhdon)">${icon('users')}<span class="hide-sm">Ndërro</span></button>
      <button class="btn ghost icon" id="logout" title="Dil / mbyll turnin">${icon('out')}</button></header>
    <nav class="side" id="nav">${navHtml()}</nav>
    <main class="view" id="view"></main></div>`;
  $('#logout').addEventListener('click', askLogout);
  $('#leavelokal')?.addEventListener('click', async () => { await post('/businesses/leave'); applyMe(await get('/auth/me')); location.hash = '#/businesses'; renderShell(); });
  $('#switchu').addEventListener('click', () => logoutNow(false));
  $('#devbtn').addEventListener('click', deviceModal);
  $('#navmore')?.addEventListener('click', e => { e.preventDefault(); moreMenu(); });
  $('#instbtn').addEventListener('click', installApp);
  armAutolock();
  const tick = () => { const c = $('#clock'); if (c) c.textContent = new Intl.DateTimeFormat('sq-AL', { timeZone: fmt.tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()); };
  tick(); clearInterval(clockTimer); clockTimer = setInterval(tick, 15000);
  connectEvents(ok => { const l = $('#live'); if (!l) return; l.classList.toggle('off', ok === false); l.classList.toggle('zz', ok === 'sleep'); l.title = ok === 'sleep' ? 'Në pushim: prekni ekranin për t\'u rilidhur' : ok ? 'Lidhur' : 'Pa lidhje'; });
  refreshBadge();
  route();
}
// Çdo përdorues (edhe pronari) e ndryshon vetë fjalëkalimin e vet.
function changePasswordModal() {
  const m = modal({ title: 'Ndrysho fjalëkalimin', body: html`
    <label class="f">Fjalëkalimi aktual<input name="current" type="password" autocomplete="current-password"></label>
    <label class="f">Fjalëkalimi i ri (min. 8 shenja)<input name="next" type="password" minlength="8" autocomplete="new-password"></label>
    <label class="f">Përsërite<input name="again" type="password" minlength="8" autocomplete="new-password"></label>
    <p class="mut small" style="margin:0">Pas ndryshimit, hyrjet e hapura në pajisje të tjera mbyllen.</p>`,
  actions: [{ label: 'Anulo' }, { label: 'Ruaj', cls: 'pri', onClick: async () => {
    const v = n => $(`[name=${n}]`, m.el).value;
    if (v('next').length < 8) { toast('Fjalëkalimi i ri duhet të ketë të paktën 8 shenja.', 'warn'); return false; }
    if (v('next') !== v('again')) { toast('Fjalëkalimet e reja nuk përputhen.', 'warn'); return false; }
    await post('/auth/change-password', { current: v('current'), next: v('next') });
    toast('Fjalëkalimi u ndryshua.', 'ok');
  } }] });
}
function deviceModal() {
  const m = modal({ title: 'Kjo pajisje', body: html`
    <label class="check"><input type="checkbox" id="dtouch" ${device.touch ? raw('checked') : ''}> Modaliteti me prekje (butona më të mëdhenj, tastierë numrash në ekran)</label>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn" id="dfs">${icon('pos')} Ekran i plotë</button>${isInstalled() ? html`<span class="tag ok">Aplikacion i instaluar</span>` : html`<button class="btn" id="dinst">${icon('download')} Instalo si aplikacion</button>`}</div>
    <label class="check"><input type="checkbox" id="dlockafter" ${device.lockAfter ? raw('checked') : ''}> Terminal i përbashkët: pas çdo porosie të dërguar ose pagese, kthehu te kodi (kamarieri tjetër hyn menjëherë)</label>
    <label class="f">Kyçja automatike pas mosveprimit (për terminal të përbashkët)<select id="dlock">${[[0, 'Jo'], [1, '1 minutë'], [2, '2 minuta'], [5, '5 minuta'], [15, '15 minuta'], [30, '30 minuta'], [60, '1 orë'], [120, '2 orë']].map(([v, t]) => html`<option value="${v}" ${device.autolock === v ? raw('selected') : ''}>${t}</option>`)}</select></label>
    <p class="mut small" style="margin:0">Këto cilësime ruhen vetëm në këtë kompjuter/tablet. Kyçja nuk mbyll turnin dhe tavolinat mbeten siç janë.</p>
    <div class="row" style="gap:8px;flex-wrap:wrap;border-top:1px solid var(--line);padding-top:12px"><span class="grow"><b>${state.me?.full_name || state.me?.username || ''}</b><div class="mut small">Llogaria juaj</div></span><button class="btn" id="dpass">${icon('shield')} Ndrysho fjalëkalimin</button></div>`,
  actions: [{ label: 'Mbyll', cls: 'pri' }] });
  $('#dtouch', m.el).addEventListener('change', e => { device.touch = e.target.checked; });
  $('#dlockafter', m.el).addEventListener('change', e => { device.lockAfter = e.target.checked; });
  $('#dfs', m.el).addEventListener('click', toggleFullscreen);
  $('#dpass', m.el)?.addEventListener('click', () => { m.close(); changePasswordModal(); });
  $('#dinst', m.el)?.addEventListener('click', installApp);
  $('#dlock', m.el).addEventListener('change', e => { device.autolock = Number(e.target.value); armAutolock(); });
}
let lockTimer = null;
function armAutolock() {
  clearTimeout(lockTimer);
  const min = device.autolock; if (!min || !state.me || state.me.login_method !== 'pin') return; // vetëm hyrjet me kod (terminali i banakut), jo telefoni i pronarit
  lockTimer = setTimeout(() => { if (state.me) { toast('U kyç për mosveprim.', 'info'); logoutNow(false); } }, min * 60000);
}
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { if (state.me && device.autolock) armAutolock(); }, { passive: true }));

async function refreshBadge() {
  if (!can('requests.manage')) return;
  try { state.pending = (await get('/requests?status=pending')).length; } catch { return; }
  for (const b of [$('#reqbadge'), $('#morebadge')]) if (b) { b.textContent = state.pending; b.classList.toggle('hide', !state.pending); }
}

// ---------- Ruteri ----------
window.addEventListener('hashchange', () => state.me && !state.me.must_change_password && route());
export function go(k) { if (location.hash === `#/${k}`) route(); else location.hash = `#/${k}`; }
async function route() {
  let k = (location.hash.match(/^#\/(\w+)/) || [])[1];
  if (!allowed(k)) k = allowed('businesses') ? 'businesses' : allowed('dashboard') ? 'dashboard' : 'tables';
  if (!allowed(k)) { $('#view').innerHTML = html`<div class="empty">Nuk keni akses në asnjë modul. Kontaktoni menaxherin.</div>`; return; }
  $$('#nav a').forEach(a => a.classList.toggle('on', a.dataset.more ? navMore.includes(k) : a.dataset.k === k));
  if (current.cleanup) { try { current.cleanup(); } catch { /* */ } }
  const v = VIEWS[k], el = $('#view');
  el.innerHTML = html`<div class="empty">Duke u ngarkuar…</div>`; el.scrollTop = 0;
  try {
    const mod = await v.m();
    current = { key: k, mod, cleanup: null };
    current.cleanup = await mod.render(el, { arg: v.arg }) || null;
  } catch (e) { el.innerHTML = html`<div class="empty">${e.message}</div>`; }
}

// ---------- Ngjarjet globale ----------
onEvent((type, d) => {
  if (type === 'reload') { toast('Të dhënat u rikthyen nga kopja rezervë.', 'warn'); setTimeout(() => location.reload(), 1200); }
  if (type === 'requests') { refreshBadge(); if (d.description && can('requests.manage')) toast(`Kërkesë e re nga ${d.by}: ${d.description}`, 'warn', 6000); }
  if (type === 'stock_alert' && can('inventory.manage')) {
    const t = d.low ? d.low.map(x => `${x.item} (${x.quantity})`).join(', ') : d.shortages?.map(x => x.item).join(', ');
    if (t) toast(`Stok i ulët: ${t}`, 'warn', 7000);
  }
  if (type === 'bill_requested' && can('payments.process')) toast(`${d.table} kërkon faturën.`, 'info', 6000);
  if (type === 'settings') get('/auth/me').then(applyMe).catch(() => {});
});

export async function reloadMe() { applyMe(await get('/auth/me')); }
export { esc, VIEWS, renderShell };
