'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { q, tx, withAll, pool } = require('../db');
const { wrap, bad, forbidden, notFound, conflict, audit, emit, settings, clearSettings } = require('../core');
const { can, has } = require('./auth');
const { dupe } = require('./catalog');
const { PIN_RE, pinLookup, WEAK } = require('../pin');

const router = express.Router();
const id = z.coerce.number().int().positive();
const password = z.string().min(8, 'Fjalëkalimi duhet të ketë të paktën 8 shenja.').max(100);

// ---------- Punonjësit ----------
/** Menaxheri menaxhon vetëm role më të ulëta; superadmini edhe administratorët. */
async function assertCanManageRole(req, roleId) {
  const { rows: [r] } = await q('SELECT * FROM roles WHERE id=$1', [roleId]);
  if (!r) throw bad('Rol i pavlefshëm.');
  if (r.rank >= req.user.rank && req.user.role !== 'superadmin') throw forbidden('Nuk mund të menaxhoni llogari me këtë rol.');
  if (r.rank >= 50 && !has(req, 'employees.manage_admins')) throw forbidden('Vetëm superadmini menaxhon menaxherët dhe administratorët.');
  return r;
}

router.get('/employees', can('employees.manage', 'employees.manage_admins', 'reports.view'), wrap(async (req, res) => {
  const { rows } = await q(`
    SELECT u.id, u.username, u.active, u.created_at, u.locked_until, u.operator_code, (u.pin_hash IS NOT NULL) has_pin, r.id role_id, r.code role, r.name role_name, r.rank,
           e.full_name, e.phone, e.position, e.hire_date, e.notes,
           (SELECT max(created_at) FROM sessions s WHERE s.user_id=u.id) last_login,
           (SELECT started_at FROM shifts s WHERE s.user_id=u.id AND ended_at IS NULL) on_shift_since
      FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN employees e ON e.user_id=u.id
     WHERE u.business_id=$1 ORDER BY u.active DESC, r.rank DESC, e.full_name`, [req.user.bid]);
  res.json(rows);
}));

const empBody = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/, 'Emri i përdoruesit: 3–32 shkronja latine të vogla, numra, . _ -'),
  password: password.optional(), full_name: z.string().trim().min(2).max(80), role_id: id,
  phone: z.string().max(40).optional().nullable(), position: z.string().max(40).optional().nullable(),
  hire_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(), notes: z.string().max(300).optional().nullable(),
  operator_code: z.string().trim().regex(/^[a-z]{2}\d{3}[a-z]{2}\d{3}$/i, 'Kodi i operatorit: formati i Tatimeve, p.sh. yv791xd353.').or(z.literal('')).nullable().optional(),
  pin: z.string().regex(PIN_RE, 'Kodi i hyrjes ka 4 shifra.').refine(p => !WEAK.has(p), 'Ky kod është shumë i lehtë (p.sh. 1111, 1234). Zgjidhni një tjetër.').or(z.literal('')).optional(),
});

router.post('/employees', can('employees.manage', 'employees.manage_admins'), wrap(async (req, res) => {
  const b = empBody.parse(req.body);
  // kamarieri që hyn vetëm me kod nuk ka nevojë për fjalëkalim
  if (!b.password && !b.pin) throw bad('Vendosni kodin e hyrjes (4 shifra) ose një fjalëkalim.');
  await assertCanManageRole(req, b.role_id);
  const out = await tx(async c => {
    const { rows: [u] } = await c.query('INSERT INTO users(username,password_hash,role_id,created_by,must_change_password,operator_code,pin_hash,pin_lookup,business_id) VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8) RETURNING id, username, role_id',
      [b.username, await bcrypt.hash(b.password || require('crypto').randomBytes(24).toString('hex'), 10), b.role_id, req.user.id, b.operator_code ? b.operator_code.toLowerCase() : null,
        b.pin ? await bcrypt.hash(b.pin, 10) : null, b.pin ? pinLookup(req.user.bid, b.pin) : null, req.user.bid]).catch(e => { if (e.code === '23505') throw conflict(String(e.constraint).includes('pin') ? 'Ky kod hyrjeje e ka një punonjës tjetër i këtij lokali. Zgjidhni një tjetër.' : 'Ky emër përdoruesi ekziston.'); throw e; });
    await c.query('INSERT INTO employees(user_id,full_name,phone,position,hire_date,notes) VALUES ($1,$2,$3,$4,$5,$6)', [u.id, b.full_name, b.phone || null, b.position || null, b.hire_date || null, b.notes || null]);
    const { password: _p, pin: _pin, ...log } = b; log.has_pin = !!b.pin;
    await audit(c, req, 'employee.create', { entity: 'user', entityId: u.id, newValue: log });
    return u;
  });
  res.status(201).json(out);
}));

router.patch('/employees/:id', can('employees.manage', 'employees.manage_admins'), wrap(async (req, res) => {
  const uid = id.parse(req.params.id);
  const b = empBody.omit({ password: true, username: true }).partial().extend({ active: z.boolean().optional() }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [old] } = await c.query(`SELECT u.id, u.username, u.active, u.role_id, u.operator_code, e.full_name, e.phone, e.position, e.hire_date, e.notes FROM users u LEFT JOIN employees e ON e.user_id=u.id WHERE u.id=$1 AND u.business_id=$2 FOR UPDATE OF u`, [uid, req.user.bid]);
    if (!old) throw notFound('Punonjësi nuk u gjet.');
    if (uid === req.user.id && (b.active === false || (b.role_id && b.role_id !== old.role_id))) throw forbidden('Nuk mund të pezulloni ose ndryshoni rolin tuaj.');
    if (uid !== req.user.id) await assertCanManageRole(req, old.role_id); // secili ndryshon profilin e vet
    if (b.role_id && b.role_id !== old.role_id) await assertCanManageRole(req, b.role_id);
    const { pin, ...rest } = b;
    const n = { ...old, ...rest };
    await c.query('UPDATE users SET role_id=$1, active=$2, operator_code=$3 WHERE id=$4', [n.role_id, n.active, n.operator_code ? String(n.operator_code).toLowerCase() : null, uid]);
    if (pin !== undefined) {
      await c.query('UPDATE users SET pin_hash=$1, pin_lookup=$2, failed_logins=0, locked_until=NULL WHERE id=$3', [pin ? await bcrypt.hash(pin, 10) : null, pin ? pinLookup(req.user.bid, pin) : null, uid])
        .catch(e => { if (e.code === '23505') throw conflict('Ky kod hyrjeje e ka një punonjës tjetër i këtij lokali. Zgjidhni një tjetër.'); throw e; });
      await audit(c, req, pin ? 'employee.pin_set' : 'employee.pin_removed', { entity: 'user', entityId: uid });
    }
    await c.query(`INSERT INTO employees(user_id,full_name,phone,position,hire_date,notes) VALUES ($1,$2,$3,$4,$5,$6)
                   ON CONFLICT (user_id) DO UPDATE SET full_name=$2, phone=$3, position=$4, hire_date=$5, notes=$6`, [uid, n.full_name || old.username, n.phone, n.position, n.hire_date, n.notes]);
    if (b.active === false) {
      await c.query('UPDATE sessions SET ended_at=now() WHERE user_id=$1 AND ended_at IS NULL', [uid]);
      await c.query('UPDATE shifts SET ended_at=now() WHERE user_id=$1 AND ended_at IS NULL', [uid]);
    }
    const action = b.role_id && b.role_id !== old.role_id ? 'employee.role_change' : b.active === false ? 'employee.suspend' : b.active === true && !old.active ? 'employee.activate' : 'employee.update';
    await audit(c, req, action, { entity: 'user', entityId: uid, oldValue: old, newValue: n });
    return { ok: true };
  });
  res.json(out);
}));

router.post('/employees/:id/reset-password', can('employees.manage', 'employees.manage_admins'), wrap(async (req, res) => {
  const uid = id.parse(req.params.id);
  const { password: pw } = z.object({ password }).parse(req.body);
  const { rows: [u] } = await q('SELECT id, role_id FROM users WHERE id=$1 AND business_id=$2', [uid, req.user.bid]);
  if (!u) throw notFound();
  if (uid !== req.user.id) await assertCanManageRole(req, u.role_id);
  await tx(async c => {
    await c.query('UPDATE users SET password_hash=$1, must_change_password=true, failed_logins=0, locked_until=NULL WHERE id=$2', [await bcrypt.hash(pw, 10), uid]);
    await c.query('UPDATE sessions SET ended_at=now() WHERE user_id=$1 AND ended_at IS NULL', [uid]);
    await audit(c, req, 'employee.password_reset', { entity: 'user', entityId: uid });
  });
  res.json({ ok: true });
}));

router.delete('/employees/:id', can('employees.manage', 'employees.manage_admins'), wrap(async (req, res) => {
  const uid = id.parse(req.params.id);
  if (uid === req.user.id) throw forbidden('Nuk mund të fshini veten.');
  const { rows: [u] } = await q('SELECT * FROM users WHERE id=$1 AND business_id=$2', [uid, req.user.bid]);
  if (!u) throw notFound();
  await assertCanManageRole(req, u.role_id);
  const { rows: [used] } = await q(`SELECT EXISTS(SELECT 1 FROM orders WHERE waiter_id=$1) OR EXISTS(SELECT 1 FROM payments WHERE cashier_id=$1)
      OR EXISTS(SELECT 1 FROM inventory_movements WHERE user_id=$1) OR EXISTS(SELECT 1 FROM cash_registers WHERE opened_by=$1) OR EXISTS(SELECT 1 FROM stock_requests WHERE requested_by=$1) x`, [uid]);
  if (used.x) throw conflict('Ky punonjës ka transaksione të regjistruara. Pezullojeni në vend që ta fshini.');
  await tx(async c => {
    await c.query('UPDATE users SET created_by=NULL WHERE created_by=$1', [uid]);
    await c.query('DELETE FROM shifts WHERE user_id=$1', [uid]);
    await c.query('DELETE FROM users WHERE id=$1', [uid]);
    await audit(c, req, 'employee.delete', { entity: 'user', entityId: uid, oldValue: { username: u.username } });
  }).catch(e => { if (e.code === '23503') throw conflict('Ky punonjës ka regjistrime të lidhura. Pezullojeni.'); throw e; });
  res.json({ ok: true });
}));

router.get('/employees/:id/activity', can('employees.manage', 'employees.manage_admins'), wrap(async (req, res) => {
  const uid = id.parse(req.params.id);
  if (!(await q('SELECT 1 FROM users WHERE id=$1 AND business_id=$2', [uid, req.user.bid])).rows.length) throw notFound();
  const { rows: logs } = await q(`SELECT id, action, entity, entity_id, new_value, reason, created_at FROM audit_logs WHERE user_id=$1 ORDER BY id DESC LIMIT 200`, [uid]);
  const { rows: shifts } = await q(`SELECT * FROM shifts WHERE user_id=$1 ORDER BY id DESC LIMIT 60`, [uid]);
  const { rows: sessions } = await q(`SELECT created_at, ended_at, ip, user_agent FROM sessions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 60`, [uid]);
  res.json({ logs, shifts, sessions });
}));

// ---------- Rolet & lejet ----------
router.get('/roles', can('employees.manage', 'employees.manage_admins', 'roles.manage'), wrap(async (req, res) => {
  const { rows: roles } = await q(`SELECT r.*, COALESCE((SELECT json_agg(perm_code) FROM role_permissions rp WHERE rp.role_id=r.id),'[]') perms FROM roles r
      WHERE r.code <> 'superadmin' OR $1 ORDER BY rank DESC`, [req.user.role === 'superadmin']);
  const { rows: permissions } = await q('SELECT * FROM permissions ORDER BY grp, code');
  res.json({ roles, permissions });
}));
router.put('/roles/:id/permissions', can('roles.manage'), wrap(async (req, res) => {
  const rid = id.parse(req.params.id);
  const { perms } = z.object({ perms: z.array(z.string()) }).parse(req.body);
  await tx(async c => {
    const { rows: [r] } = await c.query('SELECT * FROM roles WHERE id=$1', [rid]);
    if (!r) throw notFound();
    if (r.code === 'superadmin') throw forbidden('Lejet e superadminit nuk ndryshohen.');
    const { rows: old } = await c.query('SELECT perm_code FROM role_permissions WHERE role_id=$1', [rid]);
    await c.query('DELETE FROM role_permissions WHERE role_id=$1', [rid]);
    for (const p of [...new Set(perms)]) await c.query('INSERT INTO role_permissions VALUES ($1,$2)', [rid, p]).catch(dupe);
    await audit(c, req, 'role.permissions_change', { entity: 'role', entityId: rid, oldValue: old.map(x => x.perm_code), newValue: perms });
  });
  res.json({ ok: true });
}));

// ---------- Auditi ----------
router.get('/audit', can('audit.view'), wrap(async (req, res) => {
  const f = z.object({ user_id: id.optional(), action: z.string().optional(), entity: z.string().optional(), from: z.string().optional(), to: z.string().optional(),
    limit: z.coerce.number().int().max(1000).default(200), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
  const p = [], w = [];
  if (f.user_id) { p.push(f.user_id); w.push(`a.user_id=$${p.length}`); }
  if (f.action) { p.push(f.action + '%'); w.push(`a.action LIKE $${p.length}`); }
  if (f.entity) { p.push(f.entity); w.push(`a.entity=$${p.length}`); }
  if (f.from) { p.push(f.from); w.push(`a.created_at >= $${p.length}::date`); }
  if (f.to) { p.push(f.to); w.push(`a.created_at < $${p.length}::date + 1`); }
  const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
  const { rows: [{ n }] } = await q(`SELECT count(*)::int n FROM audit_logs a ${where}`, p);
  p.push(f.limit, f.offset);
  const { rows } = await q(`SELECT a.*, coalesce(e.full_name,a.username) user_name FROM audit_logs a LEFT JOIN employees e ON e.user_id=a.user_id ${where} ORDER BY a.id DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
  res.json({ total: n, rows });
}));

// ---------- Cilësimet ----------
const settingsSchema = z.object({
  business: z.object({ name: z.string().trim().min(1).max(80), address: z.string().max(160).optional(), nipt: z.string().max(20).optional(), phone: z.string().max(40).optional(),
    logo: z.string().max(400000).regex(/^data:image\/(png|jpeg|webp|svg\+xml);base64,/).nullable().optional(), receipt_footer: z.string().max(160).optional() }).optional(),
  currency: z.object({ code: z.string().min(3).max(3), symbol: z.string().min(1).max(5), decimals: z.number().int().min(0).max(2) }).optional(),
  tax: z.object({ enabled: z.boolean(), rate: z.number().min(0).max(100), included: z.boolean(), label: z.string().max(20) }).optional(),
  hours: z.object({ open: z.string().regex(/^\d{2}:\d{2}$/), close: z.string().regex(/^\d{2}:\d{2}$/), day_start_hour: z.number().int().min(0).max(12) }).optional(),
  timezone: z.string().max(60).optional(),
  stock_policy: z.enum(['allow', 'warn', 'block']).optional(),
  reservations_enabled: z.boolean().optional(),
  waiter_sees_own_sales: z.boolean().optional(),
  expense_categories: z.array(z.string().trim().min(1).max(40)).max(40).optional(),
  receipt: z.object({ width: z.union([z.literal(58), z.literal(80)]), auto_print: z.boolean(), show_logo: z.boolean().optional() }).optional(),
  pin_login: z.boolean().optional(),
});
router.get('/settings', wrap(async (req, res) => {
  const s = await settings();
  const { fiscal_cert: _c, ...safe } = s;
  res.json(has(req, 'settings.manage') ? safe : { business: s.business, currency: s.currency, tax: s.tax, expense_categories: s.expense_categories, receipt: s.receipt });
}));
router.put('/settings', can('settings.manage'), wrap(async (req, res) => {
  const b = settingsSchema.parse(req.body);
  if (b.timezone) { try { new Intl.DateTimeFormat('en', { timeZone: b.timezone }); } catch { throw bad('Zonë kohore e pavlefshme.'); } }
  const old = await settings(true);
  await tx(async c => {
    for (const [k, v] of Object.entries(b)) {
      await c.query('INSERT INTO settings(key,value,updated_at) VALUES ($1,$2,now()) ON CONFLICT (business_id,key) DO UPDATE SET value=$2, updated_at=now()', [k, JSON.stringify(v)]);
      const strip = x => (x && typeof x === 'object' && 'logo' in x ? { ...x, logo: x.logo ? '[logo]' : null } : x);
      if (JSON.stringify(old[k]) !== JSON.stringify(v)) await audit(c, req, 'settings.update', { entity: 'settings', entityId: k, oldValue: strip(old[k]), newValue: strip(v) });
    }
  });
  // emri që vendos pronari shfaqet njësoj edhe te lista e lokaleve e superadminit
  if (b.business?.name && req.user.bid) await q('UPDATE businesses SET name=$1 WHERE id=$2', [b.business.name, req.user.bid]);
  clearSettings(); emit('settings');
  res.json(await settings(true));
}));

router.post('/payment-methods', can('settings.manage'), wrap(async (req, res) => {
  const b = z.object({ code: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,20}$/), name: z.string().trim().min(1).max(30), is_cash: z.boolean().default(false), sort: z.number().int().default(9) }).parse(req.body);
  const { rows: [m] } = await q('INSERT INTO payment_methods(code,name,is_cash,sort) VALUES ($1,$2,$3,$4) RETURNING *', [b.code, b.name, b.is_cash, b.sort]).catch(dupe);
  await audit(null, req, 'payment_method.create', { entity: 'payment_method', entityId: m.id, newValue: m });
  res.status(201).json(m);
}));
router.patch('/payment-methods/:id', can('settings.manage'), wrap(async (req, res) => {
  const mid = id.parse(req.params.id);
  const b = z.object({ name: z.string().trim().min(1).max(30).optional(), active: z.boolean().optional(), sort: z.number().int().optional() }).parse(req.body);
  const { rows: [old] } = await q('SELECT * FROM payment_methods WHERE id=$1', [mid]);
  if (!old) throw notFound();
  const n = { ...old, ...b };
  if (old.is_cash && n.active === false) throw conflict('Mënyra cash nuk mund të çaktivizohet.');
  const { rows: [m] } = await q('UPDATE payment_methods SET name=$1, active=$2, sort=$3 WHERE id=$4 RETURNING *', [n.name, n.active, n.sort, mid]);
  await audit(null, req, 'payment_method.update', { entity: 'payment_method', entityId: mid, oldValue: old, newValue: m });
  res.json(m);
}));

// ---------- Kopje rezervë & rikthim ----------
const BACKUP_TABLES = ['businesses', 'settings', 'roles', 'permissions', 'role_permissions', 'users', 'employees', 'shifts', 'sectors', 'tables', 'units', 'categories',
  'inventory_items', 'products', 'product_recipes', 'suppliers', 'payment_methods', 'cash_registers', 'purchases', 'purchase_items', 'stock_requests',
  'inventory_movements', 'cash_movements', 'expenses', 'orders', 'order_items', 'payments', 'payment_items',
  'fiscal_counters', 'fiscal_invoices', 'fiscal_invoice_payments', 'refunds', 'fiscal_cash_deposits', 'cash_handovers', 'audit_logs'];
// tabela të shtuara më vonë: kopjet e vjetra mund të mos i kenë
const OPTIONAL_TABLES = new Set(['cash_handovers']);

router.get('/system/backup', can('system.manage'), wrap(async (req, res) => {
  const data = { app: 'cafe-pos', version: 1, created_at: new Date().toISOString(), tables: {} };
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await c.query(`SELECT set_config('app.bid', '*', true)`); // kopja përfshin të gjitha lokalet
    for (const t of BACKUP_TABLES) data.tables[t] = (await c.query(`SELECT * FROM ${t} ORDER BY 1`)).rows;
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  await audit(null, req, 'system.backup', { entity: 'system', newValue: { tables: BACKUP_TABLES.length } });
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="pos-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json"`);
  res.send(JSON.stringify(data));
}));

router.post('/system/restore', can('system.manage'), express.json({ limit: '200mb' }), wrap(async (req, res) => {
  const b = req.body;
  if (!b || b.app !== 'cafe-pos' || !b.tables || typeof b.tables !== 'object') throw bad('Skedari nuk është kopje e vlefshme e këtij sistemi.');
  for (const t of BACKUP_TABLES) if (OPTIONAL_TABLES.has(t) && b.tables[t] === undefined) b.tables[t] = [];
  for (const t of BACKUP_TABLES) if (!Array.isArray(b.tables[t])) throw bad(`Kopja nuk përmban tabelën "${t}".`);
  if (!b.tables.users.some(u => b.tables.roles.find(r => r.id === u.role_id)?.code === 'superadmin' && u.active)) throw bad('Kopja nuk ka asnjë superadmin aktiv.');
  const me = req.user;
  await withAll(() => tx(async c => {
    await c.query(`TRUNCATE ${BACKUP_TABLES.join(',')}, sessions RESTART IDENTITY CASCADE`);
    for (const t of BACKUP_TABLES) {
      const rows = b.tables[t]; if (!rows.length) continue;
      const { rows: colsInfo } = await c.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name=$1 AND table_schema='public'`, [t]);
      const valid = new Set(colsInfo.map(x => x.column_name));
      const jsonCols = new Set(colsInfo.filter(x => x.data_type === 'jsonb' || x.data_type === 'json').map(x => x.column_name));
      const cols = Object.keys(rows[0]).filter(k => valid.has(k));
      // users.created_by referon veten: fusim pa të, pastaj e plotësojmë
      const insCols = t === 'users' ? cols.filter(x => x !== 'created_by') : cols;
      for (const r of rows) {
        const vals = insCols.map(k => (jsonCols.has(k) && r[k] !== null ? JSON.stringify(r[k]) : r[k]));
        await c.query(`INSERT INTO ${t}(${insCols.map(x => `"${x}"`).join(',')}) VALUES (${insCols.map((_, i) => `$${i + 1}`).join(',')})`, vals);
      }
      if (t === 'users') for (const r of rows) if (r.created_by) await c.query('UPDATE users SET created_by=$1 WHERE id=$2', [r.created_by, r.id]);
      if (!valid.has('id')) continue;
      const { rows: [seq] } = await c.query(`SELECT pg_get_serial_sequence($1,'id') s`, [t]);
      if (seq && seq.s) await c.query(`SELECT setval($1, GREATEST((SELECT COALESCE(max(id),0) FROM ${t}),1))`, [seq.s]);
    }
    await c.query(`INSERT INTO audit_logs(user_id,username,action,entity,new_value,business_id) VALUES (NULL,$1,'system.restore','system',$2,NULL)`,
      [me.username, JSON.stringify({ backup_created_at: b.created_at })]);
  }));
  clearSettings(); emit('reload');
  res.json({ ok: true, message: 'Të dhënat u rikthyen. Hyni përsëri në sistem.' });
}));

router.get('/system/sessions', can('system.manage'), wrap(async (req, res) => {
  const { rows } = await q(`SELECT s.token IS NOT NULL active, left(s.token,8) id, s.user_id, u.username, s.created_at, s.last_seen, s.ip, s.user_agent
      FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.ended_at IS NULL AND s.expires_at>now() ORDER BY s.last_seen DESC`);
  res.json(rows);
}));
router.post('/system/sessions/:userId/revoke', can('system.manage'), wrap(async (req, res) => {
  const uid = id.parse(req.params.userId);
  await q('UPDATE sessions SET ended_at=now() WHERE user_id=$1 AND ended_at IS NULL', [uid]);
  await audit(null, req, 'security.sessions_revoked', { entity: 'user', entityId: uid });
  res.json({ ok: true });
}));

module.exports = { router };
