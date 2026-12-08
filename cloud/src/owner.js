'use strict';
// Owner tools: today's prices, buy list, loss watch, the day on one WhatsApp message.
const db = require('./db');
const settings = require('./settings');
const reports = require('./reports');
const { audit } = require('./auth');
const { paise, milli, rs, qtyStr, qtyDb, nowIST, todayIST, UserError } = require('./money');

const inr = (p) => {
  const s = rs(Math.abs(p));
  let [w, f] = s.split('.');
  if (w.length > 3) w = `${w.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${w.slice(-3)}`;
  return `${p < 0 ? '-' : ''}₹${w}.${f}`;
};

// ------------------------------------------------------------------ today's prices (fruit & vegetable rates change every morning)
// The first list (no category, nothing searched): loose items sold by weight, and the fruit and vegetables sold by the piece.
const FRESH = ['veg', 'fruits', 'exotics'];
async function priceList({ cat = '', q = '', board = '' } = {}) {
  const sections = require('./sections');
  const where = ["i.sku <> 'DELIVERY'", 'i.active=1'];       // removed products are not listed
  const args = [];
  if (cat) { where.push('c.name=?'); args.push(cat); } else if (!q) {
    const fresh = new Set();
    for (const k of FRESH) for (const id of await sections.idsOf(k)) fresh.add(id);
    // the Price board also lists every product whose price was added or changed today, whatever its section
    where.push(board ? "(i.unit='kg' OR i.id IN (?) OR i.price_at >= ?)" : "(i.unit='kg' OR i.id IN (?))"); args.push(sections.inList(fresh));
    if (board) args.push(`${todayIST()} 00:00:00`);
  }
  if (q) { where.push('(i.name LIKE ? OR i.name_ta LIKE ? OR i.sku=? OR i.id IN (SELECT item_id FROM barcodes WHERE code=?))'); args.push(`%${q}%`, `%${q}%`, q, q); }
  const today = todayIST();
  const items = await db.query(`SELECT i.id, i.name, i.name_ta, i.unit, i.price, i.mrp, i.on_hand, i.reserved, i.active, c.name cat,
      i.show_per_g, i.show_per_pcs, i.board_price, (i.price_at >= '${todayIST()} 00:00:00') changed_today,
      IF(i.offer_price IS NOT NULL AND ? BETWEEN COALESCE(i.offer_from, '2000-01-01') AND COALESCE(i.offer_to, '2999-12-31'), i.offer_price, NULL) offer
    FROM items i LEFT JOIN categories c ON c.id=i.category_id WHERE ${where.join(' AND ')} ORDER BY ${board ? 'changed_today DESC, ' : ''}c.name, i.name LIMIT 600`, [today, ...args]);
  const cats = await db.query(`SELECT DISTINCT c.name FROM categories c JOIN items i ON i.category_id=c.id WHERE i.active=1 ORDER BY c.name`);
  const always = await sections.alwaysIds();         // vegetables, fruits, dairy: online with a price alone (no stock count needed)
  // the product's other selling prices (Products → Add another selling price), changed here too and shown on the Price board
  const more = new Map();
  if (items.length) {
    for (const x of await db.query(`SELECT id, item_id, price, mrp, label FROM item_prices WHERE item_id IN (?) ORDER BY item_id, sort, id`, [items.map((i) => i.id)])) {
      if (!more.has(x.item_id)) more.set(x.item_id, []);
      more.get(x.item_id).push({ id: x.id, price: x.price, mrp: x.mrp, label: x.label || '' });
    }
  }
  return { items: items.map(({ reserved, show_per_g: perG, show_per_pcs: perPcs, board_price: bp, ...i }) => {
    const prices = more.get(i.id) || [];
    return { ...i, on_hand: qtyStr(milli(i.on_hand)), always: always.has(i.id),
      online: !!(i.active && Number(i.price) > 0 && (always.has(i.id) || milli(i.on_hand) - milli(reserved) > 0)),
      per_g: Number(perG) || 1000, per_pcs: Number(perPcs) || 1, prices,
      // the Price board shows: 'main' (the first price), 'all' (every price, one card each) or one other price (its id)
      board: !prices.length ? 'main' : bp === 'all' ? 'all' : prices.some((x) => String(x.id) === bp) ? Number(bp) : 'main' };
  }), cats: cats.map((c) => c.name) };
}

// Each change: { id, unit?, per?, price?, offer?, xp?, board?, stock? }. unit: sold by 'kg' or by the piece ('pcs'). Price and
// offer per kg (or piece); the offer is for today only ('' removes it); stock is what is on the shelf now, in kg (or pieces).
// per: the weight in grams (sold by kg) or the number of pieces (by the piece) the price is typed for on Today's prices and
// shown for on the Price board: ₹20 per 250 g, ₹10 per 3 pieces. The prices themselves are still saved per kg / per piece.
// xp: the product's other selling prices, [{ pid, price }] per kg / piece. board: which price the Price board shows
// ('main', 'all' or the id of another price).
async function savePrices(changes, user) {
  if (!Array.isArray(changes) || !changes.length) throw new UserError('Nothing was changed.');
  const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  let n = 0;
  const counts = [];
  await db.tx(async (q) => {
    const now = nowIST();
    const today = todayIST();
    for (const ch of changes.slice(0, 500)) {
      const it = await q.one(`SELECT id, name, unit, price, mrp, offer_price, offer_from, offer_to, show_per_g, show_per_pcs, board_price
        FROM items WHERE id=? FOR UPDATE`, [ch.id]);
      if (!it) continue;
      const more = await q('SELECT id, price, mrp, label FROM item_prices WHERE item_id=? ORDER BY sort, id FOR UPDATE', [it.id]);
      const unit = ch.unit === 'kg' || ch.unit === 'pcs' ? ch.unit : it.unit;
      if (has(ch.per)) {
        const per = Number(ch.per);
        if (unit === 'kg' ? !(Number.isInteger(per) && per >= 10 && per <= 50000) : !(Number.isInteger(per) && per >= 1 && per <= 100)) {
          throw new UserError(`${it.name}: ${unit === 'kg' ? 'type the weight in grams, 10 to 50000 (1 kg = 1000 g)' : 'type the number of pieces, 1 to 100'}.`);
        }
        const col = unit === 'kg' ? 'show_per_g' : 'show_per_pcs';
        if ((Number(it[col]) || (unit === 'kg' ? 1000 : 1)) !== per) {
          await q(`UPDATE items SET ${col}=?, updated_at=?, price_at=? WHERE id=?`, [per, now, now, it.id]);
          n += 1;
        }
      }
      if (ch.board !== undefined) {
        const b = ch.board === 'all' ? 'all' : more.some((x) => x.id === Number(ch.board)) ? String(Number(ch.board)) : null;
        if ((it.board_price || null) !== b) { await q('UPDATE items SET board_price=?, updated_at=? WHERE id=?', [b, now, it.id]); n += 1; }
      }
      let price = it.price === null ? null : paise(it.price);
      if ((ch.unit === 'kg' || ch.unit === 'pcs') && ch.unit !== it.unit) {      // sold by kg ↔ by the piece
        // an MRP was for 1 kg (or 1 piece) and does not hold the new way: it is taken off (the shop and the Price board
        // would show ₹100 a kg as the MRP of one lemon)
        await q('UPDATE items SET unit=?, mrp=NULL, updated_at=?, price_at=? WHERE id=?', [ch.unit, now, now, it.id]);
        if (more.some((x) => x.mrp !== null)) await q('UPDATE item_prices SET mrp=NULL WHERE item_id=?', [it.id]);
        await audit({ user_id: user.id, action: 'price_change',
          summary: `${it.name}: now sold ${ch.unit === 'kg' ? 'by kg' : 'by the piece'} (was ${it.unit === 'kg' ? 'by kg' : 'by the piece'}), ₹${it.price ?? '-'}${it.mrp !== null ? `, MRP ₹${it.mrp} taken off` : ''} (today's prices)` }, q);
        it.mrp = null;
        for (const x of more) x.mrp = null;
        n += 1;
      }
      if (has(ch.price)) {
        const p = paise(ch.price, 'price');
        if (p === null || p <= 0) throw new UserError(`${it.name}: enter a price above zero.`);
        if (it.mrp !== null && Number(it.mrp) > 0 && p > paise(it.mrp)) throw new UserError(`${it.name}: ₹${rs(p)} is more than MRP ₹${it.mrp}.`);
        if (price !== p) {
          await q('UPDATE items SET price=?, active=1, updated_at=?, price_at=? WHERE id=?', [rs(p), now, now, it.id]);
          await audit({ user_id: user.id, action: 'price_change', summary: `${it.name}: ₹${it.price ?? '-'} → ₹${rs(p)} (today's prices)` }, q);
          n += 1;
        }
        price = p;
      }
      if (ch.offer !== undefined) {
        if (!has(ch.offer)) {
          if (it.offer_price !== null) { await q('UPDATE items SET offer_price=NULL, offer_from=NULL, offer_to=NULL, updated_at=?, price_at=? WHERE id=?', [now, now, it.id]); n += 1; }
        } else {
          const o = paise(ch.offer, 'offer price');
          if (o === null || o <= 0 || price === null || o >= price) throw new UserError(`${it.name}: the offer price must be below the price.`);
          await q('UPDATE items SET offer_price=?, offer_from=?, offer_to=?, updated_at=?, price_at=? WHERE id=?', [rs(o), today, today, now, now, it.id]);
          await audit({ user_id: user.id, action: 'offer', summary: `${it.name}: today's offer ₹${rs(o)} (price ₹${rs(price)})` }, q);
          n += 1;
        }
      }
      if (Array.isArray(ch.xp)) {                 // the other selling prices, checked like Products → Add another selling price
        for (const x of ch.xp) {
          const row = more.find((m) => m.id === Number(x && x.pid));
          if (!row || !has(x.price)) continue;
          const name = `${it.name} (${row.label || `price ${more.indexOf(row) + 2}`})`;
          const p = paise(x.price, 'price');
          if (p === null || p <= 0) throw new UserError(`${name}: enter a price above zero.`);
          const m = row.mrp !== null ? paise(row.mrp) : it.mrp !== null && Number(it.mrp) > 0 ? paise(it.mrp) : null;
          if (m !== null && p > m) throw new UserError(`${name}: ₹${rs(p)} is more than MRP ₹${rs(m)}.`);
          if (paise(row.price) !== p) {
            await q('UPDATE item_prices SET price=? WHERE id=?', [rs(p), row.id]);
            await q('UPDATE items SET updated_at=?, price_at=? WHERE id=?', [now, now, it.id]);
            await audit({ user_id: user.id, action: 'price_change', summary: `${name}: ₹${row.price} → ₹${rs(p)} (today's prices)` }, q);
            row.price = rs(p);
            n += 1;
          }
        }
      }
      if (more.length && (has(ch.price) || (Array.isArray(ch.xp) && ch.xp.length))) {   // billing shows every price to choose from: no two the same
        const seen = new Map([[`${price}|${it.mrp === null ? '' : paise(it.mrp)}`, 'the first price']]);
        for (const [k, x] of more.entries()) {
          const key = `${paise(x.price)}|${x.mrp !== null ? paise(x.mrp) : it.mrp === null ? '' : paise(it.mrp)}`;
          if (seen.has(key)) throw new UserError(`${it.name}: ${x.label || `price ${k + 2}`} (₹${rs(paise(x.price))}) is the same as ${seen.get(key)}. Change one of them.`);
          seen.set(key, x.label || `price ${k + 2}`);
        }
      }
      if (has(ch.stock)) counts.push({ item_id: it.id, count: String(ch.stock) });
    }
  });
  // shelf counts after the prices are saved (each one is its own stock entry with its reason)
  for (const c of counts) await require('./catalog').setCount(c, user);
  return { changed: n, stock: counts.length };
}

// Remove a product from sale (Today's prices → Delete). Its old bills keep it, so it is switched off, not erased:
// it leaves the counters, the online shop and these lists. Products & stock → Removed products brings it back.
async function removeProduct(id, user) {
  const it = await db.one('SELECT id, name, active FROM items WHERE id=?', [Number(id)]);
  if (!it) throw new UserError('Product not found.', 404);
  if (await db.one("SELECT o.id FROM online_order_lines l JOIN online_orders o ON o.id=l.order_id WHERE l.item_id=? AND o.status IN ('new','accepted','packing','ready','out') LIMIT 1", [it.id])) {
    throw new UserError(`${it.name} is in an open online order. Finish or change that order first.`);
  }
  await db.query('UPDATE items SET active=0, updated_at=? WHERE id=?', [nowIST(), it.id]);
  await audit({ user_id: user.id, action: 'product', summary: `${it.name}: removed from sale (Today's prices)` });
  await db.bump();
  return { name: it.name };
}

// ------------------------------------------------------------------ buy list: what to order, from what really sold
async function buyList({ days = 7, fresh = 1, other = 7 } = {}) {
  days = Math.min(Math.max(Number(days) || 7, 1), 60);
  const today = todayIST();
  const rows = await db.query(`SELECT i.id, i.name, i.name_ta, i.unit, i.on_hand, i.reorder_level, i.cost, c.name cat,
      s.id supplier_id, s.name supplier, s.phone supplier_phone,
      COALESCE((SELECT SUM(l.qty - l.returned_qty) FROM sale_lines l JOIN sales x ON x.id=l.sale_id
        WHERE l.item_id=i.id AND x.business_date > DATE_SUB(?, INTERVAL ? DAY) AND x.business_date <= ?), 0) sold
    FROM items i LEFT JOIN categories c ON c.id=i.category_id LEFT JOIN suppliers s ON s.id=i.supplier_id
    WHERE i.active=1 AND i.sku <> 'DELIVERY'`, [today, days, today]);
  const groups = new Map();
  for (const r of rows) {
    const sold = milli(r.sold);
    const stock = milli(r.on_hand);
    const reorder = milli(r.reorder_level);
    if (!sold && !(reorder > 0 && stock <= reorder)) continue;
    const isFresh = r.unit === 'kg' || /fruit|vegetable|dairy|milk|bakery|fresh/i.test(r.cat || '');
    const cover = isFresh ? Number(fresh) || 1 : Number(other) || 7;
    const avg = sold / days;                                   // milli per day
    const target = Math.max(avg * cover, reorder);
    const need = target - stock;
    if (need <= 0) continue;
    const qty = r.unit === 'kg' ? Math.ceil(need / 500) * 500 : Math.ceil(need / 1000) * 1000;
    const value = Math.round(qty * Number(r.cost) / 10);       // paise
    const key = r.supplier_id || 0;
    if (!groups.has(key)) groups.set(key, { supplier_id: r.supplier_id, supplier: r.supplier || 'No supplier set', phone: r.supplier_phone || '', rows: [], value: 0 });
    const g = groups.get(key);
    g.rows.push({ id: r.id, name: r.name, name_ta: r.name_ta, unit: r.unit, stock: qtyStr(stock), per_day: qtyStr(Math.round(avg)),
      days_left: avg ? (stock / avg).toFixed(1) : null, qty: qtyStr(qty), value: rs(value), fresh: isFresh });
    g.value += value;
  }
  const out = [...groups.values()].sort((a, b) => (a.supplier_id ? 0 : 1) - (b.supplier_id ? 0 : 1) || a.supplier.localeCompare(b.supplier));
  for (const g of out) {
    g.rows.sort((a, b) => (a.days_left === null ? 9e9 : Number(a.days_left)) - (b.days_left === null ? 9e9 : Number(b.days_left)));
    g.value = rs(g.value);
  }
  return { days, groups: out };
}

async function orderMessage(group) {
  const s = await settings.load();
  const L = [`*Order from ${s.name}*`, todayIST().split('-').reverse().join('-'), ''];
  group.rows.forEach((r, i) => L.push(`${i + 1}. ${r.name} – ${r.qty} ${r.unit}`));
  L.push('', 'Please confirm availability and rate. Thank you.');
  return L.join('\n');
}

// ------------------------------------------------------------------ loss watch: actions that can hide a loss, per cashier
async function lossWatch(query) {
  const [from, to] = reports.range({ from: query.from || query.to || todayIST(), to: query.to || todayIST() });   // default: today
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const users = new Map();
  const row = (id, name) => {
    if (!users.has(id)) users.set(id, { name: name || '—', bills: 0, sales: 0, unprinted: 0, bill_cancel: 0, bill_cancel_value: 0, line_remove: 0,
      overrides: 0, overrides_value: 0, discounts: 0, discounts_value: 0, refunds: 0, refunds_value: 0, cash_refunds: 0, reprint: 0, variance: 0,
      credit: 0, flags: [] });
    return users.get(id);
  };
  for (const r of await db.query(`SELECT x.cashier_id id, u.name, COUNT(*) n, SUM(x.total) t, SUM(x.print_count=0) unprinted FROM sales x
    JOIN users u ON u.id=x.cashier_id WHERE x.business_date BETWEEN ? AND ? GROUP BY x.cashier_id, u.name`, [from, to])) {
    Object.assign(row(r.id, r.name), { bills: Number(r.n), sales: paise(r.t), unprinted: Number(r.unprinted) });
  }
  for (const a of await db.query(`SELECT a.user_id id, u.name, a.action, COUNT(*) n, SUM(a.value) v FROM audit a JOIN users u ON u.id=a.user_id
    WHERE a.at >= ? AND a.at < DATE_ADD(?, INTERVAL 1 DAY) AND a.action IN
    ('bill_cancel','line_remove','price_override','discount','refund','reprint','credit_sale') GROUP BY a.user_id, u.name, a.action`, [from, to])) {
    const r = row(a.id, a.name);
    const n = Number(a.n);
    const v = paise(a.v || '0');
    if (a.action === 'bill_cancel') { r.bill_cancel += n; r.bill_cancel_value += v; }
    if (a.action === 'line_remove') r.line_remove += n;
    if (a.action === 'price_override') { r.overrides += n; r.overrides_value += v; }
    if (a.action === 'discount') { r.discounts += n; r.discounts_value += v; }
    if (a.action === 'refund') { r.refunds += n; r.refunds_value += v; }
    if (a.action === 'reprint') r.reprint += n;
    if (a.action === 'credit_sale') r.credit += v;
  }
  for (const c of await db.query(`SELECT r.user_id id, SUM(r.total) v FROM sale_returns r WHERE r.business_date BETWEEN ? AND ? AND r.method='cash'
    GROUP BY r.user_id`, [from, to])) row(c.id).cash_refunds = paise(c.v);
  for (const s of await db.query(`SELECT s.cashier_id id, u.name, SUM(s.variance) v FROM shifts s JOIN users u ON u.id=s.cashier_id
    WHERE s.business_date BETWEEN ? AND ? AND s.status='closed' GROUP BY s.cashier_id, u.name`, [from, to])) row(s.id, s.name).variance = paise(s.v || '0');
  for (const r of users.values()) {
    const f = r.flags;
    if (r.bill_cancel >= 2 * days || r.bill_cancel_value >= 100000 * days) f.push(`${r.bill_cancel} bills cancelled (${inr(r.bill_cancel_value)}) – check reasons and CCTV time`);
    if (r.line_remove && r.line_remove / Math.max(r.bills, 1) > 0.15) f.push(`items removed ${r.line_remove} times – high for ${r.bills} bills`);
    if (r.overrides >= 3 * days) f.push(`${r.overrides} price changes (${inr(r.overrides_value)} below list)`);
    if (r.discounts_value > Math.max(20000 * days, r.sales * 0.02)) f.push(`manual discounts ${inr(r.discounts_value)}`);
    if (r.cash_refunds >= 50000 * days || r.refunds >= 3 * days) f.push(`${r.refunds} refunds (${inr(r.refunds_value)}, cash ${inr(r.cash_refunds)})`);
    if (r.variance < 0) f.push(`cash short by ${inr(-r.variance)}`);
    if (r.unprinted) f.push(`${r.unprinted} bills never printed`);
    if (r.reprint >= 5 * days) f.push(`${r.reprint} reprints`);
    for (const k of ['sales', 'bill_cancel_value', 'overrides_value', 'discounts_value', 'refunds_value', 'cash_refunds', 'variance', 'credit']) r[k] = rs(r[k]);
  }
  return { from, to, rows: [...users.values()].sort((a, b) => b.flags.length - a.flags.length || a.name.localeCompare(b.name)) };
}

// ------------------------------------------------------------------ the day on one WhatsApp message
const PERIOD_NAMES = { today: 'Today', yesterday: 'Yesterday', week: 'Last 7 days', last7: 'Last 7 days', month: 'This month', lastmonth: 'Last month',
  quarter: 'This quarter', year: 'This financial year' };

async function dayText(query = {}) {
  if (typeof query === 'string') query = { date: query };
  const { periodRange } = require('./money');
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  const [from, day] = ok(query.date) ? [query.date, query.date] : periodRange(query.period || 'today');
  const single = from === day;
  const s = await settings.load();
  const t = await reports.summary(from, day);
  const m = await reports.summary(`${day.slice(0, 8)}01`, day);
  const shifts = await db.query("SELECT counter, variance FROM shifts WHERE business_date BETWEEN ? AND ? AND status='closed'", [from, day]);
  const store = await db.one('SELECT COUNT(*) n, COALESCE(SUM(total),0) t FROM sales WHERE order_id IS NULL AND business_date BETWEEN ? AND ?', [from, day]);
  const online = await db.one('SELECT COUNT(*) n, COALESCE(SUM(total),0) t FROM sales WHERE order_id IS NOT NULL AND business_date BETWEEN ? AND ?', [from, day]);
  const counters = await db.query('SELECT counter, COUNT(*) n, SUM(total) t FROM sales WHERE business_date BETWEEN ? AND ? GROUP BY counter ORDER BY counter', [from, day]);
  const open = await db.query("SELECT counter FROM shifts WHERE status='open'");
  const top = await db.query(`SELECT l.name, SUM(l.net) v FROM sale_lines l JOIN sales x ON x.id=l.sale_id WHERE x.business_date BETWEEN ? AND ? AND l.sku <> 'DELIVERY'
    GROUP BY l.name ORDER BY v DESC LIMIT ${single ? 5 : 10}`, [from, day]);
  const low = Number((await db.one("SELECT COUNT(*) n FROM items WHERE active=1 AND reorder_level > 0 AND on_hand <= reorder_level")).n);
  const exp = Number((await db.one(`SELECT COUNT(*) n FROM lots WHERE qty > 0 AND status='sellable' AND expiry BETWEEN ? AND DATE_ADD(?, INTERVAL ? DAY)`,
    [day, day, Number(s.near_expiry_days) || 7])).n);
  const orders = Number((await db.one("SELECT COUNT(*) n FROM online_orders WHERE status IN ('new','accepted','ready','out')")).n);
  const flags = (await lossWatch({ from, to: day })).rows.flatMap((r) => r.flags.map((f) => `${r.name}: ${f}`));
  const variance = shifts.reduce((a, x) => a + paise(x.variance || '0'), 0);
  const fmt = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const date = single ? new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })
    : `${PERIOD_NAMES[query.period] || 'Period'} (${fmt(from)} to ${fmt(day)})`;
  const L = [`*${s.name} – ${date}*`, '', `Net sales: *${inr(paise(t.net))}* (${t.bills} bills, avg ${inr(paise(t.avg_bill))})`];
  if (Number(online.n)) L.push(`Store ${inr(paise(store.t))} (${store.n}) · Online ${inr(paise(online.t))} (${online.n})`);
  if (counters.length > 1) L.push(counters.map((c) => `${c.counter} ${inr(paise(c.t))}`).join(' · '));
  if (paise(t.returns)) L.push(`Returns: -${inr(paise(t.returns))}`);
  L.push(`Cash ${inr(paise(t.cash))} · UPI ${inr(paise(t.upi))} · Card ${inr(paise(t.card))}${paise(t.credit) ? ` · Credit ${inr(paise(t.credit))}` : ''}`);
  L.push(`Gross margin: ${inr(paise(t.margin))} (${t.margin_pct}%)`);
  if (paise(t.expenses)) L.push(`Expenses: ${inr(paise(t.expenses))} · Net profit: *${inr(paise(t.net_profit))}*`);
  if (paise(t.wastage)) L.push(`Damaged / expired written off: ${inr(paise(t.wastage))}`);
  if (paise(t.purchases)) L.push(`Purchases received: ${inr(paise(t.purchases))}`);
  L.push(shifts.length ? `Cash closing: ${shifts.length} counter(s), difference ${inr(variance)} ${variance === 0 ? '✅' : '⚠️'}` : 'Cash closing: no counter closed yet ⚠️');
  if (top.length) L.push('', 'Top sellers:', ...top.map((x) => `• ${x.name} ${inr(paise(x.v))}`));
  if (single) L.push('', `This month so far: ${inr(paise(m.net))} net, margin ${inr(paise(m.margin))}`);
  const alerts = [];
  if (open.length && day === todayIST() && single) alerts.push(`still open: ${open.map((o) => o.counter).join(', ')}`);
  if (low) alerts.push(`${low} products at or below reorder level (see Buy list)`);
  if (exp) alerts.push(`${exp} stock lots expire within ${s.near_expiry_days || 7} days`);
  if (orders) alerts.push(`${orders} online orders not completed`);
  if (single && day === todayIST()) {                     // GSTR-1 of last month, until it is marked filed
    const gst = require('./gst');
    const due = gst.reminderText(await gst.reminder(day).catch(() => null));
    if (due) alerts.push(due);
  }
  alerts.push(...flags);
  L.push('', ...(alerts.length ? ['*Needs a look:*', ...alerts.map((a) => `⚠️ ${a}`)] : ['Nothing unusual ✅']));
  return L.join('\n');
}

void qtyDb;
module.exports = { removeProduct, priceList, savePrices, buyList, orderMessage, lossWatch, dayText, inr };
