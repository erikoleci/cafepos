'use strict';
const express = require('express');
const { z } = require('zod');
const { q, tx } = require('../db');
const { wrap, bad, notFound, conflict, money, audit, emit, settings } = require('../core');
const { can, has } = require('./auth');
const fiscal = require('../fiscal/service');

const router = express.Router();
const id = z.coerce.number().int().positive();

/** Përmbledhja e një arke: shitje sipas metodës, rimbursime, lëvizje, shpenzime, cash i pritshëm. */
async function registerSummary(c, regId) {
  const { rows: [r] } = await c.query(`SELECT r.*, coalesce(e1.full_name,u1.username) opened_by_name, coalesce(e2.full_name,u2.username) closed_by_name
      FROM cash_registers r JOIN users u1 ON u1.id=r.opened_by LEFT JOIN employees e1 ON e1.user_id=u1.id
      LEFT JOIN users u2 ON u2.id=r.closed_by LEFT JOIN employees e2 ON e2.user_id=u2.id WHERE r.id=$1`, [regId]);
  if (!r) throw notFound('Arka nuk u gjet.');
  const { rows: byMethod } = await c.query(`
    SELECT m.id, m.name, m.is_cash,
      COALESCE((SELECT sum(amount) FROM payments p WHERE p.register_id=$1 AND p.method_id=m.id),0) sales,
      COALESCE((SELECT count(*) FROM payments p WHERE p.register_id=$1 AND p.method_id=m.id),0)::int count,
      COALESCE((SELECT sum(f.amount) FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE f.register_id=$1 AND p.method_id=m.id),0) refunds,
      COALESCE((SELECT sum(amount) FROM expenses x WHERE x.register_id=$1 AND x.method_id=m.id),0) expenses
      FROM payment_methods m ORDER BY m.sort, m.id`, [regId]);
  const { rows: moves } = await c.query(`SELECT cm.*, coalesce(e.full_name,u.username) user_name FROM cash_movements cm JOIN users u ON u.id=cm.user_id LEFT JOIN employees e ON e.user_id=u.id WHERE register_id=$1 ORDER BY id`, [regId]);
  const { rows: expenses } = await c.query(`SELECT x.*, m.name method, coalesce(e.full_name,u.username) user_name FROM expenses x JOIN payment_methods m ON m.id=x.method_id JOIN users u ON u.id=x.user_id LEFT JOIN employees e ON e.user_id=u.id WHERE register_id=$1 ORDER BY id`, [regId]);
  const { rows: [pur] } = await c.query(`SELECT COALESCE(sum(total),0) s FROM purchases WHERE register_id=$1 AND paid_from_register`, [regId]);
  const cash = byMethod.filter(m => m.is_cash);
  const deposits = moves.filter(m => m.type === 'deposit').reduce((a, m) => a + m.amount, 0);
  const withdrawals = moves.filter(m => m.type === 'withdrawal').reduce((a, m) => a + m.amount, 0);
  const cashSales = cash.reduce((a, m) => a + m.sales, 0), cashRefunds = cash.reduce((a, m) => a + m.refunds, 0), cashExp = cash.reduce((a, m) => a + m.expenses, 0);
  const expected = money(r.opening_cash + cashSales - cashRefunds + deposits - withdrawals - cashExp - pur.s);
  const totalSales = money(byMethod.reduce((a, m) => a + m.sales - m.refunds, 0));
  return { register: r, by_method: byMethod, movements: moves, expenses, purchases_cash: money(pur.s),
    totals: { opening: r.opening_cash, cash_sales: money(cashSales), cash_refunds: money(cashRefunds), deposits: money(deposits), withdrawals: money(withdrawals),
      cash_expenses: money(cashExp), purchases_cash: money(pur.s), expected_cash: r.status === 'closed' ? r.expected_cash : expected, net_sales: totalSales } };
}

router.get('/register/current', can('register.view', 'register.operate', 'payments.process'), wrap(async (req, res) => {
  const { rows: [r] } = await q(`SELECT id FROM cash_registers WHERE status='open'`);
  if (!r) return res.json({ open: false });
  // kamarieri sheh vetëm që arka është e hapur, jo shumat e saj
  if (!has(req, 'register.view') && !has(req, 'register.operate')) return res.json({ open: true });
  const sum = await registerSummary({ query: q }, r.id);
  const { rows: [{ n }] } = await q(`SELECT count(*)::int n FROM orders WHERE status IN ('open','awaiting_payment')`);
  res.json({ open: true, ...sum, open_orders: n });
}));

router.get('/register/history', can('register.view'), wrap(async (req, res) => {
  const { rows } = await q(`SELECT r.*, coalesce(e1.full_name,u1.username) opened_by_name, coalesce(e2.full_name,u2.username) closed_by_name
      FROM cash_registers r JOIN users u1 ON u1.id=r.opened_by LEFT JOIN employees e1 ON e1.user_id=u1.id
      LEFT JOIN users u2 ON u2.id=r.closed_by LEFT JOIN employees e2 ON e2.user_id=u2.id ORDER BY r.id DESC LIMIT 100`);
  res.json(rows);
}));
router.get('/register/:id', can('register.view'), wrap(async (req, res) => res.json(await registerSummary({ query: q }, id.parse(req.params.id)))));

router.post('/register/open', can('register.operate', 'register.open'), wrap(async (req, res) => {
  const b = z.object({ opening_cash: z.number().nonnegative().max(1e8), notes: z.string().max(300).optional() }).parse(req.body);
  let dep = null;
  const out = await tx(async c => {
    const { rows: [r] } = await c.query(`INSERT INTO cash_registers(opened_by,opening_cash,notes) VALUES ($1,$2,$3) RETURNING *`, [req.user.id, money(b.opening_cash), b.notes || null])
      .catch(e => { if (e.code === '23505') throw conflict('Arka është tashmë e hapur.'); throw e; });
    // deklarimi ditor i arkës te Tatimet (INITIAL), para faturës së parë cash
    dep = await fiscal.registerCashDeposit(c, req.user, { registerId: r.id, operation: 'INITIAL', amount: r.opening_cash });
    await audit(c, req, 'register.open', { entity: 'cash_register', entityId: r.id, newValue: { opening_cash: r.opening_cash } });
    return r;
  });
  if (dep) out.fiscal_deposit = await fiscal.sendCashDeposit(dep);
  emit('register'); res.status(201).json(out);
}));

router.post('/register/close', can('register.operate', 'register.close'), wrap(async (req, res) => {
  const b = z.object({ counted_cash: z.number().nonnegative().max(1e8), notes: z.string().trim().max(300).optional(), force: z.boolean().default(false) }).parse(req.body);
  // kamarieri (pa register.operate) e mbyll "verbërisht": s'e sheh shumën e pritshme, s'mund ta detyrojë me tavolina të hapura
  const staff = !has(req, 'register.operate');
  const out = await tx(async c => {
    const { rows: [r] } = await c.query(`SELECT * FROM cash_registers WHERE status='open' FOR UPDATE`);
    if (!r) throw conflict('Nuk ka arkë të hapur.');
    const { rows: [{ n }] } = await c.query(`SELECT count(*)::int n FROM orders WHERE status IN ('open','awaiting_payment')`);
    if (n > 0 && staff) throw conflict(`Ka ${n} tavolina të hapura pa paguar. Arka mbyllet kur të paguhen ose të anulohen të gjitha.`, { open_orders: n });
    if (n > 0 && !b.force) throw conflict(`Ka ${n} tavolina të hapura pa paguar. Konfirmoni për ta mbyllur gjithsesi.`, { open_orders: n });
    const sum = await registerSummary(c, r.id);
    const expected = sum.totals.expected_cash, counted = money(b.counted_cash), diff = money(counted - expected);
    if (staff && diff !== 0 && (!b.notes || b.notes.length < 3))
      throw conflict('Shuma nuk përputhet me atë që pritej. Rinumëroni paratë; nëse shuma është e saktë, shkruani arsyen.', { need_reason: true });
    await c.query(`UPDATE cash_registers SET status='closed', closed_by=$1, closed_at=now(), expected_cash=$2, counted_cash=$3, difference=$4, notes=COALESCE($5,notes) WHERE id=$6`,
      [req.user.id, expected, counted, diff, b.notes || null, r.id]);
    await audit(c, req, 'register.close', { entity: 'cash_register', entityId: r.id, newValue: { expected, counted, difference: diff, open_orders: n }, reason: b.notes });
    if (staff) return { register: { id: r.id, status: 'closed', matched: diff === 0 } };
    return registerSummary(c, r.id);
  });
  emit('register'); res.json(out);
}));

router.post('/register/movements', can('register.cash_moves'), wrap(async (req, res) => {
  const b = z.object({ type: z.enum(['deposit', 'withdrawal']), amount: z.number().positive().max(1e8), reason: z.string().trim().min(3, 'Shkruani arsyen.').max(200) }).parse(req.body);
  let dep = null;
  const out = await tx(async c => {
    const { rows: [r] } = await c.query(`SELECT id FROM cash_registers WHERE status='open' FOR SHARE`);
    if (!r) throw conflict('Arka nuk është e hapur.');
    const { rows: [m] } = await c.query('INSERT INTO cash_movements(register_id,type,amount,reason,user_id) VALUES ($1,$2,$3,$4,$5) RETURNING *', [r.id, b.type, money(b.amount), b.reason, req.user.id]);
    if (b.type === 'withdrawal') dep = await fiscal.registerCashDeposit(c, req.user, { registerId: r.id, operation: 'WITHDRAW', amount: m.amount });
    await audit(c, req, `register.${b.type}`, { entity: 'cash_register', entityId: r.id, newValue: { amount: m.amount }, reason: b.reason });
    return m;
  });
  if (dep) out.fiscal_deposit = await fiscal.sendCashDeposit(dep);
  emit('register'); res.status(201).json(out);
}));

// ---------- Dorëzimi i parave nga kamarierët ----------
// Sa cash ka arkëtuar çdo person pas dorëzimit të tij të fundit (pagesa cash − rimbursime cash që ka kthyer vetë nga pagesat e veta).
// Rimbursimet që bën pronari/menaxheri nga arka nuk i ngarkohen kamarierit.
const PENDING_SQL = `
  WITH last AS (SELECT DISTINCT ON (user_id) user_id, last_payment_id, last_refund_id, period_end, created_at
                  FROM cash_handovers ORDER BY user_id, id DESC)
  SELECT u.id user_id, coalesce(e.full_name,u.username) name, ro.name role, ro.code role_code,
    COALESCE(l.last_payment_id,0) from_payment_id, COALESCE(l.last_refund_id,0) from_refund_id, l.created_at last_handover_at,
    p.n payments_count, p.cash cash_sales, p.card card_total, p.maxid to_payment_id, p.first_at,
    f.s cash_refunds, f.maxid to_refund_id,
    EXISTS (SELECT 1 FROM shifts s WHERE s.user_id=u.id AND s.ended_at IS NULL) on_shift
  FROM users u JOIN roles ro ON ro.id=u.role_id LEFT JOIN employees e ON e.user_id=u.id LEFT JOIN last l ON l.user_id=u.id
  CROSS JOIN LATERAL (SELECT count(*)::int n,
      COALESCE(sum(pp.amount) FILTER (WHERE m.is_cash),0) cash, COALESCE(sum(pp.amount) FILTER (WHERE NOT m.is_cash),0) card,
      COALESCE(max(pp.id), COALESCE(l.last_payment_id,0)) maxid, min(pp.created_at) first_at
    FROM payments pp JOIN payment_methods m ON m.id=pp.method_id WHERE pp.cashier_id=u.id AND NOT pp.backfill AND pp.id > COALESCE(l.last_payment_id,0)) p
  CROSS JOIN LATERAL (SELECT COALESCE(sum(ff.amount) FILTER (WHERE m.is_cash),0) s, COALESCE(max(ff.id), COALESCE(l.last_refund_id,0)) maxid
    FROM refunds ff JOIN payments pp ON pp.id=ff.payment_id JOIN payment_methods m ON m.id=pp.method_id WHERE ff.user_id=u.id AND pp.cashier_id=u.id AND NOT ff.backfill AND ff.id > COALESCE(l.last_refund_id,0)) f
  WHERE u.business_id = app_bid()`;

const shapePending = r => ({ ...r, expected_cash: money(r.cash_sales - r.cash_refunds), cash_sales: money(r.cash_sales), card_total: money(r.card_total), cash_refunds: money(r.cash_refunds) });

async function pendingHandover(c, userId) {
  const { rows: [r] } = await c.query(`${PENDING_SQL} AND u.id=$1`, [userId]);
  return r ? shapePending(r) : null;
}

router.get('/handovers/pending', can('register.view', 'register.operate'), wrap(async (req, res) => {
  const { rows } = await q(`${PENDING_SQL} ORDER BY name`);
  // vetëm kush ka diçka për të dorëzuar ose është në turn
  // pronari nuk i dorëzon para vetes; shfaqen kamarierët/menaxherët që kanë arkëtuar ose janë në turn
  res.json(rows.map(shapePending).filter(r => !['owner', 'superadmin'].includes(r.role_code) && (r.payments_count > 0 || r.cash_refunds > 0 || r.on_shift)));
}));

router.get('/handovers', can('register.view', 'register.operate'), wrap(async (req, res) => {
  const f = z.object({ user_id: id.optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
  const p = [f.limit]; let w = '';
  if (f.user_id) { p.push(f.user_id); w = 'WHERE h.user_id=$2'; }
  const { rows } = await q(`SELECT h.*, coalesce(e.full_name,u.username) name, coalesce(e2.full_name,u2.username) received_by_name
      FROM cash_handovers h JOIN users u ON u.id=h.user_id LEFT JOIN employees e ON e.user_id=u.id
      JOIN users u2 ON u2.id=h.received_by LEFT JOIN employees e2 ON e2.user_id=u2.id ${w} ORDER BY h.id DESC LIMIT $1`, p);
  res.json(rows);
}));

router.post('/handovers', can('register.operate'), wrap(async (req, res) => {
  const b = z.object({ user_id: id, counted: z.number().nonnegative().max(1e8), notes: z.string().trim().max(300).optional() }).parse(req.body);
  const out = await tx(async c => {
    // pret që pagesat/rimbursimet në proces të përfundojnë, që kufiri me id të jetë i saktë
    await c.query('LOCK TABLE payments, refunds IN SHARE MODE');
    // një dorëzim në një kohë për të njëjtin person
    const { rows: [u] } = await c.query('SELECT id FROM users WHERE id=$1 AND business_id = app_bid() FOR UPDATE', [b.user_id]);
    if (!u) throw notFound('Punonjësi nuk u gjet.');
    const p = await pendingHandover(c, b.user_id);
    if (!p.payments_count && !p.cash_refunds) throw conflict('Ky punonjës nuk ka arkëtuar asgjë që nga dorëzimi i fundit.');
    const counted = money(b.counted), diff = money(counted - p.expected_cash);
    if (diff !== 0 && !(b.notes && b.notes.length >= 3)) throw bad('Ka diferencë: shkruani një shënim (p.sh. arsyen e mungesës).');
    const { rows: [reg] } = await c.query(`SELECT id FROM cash_registers WHERE status='open'`);
    const { rows: [h] } = await c.query(`INSERT INTO cash_handovers(user_id,register_id,last_payment_id,last_refund_id,period_start,payments_count,cash_sales,cash_refunds,card_total,expected_cash,counted,difference,received_by,notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [b.user_id, reg ? reg.id : null, p.to_payment_id, p.to_refund_id, p.first_at, p.payments_count, p.cash_sales, p.cash_refunds, p.card_total, p.expected_cash, counted, diff, req.user.id, b.notes || null]);
    await audit(c, req, 'cash.handover', { entity: 'user', entityId: b.user_id, newValue: { expected: p.expected_cash, counted, difference: diff, payments: p.payments_count }, reason: b.notes });
    return { ...h, name: p.name };
  });
  emit('register'); res.status(201).json(out);
}));

// Mbyll njëherësh të gjitha dorëzimet e pambyllura si "të dorëzuara saktë" (p.sh. paratë u morën jashtë sistemit).
router.post('/handovers/settle-all', can('register.operate'), wrap(async (req, res) => {
  const b = z.object({ notes: z.string().trim().min(3, 'Shkruani një shënim.').max(300) }).parse(req.body);
  const done = await tx(async c => {
    await c.query('LOCK TABLE payments, refunds IN SHARE MODE');
    const { rows: [reg] } = await c.query(`SELECT id FROM cash_registers WHERE status='open'`);
    const { rows } = await c.query(`${PENDING_SQL} ORDER BY name`);
    const out = [];
    for (const r of rows.map(shapePending)) {
      if (!r.payments_count && !r.cash_refunds) continue;
      await c.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [r.user_id]);
      await c.query(`INSERT INTO cash_handovers(user_id,register_id,last_payment_id,last_refund_id,period_start,payments_count,cash_sales,cash_refunds,card_total,expected_cash,counted,difference,received_by,notes)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,0,$11,$12)`,
        [r.user_id, reg ? reg.id : null, r.to_payment_id, r.to_refund_id, r.first_at, r.payments_count, r.cash_sales, r.cash_refunds, r.card_total, r.expected_cash, req.user.id, b.notes]);
      out.push({ name: r.name, amount: r.expected_cash });
    }
    if (out.length) await audit(c, req, 'cash.handover_all', { newValue: { people: out }, reason: b.notes });
    return out;
  });
  emit('register'); res.json({ settled: done });
}));

// ---------- Shpenzimet ----------
router.get('/expenses', can('expenses.create', 'reports.view'), wrap(async (req, res) => {
  const f = z.object({ from: z.string().optional(), to: z.string().optional() }).parse(req.query);
  const p = [], w = [];
  if (f.from) { p.push(f.from); w.push(`x.created_at >= $${p.length}::date`); }
  if (f.to) { p.push(f.to); w.push(`x.created_at < $${p.length}::date + 1`); }
  const { rows } = await q(`SELECT x.*, m.name method, coalesce(e.full_name,u.username) user_name FROM expenses x JOIN payment_methods m ON m.id=x.method_id
      JOIN users u ON u.id=x.user_id LEFT JOIN employees e ON e.user_id=u.id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY x.id DESC LIMIT 300`, p);
  res.json(rows);
}));
router.post('/expenses', can('expenses.create'), wrap(async (req, res) => {
  const s = await settings();
  const b = z.object({ category: z.string().trim().min(1).max(40), amount: z.number().positive().max(1e8), description: z.string().max(200).optional(), method_id: id }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [m] } = await c.query('SELECT * FROM payment_methods WHERE id=$1', [b.method_id]);
    if (!m) throw bad('Mënyrë pagese e pavlefshme.');
    const { rows: [r] } = await c.query(`SELECT id FROM cash_registers WHERE status='open' FOR SHARE`);
    if (m.is_cash && !r) throw conflict('Shpenzimet me cash kërkojnë arkë të hapur.');
    const { rows: [x] } = await c.query('INSERT INTO expenses(register_id,category,amount,description,method_id,user_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [r ? r.id : null, b.category, money(b.amount), b.description || null, b.method_id, req.user.id]);
    await audit(c, req, 'expense.create', { entity: 'expense', entityId: x.id, newValue: { ...b, known_category: (s.expense_categories || []).includes(b.category) } });
    return x;
  });
  emit('register'); res.status(201).json(out);
}));

module.exports = { router, registerSummary, pendingHandover };
