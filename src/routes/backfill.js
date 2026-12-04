'use strict';
// Shitjet e kaluara: pronari hedh çfarë ka shitur çdo kamarier në ditët para se lokali të niste me POS-in.
// Regjistrohen me datën e tyre të vërtetë (dalin në raportet ditore/mujore dhe te kamarieri),
// por pa tavolinë, pa arkë dhe pa faturë fiskale; nuk hyjnë në dorëzimin e parave të sotëm.
const express = require('express');
const { z } = require('zod');
const { q, tx } = require('../db');
const { wrap, bad, notFound, conflict, money, audit, emit, settings, bizToday } = require('../core');
const { can } = require('./auth');

const router = express.Router();
const id = z.coerce.number().int().positive();
const pad = (n, l = 6) => String(n).padStart(l, '0');
const MAX_DAYS_BACK = 366;

const bodySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data e pavlefshme.'),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Ora e pavlefshme.').default('20:00'),
  waiter_id: id,
  method_id: id,
  items: z.array(z.object({
    product_id: id,
    quantity: z.number().int().positive().max(10000),
    unit_price: z.number().nonnegative().max(1e7).optional(),
  })).min(1, 'Shtoni të paktën një produkt.').max(300),
  deduct_stock: z.boolean().default(false),
  notes: z.string().trim().max(300).optional(),
  idempotency_key: z.string().min(8).max(100),
});

// Ora në zonën e lokalit; nëse ora është para fillimit të ditës së punës (p.sh. 02:00), i përket ditës së zgjedhur → data+1
async function timestampFor(c, date, time) {
  const s = await settings();
  const tz = s.timezone || 'Europe/Tirane';
  const startH = Number(s.hours?.day_start_hour || 0) | 0;
  const nextDay = Number(time.slice(0, 2)) < startH;
  const { rows: [r] } = await c.query(
    `SELECT ((($1::date + $3::int)::text || ' ' || $2)::timestamp AT TIME ZONE $4) ts`,
    [date, time, nextDay ? 1 : 0, tz]);
  return r.ts;
}

router.post('/backfill', can('sales.backfill'), wrap(async (req, res) => {
  const b = bodySchema.parse(req.body);
  const today = await bizToday();
  if (b.date > today) throw bad('Data nuk mund të jetë në të ardhmen.');
  if ((Date.parse(today) - Date.parse(b.date)) / 86400000 > MAX_DAYS_BACK) throw bad('Lejohen vetëm datat e vitit të fundit.');

  const out = await tx(async c => {
    const dup = await c.query('SELECT order_id FROM payments WHERE idempotency_key=$1', [b.idempotency_key]);
    if (dup.rows[0]) return { order_id: dup.rows[0].order_id, duplicate: true };

    const { rows: [w] } = await c.query(`SELECT u.id, coalesce(e.full_name,u.username) name FROM users u LEFT JOIN employees e ON e.user_id=u.id
      WHERE u.id=$1 AND u.business_id = app_bid()`, [b.waiter_id]);
    if (!w) throw notFound('Kamarieri nuk u gjet.');
    const { rows: [m] } = await c.query('SELECT * FROM payment_methods WHERE id=$1', [b.method_id]);
    if (!m) throw notFound('Metoda e pagesës nuk u gjet.');

    const ts = await timestampFor(c, b.date, b.time);
    const oid = (await c.query(`SELECT nextval('orders_id_seq') n`)).rows[0].n;
    const day = b.date.replace(/-/g, '');
    await c.query(`INSERT INTO orders(id,code,table_id,table_label,sector_name,waiter_id,status,notes,opened_at,closed_at,closed_by,backfill)
      VALUES ($1,$2,NULL,'Shitje e kaluar','—',$3,'paid',$4,$5,$5,$6,true)`,
      [oid, `H-${day}-${pad(oid)}`, w.id, b.notes || null, ts, req.user.id]);

    const lines = [];
    for (const it of b.items) {
      const { rows: [p] } = await c.query('SELECT id, name, price FROM products WHERE id=$1 AND NOT deleted', [it.product_id]);
      if (!p) throw bad('Një nga produktet nuk ekziston më.');
      const price = it.unit_price != null ? money(it.unit_price) : money(p.price);
      await c.query(`INSERT INTO order_items(order_id,product_id,name,unit_price,quantity,paid_qty,status,added_by,created_at,sent_at)
        VALUES ($1,$2,$3,$4,$5,$5,'sent',$6,$7,$7)`, [oid, p.id, p.name, price, it.quantity, w.id, ts]);
      lines.push({ name: p.name, qty: it.quantity, price });
    }
    // totali dhe TVSH-ja si te porositë e zakonshme
    const s = await settings();
    const sub = money(lines.reduce((a, l) => a + l.qty * l.price, 0)), rate = s.tax?.enabled ? Number(s.tax.rate) || 0 : 0;
    const tax = s.tax?.included ? money(sub * rate / (100 + rate)) : money(sub * rate / 100);
    const total = s.tax?.included ? sub : money(sub + tax);
    if (total <= 0) throw bad('Totali duhet të jetë më i madh se 0.');
    await c.query('UPDATE orders SET total=$1, tax_amount=$2 WHERE id=$3', [total, tax, oid]);

    const pid = (await c.query(`SELECT nextval('payments_id_seq') n`)).rows[0].n;
    await c.query(`INSERT INTO payments(id,code,order_id,register_id,method_id,amount,tendered,change_given,cashier_id,idempotency_key,created_at,backfill)
      VALUES ($1,$2,$3,NULL,$4,$5,NULL,0,$6,$7,$8,true)`, [pid, `TRX-H-${day}-${pad(pid)}`, oid, m.id, total, w.id, b.idempotency_key, ts]);

    if (b.deduct_stock) {
      const { rows } = await c.query(`SELECT pr.item_id, sum(oi.quantity * pr.quantity) qty FROM order_items oi
          JOIN products p ON p.id=oi.product_id AND p.track_stock JOIN product_recipes pr ON pr.product_id=oi.product_id
         WHERE oi.order_id=$1 GROUP BY pr.item_id`, [oid]);
      for (const r of rows) {
        const { rows: [ii] } = await c.query('UPDATE inventory_items SET quantity=quantity-$1 WHERE id=$2 RETURNING quantity', [r.qty, r.item_id]);
        await c.query(`INSERT INTO inventory_movements(item_id,type,quantity,qty_after,ref_type,ref_id,reason,user_id,created_at)
          VALUES ($1,'sale',$2,$3,'order',$4,'Shitje e kaluar',$5,$6)`, [r.item_id, -r.qty, ii.quantity, oid, req.user.id, ts]);
      }
    }
    await audit(c, req, 'sales.backfill', { entity: 'order', entityId: oid,
      newValue: { date: b.date, time: b.time, waiter: w.name, method: m.name, total, items: lines.length, deduct_stock: b.deduct_stock } });
    return { order_id: oid, total };
  });
  emit('payments', {}, 'reports.view');
  res.status(out.duplicate ? 200 : 201).json(out);
}));

router.get('/backfill', can('sales.backfill'), wrap(async (req, res) => {
  const f = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
  const s = await settings();
  const tz = s.timezone || 'Europe/Tirane', h = Number(s.hours?.day_start_hour || 0) | 0;
  const day = `((o.closed_at AT TIME ZONE '${tz.replace(/'/g, '')}') - interval '${h} hours')::date`;
  const p = []; let w = '';
  if (f.from) { p.push(f.from); w += ` AND ${day} >= $${p.length}`; }
  if (f.to) { p.push(f.to); w += ` AND ${day} <= $${p.length}`; }
  const { rows } = await q(`SELECT o.id, o.code, o.status, o.total, o.notes, o.closed_at, to_char(${day},'YYYY-MM-DD') AS day,
      coalesce(e.full_name,u.username) waiter, m.name method, pm.id payment_id,
      COALESCE((SELECT sum(r.amount) FROM refunds r WHERE r.payment_id=pm.id),0) refunded,
      (SELECT json_agg(json_build_object('name',oi.name,'qty',oi.quantity,'price',oi.unit_price) ORDER BY oi.id) FROM order_items oi WHERE oi.order_id=o.id) items
    FROM orders o JOIN users u ON u.id=o.waiter_id LEFT JOIN employees e ON e.user_id=u.id
    JOIN payments pm ON pm.order_id=o.id JOIN payment_methods m ON m.id=pm.method_id
    WHERE o.backfill ${w} ORDER BY o.closed_at DESC, o.id DESC LIMIT 1000`, p);
  res.json(rows);
}));

// Anulim i një hyrjeje të gabuar: rimbursim me të njëjtën datë (që raporti i asaj dite të korrigjohet) + kthim i stokut nëse u zbrit
router.post('/backfill/:id/cancel', can('sales.backfill'), wrap(async (req, res) => {
  const oid = id.parse(req.params.id);
  const { reason } = z.object({ reason: z.string().trim().min(3, 'Shkruani arsyen.').max(200) }).parse(req.body);
  await tx(async c => {
    const { rows: [o] } = await c.query('SELECT * FROM orders WHERE id=$1 AND backfill FOR UPDATE', [oid]);
    if (!o) throw notFound('Hyrja nuk u gjet.');
    if (o.status === 'void') throw conflict('Kjo hyrje është anuluar tashmë.');
    const { rows: [p] } = await c.query('SELECT * FROM payments WHERE order_id=$1', [oid]);
    const rid = (await c.query(`SELECT nextval('refunds_id_seq') n`)).rows[0].n;
    await c.query(`INSERT INTO refunds(id,code,payment_id,register_id,amount,reason,restock,user_id,created_at,backfill)
      VALUES ($1,$2,$3,NULL,$4,$5,false,$6,$7,true)`, [rid, `RIM-H-${pad(rid)}`, p.id, p.amount, reason, req.user.id, p.created_at]);
    const { rows: sales } = await c.query(`SELECT item_id, sum(quantity) qty FROM inventory_movements WHERE ref_type='order' AND ref_id=$1 AND type='sale' GROUP BY item_id`, [oid]);
    for (const s of sales) {
      const { rows: [ii] } = await c.query('UPDATE inventory_items SET quantity=quantity+$1 WHERE id=$2 RETURNING quantity', [-s.qty, s.item_id]);
      await c.query(`INSERT INTO inventory_movements(item_id,type,quantity,qty_after,ref_type,ref_id,reason,user_id,created_at)
        VALUES ($1,'refund',$2,$3,'order',$4,$5,$6,$7)`, [s.item_id, -s.qty, ii.quantity, oid, reason, req.user.id, p.created_at]);
    }
    await c.query(`UPDATE orders SET status='void', void_reason=$1 WHERE id=$2`, [reason, oid]);
    await audit(c, req, 'sales.backfill_cancel', { entity: 'order', entityId: oid, oldValue: { total: o.total, code: o.code }, reason });
  });
  emit('payments', {}, 'reports.view');
  res.json({ ok: true });
}));

module.exports = { router };
