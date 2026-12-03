// Klienti i API-së dhe ngjarjet në kohë reale.
export class ApiError extends Error { constructor(status, msg, data) { super(msg); this.status = status; this.data = data; } }
let onAuthLost = () => {};
export const setAuthLost = fn => { onAuthLost = fn; };

export async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'pos' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'Nuk ka lidhje me serverin. Kontrolloni rrjetin.');
  }
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json().catch(() => ({})) : await r.text();
  if (!r.ok) {
    if ((r.status === 401 || r.status === 428) && !path.startsWith('/auth/')) onAuthLost(r.status);
    throw new ApiError(r.status, (data && data.error) || `Gabim ${r.status}`, data);
  }
  return data;
}
export const get = p => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = p => api('DELETE', p);

// ---------- SSE ----------
const listeners = new Set();
let es = null, live = false;
export const onEvent = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const isLive = () => live;
const TYPES = ['tables', 'menu', 'inventory', 'requests', 'register', 'payments', 'stock_alert', 'bill_requested', 'kitchen', 'settings', 'reload'];
// Kursimi i orëve falas të serverit: kur askush nuk e prek POS-in (20 min) ose dritarja/ekrani i telefonit
// është i fshehur (3 min), lidhja live mbyllet që serveri të flejë. Prekja e parë e rilidh dhe rifreskon pamjen.
const IDLE_MS = 20 * 60000, HIDDEN_MS = 3 * 60000;
let statusCb = null, sleeping = false, lastAct = Date.now(), hiddenTimer = null;
function openStream() {
  if (es) es.close();
  es = new EventSource('/api/events');
  es.onopen = () => { live = true; statusCb?.(true); listeners.forEach(f => f('reconnect', {})); };
  es.onerror = () => { live = false; statusCb?.(false); };
  for (const t of TYPES) es.addEventListener(t, e => { let d = {}; try { d = JSON.parse(e.data); } catch { /* bosh */ } listeners.forEach(f => f(t, d)); });
}
function sleepStream() {
  if (!es) return;
  es.close(); es = null; live = false; sleeping = true; statusCb?.('sleep');
}
function wakeStream() {
  lastAct = Date.now();
  if (sleeping && statusCb && !document.hidden) { sleeping = false; openStream(); }
}
export function connectEvents(onStatus) { statusCb = onStatus; sleeping = false; lastAct = Date.now(); openStream(); }
export function disconnectEvents() { if (es) es.close(); es = null; live = false; sleeping = false; statusCb = null; }
['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach(ev => document.addEventListener(ev, wakeStream, { passive: true, capture: true }));
document.addEventListener('visibilitychange', () => {
  clearTimeout(hiddenTimer);
  if (document.hidden) hiddenTimer = setTimeout(sleepStream, HIDDEN_MS);
  else wakeStream();
});
// vetëm një orë lokale në shfletues: nuk bën asnjë kërkesë në server
setInterval(() => { if (es && Date.now() - lastAct > IDLE_MS) sleepStream(); }, 60000);
