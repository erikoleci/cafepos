// Ndihmëse të ndërfaqes: HTML i sigurt, formatim, modale, njoftime, ikona.
export class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = s => new Raw(s);
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = v => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : v === false || v == null ? '' : esc(v));
/** html`...` — çdo vlerë e futur escape-ohet, përveç atyre të mbështjella me raw()/html``. */
export function html(strings, ...vals) { let s = strings[0]; vals.forEach((v, i) => { s += part(v) + strings[i + 1]; }); return new Raw(s); }
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

// ---------- Formatimi ----------
export const fmt = { currency: { code: 'ALL', symbol: 'L', decimals: 0 }, tz: 'Europe/Tirane' };
export function money(n, withSym = true) {
  const d = fmt.currency.decimals ?? 0, v = Number(n || 0);
  const s = v.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: Math.max(d, v % 1 ? 2 : 0) }).replace(/\./g, ' ');
  return withSym ? `${s} ${fmt.currency.symbol}` : s;
}
export const qty = n => Number(n || 0).toLocaleString('de-DE', { maximumFractionDigits: 3 }).replace(/\./g, ' ');
const dtf = (o) => new Intl.DateTimeFormat('sq-AL', { timeZone: fmt.tz, ...o });
export const time = d => (d ? dtf({ hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d)) : '—');
export const date = d => { if (!d) return '—'; const p = dtf({ day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(d)); const g = t => p.find(x => x.type === t).value; return `${g('day')}.${g('month')}.${g('year')}`; };
export const dateTime = d => (d ? `${date(d)} ${time(d)}` : '—');
export const since = d => { const m = Math.max(0, Math.round((Date.now() - new Date(d)) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} orë ${m % 60} min`; };
export const todayISO = () => { const p = dtf({ year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()); const g = t => p.find(x => x.type === t).value; return `${g('year')}-${g('month')}-${g('day')}`; };
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12));

// ---------- Njoftime ----------
export function toast(msg, type = 'info', ms = 3800) {
  const el = document.createElement('div'); el.className = `toast ${type}`; el.textContent = msg;
  document.getElementById('toasts').append(el); setTimeout(() => el.remove(), ms);
}

// ---------- Modale ----------
const stack = [];
document.addEventListener('keydown', e => { if (e.key === 'Escape' && stack.length) stack[stack.length - 1].close(); });
/**
 * modal({ title, body, actions:[{label, cls, onClick(m) -> false për ta mbajtur hapur}], wide, onClose })
 */
export function modal({ title, body, actions = [], wide = false, onClose, dismiss = true }) {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = html`<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <div class="modal-h"><h2>${title}</h2><button class="btn ghost sm icon" data-x aria-label="Mbyll">${icon('x')}</button></div>
    <div class="modal-b">${body}</div>
    ${actions.length ? html`<div class="modal-f">${actions.map((a, i) => html`<button class="btn ${a.cls || ''}" data-a="${i}" ${a.id ? raw(`id="${esc(a.id)}"`) : ''}>${a.label}</button>`)}</div>` : ''}</div>`.s;
  const m = { el: bg.firstElementChild, bg, closed: false,
    close() { if (m.closed) return; m.closed = true; bg.remove(); stack.splice(stack.indexOf(m), 1); onClose && onClose(); },
    busy(on) { $$('.modal-f .btn', bg).forEach(b => { b.disabled = on; }); } };
  bg.addEventListener('click', e => { if (e.target === bg && dismiss) m.close(); });
  $('[data-x]', bg).addEventListener('click', () => m.close());
  $$('[data-a]', bg).forEach(b => b.addEventListener('click', async () => {
    const a = actions[+b.dataset.a];
    if (!a.onClick) return m.close();
    m.busy(true);
    try { const r = await a.onClick(m); if (r !== false) m.close(); }
    catch (e) { toast(e.message, 'bad'); }
    finally { if (!m.closed) m.busy(false); }
  }));
  document.getElementById('modals').append(bg); stack.push(m);
  setTimeout(() => { const f = $('input:not([type=hidden]):not([type=checkbox]),select,textarea', m.el); if (f && matchMedia('(pointer:fine)').matches) f.focus(); }, 30);
  return m;
}
/** Konfirmim; me reason:true kërkon arsye dhe e kthen atë. */
export function confirmDialog(message, { title = 'Konfirmo', label = 'Po, vazhdo', danger = false, reason = false, placeholder = 'Arsyeja' } = {}) {
  return new Promise(resolve => {
    let done = false;
    modal({ title, body: html`<p style="margin:0">${message}</p>${reason ? html`<label class="f">Arsyeja<input name="reason" placeholder="${placeholder}" maxlength="200"></label>` : ''}`,
      actions: [{ label: 'Anulo' }, { label, cls: danger ? 'bad' : 'pri', onClick: m => {
        if (reason) { const v = $('[name=reason]', m.el).value.trim(); if (v.length < 3) { toast('Shkruani arsyen (të paktën 3 shkronja).', 'warn'); return false; } done = true; resolve(v); }
        else { done = true; resolve(true); }
      } }],
      onClose: () => { if (!done) resolve(false); } });
  });
}
/** Lexon fushat me name="" nga një element. Numrat (type=number) kthehen si Number. */
export function formData(el) {
  const o = {};
  $$('[name]', el).forEach(i => {
    if (i.type === 'checkbox') o[i.name] = i.checked;
    else if (i.type === 'number') o[i.name] = i.value === '' ? null : Number(i.value);
    else if (i.type !== 'file') o[i.name] = i.value.trim();
  });
  return o;
}
/** Zvogëlon një foto në data URL (max px). */
export function imageToDataUrl(file, max = 360) {
  return new Promise((res, rej) => {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return rej(new Error('Zgjidhni një foto PNG, JPG ose WEBP.'));
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => rej(new Error('Foto nuk u lexua.')); img.src = url;
  });
}
export function download(url) { const a = document.createElement('a'); a.href = url; a.download = ''; document.body.append(a); a.click(); a.remove(); }

// ---------- Ikona (vija, 24px) ----------
const P = {
  tables: '<rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="14" y="4" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
  pos: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8M12 16v5"/>',
  box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  cart: '<path d="M3 4h2l2.4 11h11L21 7H6.2"/><circle cx="9" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/>',
  cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 12h.01M18 12h.01"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.2 2.4 3.6 5.2"/>',
  cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  shield: '<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/>',
  out: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5M5 12h11"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>', plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
  back: '<path d="M15 18l-6-6 6-6"/>', search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  send: '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>', print: '<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/>',
  swap: '<path d="M7 4L3 8l4 4"/><path d="M3 8h14"/><path d="M17 20l4-4-4-4"/><path d="M21 16H7"/>', trash: '<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', receipt: '<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2V3z"/><path d="M9 8h6M9 12h6"/>',
  alert: '<path d="M12 3l10 18H2L12 3z"/><path d="M12 10v5M12 18h.01"/>', download: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 21h16"/>', check: '<path d="M5 12l5 5L20 7"/>',
};
export const icon = n => raw(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ''}</svg>`);

/** Tabelë e thjeshtë. cols: [{h, k|r(row), cls}] */
export function table(cols, rows, { empty = 'Asnjë regjistrim.', stack = true, id } = {}) {
  if (!rows.length) return html`<div class="empty">${empty}</div>`;
  return html`<div class="tscroll"><table class="t ${stack ? 'stack' : ''}" ${id ? raw(`id="${esc(id)}"`) : ''}><thead><tr>${cols.map(c => html`<th class="${c.cls || ''}">${c.h}</th>`)}</tr></thead>
    <tbody>${rows.map(r => html`<tr ${r.__attr ? raw(r.__attr) : ''}>${cols.map(c => html`<td class="${c.cls || ''}" data-l="${c.h}">${c.r ? c.r(r) : r[c.k]}</td>`)}</tr>`)}</tbody></table></div>`;
}

// ---------- Ekran me prekje ----------
// Një herë për çdo pajisje (kërkesë e pronarit, 5.12.2026): mos kërko kodin pas çdo fature;
// kyçe vetëm pas 1 ore pa u prekur. Pas kësaj, çdo ndryshim te "Kjo pajisje" respektohet.
try {
  if (localStorage.getItem('pos_dev_v2') !== '1') {
    localStorage.setItem('pos_lockafter', '0');
    localStorage.setItem('pos_autolock', '60');
    localStorage.setItem('pos_dev_v2', '1');
  }
} catch { /* */ }
export const device = {
  get touch() { try { const v = localStorage.getItem('pos_touch'); return v === null ? (matchMedia('(pointer:coarse)').matches || navigator.maxTouchPoints > 0) : v === '1'; } catch { return false; } },
  set touch(v) { try { localStorage.setItem('pos_touch', v ? '1' : '0'); } catch { /* */ } document.body.classList.toggle('touch', !!v); },
  get lockAfter() { try { return localStorage.getItem('pos_lockafter') === '1'; } catch { return false; } },
  set lockAfter(v) { try { localStorage.setItem('pos_lockafter', v ? '1' : '0'); } catch { /* */ } },
  get autolock() { try { const v = localStorage.getItem('pos_autolock'); return v === null ? 60 : Number(v); } catch { return 60; } },
  set autolock(v) { try { localStorage.setItem('pos_autolock', String(v)); } catch { /* */ } },
};
/**
 * Tastierë numrash në ekran për një fushë. Shtohet poshtë fushës; në modalitetin me prekje
 * fusha nuk hap tastierën e sistemit. opts: { decimal, onEnter, max }
 */
export function numpad(input, { decimal = true, onEnter, quick = [] } = {}) {
  if (!input) return;
  if (device.touch) { input.setAttribute('inputmode', 'none'); input.readOnly = false; }
  const pad = document.createElement('div'); pad.className = 'numpad';
  const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', decimal ? '.' : 'C', '0', '⌫'];
  pad.innerHTML = keys.map(k => `<button type="button" class="btn" data-k="${k}">${k}</button>`).join('')
    + (quick.length ? `<div class="nq">${quick.map(v => `<button type="button" class="btn" data-set="${v}">${Number(v).toLocaleString('de-DE').replace(/\./g, ' ')}</button>`).join('')}</div>` : '')
    + (onEnter ? '<button type="button" class="btn ok ne" data-k="ok">OK</button>' : '');
  input.insertAdjacentElement('afterend', pad);
  pad.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    e.preventDefault();
    let v = input.value;
    if (b.dataset.set) v = b.dataset.set;
    else if (b.dataset.k === '⌫') v = v.slice(0, -1);
    else if (b.dataset.k === 'C') v = '';
    else if (b.dataset.k === 'ok') return onEnter && onEnter(v);
    else if (b.dataset.k === '.') { if (!v.includes('.')) v = (v || '0') + '.'; }
    else v = (v === '0' ? '' : v) + b.dataset.k;
    input.value = v; input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return pad;
}
export function toggleFullscreen() {
  try { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { /* */ }
}
