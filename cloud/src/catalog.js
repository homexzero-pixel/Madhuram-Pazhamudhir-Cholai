'use strict';
const db = require('./db');
const { paise, milli, rateBp, rs, qtyDb, qtyStr, nowIST, todayIST, UserError } = require('./money');
const { audit } = require('./auth');

const UNITS = ['pcs', 'kg'];
const TAX_CLASSES = ['unset', 'taxable', 'exempt', 'nil', 'nongst'];   // GSTR-1: taxable → B2B / B2C; exempt, nil, nongst → table 8

// Everything the counter needs to bill offline-fast: active items and their barcodes. Cached by the browser
// and refreshed when `version` changes.
async function version() {
  const r = await db.one('SELECT COUNT(*) n, MAX(updated_at) u FROM items WHERE active=1');
  const b = await db.one(`SELECT (SELECT COUNT(*) FROM barcodes) n,
    (SELECT CONCAT(COUNT(*), '.', COALESCE(MAX(id), 0), '.', COALESCE(SUM(price), 0)) FROM item_prices) p`);
  return `${r.n}-${(r.u || '').replace(/\D/g, '')}-${b.n}-${String(b.p || '').replace(/\D/g, '')}-${todayIST()}`;
}

async function counterCatalogue() {
  const items = await db.query(
    `SELECT i.id, i.sku, i.plu, i.name, i.name_ta, i.unit, ${require('./money').PRICE_NOW(todayIST())} price, i.mrp, i.gst_rate, i.tax_class, i.on_hand, c.name cat, i.image
     FROM items i LEFT JOIN categories c ON c.id=i.category_id WHERE i.active=1 ORDER BY i.name`);
  const codes = await db.query('SELECT b.code, b.item_id, b.per FROM barcodes b JOIN items i ON i.id=b.item_id WHERE i.active=1');
  const more = await db.query(`SELECT p.id, p.item_id, p.price, p.mrp, p.label FROM item_prices p JOIN items i ON i.id=p.item_id
    WHERE i.active=1 ORDER BY p.item_id, p.sort, p.id`);
  const sold = new Map((await db.query(`SELECT l.item_id, COUNT(*) n FROM sale_lines l JOIN sales x ON x.id=l.sale_id
    WHERE x.business_date > DATE_SUB(CURDATE(), INTERVAL 30 DAY) GROUP BY l.item_id`)).map((r) => [r.item_id, Number(r.n)]));
  return {
    version: await version(),
    // compact rows: [id, sku, plu, name, name_ta, unit, price, mrp, gst, tax_class, on_hand, category, bills in last 30 days]
    items: items.map((i) => [i.id, i.sku, i.plu || '', i.name, i.name_ta, i.unit, i.price, i.mrp, i.gst_rate, i.tax_class,
      qtyStr(milli(i.on_hand)), i.cat || '', sold.get(i.id) || 0, i.image || '']),
    barcodes: codes.map((b) => [b.code, b.item_id, qtyStr(milli(b.per))]),
    // more selling prices of a product: [item id, price id, price, MRP, name]; billing shows them all to choose from
    prices: more.map((x) => [x.item_id, x.id, x.price, x.mrp, x.label || '']),
  };
}

// Light list of stock for the counters (refreshed every minute): [[id, on_hand], …]
// Offers: a special price between two dates (both optional). Empty price removes the offer.
async function setOffer(data, user) {
  const it = await db.one('SELECT id, name, price, mrp FROM items WHERE id=?', [data.item_id]);
  if (!it) throw new UserError('Product not found.', 404);
  const date = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  let price = data.offer_price === '' || data.offer_price === undefined || data.offer_price === null ? null : paise(data.offer_price, 'offer price');
  if (price === null && data.percent) price = Math.round(paise(it.price) * (100 - Number(data.percent)) / 100);
  if (price !== null && (price <= 0 || (it.price && price >= paise(it.price)))) throw new UserError('The offer price must be below the normal price.');
  const from = date(data.offer_from); const to = date(data.offer_to);
  if (from && to && from > to) throw new UserError('The offer ends before it starts.');
  await db.query('UPDATE items SET offer_price=?, offer_from=?, offer_to=?, updated_at=? WHERE id=?',
    [price === null ? null : rs(price), price === null ? null : from, price === null ? null : to, nowIST(), it.id]);
  await db.bump();                       // the shop's cached lists show the new price at once
  await audit({ user_id: user.id, action: 'offer', summary: price === null ? `${it.name}: offer removed` : `${it.name}: offer ₹${rs(price)} (normal ₹${it.price})${from ? ` from ${from}` : ''}${to ? ` to ${to}` : ''}` });
}
// One discount for a whole category, or for everything (a festival offer). The billing counters and the online shop use it
// on those dates, like any offer. The normal price stays as it is.
async function bulkOffer(data, user) {
  const pct = Number(data.percent);
  if (!(pct >= 1 && pct <= 80)) throw new UserError('Enter the discount: 1 to 80 %.');
  const date = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const from = date(data.offer_from); const to = date(data.offer_to);
  if (!to) throw new UserError('Enter the last day of the offer.');
  if (from && from > to) throw new UserError('The offer ends before it starts.');
  const where = ['active=1', 'price > 0'];
  const args = [];
  if (Number(data.category_id)) { where.push('category_id=?'); args.push(Number(data.category_id)); }
  const r = await db.query(`UPDATE items SET offer_price=ROUND(price * (100 - ?) / 100, 2), offer_from=?, offer_to=?, updated_at=?
    WHERE ${where.join(' AND ')} AND ROUND(price * (100 - ?) / 100, 2) > 0`, [pct, from, to, nowIST(), ...args, pct]);
  await db.bump();
  const cat = Number(data.category_id) ? (await db.one('SELECT name FROM categories WHERE id=?', [Number(data.category_id)]) || {}).name : '';
  await audit({ user_id: user.id, action: 'offer', summary: `${pct}% off on ${cat || 'all products'}${from ? ` from ${from}` : ''} to ${to} (${r.affectedRows} products)` });
  return { count: r.affectedRows };
}
async function clearOffers(data, user) {
  const where = ['offer_price IS NOT NULL'];
  const args = [];
  if (Number(data.category_id)) { where.push('category_id=?'); args.push(Number(data.category_id)); }
  const r = await db.query(`UPDATE items SET offer_price=NULL, offer_from=NULL, offer_to=NULL, updated_at=? WHERE ${where.join(' AND ')}`, [nowIST(), ...args]);
  await db.bump();
  await audit({ user_id: user.id, action: 'offer', summary: `Offers removed on ${r.affectedRows} products` });
  return { count: r.affectedRows };
}
async function offers() {
  const t = todayIST();
  return db.query(`SELECT i.id, i.name, i.unit, i.price, i.mrp, i.offer_price, i.offer_from, i.offer_to,
      IF('${t}' BETWEEN COALESCE(i.offer_from,'2000-01-01') AND COALESCE(i.offer_to,'2999-12-31'), 'running', IF(i.offer_from > '${t}', 'upcoming', 'ended')) state
    FROM items i WHERE i.offer_price IS NOT NULL ORDER BY state DESC, i.name`);
}
// A barcode for a product that has none (shop-packed goods): 13 digits starting 29, with a valid check digit.
async function internalBarcode(itemId, user) {
  const it = await db.one('SELECT id, name FROM items WHERE id=?', [itemId]);
  if (!it) throw new UserError('Product not found.', 404);
  const have = await db.one("SELECT code FROM barcodes WHERE item_id=? AND code REGEXP '^[0-9]{8,13}$' ORDER BY LENGTH(code) DESC LIMIT 1", [it.id]);
  if (have) return have.code;
  const body = `29${String(it.id).padStart(10, '0')}`;
  const sum = [...body].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
  const code = body + ((10 - (sum % 10)) % 10);
  await db.query('INSERT IGNORE INTO barcodes (code, item_id, per) VALUES (?,?,1)', [code, it.id]);
  await db.query('UPDATE items SET updated_at=? WHERE id=?', [nowIST(), it.id]);
  await audit({ user_id: user.id, action: 'barcode', summary: `Shop barcode ${code} for ${it.name}` });
  return code;
}

// The barcode printed on a sticker (Daily tools → Barcode labels). A weighed product packed in a fixed weight (250 g)
// gets its own pack barcode, so scanning the sticker at the counter bills that weight. A barcode typed on the sticker is
// linked to the product when it is free; one used by another product is refused.
async function labelBarcode(itemId, { code, grams } = {}, user) {
  const it = await db.one('SELECT id, name, unit FROM items WHERE id=?', [Number(itemId)]);
  if (!it) throw new UserError('Product not found.', 404);
  const g = Math.round(Number(grams) || 0);
  const per = it.unit === 'kg' && g > 0 && g !== 1000 ? (g / 1000).toFixed(3) : '1';
  let c = String(code || '').trim();
  if (c && !/^[0-9A-Za-z\-]{1,32}$/.test(c)) throw new UserError(`Barcode '${c}' should be 1–32 letters or digits.`);
  if (!c && per !== '1') {                 // 28 + product + grams + check digit
    if (g > 99999) throw new UserError('Weight is too large for a pack barcode.');
    const body = `28${String(it.id).padStart(6, '0')}${String(g).padStart(4, '0')}`.slice(0, 12);
    const sum = [...body].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
    c = body + ((10 - (sum % 10)) % 10);
  }
  if (!c) return { code: await internalBarcode(it.id, user), per: '1' };
  const have = await db.one('SELECT item_id, per FROM barcodes WHERE code=?', [c]);
  if (have && have.item_id !== it.id) {
    const other = await db.one('SELECT name FROM items WHERE id=?', [have.item_id]);
    throw new UserError(`Barcode ${c} belongs to ${other ? other.name : 'another product'}.`);
  }
  if (!have) {
    await db.query('INSERT INTO barcodes (code, item_id, per) VALUES (?,?,?)', [c, it.id, per]);
    await db.query('UPDATE items SET updated_at=? WHERE id=?', [nowIST(), it.id]);
    await audit({ user_id: user.id, action: 'barcode', summary: `Sticker barcode ${c} for ${it.name}${per !== '1' ? ` (${g} g pack)` : ''}` });
  }
  return { code: c, per: have ? String(have.per) : per };
}

async function stockNow() {
  return (await db.query('SELECT id, on_hand FROM items WHERE active=1')).map((r) => [r.id, qtyStr(milli(r.on_hand))]);
}

// Stock count: set the stock to what is really on the shelf (adds or removes the difference, with a reason).
async function setCount(data, user) {
  const count = milli(data.count, 'counted quantity');
  if (count === null || count < 0) throw new UserError('Enter the quantity counted on the shelf.');
  const it = await db.one('SELECT id, name, unit, on_hand, cost FROM items WHERE id=?', [data.item_id]);
  if (!it) throw new UserError('Product not found.', 404);
  if (it.unit === 'pcs' && count % 1000) throw new UserError('This product is counted in pieces: enter a whole number.');
  const diff = count - milli(it.on_hand);
  if (!diff) return qtyStr(count);
  await db.tx(async (q) => {
    if (diff > 0) await receiveIn(q, { item_id: it.id, qty: diff, unit_cost: Math.round(Number(it.cost) * 100), ref: 'Stock count', user, kind: 'count' });
    else await issue(q, { id: it.id, name: it.name, unit: it.unit, cost: it.cost }, -diff, { kind: 'count', ref: 'Stock count', reason: 'Counted less on the shelf', user });
    await audit({ user_id: user.id, action: 'stock_count', summary: `${it.name}: stock ${qtyStr(milli(it.on_hand))} → ${qtyStr(count)} ${it.unit} (count)` }, q);
  });
  return qtyStr(count);
}

async function search({ q = '', status = 'all', limit = 50, offset = 0 }) {
  const where = [];
  const args = [];
  q = String(q).trim().slice(0, 60);
  if (q) {
    where.push('(i.name LIKE ? OR i.name_ta LIKE ? OR i.sku = ? OR i.plu = ? OR i.id IN (SELECT item_id FROM barcodes WHERE code = ?))');
    args.push(`%${q}%`, `%${q}%`, q, q, q);
  }
  if (status === 'active') where.push('i.active=1');
  if (status === 'inactive') where.push('i.active=0');
  if (status === 'low') where.push('i.active=1 AND i.on_hand <= i.reorder_level');
  if (status === 'alert') where.push('i.active=1 AND i.reorder_level > 0 AND i.on_hand <= i.reorder_level');   // below the low stock alert
  if (status === 'out') where.push('i.active=1 AND i.price IS NOT NULL AND i.on_hand <= 0');
  if (status === 'noprice') where.push('i.price IS NULL');
  if (status === 'nophoto') where.push('i.active=1 AND i.image IS NULL');
  const sql = `SELECT i.*, c.name cat, (SELECT GROUP_CONCAT(code) FROM barcodes WHERE item_id=i.id) codes,
       (SELECT GROUP_CONCAT(price ORDER BY sort, id) FROM item_prices WHERE item_id=i.id) more
     FROM items i LEFT JOIN categories c ON c.id=i.category_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY ${status === 'nophoto' ? `(SELECT COUNT(*) FROM sale_lines l JOIN sales x ON x.id=l.sale_id WHERE l.item_id=i.id
       AND x.business_date > DATE_SUB(CURDATE(), INTERVAL 60 DAY)) DESC, i.on_hand > 0 DESC,` : ''}
       ${['alert', 'out'].includes(status) ? 'COALESCE((SELECT sold_30d FROM item_stats WHERE item_id=i.id), 0) DESC,' : ''} i.active DESC, i.name LIMIT ? OFFSET ?`;
  const rows = await db.query(sql, [...args, Math.min(Number(limit) || 50, 200), Number(offset) || 0]);
  const total = (await db.one(`SELECT COUNT(*) n FROM items i ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`, args)).n;
  return { total: Number(total), items: rows.map(itemOut) };
}

function itemOut(i) {
  return {
    id: i.id, sku: i.sku, plu: i.plu || '', name: i.name, name_ta: i.name_ta, unit: i.unit, price: i.price, mrp: i.mrp,
    cost: i.cost, gst_rate: i.gst_rate, tax_class: i.tax_class, hsn: i.hsn, reorder_level: qtyStr(milli(i.reorder_level)),
    on_hand: qtyStr(milli(i.on_hand)), active: !!i.active, cat: i.cat || '', codes: i.codes ? String(i.codes).split(',') : [],
    image: i.image ? `/img/p/${i.image}` : null, image_source: i.image_source || null,
    offer_price: i.offer_price, offer_from: i.offer_from, offer_to: i.offer_to, shop_section: i.shop_section || '',
    more_prices: i.more ? String(i.more).split(',') : [],
  };
}

async function get(id) {
  const i = await db.one(`SELECT i.*, c.name cat, (SELECT GROUP_CONCAT(code) FROM barcodes WHERE item_id=i.id) codes
    FROM items i LEFT JOIN categories c ON c.id=i.category_id WHERE i.id=?`, [id]);
  if (!i) throw new UserError('Product not found.', 404);
  const prices = await db.query('SELECT id, price, mrp, label FROM item_prices WHERE item_id=? ORDER BY sort, id', [i.id]);
  return { ...itemOut({ ...i, more: prices.map((x) => x.price).join(',') }), prices: prices.map((x) => ({ id: x.id, price: x.price, mrp: x.mrp, label: x.label })) };
}

// More selling prices sent by the Products page: [{ id (kept when edited), price, mrp, label }]. Empty rows are left out.
const MAX_PRICES = 8;                         // with the product's own price: 9, chosen with keys 1 to 9 at billing
function cleanPrices(list, price, mrp) {
  if (!Array.isArray(list)) throw new UserError('The list of selling prices is not right. Reload the page.');
  const out = [];
  const seen = new Set([`${price}|${mrp}`]);
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const label = String(x.label || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const empty = (v) => v === undefined || v === null || String(v).trim() === '';
    if (empty(x.price) && empty(x.mrp) && !label) continue;
    const n = out.length + 2;
    if (empty(x.price)) throw new UserError(`Type selling price ${n}.`);
    const p = paise(x.price, `selling price ${n}`);
    if (p === null || p <= 0) throw new UserError(`Selling price ${n} must be more than zero.`);
    const m = empty(x.mrp) ? null : paise(x.mrp, `MRP of price ${n}`);
    if (m !== null && m <= 0) throw new UserError(`MRP of price ${n} must be more than zero.`);
    if (m !== null && p > m) throw new UserError(`Selling price ${n} (₹${rs(p)}) is more than its MRP ₹${rs(m)}.`);
    if (m === null && mrp !== null && p > mrp) throw new UserError(`Selling price ${n} (₹${rs(p)}) is more than the MRP ₹${rs(mrp)}. Type its own MRP.`);
    const key = `${p}|${m === null ? mrp : m}`;
    if (seen.has(key)) throw new UserError(`Selling price ${n} (₹${rs(p)}) is the same as another price of this product.`);
    seen.add(key);
    out.push({ id: Number(x.id) || 0, price: p, mrp: m, label });
  }
  if (out.length > MAX_PRICES) throw new UserError(`Up to ${MAX_PRICES + 1} selling prices for one product.`);
  return out;
}
const priceText = (x) => `₹${Number(x.price).toFixed(2)}${x.mrp !== null && x.mrp !== undefined ? ` (MRP ₹${Number(x.mrp).toFixed(2)})` : ''}${x.label ? ` ${x.label}` : ''}`;

async function categoryId(q, name) {
  name = String(name || '').trim().slice(0, 60);
  if (!name) return null;
  await q('INSERT IGNORE INTO categories (name) VALUES (?)', [name]);
  return (await q('SELECT id FROM categories WHERE name=?', [name]))[0].id;
}

async function nextSku(q) {
  await q("INSERT INTO sequences (k, last) VALUES ('sku', 1) ON DUPLICATE KEY UPDATE last=LAST_INSERT_ID(last+1)");
  const r = (await q('SELECT last FROM sequences WHERE k=?', ['sku']))[0];
  return `NEW${String(r.last).padStart(5, '0')}`;
}

function cleanCode(code) {
  code = String(code || '').trim();
  if (code && !/^[0-9A-Za-z\-]{1,32}$/.test(code)) throw new UserError(`Barcode '${code}' should be 1–32 letters or digits.`);
  return code;
}

// Create or update a product. Used by the Products page and by "Quick add" at the counter (unknown barcode).
async function save(data, user) {
  const name = String(data.name || '').trim().slice(0, 160);
  if (!name) throw new UserError('Enter the product name.');
  const unit = UNITS.includes(data.unit) ? data.unit : 'pcs';
  const price = paise(data.price, 'price');
  const mrp = paise(data.mrp, 'MRP');
  if (price !== null && price < 0) throw new UserError('Price cannot be negative.');
  if (mrp !== null && price !== null && price > mrp) throw new UserError('Selling price is more than MRP.');
  let gst = rateBp(data.gst_rate);
  if (![0, 25, 300, 500, 1200, 1800, 2800, 4000].includes(gst)) throw new UserError('GST rate should be 0, 0.25, 3, 5, 12, 18, 28 or 40.');
  let taxClass = TAX_CLASSES.includes(data.tax_class) ? data.tax_class : (gst > 0 ? 'taxable' : 'unset');
  let hsn = String(data.hsn || '').replace(/\D/g, '').slice(0, 8);
  // GST (rate, type, HSN) is the owner's: a product staff add gets "Not set yet" for the owner to fill in, and staff cannot change it
  const ownGst = require('./auth').can(user, 'gst');
  if (!ownGst && !Number(data.id)) { gst = 0; taxClass = 'unset'; hsn = ''; }
  // a new or changed HSN must be one the GST portal takes (GSTR-1 table 12); an HSN already saved is left as it is
  if (ownGst && hsn) {
    const before = Number(data.id) ? await db.one('SELECT hsn FROM items WHERE id=?', [Number(data.id)]) : null;
    if (!before || String(before.hsn || '') !== hsn) {
      const gstMod = require('./gst');
      const why = gstMod.hsnProblem(hsn, (await gstMod.prefs()).hsn_digits);
      if (why) throw new UserError(`HSN ${hsn}: ${why}. Pick it from the list under the HSN box, or leave it empty for now.`);
    }
  }
  const active = data.active === undefined ? price !== null : !!data.active;
  if (active && price === null) throw new UserError('Enter a selling price before the product can be sold.');
  const plu = String(data.plu || '').trim() || null;
  if (plu && !/^\d{1,8}$/.test(plu)) throw new UserError('PLU should be up to 8 digits.');
  const codes = [].concat(data.codes || data.barcode || []).map(cleanCode).filter(Boolean);
  const opening = milli(data.opening_qty) || 0;
  if (opening < 0) throw new UserError('Opening stock cannot be negative.');
  if (unit === 'pcs' && opening % 1000) throw new UserError('Opening stock for a piece item must be a whole number.');
  const more = data.prices === undefined ? null : cleanPrices(data.prices, price, mrp);
  if (more && more.length && price === null) throw new UserError('Type the first selling price before adding more.');

  return db.tx(async (q) => {
    const now = nowIST();
    const cat = await categoryId(q, data.cat);
    const fields = [name, String(data.name_ta || '').trim().slice(0, 160), cat, unit, price === null ? null : rs(price),
      mrp === null ? null : rs(mrp), rs(gst), taxClass, hsn,
      qtyDb(milli(data.reorder_level) || 0), active ? 1 : 0, plu, now];
    let id = Number(data.id) || 0;
    try {
      if (id) {
        const old = await q.one('SELECT * FROM items WHERE id=? FOR UPDATE', [id]);
        if (!old) throw new UserError('Product not found.', 404);
        if (!ownGst) {                         // GST fields left out (staff screens) keep the owner's; different ones are refused
          if ((data.gst_rate !== undefined && rateBp(data.gst_rate) !== rateBp(old.gst_rate))
            || (data.tax_class !== undefined && data.tax_class !== old.tax_class)
            || (data.hsn !== undefined && String(data.hsn).replace(/\D/g, '').slice(0, 8) !== String(old.hsn || ''))) {
            throw new UserError('Only the owner can change GST (rate, type or HSN).', 403);
          }
          [fields[6], fields[7], fields[8]] = [old.gst_rate, old.tax_class, old.hsn || ''];
        }
        await q(`UPDATE items SET name=?, name_ta=?, category_id=?, unit=?, price=?, mrp=?, gst_rate=?, tax_class=?, hsn=?,
          reorder_level=?, active=?, plu=?, updated_at=? WHERE id=?`, [...fields, id]);
        if (old.price !== fields[4]) {
          await q('UPDATE items SET price_at=? WHERE id=?', [nowIST(), id]);
          await audit({ user_id: user.id, action: 'price_change', summary: `${name}: ₹${old.price ?? '-'} → ₹${fields[4] ?? '-'}` }, q);
        }
        const cost = data.cost === undefined || String(data.cost).trim() === '' ? null : paise(data.cost, 'buying price');
        if (cost !== null) {                     // the buying price per kg / piece, for profit
          if (cost < 0) throw new UserError('Buying price cannot be negative.');
          if (rs(cost) !== Number(old.cost || 0).toFixed(2)) {
            await q('UPDATE items SET cost=? WHERE id=?', [rs(cost), id]);
            await audit({ user_id: user.id, action: 'cost_change', summary: `${name}: buying price ₹${Number(old.cost || 0).toFixed(2)} → ₹${rs(cost)}` }, q);
          }
        }
      } else {
        const sku = await nextSku(q);
        const r = await q(`INSERT INTO items (name, name_ta, category_id, unit, price, mrp, gst_rate, tax_class, hsn, reorder_level, active,
          plu, updated_at, sku, cost, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [...fields, sku, rs(paise(data.cost) || 0), now]);
        id = r.insertId;
        await q('UPDATE items SET price_at=? WHERE id=?', [now, id]);       // a new product shows on the Price board today
        await audit({ user_id: user.id, action: 'product_add', summary: `${sku} ${name} added at ₹${fields[4] ?? '-'}` }, q);
      }
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new UserError(`PLU ${plu} is already used by another product.`);
      throw err;
    }
    for (const code of codes) {
      const other = await q.one('SELECT b.item_id, i.name FROM barcodes b JOIN items i ON i.id=b.item_id WHERE b.code=?', [code]);
      if (other && other.item_id !== id) throw new UserError(`Barcode ${code} already belongs to "${other.name}".`);
      if (!other) await q('INSERT INTO barcodes (code, item_id, per) VALUES (?,?,1)', [code, id]);
    }
    if (data.codes !== undefined) {         // the Products page sends the full list: drop codes that were removed
      const keep = codes.length ? codes : ['\u0000'];
      await q(`DELETE FROM barcodes WHERE item_id=? AND code NOT IN (${keep.map(() => '?').join(',')})`, [id, ...keep]);
    }
    if (more) {                              // more selling prices: edited ones keep their number, removed ones go
      const old = await q('SELECT id, price, mrp, label FROM item_prices WHERE item_id=? ORDER BY sort, id', [id]);
      const keep = new Set();
      for (const [n, x] of more.entries()) {
        const row = [rs(x.price), x.mrp === null ? null : rs(x.mrp), x.label, n];
        if (x.id && old.some((o) => o.id === x.id && !keep.has(o.id))) {
          await q('UPDATE item_prices SET price=?, mrp=?, label=?, sort=? WHERE id=?', [...row, x.id]);
          keep.add(x.id);
        } else {
          keep.add((await q('INSERT INTO item_prices (item_id, price, mrp, label, sort) VALUES (?,?,?,?,?)', [id, ...row])).insertId);
        }
      }
      const gone = old.filter((o) => !keep.has(o.id)).map((o) => o.id);
      if (gone.length) await q(`DELETE FROM item_prices WHERE id IN (${gone.map(() => '?').join(',')})`, gone);
      const before = old.map(priceText).join(', ');
      const after = more.map((x) => priceText({ price: rs(x.price), mrp: x.mrp === null ? null : rs(x.mrp), label: x.label })).join(', ');
      if (before !== after) {
        await audit({ user_id: user.id, action: 'price_change', summary: `${name}: more selling prices ${before || 'none'} → ${after || 'none'}` }, q);
      }
    }
    if (data.shop_section !== undefined) {   // the online-shop section the owner chose ('' = worked out from the name)
      const sec = require('./sections').KEYS.has(data.shop_section) ? data.shop_section : null;
      await q('UPDATE items SET shop_section=? WHERE id=?', [sec, id]);
      require('./sections').reset();
    }
    if (opening > 0) {
      await receiveIn(q, { item_id: id, qty: opening, unit_cost: paise(data.cost) || 0, ref: 'Opening stock', user });
    }
    return id;
  });
}

// Add stock as a new lot (goods received, opening stock). Runs inside an open transaction.
async function receiveIn(q, { item_id, qty, unit_cost = 0, expiry = null, batch = '', ref = '', user, kind = 'receive' }) {
  const now = nowIST();
  // Stock that was sold before it was entered (setting "allow billing without stock") is settled first.
  let rest = qty;
  const shorts = await q("SELECT id, qty FROM lots WHERE item_id=? AND status='short' AND qty < 0 ORDER BY id FOR UPDATE", [item_id]);
  for (const sh of shorts) {
    if (!rest) break;
    const settle = Math.min(rest, -milli(sh.qty));
    rest -= settle;
    await q('UPDATE lots SET qty = qty + ? WHERE id=?', [qtyDb(settle), sh.id]);
    await q(`INSERT INTO stock_moves (at, item_id, lot_id, kind, qty, unit_cost, ref, reason, user_id) VALUES (?,?,?,?,?,?,?,?,?)`,
      [now, item_id, sh.id, kind, qtyDb(settle), (unit_cost / 100).toFixed(4), ref, 'Covers stock sold before it was entered', user ? user.id : null]);
  }
  let lotId = null;
  if (rest > 0) {
    const lot = await q(`INSERT INTO lots (item_id, qty, received, unit_cost, expiry, batch, ref, created_at)
      VALUES (?,?,?,?,?,?,?,?)`, [item_id, qtyDb(rest), qtyDb(rest), (unit_cost / 100).toFixed(4), expiry || null, batch, ref, now]);
    lotId = lot.insertId;
    await q(`INSERT INTO stock_moves (at, item_id, lot_id, kind, qty, unit_cost, ref, user_id) VALUES (?,?,?,?,?,?,?,?)`,
      [now, item_id, lotId, kind, qtyDb(rest), (unit_cost / 100).toFixed(4), ref, user ? user.id : null]);
  }
  await q('UPDATE items SET on_hand = on_hand + ?, cost = IF(? > 0, ?, cost) WHERE id=?',
    [qtyDb(qty), unit_cost, (unit_cost / 100).toFixed(4), item_id]);
  return lotId;
}

async function receive(data, user) {
  const qty = milli(data.qty, 'quantity');
  if (!qty || qty <= 0) throw new UserError('Enter the quantity received.');
  const cost = paise(data.cost, 'cost') || 0;
  if (cost < 0) throw new UserError('Cost cannot be negative.');
  const expiry = data.expiry ? String(data.expiry).slice(0, 10) : null;
  if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) throw new UserError('Expiry date is not valid.');
  return db.tx(async (q) => {
    const item = await q.one('SELECT id, name, unit FROM items WHERE id=? FOR UPDATE', [data.item_id]);
    if (!item) throw new UserError('Product not found.', 404);
    if (item.unit === 'pcs' && qty % 1000) throw new UserError('This product is counted in pieces: enter a whole number.');
    await receiveIn(q, { item_id: item.id, qty, unit_cost: cost, expiry, batch: String(data.batch || '').slice(0, 40),
      ref: String(data.ref || 'Goods received').slice(0, 60), user });
    await audit({ user_id: user.id, action: 'stock_in', summary: `${item.name}: +${qtyStr(qty)} ${item.unit} (${data.ref || 'received'})` }, q);
    return (await q.one('SELECT on_hand FROM items WHERE id=?', [item.id])).on_hand;
  });
}

// Remove damaged / expired stock (FEFO) with a reason.
async function writeOff(data, user) {
  const qty = milli(data.qty, 'quantity');
  const reason = String(data.reason || '').trim();
  if (!qty || qty <= 0) throw new UserError('Enter the quantity.');
  if (reason.length < 3) throw new UserError('Write the reason (damaged, expired, …).');
  return db.tx(async (q) => {
    const item = await q.one('SELECT id, name, unit FROM items WHERE id=? FOR UPDATE', [data.item_id]);
    if (!item) throw new UserError('Product not found.', 404);
    await issue(q, item, qty, { kind: 'write_off', ref: 'Write-off', reason, user });
    await audit({ user_id: user.id, action: 'write_off', summary: `${item.name}: −${qtyStr(qty)} ${item.unit} – ${reason}` }, q);
  });
}

// Take stock out of the sellable lots, earliest expiry first. Returns [{lot_id, qty, unit_cost}]. Inside a transaction.
async function issue(q, item, qty, { kind, ref, reason = '', user }) {
  const lots = await q(`SELECT id, qty, unit_cost FROM lots WHERE item_id=? AND status='sellable' AND qty > 0
    ORDER BY expiry IS NULL, expiry, id FOR UPDATE`, [item.id]);
  const have = lots.reduce((s, l) => s + milli(l.qty), 0);
  // A product in the customer's hand is sold even if the stock was never entered; stock then stays at 0 (never minus).
  if (have < qty && kind !== 'sale') {
    throw new UserError(`Not enough stock of ${item.name}: need ${qtyStr(qty)}, in stock ${qtyStr(have)} ${item.unit}. ` +
      'Receive the stock first (Products → Stock in).', 409);
  }
  const taken = [];
  let left = qty;
  const now = nowIST();
  for (const lot of lots) {
    if (!left) break;
    const take = Math.min(left, milli(lot.qty));
    left -= take;
    await q('UPDATE lots SET qty = qty - ? WHERE id=?', [qtyDb(take), lot.id]);
    await q(`INSERT INTO stock_moves (at, item_id, lot_id, kind, qty, unit_cost, ref, reason, user_id) VALUES (?,?,?,?,?,?,?,?,?)`,
      [now, item.id, lot.id, kind, qtyDb(-take), lot.unit_cost, ref, reason.slice(0, 200), user ? user.id : null]);
    taken.push({ lot_id: lot.id, qty: take, unit_cost: lot.unit_cost });
  }
  if (left > 0) {          // sold with no stock entered: recorded (for reports) on a zero "not entered" lot; stock stays at 0
    let sh = (await q("SELECT id FROM lots WHERE item_id=? AND status='short' ORDER BY id LIMIT 1 FOR UPDATE", [item.id]))[0];
    if (!sh) {
      sh = { id: (await q(`INSERT INTO lots (item_id, qty, received, unit_cost, status, ref, created_at) VALUES (?,0,0,?,'short','Sold without stock entry',?)`,
        [item.id, item.cost || 0, now])).insertId };
    }
    await q(`INSERT INTO stock_moves (at, item_id, lot_id, kind, qty, unit_cost, ref, reason, user_id) VALUES (?,?,?,?,?,?,?,?,?)`,
      [now, item.id, sh.id, kind, qtyDb(-left), item.cost || 0, ref, 'Sold when stock showed 0', user ? user.id : null]);
    taken.push({ lot_id: sh.id, qty: left, unit_cost: String(item.cost || 0) });
  }
  await q('UPDATE items SET on_hand = GREATEST(on_hand - ?, 0) WHERE id=?', [qtyDb(qty), item.id]);
  return taken;
}

async function moves(itemId) {
  return db.query(`SELECT m.at, m.kind, m.qty, m.ref, m.reason, u.name who FROM stock_moves m LEFT JOIN users u ON u.id=m.user_id
    WHERE m.item_id=? ORDER BY m.id DESC LIMIT 50`, [itemId]);
}

// ------------------------------------------------------------------ CSV import (starter catalogue or the owner's own list)
function parseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

const HEADERS = {
  sku: ['sku', 'product code', 'product_code', 'code'], name: ['product name', 'product_name', 'name'], name_ta: ['tamil name', 'name_ta'],
  cat: ['category'], unit: ['sale unit', 'unit'], barcode: ['pack barcode', 'barcode', 'barcodes'], mrp: ['mrp inr', 'mrp'],
  price: ['selling price inr', 'price', 'selling price', 'selling_price'], hsn: ['hsn', 'hsn code', 'hsn_code'], gst: ['gst rate', 'gst', 'gst %'],
  cost: ['cost', 'purchase cost', 'cost price'], reorder: ['reorder level', 'reorder_level'], plu: ['plu'],
};

// Products from a CSV file. One row per product; several barcodes can go in one cell, separated by | , ; or spaces.
// Rows with an SKU / product code that already exists are updated. Products with a selling price start selling at once.
async function importCsv(text, user) {
  const ownGst = require('./auth').can(user, 'gst');
  const rows = parseCsv(text);
  if (rows.length < 2) throw new UserError('The file has no product rows.');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = {};
  for (const [k, names] of Object.entries(HEADERS)) col[k] = head.findIndex((h) => names.includes(h));
  if (col.name < 0) throw new UserError('The first row must have a "Product name" (or "Name") column.');
  const errors = [];
  let created = 0;
  let updated = 0;
  let barcodes = 0;
  const cell = (r, k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
  await db.tx(async (q) => {
    const cats = new Map();
    for (const r of rows.slice(1)) {
      const c = cell(r, 'cat').slice(0, 60);
      if (c && !cats.has(c)) cats.set(c, await categoryId(q, c));
    }
    const usedPlu = new Map((await q('SELECT plu, sku FROM items WHERE plu IS NOT NULL')).map((x) => [x.plu, x.sku]));
    const now = nowIST();
    const batch = [];
    const codes = [];
    const seenSku = new Set();
    for (const [n, r] of rows.slice(1).entries()) {
      try {
        const name = cell(r, 'name').slice(0, 160);
        if (!name) continue;
        const price = paise(cell(r, 'price'));
        const mrp = paise(cell(r, 'mrp'));
        const cost = paise(cell(r, 'cost')) || 0;
        const gstRaw = ownGst ? cell(r, 'gst').replace('%', '') : '';
        const gst = gstRaw ? rateBp(gstRaw) : 0;
        const unit = /^(kg|kgs|kilo)/i.test(cell(r, 'unit')) ? 'kg' : 'pcs';
        let sku = cell(r, 'sku').slice(0, 20);
        if (!sku) sku = await nextSku(q);
        if (seenSku.has(sku)) { errors.push(`Row ${n + 2}: product code ${sku} appears twice – the second row is skipped.`); continue; }
        seenSku.add(sku);
        let plu = cell(r, 'plu').replace(/\D/g, '').slice(0, 8) || null;
        if (plu && usedPlu.has(plu) && usedPlu.get(plu) !== sku) { errors.push(`Row ${n + 2}: PLU ${plu} is already used – left empty.`); plu = null; }
        if (plu) usedPlu.set(plu, sku);
        const active = price !== null && price > 0 ? 1 : 0;
        batch.push([sku, name, cell(r, 'name_ta').slice(0, 160), cats.get(cell(r, 'cat').slice(0, 60)) || null, unit,
          price === null ? null : rs(price), mrp === null || mrp === 0 ? null : rs(mrp), rs(gst), gst > 0 ? 'taxable' : 'unset',
          ownGst ? cell(r, 'hsn').replace(/\D/g, '').slice(0, 8) : '', active, now, (cost / 100).toFixed(4), qtyDb(milli(cell(r, 'reorder') || '0') || 0), plu, now]);
        for (const code of cell(r, 'barcode').split(/[|,;\s]+/).filter(Boolean)) {
          try { codes.push([cleanCode(code), sku]); } catch (e) { errors.push(`Row ${n + 2}: ${e.message}`); }
        }
      } catch (err) {
        if (!err.expose) throw err;
        errors.push(`Row ${n + 2}: ${err.message}`);
      }
    }
    for (let i = 0; i < batch.length; i += 500) {
      const part = batch.slice(i, i + 500);
      const known = (await q('SELECT COUNT(*) n FROM items WHERE sku IN (?)', [part.map((x) => x[0])]))[0];
      await q(`INSERT INTO items (sku, name, name_ta, category_id, unit, price, mrp, gst_rate, tax_class, hsn, active, updated_at, cost, reorder_level, plu, created_at)
        VALUES ? ON DUPLICATE KEY UPDATE name=VALUES(name), name_ta=IF(VALUES(name_ta)='', name_ta, VALUES(name_ta)),
        category_id=COALESCE(VALUES(category_id), category_id), unit=VALUES(unit), price=COALESCE(VALUES(price), price),
        mrp=COALESCE(VALUES(mrp), mrp), gst_rate=IF(VALUES(tax_class)='taxable', VALUES(gst_rate), gst_rate),
        tax_class=IF(VALUES(tax_class)='taxable', 'taxable', tax_class), hsn=IF(VALUES(hsn)='', hsn, VALUES(hsn)),
        active=IF(VALUES(active)=1, 1, active), cost=IF(VALUES(cost) > 0, VALUES(cost), cost),
        reorder_level=IF(VALUES(reorder_level) > 0, VALUES(reorder_level), reorder_level), plu=COALESCE(VALUES(plu), plu),
        updated_at=VALUES(updated_at)`, [part]);
      updated += Number(known.n);
      created += part.length - Number(known.n);
    }
    for (let i = 0; i < codes.length; i += 500) {
      const part = codes.slice(i, i + 500);
      const r = await q(`INSERT IGNORE INTO barcodes (code, item_id, per) SELECT x.code, i.id, 1 FROM items i JOIN (${
        part.map(() => 'SELECT ? code, ? sku').join(' UNION ALL ')}) x ON x.sku=i.sku`, part.flat());
      barcodes += r.affectedRows;
    }
    if (codes.length > barcodes) errors.push(`${codes.length - barcodes} barcodes were already linked to a product and were left as they are.`);
    await audit({ user_id: user.id, action: 'import', summary: `Imported products: ${created} new, ${updated} updated, ${barcodes} barcodes` }, q);
  });
  return { created, updated, barcodes, errors: errors.slice(0, 50) };
}

module.exports = { labelBarcode, bulkOffer, clearOffers, setOffer, offers, internalBarcode, stockNow, setCount, counterCatalogue, version, search, get, save, receive, receiveIn, writeOff, issue, moves, importCsv, parseCsv,
  categoryId, UNITS };
