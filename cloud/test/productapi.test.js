'use strict';
// The product API for other selling platforms: the API keys the owner makes in Settings & backup, and the product list a
// platform reads with one (every product with its price, MRP, offer, other prices, stock, kg or piece, GST and photo).
process.env.NODE_ENV = 'test';
process.env.MPC_NO_AUTOSTART = '1';
process.env.SHOP_HOST = 'shop.test';                 // the customers' site answers at shop.test; 127.0.0.1 is the billing site
process.env.IMAGE_DIR = require('path').join(require('os').tmpdir(), `mpc_img_papi_${process.pid}`);
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');
const db = require('../src/db');
const { createApp } = require('../server');
const { nowIST } = require('../src/money');

let base;
let port;
let server;
class Browser {
  constructor() { this.cookie = ''; }
  async call(method, p, body, headers = {}) {
    const raw = Buffer.isBuffer(body);
    const res = await fetch(base + p, { method, headers: { Origin: base, Cookie: this.cookie, ...headers,
      ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text() };
  }
  get(p) { return this.call('GET', p); }
  post(p, b, h) { return this.call('POST', p, b ?? {}, h); }
}
// a platform's server calling an address (no browser, no cookies); gzip answers are unpacked
function call(host, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { Host: host, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const text = (res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw) : raw).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, text, json: (res.headers['content-type'] || '').includes('json') ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    req.end();
  });
}
const shop = (p, h) => call('shop.test', p, h);
const billing = (p, h) => call(`127.0.0.1:${port}`, p, h);
const uuid = () => crypto.randomUUID();
const day = (d) => nowIST(Date.now() + d * 86400000).slice(0, 10);

test.before(async () => {
  if (!process.env.DB_NAME || !/test/.test(process.env.DB_NAME)) throw new Error('Set DB_NAME to a test database (its name must contain "test").');
  for (const t of (await db.query('SHOW TABLES')).map((r) => Object.values(r)[0])) await db.query(`DROP TABLE \`${t}\``);
  await db.migrate();
  require('../src/settings').reset();
  server = createApp().listen(0);
  port = server.address().port;
  base = `http://127.0.0.1:${port}`;
});
test.after(async () => { server.close(); await db.end(); });

const owner = new Browser();
const staff = new Browser();
const p = {};
let key;

test('setup: owner, a counter person, and products sold by kg and by the piece', async () => {
  assert.equal((await owner.post('/api/setup', { username: 'owner', password: 'owner-pass-1', pin: '4321', name: 'Raja' })).data.ok, true);
  // Settings → Customer website address (saved straight away: the Settings screen first checks that the shop opens there)
  await db.query("INSERT INTO settings (k, v) VALUES ('shop_url', 'https://shop.test') ON DUPLICATE KEY UPDATE v=VALUES(v)");
  require('../src/settings').reset();
  await owner.post('/api/users', { username: 'priya', name: 'Priya', role: 'cashier', password: 'cash-pass-1' });
  assert.equal((await staff.post('/api/login', { username: 'priya', password: 'cash-pass-1' })).data.ok, true);
  assert.equal((await staff.post('/api/shift/open', { counter: 'Counter 1', float: '500' })).data.ok, true);
  const add = async (k, body) => {
    const r = await owner.post('/api/products', body);
    assert.equal(r.data.ok, true, JSON.stringify(r.data));
    p[k] = r.data.item;
  };
  await add('tomato', { name: 'Tomato', name_ta: 'தக்காளி', unit: 'kg', price: '40', cat: 'Vegetables', prices: [{ price: '48', label: 'Country' }] });
  await add('oil', { name: 'Sunflower Oil 1 L', price: '175', mrp: '189', cat: 'Oil', opening_qty: '24', codes: ['8901234567890'], gst_rate: '5' });
  await add('lemon', { name: 'Lemon', unit: 'pcs', price: '3.33', cat: 'Vegetables' });
  await add('marie', { name: 'Marie Biscuit', price: '30', mrp: '30', cat: 'Biscuits' });
  await add('old', { name: 'Old item', price: '', active: false });
  await db.query("UPDATE items SET hsn='1512' WHERE id=?", [p.oil.id]);
  // Today's prices: tomato shown per 250 g, lemon 3 for ₹10 (₹3.33 a piece)
  const r = await owner.post('/api/owner/prices', { changes: [{ id: p.tomato.id, unit: 'kg', per: 250 }, { id: p.lemon.id, unit: 'pcs', per: 3, price: '3.33' }] });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  // a 250 g pack sticker for tomato, an offer on the oil, photos
  assert.equal((await owner.post(`/api/products/${p.tomato.id}/label-barcode`, { grams: 250 })).data.ok, true);
  assert.equal((await owner.post('/api/offers', { item_id: p.oil.id, offer_price: '165', offer_from: day(-1), offer_to: day(1) })).data.ok, true);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
  const ph = await owner.post(`/api/products/${p.oil.id}/image`, png, { 'Content-Type': 'image/png' });
  assert.equal(ph.data.ok, true, JSON.stringify(ph.data));
  p.oilPhoto = ph.data.image;
  await db.query("UPDATE items SET image='p9_0123abcd.jpg', image_source='openfoodfacts' WHERE id=?", [p.marie.id]);
});

test('only the owner makes API keys; the key is shown once and only its hash is kept', async () => {
  assert.equal((await staff.get('/api/platform-keys')).status, 403);
  assert.equal((await staff.post('/api/platform-keys', { name: 'Sneaky' })).status, 403);
  const empty = await owner.post('/api/platform-keys', { name: '  ' });
  assert.equal(empty.status, 400);
  assert.match(empty.data.error, /name of the platform/);

  const r = await owner.post('/api/platform-keys', { name: 'QuickMart' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  key = r.data.key.key;
  assert.match(key, /^mps_[A-Za-z0-9]{32}$/);
  assert.equal(r.data.key.hint, `${key.slice(0, 8)}…${key.slice(-4)}`);

  const list = await owner.get('/api/platform-keys');
  assert.equal(list.data.ok, true);
  assert.equal(list.data.address, 'https://shop.test/api/v1/products');          // the customers' site, not the billing site
  assert.equal(list.data.guide, 'https://shop.test/api/v1/docs');
  assert.equal(list.data.products, 4);
  assert.equal(list.data.in_stock, 3);
  assert.deepEqual(list.data.keys.map((k) => [k.name, k.hint, k.made_by, k.last_used_at, k.uses]), [['QuickMart', r.data.key.hint, 'Raja', null, 0]]);
  assert.ok(!JSON.stringify(list.data).includes(key), 'the full key is never shown again');

  const row = await db.one('SELECT * FROM api_keys WHERE name=?', ['QuickMart']);
  assert.equal(row.key_hash, crypto.createHash('sha256').update(key).digest('hex'));
  assert.ok(!Object.values(row).some((v) => String(v).includes(key.slice(4))), 'the key itself is not stored');
  assert.ok(await db.one("SELECT id FROM audit WHERE action='api_key' AND summary LIKE 'API key made for QuickMart%'"));
});

test('the platform reads every product with the key: prices, offer, kg or piece, stock, GST and photo', async () => {
  const none = await shop('/api/v1/products');
  assert.equal(none.status, 401);
  assert.match(none.json.error, /API key missing/);
  assert.equal((await shop('/api/v1/products', { 'X-Api-Key': 'mps_notakeynotakeynotakeynotakey12' })).json.error, 'This API key is not valid.');
  assert.equal((await shop('/api/v1/products', { Authorization: `Bearer ${key}` })).status, 200);
  assert.equal((await shop(`/api/v1/products?key=${key}`)).status, 200);

  const r = await shop('/api/v1/products', { 'X-Api-Key': key, 'Accept-Encoding': 'gzip' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['access-control-allow-origin'], undefined);           // for the platform's server, not for web pages
  const j = r.json;
  assert.equal(j.ok, true);
  assert.equal(j.prices_include_gst, true);
  assert.deepEqual(j.shop, { name: 'Madhuram Pazhamudhir Solai', website: 'https://shop.test/', currency: 'INR' });
  assert.equal(j.total, 4);
  const by = Object.fromEntries(j.products.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(by).sort(), ['Lemon', 'Marie Biscuit', 'Sunflower Oil 1 L', 'Tomato']);    // no "Old item" (not sold)

  const t = by.Tomato;
  assert.equal(t.id, p.tomato.id);
  assert.equal(t.name_ta, 'தக்காளி');
  assert.equal(t.unit, 'kg');
  assert.deepEqual([t.price, t.regular_price, t.mrp, t.offer], [40, 40, null, null]);
  assert.deepEqual(t.more_prices.map((m) => [m.label, m.price, m.mrp]), [['Country', 48, null]]);
  assert.deepEqual(t.shown_as, { qty: 250, qty_unit: 'g', price: 10, text: 'per 250 g' });
  assert.deepEqual(t.stock, { in_stock: true, qty: null, unit: 'kg', counted: false });   // vegetables: always in stock, not counted
  assert.deepEqual(t.section, { key: 'veg', name: 'Fresh Vegetables', group: 'Grocery & Kitchen' });
  assert.ok(t.barcodes.some((b) => b.qty === 0.25 && b.text === '250 g' && /^28\d{11}$/.test(b.code)), JSON.stringify(t.barcodes));
  assert.equal(t.url, `https://shop.test/#p=${p.tomato.id}`);
  assert.equal(t.image, null);

  const o = by['Sunflower Oil 1 L'];
  assert.equal(o.unit, 'piece');
  assert.deepEqual([o.price, o.regular_price, o.mrp], [165, 175, 189]);
  assert.deepEqual(o.offer, { price: 165, from: day(-1), to: day(1), running_now: true });
  assert.deepEqual(o.stock, { in_stock: true, qty: 24, unit: 'piece', counted: true });
  assert.deepEqual(o.gst, { type: 'taxable', rate: 5, hsn: '1512' });
  assert.deepEqual(o.barcodes, [{ code: '8901234567890', qty: 1, text: '1 piece' }]);
  assert.equal(o.image, `https://shop.test${p.oilPhoto}`);
  assert.equal(o.image_credit, null);
  assert.deepEqual(o.shown_as, { qty: 1, qty_unit: 'piece', price: 165, text: 'per piece' });

  assert.deepEqual(by.Lemon.shown_as, { qty: 3, qty_unit: 'piece', price: 10, text: 'per 3 pieces' });     // 3 for ₹10, as on the board
  assert.equal(by.Lemon.price, 3.33);
  assert.deepEqual(by['Marie Biscuit'].stock, { in_stock: false, qty: 0, unit: 'piece', counted: true });
  assert.equal(by['Marie Biscuit'].image_credit, 'Open Food Facts (CC BY-SA)');
  assert.equal(by['Marie Biscuit'].gst.type, 'not_set');

  // never: buying price, supplier, raw stock numbers
  for (const x of j.products) for (const k of ['cost', 'supplier_id', 'on_hand', 'reserved', 'reorder_level']) assert.ok(!(k in x), k);
  assert.ok(!/"cost"|supplier/.test(r.text));

  // the photo opens on the platform's own pages too
  const img = await shop(o.image.replace('https://shop.test', ''));
  assert.equal(img.status, 200);
  assert.equal(img.headers['cross-origin-resource-policy'], 'cross-origin');
});

test('options: in stock only, a section, a barcode, one product, pages, a spreadsheet, stock only, sections', async () => {
  const K = { 'X-Api-Key': key };
  const names = async (q) => (await shop(`/api/v1/products${q}`, K)).json.products.map((x) => x.name).sort();
  assert.deepEqual(await names('?in_stock=1'), ['Lemon', 'Sunflower Oil 1 L', 'Tomato']);
  assert.deepEqual(await names('?section=biscuits'), ['Marie Biscuit']);
  assert.deepEqual(await names('?barcode=8901234567890'), ['Sunflower Oil 1 L']);
  const bad = await shop('/api/v1/products?section=zzz', K);
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /no section 'zzz'/);

  const one = await shop(`/api/v1/products/${p.oil.id}`, K);
  assert.equal(one.json.product.name, 'Sunflower Oil 1 L');
  assert.equal((await shop('/api/v1/products/999999', K)).status, 404);
  assert.equal((await shop(`/api/v1/products/${p.old.id}`, K)).status, 404);

  const pg = (await shop(`/api/v1/products?page=1&per_page=3&key=${key}`)).json;
  assert.deepEqual([pg.total, pg.page, pg.per_page, pg.pages, pg.products.length], [4, 1, 3, 2, 3]);
  assert.equal(pg.next, '/api/v1/products?page=2&per_page=3');                  // the key is not repeated in the link
  const pg2 = (await shop(`/api/v1/products?page=2&per_page=3`, K)).json;
  assert.equal(pg2.products.length, 1);
  assert.equal(pg2.next, null);

  const csv = await shop('/api/v1/products?format=csv', K);
  assert.match(csv.headers['content-type'], /text\/csv/);
  const lines = csv.text.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines.length, 5);
  assert.match(lines[0], /^id,sku,barcodes,name,name_ta,category,section,unit,price,regular_price,mrp,offer_price/);
  assert.ok(lines.some((l) => l.includes('Sunflower Oil 1 L') && l.includes(',165.00,175.00,189.00,165.00,') && l.includes(',yes,24,yes,taxable,5,1512,')), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith(`${p.tomato.id},`) && l.includes('Country=48.00') && l.includes('10.00 per 250 g')));

  const st = (await shop('/api/v1/stock', K)).json;
  assert.deepEqual(st.stock.find((x) => x.id === p.oil.id), { id: p.oil.id, sku: p.oil.sku, unit: 'piece', in_stock: true, stock_qty: 24, stock_counted: true,
    price: 165, regular_price: 175, mrp: 189 });
  const secs = (await shop('/api/v1/sections', K)).json.groups.flatMap((g) => g.sections);
  assert.deepEqual(secs.find((s) => s.key === 'veg'), { key: 'veg', name: 'Fresh Vegetables', products: 2, in_stock: 2 });
  assert.deepEqual(secs.find((s) => s.key === 'biscuits'), { key: 'biscuits', name: 'Biscuits & Cakes', products: 1, in_stock: 0 });
});

test('a sale at the counter changes the stock the platform sees; an unchanged list answers 304', async () => {
  const K = { 'X-Api-Key': key };
  const first = await shop('/api/v1/products', K);
  const tag = first.headers.etag;
  assert.ok(tag);
  const same = await shop('/api/v1/products', { ...K, 'If-None-Match': tag });
  assert.equal(same.status, 304);
  assert.equal(same.text, '');

  const b = await staff.post('/api/checkout', { uuid: uuid(), counter: 'Counter 1', lines: [{ id: p.oil.id, qty: 2 }], payments: [{ method: 'cash', amount: '330' }] });
  assert.equal(b.data.ok, true, JSON.stringify(b.data));
  const after = await shop('/api/v1/products', { ...K, 'If-None-Match': tag });
  assert.equal(after.status, 200);
  assert.notEqual(after.headers.etag, tag);
  assert.equal(after.json.products.find((x) => x.id === p.oil.id).stock.qty, 22);
  assert.equal((await shop('/api/v1/stock', K)).json.stock.find((x) => x.id === p.oil.id).stock_qty, 22);
});

test("the billing site answers too; the customers' site keeps the staff API closed; the guide needs no key", async () => {
  const K = { 'X-Api-Key': key };
  const b = await billing('/api/v1/products', K);
  assert.equal(b.status, 200);
  assert.equal(b.json.total, 4);
  assert.ok(b.json.products.every((x) => x.url.startsWith('https://shop.test/#p=')));   // links and photos on the customers' site
  assert.equal((await shop('/api/products')).status, 404);
  assert.equal((await shop('/api/platform-keys')).status, 404);
  assert.equal((await shop('/api/v1/orders', K)).status, 404);

  const g = await shop('/api/v1/docs');
  assert.equal(g.status, 200);
  assert.match(g.headers['content-type'], /text\/html/);
  assert.equal(g.headers['x-robots-tag'], 'noindex');
  assert.match(g.text, /X-Api-Key/);
  assert.match(g.text, /https:\/\/shop\.test\/api\/v1\/products/);
  assert.match(g.text, /Madhuram Pazhamudhir Solai: product API/);
  const idx = await shop('/api/v1', { Accept: 'application/json' });
  assert.deepEqual(idx.json.endpoints, ['/products', '/products/{id}', '/stock', '/sections'].map((x) => `https://shop.test/api/v1${x}`));
});

test('a removed key stops at once; when it was last used is noted', async () => {
  const list = (await owner.get('/api/platform-keys')).data.keys;
  assert.ok(list[0].uses >= 1, JSON.stringify(list));
  assert.ok(list[0].last_used_at);
  assert.equal((await staff.post(`/api/platform-keys/${list[0].id}/remove`)).status, 403);

  const r = await owner.post(`/api/platform-keys/${list[0].id}/remove`);
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  const gone = await shop('/api/v1/products', { 'X-Api-Key': key });
  assert.equal(gone.status, 401);
  assert.equal(gone.json.error, 'This API key was removed by the shop. Ask the shop for a new one.');
  assert.equal((await owner.post(`/api/platform-keys/${list[0].id}/remove`)).status, 404);
  assert.deepEqual((await owner.get('/api/platform-keys')).data.keys, []);
  assert.ok(await db.one("SELECT id FROM audit WHERE action='api_key' AND summary LIKE 'API key removed: QuickMart%'"));
});
