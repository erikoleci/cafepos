'use strict';
const express = require('express');
const { z } = require('zod');
const { q, tx } = require('../db');
const { wrap, bad, notFound, conflict, audit, emit } = require('../core');
const { can } = require('./auth');

const router = express.Router();
const id = z.coerce.number().int().positive();
const name = z.string().trim().min(1, 'Emri është i detyrueshëm.').max(80);
const image = z.string().max(400000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Foto e pavlefshme.').nullable();

// ---------- Kategoritë ----------
router.get('/categories', can('products.view', 'products.manage'), wrap(async (req, res) => {
  res.json((await q('SELECT c.*, (SELECT count(*)::int FROM products p WHERE p.category_id=c.id AND p.active AND NOT p.deleted) products FROM categories c ORDER BY sort, id')).rows);
}));
router.post('/categories', can('products.manage'), wrap(async (req, res) => {
  const b = z.object({ name, sort: z.number().int().default(0) }).parse(req.body);
  const { rows: [c] } = await q('INSERT INTO categories(name,sort) VALUES ($1,$2) RETURNING *', [b.name, b.sort]).catch(dupe);
  await audit(null, req, 'category.create', { entity: 'category', entityId: c.id, newValue: c });
  emit('menu'); res.status(201).json(c);
}));
router.patch('/categories/:id', can('products.manage'), wrap(async (req, res) => {
  const cid = id.parse(req.params.id);
  const b = z.object({ name: name.optional(), sort: z.number().int().optional(), active: z.boolean().optional() }).parse(req.body);
  const { rows: [old] } = await q('SELECT * FROM categories WHERE id=$1', [cid]);
  if (!old) throw notFound();
  const n = { ...old, ...b };
  const { rows: [c] } = await q('UPDATE categories SET name=$1, sort=$2, active=$3 WHERE id=$4 RETURNING *', [n.name, n.sort, n.active, cid]).catch(dupe);
  await audit(null, req, 'category.update', { entity: 'category', entityId: cid, oldValue: old, newValue: c });
  emit('menu'); res.json(c);
}));

// ---------- Produktet ----------
router.get('/products', can('products.view', 'products.manage'), wrap(async (req, res) => {
  const { search, all } = req.query;
  const p = [], w = [];
  w.push('NOT p.deleted');
  if (!all) w.push('p.active');
  if (search) { p.push(`%${String(search).toLowerCase()}%`); w.push(`lower(p.name) LIKE $${p.length}`); }
  const { rows } = await q(`
    SELECT p.id, p.category_id, p.name, p.price, p.active, p.available, p.track_stock, p.sort, p.created_at, p.deleted, c.name category,
      -- fotot nuk dërgohen me listën (kursen trafikun e databazës); ngarkohen një herë dhe ruhen në shfletues
      CASE WHEN p.image IS NOT NULL THEN '/api/products/' || p.id || '/image?v=' || left(md5(p.image), 12) END AS image,
      COALESCE((SELECT json_agg(json_build_object('item_id',r.item_id,'name',i.name,'unit',i.unit,'quantity',r.quantity,'stock',i.quantity))
                  FROM product_recipes r JOIN inventory_items i ON i.id=r.item_id WHERE r.product_id=p.id),'[]') recipe
      FROM products p JOIN categories c ON c.id=p.category_id
     ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.sort, c.id, p.sort, p.name`, p);
  res.json(rows);
}));

router.get('/products/:id/image', wrap(async (req, res) => {
  const { rows: [p] } = await q('SELECT image FROM products WHERE id=$1', [id.parse(req.params.id)]);
  const m = p && p.image && p.image.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
  if (!m) throw notFound();
  res.setHeader('Content-Type', m[1]);
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.send(Buffer.from(m[2], 'base64'));
}));

const productBody = z.object({
  name, category_id: id, price: z.number().nonnegative().max(1e7),
  image: image.optional(), active: z.boolean().optional(), available: z.boolean().optional(),
  track_stock: z.boolean().optional(), sort: z.number().int().optional(),
  recipe: z.array(z.object({ item_id: id, quantity: z.number().positive() })).optional(),
  create_stock_item: z.object({ unit: z.string() }).optional(), // krijon artikull inventari 1:1 me të njëjtin emër
});

async function saveRecipe(c, pid, b) {
  let recipe = b.recipe;
  if (b.create_stock_item) {
    const { rows: [u] } = await c.query('SELECT code FROM units WHERE code=$1', [b.create_stock_item.unit]);
    if (!u) throw bad('Njësi e panjohur.');
    const { rows: [it] } = await c.query(`INSERT INTO inventory_items(name,unit) VALUES ($1,$2) ON CONFLICT (business_id, name) WHERE NOT deleted DO UPDATE SET name=EXCLUDED.name RETURNING id`, [b.name, u.code]);
    recipe = [{ item_id: it.id, quantity: 1 }];
  }
  if (recipe) {
    await c.query('DELETE FROM product_recipes WHERE product_id=$1', [pid]);
    const seen = new Set();
    for (const r of recipe) {
      if (seen.has(r.item_id)) throw bad('Përbërës i përsëritur në recetë.');
      seen.add(r.item_id);
      await c.query('INSERT INTO product_recipes VALUES ($1,$2,$3)', [pid, r.item_id, r.quantity]);
    }
  }
}

router.post('/products', can('products.manage'), wrap(async (req, res) => {
  const b = productBody.parse(req.body);
  const out = await tx(async c => {
    const { rows: [p] } = await c.query(`INSERT INTO products(category_id,name,price,image,active,available,track_stock,sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [b.category_id, b.name, b.price, b.image || null, b.active ?? true, b.available ?? true, b.track_stock ?? false, b.sort ?? 0]).catch(dupe);
    await saveRecipe(c, p.id, b);
    const { image: _i, ...log } = p;
    await audit(c, req, 'product.create', { entity: 'product', entityId: p.id, newValue: { ...log, recipe: b.recipe } });
    return p;
  });
  emit('menu'); res.status(201).json(out);
}));

router.patch('/products/:id', can('products.manage'), wrap(async (req, res) => {
  const pid = id.parse(req.params.id);
  const b = productBody.partial().parse(req.body);
  const out = await tx(async c => {
    const { rows: [old] } = await c.query('SELECT * FROM products WHERE id=$1 FOR UPDATE', [pid]);
    if (!old) throw notFound('Produkti nuk u gjet.');
    const n = { ...old, ...b };
    const { rows: [p] } = await c.query(`UPDATE products SET category_id=$1,name=$2,price=$3,image=$4,active=$5,available=$6,track_stock=$7,sort=$8 WHERE id=$9 RETURNING *`,
      [n.category_id, n.name, n.price, n.image, n.active, n.available, n.track_stock, n.sort, pid]).catch(dupe);
    await saveRecipe(c, pid, { ...b, name: n.name });
    const strip = ({ image: _i, ...x }) => x;
    if (Number(old.price) !== Number(p.price))
      await audit(c, req, 'product.price_change', { entity: 'product', entityId: pid, oldValue: { name: old.name, price: old.price }, newValue: { name: p.name, price: p.price } });
    await audit(c, req, 'product.update', { entity: 'product', entityId: pid, oldValue: strip(old), newValue: { ...strip(p), recipe: b.recipe } });
    return p;
  });
  emit('menu'); res.json(out);
}));

// Heqja e produktit: fshihet përgjithmonë nëse s'është shitur kurrë; përndryshe arkivohet (historia mbetet)
router.delete('/products/:id', can('products.manage'), wrap(async (req, res) => {
  const pid = id.parse(req.params.id);
  const out = await tx(async c => {
    const { rows: [p] } = await c.query('SELECT * FROM products WHERE id=$1 AND NOT deleted FOR UPDATE', [pid]);
    if (!p) throw notFound('Produkti nuk u gjet.');
    const { rows: [open] } = await c.query(`SELECT 1 FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.product_id=$1 AND o.status IN ('open','awaiting_payment') AND oi.status<>'void' LIMIT 1`, [pid]);
    if (open) throw conflict(`"${p.name}" është në një tavolinë të hapur. Hiqeni pasi të paguhet.`);
    const { rows: [used] } = await c.query('SELECT 1 FROM order_items WHERE product_id=$1 LIMIT 1', [pid]);
    if (used) await c.query('UPDATE products SET deleted=true, active=false WHERE id=$1', [pid]);
    else { await c.query('DELETE FROM product_recipes WHERE product_id=$1', [pid]); await c.query('DELETE FROM products WHERE id=$1', [pid]); }
    const { image: _i, ...log } = p;
    await audit(c, req, 'product.delete', { entity: 'product', entityId: pid, oldValue: log, newValue: { archived: !!used } });
    return { ok: true, archived: !!used };
  });
  emit('menu'); res.json(out);
}));
router.delete('/categories/:id', can('products.manage'), wrap(async (req, res) => {
  const cid = id.parse(req.params.id);
  const { rows: [n] } = await q('SELECT count(*)::int n FROM products WHERE category_id=$1 AND NOT deleted', [cid]);
  if (n.n) throw conflict('Kategoria ka produkte. Hiqni ose zhvendosni fillimisht produktet.');
  const { rows: [any] } = await q('SELECT 1 FROM products WHERE category_id=$1 LIMIT 1', [cid]);
  if (any) await q('UPDATE categories SET active=false WHERE id=$1', [cid]); else await q('DELETE FROM categories WHERE id=$1', [cid]);
  await audit(null, req, 'category.delete', { entity: 'category', entityId: cid });
  emit('menu'); res.json({ ok: true });
}));

// ---------- Njësitë ----------
router.get('/units', wrap(async (req, res) => res.json((await q('SELECT * FROM units ORDER BY name')).rows)));
router.post('/units', can('inventory.manage'), wrap(async (req, res) => {
  const b = z.object({ code: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{1,12}$/, 'Kodi: vetëm shkronja latine/numra.'), name }).parse(req.body);
  await q('INSERT INTO units VALUES ($1,$2)', [b.code, b.name]).catch(dupe);
  await audit(null, req, 'unit.create', { entity: 'unit', entityId: b.code, newValue: b });
  res.status(201).json(b);
}));

// ---------- Sektorët & tavolinat (menaxhim) ----------
router.get('/sectors', can('tables.view'), wrap(async (req, res) => {
  const { rows: sectors } = await q('SELECT * FROM sectors ORDER BY sort, id');
  const { rows: tables } = await q('SELECT * FROM tables ORDER BY sector_id, number');
  res.json({ sectors, tables });
}));
router.post('/sectors', can('tables.manage'), wrap(async (req, res) => {
  const b = z.object({ name, code: z.string().trim().toUpperCase().min(1).max(3), sort: z.number().int().default(0) }).parse(req.body);
  const { rows: [s] } = await q('INSERT INTO sectors(name,code,sort) VALUES ($1,$2,$3) RETURNING *', [b.name, b.code, b.sort]).catch(dupe);
  await audit(null, req, 'sector.create', { entity: 'sector', entityId: s.id, newValue: s });
  emit('tables'); res.status(201).json(s);
}));
router.patch('/sectors/:id', can('tables.manage'), wrap(async (req, res) => {
  const sid = id.parse(req.params.id);
  const b = z.object({ name: name.optional(), sort: z.number().int().optional(), active: z.boolean().optional() }).parse(req.body);
  const { rows: [old] } = await q('SELECT * FROM sectors WHERE id=$1', [sid]);
  if (!old) throw notFound();
  const n = { ...old, ...b };
  const { rows: [s] } = await q('UPDATE sectors SET name=$1, sort=$2, active=$3 WHERE id=$4 RETURNING *', [n.name, n.sort, n.active, sid]).catch(dupe);
  await audit(null, req, 'sector.update', { entity: 'sector', entityId: sid, oldValue: old, newValue: s });
  emit('tables'); res.json(s);
}));
router.post('/tables', can('tables.manage'), wrap(async (req, res) => {
  const b = z.object({ sector_id: id, number: z.number().int().positive().optional(), count: z.number().int().min(1).max(50).default(1), capacity: z.number().int().positive().max(50).default(4) }).parse(req.body);
  const out = await tx(async c => {
    const created = [];
    let { rows: [{ mx }] } = await c.query('SELECT COALESCE(max(number),0) mx FROM tables WHERE sector_id=$1', [b.sector_id]);
    for (let i = 0; i < b.count; i++) {
      const num = b.number && b.count === 1 ? b.number : ++mx;
      const { rows: [t] } = await c.query('INSERT INTO tables(sector_id,number,capacity) VALUES ($1,$2,$3) RETURNING *', [b.sector_id, num, b.capacity]).catch(dupe);
      created.push(t);
    }
    await audit(c, req, 'table.create', { entity: 'table', newValue: created.map(t => ({ id: t.id, sector_id: t.sector_id, number: t.number })) });
    return created;
  });
  emit('tables'); res.status(201).json(out);
}));
router.patch('/tables/:id', can('tables.manage'), wrap(async (req, res) => {
  const tid = id.parse(req.params.id);
  const b = z.object({ sector_id: id.optional(), number: z.number().int().positive().optional(), capacity: z.number().int().positive().max(50).optional(),
    pos_x: z.number().int().nullable().optional(), pos_y: z.number().int().nullable().optional(), active: z.boolean().optional() }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [old] } = await c.query('SELECT * FROM tables WHERE id=$1 FOR UPDATE', [tid]);
    if (!old) throw notFound();
    if (b.active === false || (b.sector_id && b.sector_id !== old.sector_id)) {
      const { rows: [busy] } = await c.query(`SELECT 1 FROM orders WHERE table_id=$1 AND status IN ('open','awaiting_payment')`, [tid]);
      if (busy) throw conflict('Tavolina ka porosi të hapur. Mbylleni ose kalojeni fillimisht.');
    }
    const n = { ...old, ...b };
    const { rows: [t] } = await c.query('UPDATE tables SET sector_id=$1, number=$2, capacity=$3, pos_x=$4, pos_y=$5, active=$6 WHERE id=$7 RETURNING *',
      [n.sector_id, n.number, n.capacity, n.pos_x, n.pos_y, n.active, tid]).catch(dupe);
    await audit(c, req, 'table.update', { entity: 'table', entityId: tid, oldValue: old, newValue: t });
    return t;
  });
  emit('tables'); res.json(out);
}));
router.delete('/tables/:id', can('tables.manage'), wrap(async (req, res) => {
  const tid = id.parse(req.params.id);
  const { rows: [used] } = await q('SELECT 1 FROM orders WHERE table_id=$1 LIMIT 1', [tid]);
  if (used) {
    const { rows: [busy] } = await q(`SELECT 1 FROM orders WHERE table_id=$1 AND status IN ('open','awaiting_payment')`, [tid]);
    if (busy) throw conflict('Tavolina ka porosi të hapur.');
    await q('UPDATE tables SET active=false WHERE id=$1', [tid]);
    await audit(null, req, 'table.deactivate', { entity: 'table', entityId: tid, reason: 'Ka histori porosish; u çaktivizua' });
    emit('tables'); return res.json({ ok: true, deactivated: true });
  }
  const { rows: [t] } = await q('DELETE FROM tables WHERE id=$1 RETURNING *', [tid]);
  if (!t) throw notFound();
  await audit(null, req, 'table.delete', { entity: 'table', entityId: tid, oldValue: t });
  emit('tables'); res.json({ ok: true });
}));

function dupe(e) {
  if (e.code === '23505') throw conflict('Ekziston tashmë një regjistër me këtë emër/numër.');
  if (e.code === '23503') throw bad('Referencë e pavlefshme.');
  throw e;
}

module.exports = { router, dupe };
