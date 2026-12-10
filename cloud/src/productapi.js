'use strict';
// Product API for other selling platforms (an online marketplace or delivery app that lists the shop's products).
// The owner makes an API key for each platform (Settings & backup → Online selling platforms) and gives it to them with
// the address. With the key the platform reads every product the shop sells: name (English and Tamil), barcodes,
// category and section, sold by kg or by the piece, price now, regular price, MRP, offer, the other selling prices,
// the price as the shop shows it (per 250 g, per 3 pieces), stock, GST and the photo.
// Read only: nothing can be changed through it, and it never gives bills, customers, buying prices or suppliers.
//
//   GET /api/v1/products        every product (JSON, or ?format=csv for a spreadsheet); ?in_stock=1, ?section=veg,
//                               ?barcode=…, ?page=1&per_page=500
//   GET /api/v1/products/:id    one product
//   GET /api/v1/stock           stock and prices only, for frequent checks (same options)
//   GET /api/v1/sections        the shop's sections with how many products each has
//   GET /api/v1/docs            the guide for the platform's developers (no key needed)
//
// The key goes in the X-Api-Key header ("Authorization: Bearer <key>" also works, and ?key=<key> for a platform that can
// only fetch a link). Only a SHA-256 hash of each key is kept: the key itself is shown once, when it is made.
// An unchanged answer is not sent again (ETag / If-None-Match → 304), and large answers are gzipped.
const crypto = require('crypto');
const zlib = require('zlib');
const db = require('./db');
const cache = require('./cache');
const sections = require('./sections');
const settings = require('./settings');
const site = require('./site');
const { audit } = require('./auth');
const { PRICE_NOW, paise, milli, rs, qtyStr, nowIST, todayIST, UserError } = require('./money');
const { DELIVERY_SKU } = require('./stock');

// ---------------------------------------------------------------- API keys
const PREFIX = 'mps_';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const MAX_KEYS = 20;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const hintOf = (key) => `${key.slice(0, 8)}…${key.slice(-4)}`;
function newKey() {
  let s = PREFIX;
  for (let i = 0; i < 32; i += 1) s += LETTERS[crypto.randomInt(LETTERS.length)];     // 32 letters and digits: about 190 bits
  return s;
}

async function createKey(name, user) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!n) throw new UserError('Type the name of the platform that will get this key (for example the app or website that will list your products).');
  const live = await db.one('SELECT COUNT(*) n FROM api_keys WHERE removed_at IS NULL');
  if (Number(live.n) >= MAX_KEYS) throw new UserError(`There are already ${MAX_KEYS} API keys. Remove one that is no longer used first.`);
  const key = newKey();
  const now = nowIST();
  const r = await db.query('INSERT INTO api_keys (name, key_hash, hint, created_by, created_at) VALUES (?,?,?,?,?)', [n, sha(key), hintOf(key), user.id, now]);
  await audit({ user_id: user.id, action: 'api_key', summary: `API key made for ${n} (${hintOf(key)})` });
  return { id: r.insertId, name: n, key, hint: hintOf(key), created_at: now };
}

async function listKeys() {
  await flush();
  return db.query(`SELECT k.id, k.name, k.hint, k.created_at, k.last_used_at, k.last_ip, k.uses, u.name made_by
    FROM api_keys k LEFT JOIN users u ON u.id=k.created_by WHERE k.removed_at IS NULL ORDER BY k.id DESC`);
}

async function removeKey(id, user) {
  const k = await db.one('SELECT id, name, hint FROM api_keys WHERE id=? AND removed_at IS NULL', [Number(id) || 0]);
  if (!k) throw new UserError('This API key was already removed.', 404);
  await db.query('UPDATE api_keys SET removed_at=?, removed_by=? WHERE id=?', [nowIST(), user.id, k.id]);
  await audit({ user_id: user.id, action: 'api_key', summary: `API key removed: ${k.name} (${k.hint})` });
  return true;
}

function keyFrom(req) {
  const h = req.headers['x-api-key'];
  if (h) return String(h).trim();
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)\s*$/i);
  if (m) return m[1];
  return typeof req.query.key === 'string' ? req.query.key.trim() : '';
}

async function authenticate(req) {
  const key = keyFrom(req);
  if (!key) throw new UserError('API key missing. Send it in the X-Api-Key header. The guide: /api/v1/docs', 401);
  if (key.length > 100 || !key.startsWith(PREFIX)) throw new UserError('This API key is not valid.', 401);
  const k = await db.one('SELECT id, name, removed_at FROM api_keys WHERE key_hash=?', [sha(key)]);
  if (!k) throw new UserError('This API key is not valid.', 401);
  if (k.removed_at) throw new UserError('This API key was removed by the shop. Ask the shop for a new one.', 401);
  note(k.id, req.ip);
  return { id: k.id, name: k.name };
}

// When each key was last used, from where, and how often: written at most once a minute per key (not on every call).
const used = new Map();                 // key id → { n: calls not written yet, at, ip, wrote: ms }
function note(id, ip) {
  const u = used.get(id) || { n: 0, at: '', ip: '', wrote: 0 };
  u.n += 1;
  u.at = nowIST();
  u.ip = String(ip || '').slice(0, 45);
  used.set(id, u);
  if (Date.now() - u.wrote >= 60000) writeUse(id, u);
}
function writeUse(id, u) {
  if (!u.n) return Promise.resolve();
  const n = u.n;
  u.n = 0;
  u.wrote = Date.now();
  return db.query('UPDATE api_keys SET uses=uses+?, last_used_at=?, last_ip=? WHERE id=?', [n, u.at, u.ip, id]).catch(() => { u.n += n; });
}
const flush = () => Promise.all([...used].map(([id, u]) => writeUse(id, u)));
setInterval(() => { flush(); }, 60000).unref();

// ---------------------------------------------------------------- the products
const GROUP = new Map(sections.GROUPS);
const SECTION = new Map(sections.SECTIONS.map(([key, name, group]) => [key, { key, name, group: GROUP.get(group) || '' }]));
const GST_TYPE = { taxable: 'taxable', exempt: 'exempt', nil: 'nil_rated', nongst: 'non_gst', unset: 'not_set' };
const iso = (dt) => (dt ? `${String(dt).replace(' ', 'T')}+05:30` : null);
const num = (p) => Number(rs(p));                       // paise → rupees, as a number
const kgText = (g) => (g === 1000 ? '1 kg' : g > 1000 ? `${Number((g / 1000).toFixed(3))} kg` : `${g} g`);

// The price as the shop shows it on its Price board (Daily tools → Today's prices, "Price for"): per kg, per 250 g,
// per piece, per 3 pieces… With the board's rounding (public/more.js PerPrice.forPer): for more than 1 kg or 1 piece,
// the round figure the shop typed (₹10 for 3 pieces, not ₹9.99).
function shownAs(r, pricePaise) {
  const kg = r.unit === 'kg';
  const n = kg ? Number(r.show_per_g) || 1000 : Number(r.show_per_pcs) || 1;
  const k = kg ? n / 1000 : n;
  const x = pricePaise * k;
  let p = Math.round(x);
  if (k > 1) {
    p = Math.ceil(x - 1e-9);
    for (const step of [100, 50, 10]) {
      const t = Math.ceil(x / step - 1e-9) * step;
      if (t - x < k - 1e-9) { p = t; break; }
    }
  }
  const text = kg ? (n === 1000 ? 'per kg' : `per ${kgText(n)}`) : n === 1 ? 'per piece' : `per ${n} pieces`;
  return { qty: n, qty_unit: kg ? 'g' : 'piece', price: num(p), text };
}

function product(r, x) {
  const kg = r.unit === 'kg';
  const now = paise(r.price);
  const avail = Math.max(0, milli(r.on_hand) - milli(r.reserved));
  const counted = !x.always.has(r.id);
  const offer = r.offer_price !== null && r.offer_price !== undefined && (!r.offer_to || r.offer_to >= x.today);
  return {
    id: r.id,
    sku: r.sku,
    barcodes: (x.codes.get(r.id) || []).map((b) => {
      const m = milli(b.per);
      return { code: b.code, qty: Number(qtyStr(m)), text: kg ? kgText(m) : m === 1000 ? '1 piece' : `${qtyStr(m)} pieces` };
    }),
    name: r.name,
    name_ta: r.name_ta || null,
    category: r.cat || null,
    section: SECTION.get(x.secOf.get(r.id)) || SECTION.get('packaged'),
    unit: kg ? 'kg' : 'piece',
    price: num(now),
    regular_price: num(paise(r.regular)),
    mrp: r.mrp === null ? null : Number(r.mrp),
    offer: offer ? { price: Number(r.offer_price), from: r.offer_from || null, to: r.offer_to || null,
      running_now: (!r.offer_from || r.offer_from <= x.today) && (!r.offer_to || r.offer_to >= x.today) } : null,
    more_prices: (x.more.get(r.id) || []).map((p) => ({ id: p.id, label: p.label || null, price: Number(p.price), mrp: p.mrp === null ? null : Number(p.mrp) })),
    shown_as: shownAs(r, now),
    stock: { in_stock: counted ? avail > 0 : true, qty: counted ? Number(qtyStr(avail)) : null, unit: kg ? 'kg' : 'piece', counted },
    gst: { type: GST_TYPE[r.tax_class] || 'not_set', rate: Number(r.gst_rate) || 0, hsn: r.hsn || null },
    image: r.image ? `${x.img}/img/p/${r.image}` : null,
    image_credit: r.image && r.image_source === 'openfoodfacts' ? 'Open Food Facts (CC BY-SA)' : null,
    url: `${x.home}#p=${r.id}`,
    updated_at: iso([r.updated_at, r.price_at].filter(Boolean).sort().pop()),
  };
}

const byItem = (rows) => {
  const m = new Map();
  for (const r of rows) { if (!m.has(r.item_id)) m.set(r.item_id, []); m.get(r.item_id).push(r); }
  return m;
};

// This address, and the customers' site home ('…/'): product links and photos point there.
function own(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const local = /^(localhost|127\.|\[|\d+\.\d+\.\d+\.\d+)/.test(host);       // a real domain is always https (Hostinger)
  return `${local ? req.protocol : 'https'}://${host}`;
}
const shopHome = (req) => (req.site === 'shop' ? `${own(req)}/` : site.shopUrl(req));

// Every product the shop sells now (active, with a price), kept until something changes (a sale, a price, a photo).
async function catalogue(req) {
  const today = todayIST();
  const home = shopHome(req);
  const ak = (await sections.alwaysKeys()).join(',');
  return cache.cached(`papi:${today}:${home}:${ak}`, async () => {
    const rows = await db.query(`SELECT i.id, i.sku, i.name, i.name_ta, i.unit, ${PRICE_NOW(today)} price, i.price regular, i.mrp,
        i.offer_price, i.offer_from, i.offer_to, i.gst_rate, i.tax_class, i.hsn, i.on_hand, i.reserved, i.image, i.image_source,
        i.show_per_g, i.show_per_pcs, i.updated_at, i.price_at, c.name cat
      FROM items i LEFT JOIN categories c ON c.id=i.category_id
      WHERE i.active=1 AND i.price IS NOT NULL AND i.price > 0 AND i.sku <> ? ORDER BY i.id`, [DELIVERY_SKU]);
    const codes = byItem(await db.query(`SELECT b.item_id, b.code, b.per FROM barcodes b JOIN items i ON i.id=b.item_id
      WHERE i.active=1 ORDER BY b.item_id, b.per DESC, b.code`));
    const more = byItem(await db.query(`SELECT p.id, p.item_id, p.price, p.mrp, p.label FROM item_prices p JOIN items i ON i.id=p.item_id
      WHERE i.active=1 ORDER BY p.item_id, p.sort, p.id`));
    const x = { today, home, img: new URL(home).origin, always: await sections.alwaysIds(), secOf: (await sections.map()).of, codes, more };
    return rows.map((r) => product(r, x));
  }, 60000);
}

// ?in_stock=1, ?section=veg, ?barcode=… (a barcode or the shop's product code)
function pick(list, q) {
  let out = list;
  if (/^(1|true|yes)$/i.test(String(q.in_stock || ''))) out = out.filter((p) => p.stock.in_stock);
  if (q.section !== undefined && q.section !== '') {
    const s = String(q.section).trim().toLowerCase();
    if (!SECTION.has(s)) throw new UserError(`There is no section '${s.slice(0, 30)}'. The sections: /api/v1/sections`);
    out = out.filter((p) => p.section.key === s);
  }
  if (q.barcode !== undefined && q.barcode !== '') {
    const c = String(q.barcode).trim();
    out = out.filter((p) => p.sku === c || p.barcodes.some((b) => b.code === c));
  }
  return out;
}

// ?page=2&per_page=500 (pages of 1 to 2000 products); without page, everything at once
function pageOf(list, q, path) {
  if (q.page === undefined || q.page === '') return { rows: list, meta: {} };
  const per = Math.min(Math.max(Math.trunc(Number(q.per_page)) || 500, 1), 2000);
  const pages = Math.max(1, Math.ceil(list.length / per));
  const page = Math.min(Math.max(Math.trunc(Number(q.page)) || 1, 1), pages);
  const next = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (k !== 'key' && typeof v === 'string') next.set(k, v);
  next.set('page', String(page + 1));
  next.set('per_page', String(per));
  return { rows: list.slice((page - 1) * per, page * per), meta: { page, per_page: per, pages, next: page < pages ? `${path}?${next}` : null } };
}

const isCsv = (q) => String(q.format || '').toLowerCase() === 'csv';

// Same answer as last time (nothing sold, no price or photo changed): 304 without a body.
async function etagFor(req) {
  const q = Object.entries(req.query).filter(([k]) => k !== 'key').sort().map(([k, v]) => `${k}=${v}`).join('&');
  const ak = (await sections.alwaysKeys()).join(',');
  return `W/"${sha(`${await db.changeVersion()}|${todayIST()}|${shopHome(req)}|${ak}|${req.path}|${q}`).slice(0, 24)}"`;
}
const fresh = (req, etag) => String(req.headers['if-none-match'] || '').split(/\s*,\s*/).includes(etag);

function send(req, res, type, body, etag, file) {
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.vary('Accept-Encoding');
  res.vary('X-Api-Key');
  res.vary('Authorization');
  if (etag) res.setHeader('ETag', etag);
  res.setHeader('Content-Type', type);
  if (file) res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
  const buf = Buffer.from(body, 'utf8');
  if (buf.length > 2048 && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) {
    res.setHeader('Content-Encoding', 'gzip');
    return res.end(zlib.gzipSync(buf, { level: 6 }));
  }
  return res.end(buf);
}
const JSON_TYPE = 'application/json; charset=utf-8';
const notModified = (res, etag) => { res.setHeader('ETag', etag); res.setHeader('Cache-Control', 'private, no-cache'); return res.status(304).end(); };

async function head(req) {
  const cfg = await settings.load();
  return { ok: true, shop: { name: cfg.name, website: shopHome(req), currency: 'INR' }, prices_include_gst: true, generated_at: iso(nowIST()) };
}

// one row per product for a spreadsheet
function csvRow(p) {
  return {
    id: p.id, sku: p.sku, barcodes: p.barcodes.map((b) => b.code).join('|'), name: p.name, name_ta: p.name_ta, category: p.category,
    section: p.section.name, unit: p.unit, price: p.price.toFixed(2), regular_price: p.regular_price.toFixed(2),
    mrp: p.mrp === null ? '' : p.mrp.toFixed(2), offer_price: p.offer ? p.offer.price.toFixed(2) : '', offer_from: p.offer ? p.offer.from : '',
    offer_to: p.offer ? p.offer.to : '', more_prices: p.more_prices.map((m) => `${m.label || 'Price'}=${m.price.toFixed(2)}`).join('|'),
    shown_as: `${p.shown_as.price.toFixed(2)} ${p.shown_as.text}`, in_stock: p.stock.in_stock ? 'yes' : 'no',
    stock_qty: p.stock.qty === null ? '' : p.stock.qty, stock_counted: p.stock.counted ? 'yes' : 'no',
    gst_type: p.gst.type, gst_rate: p.gst.rate, hsn: p.gst.hsn, image: p.image, image_credit: p.image_credit, url: p.url, updated_at: p.updated_at,
  };
}
const stockRow = (p) => ({ id: p.id, sku: p.sku, unit: p.unit, in_stock: p.stock.in_stock, stock_qty: p.stock.qty, stock_counted: p.stock.counted,
  price: p.price, regular_price: p.regular_price, mrp: p.mrp });

async function listProducts(req, res) {
  const etag = await etagFor(req);
  if (fresh(req, etag)) return notModified(res, etag);
  const list = pick(await catalogue(req), req.query);
  const { rows, meta } = pageOf(list, req.query, '/api/v1/products');
  if (isCsv(req.query)) return send(req, res, 'text/csv; charset=utf-8', require('./reports').csv(rows.map(csvRow)), etag, `products_${todayIST()}.csv`);
  return send(req, res, JSON_TYPE, JSON.stringify({ ...(await head(req)), total: list.length, ...meta, products: rows }), etag);
}

async function oneProduct(req, res) {
  const id = Number(req.params.id);
  const p = Number.isInteger(id) && id > 0 ? (await catalogue(req)).find((x) => x.id === id) : null;
  if (!p) throw new UserError(`No product ${String(req.params.id).slice(0, 20)}: it was removed by the shop, has no price now, or the number is wrong.`, 404);
  const etag = await etagFor(req);
  if (fresh(req, etag)) return notModified(res, etag);
  return send(req, res, JSON_TYPE, JSON.stringify({ ...(await head(req)), product: p }), etag);
}

async function stockList(req, res) {
  const etag = await etagFor(req);
  if (fresh(req, etag)) return notModified(res, etag);
  const list = pick(await catalogue(req), req.query);
  const { rows, meta } = pageOf(list, req.query, '/api/v1/stock');
  const out = rows.map(stockRow);
  if (isCsv(req.query)) {
    return send(req, res, 'text/csv; charset=utf-8', require('./reports').csv(out.map((s) => ({ ...s, in_stock: s.in_stock ? 'yes' : 'no',
      stock_qty: s.stock_qty === null ? '' : s.stock_qty, stock_counted: s.stock_counted ? 'yes' : 'no' }))), etag, `stock_${todayIST()}.csv`);
  }
  return send(req, res, JSON_TYPE, JSON.stringify({ ...(await head(req)), total: list.length, ...meta, stock: out }), etag);
}

async function sectionList(req, res) {
  const etag = await etagFor(req);
  if (fresh(req, etag)) return notModified(res, etag);
  const list = await catalogue(req);
  const count = new Map();
  for (const p of list) {
    const c = count.get(p.section.key) || { products: 0, in_stock: 0 };
    c.products += 1;
    if (p.stock.in_stock) c.in_stock += 1;
    count.set(p.section.key, c);
  }
  const groups = sections.GROUPS.map(([gk, gname]) => ({ key: gk, name: gname,
    sections: sections.SECTIONS.filter((s) => s[2] === gk).map(([key, name]) => ({ key, name, ...(count.get(key) || { products: 0, in_stock: 0 }) })) }));
  return send(req, res, JSON_TYPE, JSON.stringify({ ...(await head(req)), groups }), etag);
}

// ---------------------------------------------------------------- for the owner's screen (Settings & backup)
// The address to give the platform: the customers' site (the billing site's address need not be shared).
const apiBase = (req) => new URL(shopHome(req)).origin;
async function keysPage(req) {
  const list = await catalogue(req);
  return { keys: await listKeys(), address: `${apiBase(req)}/api/v1/products`, guide: `${apiBase(req)}/api/v1/docs`,
    products: list.length, in_stock: list.filter((p) => p.stock.in_stock).length };
}

// ---------------------------------------------------------------- the guide for the platform's developers
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sample(base) {
  const x = { today: '2026-12-10', home: `${base}/`, img: base, always: new Set([101]), secOf: new Map([[101, 'veg'], [202, 'staples']]),
    codes: new Map([[101, [{ code: '2800101002502', per: '0.250' }]], [202, [{ code: '8901234567890', per: '1.000' }]]]),
    more: new Map([[101, [{ id: 7, price: '48.00', mrp: null, label: 'Country' }]]]) };
  const row = { offer_price: null, offer_from: null, offer_to: null, reserved: '0', image_source: 'upload', show_per_pcs: null, price_at: null };
  return [
    product({ ...row, id: 101, sku: '101', name: 'Tomato', name_ta: 'தக்காளி', unit: 'kg', price: '40.00', regular: '40.00', mrp: null, gst_rate: '0.00',
      tax_class: 'exempt', hsn: '0702', on_hand: '0', image: 'p101_1a2b3c4d.webp', show_per_g: 250, updated_at: '2026-12-10 07:45:00', cat: 'Vegetables' }, x),
    product({ ...row, id: 202, sku: '202', name: 'Sunflower Oil 1 L', name_ta: '', unit: 'pcs', price: '165.00', regular: '175.00', mrp: '189.00',
      offer_price: '165.00', offer_from: '2026-12-01', offer_to: '2026-12-31', gst_rate: '5.00', tax_class: 'taxable', hsn: '1512', on_hand: '24',
      image: 'p202_5e6f7a8b.jpg', show_per_g: null, updated_at: '2026-12-01 09:10:00', cat: 'Oil' }, x),
  ];
}

async function docs(req, res) {
  const cfg = await settings.load();
  const base = own(req);
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (req.accepts(['html', 'json']) === 'json') {
    return res.json({ ok: true, docs: `${base}/api/v1/docs`, auth: 'X-Api-Key header',
      endpoints: ['/api/v1/products', '/api/v1/products/{id}', '/api/v1/stock', '/api/v1/sections'].map((p) => `${base}${p}`) });
  }
  const ex = JSON.stringify({ ok: true, shop: { name: cfg.name, website: shopHome(req), currency: 'INR' }, prices_include_gst: true,
    generated_at: '2026-12-10T10:30:00+05:30', total: 2, products: sample(base) }, null, 2);
  const row = (a, b) => `<tr><td><code>${a}</code></td><td>${b}</td></tr>`;
  return res.type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(cfg.name)}: product API</title>
<style>body{font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1c2433;max-width:960px;margin:0 auto;padding:24px 18px 60px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:19px;margin:30px 0 8px;padding-top:10px;border-top:1px solid #e3e7ee}p,li{max-width:80ch}
code{background:#f2f4f8;padding:1px 5px;border-radius:4px;font-size:13.5px}pre{background:#0f1b2d;color:#e6edf7;padding:14px;border-radius:8px;overflow:auto;font-size:13px;line-height:1.45}
pre code{background:none;padding:0;color:inherit}table{border-collapse:collapse;width:100%;margin:6px 0}td,th{border-bottom:1px solid #e3e7ee;padding:7px 8px;text-align:left;vertical-align:top}
th{background:#f6f8fb;font-size:13px;text-transform:uppercase;letter-spacing:.03em;color:#4a5568}td:first-child{white-space:nowrap}.muted{color:#5b6576}</style></head><body>
<h1>${esc(cfg.name)}: product API</h1>
<p class="muted">For online selling platforms that list the shop's products. Read only: every product the shop sells, with its price, MRP, offer,
other prices, stock, kg or piece, GST and photo.</p>

<h2>API key</h2>
<p>The shop gives you an API key (it starts with <code>mps_</code>). Send it with every request in the <code>X-Api-Key</code> header:</p>
<pre><code>curl -H "X-Api-Key: YOUR_KEY" --compressed ${esc(base)}/api/v1/products</code></pre>
<p><code>Authorization: Bearer YOUR_KEY</code> also works. If your system can only fetch a link, add the key to it:
<code>${esc(base)}/api/v1/products?format=csv&amp;key=YOUR_KEY</code> (keep such a link private). Keep the key on your server, never in a web page or an app.</p>

<h2>Addresses</h2>
<table><tr><th>GET</th><th>What you get</th></tr>
${row(`${esc(base)}/api/v1/products`, 'Every product the shop sells now. Options: <code>in_stock=1</code> only products in stock; <code>section=veg</code> one section (see <code>/sections</code>); <code>barcode=8901234567890</code> by barcode or the shop\'s product code; <code>page=1&amp;per_page=500</code> in pages (up to 2000 a page; without <code>page</code>, everything at once); <code>format=csv</code> a spreadsheet, one row per product.')}
${row(`${esc(base)}/api/v1/products/{id}`, 'One product, by its <code>id</code>.')}
${row(`${esc(base)}/api/v1/stock`, 'Only stock and prices of every product: smaller, for frequent checks. Same options.')}
${row(`${esc(base)}/api/v1/sections`, 'The shop\'s sections (Fresh Vegetables, Fresh Fruits, Atta, Rice, Oil &amp; Dals…) with how many products each has.')}
</table>

<h2>Each product</h2>
<table><tr><th>Field</th><th>Meaning</th></tr>
${row('id', 'The shop\'s number for the product. It never changes: use it to match products.')}
${row('sku', 'The shop\'s product code.')}
${row('barcodes', 'Barcodes of the product: <code>code</code>, <code>qty</code> = how much one barcode is, in the product\'s unit (0.25 = a 250 g pack of a product sold by kg), and <code>text</code>.')}
${row('name, name_ta', 'Name in English, and in Tamil (<code>null</code> when not given).')}
${row('category', 'The shop\'s own category.')}
${row('section', '<code>{key, name, group}</code>: where the product is on the shop\'s own website.')}
${row('unit', '<code>"kg"</code>: sold by weight; every price and the stock are per kg. <code>"piece"</code>: sold by the piece; per piece.')}
${row('price', 'Selling price now for 1 kg or 1 piece, in rupees, GST included, with today\'s offer.')}
${row('regular_price', 'The price without today\'s offer (the same as <code>price</code> when there is no offer).')}
${row('mrp', 'MRP for 1 kg or 1 piece, or <code>null</code> (loose produce has none).')}
${row('offer', '<code>null</code>, or <code>{price, from, to, running_now}</code>: an offer price the shop set, from and to dates in India time (<code>null</code> = no limit).')}
${row('more_prices', 'Other selling prices of the same product (another size, variety or stock with a new MRP): <code>{id, label, price, mrp}</code> each, per kg or per piece.')}
${row('shown_as', 'The price as the shop shows it on its price board: <code>{qty, qty_unit, price, text}</code>, for example ₹10 for 250 g (<code>qty_unit</code> is <code>"g"</code> or <code>"piece"</code>).')}
${row('stock', '<code>{in_stock, qty, unit, counted}</code>. <code>qty</code>: available now (in the shop, less what is held for the shop\'s own online orders), in kg or pieces. <code>counted: false</code>: products the shop has every day and does not count (vegetables, fruits, dairy…): <code>qty</code> is <code>null</code> and <code>in_stock</code> is <code>true</code>.')}
${row('gst', '<code>{type, rate, hsn}</code>. <code>type</code>: <code>taxable</code>, <code>exempt</code>, <code>nil_rated</code>, <code>non_gst</code> or <code>not_set</code>; <code>rate</code> in %.')}
${row('image', 'Full address of the product photo (JPG, PNG or WebP), or <code>null</code>. Please copy photos to your own storage rather than linking to them.')}
${row('image_credit', 'When the photo comes from Open Food Facts, show this credit with it; otherwise <code>null</code>.')}
${row('url', 'The product on the shop\'s own website.')}
${row('updated_at', 'When the product\'s details or price last changed (stock changes are not counted here).')}
</table>

<h2>Example</h2>
<pre><code>${esc(ex)}</code></pre>
<p class="muted">An example to show the shape only: these are not the shop's products or prices.</p>

<h2>Good to know</h2>
<ul>
<li>Prices are in Indian rupees and include GST.</li>
<li>A product that is no longer in the list was removed by the shop or has no price now: take it off your listing.</li>
<li>Fetch the products every 15 to 30 minutes and the stock every 5 minutes. At most 120 requests a minute; more get <code>429</code> with <code>Retry-After</code>.</li>
<li>Send back the <code>ETag</code> of the last answer in <code>If-None-Match</code>: when nothing changed you get <code>304</code> with no body.</li>
<li>Answers are gzip-compressed when you send <code>Accept-Encoding: gzip</code>.</li>
<li>Errors come as <code>{"ok": false, "error": "…"}</code>: <code>401</code> no key, a wrong key or a key the shop removed; <code>404</code> no such product; <code>429</code> too many requests.</li>
<li>Questions about the key or the products: ask the shop.</li>
</ul>
</body></html>`);
}

module.exports = { createKey, listKeys, removeKey, authenticate, keysPage, listProducts, oneProduct, stockList, sectionList, docs, flush,
  _sha: sha, PREFIX };
