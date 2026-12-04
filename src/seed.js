'use strict';
const bcrypt = require('bcryptjs');
const { tx } = require('./db');

const PERMISSIONS = [
  // grp, code, description
  ['Tavolinat', 'tables.view', 'Shikon tavolinat'],
  ['Tavolinat', 'tables.open', 'Hap tavolina të lira'],
  ['Tavolinat', 'tables.transfer_own', 'Kalon tavolinat e veta në një tavolinë tjetër'],
  ['Tavolinat', 'tables.transfer', 'Kalon çdo tavolinë / ia kalon një kamarieri tjetër'],
  ['Tavolinat', 'tables.reserve', 'Rezervon tavolina'],
  ['Tavolinat', 'tables.manage', 'Krijon/ndryshon sektorë dhe tavolina'],
  ['Porositë', 'orders.edit_own', 'Shton artikuj në porositë e veta'],
  ['Porositë', 'orders.edit_any', 'Ndryshon porositë e çdo kamarieri'],
  ['Porositë', 'orders.view_all', 'Shikon të gjitha porositë'],
  ['Porositë', 'orders.void_item', 'Anulon artikuj të dërguar (me arsye)'],
  ['Porositë', 'orders.void_order', 'Anulon porosi të tëra (me arsye)'],
  ['Pagesat', 'payments.process', 'Arkëton pagesa'],
  ['Pagesat', 'payments.refund', 'Kthen pagesa (rimbursim)'],
  ['Arka', 'register.view', 'Shikon arkën'],
  ['Arka', 'register.operate', 'Hap dhe mbyll arkën'],
  ['Arka', 'register.open', 'Hap arkën në mëngjes (cash fillestar)'],
  ['Arka', 'register.close', 'Mbyll arkën në darkë (kamarieri i fundit)'],
  ['Arka', 'register.cash_moves', 'Regjistron futje/nxjerrje parash'],
  ['Arka', 'expenses.create', 'Regjistron shpenzime'],
  ['Produktet', 'products.view', 'Shikon menunë'],
  ['Produktet', 'products.manage', 'Menaxhon produkte, kategori, çmime, receta'],
  ['Inventari', 'inventory.view', 'Shikon inventarin'],
  ['Inventari', 'inventory.manage', 'Hyrje, dalje, korrigjime inventari; shitje pa stok'],
  ['Inventari', 'requests.create', 'Shënon "Çfarë duhet të marrim?"'],
  ['Inventari', 'requests.manage', 'Aprovon/refuzon kërkesat e mallit'],
  ['Inventari', 'suppliers.manage', 'Menaxhon furnitorë dhe blerje'],
  ['Raportet', 'reports.view', 'Shikon raportet financiare'],
  ['Raportet', 'reports.own', 'Shikon turnin dhe shitjet e veta'],
  ['Raportet', 'sales.backfill', 'Hedh shitjet e kaluara (para fillimit me POS)'],
  ['Stafi', 'employees.manage', 'Menaxhon kamarierët'],
  ['Stafi', 'employees.manage_admins', 'Menaxhon menaxherët dhe administratorët'],
  ['Stafi', 'roles.manage', 'Ndryshon lejet e roleve'],
  ['Sistemi', 'audit.view', 'Shikon regjistrin e auditit'],
  ['Sistemi', 'settings.manage', 'Ndryshon cilësimet e biznesit'],
  ['Sistemi', 'system.manage', 'Kopje rezervë, rikthim, siguria'],
  ['Sistemi', 'fiscal.manage', 'Konfiguron fiskalizimin dhe certifikatën'],
  ['Pagesat', 'fiscal.view', 'Shikon faturat tatimore dhe statusin e tyre'],
  ['Sistemi', 'businesses.manage', 'Krijon dhe menaxhon lokalet dhe pronarët'],
];

// inventari: vetëm pronari shton, heq dhe lëviz stokun; menaxheri dhe kamarierët vetëm e shikojnë
const MANAGER_EXCLUDE = new Set(['sales.backfill', 'employees.manage_admins', 'roles.manage', 'system.manage', 'businesses.manage', 'inventory.manage', 'suppliers.manage']);
const OWNER_EXCLUDE = new Set(['roles.manage', 'system.manage', 'businesses.manage']);
const WAITER_PERMS = ['register.open', 'register.close', 'tables.view', 'tables.open', 'tables.transfer_own', 'orders.edit_own', 'inventory.view',
  'payments.process', 'products.view', 'requests.create', 'reports.own'];

const MENU = [
  ['Kafe & të ngrohta', [['Kafe', 70], ['Makiato', 80], ['Çaj', 70], ['Kapuçino', 150], ['Salep', 150], ['Kakao', 150], ['Çokollatë', 150]]],
  ['Alkool', [['Raki', 100], ['Konjak', 100], ['Fernet', 100], ['Alkol i huaj', 300], ['Chivas', 350]]],
  ['Birra', [['Birra', 170], ['Heineken', 250], ['Corona', 350], ['Paulaner', 350]]],
  ['Pije freskuese', [['Freskuese', 170], ['Red Bull', 300], ['Ujë Vitamina', 120], ['Ujë', 70], ['Glina', 70], ['Glina Limon', 70], ['Biter', 80]]],
];
// Produkte në shishe/kanaçe: zbriten 1:1 nga inventari
const BOTTLED = { 'Birra': 'shishe', 'Heineken': 'shishe', 'Corona': 'shishe', 'Paulaner': 'shishe',
  'Freskuese': 'shishe', 'Red Bull': 'kanace', 'Ujë Vitamina': 'shishe', 'Ujë': 'shishe', 'Glina': 'shishe', 'Glina Limon': 'shishe', 'Biter': 'shishe' };
// Kafja dhe qumështi ndiqen në PAKO me dorë (Hyrje kur blihen, Zbritje kur hapen), jo me gram për filxhan.
const PACK_ITEMS = [['Kafe', 2], ['Qumësht', 2]];
// 1 pako kafe = 100 kafe; 1 pako qumësht = 30 makiato ose 20 kapuçino (njësoj si migrimi 011)
function coffeeRecipe(name) {
  const n = name.toLowerCase().replace(/ç/g, 'c').replace(/ë/g, 'e');
  if (/(kapu|cappu)/.test(n)) return [['Kafe', 0.01], ['Qumësht', 0.05]];
  if (/(makiat|macchiat)/.test(n)) return [['Kafe', 0.01], ['Qumësht', 0.033]];
  if (/^(kafe|espres|ekspres)/.test(n) && !/(turke|frap|ftohte|freddo|ice|late|latte)/.test(n))
    return /qumesht/.test(n) ? [['Kafe', 0.01], ['Qumësht', 0.033]] : [['Kafe', 0.01]];
  return null;
}

const SETTINGS = {
  business: { name: 'Bar Kafe', address: '', nipt: '', phone: '', logo: null, receipt_footer: 'Faleminderit!' },
  currency: { code: 'ALL', symbol: 'L', decimals: 0 },
  tax: { enabled: true, rate: 20, included: true, label: 'TVSH' },
  hours: { open: '07:00', close: '24:00', day_start_hour: 5 },
  timezone: 'Europe/Tirane',
  stock_policy: 'warn',              // allow | warn | block
  reservations_enabled: true,
  waiter_sees_own_sales: true,
  expense_categories: ['Furnizim', 'Qira', 'Drita/Uji', 'Paga', 'Mirëmbajtje', 'Të tjera'],
  fiscal: { enabled: false, environment: 'test',
    endpoint_test: 'https://efiskalizimi-test.tatime.gov.al/FiscalizationService-v3', endpoint_prod: 'https://efiskalizimi.tatime.gov.al/FiscalizationService-v3',
    verify_url_test: 'https://efiskalizimi-app-test.tatime.gov.al/invoice-check/#/verify', verify_url_prod: 'https://efiskalizimi-app.tatime.gov.al/invoice-check/#/verify',
    bu_code: '', tcr_code: '', soft_code: '', maintainer_code: '', town: 'Tiranë', timeout_ms: 6000 },
  receipt: { width: 80, auto_print: true, show_logo: false },
  pin_login: true,
};

/** Rolet, lejet, njësitë dhe superadmini (një herë, globalisht). */
async function seed() {
  await tx(async c => {
    await c.query(`SELECT set_config('app.bid', '*', true)`);
    for (const [grp, code, d] of PERMISSIONS) await c.query('INSERT INTO permissions(code,description,grp) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [code, d, grp]);
    const { rows: [{ n }] } = await c.query('SELECT count(*)::int n FROM roles');
    if (n > 0) return; // tashmë e mbjellë
    const role = async (code, name, rank) => (await c.query('INSERT INTO roles(code,name,rank) VALUES ($1,$2,$3) RETURNING id', [code, name, rank])).rows[0].id;
    const sa = await role('superadmin', 'Superadmin', 100);
    const ow = await role('owner', 'Pronar', 60);
    const mg = await role('manager', 'Menaxher', 50);
    const wt = await role('waiter', 'Kamarier / Arkëtar', 10);
    for (const [, code] of PERMISSIONS) {
      await c.query('INSERT INTO role_permissions VALUES ($1,$2)', [sa, code]);
      if (!OWNER_EXCLUDE.has(code)) await c.query('INSERT INTO role_permissions VALUES ($1,$2)', [ow, code]);
      if (!MANAGER_EXCLUDE.has(code)) await c.query('INSERT INTO role_permissions VALUES ($1,$2)', [mg, code]);
    }
    for (const code of WAITER_PERMS) await c.query('INSERT INTO role_permissions VALUES ($1,$2)', [wt, code]);
    for (const [code, name] of [['cope', 'copë'], ['shishe', 'shishe'], ['kanace', 'kanaçe'], ['kg', 'kg'], ['l', 'litër'], ['pako', 'pako'], ['arke', 'arkë']])
      await c.query('INSERT INTO units VALUES ($1,$2) ON CONFLICT DO NOTHING', [code, name]);

    const pw = process.env.ADMIN_PASSWORD || 'admin1234';
    const uid = (await c.query(`INSERT INTO users(username,password_hash,role_id,must_change_password) VALUES ('admin',$1,$2,true) RETURNING id`,
      [await bcrypt.hash(pw, 10), sa])).rows[0].id;
    await c.query(`INSERT INTO employees(user_id,full_name,position) VALUES ($1,'Administratori','Superadmin')`, [uid]);
    await c.query(`INSERT INTO audit_logs(user_id,username,action,entity,business_id) VALUES ($1,'admin','system.seed','system',NULL)`, [uid]);
    console.log('Sistemi u krijua. Hyrja: admin /', process.env.ADMIN_PASSWORD ? '(ADMIN_PASSWORD)' : 'admin1234', '— ndryshojeni në hyrjen e parë.');
  });
}

/**
 * Krijon të dhënat fillestare të një lokali të ri: cilësimet, menunë me çmimet, inventarin,
 * sektorët Brenda/Jashtë me tavolina dhe mënyrat e pagesës. Thirret brenda transaksionit të krijimit.
 */
async function seedBusiness(c, bid, { name, city, tablesIn = 12, tablesOut = 12, withMenu = true } = {}) {
  await c.query(`SELECT set_config('app.bid', $1, true)`, [String(bid)]);
  const st = { ...SETTINGS, business: { ...SETTINGS.business, name: name || SETTINGS.business.name }, fiscal: { ...SETTINGS.fiscal, town: city || SETTINGS.fiscal.town } };
  for (const [k, v] of Object.entries(st)) await c.query('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT DO NOTHING', [k, JSON.stringify(v)]);
  await c.query(`INSERT INTO payment_methods(code,name,is_cash,sort) VALUES ('cash','Cash',true,1),('card','Kartë',false,2)`);
  const brenda = (await c.query(`INSERT INTO sectors(name,code,sort) VALUES ('Brenda','B',1) RETURNING id`)).rows[0].id;
  const jashte = (await c.query(`INSERT INTO sectors(name,code,sort) VALUES ('Jashtë','J',2) RETURNING id`)).rows[0].id;
  for (let i = 1; i <= tablesIn; i++) await c.query('INSERT INTO tables(sector_id,number,capacity,pos_x,pos_y) VALUES ($1,$2,4,$3,$4)', [brenda, i, (i - 1) % 4, Math.floor((i - 1) / 4)]);
  for (let i = 1; i <= tablesOut; i++) await c.query('INSERT INTO tables(sector_id,number,capacity,pos_x,pos_y) VALUES ($1,$2,4,$3,$4)', [jashte, i, (i - 1) % 4, Math.floor((i - 1) / 4)]);
  if (!withMenu) return;
  const items = {};
  const item = async (iname, unit) => {
    if (!items[iname]) items[iname] = (await c.query('INSERT INTO inventory_items(name,unit,min_qty) VALUES ($1,$2,$3) RETURNING id', [iname, unit, unit === 'kg' || unit === 'l' ? 1 : 12])).rows[0].id;
    return items[iname];
  };
  for (const [iname, min] of PACK_ITEMS)
    items[iname] = (await c.query('INSERT INTO inventory_items(name,unit,min_qty) VALUES ($1,$2,$3) RETURNING id', [iname, 'pako', min])).rows[0].id;
  let catSort = 0;
  for (const [catName, prods] of MENU) {
    const cat = (await c.query('INSERT INTO categories(name,sort) VALUES ($1,$2) RETURNING id', [catName, ++catSort])).rows[0].id;
    let s = 0;
    for (const [pname, price] of prods) {
      const bottled = BOTTLED[pname], coffee = !bottled && coffeeRecipe(pname);
      const pid = (await c.query('INSERT INTO products(category_id,name,price,track_stock,sort) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [cat, pname, price, !!(bottled || coffee), ++s])).rows[0].id;
      if (coffee) for (const [iname, q] of coffee) await c.query('INSERT INTO product_recipes(product_id,item_id,quantity) VALUES ($1,$2,$3)', [pid, items[iname], q]);
      if (bottled) await c.query('INSERT INTO product_recipes(product_id,item_id,quantity) VALUES ($1,$2,1)', [pid, await item(pname, bottled)]);
    }
  }
}

module.exports = { seed, seedBusiness, PERMISSIONS, coffeeRecipe };
