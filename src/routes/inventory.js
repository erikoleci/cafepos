'use strict';
const express = require('express');
const { z } = require('zod');
const { q, tx } = require('../db');
const { wrap, bad, forbidden, notFound, conflict, money, audit, emit } = require('../core');
const { can, has } = require('./auth');
const { dupe } = require('./catalog');

const router = express.Router();
const id = z.coerce.number().int().positive();
const qty = z.number().positive().max(1e7);

/** Lëvizje inventari atomike: përditëson sasinë dhe shkruan në librin e stokut. */
async function move(c, req, itemId, type, delta, { unitCost = null, refType = null, refId = null, reason = null } = {}) {
  const { rows: [it] } = await c.query('UPDATE inventory_items SET quantity=quantity+$1 WHERE id=$2 RETURNING *', [delta, itemId]);
  if (!it) throw notFound('Artikulli i inventarit nuk u gjet.');
  await c.query(`INSERT INTO inventory_movements(item_id,type,quantity,qty_after,unit_cost,ref_type,ref_id,reason,user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [itemId, type, delta, it.quantity, unitCost, refType, refId, reason, req.user.id]);
  if (it.quantity <= it.min_qty) emit('stock_alert', { low: [{ item: it.name, quantity: it.quantity }] }, 'inventory.manage');
  return it;
}

// ---------- Artikujt e inventarit ----------
router.get('/inventory', can('inventory.view', 'inventory.manage'), wrap(async (req, res) => {
  const { rows } = await q(`
    SELECT i.*, u.name unit_name, round(i.quantity*i.cost_price,2) value, (i.quantity<=i.min_qty) low,
      COALESCE((SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM product_recipes r JOIN products p ON p.id=r.product_id WHERE r.item_id=i.id),'') used_in
      FROM inventory_items i JOIN units u ON u.code=i.unit WHERE NOT i.deleted ORDER BY i.active DESC, low DESC, i.name`);
  const value = money(rows.filter(r => r.active).reduce((a, r) => a + r.value, 0));
  res.json({ items: rows, value, low: rows.filter(r => r.active && r.low).length });
}));

router.post('/inventory', can('inventory.manage'), wrap(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1).max(80), unit: z.string(), min_qty: z.number().nonnegative().default(0),
    cost_price: z.number().nonnegative().default(0), opening_qty: z.number().nonnegative().default(0) }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [it] } = await c.query('INSERT INTO inventory_items(name,unit,min_qty,cost_price) VALUES ($1,$2,$3,$4) RETURNING *', [b.name, b.unit, b.min_qty, b.cost_price]).catch(dupe);
    if (b.opening_qty > 0) await move(c, req, it.id, 'opening', b.opening_qty, { unitCost: b.cost_price, reason: 'Gjendja fillestare' });
    await audit(c, req, 'inventory.item_create', { entity: 'inventory_item', entityId: it.id, newValue: b });
    return it;
  });
  emit('inventory'); res.status(201).json(out);
}));

router.patch('/inventory/:id', can('inventory.manage'), wrap(async (req, res) => {
  const iid = id.parse(req.params.id);
  const b = z.object({ name: z.string().trim().min(1).max(80).optional(), unit: z.string().optional(), min_qty: z.number().nonnegative().optional(),
    cost_price: z.number().nonnegative().optional(), active: z.boolean().optional() }).parse(req.body);
  const { rows: [old] } = await q('SELECT * FROM inventory_items WHERE id=$1', [iid]);
  if (!old) throw notFound();
  const n = { ...old, ...b };
  const { rows: [it] } = await q('UPDATE inventory_items SET name=$1, unit=$2, min_qty=$3, cost_price=$4, active=$5 WHERE id=$6 RETURNING *',
    [n.name, n.unit, n.min_qty, n.cost_price, n.active, iid]).catch(dupe);
  await audit(null, req, 'inventory.item_update', { entity: 'inventory_item', entityId: iid, oldValue: old, newValue: it });
  emit('inventory'); res.json(it);
}));

router.delete('/inventory/:id', can('inventory.manage'), wrap(async (req, res) => {
  const iid = id.parse(req.params.id);
  const out = await tx(async c => {
    const { rows: [it] } = await c.query('SELECT * FROM inventory_items WHERE id=$1 AND NOT deleted FOR UPDATE', [iid]);
    if (!it) throw notFound('Artikulli nuk u gjet.');
    const { rows: prods } = await c.query('SELECT p.name FROM product_recipes r JOIN products p ON p.id=r.product_id WHERE r.item_id=$1 AND NOT p.deleted', [iid]);
    if (prods.length) throw conflict(`Përdoret në recetën e: ${prods.map(p => p.name).join(', ')}. Hiqeni fillimisht nga produktet (ose hiqni produktet).`);
    const { rows: [used] } = await c.query(`SELECT EXISTS(SELECT 1 FROM inventory_movements WHERE item_id=$1) OR EXISTS(SELECT 1 FROM purchase_items WHERE item_id=$1)
        OR EXISTS(SELECT 1 FROM stock_requests WHERE item_id=$1) OR EXISTS(SELECT 1 FROM product_recipes WHERE item_id=$1) x`, [iid]);
    if (used.x) await c.query('UPDATE inventory_items SET deleted=true, active=false WHERE id=$1', [iid]);
    else await c.query('DELETE FROM inventory_items WHERE id=$1', [iid]);
    await audit(c, req, 'inventory.item_delete', { entity: 'inventory_item', entityId: iid, oldValue: it, newValue: { archived: used.x } });
    return { ok: true, archived: used.x };
  });
  emit('inventory'); res.json(out);
}));

// Hyrje / dalje / korrigjim / dëmtuar / skaduar
router.post('/inventory/:id/movements', can('inventory.manage'), wrap(async (req, res) => {
  const iid = id.parse(req.params.id);
  const b = z.object({ type: z.enum(['entry', 'deduction', 'adjustment', 'damaged', 'expired']), quantity: z.number().nonnegative().max(1e7),
    unit_cost: z.number().nonnegative().optional(), reason: z.string().trim().max(200).optional() }).parse(req.body);
  if (b.type !== 'entry' && (!b.reason || b.reason.length < 3)) throw bad('Shkruani arsyen e lëvizjes.');
  const out = await tx(async c => {
    const { rows: [it] } = await c.query('SELECT * FROM inventory_items WHERE id=$1 FOR UPDATE', [iid]);
    if (!it) throw notFound();
    let delta;
    if (b.type === 'adjustment') delta = money(b.quantity - it.quantity) || 0; // numërim: sasia reale
    else if (b.quantity <= 0) throw bad('Sasia duhet të jetë pozitive.');
    else delta = b.type === 'entry' ? b.quantity : -b.quantity;
    if (b.type === 'adjustment' && Math.abs(delta) < 1e-9) return { item: it, unchanged: true };
    if (b.type === 'entry' && b.unit_cost != null && b.quantity > 0) {
      const base = Math.max(0, it.quantity);
      const avg = base + b.quantity > 0 ? (base * it.cost_price + b.quantity * b.unit_cost) / (base + b.quantity) : b.unit_cost;
      await c.query('UPDATE inventory_items SET cost_price=$1 WHERE id=$2', [money(avg), iid]);
    }
    const n = await move(c, req, iid, b.type, delta, { unitCost: b.unit_cost ?? null, reason: b.reason });
    await audit(c, req, `inventory.${b.type}`, { entity: 'inventory_item', entityId: iid, oldValue: { name: it.name, quantity: it.quantity }, newValue: { quantity: n.quantity, delta }, reason: b.reason });
    return { item: n, delta };
  });
  emit('inventory'); res.json(out);
}));

router.get('/inventory/movements', can('inventory.view', 'inventory.manage'), wrap(async (req, res) => {
  const f = z.object({ item_id: id.optional(), type: z.string().optional(), from: z.string().optional(), to: z.string().optional(), limit: z.coerce.number().int().max(1000).default(200) }).parse(req.query);
  const p = [], w = [];
  if (f.item_id) { p.push(f.item_id); w.push(`m.item_id=$${p.length}`); }
  if (f.type) { p.push(f.type); w.push(`m.type=$${p.length}`); }
  if (f.from) { p.push(f.from); w.push(`m.created_at >= $${p.length}::date`); }
  if (f.to) { p.push(f.to); w.push(`m.created_at < $${p.length}::date + 1`); }
  p.push(f.limit);
  const { rows } = await q(`SELECT m.*, i.name item, i.unit, coalesce(e.full_name,u.username) user_name, o.code order_code, o.table_label
      FROM inventory_movements m JOIN inventory_items i ON i.id=m.item_id JOIN users u ON u.id=m.user_id LEFT JOIN employees e ON e.user_id=u.id
      LEFT JOIN orders o ON m.ref_type='order' AND o.id=m.ref_id
     ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY m.id DESC LIMIT $${p.length}`, p);
  res.json(rows);
}));

// ---------- Furnitorët & blerjet ----------
router.get('/suppliers', can('suppliers.manage', 'inventory.manage'), wrap(async (req, res) => res.json((await q('SELECT * FROM suppliers ORDER BY active DESC, name')).rows)));
const supplierBody = z.object({ name: z.string().trim().min(1).max(80), phone: z.string().max(40).optional().nullable(), email: z.string().max(80).optional().nullable(),
  address: z.string().max(160).optional().nullable(), notes: z.string().max(300).optional().nullable(), active: z.boolean().optional() });
router.post('/suppliers', can('suppliers.manage'), wrap(async (req, res) => {
  const b = supplierBody.parse(req.body);
  const { rows: [s] } = await q('INSERT INTO suppliers(name,phone,email,address,notes) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.name, b.phone, b.email, b.address, b.notes]).catch(dupe);
  await audit(null, req, 'supplier.create', { entity: 'supplier', entityId: s.id, newValue: s });
  res.status(201).json(s);
}));
router.patch('/suppliers/:id', can('suppliers.manage'), wrap(async (req, res) => {
  const sid = id.parse(req.params.id);
  const b = supplierBody.partial().parse(req.body);
  const { rows: [old] } = await q('SELECT * FROM suppliers WHERE id=$1', [sid]);
  if (!old) throw notFound();
  const n = { ...old, ...b };
  const { rows: [s] } = await q('UPDATE suppliers SET name=$1,phone=$2,email=$3,address=$4,notes=$5,active=$6 WHERE id=$7 RETURNING *', [n.name, n.phone, n.email, n.address, n.notes, n.active, sid]).catch(dupe);
  await audit(null, req, 'supplier.update', { entity: 'supplier', entityId: sid, oldValue: old, newValue: s });
  res.json(s);
}));

router.get('/purchases', can('suppliers.manage', 'inventory.manage'), wrap(async (req, res) => {
  const { rows } = await q(`SELECT p.*, s.name supplier, coalesce(e.full_name,u.username) user_name,
      (SELECT json_agg(json_build_object('item',i.name,'unit',i.unit,'quantity',pi.quantity,'unit_cost',pi.unit_cost)) FROM purchase_items pi JOIN inventory_items i ON i.id=pi.item_id WHERE pi.purchase_id=p.id) items
      FROM purchases p LEFT JOIN suppliers s ON s.id=p.supplier_id JOIN users u ON u.id=p.user_id LEFT JOIN employees e ON e.user_id=u.id ORDER BY p.id DESC LIMIT 200`);
  res.json(rows);
}));
router.post('/purchases', can('suppliers.manage'), wrap(async (req, res) => {
  const b = z.object({ supplier_id: id.nullable().optional(), invoice_no: z.string().max(40).optional(), notes: z.string().max(300).optional(),
    paid_from_register: z.boolean().default(false), items: z.array(z.object({ item_id: id, quantity: qty, unit_cost: z.number().nonnegative() })).min(1, 'Shtoni të paktën një artikull.') }).parse(req.body);
  const out = await tx(async c => {
    let regId = null;
    if (b.paid_from_register) {
      const { rows: [reg] } = await c.query(`SELECT id FROM cash_registers WHERE status='open' FOR SHARE`);
      if (!reg) throw conflict('Arka nuk është e hapur; nuk mund të paguhet nga arka.');
      regId = reg.id;
    }
    const total = money(b.items.reduce((a, x) => a + x.quantity * x.unit_cost, 0));
    const { rows: [p] } = await c.query(`INSERT INTO purchases(supplier_id,invoice_no,total,paid_from_register,register_id,notes,user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [b.supplier_id || null, b.invoice_no || null, total, b.paid_from_register, regId, b.notes || null, req.user.id]);
    for (const x of b.items) {
      const { rows: [it] } = await c.query('SELECT * FROM inventory_items WHERE id=$1 FOR UPDATE', [x.item_id]);
      if (!it) throw bad('Artikull inventari i pavlefshëm.');
      await c.query('INSERT INTO purchase_items(purchase_id,item_id,quantity,unit_cost) VALUES ($1,$2,$3,$4)', [p.id, x.item_id, x.quantity, x.unit_cost]);
      const base = Math.max(0, it.quantity);
      await c.query('UPDATE inventory_items SET cost_price=$1 WHERE id=$2', [money((base * it.cost_price + x.quantity * x.unit_cost) / (base + x.quantity)), x.item_id]);
      await move(c, req, x.item_id, 'purchase', x.quantity, { unitCost: x.unit_cost, refType: 'purchase', refId: p.id });
    }
    await audit(c, req, 'purchase.create', { entity: 'purchase', entityId: p.id, newValue: { ...b, total } });
    return p;
  });
  emit('inventory'); if (b.paid_from_register) emit('register', {}, 'register.view');
  res.status(201).json(out);
}));

// ---------- "Çfarë duhet të marrim?" ----------
router.get('/requests', can('requests.create', 'requests.manage'), wrap(async (req, res) => {
  const f = z.object({ status: z.string().optional() }).parse(req.query);
  const p = [], w = [];
  if (!has(req, 'requests.manage')) { p.push(req.user.id); w.push(`r.requested_by=$${p.length}`); }
  if (f.status) { p.push(f.status.split(',')); w.push(`r.status = ANY($${p.length})`); }
  const { rows } = await q(`SELECT r.*, coalesce(e.full_name,u.username) requested_by_name, coalesce(e2.full_name,u2.username) handled_by_name, i.name item_name, i.unit item_unit
      FROM stock_requests r JOIN users u ON u.id=r.requested_by LEFT JOIN employees e ON e.user_id=u.id
      LEFT JOIN users u2 ON u2.id=r.handled_by LEFT JOIN employees e2 ON e2.user_id=u2.id
      LEFT JOIN inventory_items i ON i.id=r.item_id
     ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY (r.status='pending') DESC, r.id DESC LIMIT 300`, p);
  res.json(rows);
}));
router.post('/requests', can('requests.create'), wrap(async (req, res) => {
  const b = z.object({ description: z.string().trim().min(2, 'Shkruani çfarë duhet.').max(200), quantity: qty, unit: z.string().max(20).optional(), item_id: id.optional() }).parse(req.body);
  const { rows: [r] } = await q('INSERT INTO stock_requests(requested_by,item_id,description,quantity,unit) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [req.user.id, b.item_id || null, b.description, b.quantity, b.unit || null]).catch(dupe);
  await audit(null, req, 'stock_request.create', { entity: 'stock_request', entityId: r.id, newValue: b });
  emit('requests', { id: r.id, by: req.user.full_name || req.user.username, description: b.description }, 'requests.manage');
  res.status(201).json(r);
}));
// Pronari/menaxheri e fshin fare një kërkesë (stoku nuk preket; veprimi mbetet në audit)
router.delete('/requests/:id', can('requests.manage'), wrap(async (req, res) => {
  const rid = id.parse(req.params.id);
  const { rows: [r] } = await q('DELETE FROM stock_requests WHERE id=$1 RETURNING id, description, quantity, unit, status', [rid]);
  if (!r) throw notFound('Kërkesa nuk u gjet.');
  await audit(null, req, 'stock_request.delete', { entity: 'stock_request', entityId: rid, oldValue: r });
  emit('requests', { id: rid }, 'requests.manage');
  res.json({ ok: true });
}));
router.post('/requests/:id/:action', can('requests.manage'), wrap(async (req, res) => {
  const rid = id.parse(req.params.id), action = z.enum(['approve', 'reject', 'fulfill']).parse(req.params.action);
  const b = z.object({ note: z.string().max(300).optional(), supplied_qty: z.number().positive().optional(), item_id: id.nullable().optional(),
    direction: z.enum(['in', 'out']).default('in'), unit_cost: z.number().nonnegative().optional() }).parse(req.body || {});
  const out = await tx(async c => {
    const { rows: [r] } = await c.query('SELECT * FROM stock_requests WHERE id=$1 FOR UPDATE', [rid]);
    if (!r) throw notFound('Kërkesa nuk u gjet.');
    const allowed = { approve: ['pending'], reject: ['pending', 'approved'], fulfill: ['pending', 'approved'] }[action];
    if (!allowed.includes(r.status)) throw conflict('Kërkesa është trajtuar tashmë.');
    const status = { approve: 'approved', reject: 'rejected', fulfill: 'fulfilled' }[action];
    let moved = null;
    if (action === 'fulfill') {
      const itemId = b.item_id === null ? null : (b.item_id || r.item_id); // null = pa lëvizje inventari
      if (itemId && !has(req, 'inventory.manage')) throw forbidden('Vetëm pronari e ndryshon inventarin. Shënojeni pa artikull inventari ose thirrni pronarin.');
      const sq = b.supplied_qty ?? r.quantity;
      if (itemId) {
        // "in" = malli u ble/hyri në stok; "out" = u nxor nga magazina për banakun
        moved = await move(c, req, itemId, b.direction === 'in' ? 'request_in' : 'request_out', b.direction === 'in' ? sq : -sq,
          { refType: 'stock_request', refId: rid, unitCost: b.unit_cost ?? null, reason: r.description });
      }
      await c.query('UPDATE stock_requests SET supplied_qty=$1, item_id=$2, direction=$3 WHERE id=$4', [sq, itemId || null, itemId ? b.direction : null, rid]);
    }
    const { rows: [n] } = await c.query(`UPDATE stock_requests SET status=$1, manager_note=COALESCE($2,manager_note), handled_by=$3, handled_at=now() WHERE id=$4 RETURNING *`, [status, b.note || null, req.user.id, rid]);
    await audit(c, req, `stock_request.${action}`, { entity: 'stock_request', entityId: rid, oldValue: { status: r.status }, newValue: { status, supplied_qty: n.supplied_qty, item_qty_after: moved?.quantity }, reason: b.note });
    return n;
  });
  emit('requests'); emit('inventory'); res.json(out);
}));

module.exports = { router, move };
