'use strict';
const crypto = require('crypto');
const { q, currentBid } = require('./db');

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (m, x) => new HttpError(400, m, x);
const forbidden = (m = 'Nuk keni leje për këtë veprim.') => new HttpError(403, m);
const notFound = (m = 'Nuk u gjet.') => new HttpError(404, m);
const conflict = (m, x) => new HttpError(409, m, x);

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const money = n => Math.round(Number(n) * 100) / 100;
const token = () => crypto.randomBytes(32).toString('hex');

// ---------- Cilësimet (me cache të shkurtër) ----------
// cilësimet janë për çdo lokal; cache i shkurtër sipas lokalit
const cache = new Map();
async function settings(force) {
  const bid = currentBid();
  if (!bid || bid === '*') return {};
  const c = cache.get(bid);
  if (!force && c && Date.now() - c.at < 5000) return c.v;
  const { rows } = await q('SELECT key, value FROM settings');
  const v = Object.fromEntries(rows.map(r => [r.key, r.value]));
  cache.set(bid, { v, at: Date.now() });
  return v;
}
const clearSettings = () => { cache.delete(currentBid()); };

/** Shprehje SQL për datën e biznesit (dita fillon në day_start_hour, në zonën kohore të biznesit). */
async function bizDateExpr(col) {
  const s = await settings();
  const tz = (s.timezone || 'Europe/Tirane').replace(/'/g, '');
  const h = Number(s.hours?.day_start_hour || 0) | 0;
  return `((${col} AT TIME ZONE '${tz}') - interval '${h} hours')::date`;
}
async function bizToday() {
  const e = await bizDateExpr('now()');
  return (await q(`SELECT to_char(${e},'YYYY-MM-DD') d`)).rows[0].d;
}

// ---------- Auditi ----------
async function audit(c, req, action, { entity, entityId, oldValue, newValue, reason } = {}) {
  const u = req && req.user;
  await (c || { query: q }).query(
    `INSERT INTO audit_logs(user_id,username,action,entity,entity_id,old_value,new_value,reason,ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [u ? u.id : null, u ? u.username : null, action, entity || null, entityId != null ? String(entityId) : null,
      oldValue === undefined ? null : JSON.stringify(oldValue), newValue === undefined ? null : JSON.stringify(newValue),
      reason || null, req ? req.ip : null]);
}

// ---------- Ngjarjet në kohë reale (SSE) ----------
const clients = new Set();
function sseHandler(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const client = { res, user: req.user, bid: currentBid() };
  clients.add(client);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(client); });
}
/** Njofton klientët. perm: vetëm përdoruesit me këtë leje e marrin. */
function emit(type, data = {}, perm) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  const bid = currentBid();
  for (const c of clients) {
    if (c.bid !== bid) continue; // ngjarjet e një lokali nuk shkojnë kurrë te një tjetër
    if (perm && !c.user.perms.has(perm)) continue;
    try { c.res.write(msg); } catch (_) { /* klienti u shkëput */ }
  }
}

module.exports = { HttpError, bad, forbidden, notFound, conflict, wrap, money, token, settings, clearSettings, bizDateExpr, bizToday, audit, sseHandler, emit };
