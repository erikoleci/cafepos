'use strict';
const express = require('express');
const { z } = require('zod');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const { q } = require('../db');
const { wrap, bad, forbidden, money, bizDateExpr, bizToday, settings } = require('../core');
const { can, has } = require('./auth');
const { registerSummary, pendingHandover } = require('./register');

const router = express.Router();
const dateRe = /^\d{4}-\d{2}-\d{2}$/;

function addDays(d, n) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
async function resolveRange(query) {
  if (query.month && /^\d{4}-\d{2}$/.test(query.month)) {
    const [y, m] = query.month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${query.month}-01`, to: `${query.month}-${String(last).padStart(2, '0')}`, label: query.month };
  }
  if (query.date && dateRe.test(query.date)) return { from: query.date, to: query.date, label: query.date };
  const f = z.object({ range: z.enum(['today', 'yesterday', 'week', 'month', 'year', 'custom']).default('today'),
    from: z.string().regex(dateRe).optional(), to: z.string().regex(dateRe).optional() }).parse(query);
  const t = await bizToday();
  const dow = (new Date(t + 'T12:00:00Z').getUTCDay() + 6) % 7; // e hëna = 0
  switch (f.range) {
    case 'today': return { from: t, to: t, label: 'Sot' };
    case 'yesterday': { const y = addDays(t, -1); return { from: y, to: y, label: 'Dje' }; }
    case 'week': return { from: addDays(t, -dow), to: t, label: 'Këtë javë' };
    case 'month': return { from: t.slice(0, 8) + '01', to: t, label: 'Këtë muaj' };
    case 'year': return { from: t.slice(0, 5) + '01-01', to: t, label: 'Këtë vit' };
    default:
      if (!f.from || !f.to) throw bad('Zgjidhni datat.');
      if (f.from > f.to) throw bad('Data fillestare është pas asaj përfundimtare.');
      return { from: f.from, to: f.to, label: `${f.from} – ${f.to}` };
  }
}

async function summary(from, to) {
  const P = [from, to];
  const dP = await bizDateExpr('p.created_at'), dR = await bizDateExpr('r.created_at'), dO = await bizDateExpr('o.closed_at'),
    dX = await bizDateExpr('x.created_at'), dPu = await bizDateExpr('pu.created_at');
  const s = await settings(); const tz = (s.timezone || 'Europe/Tirane').replace(/'/g, '');
  const inP = `${dP} BETWEEN $1 AND $2`, inR = `${dR} BETWEEN $1 AND $2`;

  const { rows: methods } = await q(`
    SELECT m.id, m.name, m.is_cash,
      COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.method_id=m.id AND ${inP}),0) gross,
      COALESCE((SELECT sum(r.amount) FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE p.method_id=m.id AND ${inR}),0) refunds
      FROM payment_methods m ORDER BY m.sort, m.id`, P);
  methods.forEach(m => { m.net = money(m.gross - m.refunds); });
  const revenue = money(methods.reduce((a, m) => a + m.net, 0));
  const refunds = money(methods.reduce((a, m) => a + m.refunds, 0));

  const { rows: [oc] } = await q(`SELECT count(*)::int n, COALESCE(sum(total),0) total, COALESCE(sum(tax_amount),0) tax FROM orders o WHERE o.status='paid' AND ${dO} BETWEEN $1 AND $2`, P);
  const { rows: [vo] } = await q(`SELECT count(*)::int n, COALESCE(sum(total),0) total FROM orders o WHERE o.status='void' AND ${dO} BETWEEN $1 AND $2`, P);
  const { rows: [vi] } = await q(`SELECT count(*)::int n, COALESCE(sum(oi.quantity*oi.unit_price),0) amount FROM order_items oi JOIN orders o ON o.id=oi.order_id
      WHERE oi.status='void' AND oi.sent_at IS NOT NULL AND ${await bizDateExpr('oi.created_at')} BETWEEN $1 AND $2`, P);

  const { rows: products } = await q(`
    SELECT oi.product_id, oi.name, c.name category, sum(oi.quantity)::int qty, sum(oi.quantity*oi.unit_price) amount
      FROM order_items oi JOIN orders o ON o.id=oi.order_id JOIN products p ON p.id=oi.product_id JOIN categories c ON c.id=p.category_id
     WHERE o.status='paid' AND oi.status<>'void' AND ${dO} BETWEEN $1 AND $2
     GROUP BY oi.product_id, oi.name, c.name ORDER BY amount DESC, qty DESC`, P);

  const { rows: waiters } = await q(`
    SELECT u.id, coalesce(e.full_name,u.username) name,
      COALESCE(sum(p.amount),0) - COALESCE((SELECT sum(r.amount) FROM refunds r JOIN payments p2 ON p2.id=r.payment_id JOIN orders o2 ON o2.id=p2.order_id WHERE o2.waiter_id=u.id AND ${inR}),0) revenue,
      (SELECT count(*)::int FROM orders o3 WHERE o3.waiter_id=u.id AND o3.status='paid' AND ${await bizDateExpr('o3.closed_at')} BETWEEN $1 AND $2) orders,
      (SELECT count(*)::int FROM order_items oi JOIN orders o4 ON o4.id=oi.order_id WHERE o4.waiter_id=u.id AND oi.status='void' AND oi.sent_at IS NOT NULL AND ${await bizDateExpr('oi.created_at')} BETWEEN $1 AND $2) voids
      FROM users u LEFT JOIN employees e ON e.user_id=u.id
      LEFT JOIN orders o ON o.waiter_id=u.id LEFT JOIN payments p ON p.order_id=o.id AND ${inP}
     WHERE u.business_id=app_bid() GROUP BY u.id, e.full_name, u.username HAVING COALESCE(sum(p.amount),0) > 0 OR EXISTS (SELECT 1 FROM orders o5 WHERE o5.waiter_id=u.id AND ${await bizDateExpr('o5.opened_at')} BETWEEN $1 AND $2)
     ORDER BY revenue DESC`, P);
  waiters.forEach(w => { w.revenue = money(w.revenue); w.avg = w.orders ? money(w.revenue / w.orders) : 0; });

  const { rows: cashiers } = await q(`SELECT coalesce(e.full_name,u.username) name, count(*)::int payments, sum(p.amount) amount
      FROM payments p JOIN users u ON u.id=p.cashier_id LEFT JOIN employees e ON e.user_id=u.id WHERE ${inP} GROUP BY 1 ORDER BY amount DESC`, P);

  const { rows: sectors } = await q(`SELECT o.sector_name sector, sum(p.amount) gross, count(DISTINCT o.id)::int orders
      FROM payments p JOIN orders o ON o.id=p.order_id WHERE ${inP} GROUP BY o.sector_name ORDER BY gross DESC`, P);
  const { rows: secRef } = await q(`SELECT o.sector_name sector, sum(r.amount) s FROM refunds r JOIN payments p ON p.id=r.payment_id JOIN orders o ON o.id=p.order_id WHERE ${inR} GROUP BY 1`, P);
  sectors.forEach(x => { x.revenue = money(x.gross - (secRef.find(r => r.sector === x.sector)?.s || 0)); });

  const { rows: hoursRaw } = await q(`SELECT extract(hour FROM p.created_at AT TIME ZONE '${tz}')::int h, sum(p.amount) amount, count(*)::int n
      FROM payments p WHERE ${inP} GROUP BY 1 ORDER BY 1`, P);
  const hours = Array.from({ length: 24 }, (_, h) => { const r = hoursRaw.find(x => x.h === h); return { hour: h, amount: r ? money(r.amount) : 0, payments: r ? r.n : 0 }; });

  const { rows: expensesByCat } = await q(`SELECT x.category, sum(x.amount) amount, count(*)::int n FROM expenses x WHERE ${dX} BETWEEN $1 AND $2 GROUP BY 1 ORDER BY amount DESC`, P);
  const expenses = money(expensesByCat.reduce((a, x) => a + x.amount, 0));
  const { rows: [pu] } = await q(`SELECT COALESCE(sum(total),0) s FROM purchases pu WHERE ${dPu} BETWEEN $1 AND $2`, P);
  const { rows: [cogs] } = await q(`SELECT COALESCE(sum(-m.quantity*i.cost_price),0) s FROM inventory_movements m JOIN inventory_items i ON i.id=m.item_id
      WHERE m.type IN ('sale','refund') AND ${await bizDateExpr('m.created_at')} BETWEEN $1 AND $2`, P);
  const { rows: [inv] } = await q(`SELECT COALESCE(sum(quantity*cost_price),0) value, count(*) FILTER (WHERE quantity<=min_qty)::int low FROM inventory_items WHERE active`);
  const { rows: shortages } = await q(`SELECT i.name, i.quantity, i.min_qty, u.name unit FROM inventory_items i JOIN units u ON u.code=i.unit WHERE i.active AND i.quantity<=i.min_qty ORDER BY (i.quantity - i.min_qty)`);

  return {
    from, to,
    kpi: {
      revenue, refunds,
      cash: money(methods.filter(m => m.is_cash).reduce((a, m) => a + m.net, 0)),
      card: money(methods.filter(m => !m.is_cash).reduce((a, m) => a + m.net, 0)),
      orders: oc.n, avg_order: oc.n ? money(oc.total / oc.n) : 0, tax: money(oc.tax),
      expenses, purchases: money(pu.s), cogs: money(cogs.s),
      net: money(revenue - expenses - cogs.s),
      inventory_value: money(inv.value), low_stock: inv.low,
      void_orders: vo.n, void_orders_amount: money(vo.total), void_items: vi.n, void_items_amount: money(vi.amount),
    },
    methods, products, waiters, cashiers, sectors, hours, expenses_by_category: expensesByCat, shortages,
  };
}

router.get('/reports/summary', can('reports.view'), wrap(async (req, res) => {
  const r = await resolveRange(req.query);
  res.json({ ...(await summary(r.from, r.to)), label: r.label });
}));

router.get('/reports/transactions', can('reports.view'), wrap(async (req, res) => {
  const r = await resolveRange(req.query);
  res.json(await transactions(r.from, r.to));
}));
async function transactions(from, to) {
  const dP = await bizDateExpr('p.created_at');
  const { rows } = await q(`
    SELECT p.id, p.code, p.created_at, o.code order_code, o.table_label, o.sector_name, m.name method, p.amount, p.tendered, p.change_given,
      COALESCE((SELECT sum(amount) FROM refunds r WHERE r.payment_id=p.id),0) refunded,
      coalesce(ew.full_name,uw.username) waiter, coalesce(ec.full_name,uc.username) cashier, o.waiter_id, p.cashier_id, o.status order_status,
      (SELECT string_agg(oi.quantity || '× ' || oi.name || ' @' || oi.unit_price, '; ' ORDER BY oi.id) FROM order_items oi WHERE oi.order_id=o.id AND oi.status<>'void') items
      FROM payments p JOIN orders o ON o.id=p.order_id JOIN payment_methods m ON m.id=p.method_id
      JOIN users uw ON uw.id=o.waiter_id LEFT JOIN employees ew ON ew.user_id=uw.id
      JOIN users uc ON uc.id=p.cashier_id LEFT JOIN employees ec ON ec.user_id=uc.id
     WHERE ${dP} BETWEEN $1 AND $2 ORDER BY p.id`, [from, to]);
  return rows;
}

// Turni / shitjet e veta (kamarieri)
router.get('/reports/me', can('reports.own', 'reports.view'), wrap(async (req, res) => {
  const { rows: [sh] } = await q('SELECT * FROM shifts WHERE user_id=$1 ORDER BY (ended_at IS NULL) DESC, id DESC LIMIT 1', [req.user.id]);
  const since = sh ? sh.started_at : new Date();
  const { rows: [w] } = await q(`SELECT count(DISTINCT o.id)::int orders, COALESCE(sum(p.amount),0) amount FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.waiter_id=$1 AND p.created_at >= $2`, [req.user.id, since]);
  const { rows: [cs] } = await q(`SELECT count(*)::int n, COALESCE(sum(p.amount) FILTER (WHERE m.is_cash),0) cash, COALESCE(sum(p.amount) FILTER (WHERE NOT m.is_cash),0) card
      FROM payments p JOIN payment_methods m ON m.id=p.method_id WHERE p.cashier_id=$1 AND p.created_at >= $2`, [req.user.id, since]);
  const { rows: open } = await q(`SELECT o.id, o.code, o.table_label, o.total, o.status, o.opened_at, (SELECT string_agg(oi.quantity || '× ' || oi.name, ', ' ORDER BY oi.id) FROM order_items oi WHERE oi.order_id=o.id AND oi.status<>'void') items FROM orders o WHERE o.waiter_id=$1 AND status IN ('open','awaiting_payment') ORDER BY opened_at`, [req.user.id]);
  const { rows: recent } = await q(`SELECT o.code, o.table_label, o.total, o.closed_at, (SELECT string_agg(oi.quantity || '× ' || oi.name, ', ' ORDER BY oi.id) FROM order_items oi WHERE oi.order_id=o.id AND oi.status<>'void') items FROM orders o WHERE o.waiter_id=$1 AND o.status='paid' AND o.closed_at >= $2 ORDER BY o.closed_at DESC LIMIT 50`, [req.user.id, since]);
  const ho = await pendingHandover({ query: q }, req.user.id);
  const handover = ho ? { expected_cash: ho.expected_cash, payments_count: ho.payments_count, card_total: ho.card_total, last_handover_at: ho.last_handover_at } : null;
  res.json({ handover, shift: sh || null, as_waiter: { orders: w.orders, amount: money(w.amount) }, as_cashier: { payments: cs.n, cash: money(cs.cash), card: money(cs.card) }, open_orders: open, recent });
}));

router.get('/reports/shifts', can('reports.view', 'employees.manage'), wrap(async (req, res) => {
  const r = await resolveRange(req.query);
  const d = await bizDateExpr('s.started_at');
  const { rows } = await q(`SELECT s.*, coalesce(e.full_name,u.username) name, r.name role,
      round(extract(epoch FROM (COALESCE(s.ended_at, now()) - s.started_at))/3600.0, 2)::float hours,
      (SELECT count(*)::int FROM orders o WHERE o.waiter_id=s.user_id AND o.opened_at BETWEEN s.started_at AND COALESCE(s.ended_at,now())) orders,
      (SELECT COALESCE(sum(p.amount),0) FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.waiter_id=s.user_id AND p.created_at BETWEEN s.started_at AND COALESCE(s.ended_at,now())) sales
      FROM shifts s JOIN users u ON u.id=s.user_id JOIN roles r ON r.id=u.role_id LEFT JOIN employees e ON e.user_id=u.id
     WHERE ${d} BETWEEN $1 AND $2 ORDER BY s.started_at DESC`, [r.from, r.to]);
  res.json(rows);
}));

// ---------- Mbyllja ditore ----------
async function dailyClosing(date) {
  const sum = await summary(date, date);
  const dO = await bizDateExpr('r.opened_at');
  const { rows: regs } = await q(`SELECT r.id FROM cash_registers r WHERE ${dO} = $1 ORDER BY r.id`, [date]);
  const registers = [];
  for (const r of regs) registers.push(await registerSummary({ query: q }, r.id));
  const tx = await transactions(date, date);
  const { rows: [open] } = await q(`SELECT count(*)::int n, COALESCE(sum(total),0) total FROM orders WHERE status IN ('open','awaiting_payment')`);
  const dX = await bizDateExpr('x.created_at');
  const { rows: expenses } = await q(`SELECT x.created_at, x.category, x.description, x.amount, m.name method FROM expenses x JOIN payment_methods m ON m.id=x.method_id WHERE ${dX}=$1 ORDER BY x.id`, [date]);
  return { date, summary: sum, registers, transactions: tx, expenses, open_orders: open,
    cash_difference: money(registers.reduce((a, r) => a + (r.register.difference || 0), 0)) };
}
router.get('/reports/daily-closing', can('reports.view'), wrap(async (req, res) => {
  const date = req.query.date && dateRe.test(req.query.date) ? req.query.date : await bizToday();
  const data = await dailyClosing(date);
  if (req.query.format === 'pdf') return closingPdf(res, data);
  res.json(data);
}));

// ---------- Eksportet ----------
router.get('/reports/export', can('reports.view'), wrap(async (req, res) => {
  const format = z.enum(['xlsx', 'csv', 'pdf']).parse(req.query.format);
  const r = await resolveRange(req.query);
  const sum = await summary(r.from, r.to);
  const tx = await transactions(r.from, r.to);
  const s = await settings();
  const fname = `raport-${r.from}_${r.to}`;
  if (format === 'csv') {
    const cols = ['code', 'created_at', 'order_code', 'table_label', 'sector_name', 'waiter', 'cashier', 'method', 'amount', 'refunded', 'items'];
    const head = ['Transaksioni', 'Data', 'Porosia', 'Tavolina', 'Sektori', 'Kamarieri', 'Arkëtari', 'Metoda', 'Shuma', 'Rimbursuar', 'Artikujt'];
    const esc = v => { const x = v instanceof Date ? v.toISOString() : String(v ?? ''); return /[",;\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}.csv"`);
    return res.send('﻿' + [head.join(','), ...tx.map(t => cols.map(c => esc(t[c])).join(','))].join('\r\n'));
  }
  if (format === 'xlsx') {
    const wb = new ExcelJS.Workbook(); wb.creator = s.business?.name || 'POS';
    const sheet = (name, columns, rows) => {
      const ws = wb.addWorksheet(name); ws.columns = columns; ws.addRows(rows);
      ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }];
      columns.forEach((c, i) => { if (c.money) ws.getColumn(i + 1).numFmt = '#,##0.00'; });
    };
    const k = sum.kpi;
    sheet('Përmbledhje', [{ header: 'Treguesi', key: 'k', width: 34 }, { header: 'Vlera', key: 'v', width: 18, money: true }], [
      { k: 'Periudha', v: `${r.from} – ${r.to}` }, { k: 'Xhiroja neto', v: k.revenue }, { k: 'Cash', v: k.cash }, { k: 'Kartë / të tjera', v: k.card },
      { k: 'Rimbursime', v: k.refunds }, { k: 'Porosi të paguara', v: k.orders }, { k: 'Mesatarja për porosi', v: k.avg_order }, { k: `${s.tax?.label || 'Tatimi'} i përfshirë`, v: k.tax },
      { k: 'Shpenzime', v: k.expenses }, { k: 'Kosto e mallit të shitur', v: k.cogs }, { k: 'Rezultati operativ neto', v: k.net }, { k: 'Blerje nga furnitorët', v: k.purchases },
      { k: 'Vlera e inventarit (tani)', v: k.inventory_value }, { k: 'Artikuj nën minimum', v: k.low_stock },
      { k: 'Porosi të anuluara', v: k.void_orders }, { k: 'Artikuj të anuluar pas dërgimit', v: k.void_items }]);
    sheet('Transaksionet', [{ header: 'Transaksioni', key: 'code', width: 22 }, { header: 'Data', key: 'created_at', width: 20 }, { header: 'Porosia', key: 'order_code', width: 20 },
      { header: 'Tavolina', key: 'table_label', width: 12 }, { header: 'Kamarieri', key: 'waiter', width: 18 }, { header: 'Arkëtari', key: 'cashier', width: 18 },
      { header: 'Metoda', key: 'method', width: 10 }, { header: 'Shuma', key: 'amount', width: 12, money: true }, { header: 'Rimbursuar', key: 'refunded', width: 12, money: true },
      { header: 'Artikujt', key: 'items', width: 60 }], tx);
    sheet('Produktet', [{ header: 'Produkti', key: 'name', width: 24 }, { header: 'Kategoria', key: 'category', width: 20 }, { header: 'Sasia', key: 'qty', width: 10 }, { header: 'Shuma', key: 'amount', width: 14, money: true }], sum.products);
    sheet('Kamarierët', [{ header: 'Kamarieri', key: 'name', width: 24 }, { header: 'Porosi', key: 'orders', width: 10 }, { header: 'Xhiro', key: 'revenue', width: 14, money: true },
      { header: 'Mesatarja', key: 'avg', width: 14, money: true }, { header: 'Anulime', key: 'voids', width: 10 }], sum.waiters);
    sheet('Sektorët', [{ header: 'Sektori', key: 'sector', width: 20 }, { header: 'Porosi', key: 'orders', width: 10 }, { header: 'Xhiro', key: 'revenue', width: 14, money: true }], sum.sectors);
    sheet('Sipas orës', [{ header: 'Ora', key: 'hour', width: 8 }, { header: 'Pagesa', key: 'payments', width: 10 }, { header: 'Shuma', key: 'amount', width: 14, money: true }], sum.hours);
    sheet('Shpenzimet', [{ header: 'Kategoria', key: 'category', width: 20 }, { header: 'Numri', key: 'n', width: 10 }, { header: 'Shuma', key: 'amount', width: 14, money: true }], sum.expenses_by_category);
    sheet('Mungesat', [{ header: 'Artikulli', key: 'name', width: 24 }, { header: 'Gjendja', key: 'quantity', width: 12 }, { header: 'Minimumi', key: 'min_qty', width: 12 }, { header: 'Njësia', key: 'unit', width: 10 }], sum.shortages);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}.xlsx"`);
    await wb.xlsx.write(res); return res.end();
  }
  return summaryPdf(res, { ...sum, label: r.label }, fname);
}));

// ---------- PDF ----------
const L = (n, s) => `${Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).replace(/\./g, ' ')} ${s?.currency?.symbol || 'L'}`;
function pdfStart(res, fname) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: fname } });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}.pdf"`);
  doc.pipe(res); return doc;
}
function pdfTable(doc, headers, rows, widths) {
  const x0 = doc.page.margins.left;
  const line = (cells, bold) => {
    if (doc.y > doc.page.height - 70) doc.addPage();
    const y = doc.y; let x = x0;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
    cells.forEach((c, i) => { doc.text(String(c ?? ''), x, y, { width: widths[i] - 6, align: i > 0 && typeof rows[0]?.[i] === 'number' ? 'right' : 'left', lineBreak: false, ellipsis: true }); x += widths[i]; });
    doc.y = y + 15; doc.moveTo(x0, doc.y - 3).lineTo(x0 + widths.reduce((a, b) => a + b, 0), doc.y - 3).strokeColor('#dddddd').lineWidth(0.5).stroke();
  };
  line(headers, true); rows.forEach(r => line(r)); doc.moveDown(0.8); doc.x = x0;
}
function pdfHeading(doc, t) { if (doc.y > doc.page.height - 120) doc.addPage(); doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text(t, doc.page.margins.left); doc.moveDown(0.3); }
async function summaryPdf(res, sum, fname) {
  const s = await settings(); const doc = pdfStart(res, fname); const k = sum.kpi;
  doc.font('Helvetica-Bold').fontSize(18).text(s.business?.name || 'Raport');
  doc.font('Helvetica').fontSize(10).fillColor('#555').text(`Raport financiar · ${sum.label || ''} (${sum.from} – ${sum.to}) · gjeneruar ${new Date().toLocaleString('sq-AL', { timeZone: s.timezone })}`);
  doc.moveDown(); doc.fillColor('#111');
  pdfTable(doc, ['Treguesi', 'Vlera'], [['Xhiroja neto', L(k.revenue, s)], ['Cash', L(k.cash, s)], ['Kartë / të tjera', L(k.card, s)], ['Rimbursime', L(k.refunds, s)],
    ['Porosi të paguara', String(k.orders)], ['Mesatarja për porosi', L(k.avg_order, s)], [`${s.tax?.label || 'Tatimi'} i përfshirë`, L(k.tax, s)], ['Shpenzime', L(k.expenses, s)],
    ['Kosto e mallit të shitur', L(k.cogs, s)], ['Rezultati operativ neto', L(k.net, s)], ['Vlera e inventarit', L(k.inventory_value, s)], ['Artikuj nën minimum', String(k.low_stock)]], [300, 200]);
  pdfHeading(doc, 'Sipas kamarierit');
  pdfTable(doc, ['Kamarieri', 'Porosi', 'Xhiro', 'Mesatarja'], sum.waiters.map(w => [w.name, String(w.orders), L(w.revenue, s), L(w.avg, s)]), [200, 80, 120, 115]);
  pdfHeading(doc, 'Sipas sektorit');
  pdfTable(doc, ['Sektori', 'Porosi', 'Xhiro'], sum.sectors.map(x => [x.sector, String(x.orders), L(x.revenue, s)]), [200, 80, 120]);
  pdfHeading(doc, 'Produktet më të shitura');
  pdfTable(doc, ['Produkti', 'Kategoria', 'Sasia', 'Shuma'], sum.products.slice(0, 30).map(p => [p.name, p.category, String(p.qty), L(p.amount, s)]), [170, 150, 70, 120]);
  if (sum.shortages.length) { pdfHeading(doc, 'Mungesa në stok'); pdfTable(doc, ['Artikulli', 'Gjendja', 'Minimumi'], sum.shortages.map(x => [x.name, `${x.quantity} ${x.unit}`, `${x.min_qty} ${x.unit}`]), [220, 140, 140]); }
  doc.end();
}
async function closingPdf(res, d) {
  const s = await settings(); const doc = pdfStart(res, `mbyllja-ditore-${d.date}`); const k = d.summary.kpi;
  doc.font('Helvetica-Bold').fontSize(18).text(`Mbyllja ditore · ${d.date}`);
  doc.font('Helvetica').fontSize(10).fillColor('#555').text(`${s.business?.name || ''} · gjeneruar ${new Date().toLocaleString('sq-AL', { timeZone: s.timezone })}`);
  doc.moveDown(); doc.fillColor('#111');
  pdfTable(doc, ['Treguesi', 'Vlera'], [['Xhiroja neto', L(k.revenue, s)], ...d.summary.methods.map(m => [`  ${m.name}`, L(m.net, s)]), ['Rimbursime', L(k.refunds, s)],
    ['Porosi', String(k.orders)], ['Shpenzime', L(k.expenses, s)], ['Rezultati operativ neto', L(k.net, s)], ['Diferenca e arkës', L(d.cash_difference, s)],
    ['Tavolina ende të hapura', `${d.open_orders.n} (${L(d.open_orders.total, s)})`], ['Porosi të anuluara', `${k.void_orders} (${L(k.void_orders_amount, s)})`]], [300, 200]);
  for (const r of d.registers) {
    const t = r.totals, g = r.register;
    pdfHeading(doc, `Arka #${g.id} · hapur ${new Date(g.opened_at).toLocaleTimeString('sq-AL', { timeZone: s.timezone })} nga ${g.opened_by_name}${g.closed_at ? ` · mbyllur nga ${g.closed_by_name}` : ' · ENDE E HAPUR'}`);
    pdfTable(doc, ['', 'Shuma'], [['Cash fillestar', L(t.opening, s)], ['Shitje cash', L(t.cash_sales, s)], ['Rimbursime cash', L(-t.cash_refunds, s)], ['Futje', L(t.deposits, s)],
      ['Nxjerrje', L(-t.withdrawals, s)], ['Shpenzime cash', L(-t.cash_expenses, s)], ['Blerje nga arka', L(-t.purchases_cash, s)], ['Cash i pritshëm', L(t.expected_cash, s)],
      ['Cash i numëruar', g.counted_cash != null ? L(g.counted_cash, s) : '—'], ['Diferenca', g.difference != null ? L(g.difference, s) : '—']], [300, 200]);
  }
  pdfHeading(doc, 'Sipas kamarierit');
  pdfTable(doc, ['Kamarieri', 'Porosi', 'Xhiro'], d.summary.waiters.map(w => [w.name, String(w.orders), L(w.revenue, s)]), [220, 80, 140]);
  if (d.expenses.length) { pdfHeading(doc, 'Shpenzimet'); pdfTable(doc, ['Kategoria', 'Përshkrimi', 'Metoda', 'Shuma'], d.expenses.map(x => [x.category, x.description || '', x.method, L(x.amount, s)]), [110, 200, 80, 110]); }
  pdfHeading(doc, 'Transaksionet');
  pdfTable(doc, ['Ora', 'Kodi', 'Tavolina', 'Kamarieri', 'Metoda', 'Shuma'], d.transactions.map(t => [new Date(t.created_at).toLocaleTimeString('sq-AL', { timeZone: s.timezone, hour: '2-digit', minute: '2-digit' }), t.code, t.table_label, t.waiter, t.method, L(t.amount - t.refunded, s)]), [45, 130, 75, 110, 60, 95]);
  doc.end();
}

// ---------- Stafi: xhiro dhe aktiviteti i çdo kamarieri ----------
async function staffRows(from, to, onlyId) {
  const dP = await bizDateExpr('p.created_at'), dR = await bizDateExpr('r.created_at'), dO = await bizDateExpr('o.closed_at'),
    dF = await bizDateExpr('fi.created_at'), dS = await bizDateExpr('s.started_at'), dA = await bizDateExpr('a.created_at');
  const { rows } = await q(`
    SELECT u.id, u.username, coalesce(e.full_name,u.username) name, ro.name role, u.active, (u.pin_hash IS NOT NULL) has_pin,
      coalesce((SELECT sum(p.amount) FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.waiter_id=u.id AND ${dP} BETWEEN $1 AND $2),0)
        - coalesce((SELECT sum(r.amount) FROM refunds r JOIN payments p ON p.id=r.payment_id JOIN orders o ON o.id=p.order_id WHERE o.waiter_id=u.id AND ${dR} BETWEEN $1 AND $2),0) revenue,
      coalesce((SELECT sum(p.amount) FROM payments p JOIN payment_methods m ON m.id=p.method_id WHERE p.cashier_id=u.id AND m.is_cash AND ${dP} BETWEEN $1 AND $2),0) cash_collected,
      coalesce((SELECT sum(p.amount) FROM payments p JOIN payment_methods m ON m.id=p.method_id WHERE p.cashier_id=u.id AND NOT m.is_cash AND ${dP} BETWEEN $1 AND $2),0) card_collected,
      (SELECT count(*)::int FROM orders o WHERE o.waiter_id=u.id AND o.status='paid' AND ${dO} BETWEEN $1 AND $2) orders,
      (SELECT coalesce(sum(oi.quantity),0)::int FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.waiter_id=u.id AND o.status='paid' AND oi.status<>'void' AND ${dO} BETWEEN $1 AND $2) items,
      (SELECT count(*)::int FROM fiscal_invoices fi JOIN orders o ON o.id=fi.order_id WHERE o.waiter_id=u.id AND fi.kind='sale' AND ${dF} BETWEEN $1 AND $2) invoices,
      (SELECT count(*)::int FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.waiter_id=u.id AND oi.status='void' AND oi.sent_at IS NOT NULL AND ${await bizDateExpr('oi.created_at')} BETWEEN $1 AND $2) voids,
      (SELECT count(*)::int FROM orders o WHERE o.waiter_id=u.id AND o.status IN ('open','awaiting_payment')) open_now,
      (SELECT coalesce(sum(o.total),0) FROM orders o WHERE o.waiter_id=u.id AND o.status IN ('open','awaiting_payment')) open_total,
      (SELECT round(coalesce(sum(extract(epoch FROM (coalesce(s.ended_at, now()) - s.started_at))),0)/3600.0, 1)::float FROM shifts s WHERE s.user_id=u.id AND ${dS} BETWEEN $1 AND $2) hours,
      (SELECT s.started_at FROM shifts s WHERE s.user_id=u.id AND s.ended_at IS NULL) on_shift_since,
      (SELECT max(a.created_at) FROM audit_logs a WHERE a.user_id=u.id AND ${dA} BETWEEN $1 AND $2) last_activity
    FROM users u JOIN roles ro ON ro.id=u.role_id LEFT JOIN employees e ON e.user_id=u.id
    WHERE u.business_id=app_bid() ${onlyId ? 'AND u.id=$3' : ''} ORDER BY revenue DESC, name`, onlyId ? [from, to, onlyId] : [from, to]);
  for (const r of rows) {
    r.revenue = money(r.revenue); r.cash_collected = money(r.cash_collected); r.card_collected = money(r.card_collected); r.open_total = money(r.open_total);
    r.avg = r.orders ? money(r.revenue / r.orders) : 0;
  }
  return rows;
}

router.get('/reports/staff', can('reports.view'), wrap(async (req, res) => {
  const r = await resolveRange(req.query);
  const rows = await staffRows(r.from, r.to);
  res.json({ from: r.from, to: r.to, label: r.label, staff: rows, total: money(rows.reduce((a, x) => a + x.revenue, 0)) });
}));

router.get('/reports/staff/:id', can('reports.view'), wrap(async (req, res) => {
  const uid = z.coerce.number().int().positive().parse(req.params.id);
  const r = await resolveRange(req.query);
  const [st] = await staffRows(r.from, r.to, uid);
  if (!st) throw bad('Punonjësi nuk u gjet në këtë lokal.');
  const dP = await bizDateExpr('p.created_at'), dO = await bizDateExpr('o.closed_at'), dF = await bizDateExpr('fi.created_at'), dA = await bizDateExpr('a.created_at'), dR = await bizDateExpr('rf.created_at');
  const { rows: days } = await q(`SELECT to_char(d, 'YYYY-MM-DD') AS day,
      coalesce((SELECT sum(p.amount) FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.waiter_id=$3 AND ${dP} = d::date),0)
      - coalesce((SELECT sum(rf.amount) FROM refunds rf JOIN payments p ON p.id=rf.payment_id JOIN orders o ON o.id=p.order_id WHERE o.waiter_id=$3 AND ${dR} = d::date),0) revenue,
      (SELECT count(*)::int FROM orders o WHERE o.waiter_id=$3 AND o.status='paid' AND ${dO} = d::date) orders
    FROM generate_series($1::date, $2::date, interval '1 day') d ORDER BY d`, [r.from, r.to, uid]);
  days.forEach(d => { d.revenue = money(d.revenue); });
  const { rows: invoices } = await q(`SELECT fi.id, fi.inv_num, fi.kind, fi.status, fi.total, fi.fic, fi.created_at, o.table_label, o.code order_code
      FROM fiscal_invoices fi JOIN orders o ON o.id=fi.order_id WHERE o.waiter_id=$3 AND ${dF} BETWEEN $1 AND $2 ORDER BY fi.id DESC LIMIT 500`, [r.from, r.to, uid]);
  const { rows: orders } = await q(`SELECT o.id, o.code, o.table_label, o.status, o.total, o.opened_at, o.closed_at,
      (SELECT string_agg(oi.quantity || '× ' || oi.name, ', ' ORDER BY oi.id) FROM order_items oi WHERE oi.order_id=o.id AND oi.status<>'void') items,
      (SELECT coalesce(json_agg(json_build_object('id', p.id, 'left', p.amount - coalesce((SELECT sum(rr.amount) FROM refunds rr WHERE rr.payment_id=p.id),0))), '[]') FROM payments p WHERE p.order_id=o.id) payments
      FROM orders o WHERE o.waiter_id=$3 AND (${dO} BETWEEN $1 AND $2 OR (o.status IN ('open','awaiting_payment'))) ORDER BY o.id DESC LIMIT 500`, [r.from, r.to, uid]);
  const { rows: activity } = await q(`SELECT a.id, a.action, a.entity, a.entity_id, a.new_value, a.old_value, a.reason, a.created_at
      FROM audit_logs a WHERE a.user_id=$3 AND ${dA} BETWEEN $1 AND $2 ORDER BY a.id DESC LIMIT 300`, [r.from, r.to, uid]);
  res.json({ from: r.from, to: r.to, label: r.label, staff: st, days, invoices, orders, activity });
}));

module.exports = { router, summary, dailyClosing };
