'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { q, tx, withBusiness } = require('../db');
const { wrap, bad, forbidden, HttpError, token, audit, settings } = require('../core');
const { PIN_RE, pinLookup } = require('../pin');

const SESSION_HOURS = 16;
const COOKIE = 'pos_sid';
const router = express.Router();
const DUMMY_HASH = bcrypt.hashSync('pos-dummy-password', 10);

// users, roles, sessions dhe businesses nuk kanë RLS: lexohen para se të dihet lokali
async function loadUser(userId) {
  const { rows: [u] } = await q(
    `SELECT u.id, u.username, u.active, u.must_change_password, u.business_id, r.code role, r.name role_name, r.rank, r.id role_id, e.full_name,
            b.active business_active
       FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN employees e ON e.user_id=u.id LEFT JOIN businesses b ON b.id=u.business_id WHERE u.id=$1`, [userId]);
  if (!u) return null;
  const { rows } = await q('SELECT perm_code FROM role_permissions WHERE role_id=$1', [u.role_id]);
  u.perms = new Set(rows.map(r => r.perm_code));
  return u;
}
const usable = u => u && u.active && (u.role === 'superadmin' || (u.business_id && u.business_active));

/** Middleware: lexon sesionin dhe vendos kontekstin e lokalit për gjithë kërkesën. */
async function authenticate(req, res, next) {
  try {
    const sid = req.cookies[COOKIE];
    let bid = '';
    if (sid) {
      const { rows: [s] } = await q(`UPDATE sessions SET last_seen=now() WHERE token=$1 AND ended_at IS NULL AND expires_at>now() RETURNING user_id, active_business_id, method`, [sid]);
      if (s) {
        const u = await loadUser(s.user_id);
        if (usable(u)) {
          req.user = u; req.sid = sid; u.loginMethod = s.method;
          // me kodin e shpejtë kamarieri nuk detyrohet të ndryshojë fjalëkalimin (s'e përdor fare)
          if (s.method === 'pin') u.must_change_password = false;
          // superadmini zgjedh në cilin lokal po punon; të tjerët janë gjithmonë në lokalin e vet
          u.bid = u.role === 'superadmin' ? s.active_business_id : u.business_id;
          bid = u.bid || '';
        }
      }
    }
    withBusiness(bid, next);
  } catch (e) { next(e); }
}
const requireAuth = (req, res, next) => {
  if (!req.user) return next(new HttpError(401, 'Duhet të hyni në sistem.'));
  if (req.user.must_change_password && !req.path.startsWith('/auth/')) return next(new HttpError(428, 'Ndryshoni fjalëkalimin para se të vazhdoni.'));
  next();
};
/** Për modulet e lokalit: superadmini duhet të ketë zgjedhur një lokal. */
const requireBusiness = (req, res, next) => (req.user.bid ? next() : next(new HttpError(409, 'Zgjidhni fillimisht një lokal te "Lokalet".')));
const can = (...perms) => (req, res, next) => (perms.some(p => req.user.perms.has(p)) ? next() : next(forbidden()));
const has = (req, p) => req.user.perms.has(p);

// Kufizim i thjeshtë i përpjekjeve sipas IP
const ipHits = new Map();
function rateLimit(ip) {
  const now = Date.now(), w = ipHits.get(ip) || [];
  const recent = w.filter(t => now - t < 60000);
  recent.push(now); ipHits.set(ip, recent);
  if (recent.length > 60) throw new HttpError(429, 'Shumë përpjekje. Provoni pas një minute.'); // i gjithë lokali mund të dalë me një IP
}
const failLogin = async (req, u, username, method) => withBusiness(u?.business_id || '', async () => {
  if (u) await q(`UPDATE users SET failed_logins=failed_logins+1, locked_until=CASE WHEN failed_logins+1>=5 THEN now()+interval '5 minutes' END WHERE id=$1`, [u.id]);
  await audit(null, { ip: req.ip, user: u ? { id: u.id, username } : null }, 'auth.login_failed', { entity: 'user', entityId: u?.id, newValue: { username, method } });
});

router.post('/login', wrap(async (req, res) => {
  rateLimit(req.ip);
  const { username, password } = z.object({ username: z.string().trim().toLowerCase().min(1), password: z.string().min(1) }).parse(req.body);
  const { rows: [u] } = await q('SELECT id, password_hash, business_id, failed_logins, locked_until FROM users WHERE username=$1', [username]);
  if (!u) { await bcrypt.compare(password, DUMMY_HASH); await failLogin(req, null, username, 'password'); throw new HttpError(401, 'Emri ose fjalëkalimi është i gabuar.'); }
  if (u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(423, 'Llogaria është bllokuar përkohësisht pas shumë përpjekjeve. Provoni pas 5 minutash.');
  if (!(await bcrypt.compare(password, u.password_hash))) { await failLogin(req, u, username, 'password'); throw new HttpError(401, 'Emri ose fjalëkalimi është i gabuar.'); }
  await startSession(req, res, u.id, 'password');
}));

async function startSession(req, res, userId, method) {
  const u = await loadUser(userId);
  if (!u.active) throw new HttpError(403, 'Llogaria është pezulluar. Kontaktoni pronarin e lokalit.');
  if (!usable(u)) throw new HttpError(403, 'Ky lokal është pezulluar. Kontaktoni administratorin.');
  const sid = token();
  await withBusiness(u.business_id || '', () => tx(async c => {
    await c.query('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1', [userId]);
    await c.query(`INSERT INTO sessions(token,user_id,expires_at,ip,user_agent,method) VALUES ($1,$2,now()+interval '${SESSION_HOURS} hours',$3,$4,$5)`,
      [sid, userId, req.ip, String(req.headers['user-agent'] || '').slice(0, 200), method]);
    if (u.business_id) await c.query('INSERT INTO shifts(user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
    await audit(c, { ip: req.ip, user: { id: userId, username: u.username } }, 'auth.login', { entity: 'user', entityId: userId, newValue: { method } });
  }));
  res.cookie(COOKIE, sid, { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === '1', maxAge: SESSION_HOURS * 3600e3, path: '/' });
  u.bid = u.business_id; u.loginMethod = method;
  if (method === 'pin') u.must_change_password = false;
  res.json(await withBusiness(u.business_id || '', () => mePayload(u)));
}

// ---------- Hyrja me PIN (terminal me prekje) — për një lokal të caktuar ----------
async function businessBySlug(slug) {
  const s = z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,40}$/).safeParse(slug);
  if (!s.success) return null;
  const { rows: [b] } = await q('SELECT id, name, slug, active FROM businesses WHERE slug=$1', [s.data]);
  return b && b.active ? b : null;
}
router.get('/pin-users', wrap(async (req, res) => {
  const b = await businessBySlug(req.query.lokal);
  if (!b) return res.json({ enabled: false, users: [] });
  await withBusiness(b.id, async () => {
    const s = await settings();
    const business = { name: s.business?.name || b.name, logo: s.business?.logo, slug: b.slug };
    if (s.pin_login === false) return res.json({ enabled: false, users: [], business });
    const { rows } = await q(`SELECT u.id, coalesce(e.full_name,u.username) name, r.name role FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN employees e ON e.user_id=u.id
        WHERE u.business_id=$1 AND u.active AND u.pin_lookup IS NOT NULL AND r.rank < 100 ORDER BY r.rank, name`, [b.id]);
    // gjatësia më e madhe e kodeve: ekrani hyn vetë kur arrihet; kodet më të shkurtra hyjnë me butonin "Hyr"
    const { rows: [mx] } = await q(`SELECT max(coalesce(pin_len,4))::int n FROM users WHERE business_id=$1 AND active AND pin_lookup IS NOT NULL`, [b.id]);
    res.json({ enabled: true, users: rows, business, pin_max: mx?.n || 4 });
  });
}));
router.post('/pin-login', wrap(async (req, res) => {
  rateLimit(req.ip);
  const { user_id, pin, lokal } = z.object({ user_id: z.number().int().positive(), pin: z.string().regex(PIN_RE, 'PIN i gabuar.'), lokal: z.string() }).parse(req.body);
  const b = await businessBySlug(lokal);
  if (!b) throw new HttpError(404, 'Lokali nuk u gjet.');
  const pinOn = await withBusiness(b.id, async () => (await settings()).pin_login !== false);
  if (!pinOn) throw new HttpError(403, 'Hyrja me PIN është çaktivizuar.');
  const { rows: [u] } = await q(`SELECT u.id, u.username, u.business_id, u.pin_hash, u.locked_until, r.rank FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=$1 AND u.business_id=$2`, [user_id, b.id]);
  if (!u || !u.pin_hash || u.rank >= 100) { await bcrypt.compare(pin, DUMMY_HASH); throw new HttpError(401, 'PIN i gabuar.'); }
  if (u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(423, 'Llogaria është bllokuar përkohësisht. Provoni pas 5 minutash.');
  if (!(await bcrypt.compare(pin, u.pin_hash))) { await failLogin(req, u, u.username, 'pin'); throw new HttpError(401, 'PIN i gabuar.'); }
  await startSession(req, res, u.id, 'pin');
}));

// Hyrja më e shpejtë: vetëm kodi 4-shifror, pa zgjedhur emrin. Kodet janë unike brenda lokalit.
const pinFails = new Map(); // ip|lokal -> [koha e gabimeve]
router.post('/pin-code', wrap(async (req, res) => {
  rateLimit(req.ip);
  const { pin, lokal } = z.object({ pin: z.string().regex(PIN_RE, 'Kod i gabuar.'), lokal: z.string() }).parse(req.body);
  const b = await businessBySlug(lokal);
  if (!b) throw new HttpError(404, 'Lokali nuk u gjet.');
  const fk = `${req.ip}|${b.id}`, now = Date.now(), fails = (pinFails.get(fk) || []).filter(t => now - t < 60000);
  // i gjithë lokali shpesh del me të njëjtën IP; 10 gabime në minutë bllokojnë për një minutë
  if (fails.length >= 10) throw new HttpError(429, 'Shumë kode të gabuara. Prisni një minutë.');
  const pinOn = await withBusiness(b.id, async () => (await settings()).pin_login !== false);
  if (!pinOn) throw new HttpError(403, 'Hyrja me kod është çaktivizuar.');
  const { rows: [u] } = await q(`SELECT u.id, u.username, u.active, u.locked_until FROM users u JOIN roles r ON r.id=u.role_id
      WHERE u.business_id=$1 AND u.pin_lookup=$2 AND r.rank < 100`, [b.id, pinLookup(b.id, pin)]);
  if (!u || !u.active) {
    fails.push(now); pinFails.set(fk, fails);
    await withBusiness(b.id, () => audit(null, { ip: req.ip, user: null }, 'auth.login_failed', { entity: 'business', entityId: b.id, newValue: { method: 'pin-code' } }));
    throw new HttpError(401, 'Kod i gabuar.');
  }
  pinFails.delete(fk);
  await startSession(req, res, u.id, 'pin');
}));

router.post('/logout', wrap(async (req, res) => {
  if (req.user) {
    const endShift = !!(req.body && req.body.end_shift);
    await tx(async c => {
      await c.query('UPDATE sessions SET ended_at=now() WHERE token=$1', [req.sid]);
      if (endShift) await c.query('UPDATE shifts SET ended_at=now() WHERE user_id=$1 AND ended_at IS NULL', [req.user.id]);
      await audit(c, req, endShift ? 'auth.logout_end_shift' : 'auth.logout', { entity: 'user', entityId: req.user.id });
    });
  }
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
}));

async function mePayload(u) {
  const s = await settings();
  const { rows: [shift] } = u.bid ? await q('SELECT id, started_at FROM shifts WHERE user_id=$1 AND ended_at IS NULL', [u.id]) : { rows: [] };
  const { rows: [b] } = u.bid ? await q('SELECT id, name, slug, city FROM businesses WHERE id=$1', [u.bid]) : { rows: [] };
  return {
    user: { id: u.id, username: u.username, full_name: u.full_name, role: u.role, role_name: u.role_name, rank: u.rank, must_change_password: u.must_change_password, login_method: u.loginMethod || null },
    perms: [...u.perms], shift: shift || null,
    lokal: b || null, is_superadmin: u.role === 'superadmin',
    business: s.business || { name: b?.name }, currency: s.currency, timezone: s.timezone, receipt: s.receipt || { width: 80, auto_print: true },
    fiscal_enabled: !!s.fiscal?.enabled, tax: s.tax, reservations_enabled: s.reservations_enabled, stock_policy: s.stock_policy,
  };
}

router.get('/me', wrap(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Duhet të hyni në sistem.');
  res.json(await mePayload(req.user));
}));

router.post('/change-password', wrap(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Duhet të hyni në sistem.');
  const { current, next: nw } = z.object({ current: z.string(), next: z.string().min(8, 'Fjalëkalimi i ri duhet të ketë të paktën 8 shenja.') }).parse(req.body);
  const { rows: [u] } = await q('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(current, u.password_hash))) throw bad('Fjalëkalimi aktual është i gabuar.');
  if (current === nw) throw bad('Fjalëkalimi i ri duhet të jetë ndryshe nga i vjetri.');
  await tx(async c => {
    await c.query('UPDATE users SET password_hash=$1, must_change_password=false WHERE id=$2', [await bcrypt.hash(nw, 10), req.user.id]);
    await c.query('UPDATE sessions SET ended_at=now() WHERE user_id=$1 AND token<>$2 AND ended_at IS NULL', [req.user.id, req.sid]);
    await audit(c, req, 'auth.password_changed', { entity: 'user', entityId: req.user.id });
  });
  res.json({ ok: true });
}));

router.post('/shift/start', wrap(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Duhet të hyni në sistem.');
  if (!req.user.business_id) throw bad('Superadmini nuk ka turne.');
  await q('INSERT INTO shifts(user_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.user.id]);
  await audit(null, req, 'shift.start', { entity: 'user', entityId: req.user.id });
  res.json({ ok: true });
}));

module.exports = { router, authenticate, requireAuth, requireBusiness, can, has, COOKIE, loadUser };
