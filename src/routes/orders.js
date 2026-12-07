'use strict';
const express = require('express');
const { z } = require('zod');
const { q, tx } = require('../db');
const { wrap, bad, forbidden, notFound, conflict, money, audit, emit, settings } = require('../core');
const { can, has } = require('./auth');
const fiscal = require('../fiscal/service');

const router = express.Router();
const id = z.coerce.number().int().positive();

// ---------- Ndihmëse ----------
const pad = (n, l = 6) => String(n).padStart(l, '0');
const ymd = () => { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1, 2)}${pad(d.getDate(), 2)}`; };

async function lockOrder(c, orderId) {
  const { rows: [o] } = await c.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
  if (!o) throw notFound('Porosia nuk u gjet.');
  return o;
}
function assertActive(o) {
  if (!['open', 'awaiting_payment'].includes(o.status)) throw conflict('Kjo porosi është mbyllur tashmë.');
}
function assertCanEdit(req, o) {
  if (has(req, 'orders.edit_any')) return;
  if (o.waiter_id === req.user.id && has(req, 'orders.edit_own')) return;
  throw forbidden('Kjo tavolinë është e një kamarieri tjetër. Vetëm ai ose menaxheri mund ta ndryshojë.');
}
async function paidSoFar(c, orderId) {
  const { rows: [r] } = await c.query(
    `SELECT COALESCE((SELECT sum(amount) FROM payments WHERE order_id=$1),0)
          - COALESCE((SELECT sum(r.amount) FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE p.order_id=$1),0) AS paid`, [orderId]);
  return money(r.paid);
}
async function recalc(c, orderId) {
  const s = await settings();
  const { rows: [r] } = await c.query(`SELECT COALESCE(sum(unit_price*quantity),0) sub FROM order_items WHERE order_id=$1 AND status<>'void'`, [orderId]);
  const sub = money(r.sub), rate = s.tax?.enabled ? Number(s.tax.rate) || 0 : 0;
  const tax = s.tax?.included ? money(sub * rate / (100 + rate)) : money(sub * rate / 100);
  const total = s.tax?.included ? sub : money(sub + tax);
  await c.query('UPDATE orders SET total=$1, tax_amount=$2, version=version+1 WHERE id=$3', [total, tax, orderId]);
  return { total, tax };
}
/** Kontrollon stokun për një produkt. Kthen listën e mungesave. */
async function stockShortages(c, productId, addQty) {
  const { rows } = await c.query(`
    SELECT ii.id, ii.name, ii.quantity stock, ii.unit, pr.quantity per,
      COALESCE((SELECT sum(oi.quantity * pr2.quantity) FROM order_items oi
                 JOIN orders o ON o.id=oi.order_id AND o.status IN ('open','awaiting_payment')
                 JOIN product_recipes pr2 ON pr2.product_id=oi.product_id AND pr2.item_id=ii.id
                WHERE oi.status<>'void'),0) reserved
      FROM product_recipes pr JOIN inventory_items ii ON ii.id=pr.item_id
      JOIN products p ON p.id=pr.product_id AND p.track_stock
     WHERE pr.product_id=$1`, [productId]);
  return rows.filter(r => r.stock - r.reserved - r.per * addQty < -1e-9)
    .map(r => ({ item: r.name, available: Math.max(0, money(r.stock - r.reserved)), needed: money(r.per * addQty), unit: r.unit }));
}
/** Zbret stokun sipas recetave kur porosia mbyllet. */
async function deductStock(c, req, orderId) {
  const { rows } = await c.query(`
    SELECT pr.item_id, sum(oi.quantity * pr.quantity) qty
      FROM order_items oi JOIN products p ON p.id=oi.product_id AND p.track_stock
      JOIN product_recipes pr ON pr.product_id=oi.product_id
     WHERE oi.order_id=$1 AND oi.status<>'void' GROUP BY pr.item_id`, [orderId]);
  const low = [];
  for (const r of rows) {
    const { rows: [it] } = await c.query('UPDATE inventory_items SET quantity=quantity-$1 WHERE id=$2 RETURNING name, quantity, min_qty', [r.qty, r.item_id]);
    await c.query(`INSERT INTO inventory_movements(item_id,type,quantity,qty_after,ref_type,ref_id,user_id) VALUES ($1,'sale',$2,$3,'order',$4,$5)`,
      [r.item_id, -r.qty, it.quantity, orderId, req.user.id]);
    if (it.quantity <= it.min_qty) low.push({ item: it.name, quantity: it.quantity });
  }
  return low;
}
async function orderDetail(c, orderId) {
  const { rows: [o] } = await c.query(`
    SELECT o.*, coalesce(e.full_name,u.username) waiter_name FROM orders o JOIN users u ON u.id=o.waiter_id
      LEFT JOIN employees e ON e.user_id=u.id WHERE o.id=$1`, [orderId]);
  if (!o) throw notFound('Porosia nuk u gjet.');
  o.items = (await c.query(`
    SELECT oi.id, oi.product_id, oi.name, oi.unit_price, oi.quantity, oi.paid_qty, oi.status, oi.note, oi.created_at, oi.sent_at, oi.void_reason,
           coalesce(e.full_name,u.username) added_by_name
      FROM order_items oi JOIN users u ON u.id=oi.added_by LEFT JOIN employees e ON e.user_id=u.id
     WHERE order_id=$1 ORDER BY oi.id`, [orderId])).rows;
  o.payments = (await c.query(`
    SELECT p.id, p.code, p.amount, p.tendered, p.change_given, p.created_at, m.name method, coalesce(e.full_name,u.username) cashier,
           COALESCE((SELECT sum(amount) FROM refunds r WHERE r.payment_id=p.id),0) refunded
      FROM payments p JOIN payment_methods m ON m.id=p.method_id JOIN users u ON u.id=p.cashier_id LEFT JOIN employees e ON e.user_id=u.id
     WHERE order_id=$1 ORDER BY p.id`, [orderId])).rows;
  o.paid = await paidSoFar(c, orderId);
  o.remaining = Math.max(0, money(o.total - o.paid));
  o.invoices = (await c.query(`SELECT id, inv_num, kind, fiscal, status, fic, iic, total, created_at FROM fiscal_invoices WHERE order_id=$1 ORDER BY id`, [orderId])).rows;
  return o;
}
const changed = (o, extra = {}) => { emit('tables', { table_id: o.table_id, order_id: o.id, ...extra }); };

// ---------- Tavolinat ----------
router.get('/tables', can('tables.view'), wrap(async (req, res) => {
  const { rows: sectors } = await q('SELECT id, name, code, sort FROM sectors WHERE active ORDER BY sort, id');
  const { rows: tables } = await q(`
    SELECT t.id, t.sector_id, t.number, t.capacity, t.pos_x, t.pos_y, t.reserved, t.reserved_note,
           o.id order_id, o.code order_code, o.status order_status, o.total, o.opened_at, o.waiter_id, o.guests,
           coalesce(e.full_name,u.username) waiter_name,
           (SELECT count(*)::int FROM order_items oi WHERE oi.order_id=o.id AND oi.status='pending') pending,
           (SELECT count(*)::int FROM order_items oi WHERE oi.order_id=o.id AND oi.status='sent') sent
      FROM tables t
      LEFT JOIN orders o ON o.table_id=t.id AND o.status IN ('open','awaiting_payment')
      LEFT JOIN users u ON u.id=o.waiter_id LEFT JOIN employees e ON e.user_id=u.id
     WHERE t.active ORDER BY t.sector_id, t.number`);
  for (const t of tables) {
    t.status = !t.order_id ? (t.reserved ? 'reserved' : 'available')
      : t.order_status === 'awaiting_payment' ? 'awaiting_payment'
        : t.pending > 0 || t.sent === 0 ? 'in_progress' : 'occupied';
    t.mine = t.waiter_id === req.user.id;
  }
  res.json({ sectors, tables });
}));

router.post('/tables/:id/reserve', can('tables.reserve'), wrap(async (req, res) => {
  const tid = id.parse(req.params.id);
  const { reserved, note } = z.object({ reserved: z.boolean(), note: z.string().max(120).optional() }).parse(req.body);
  const { rows: [t] } = await q('UPDATE tables SET reserved=$1, reserved_note=$2 WHERE id=$3 RETURNING id', [reserved, reserved ? note || null : null, tid]);
  if (!t) throw notFound();
  await audit(null, req, reserved ? 'table.reserve' : 'table.unreserve', { entity: 'table', entityId: tid, newValue: { note } });
  emit('tables', { table_id: tid });
  res.json({ ok: true });
}));

// ---------- Porositë ----------
router.post('/orders', can('tables.open'), wrap(async (req, res) => {
  const { table_id, guests } = z.object({ table_id: id, guests: z.number().int().positive().max(99).optional() }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [t] } = await c.query(`SELECT t.*, s.name sector_name FROM tables t JOIN sectors s ON s.id=t.sector_id WHERE t.id=$1 AND t.active FOR UPDATE OF t`, [table_id]);
    if (!t) throw notFound('Tavolina nuk u gjet.');
    const { rows: [ex] } = await c.query(`SELECT id, waiter_id FROM orders WHERE table_id=$1 AND status IN ('open','awaiting_payment')`, [table_id]);
    if (ex) throw conflict('Kjo tavolinë është e zënë.', { order_id: ex.id });
    const seq = (await c.query(`SELECT nextval('orders_id_seq') n`)).rows[0].n;
    const label = `${t.sector_name} ${t.number}`;
    await c.query(`INSERT INTO orders(id,code,table_id,table_label,sector_name,waiter_id,guests) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [seq, `P-${ymd()}-${pad(seq)}`, table_id, label, t.sector_name, req.user.id, guests || null]);
    if (t.reserved) await c.query('UPDATE tables SET reserved=false, reserved_note=NULL WHERE id=$1', [table_id]);
    await audit(c, req, 'order.open', { entity: 'order', entityId: seq, newValue: { table: label } });
    return orderDetail(c, seq);
  }).catch(e => { if (e.code === '23505') throw conflict('Kjo tavolinë sapo u hap nga dikush tjetër.'); throw e; });
  changed(out);
  res.status(201).json(out);
}));

router.get('/orders/:id', wrap(async (req, res) => {
  const o = await orderDetail({ query: q }, id.parse(req.params.id));
  if (o.waiter_id !== req.user.id && !has(req, 'orders.view_all') && !has(req, 'payments.process')) throw forbidden();
  res.json(o);
}));

router.get('/orders', wrap(async (req, res) => {
  const f = z.object({ status: z.string().optional(), from: z.string().optional(), to: z.string().optional(), limit: z.coerce.number().int().max(500).default(100) }).parse(req.query);
  const where = [], p = [];
  if (!has(req, 'orders.view_all')) { p.push(req.user.id); where.push(`o.waiter_id=$${p.length}`); }
  if (f.status) { p.push(f.status.split(',')); where.push(`o.status = ANY($${p.length})`); }
  if (f.from) { p.push(f.from); where.push(`o.opened_at >= $${p.length}::date`); }
  if (f.to) { p.push(f.to); where.push(`o.opened_at < $${p.length}::date + 1`); }
  p.push(f.limit);
  const { rows } = await q(`SELECT o.id, o.code, o.table_label, o.status, o.total, o.opened_at, o.closed_at, coalesce(e.full_name,u.username) waiter_name
     FROM orders o JOIN users u ON u.id=o.waiter_id LEFT JOIN employees e ON e.user_id=u.id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.id DESC LIMIT $${p.length}`, p);
  res.json(rows);
}));

router.post('/orders/:id/items', wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const b = z.object({ product_id: id, quantity: z.number().int().positive().max(99).default(1), note: z.string().max(120).optional() }).parse(req.body);
  const s = await settings();
  const out = await tx(async c => {
    const o = await lockOrder(c, oid); assertActive(o); assertCanEdit(req, o);
    const { rows: [p] } = await c.query('SELECT * FROM products WHERE id=$1', [b.product_id]);
    if (!p || !p.active) throw notFound('Produkti nuk ekziston.');
    if (!p.available) throw conflict(`"${p.name}" është shënuar si i padisponueshëm.`);
    let warning = null;
    if (p.track_stock && s.stock_policy !== 'allow') {
      const short = await stockShortages(c, p.id, b.quantity);
      if (short.length) {
        const msg = `Stok i pamjaftueshëm: ${short.map(x => `${x.item} (ka ${x.available} ${x.unit})`).join(', ')}`;
        if (s.stock_policy === 'block' && !has(req, 'inventory.manage')) throw conflict(msg + '. Kërkoni miratimin e menaxherit.', { shortages: short });
        warning = msg;
        emit('stock_alert', { product: p.name, shortages: short, by: req.user.username }, 'inventory.manage');
      }
    }
    const note = b.note || null;
    const { rows: [ex] } = await c.query(`SELECT id FROM order_items WHERE order_id=$1 AND product_id=$2 AND status='pending' AND unit_price=$3 AND note IS NOT DISTINCT FROM $4`, [oid, p.id, p.price, note]);
    if (ex) await c.query('UPDATE order_items SET quantity=quantity+$1 WHERE id=$2', [b.quantity, ex.id]);
    else await c.query('INSERT INTO order_items(order_id,product_id,name,unit_price,quantity,note,added_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [oid, p.id, p.name, p.price, b.quantity, note, req.user.id]);
    if (o.status === 'awaiting_payment') await c.query(`UPDATE orders SET status='open' WHERE id=$1`, [oid]);
    await recalc(c, oid);
    await audit(c, req, 'order.item_add', { entity: 'order', entityId: oid, newValue: { product: p.name, qty: b.quantity, price: p.price } });
    const d = await orderDetail(c, oid); d.warning = warning; return d;
  });
  changed(out);
  res.json(out);
}));

router.patch('/orders/:id/items/:itemId', wrap(async (req, res) => {
  const oid = id.parse(req.params.id), iid = id.parse(req.params.itemId);
  const { quantity } = z.object({ quantity: z.number().int().positive().max(99) }).parse(req.body);
  const out = await tx(async c => {
    const o = await lockOrder(c, oid); assertActive(o); assertCanEdit(req, o);
    const { rows: [it] } = await c.query('SELECT * FROM order_items WHERE id=$1 AND order_id=$2', [iid, oid]);
    if (!it) throw notFound();
    if (it.status !== 'pending') throw conflict('Artikujt e dërguar nuk ndryshohen. Anulojeni me arsye.');
    if (quantity > it.quantity) {
      const p = (await c.query('SELECT * FROM products WHERE id=$1', [it.product_id])).rows[0];
      const s = await settings();
      if (p.track_stock && s.stock_policy === 'block' && !has(req, 'inventory.manage')) {
        const short = await stockShortages(c, p.id, quantity - it.quantity);
        if (short.length) throw conflict('Stok i pamjaftueshëm për ' + p.name + '.', { shortages: short });
      }
    }
    await c.query('UPDATE order_items SET quantity=$1 WHERE id=$2', [quantity, iid]);
    await recalc(c, oid);
    await audit(c, req, 'order.item_qty', { entity: 'order', entityId: oid, oldValue: { item: it.name, qty: it.quantity }, newValue: { qty: quantity } });
    return orderDetail(c, oid);
  });
  changed(out); res.json(out);
}));

router.post('/orders/:id/items/:itemId/void', wrap(async (req, res) => {
  const oid = id.parse(req.params.id), iid = id.parse(req.params.itemId);
  const b = z.object({ quantity: z.number().int().positive().optional(), reason: z.string().trim().max(200).optional() }).parse(req.body);
  const out = await tx(async c => {
    const o = await lockOrder(c, oid); assertActive(o); assertCanEdit(req, o);
    const { rows: [it] } = await c.query('SELECT * FROM order_items WHERE id=$1 AND order_id=$2 FOR UPDATE', [iid, oid]);
    if (!it || it.status === 'void') throw notFound('Artikulli nuk u gjet.');
    if (it.status === 'sent') {
      if (!has(req, 'orders.void_item')) throw forbidden('Artikujt e dërguar i anulon vetëm menaxheri.');
      if (!b.reason || b.reason.length < 3) throw bad('Shkruani arsyen e anulimit.');
    }
    const qty = b.quantity || it.quantity - it.paid_qty;
    if (qty > it.quantity - it.paid_qty) throw conflict('Nuk mund të anulohet një sasi që është paguar.');
    const reason = b.reason || 'Hequr para dërgimit';
    if (qty === it.quantity) {
      await c.query(`UPDATE order_items SET status='void', voided_by=$1, void_reason=$2 WHERE id=$3`, [req.user.id, reason, iid]);
    } else {
      await c.query('UPDATE order_items SET quantity=quantity-$1 WHERE id=$2', [qty, iid]);
      await c.query(`INSERT INTO order_items(order_id,product_id,name,unit_price,quantity,note,added_by,status,voided_by,void_reason,sent_at,created_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,'void',$8,$9,$10,$11)`, [oid, it.product_id, it.name, it.unit_price, qty, it.note, it.added_by, req.user.id, reason, it.sent_at, it.created_at]);
    }
    await recalc(c, oid);
    await audit(c, req, it.status === 'sent' ? 'order.item_void' : 'order.item_remove', { entity: 'order', entityId: oid, oldValue: { item: it.name, qty: it.quantity, status: it.status }, newValue: { voided: qty }, reason });
    return orderDetail(c, oid);
  });
  changed(out); res.json(out);
}));

async function sendPending(c, req, oid) {
  const { rowCount } = await c.query(`UPDATE order_items SET status='sent', sent_at=now() WHERE order_id=$1 AND status='pending'`, [oid]);
  if (rowCount) await audit(c, req, 'order.send', { entity: 'order', entityId: oid, newValue: { items: rowCount } });
  return rowCount;
}

router.post('/orders/:id/send', wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const out = await tx(async c => {
    const o = await lockOrder(c, oid); assertActive(o); assertCanEdit(req, o);
    const n = await sendPending(c, req, oid);
    if (!n) throw bad('Nuk ka artikuj të rinj për të dërguar.');
    await c.query('UPDATE orders SET version=version+1 WHERE id=$1', [oid]);
    return orderDetail(c, oid);
  });
  changed(out); emit('kitchen', { order_id: out.id, table: out.table_label });
  res.json(out);
}));

router.post('/orders/:id/request-bill', wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const out = await tx(async c => {
    const o = await lockOrder(c, oid); assertActive(o); assertCanEdit(req, o);
    await sendPending(c, req, oid);
    const { rows: [n] } = await c.query(`SELECT count(*)::int n FROM order_items WHERE order_id=$1 AND status<>'void'`, [oid]);
    if (!n.n) throw bad('Porosia është bosh.');
    await c.query(`UPDATE orders SET status='awaiting_payment', version=version+1 WHERE id=$1`, [oid]);
    await audit(c, req, 'order.request_bill', { entity: 'order', entityId: oid });
    return orderDetail(c, oid);
  });
  changed(out); emit('bill_requested', { table: out.table_label, order_id: out.id }, 'payments.process');
  res.json(out);
}));

router.post('/orders/:id/reopen', wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const out = await tx(async c => {
    const o = await lockOrder(c, oid); assertCanEdit(req, o);
    if (o.status !== 'awaiting_payment') throw conflict('Porosia nuk është në pritje të pagesës.');
    await c.query(`UPDATE orders SET status='open', version=version+1 WHERE id=$1`, [oid]);
    await audit(c, req, 'order.reopen', { entity: 'order', entityId: oid });
    return orderDetail(c, oid);
  });
  changed(out); res.json(out);
}));

router.post('/orders/:id/transfer', wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const b = z.object({ table_id: id.optional(), waiter_id: id.optional(), reason: z.string().max(200).optional() }).parse(req.body);
  if (!b.table_id && !b.waiter_id) throw bad('Zgjidhni tavolinën ose kamarierin.');
  const out = await tx(async c => {
    const o = await lockOrder(c, oid); assertActive(o);
    const any = has(req, 'tables.transfer');
    if (!any) {
      if (!(has(req, 'tables.transfer_own') && o.waiter_id === req.user.id)) throw forbidden('Nuk keni leje të kaloni këtë tavolinë.');
      if (b.waiter_id && b.waiter_id !== req.user.id) throw forbidden('Vetëm menaxheri ia kalon tavolinën një kamarieri tjetër.');
    }
    const old = { table: o.table_label, waiter_id: o.waiter_id };
    if (b.table_id && b.table_id !== o.table_id) {
      const { rows: [t] } = await c.query(`SELECT t.*, s.name sector_name FROM tables t JOIN sectors s ON s.id=t.sector_id WHERE t.id=$1 AND t.active FOR UPDATE OF t`, [b.table_id]);
      if (!t) throw notFound('Tavolina nuk u gjet.');
      const { rows: [busy] } = await c.query(`SELECT 1 FROM orders WHERE table_id=$1 AND status IN ('open','awaiting_payment')`, [b.table_id]);
      if (busy) throw conflict('Tavolina e zgjedhur është e zënë.');
      await c.query('UPDATE orders SET table_id=$1, table_label=$2, sector_name=$3 WHERE id=$4', [t.id, `${t.sector_name} ${t.number}`, t.sector_name, oid]);
      if (t.reserved) await c.query('UPDATE tables SET reserved=false, reserved_note=NULL WHERE id=$1', [t.id]);
    }
    if (b.waiter_id && b.waiter_id !== o.waiter_id) {
      const { rows: [w] } = await c.query('SELECT id FROM users WHERE id=$1 AND active AND business_id=app_bid()', [b.waiter_id]);
      if (!w) throw notFound('Kamarieri nuk u gjet.');
      await c.query('UPDATE orders SET waiter_id=$1 WHERE id=$2', [b.waiter_id, oid]);
    }
    await c.query('UPDATE orders SET version=version+1 WHERE id=$1', [oid]);
    const d = await orderDetail(c, oid);
    await audit(c, req, 'order.transfer', { entity: 'order', entityId: oid, oldValue: old, newValue: { table: d.table_label, waiter_id: d.waiter_id }, reason: b.reason });
    return d;
  }).catch(e => { if (e.code === '23505') throw conflict('Tavolina e zgjedhur sapo u zu.'); throw e; });
  emit('tables', {}); res.json(out);
}));

router.post('/orders/:id/void', can('orders.void_order'), wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const { reason } = z.object({ reason: z.string().trim().min(3, 'Shkruani arsyen.').max(200) }).parse(req.body);
  const out = await tx(async c => {
    const o = await lockOrder(c, oid); assertActive(o);
    if (await paidSoFar(c, oid) > 0) throw conflict('Porosia ka pagesa. Bëni fillimisht rimbursimin.');
    await c.query(`UPDATE order_items SET status='void', voided_by=$1, void_reason=$2 WHERE order_id=$3 AND status<>'void'`, [req.user.id, reason, oid]);
    await c.query(`UPDATE orders SET status='void', void_reason=$1, closed_at=now(), closed_by=$2, version=version+1 WHERE id=$3`, [reason, req.user.id, oid]);
    await audit(c, req, 'order.void', { entity: 'order', entityId: oid, oldValue: { total: o.total, table: o.table_label }, reason });
    return orderDetail(c, oid);
  });
  changed(out); res.json(out);
}));

// Porosi e mbyllur me 0 L (p.sh. kafe stafi), pa pagesa: pronari e fshin; stoku kthehet.
router.post('/orders/:id/void-free', can('orders.void_order'), wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const { reason } = z.object({ reason: z.string().trim().min(3, 'Shkruani arsyen.').max(200) }).parse(req.body);
  const out = await tx(async c => {
    const o = await lockOrder(c, oid);
    if (o.status !== 'paid' || Number(o.total) !== 0) throw conflict('Vetëm porositë e mbyllura me 0 L fshihen këtu.');
    const { rows: [{ n }] } = await c.query('SELECT count(*)::int n FROM payments WHERE order_id=$1', [oid]);
    if (n) throw conflict('Kjo porosi ka pagesa; fshihet me rimbursim.');
    const { rows: sales } = await c.query(`SELECT item_id, sum(quantity) q FROM inventory_movements WHERE ref_type='order' AND ref_id=$1 AND type='sale' GROUP BY item_id`, [oid]);
    for (const s of sales) {
      const { rows: [it] } = await c.query('UPDATE inventory_items SET quantity=quantity+$1 WHERE id=$2 RETURNING quantity', [-s.q, s.item_id]);
      await c.query(`INSERT INTO inventory_movements(item_id,type,quantity,qty_after,ref_type,ref_id,reason,user_id) VALUES ($1,'refund',$2,$3,'order',$4,$5,$6)`,
        [s.item_id, -s.q, it.quantity, oid, reason, req.user.id]);
    }
    await c.query(`UPDATE order_items SET status='void', voided_by=$1, void_reason=$2 WHERE order_id=$3 AND status<>'void'`, [req.user.id, reason, oid]);
    await c.query(`UPDATE orders SET status='void', void_reason=$1, version=version+1 WHERE id=$2`, [reason, oid]);
    await audit(c, req, 'order.void', { entity: 'order', entityId: oid, oldValue: { total: 0, table: o.table_label, free: true }, reason });
    return orderDetail(c, oid);
  });
  changed(out); res.json(out);
}));

// ---------- Pagesat ----------
router.post('/orders/:id/pay', can('payments.process'), wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const b = z.object({
    method_id: id,
    amount: z.number().positive().optional(),
    items: z.array(z.object({ order_item_id: id, quantity: z.number().int().positive() })).optional(),
    tendered: z.number().nonnegative().optional(),
    idempotency_key: z.string().min(8).max(80),
  }).parse(req.body);
  const s = await settings();

  const { rows: [dup] } = await q('SELECT order_id FROM payments WHERE idempotency_key=$1', [b.idempotency_key]);
  if (dup) { if (dup.order_id !== oid) throw conflict('Çelës pagese i dyfishtë.'); return res.json({ ...(await orderDetail({ query: q }, oid)), duplicate: true }); }

  const ready = await fiscal.assertReady(req.user); // ndalon pagesën nëse fiskalizimi është aktiv por i paplotë
  let low = [];
  const issued = [];
  const out = await tx(async c => {
    const o = await lockOrder(c, oid);
    // kontroll i dytë pas bllokimit: një kërkesë e njëjtë mund të ketë përfunduar ndërkohë
    const { rows: [dup2] } = await c.query('SELECT 1 FROM payments WHERE idempotency_key=$1', [b.idempotency_key]);
    if (dup2) return { ...(await orderDetail(c, oid)), duplicate: true };
    if (o.status === 'paid') throw conflict('Kjo porosi është paguar tashmë.');
    assertActive(o);
    const { rows: [reg] } = await c.query(`SELECT id FROM cash_registers WHERE status='open' FOR SHARE`);
    if (!reg) throw conflict('Arka nuk është e hapur. Hapni arkën para se të arkëtoni.');
    const { rows: [m] } = await c.query('SELECT * FROM payment_methods WHERE id=$1 AND active', [b.method_id]);
    if (!m) throw bad('Mënyra e pagesës nuk ekziston.');

    await sendPending(c, req, oid);
    const { total } = await recalc(c, oid);
    if (total <= 0) {
      // p.sh. "Kafe Staf" 0 L: mbyllet pa pagesë (s'ka para, s'ka faturë tatimore); stoku zbritet si zakonisht
      const { rows: [{ n }] } = await c.query(`SELECT count(*)::int n FROM order_items WHERE order_id=$1 AND status<>'void'`, [oid]);
      if (!n) throw bad('Porosia është bosh.');
      if (await paidSoFar(c, oid) > 0) throw conflict('Kjo porosi ka pagesa; nuk mbyllet si 0 L.');
      await c.query(`UPDATE order_items SET paid_qty=quantity WHERE order_id=$1 AND status<>'void'`, [oid]);
      await c.query(`UPDATE orders SET status='paid', closed_at=now(), closed_by=$1, version=version+1 WHERE id=$2`, [req.user.id, oid]);
      low = await deductStock(c, req, oid);
      await audit(c, req, 'order.close', { entity: 'order', entityId: oid, newValue: { total: 0, table: o.table_label, free: true } });
      const d = await orderDetail(c, oid);
      d.last_payment = { id: null, amount: 0, change: 0, tendered: 0 };
      return d;
    }
    const remaining = money(total - await paidSoFar(c, oid));
    if (remaining <= 0) throw conflict('Kjo porosi është paguar tashmë.');

    let amount;
    const alloc = [];
    if (b.items && b.items.length) {
      const factor = s.tax?.enabled && !s.tax?.included ? 1 + Number(s.tax.rate) / 100 : 1;
      let sum = 0;
      for (const x of b.items) {
        const { rows: [it] } = await c.query(`SELECT * FROM order_items WHERE id=$1 AND order_id=$2 AND status<>'void' FOR UPDATE`, [x.order_item_id, oid]);
        if (!it) throw bad('Artikull i pavlefshëm në ndarjen e faturës.');
        if (x.quantity > it.quantity - it.paid_qty) throw conflict(`"${it.name}" është paguar tashmë.`);
        sum += it.unit_price * x.quantity; alloc.push({ ...x, it });
      }
      amount = Math.min(money(sum * factor), remaining);
    } else {
      amount = b.amount != null ? money(b.amount) : remaining;
    }
    if (amount <= 0) throw bad('Shuma duhet të jetë pozitive.');
    if (amount - remaining > 0.004) throw bad(`Shuma (${amount}) e kalon detyrimin e mbetur (${remaining}).`);
    let tendered = null, change = 0;
    if (m.is_cash) {
      tendered = b.tendered != null ? money(b.tendered) : amount;
      if (tendered + 0.004 < amount) throw bad('Klienti dha më pak se shuma për t’u paguar.');
      change = money(tendered - amount);
    }
    const pid = (await c.query(`SELECT nextval('payments_id_seq') n`)).rows[0].n;
    await c.query(`INSERT INTO payments(id,code,order_id,register_id,method_id,amount,tendered,change_given,cashier_id,idempotency_key)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [pid, `TRX-${ymd()}-${pad(pid)}`, oid, reg.id, m.id, amount, tendered, change, req.user.id, b.idempotency_key]);
    for (const x of alloc) {
      await c.query('INSERT INTO payment_items VALUES ($1,$2,$3)', [pid, x.order_item_id, x.quantity]);
      await c.query('UPDATE order_items SET paid_qty=paid_qty+$1, invoiced_qty=invoiced_qty+$1 WHERE id=$2', [x.quantity, x.order_item_id]);
    }
    if (alloc.length) {
      // ndarje sipas artikujve: çdo klient merr faturën e vet tatimore
      issued.push(await fiscal.issueInvoice(c, req.user, { orderId: oid, ready, paymentIds: [pid],
        lines: alloc.map(x => ({ name: x.it.name, code: x.it.product_id, qty: x.quantity, price: x.it.unit_price })),
        payMethods: [{ type: fiscal.payType(m), amt: amount }] }));
    }
    const left = money(remaining - amount);
    await audit(c, req, 'payment.create', { entity: 'payment', entityId: pid, newValue: { order: o.code, table: o.table_label, amount, method: m.code, tendered, change, remaining: left } });
    if (left <= 0.004) {
      await c.query(`UPDATE order_items SET paid_qty=quantity WHERE order_id=$1 AND status<>'void'`, [oid]);
      await c.query(`UPDATE orders SET status='paid', closed_at=now(), closed_by=$1, version=version+1 WHERE id=$2`, [req.user.id, oid]);
      low = await deductStock(c, req, oid);
      // faturë për gjithçka që s'është faturuar ende, me të gjitha pagesat e palidhura (cash + kartë)
      const { rows: rest } = await c.query(`SELECT id, product_id, name, unit_price, quantity - invoiced_qty q FROM order_items
          WHERE order_id=$1 AND status<>'void' AND quantity > invoiced_qty ORDER BY id`, [oid]);
      if (rest.length) {
        const { rows: pays } = await c.query(`SELECT p.id, p.amount, m.is_cash, m.code FROM payments p JOIN payment_methods m ON m.id=p.method_id
            WHERE p.order_id=$1 AND NOT EXISTS (SELECT 1 FROM fiscal_invoice_payments fp WHERE fp.payment_id=p.id) ORDER BY p.id`, [oid]);
        const agg = {};
        for (const p of pays) { const t = fiscal.payType(p); agg[t] = money((agg[t] || 0) + p.amount); }
        issued.push(await fiscal.issueInvoice(c, req.user, { orderId: oid, ready, paymentIds: pays.map(p => p.id),
          lines: rest.map(r => ({ name: r.name, code: r.product_id, qty: r.q, price: r.unit_price })),
          payMethods: Object.entries(agg).map(([type, amt]) => ({ type, amt })) }));
        await c.query(`UPDATE order_items SET invoiced_qty=quantity WHERE order_id=$1 AND status<>'void'`, [oid]);
      }
      await audit(c, req, 'order.close', { entity: 'order', entityId: oid, newValue: { total, table: o.table_label } });
    }
    const d = await orderDetail(c, oid);
    d.last_payment = { id: pid, amount, change, tendered };
    return d;
  }).catch(async e => {
    if (e.code === '23505' && String(e.constraint || '').includes('idempotency')) return { ...(await orderDetail({ query: q }, oid)), duplicate: true };
    throw e;
  });
  if (ready.enabled) for (const id of issued) await fiscal.sendInvoice(id); // NIVF menjëherë; pa internet mbetet në radhë
  if (issued.length) { out.issued_invoices = issued; out.invoices = (await q(`SELECT id, inv_num, kind, fiscal, status, fic, iic, total, created_at FROM fiscal_invoices WHERE order_id=$1 ORDER BY id`, [oid])).rows; }
  changed(out); emit('payments', { order_id: oid }, 'reports.view');
  if (low.length) emit('stock_alert', { low }, 'inventory.manage');
  res.json(out);
}));

router.post('/payments/:id/refund', can('payments.refund'), wrap(async (req, res) => {
  const pid = id.parse(req.params.id);
  const b = z.object({ amount: z.number().positive().optional(), reason: z.string().trim().min(3, 'Shkruani arsyen.').max(200), restock: z.boolean().default(false) }).parse(req.body);
  const ready = await fiscal.assertReady(req.user);
  let corrId = null;
  const out = await tx(async c => {
    const { rows: [p] } = await c.query('SELECT * FROM payments WHERE id=$1', [pid]);
    if (!p) throw notFound('Pagesa nuk u gjet.');
    const o = await lockOrder(c, p.order_id);
    const { rows: [reg] } = await c.query(`SELECT id FROM cash_registers WHERE status='open' FOR SHARE`);
    if (!reg) throw conflict('Arka nuk është e hapur.');
    const { rows: [r] } = await c.query('SELECT COALESCE(sum(amount),0) s FROM refunds WHERE payment_id=$1', [pid]);
    const refundable = money(p.amount - r.s);
    const amount = b.amount != null ? money(b.amount) : refundable;
    if (amount <= 0 || amount - refundable > 0.004) throw bad(`Mund të ktheni deri në ${refundable}.`);
    // faturë korrigjuese (negative) që i referohet faturës origjinale
    const { rows: [orig] } = await c.query(`SELECT fi.* FROM fiscal_invoice_payments fp JOIN fiscal_invoices fi ON fi.id=fp.invoice_id WHERE fp.payment_id=$1`, [pid]);
    if (!orig) throw conflict('Kjo pagesë nuk ka ende faturë, sepse porosia s’është mbyllur. Rimbursimi bëhet pas mbylljes së porosisë.');
    if (orig.fiscal && !ready.enabled) throw conflict('Fatura origjinale është e fiskalizuar; aktivizoni fiskalizimin për të lëshuar faturën korrigjuese.');
    const { rows: [prev] } = await c.query(`SELECT count(*)::int n FROM fiscal_invoices WHERE corrective_ref=$1`, [orig.id]);
    const { rows: [pm] } = await c.query('SELECT * FROM payment_methods WHERE id=$1', [p.method_id]);
    const s = await settings(); const incl = s.tax?.included !== false, rate = s.tax?.enabled ? Number(s.tax.rate) : 0;
    const full = !prev.n && Math.abs(amount - orig.total) < 0.01;
    const lines = full ? orig.items.map(i => ({ name: i.name, code: i.code, unit: i.unit, qty: -i.qty, price: incl ? i.upa : i.upb }))
      : [{ name: `Kthim - fatura ${orig.inv_num}`.slice(0, 50), code: 'KTHIM', qty: -1, price: incl ? amount : money(amount / (1 + rate / 100)) }];
    corrId = await fiscal.issueInvoice(c, req.user, { orderId: o.id, kind: 'corrective', correctiveOf: orig.id, lines,
      payMethods: [{ type: fiscal.payType(pm), amt: -amount }], ready: orig.fiscal ? ready : { enabled: false } });
    const rid = (await c.query(`SELECT nextval('refunds_id_seq') n`)).rows[0].n;
    await c.query(`INSERT INTO refunds(id,code,payment_id,register_id,amount,reason,restock,user_id,corrective_invoice_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [rid, `RIM-${ymd()}-${pad(rid)}`, pid, reg.id, amount, b.reason, b.restock, req.user.id, corrId]);
    if (b.restock && o.status === 'paid') {
      const { rows: [already] } = await c.query(`SELECT 1 FROM inventory_movements WHERE ref_type='order' AND ref_id=$1 AND type='refund' LIMIT 1`, [o.id]);
      if (!already) {
        const { rows: sales } = await c.query(`SELECT item_id, sum(quantity) q FROM inventory_movements WHERE ref_type='order' AND ref_id=$1 AND type='sale' GROUP BY item_id`, [o.id]);
        for (const s of sales) {
          const { rows: [it] } = await c.query('UPDATE inventory_items SET quantity=quantity+$1 WHERE id=$2 RETURNING quantity', [-s.q, s.item_id]);
          await c.query(`INSERT INTO inventory_movements(item_id,type,quantity,qty_after,ref_type,ref_id,reason,user_id) VALUES ($1,'refund',$2,$3,'order',$4,$5,$6)`,
            [s.item_id, -s.q, it.quantity, o.id, b.reason, req.user.id]);
        }
      }
    }
    await audit(c, req, 'payment.refund', { entity: 'payment', entityId: pid, oldValue: { amount: p.amount, refundable }, newValue: { refunded: amount, restock: b.restock, order: o.code }, reason: b.reason });
    return orderDetail(c, o.id);
  });
  if (corrId && ready.enabled) await fiscal.sendInvoice(corrId);
  out.corrective_invoice_id = corrId;
  out.invoices = (await q(`SELECT id, inv_num, kind, fiscal, status, fic, iic, total, created_at FROM fiscal_invoices WHERE order_id=$1 ORDER BY id`, [out.id])).rows;
  emit('payments', {}, 'reports.view'); emit('register', {}, 'register.view');
  res.json(out);
}));

router.get('/payment-methods', wrap(async (req, res) => {
  res.json((await q('SELECT id, code, name, is_cash, active, sort FROM payment_methods ORDER BY sort, id')).rows);
}));

module.exports = { router, orderDetail };
