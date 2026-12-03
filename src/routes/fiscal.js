'use strict';
const express = require('express');
const { z } = require('zod');
const { q, tx } = require('../db');
const { wrap, bad, forbidden, notFound, conflict, audit, settings, clearSettings, emit } = require('../core');
const { can, has } = require('./auth');
const fiscal = require('../fiscal/service');
const { encrypt, parseP12 } = require('../fiscal/cert');

const router = express.Router();
const id = z.coerce.number().int().positive();
const code = z.string().trim().regex(/^[a-z]{2}\d{3}[a-z]{2}\d{3}$/i, 'Kodi duhet të jetë në formatin e Tatimeve, p.sh. ab123cd456.');

router.get('/fiscal/status', can('fiscal.view', 'fiscal.manage'), wrap(async (req, res) => {
  const s = await settings(true);
  let cert = null, certError = null;
  try { const c = await fiscal.loadCert(); if (c) cert = { subject: c.subject, valid_from: c.validFrom, valid_to: c.validTo }; } catch (e) { certError = e.message; }
  const { rows: counts } = await q(`SELECT status, count(*)::int n FROM fiscal_invoices WHERE fiscal GROUP BY status`);
  const { rows: [od] } = await q(`SELECT count(*)::int n FROM fiscal_invoices WHERE status='pending' AND created_at < now() - interval '36 hours'`);
  const { rows: deposits } = await q(`SELECT d.*, coalesce(e.full_name,u.username) user_name FROM fiscal_cash_deposits d JOIN users u ON u.id=d.user_id LEFT JOIN employees e ON e.user_id=u.id ORDER BY d.id DESC LIMIT 20`);
  const { rows: missingOps } = await q(`SELECT u.id, coalesce(e.full_name,u.username) name FROM users u LEFT JOIN employees e ON e.user_id=u.id
      JOIN role_permissions rp ON rp.role_id=u.role_id AND rp.perm_code='payments.process' JOIN roles ro ON ro.id=u.role_id WHERE u.business_id=app_bid() AND ro.rank < 100 AND u.active AND (u.operator_code IS NULL OR u.operator_code='')`);
  res.json({ config: s.fiscal, receipt: s.receipt, nipt: s.business?.nipt, cert, cert_error: certError,
    counts: Object.fromEntries(counts.map(c => [c.status, c.n])), near_deadline: od.n, deposits, missing_operator_codes: missingOps });
}));

router.put('/fiscal/config', can('fiscal.manage'), wrap(async (req, res) => {
  const b = z.object({
    enabled: z.boolean(), environment: z.enum(['test', 'prod']),
    bu_code: code.or(z.literal('')), tcr_code: code.or(z.literal('')), soft_code: code.or(z.literal('')), maintainer_code: code.or(z.literal('')).optional(),
    town: z.string().trim().max(60), timeout_ms: z.number().int().min(2000).max(30000).optional(),
    endpoint_test: z.url().optional(), endpoint_prod: z.url().optional(), verify_url_test: z.url().optional(), verify_url_prod: z.url().optional(),
  }).parse(req.body);
  const old = (await settings(true)).fiscal || {};
  const next = { ...old, ...b };
  if (next.enabled) {
    const s = await settings();
    if (!/^[A-Z]\d{8}[A-Z]$/.test(String(s.business?.nipt || '').toUpperCase())) throw bad('Vendosni NIPT-in e saktë te Cilësimet → Biznesi para se të aktivizoni fiskalizimin.');
    if (!next.bu_code || !next.tcr_code || !next.soft_code) throw bad('Plotësoni kodin e njësisë, kodin e arkës (TCR) dhe kodin e softuerit.');
    if (!(await fiscal.loadCert().catch(() => null))) throw bad('Ngarkoni certifikatën elektronike (.p12) para aktivizimit.');
  }
  await tx(async c => {
    await c.query(`INSERT INTO settings(key,value,updated_at) VALUES ('fiscal',$1,now()) ON CONFLICT (business_id,key) DO UPDATE SET value=$1, updated_at=now()`, [JSON.stringify(next)]);
    await audit(c, req, 'fiscal.config', { entity: 'settings', entityId: 'fiscal', oldValue: old, newValue: next });
  });
  clearSettings(); emit('settings');
  res.json({ ok: true });
}));

router.post('/fiscal/certificate', can('fiscal.manage'), express.json({ limit: '2mb' }), wrap(async (req, res) => {
  const b = z.object({ p12_base64: z.string().min(100), password: z.string().min(1) }).parse(req.body);
  const buf = Buffer.from(b.p12_base64, 'base64');
  let info;
  try { info = parseP12(buf, b.password); } catch (e) { throw bad(e.message); }
  if (new Date(info.validTo) < new Date()) throw bad(`Certifikata ka skaduar më ${info.validTo.slice(0, 10)}.`);
  await tx(async c => {
    await c.query(`INSERT INTO settings(key,value,updated_at) VALUES ('fiscal_cert',$1,now()) ON CONFLICT (business_id,key) DO UPDATE SET value=$1, updated_at=now()`,
      [JSON.stringify({ p12: encrypt(buf), password: encrypt(Buffer.from(b.password, 'utf8')) })]);
    await audit(c, req, 'fiscal.certificate_upload', { entity: 'settings', entityId: 'fiscal_cert', newValue: { subject: info.subject, valid_to: info.validTo } });
  });
  fiscal.clearCertCache(); clearSettings();
  res.json({ subject: info.subject, valid_from: info.validFrom, valid_to: info.validTo });
}));

router.get('/fiscal/invoices', can('fiscal.view', 'fiscal.manage'), wrap(async (req, res) => {
  const f = z.object({ status: z.string().optional(), from: z.string().optional(), to: z.string().optional(), limit: z.coerce.number().int().max(500).default(200) }).parse(req.query);
  const p = [], w = [];
  if (f.status) { p.push(f.status.split(',')); w.push(`fi.status = ANY($${p.length})`); }
  if (f.from) { p.push(f.from); w.push(`fi.created_at >= $${p.length}::date`); }
  if (f.to) { p.push(f.to); w.push(`fi.created_at < $${p.length}::date + 1`); }
  p.push(f.limit);
  const { rows } = await q(`SELECT fi.id, fi.inv_num, fi.kind, fi.fiscal, fi.status, fi.total, fi.iic, fi.fic, fi.attempts, fi.last_error, fi.issue_datetime, fi.created_at,
      fi.environment, o.table_label, coalesce(e.full_name,u.username) operator_name, ref.inv_num ref_inv_num,
      (fi.status='pending' AND fi.created_at < now() - interval '36 hours') near_deadline
      FROM fiscal_invoices fi LEFT JOIN orders o ON o.id=fi.order_id JOIN users u ON u.id=fi.operator_id LEFT JOIN employees e ON e.user_id=u.id
      LEFT JOIN fiscal_invoices ref ON ref.id=fi.corrective_ref ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY fi.id DESC LIMIT $${p.length}`, p);
  res.json(rows);
}));

router.post('/fiscal/invoices/:id/retry', can('fiscal.view', 'fiscal.manage'), wrap(async (req, res) => {
  const iid = id.parse(req.params.id);
  const { rows: [inv] } = await q('SELECT status FROM fiscal_invoices WHERE id=$1', [iid]);
  if (!inv) throw notFound();
  if (!['pending', 'error'].includes(inv.status)) throw conflict('Kjo faturë nuk ka nevojë për ridërgim.');
  await q(`UPDATE fiscal_invoices SET status='pending', sent_at=NULL WHERE id=$1`, [iid]);
  await audit(null, req, 'fiscal.retry', { entity: 'fiscal_invoice', entityId: iid, oldValue: { status: inv.status } });
  res.json(await fiscal.sendInvoice(iid));
}));

router.post('/fiscal/deposits/:id/retry', can('fiscal.manage'), wrap(async (req, res) => {
  const did = id.parse(req.params.id);
  const { rowCount } = await q(`UPDATE fiscal_cash_deposits SET status='pending' WHERE id=$1 AND status IN ('pending','error')`, [did]);
  if (!rowCount) throw conflict('Deklarimi është regjistruar tashmë.');
  res.json(await fiscal.sendCashDeposit(did));
}));

router.get('/fiscal/invoices/:id/receipt', wrap(async (req, res) => {
  const iid = id.parse(req.params.id);
  const { rows: [inv] } = await q('SELECT fi.operator_id, o.waiter_id FROM fiscal_invoices fi LEFT JOIN orders o ON o.id=fi.order_id WHERE fi.id=$1', [iid]);
  if (!inv) throw notFound('Fatura nuk u gjet.');
  if (!(has(req, 'fiscal.view') || has(req, 'payments.process') || has(req, 'orders.view_all') || inv.waiter_id === req.user.id)) throw forbidden();
  res.json(await fiscal.receipt(iid));
}));

module.exports = { router };
