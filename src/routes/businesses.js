'use strict';
// Paneli i superadminit: lokalet dhe pronarët e tyre.
const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { q, tx, withAll, withBusiness } = require('../db');
const { wrap, bad, forbidden, notFound, conflict, audit, money, clearSettings } = require('../core');
const { can } = require('./auth');
const { seedBusiness } = require('../seed');

const router = express.Router();
const id = z.coerce.number().int().positive();
const slugify = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ë/g, 'e').replace(/ç/g, 'c')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'lokal';

router.use('/businesses', can('businesses.manage'));

// Lista e lokaleve me xhiron e sotme dhe të muajit, tavolinat e hapura, stafin
router.get('/businesses', wrap(async (req, res) => {
  const rows = await withAll(async () => (await q(`
    WITH tz AS (SELECT 'Europe/Tirane'::text z)
    SELECT b.*,
      (SELECT coalesce(e.full_name,u.username) FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN employees e ON e.user_id=u.id
        WHERE u.business_id=b.id AND r.code='owner' ORDER BY u.id LIMIT 1) owner_name,
      (SELECT u.username FROM users u JOIN roles r ON r.id=u.role_id WHERE u.business_id=b.id AND r.code='owner' ORDER BY u.id LIMIT 1) owner_username,
      (SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.business_id=b.id AND r.code='owner' ORDER BY u.id LIMIT 1) owner_id,
      (SELECT count(*)::int FROM users u WHERE u.business_id=b.id AND u.active) staff,
      (SELECT count(*)::int FROM shifts s WHERE s.business_id=b.id AND s.ended_at IS NULL) on_shift,
      (SELECT count(*)::int FROM orders o WHERE o.business_id=b.id AND o.status IN ('open','awaiting_payment')) open_orders,
      coalesce((SELECT sum(p.amount) FROM payments p WHERE p.business_id=b.id AND (p.created_at AT TIME ZONE (SELECT z FROM tz))::date = (now() AT TIME ZONE (SELECT z FROM tz))::date),0)
        - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.business_id=b.id AND (r.created_at AT TIME ZONE (SELECT z FROM tz))::date = (now() AT TIME ZONE (SELECT z FROM tz))::date),0) AS today,
      coalesce((SELECT sum(p.amount) FROM payments p WHERE p.business_id=b.id AND date_trunc('month', p.created_at AT TIME ZONE (SELECT z FROM tz)) = date_trunc('month', now() AT TIME ZONE (SELECT z FROM tz))),0)
        - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.business_id=b.id AND date_trunc('month', r.created_at AT TIME ZONE (SELECT z FROM tz)) = date_trunc('month', now() AT TIME ZONE (SELECT z FROM tz))),0) AS month,
      (SELECT max(created_at) FROM audit_logs a WHERE a.business_id=b.id) last_activity
    FROM businesses b ORDER BY b.active DESC, b.name`)).rows);
  rows.forEach(r => { r.today = money(r.today); r.month = money(r.month); });
  res.json(rows);
}));

// Sa hapësirë përdor databaza (plani falas i Supabase: 500 MB)
router.get('/businesses/usage', wrap(async (req, res) => {
  const { rows: [r] } = await withAll(() => q(`SELECT pg_database_size(current_database())::bigint AS bytes,
      (SELECT count(*) FROM orders)::int AS orders, (SELECT count(*) FROM audit_logs)::int AS audit_rows`));
  const out = { db_mb: Math.round(r.bytes / 1048576 * 10) / 10, orders: r.orders, audit_rows: r.audit_rows };
  if (/supabase\./.test(process.env.DATABASE_URL || '')) out.limit_mb = Number(process.env.DB_LIMIT_MB || 500); // plani falas i Supabase
  else {
    // server i vetin: limiti është disku i serverit
    try { const st = require('fs').statfsSync('/'); out.disk_total_gb = Math.round(st.blocks * st.bsize / 1073741824); out.disk_free_gb = Math.round(st.bavail * st.bsize / 1073741824 * 10) / 10; } catch { /* s'ka info */ }
  }
  res.json(out);
}));

const ownerBody = z.object({
  full_name: z.string().trim().min(2).max(80),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/, 'Emri i përdoruesit: 3–32 shkronja latine të vogla, numra, . _ -'),
  password: z.string().min(8, 'Fjalëkalimi duhet të ketë të paktën 8 shenja.').max(100),
  phone: z.string().max(40).optional(),
});

router.post('/businesses', wrap(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(2).max(80), city: z.string().trim().max(60).default('Tiranë'), slug: z.string().trim().toLowerCase().optional(),
    with_menu: z.boolean().default(true), tables_in: z.number().int().min(0).max(80).default(12), tables_out: z.number().int().min(0).max(80).default(12),
    notes: z.string().max(300).optional(), owner: ownerBody }).parse(req.body);
  const slug = slugify(b.slug || b.name);
  const out = await withAll(() => tx(async c => {
    let s = slug, n = 1;
    while ((await c.query('SELECT 1 FROM businesses WHERE slug=$1', [s])).rows.length) s = `${slug}-${++n}`;
    const { rows: [biz] } = await c.query('INSERT INTO businesses(name,slug,city,notes) VALUES ($1,$2,$3,$4) RETURNING *', [b.name, s, b.city, b.notes || null]);
    const { rows: [role] } = await c.query(`SELECT id FROM roles WHERE code='owner'`);
    const { rows: [u] } = await c.query(`INSERT INTO users(username,password_hash,role_id,business_id,created_by,must_change_password) VALUES ($1,$2,$3,$4,$5,true) RETURNING id`,
      [b.owner.username, await bcrypt.hash(b.owner.password, 10), role.id, biz.id, req.user.id])
      .catch(e => { if (e.code === '23505') throw conflict('Ky emër përdoruesi ekziston. Zgjidhni një tjetër për pronarin.'); throw e; });
    await c.query(`INSERT INTO employees(user_id,full_name,phone,position) VALUES ($1,$2,$3,'Pronar')`, [u.id, b.owner.full_name, b.owner.phone || null]);
    await seedBusiness(c, biz.id, { name: b.name, city: b.city, tablesIn: b.tables_in, tablesOut: b.tables_out, withMenu: b.with_menu });
    await audit(c, req, 'business.create', { entity: 'business', entityId: biz.id, newValue: { name: b.name, slug: s, owner: b.owner.username } });
    return { ...biz, owner_id: u.id, owner_username: b.owner.username };
  }));
  res.status(201).json(out);
}));

router.patch('/businesses/:id', wrap(async (req, res) => {
  const bid = id.parse(req.params.id);
  const b = z.object({ name: z.string().trim().min(2).max(80).optional(), city: z.string().trim().max(60).optional(), active: z.boolean().optional(), notes: z.string().max(300).nullable().optional() }).parse(req.body);
  const out = await withAll(() => tx(async c => {
    const { rows: [old] } = await c.query('SELECT * FROM businesses WHERE id=$1 FOR UPDATE', [bid]);
    if (!old) throw notFound('Lokali nuk u gjet.');
    const n = { ...old, ...b };
    const { rows: [biz] } = await c.query('UPDATE businesses SET name=$1, city=$2, active=$3, notes=$4 WHERE id=$5 RETURNING *', [n.name, n.city, n.active, n.notes, bid]);
    // pezullimi nxjerr menjëherë nga sistemi të gjithë stafin e lokalit
    if (b.active === false) await c.query('UPDATE sessions SET ended_at=now() WHERE ended_at IS NULL AND user_id IN (SELECT id FROM users WHERE business_id=$1)', [bid]);
    await audit(c, req, b.active === false ? 'business.suspend' : b.active === true && !old.active ? 'business.activate' : 'business.update',
      { entity: 'business', entityId: bid, oldValue: old, newValue: biz });
    return biz;
  }));
  if (b.name) await withBusiness(bid, async () => {
    await q(`UPDATE settings SET value = jsonb_set(value, '{name}', to_jsonb($1::text)) WHERE key='business'`, [b.name]); clearSettings();
  });
  res.json(out);
}));

router.post('/businesses/:id/owner-password', wrap(async (req, res) => {
  const bid = id.parse(req.params.id);
  const { password } = z.object({ password: z.string().min(8, 'Të paktën 8 shenja.') }).parse(req.body);
  const { rows: [u] } = await q(`SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.business_id=$1 AND r.code='owner' ORDER BY u.id LIMIT 1`, [bid]);
  if (!u) throw notFound('Ky lokal nuk ka pronar.');
  await withAll(() => tx(async c => {
    await c.query('UPDATE users SET password_hash=$1, must_change_password=true, failed_logins=0, locked_until=NULL WHERE id=$2', [await bcrypt.hash(password, 10), u.id]);
    await c.query('UPDATE sessions SET ended_at=now() WHERE user_id=$1 AND ended_at IS NULL', [u.id]);
    await audit(c, req, 'business.owner_password_reset', { entity: 'user', entityId: u.id, newValue: { business_id: bid } });
  }));
  res.json({ ok: true });
}));

// Superadmini "hyn" në një lokal për ta parë si pronari (gjithçka i regjistrohet në audit)
router.post('/businesses/:id/enter', wrap(async (req, res) => {
  const bid = id.parse(req.params.id);
  if (req.user.role !== 'superadmin') throw forbidden();
  const { rows: [b] } = await q('SELECT id, name FROM businesses WHERE id=$1', [bid]);
  if (!b) throw notFound('Lokali nuk u gjet.');
  await q('UPDATE sessions SET active_business_id=$1 WHERE token=$2', [bid, req.sid]);
  await withBusiness(bid, () => audit(null, req, 'business.enter', { entity: 'business', entityId: bid, newValue: { name: b.name } }));
  res.json({ ok: true });
}));
router.post('/businesses/leave', wrap(async (req, res) => {
  await q('UPDATE sessions SET active_business_id=NULL WHERE token=$1', [req.sid]);
  res.json({ ok: true });
}));

module.exports = { router };
