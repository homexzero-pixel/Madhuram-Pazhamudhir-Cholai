'use strict';
// Home delivery by Shiprocket Quick: the price at checkout, the shop's fee and free delivery, sending the basket with a rider,
// the delivery story of each order, payments, cash on delivery and the courier's costs.
//
// Price (integer paise). Q = the courier's all-in price for this basket, drop pin, weight and payment (lowest eligible total);
// S = merchandise after item discounts. Gross delivery = Q + store fee (₹20, once per order). Free delivery (Owner → Delivery
// settings) when switched on and S ≥ threshold: discount = gross. The customer sees ONE line, "Delivery charge" = gross − discount
// (the store fee is part of it, never a separate line). Order total = S + delivery charge. The order keeps an unchangeable
// copy of these figures and of the policy in force (online_orders.pricing).
//
// A courier price never sends a rider: only "Dispatch with Shiprocket Quick" by staff with the dispatch permission does,
// once per order at a time (dispatch_key unique; a booking that may have gone through is looked up before any retry).
const crypto = require('crypto');
const db = require('../db');
const settings = require('../settings');
const config = require('../config');
const { audit } = require('../auth');
const { PRICE_NOW, paise, milli, rs, lineAmount, nowIST, UserError } = require('../money');
const provider = require('./provider');

const P0 = (v) => (String(v ?? '').trim() === '' ? 0 : paise(v) || 0);
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const isQuick = (cfg) => cfg.delivery_provider === 'quick';
const pickupKey = (cfg) => `${Number(cfg.pickup_lat).toFixed(6)},${Number(cfg.pickup_lng).toFixed(6)}`;
const pickupOf = (cfg) => ({ lat: Number(cfg.pickup_lat), lng: Number(cfg.pickup_lng), pincode: cfg.pickup_pincode, address: cfg.pickup_address,
  sr_location: cfg.pickup_sr_location, note: cfg.pickup_note, phone: cfg.pickup_phone, email: cfg.shop_email });
// Greater Chennai and the nearby metro (a little wider than the planning sheet's study window 12.80–13.24 N, 80.04–80.36 E).
// The courier decides the final yes / no; this only stops a pin dropped in another city.
const inChennai = (lat, lng) => lat >= 12.55 && lat <= 13.45 && lng >= 79.85 && lng <= 80.45;
class Err extends UserError { constructor(msg, status, extra) { super(msg, status); this.extra = extra; } }

// ---------------------------------------------------------------- the delivery story (append-only)
const RANK = { booking_requested: 10, booking_failed: 5, pickup_failed: 12, courier_accepted: 20, rider_assigned: 30, arrived: 35, picked_up: 40,
  attempt_failed: 45, on_the_way: 50, returning: 60, cancel_requested: 15, delivered: 100, returned: 96, cancelled: 95, failed: 94 };
const TERMINAL = new Set(['delivered', 'returned', 'cancelled', 'failed', 'booking_failed']);
const LABEL = {
  placed: 'Order placed', store_accepted: 'Accepted by the shop', packed: 'Billed & packed', ready_for_pickup: 'Ready for the rider',
  booking_requested: 'Rider requested', booking_failed: 'Rider request failed', check_needed: 'Booking to be checked on Shiprocket',
  courier_accepted: 'Courier accepted', rider_assigned: 'Rider assigned', arrived: 'Rider at the shop', picked_up: 'Picked up by the rider',
  on_the_way: 'On the way', attempt_failed: 'Delivery attempt failed', delivered: 'Delivered', pickup_failed: 'Pickup failed',
  cancel_requested: 'Cancellation requested', cancelled: 'Rider booking cancelled', returning: 'Returning to the shop', returned: 'Returned to the shop',
  failed: 'Delivery failed', rebooked: 'Rider requested again', completed: 'Order completed', order_cancelled: 'Order cancelled',
  payment_claimed: 'UPI payment reference sent', payment_verified: 'Payment received by the shop', cod_collected: 'Cash collected',
  cod_refused: 'Cash on delivery refused', cod_remitted: 'Cash on delivery remitted to the bank', refund: 'Refund', manual_booking: 'Rider booked by hand',
};
const CUSTOMER_HIDDEN = new Set(['check_needed', 'booking_failed', 'cod_remitted', 'rebooked']);

async function event(q, orderId, status, { attempt = null, raw = '', time = null, source = 'system', reason = '', applied = 1, dedupe = null, user = null } = {}) {
  const now = nowIST();
  const run = q || db.query;
  const r = await run(`INSERT IGNORE INTO delivery_events (order_id, attempt_id, status, raw_status, event_time, received_at, source, reason, applied, dedupe, user_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [orderId, attempt, status, String(raw).slice(0, 120), time || now, now, source, String(reason).slice(0, 250), applied ? 1 : 0, dedupe, user]);
  return r.affectedRows === 1;
}
const note = (orderId, status, opts) => event(null, orderId, status, opts).catch((e) => console.error('delivery event', e.message));

// Provider time "2022-07-19 11:37:00", "23 05 2023 11:43:52" or ISO → IST "YYYY-MM-DD HH:MM:SS" (Shiprocket times are IST).
function providerTime(v) {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}`;
  m = s.match(/^(\d{2})[ -/](\d{2})[ -/](\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}:${m[6] || '00'}`;
  const d = Date.parse(s);
  return Number.isFinite(d) && /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? nowIST(d) : null;
}

// A step reported by the courier (webhook or status lookup): recorded always; applied only when it moves the attempt forward,
// so an older callback arriving late never takes a delivered order backwards.
async function courierStep(attemptId, status, { raw = '', time = null, source = 'courier', reason = '', dedupeKey = null, extra = {} } = {}) {
  if (!status) return { applied: false };
  return db.tx(async (q) => {
    const a = await q.one('SELECT * FROM delivery_attempts WHERE id=? FOR UPDATE', [attemptId]);
    if (!a) return { applied: false };
    const o = await q.one('SELECT id, status, mode FROM online_orders WHERE id=? FOR UPDATE', [a.order_id]);
    const cur = a.status || 'booking_requested';
    const forward = !TERMINAL.has(cur) && (RANK[status] || 0) > (RANK[cur] || 0);
    const dedupe = dedupeKey ? sha(`${attemptId}|${dedupeKey}`) : null;
    const isNew = await event(q, a.order_id, status, { attempt: a.id, raw, time, source, reason, applied: forward, dedupe });
    if (!isNew) return { applied: false, duplicate: true };
    const sets = { updated_at: nowIST() };
    for (const k of ['tracking_url', 'eta', 'pod_url', 'rider_name', 'rider_phone', 'awb']) if (extra[k]) sets[k] = String(extra[k]).slice(0, k.endsWith('url') ? 250 : 60);
    if (forward) {
      sets.status = status; sets.raw_status = String(raw).slice(0, 80);
      sets.state = ['delivered', 'returned', 'cancelled', 'failed'].includes(status) ? status : 'booked';
      await q('UPDATE online_orders SET delivery_state=?, updated_at=? WHERE id=?', [status, nowIST(), o.id]);
      // picked up (or later) confirmed by the courier: the order is out for delivery
      if (['picked_up', 'on_the_way', 'attempt_failed', 'delivered'].includes(status) && ['packing', 'ready'].includes(o.status)) {
        await q("UPDATE online_orders SET status='out', dispatched_at=COALESCE(dispatched_at, ?), updated_at=? WHERE id=?", [nowIST(), nowIST(), o.id]);
      }
    }
    const keys = Object.keys(sets);
    await q(`UPDATE delivery_attempts SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`, [...keys.map((k) => sets[k]), a.id]);
    return { applied: forward };
  });
}

// ---------------------------------------------------------------- the basket: merchandise total and weight
async function basket(lines, cfg, q = db.query) {
  const raw = (Array.isArray(lines) ? lines : []).slice(0, 60);
  if (!raw.length) throw new UserError('Your basket is empty.');
  const ids = [...new Set(raw.map((r) => Number(r.id)).filter(Boolean))];
  const rows = await q(`SELECT i.id, i.name, i.unit, ${PRICE_NOW(nowIST().slice(0, 10))} price_now FROM items i WHERE i.id IN (?)`, [ids]);
  const by = new Map(rows.map((r) => [r.id, r]));
  let merch = 0; let grams = Number(cfg.delivery_pack_g) || 0;
  const parts = [];
  for (const r of raw) {
    const it = by.get(Number(r.id));
    if (!it || it.price_now === null) continue;
    let qty; try { qty = milli(r.qty); } catch (_) { qty = 0; }
    if (!qty || qty <= 0) continue;
    merch += lineAmount(paise(it.price_now), qty);
    grams += ['kg', 'l', 'ltr'].includes(it.unit) ? qty : it.unit === 'g' || it.unit === 'ml' ? Math.round(qty / 1000) : Math.round((qty / 1000) * (Number(cfg.delivery_piece_g) || 250));
    parts.push(`${it.id}:${qty}:${paise(it.price_now)}`);
  }
  if (!parts.length) throw new UserError('Your basket is empty.');
  return { merch, grams, hash: sha(parts.sort().join('|')) };
}

// ---------------------------------------------------------------- the price
function price(cfg, courierPaise, merchPaise) {
  const fee = P0(cfg.delivery_store_fee);
  const on = cfg.free_delivery_on === '1';
  const threshold = on ? P0(cfg.free_delivery_above) : 0;
  const gross = courierPaise + fee;
  const free = on && threshold > 0 && merchPaise >= threshold;
  const discount = free ? gross : 0;
  const customer = gross - discount;
  return { courier_paise: courierPaise, store_fee_paise: fee, gross_paise: gross, discount_paise: discount, customer_paise: customer,
    merch_paise: merchPaise, total_paise: merchPaise + customer, free, need_more_paise: on && threshold > 0 && !free ? threshold - merchPaise : 0,
    policy: { free_delivery_on: on, free_delivery_above_paise: threshold, store_fee_paise: fee, tax_basis: cfg.delivery_tax_basis || '' } };
}
// what the customer is shown: one delivery charge (courier + store fee, less any free delivery), never the parts
const customerPrice = (p) => ({ delivery_charge: rs(p.customer_paise), free: p.free, need_more: p.need_more_paise ? rs(p.need_more_paise) : null,
  merchandise: rs(p.merch_paise), total: rs(p.total_paise), free_delivery_above: p.policy.free_delivery_above_paise ? rs(p.policy.free_delivery_above_paise) : null });

// ---------------------------------------------------------------- checkout: a live courier price for this basket and pin
async function dropOf(customerId, body) {
  if (Number(body.address_id)) {
    const a = await db.one('SELECT * FROM customer_addresses WHERE id=? AND customer_id=?', [Number(body.address_id), customerId]);
    if (!a) throw new UserError('Please choose the delivery address again.');
    return { lat: a.lat === null ? NaN : Number(a.lat), lng: a.lng === null ? NaN : Number(a.lng), pincode: a.pincode || '', address_id: a.id };
  }
  const n = (v) => (v === undefined || v === null || String(v).trim() === '' ? NaN : Number(v));
  return { lat: n(body.lat), lng: n(body.lng), pincode: String(body.pincode || '').replace(/\D/g, '').slice(0, 6), address_id: 0 };
}

const REASONS = {
  need_pin: 'Set the delivery pin on the map, so the rider finds the house.',
  outside: 'Shiprocket Quick has no rider for this address right now. Check the pin, choose another address, or choose takeaway.',
  unavailable: 'Delivery prices are not available at the moment. Please try again in a minute, or choose takeaway.',
  needs_prepaid: 'Cash on delivery is not available for this address and basket. Please pay online by UPI.',
  needs_vehicle: 'This basket is too heavy for a bike rider. The shop will call you to arrange delivery, or choose takeaway.',
  not_ready: 'Home delivery prices are being set up. Please choose takeaway, or call the shop.',
};
const unavailable = (kind, message) => ({ available: false, kind, message: message || REASONS[kind] || REASONS.unavailable });

async function quote(customer, body) {
  const cfg = await settings.load();
  if (!isQuick(cfg)) throw new UserError('Delivery prices come from the shop\'s settings.');
  const ad = provider.adapter();
  if (!ad) return unavailable('not_ready');
  if (!ad.simulated && (!cfg.delivery_tax_basis || cfg.pickup_confirmed !== '1' || !cfg.pickup_sr_location)) return unavailable('not_ready');
  const drop = await dropOf(customer.id, body || {});
  if (!Number.isFinite(drop.lat) || !Number.isFinite(drop.lng)) return unavailable('need_pin');
  if (!inChennai(drop.lat, drop.lng)) return unavailable('outside', 'Home delivery is for addresses in Chennai. Check the pin on the map, or choose takeaway.');
  const b = await basket(body.lines, cfg);
  const cod = body.pay !== 'upi';
  if (cod && cfg.delivery_cod_full !== '1') return { ...unavailable('needs_prepaid'), cod_available: false };
  const weightKg = b.grams / 1000;
  if (weightKg > (Number(cfg.delivery_bike_max_kg) || 15) && ad.simulated === false) return unavailable('needs_vehicle');
  let options;
  try {
    options = await ad.quote({ pickup: pickupOf(cfg), drop, weightKg, cod });
  } catch (e) {
    if (e instanceof provider.CourierError) return unavailable(['outside', 'needs_vehicle', 'needs_prepaid'].includes(e.kind) ? e.kind : 'unavailable');
    throw e;
  }
  if (cod) options = options.filter((o) => o.cod !== false);
  if (!options.length) return unavailable(cod ? 'needs_prepaid' : 'outside');
  // the courier's total as the shop pays it: GST added once when the rate is before tax
  const total = (o) => (cfg.delivery_tax_basis === 'plus_gst18' ? Math.round(o.paise * 1.18) : o.paise);
  const best = options.reduce((m, o) => (total(o) < total(m) ? o : m));
  const q = total(best);
  const p = price(cfg, q, b.merch);
  const mins = Math.min(Math.max(Number(cfg.delivery_quote_minutes) || 10, 2), 60);
  const provExp = best.expires_at && Date.parse(best.expires_at);
  const expires = Number.isFinite(provExp) ? nowIST(Math.min(provExp, Date.now() + 60 * 60000)) : nowIST(Date.now() + mins * 60000);
  const token = crypto.randomBytes(16).toString('hex');
  const r = await db.query(`INSERT INTO delivery_quotes (token, customer_id, basket_hash, drop_lat, drop_lng, drop_pincode, pickup_key, weight_g, cod, provider, simulated,
    courier_name, courier_id, quote_ref, currency, components, tax_basis, eta, courier_paise, store_fee_paise, merch_paise, discount_paise, customer_paise, policy,
    provider_expiry, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'INR',?,?,?,?,?,?,?,?,?,?,?,?)`,
  [token, customer.id, b.hash, drop.lat, drop.lng, drop.pincode, pickupKey(cfg), b.grams, cod ? 1 : 0, ad.name, ad.simulated ? 1 : 0, best.courier_name || 'Shiprocket Quick', best.courier_id || '',
    best.quote_ref || '', JSON.stringify({ options: options.map((o) => ({ courier: o.courier_name, paise: o.paise, cod: o.cod })), chosen: best.components }),
    cfg.delivery_tax_basis || (ad.simulated ? 'inclusive' : ''), best.eta, q, p.store_fee_paise, p.merch_paise, p.discount_paise, p.customer_paise,
    JSON.stringify(p.policy), Number.isFinite(provExp) ? 1 : 0, nowIST(), expires]);
  await db.query('DELETE FROM delivery_quotes WHERE order_id IS NULL AND expires_at < ?', [nowIST(Date.now() - 2 * 86400000)]);
  return { available: true, quote: token, id: r.insertId, ...customerPrice(p), eta: best.eta, expires_at: expires, cod_available: cfg.delivery_cod_full === '1',
    weight_kg: (b.grams / 1000).toFixed(1), test: ad.simulated };
}

// At "Place order", inside the order's transaction: the quote must still match this basket, pin, payment and the shop's pickup
// pin, must not be used or expired, and the customer must have seen the same total. Returns what the order keeps.
async function useQuote(q, { token, customer, merch, hash, drop, pay, accepted }) {
  const cfg = await settings.load();
  const z = await q.one('SELECT * FROM delivery_quotes WHERE token=? FOR UPDATE', [String(token || '')]);
  const again = (msg, extra = {}) => new Err(msg, 409, { requote: true, ...extra });
  if (!z || z.customer_id !== customer.id) throw again('Please check the delivery charge again.');
  if (z.order_id) throw again('This delivery price was already used. Please check the delivery charge again.');
  if (z.expires_at <= nowIST()) throw again('The delivery price has expired. Here is the latest price.');
  if (z.pickup_key !== pickupKey(cfg)) throw again('The shop changed its pickup point. Please check the delivery charge again.');
  if (z.basket_hash !== hash || z.merch_paise !== merch) throw again('Your basket or a price changed. Please check the delivery charge again.');
  if (Number(z.cod) !== (pay !== 'upi' ? 1 : 0)) throw again('The payment method changed. Please check the delivery charge again.');
  if (Math.abs(Number(z.drop_lat) - drop.lat) > 1e-6 || Math.abs(Number(z.drop_lng) - drop.lng) > 1e-6) throw again('The delivery address changed. Please check the delivery charge again.');
  if (z.simulated && !config.test && process.env.SHIPROCKET_MODE !== 'test') throw new UserError('Test delivery prices cannot be charged. Please try again later.');
  const p = price({ ...cfg, ...policyCfg(z) }, z.courier_paise, merch);
  if (accepted !== undefined && accepted !== null && String(accepted) !== '' && paise(accepted) !== p.total_paise) {
    throw new Err(`The total is now ₹${rs(p.total_paise)}. Please check and place the order again.`, 409, { requote: false, total: rs(p.total_paise), delivery_charge: rs(p.customer_paise) });
  }
  return { z, p };
}
// the free-delivery rule as it was when the price was given (the customer saw that one)
function policyCfg(z) {
  const pol = JSON.parse(z.policy || '{}');
  return { free_delivery_on: pol.free_delivery_on ? '1' : '0', free_delivery_above: pol.free_delivery_above_paise ? rs(pol.free_delivery_above_paise) : '',
    delivery_store_fee: rs(z.store_fee_paise) };
}
function snapshot(z, p) {
  return JSON.stringify({ provider: z.provider, simulated: !!z.simulated, courier: z.courier_name, courier_id: z.courier_id, quote_ref: z.quote_ref, currency: z.currency,
    components: JSON.parse(z.components || '{}'), tax_basis: z.tax_basis, eta: z.eta, weight_g: z.weight_g, quoted_at: z.created_at, expires_at: z.expires_at,
    provider_expiry: !!z.provider_expiry, courier_paise: p.courier_paise, store_fee_paise: p.store_fee_paise, gross_paise: p.gross_paise,
    discount_paise: p.discount_paise, customer_paise: p.customer_paise, merch_paise: p.merch_paise, total_paise: p.total_paise, free: p.free, policy: p.policy });
}

// ---------------------------------------------------------------- dispatch with Shiprocket Quick
async function orderFor(q, id) {
  const o = await q.one('SELECT * FROM online_orders WHERE id=? FOR UPDATE', [id]);
  if (!o) throw new UserError('Order not found.', 404);
  return o;
}
const OPEN_ATTEMPT = ['requested', 'unknown', 'booked'];

async function dispatch(id, user) {
  const cfg = await settings.load();
  const ad = provider.needAdapter();
  if (!ad.simulated && !cfg.pickup_sr_location) throw new UserError('Owner → Delivery settings: enter the Shiprocket pickup location name first.');
  // 1. one attempt row, created under the order's lock: a second click or a second PC finds it and books nothing
  const start = await db.tx(async (q) => {
    const o = await orderFor(q, id);
    if (o.mode !== 'delivery') throw new UserError('This is a takeaway order.');
    if (!o.sale_id) throw new UserError('Bill & pack this order first (the invoice goes in the bag).');
    if (!['ready', 'packing', 'out'].includes(o.status)) throw new UserError(`Order ${o.number} cannot be sent now (${o.status}).`);
    if (o.status === 'packing') throw new UserError('Mark the basket "Ready for pickup" first, then call the rider.');
    if (o.pay_pref === 'upi' && o.pay_status !== 'verified') throw new UserError('Check the customer\'s UPI payment in the shop\'s UPI app and press "Payment received" first.');
    const open = await q.one(`SELECT * FROM delivery_attempts WHERE order_id=? AND state IN (?) ORDER BY id DESC LIMIT 1`, [o.id, OPEN_ATTEMPT]);
    if (open && open.state === 'booked') return { existing: open };
    if (open && open.state === 'requested' && open.created_at > nowIST(Date.now() - 90000)) throw new UserError('A rider is being requested for this order right now. Wait a moment.', 409);
    if (open) return { check: open };
    const n = Number((await q.one('SELECT COUNT(*) n FROM delivery_attempts WHERE order_id=?', [o.id])).n) + 1;
    const ref = `${o.number}-${n}`;
    const pricing = JSON.parse(o.pricing || '{}');
    const r = await q(`INSERT INTO delivery_attempts (order_id, attempt_no, dispatch_key, merchant_ref, provider, simulated, state, status, quoted_paise, pickup_note,
      created_by, created_at, updated_at) VALUES (?,?,?,?,?,?, 'requested', 'booking_requested', ?,?,?,?,?)`,
    [o.id, n, `${o.id}:${n}`, ref, ad.name, ad.simulated ? 1 : 0, pricing.courier_paise ?? null, String(cfg.pickup_note || '').slice(0, 250), user.id, nowIST(), nowIST()]);
    await event(q, o.id, n > 1 ? 'rebooked' : 'booking_requested', { attempt: r.insertId, source: 'staff', user: user.id, reason: `Attempt ${n}` });
    if (n > 1) await event(q, o.id, 'booking_requested', { attempt: r.insertId, source: 'staff', user: user.id });
    return { attempt: { id: r.insertId, ref, n }, o };
  });
  if (start.existing) return { attempt: await attemptOut(start.existing.id), already: true };
  if (start.check) return checkBooking(start.check.id, user);
  // 2. the booking itself, outside the transaction (it can take seconds)
  const o = start.o;
  const lines = await db.query("SELECT l.name, l.qty, l.net, l.sku, l.unit FROM sale_lines l WHERE l.sale_id=? AND l.sku <> 'DELIVERY'", [o.sale_id]);
  const grams = (Number(cfg.delivery_pack_g) || 0) + lines.reduce((t, l) => t + (['kg', 'l'].includes(l.unit) ? milli(l.qty) : Math.round((milli(l.qty) / 1000) * (Number(cfg.delivery_piece_g) || 250))), 0);
  const cod = o.pay_pref !== 'upi';
  const pricing = JSON.parse(o.pricing || '{}');
  const merch = lines.reduce((t, l) => t + paise(l.net), 0);
  try {
    const b = await ad.book({ ref: start.attempt.ref, courierId: pricing.courier_id || '', pickup: pickupOf(cfg), weightKg: grams / 1000, cod,
      drop: { name: o.recipient || o.name, phone: o.recipient_phone || o.phone, address: o.address, pincode: o.drop_pincode || cfg.pickup_pincode, lat: o.drop_lat, lng: o.drop_lng },
      order: { date: nowIST().slice(0, 16), sub_total: rs(merch + (cod ? paise(o.delivery_charge || '0') : 0)),
        items: lines.map((l, i) => ({ name: l.name.slice(0, 80), sku: `${l.sku || 'L'}-${i + 1}`, units: 1, selling_price: l.net, discount: 0, tax: 0, hsn: '' })) } });
    await booked(start.attempt.id, b, user);
  } catch (e) {
    if (!(e instanceof provider.CourierError)) throw e;
    if (e.kind === 'timeout' || e.maybeDone) {                 // it may have gone through: look it up by our reference first
      await db.query("UPDATE delivery_attempts SET state='unknown', error=?, updated_at=? WHERE id=?", [e.message.slice(0, 250), nowIST(), start.attempt.id]);
      await note(o.id, 'check_needed', { attempt: start.attempt.id, reason: 'The courier did not answer; looking it up by our reference.' });
      return checkBooking(start.attempt.id, user);
    }
    await db.query("UPDATE delivery_attempts SET state='failed', status='booking_failed', error=?, updated_at=? WHERE id=?", [e.message.slice(0, 250), nowIST(), start.attempt.id]);
    await note(o.id, 'booking_failed', { attempt: start.attempt.id, source: 'courier', reason: e.message });
    throw new UserError(`The rider could not be booked: ${e.message}`);
  }
  await audit({ user_id: user.id, action: 'online_order', summary: `Online order ${o.number}: Shiprocket Quick rider requested (${start.attempt.ref})` });
  return { attempt: await attemptOut(start.attempt.id) };
}

async function booked(attemptId, b, user) {
  await db.query(`UPDATE delivery_attempts SET state='booked', status='courier_accepted', raw_status=?, sr_order_id=?, shipment_id=?, awb=?, courier_name=COALESCE(NULLIF(?, ''), courier_name),
    courier_id=COALESCE(NULLIF(?, ''), courier_id), booked_paise=COALESCE(?, booked_paise, quoted_paise), tracking_url=COALESCE(NULLIF(?, ''), tracking_url), error='', needs_check=0, updated_at=? WHERE id=?`,
  [b.raw_status || '', b.sr_order_id || '', b.shipment_id || '', b.awb || '', b.courier_name || '', b.courier_id || '', b.booked_paise ?? null, b.tracking_url || '', nowIST(), attemptId]);
  const a = await db.one('SELECT order_id FROM delivery_attempts WHERE id=?', [attemptId]);
  await db.query("UPDATE online_orders SET delivery_state='courier_accepted', updated_at=? WHERE id=?", [nowIST(), a.order_id]);
  await note(a.order_id, 'courier_accepted', { attempt: attemptId, source: 'courier', raw: b.raw_status || '', reason: b.awb ? `AWB ${b.awb}` : '', user: user ? user.id : null });
}

// A booking whose answer was lost: find it by our merchant reference before anyone books again. If the courier cannot be
// asked, the attempt stays "to be checked": staff look in the Shiprocket dashboard and record what they find.
async function checkBooking(attemptId, user) {
  const a = await db.one('SELECT * FROM delivery_attempts WHERE id=?', [attemptId]);
  if (!a || a.state !== 'unknown' && a.state !== 'requested') return { attempt: a && await attemptOut(a.id) };
  const ad = provider.adapter();
  let found = null;
  try { found = ad ? await ad.find(a.merchant_ref) : null; } catch (e) {
    await db.query('UPDATE delivery_attempts SET state=\'unknown\', needs_check=1, error=?, updated_at=? WHERE id=?', [`Look-up failed: ${e.message}`.slice(0, 250), nowIST(), a.id]);
    throw new UserError(`Not sure if the rider was booked. Open the Shiprocket dashboard, search ${a.merchant_ref}, then press "Checked" on this order.`, 409);
  }
  if (found) { await booked(a.id, found, user); return { attempt: await attemptOut(a.id), recovered: true }; }
  await db.query("UPDATE delivery_attempts SET state='unknown', needs_check=1, updated_at=? WHERE id=?", [nowIST(), a.id]);
  throw new UserError(`The courier has no booking ${a.merchant_ref} yet. Check the Shiprocket dashboard; if it is not there, press "Checked: not booked" and dispatch again.`, 409);
}
// staff looked in the dashboard: booked (with its AWB) or not booked (a new attempt may follow)
async function markChecked(attemptId, body, user) {
  const a = await db.one('SELECT * FROM delivery_attempts WHERE id=?', [attemptId]);
  if (!a || !['unknown', 'requested'].includes(a.state)) throw new UserError('Nothing to check on this attempt.');
  const noteTxt = String(body.note || '').trim().slice(0, 200);
  if (body.result === 'booked') {
    const awb = String(body.awb || '').trim().slice(0, 40);
    if (!awb) throw new UserError('Type the AWB / reference shown in the Shiprocket dashboard.');
    await booked(a.id, { awb, raw_status: 'Checked in dashboard', booked_paise: body.fare ? P0(body.fare) : null }, user);
  } else {
    await db.query("UPDATE delivery_attempts SET state='failed', status='booking_failed', needs_check=0, error='Not booked (checked in the dashboard)', updated_at=? WHERE id=?", [nowIST(), a.id]);
    await note(a.order_id, 'booking_failed', { attempt: a.id, source: 'staff', reason: 'Checked in the Shiprocket dashboard: not booked', user: user.id });
  }
  await db.query('UPDATE delivery_attempts SET checked_note=? WHERE id=?', [noteTxt, a.id]);
  return { attempt: await attemptOut(a.id) };
}

// A rider booked by hand in the Shiprocket app (genuine booking): its reference and fare.
async function manualBooking(orderId, body, user) {
  const ref = String(body.reference || '').trim().slice(0, 40);
  const fare = P0(body.fare);
  if (ref.length < 3) throw new UserError('Type the booking reference / AWB from Shiprocket.');
  if (!fare) throw new UserError('Type the fare Shiprocket charged (₹).');
  const url = String(body.tracking_url || '').trim();
  if (url && !/^https:\/\/[^\s"'<>]+$/.test(url)) throw new UserError('The tracking link must start with https://');
  return db.tx(async (q) => {
    const o = await orderFor(q, orderId);
    if (o.mode !== 'delivery' || !o.sale_id) throw new UserError('Bill & pack this delivery order first.');
    const open = await q.one('SELECT id FROM delivery_attempts WHERE order_id=? AND state IN (?)', [o.id, OPEN_ATTEMPT]);
    if (open) throw new UserError('This order already has a rider booking: cancel or check it first.');
    const n = Number((await q.one('SELECT COUNT(*) n FROM delivery_attempts WHERE order_id=?', [o.id])).n) + 1;
    const pricing = JSON.parse(o.pricing || '{}');
    const r = await q(`INSERT INTO delivery_attempts (order_id, attempt_no, dispatch_key, merchant_ref, provider, manual, state, status, awb, courier_name, tracking_url,
      quoted_paise, booked_paise, created_by, created_at, updated_at) VALUES (?,?,?,?, 'shiprocket', 1, 'booked', 'courier_accepted', ?,?,?,?,?,?,?,?)`,
    [o.id, n, `${o.id}:${n}`, `${o.number}-${n}`, ref, String(body.courier_name || 'Shiprocket Quick').slice(0, 80), url, pricing.courier_paise ?? null, fare, user.id, nowIST(), nowIST()]);
    await q("UPDATE online_orders SET delivery_state='courier_accepted', updated_at=? WHERE id=?", [nowIST(), o.id]);
    await event(q, o.id, 'manual_booking', { attempt: r.insertId, source: 'staff', user: user.id, reason: `Ref ${ref}, fare ₹${rs(fare)}` });
    await audit({ user_id: user.id, action: 'online_order', value: rs(fare), summary: `Online order ${o.number}: rider booked by hand (${ref}, ₹${rs(fare)})` }, q);
    return { attempt_id: r.insertId };
  });
}

// Ask the courier for the latest status (when a webhook may have been missed, or its order is uncertain).
async function refresh(orderId) {
  const a = await db.one("SELECT * FROM delivery_attempts WHERE order_id=? AND state IN ('booked') AND manual=0 ORDER BY id DESC LIMIT 1", [orderId]);
  if (!a) throw new UserError('No rider booking to look up.');
  const ad = provider.needAdapter();
  const t = await ad.track(a).catch((e) => { throw new UserError(`Could not read the status: ${e.message}`); });
  let changed = 0;
  for (const ev of (t.events || []).slice().reverse()) {
    const st = provider.mapStatus(ev.code, ev.raw);
    if (st && (await courierStep(a.id, st, { raw: ev.raw, time: providerTime(ev.time), source: 'courier_poll', dedupeKey: `${ev.time}|${ev.raw}` })).applied) changed += 1;
  }
  const st = provider.mapStatus(t.status_code, t.current);
  if (st) {
    const r = await courierStep(a.id, st, { raw: t.current || String(t.status_code), source: 'courier_poll', dedupeKey: `now|${t.status_code}|${t.current}`,
      extra: { tracking_url: /^https:\/\//.test(t.track_url) ? t.track_url : '', eta: t.eta, pod_url: t.pod, awb: t.awb } });
    if (r.applied) changed += 1;
  }
  return { changed, attempt: await attemptOut(a.id) };
}

async function cancelBooking(attemptId, body, user) {
  const reason = String(body.reason || '').trim().slice(0, 200);
  if (reason.length < 3) throw new UserError('Why is the rider cancelled?');
  const a = await db.one('SELECT * FROM delivery_attempts WHERE id=?', [attemptId]);
  if (!a || !['booked', 'unknown'].includes(a.state)) throw new UserError('This booking is not active.');
  if (['picked_up', 'on_the_way', 'delivered'].includes(a.status)) throw new UserError('The rider already has the basket: it cannot be cancelled here.');
  if (!a.manual) {
    const ad = provider.needAdapter();
    await ad.cancel(a).catch((e) => { throw new UserError(`Shiprocket did not cancel it: ${e.message}. Cancel in the Shiprocket dashboard, then try again.`); });
  }
  const charge = P0(body.cancel_charge);
  await db.query("UPDATE delivery_attempts SET state='cancelled', status='cancelled', cancel_charge_paise=?, needs_check=0, updated_at=? WHERE id=?", [charge, nowIST(), a.id]);
  await db.query("UPDATE online_orders SET delivery_state='cancelled', updated_at=? WHERE id=?", [nowIST(), a.order_id]);
  await note(a.order_id, 'cancelled', { attempt: a.id, source: 'staff', user: user.id, reason: `${reason}${charge ? ` (courier charge ₹${rs(charge)})` : ''}` });
  return { attempt: await attemptOut(a.id) };
}

// ---------------------------------------------------------------- the courier's webhook (Shiprocket → Settings → API → Webhooks)
function webhookOk(req) {
  const want = process.env.SHIPROCKET_WEBHOOK_TOKEN || '';
  const got = String(req.headers['x-api-key'] || '');
  if (!want || want.length < 12) return false;
  const a = Buffer.from(got); const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function webhook(body) {
  const b = body || {};
  const awb = String(b.awb || '').trim();
  const ref = String(b.order_id || '').trim();
  const a = (awb && await db.one('SELECT * FROM delivery_attempts WHERE awb=? ORDER BY id DESC LIMIT 1', [awb]))
    || (ref && await db.one('SELECT * FROM delivery_attempts WHERE merchant_ref=? ORDER BY id DESC LIMIT 1', [ref]))
    || (b.sr_order_id && await db.one('SELECT * FROM delivery_attempts WHERE sr_order_id=? ORDER BY id DESC LIMIT 1', [String(b.sr_order_id)]));
  if (!a) return { matched: false };
  const code = Number(b.current_status_id || b.shipment_status_id) || null;
  const raw = String(b.current_status || b.shipment_status || '').slice(0, 80);
  const st = provider.mapStatus(code, raw);
  const time = providerTime(b.current_timestamp) || null;
  const r = await courierStep(a.id, st, { raw: raw || String(code), time, source: 'courier_hook', dedupeKey: `${b.current_timestamp}|${code}|${raw}`,
    extra: { awb, eta: b.etd ? String(b.etd) : '' } });
  return { matched: true, applied: r.applied, duplicate: !!r.duplicate };
}

// ---------------------------------------------------------------- payments, cash on delivery, refunds, costs
async function verifyPayment(orderId, body, user) {
  const ref = String(body.ref || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 40);
  const amount = P0(body.amount);
  if (ref.length < 6) throw new UserError('Type the UPI transaction number (UTR) you see in the shop\'s UPI app.');
  return db.tx(async (q) => {
    const o = await orderFor(q, orderId);
    if (o.pay_pref !== 'upi') throw new UserError('This order is cash on delivery.');
    if (o.pay_status === 'verified') {
      if (o.pay_verified_ref === ref) return { already: true };              // the same confirmation twice changes nothing
      throw new UserError(`Payment was already confirmed with ${o.pay_verified_ref}.`);
    }
    const pricing = JSON.parse(o.pricing || '{}');
    const due = pricing.total_paise || paise(o.est_items) + paise(o.delivery_charge);
    if (!amount) throw new UserError('Type the amount received.');
    await q("UPDATE online_orders SET pay_status='verified', pay_verified_ref=?, pay_verified_paise=?, pay_verified_at=?, pay_verified_by=?, settlement='pending', updated_at=? WHERE id=?",
      [ref, amount, nowIST(), user.id, nowIST(), o.id]);
    await event(q, o.id, 'payment_verified', { source: 'staff', user: user.id, reason: `UPI ${ref}, ₹${rs(amount)}${amount !== due ? ` (order total ₹${rs(due)})` : ''}` });
    await audit({ user_id: user.id, action: 'online_order', value: rs(amount), summary: `Online order ${o.number}: UPI payment received ${ref} ₹${rs(amount)}` }, q);
    return { verified: true, short_paise: Math.max(0, due - amount) };
  });
}

async function cod(orderId, body, user) {
  const act = body.action;
  return db.tx(async (q) => {
    const o = await orderFor(q, orderId);
    if (o.pay_pref === 'upi') throw new UserError('This order was paid online.');
    const amt = P0(body.amount);
    if (act === 'collected') {
      await q("UPDATE online_orders SET cod_status='collected', cod_collected_paise=?, updated_at=? WHERE id=?", [amt || o.cod_expected_paise, nowIST(), o.id]);
      await event(q, o.id, 'cod_collected', { source: 'staff', user: user.id, reason: `₹${rs(amt || o.cod_expected_paise || 0)}` });
    } else if (act === 'refused') {
      await q("UPDATE online_orders SET cod_status='refused', cod_collected_paise=0, updated_at=? WHERE id=?", [nowIST(), o.id]);
      await event(q, o.id, 'cod_refused', { source: 'staff', user: user.id, reason: String(body.note || '').slice(0, 200) });
    } else if (act === 'remitted') {
      const date = String(body.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserError('Choose the remittance date.');
      if (!amt) throw new UserError('Type the amount remitted to the bank.');
      const ded = P0(body.deductions);
      const remitted = (o.cod_remitted_paise || 0) + amt;
      const outstanding = (o.cod_collected_paise ?? o.cod_expected_paise ?? 0) - remitted - (o.cod_deduction_paise || 0) - ded;
      await q(`UPDATE online_orders SET cod_status=?, cod_remitted_paise=?, cod_deduction_paise=cod_deduction_paise+?, cod_remit_date=?, cod_remit_ref=?, updated_at=? WHERE id=?`,
        [outstanding > 0 ? 'part_remitted' : 'remitted', remitted, ded, date, String(body.ref || '').slice(0, 60), nowIST(), o.id]);
      await event(q, o.id, 'cod_remitted', { source: 'staff', user: user.id, reason: `₹${rs(amt)} on ${date}${ded ? `, deductions ₹${rs(ded)}` : ''}${body.ref ? `, ref ${body.ref}` : ''}` });
    } else throw new UserError('Unknown step.');
    return { ok: true };
  });
}

async function refund(orderId, body, user) {
  const goods = P0(body.goods); const del = P0(body.delivery); const charge = P0(body.courier_charge);
  if (!goods && !del && !charge) throw new UserError('Type the grocery amount, the delivery fee refunded or the courier\'s charge.');
  const o = await db.one('SELECT * FROM online_orders WHERE id=?', [orderId]);
  if (!o) throw new UserError('Order not found.', 404);
  const pricing = JSON.parse(o.pricing || '{}');
  const paidDelivery = pricing.customer_paise ?? paise(o.delivery_charge || '0');
  const before = await db.one('SELECT COALESCE(SUM(delivery_paise),0) d FROM delivery_refunds WHERE order_id=?', [o.id]);
  if (Number(before.d) + del > paidDelivery) throw new UserError(`At most ₹${rs(paidDelivery - Number(before.d))} of the delivery fee can be refunded.`);
  await db.query('INSERT INTO delivery_refunds (order_id, goods_paise, delivery_paise, courier_charge_paise, method, reference, note, user_id, at) VALUES (?,?,?,?,?,?,?,?,?)',
    [o.id, goods, del, charge, String(body.method || '').slice(0, 10), String(body.ref || '').slice(0, 60), String(body.note || '').slice(0, 200), user.id, nowIST()]);
  await note(o.id, 'refund', { source: 'staff', user: user.id, reason: `Groceries ₹${rs(goods)}, delivery fee ₹${rs(del)}${charge ? `, courier charge to the shop ₹${rs(charge)}` : ''}` });
  return { ok: true };
}

async function setCosts(attemptId, body, user) {
  const a = await db.one('SELECT * FROM delivery_attempts WHERE id=?', [attemptId]);
  if (!a) throw new UserError('Not found.', 404);
  const val = (k) => (body[k] === undefined || body[k] === '' ? null : P0(body[k]));
  await db.query(`UPDATE delivery_attempts SET invoiced_paise=COALESCE(?, invoiced_paise), wallet_paise=COALESCE(?, wallet_paise), credit_paise=COALESCE(?, credit_paise),
    extra_paise=COALESCE(?, extra_paise), cancel_charge_paise=COALESCE(?, cancel_charge_paise), updated_at=? WHERE id=?`,
  [val('invoiced'), val('wallet'), val('credit'), val('extra'), val('cancel_charge'), nowIST(), a.id]);
  await audit({ user_id: user.id, action: 'delivery_cost', summary: `Courier costs for ${a.merchant_ref} updated` });
  return { attempt: await attemptOut(a.id) };
}

// Courier statement / wallet / remittance / gateway settlement lines (CSV exported from the dashboards):
// kind,date,awb,merchant_ref,amount,reference   kinds: freight, wallet_debit, credit, extra, cancel_charge, cod_remit, topup, settlement
const KINDS = ['freight', 'wallet_debit', 'credit', 'extra', 'cancel_charge', 'cod_remit', 'topup', 'settlement'];
async function importStatement(csv, user) {
  const rows = String(csv || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!rows.length) throw new UserError('The file is empty.');
  const head = rows[0].toLowerCase().split(',').map((h) => h.trim());
  const at = (k) => head.indexOf(k);
  if (at('kind') < 0 || at('amount') < 0 || at('date') < 0) throw new UserError('The first line must name the columns: kind,date,awb,merchant_ref,amount,reference');
  const out = { added: 0, duplicate: 0, matched: 0, unmatched: [], bad: [] };
  for (const [i, line] of rows.slice(1).entries()) {
    const c = line.split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
    const kind = (c[at('kind')] || '').toLowerCase();
    const date = c[at('date')] || '';
    let amount; try { amount = paise(c[at('amount')]); } catch (_) { amount = null; }
    if (!KINDS.includes(kind) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || amount === null) { out.bad.push(i + 2); continue; }
    const awb = at('awb') >= 0 ? (c[at('awb')] || '').slice(0, 40) : '';
    const mref = at('merchant_ref') >= 0 ? (c[at('merchant_ref')] || '').slice(0, 50) : '';
    const ref = at('reference') >= 0 ? (c[at('reference')] || '').slice(0, 80) : '';
    const hash = sha([kind, date, awb, mref, amount, ref].join('|'));
    let a = null; let orderId = null;
    if (awb) a = await db.one('SELECT id, order_id FROM delivery_attempts WHERE awb=? ORDER BY id DESC LIMIT 1', [awb]);
    if (!a && mref) a = await db.one('SELECT id, order_id FROM delivery_attempts WHERE merchant_ref=?', [mref]);
    if (a) orderId = a.order_id;
    else if (mref) { const o = await db.one('SELECT id FROM online_orders WHERE number=?', [mref.replace(/-\d+$/, '')]); orderId = o ? o.id : null; }
    const r = await db.query(`INSERT IGNORE INTO courier_statement (line_hash, kind, awb, merchant_ref, reference, amount_paise, line_date, attempt_id, order_id, imported_at, user_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [hash, kind, awb, mref, ref, amount, date, a ? a.id : null, orderId, nowIST(), user.id]);
    if (!r.affectedRows) { out.duplicate += 1; continue; }
    out.added += 1;
    if (kind === 'topup') continue;                            // money put into the wallet: not a delivery cost by itself
    if (!orderId) { out.unmatched.push(i + 2); continue; }
    out.matched += 1;
    if (a && kind === 'freight') await db.query('UPDATE delivery_attempts SET invoiced_paise=COALESCE(invoiced_paise,0)+? WHERE id=?', [amount, a.id]);
    if (a && kind === 'wallet_debit') await db.query('UPDATE delivery_attempts SET wallet_paise=COALESCE(wallet_paise,0)+? WHERE id=?', [amount, a.id]);
    if (a && kind === 'credit') await db.query('UPDATE delivery_attempts SET credit_paise=credit_paise+? WHERE id=?', [amount, a.id]);
    if (a && kind === 'extra') await db.query('UPDATE delivery_attempts SET extra_paise=extra_paise+? WHERE id=?', [amount, a.id]);
    if (a && kind === 'cancel_charge') await db.query('UPDATE delivery_attempts SET cancel_charge_paise=cancel_charge_paise+? WHERE id=?', [amount, a.id]);
    if (kind === 'cod_remit') {
      const o = await db.one('SELECT * FROM online_orders WHERE id=?', [orderId]);
      const remitted = (o.cod_remitted_paise || 0) + amount;
      const owed = (o.cod_collected_paise ?? o.cod_expected_paise ?? 0) - (o.cod_deduction_paise || 0);
      await db.query('UPDATE online_orders SET cod_remitted_paise=?, cod_status=?, cod_remit_date=?, cod_remit_ref=? WHERE id=?',
        [remitted, remitted >= owed ? 'remitted' : 'part_remitted', date, ref, orderId]);
      await note(orderId, 'cod_remitted', { source: 'import', reason: `₹${rs(amount)} on ${date} (statement)` });
    }
    if (kind === 'settlement') await db.query("UPDATE online_orders SET settlement='settled' WHERE id=?", [orderId]);
  }
  return out;
}

// ---------------------------------------------------------------- views
async function attemptOut(id) {
  const a = await db.one('SELECT * FROM delivery_attempts WHERE id=?', [id]);
  return a && { ...a, label: LABEL[a.status] || a.status };
}
async function forStaff(orderId) {
  const o = await db.one('SELECT * FROM online_orders WHERE id=?', [orderId]);
  if (!o) throw new UserError('Order not found.', 404);
  const attempts = (await db.query('SELECT * FROM delivery_attempts WHERE order_id=? ORDER BY id', [o.id])).map((a) => ({ ...a, label: LABEL[a.status] || a.status }));
  const events = (await db.query('SELECT * FROM delivery_events WHERE order_id=? ORDER BY event_time, id', [o.id])).map((e) => ({ ...e, label: LABEL[e.status] || e.status }));
  const refunds = await db.query('SELECT * FROM delivery_refunds WHERE order_id=? ORDER BY id', [o.id]);
  return { provider: o.delivery_provider, pricing: o.pricing ? JSON.parse(o.pricing) : null, drop: { lat: o.drop_lat, lng: o.drop_lng, pincode: o.drop_pincode,
    recipient: o.recipient, recipient_phone: o.recipient_phone }, delivery_state: o.delivery_state, delivery_label: LABEL[o.delivery_state] || '',
  pay: { pref: o.pay_pref, status: o.pay_status, claimed_ref: o.pay_ref, verified_ref: o.pay_verified_ref, verified_paise: o.pay_verified_paise, settlement: o.settlement },
  cod: { status: o.cod_status, expected: o.cod_expected_paise, collected: o.cod_collected_paise, remitted: o.cod_remitted_paise, deductions: o.cod_deduction_paise,
    remit_date: o.cod_remit_date, remit_ref: o.cod_remit_ref },
  attempts, events, refunds, simulated: !!o.simulated, connected: provider.mode() };
}
// The customer's own order page: their payment, amount, the steps with times, ETA, tracking link and proof of delivery.
// Never the courier's price, the store fee or the shop's costs; the rider's phone only when the courier gave it.
async function forCustomer(o) {
  const evs = await db.query('SELECT status, event_time, raw_status, source FROM delivery_events WHERE order_id=? AND applied=1 ORDER BY event_time, id', [o.id]);
  const a = await db.one("SELECT * FROM delivery_attempts WHERE order_id=? AND state IN ('booked','delivered','returned') ORDER BY id DESC LIMIT 1", [o.id]);
  const refunds = await db.one('SELECT COALESCE(SUM(goods_paise),0) g, COALESCE(SUM(delivery_paise),0) d FROM delivery_refunds WHERE order_id=?', [o.id]);
  const pricing = o.pricing ? JSON.parse(o.pricing) : null;
  return { by: o.delivery_provider === 'quick' ? 'Shiprocket Quick' : '', state: o.delivery_state, state_label: LABEL[o.delivery_state] || '',
    steps: evs.filter((e) => !CUSTOMER_HIDDEN.has(e.status)).map((e) => ({ status: e.status, label: LABEL[e.status] || e.status, at: e.event_time })),
    eta: a ? a.eta : '', tracking_url: a && /^https:\/\//.test(a.tracking_url) ? a.tracking_url : '', proof: a && /^https:\/\//.test(a.pod_url) ? a.pod_url : '',
    rider: a && a.rider_phone ? { name: a.rider_name, phone: a.rider_phone } : null,
    payment: { method: o.pay_pref === 'upi' ? 'UPI' : 'Cash on delivery', status: o.pay_pref === 'upi' ? (o.pay_status === 'verified' ? 'Received' : o.pay_ref ? 'Checking' : 'Not paid yet')
      : ({ collected: 'Paid', refused: 'Refused' }[o.cod_status] || 'Pay on delivery'), amount: pricing ? rs(pricing.total_paise) : null },
    delivery_charge: pricing ? rs(pricing.customer_paise) : null, free_delivery: pricing ? !!pricing.free : false,
    refunded: Number(refunds.g) || Number(refunds.d) ? { groceries: rs(Number(refunds.g)), delivery: rs(Number(refunds.d)) } : null };
}

// Staff: orders that need attention (booking to check, failed pickup, booked but not delivered, payment not checked).
async function queue() {
  const rows = await db.query(`SELECT o.id, o.number, o.name, o.status, o.delivery_state, o.pay_pref, o.pay_status, o.simulated, a.id attempt_id, a.state, a.status att_status,
      a.needs_check, a.merchant_ref, a.awb, a.updated_at, a.error FROM online_orders o
    LEFT JOIN delivery_attempts a ON a.id=(SELECT MAX(id) FROM delivery_attempts WHERE order_id=o.id)
    WHERE o.mode='delivery' AND o.status IN ('accepted','packing','ready','out') ORDER BY o.id`);
  return rows.map((r) => ({ ...r, label: LABEL[r.att_status || r.delivery_state] || '',
    attention: r.needs_check || r.state === 'unknown' ? 'Check the booking in the Shiprocket dashboard' : r.att_status === 'pickup_failed' ? 'Pickup failed: book again'
      : r.state === 'failed' ? 'Rider request failed: try again or book by hand' : r.state === 'cancelled' ? 'Booking cancelled: book again'
        : r.pay_pref === 'upi' && r.pay_status !== 'verified' ? 'Check the UPI payment' : r.status === 'ready' && !r.attempt_id ? 'Ready: dispatch with Shiprocket Quick' : '' }));
}

// ---------------------------------------------------------------- Owner → Delivery settings
async function getSettings() {
  const s = await settings.load();
  const out = Object.fromEntries(settings.DELIVERY_KEYS.map((k) => [k, s[k]]));
  return { settings: out, connected: provider.mode(), webhook_token_set: !!process.env.SHIPROCKET_WEBHOOK_TOKEN, docs: provider.DOCS_READ,
    features: { quote: true, booking: true, tracking: true, webhook: true, cancel: true, order_lookup: true, quote_expiry: false, idempotency_key: false,
      rider_location: false, delivery_otp: false, statement_api: false } };
}
async function saveSettings(v, user) {
  const cur = await settings.load();
  const out = {};
  const keep = (k, val) => { if (v[k] !== undefined) out[k] = val; };
  keep('delivery_provider', v.delivery_provider === 'quick' ? 'quick' : 'own');
  for (const k of ['pickup_lat', 'pickup_lng']) {
    if (v[k] === undefined) continue;
    const n = Number(v[k]);
    if (!Number.isFinite(n) || !(k === 'pickup_lat' ? n > 12 && n < 14 : n > 79 && n < 81)) throw new UserError('The pickup pin must be in Chennai.');
    out[k] = n.toFixed(7);
  }
  keep('pickup_address', String(v.pickup_address || '').trim().slice(0, 200));
  if (v.pickup_pincode !== undefined) { if (!/^\d{6}$/.test(String(v.pickup_pincode).trim())) throw new UserError('Pickup PIN code: 6 digits.'); out.pickup_pincode = String(v.pickup_pincode).trim(); }
  keep('pickup_contact', String(v.pickup_contact || '').trim().slice(0, 60));
  if (v.pickup_phone !== undefined) { const p = String(v.pickup_phone).replace(/\D/g, '').slice(-10); if (p && !/^[6-9]\d{9}$/.test(p)) throw new UserError('Pickup phone: 10 digits.'); out.pickup_phone = p; }
  keep('pickup_note', String(v.pickup_note || '').trim().slice(0, 200));
  keep('pickup_sr_location', String(v.pickup_sr_location || '').trim().slice(0, 36));
  keep('pickup_confirmed', v.pickup_confirmed === '1' || v.pickup_confirmed === true ? '1' : '0');
  const money = (k, label, { allowEmpty = false, max = 100000 } = {}) => {
    if (v[k] === undefined) return;
    const s = String(v[k]).trim();
    if (!s && allowEmpty) { out[k] = ''; return; }
    let p; try { p = paise(s); } catch (_) { p = null; }
    if (p === null || p < 0 || p > max * 100) throw new UserError(`${label}: type an amount in rupees.`);
    out[k] = rs(p);
  };
  money('delivery_store_fee', 'Store fee', { max: 500 });
  money('free_delivery_above', 'Free delivery threshold', { allowEmpty: true });
  money('delivery_plan_rate', 'Planning rate per km', { max: 200 });
  keep('free_delivery_on', v.free_delivery_on === '1' || v.free_delivery_on === true ? '1' : '0');
  const on = (out.free_delivery_on ?? cur.free_delivery_on) === '1';
  const thr = out.free_delivery_above ?? cur.free_delivery_above;
  if (on && !(P0(thr) > 0)) throw new UserError('To switch free delivery on, type the amount (more than ₹0) the basket must reach.');
  keep('delivery_tax_basis', ['inclusive', 'plus_gst18'].includes(v.delivery_tax_basis) ? v.delivery_tax_basis : '');
  keep('delivery_cod_full', v.delivery_cod_full === '1' || v.delivery_cod_full === true ? '1' : '0');
  for (const [k, lo, hi] of [['delivery_quote_minutes', 2, 60], ['delivery_pack_g', 0, 5000], ['delivery_piece_g', 10, 5000], ['delivery_bike_max_kg', 1, 50]]) {
    if (v[k] === undefined) continue;
    const n = Math.round(Number(v[k]));
    if (!Number.isFinite(n) || n < lo || n > hi) throw new UserError(`${k.replace(/_/g, ' ')}: between ${lo} and ${hi}.`);
    out[k] = String(n);
  }
  const moved = (out.pickup_lat && out.pickup_lat !== Number(cur.pickup_lat).toFixed(7)) || (out.pickup_lng && out.pickup_lng !== Number(cur.pickup_lng).toFixed(7));
  if (out.delivery_provider === 'quick' && cur.delivery_provider !== 'quick' && provider.mode() === 'off') {
    throw new UserError('Connect Shiprocket first (SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in Hostinger), then switch delivery to Shiprocket Quick.');
  }
  await settings.save(out);
  // a new pickup pin: prices already given no longer apply; the area distances are measured from the old pin (shown as stale)
  if (moved) await db.query('UPDATE delivery_quotes SET expires_at=? WHERE order_id IS NULL AND expires_at > ?', [nowIST(), nowIST()]);
  await audit({ user_id: user.id, action: 'settings', summary: `Delivery settings: ${Object.entries(out).map(([k, x]) => `${k}=${x}`).join(', ').slice(0, 400)}` });
  return getSettings();
}

// ---------------------------------------------------------------- Chennai area estimates (planning only)
let seeded = false;
async function seedAreas() {
  if (seeded) return;
  const n = await db.one('SELECT COUNT(*) n FROM delivery_areas');
  if (Number(n.n) === 0) {
    const data = require('../data/chennai_areas.json');
    const origin = `${data.origin.lat.toFixed(6)},${data.origin.lng.toFixed(6)}`;
    const rows = data.areas.map((a) => [a.kind, String(a.name).slice(0, 120), String(a.alt || '').slice(0, 120), a.ward || null, String(a.zone || '').slice(0, 40),
      a.km, a.lat, a.lng, String(a.ref || '').slice(0, 40), origin, data.source.slice(0, 250), data.collected]);
    for (let i = 0; i < rows.length; i += 200) {
      await db.query('INSERT INTO delivery_areas (kind, name, alt_name, ward, zone, road_km, lat, lng, ref, origin, source, collected) VALUES ?', [rows.slice(i, i + 200)]);
    }
  }
  seeded = true;
}
async function areas(qText = '', limit = 30) {
  await seedAreas();
  const cfg = await settings.load();
  const like = `%${String(qText).trim().slice(0, 60)}%`;
  const rows = await db.query(`SELECT * FROM delivery_areas WHERE name LIKE ? OR alt_name LIKE ? OR zone LIKE ? OR CAST(ward AS CHAR)=? ORDER BY road_km LIMIT ?`,
    [like, like, like, String(qText).trim(), Math.min(Number(limit) || 30, 200)]);
  return rows.map((a) => estimateRow(cfg, a));
}
function estimateRow(cfg, a, merchPaise = 0) {
  const rate = P0(cfg.delivery_plan_rate);
  const courier = Math.round(Number(a.road_km) * rate);
  const p = price(cfg, courier, merchPaise);
  return { id: a.id, kind: a.kind, name: a.name, alt_name: a.alt_name, ward: a.ward, zone: a.zone, road_km: Number(a.road_km), lat: Number(a.lat), lng: Number(a.lng),
    planning_courier: rs(courier), store_fee: rs(p.store_fee_paise), planning_paid: rs(p.gross_paise), stale: a.origin !== pickupKey(cfg).replace(/(\.\d{6})\d*/g, '$1'),
    source: a.source, collected: a.collected, nearby_metro: a.zone === 'Nearby metro sample' };
}
// Staff compare: road distance and planning estimate (area point) with the live courier price for a pin and a basket value.
async function estimate(body) {
  const cfg = await settings.load();
  await seedAreas();
  const merch = P0(body.basket);
  let area = null;
  if (Number(body.area_id)) area = await db.one('SELECT * FROM delivery_areas WHERE id=?', [Number(body.area_id)]);
  const lat = area ? Number(area.lat) : Number(body.lat);
  const lng = area ? Number(area.lng) : Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new UserError('Choose an area or a map point.');
  const out = { area: area ? estimateRow(cfg, area, merch) : null, straight_km: provider.km(pickupOf(cfg), { lat, lng }).toFixed(2), live: null };
  const ad = provider.adapter();
  if (!ad) out.live = { available: false, message: 'Shiprocket is not connected yet: no live price.' };
  else {
    try {
      const opts = await ad.quote({ pickup: pickupOf(cfg), drop: { lat, lng, pincode: String(body.pincode || '') }, weightKg: Math.max(0.5, Number(body.weight_kg) || 3), cod: false });
      const total = (o) => (cfg.delivery_tax_basis === 'plus_gst18' ? Math.round(o.paise * 1.18) : o.paise);
      const best = opts.reduce((m, o) => (total(o) < total(m) ? o : m));
      const p = price(cfg, total(best), merch);
      out.live = { available: true, test: ad.simulated, courier: best.courier_name, eta: best.eta, courier_quote: rs(p.courier_paise), store_fee: rs(p.store_fee_paise),
        gross: rs(p.gross_paise), free_discount: rs(p.discount_paise), customer_pays: rs(p.customer_paise), order_total: rs(p.total_paise),
        tax_basis: cfg.delivery_tax_basis || (ad.simulated ? 'inclusive' : 'not chosen') };
    } catch (e) {
      out.live = { available: false, message: e instanceof provider.CourierError ? REASONS[e.kind] || e.message : e.message };
    }
  }
  if (out.area) { const p = price(cfg, P0(out.area.planning_courier), merch); Object.assign(out.area, { free_discount: rs(p.discount_paise), customer_pays: rs(p.customer_paise) }); }
  return out;
}

// ---------------------------------------------------------------- accounts: summary and CSV
// Date basis: orders, merchandise, delivery fees and discounts by the order's date (IST); courier spend by the attempt's date;
// refunds by refund date; COD remitted by remittance date. Completed = order done (or courier cost confirmed by an invoice /
// wallet debit); the rest is shown as pending. Simulated (test) records are left out unless asked for.
async function report({ from, to, test = false }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) throw new UserError('Choose the dates.');
  const sim = test ? 1 : 0;
  const ords = await db.query(`SELECT o.*, (SELECT COALESCE(SUM(goods_paise),0) FROM delivery_refunds r WHERE r.order_id=o.id) ref_goods,
      (SELECT COALESCE(SUM(delivery_paise),0) FROM delivery_refunds r WHERE r.order_id=o.id) ref_delivery
    FROM online_orders o WHERE o.created_at >= ? AND o.created_at < DATE_ADD(?, INTERVAL 1 DAY) AND o.simulated=? ORDER BY o.id`, [from, to, sim]);
  const atts = await db.query(`SELECT a.*, o.number, o.pricing FROM delivery_attempts a JOIN online_orders o ON o.id=a.order_id
    WHERE a.created_at >= ? AND a.created_at < DATE_ADD(?, INTERVAL 1 DAY) AND (a.simulated=? OR o.simulated=?) AND (a.simulated + o.simulated > 0) = ? ORDER BY a.id`, [from, to, sim, sim, sim === 1]);
  const s = { orders: ords.length, by_status: {}, deliveries_by_state: {}, merchandise_done: 0, merchandise_open: 0, delivery_fees_collected: 0, delivery_fees_refunded: 0,
    delivery_fees_pending: 0, store_fees_collected: 0, store_fees_foregone: 0, delivery_discounts: 0, courier_spend: 0, courier_spend_pending: 0, courier_free_orders: 0,
    cod_expected: 0, cod_collected: 0, cod_remitted: 0, cod_outstanding: 0, prepaid_refunds: 0, goods_refunds: 0 };
  const rows = [];
  for (const o of ords) {
    s.by_status[o.status] = (s.by_status[o.status] || 0) + 1;
    const p = o.pricing ? JSON.parse(o.pricing) : { merch_paise: paise(o.est_items), customer_paise: paise(o.delivery_charge || '0'), store_fee_paise: 0, discount_paise: 0, free: false };
    const done = o.status === 'done';
    if (o.status !== 'cancelled') { if (done) s.merchandise_done += p.merch_paise; else s.merchandise_open += p.merch_paise; }
    if (o.mode === 'delivery' && o.status !== 'cancelled') {
      if (done) {
        s.delivery_fees_collected += p.customer_paise;
        if (p.customer_paise > 0) s.store_fees_collected += p.store_fee_paise;
        s.delivery_discounts += p.discount_paise;
        if (p.free) s.store_fees_foregone += p.store_fee_paise;
      } else s.delivery_fees_pending += p.customer_paise;
    }
    s.delivery_fees_refunded += Number(o.ref_delivery);
    s.goods_refunds += Number(o.ref_goods);
    if (o.pay_pref === 'upi') s.prepaid_refunds += Number(o.ref_goods) + Number(o.ref_delivery);
    if (o.cod_expected_paise) {
      s.cod_expected += o.cod_expected_paise;
      s.cod_collected += o.cod_collected_paise || 0;
      s.cod_remitted += o.cod_remitted_paise || 0;
      if (o.cod_status && o.cod_status !== 'refused') s.cod_outstanding += Math.max(0, (o.cod_collected_paise ?? o.cod_expected_paise) - (o.cod_remitted_paise || 0) - (o.cod_deduction_paise || 0));
    }
    rows.push({ date: o.created_at, order: o.number, status: o.status, mode: o.mode, provider: o.delivery_provider || 'own', pay: o.pay_pref,
      merchandise: rs(p.merch_paise), courier_quote: p.courier_paise !== undefined ? rs(p.courier_paise || 0) : '', store_fee: rs(p.store_fee_paise || 0),
      discount: rs(p.discount_paise || 0), delivery_charge: rs(p.customer_paise), free: p.free ? 'yes' : 'no', refund_goods: rs(Number(o.ref_goods)), refund_delivery: rs(Number(o.ref_delivery)),
      cod_expected: rs(o.cod_expected_paise || 0), cod_remitted: rs(o.cod_remitted_paise || 0) });
  }
  for (const a of atts) {
    s.deliveries_by_state[a.state] = (s.deliveries_by_state[a.state] || 0) + 1;
    if (a.state === 'failed' && !a.cancel_charge_paise && a.invoiced_paise === null && a.wallet_paise === null) continue;   // never booked: no cost
    const confirmed = a.invoiced_paise !== null ? a.invoiced_paise : a.wallet_paise;          // an invoice and a wallet debit for the same trip count once
    const base = a.state === 'cancelled' ? 0 : confirmed ?? (a.booked_paise ?? a.quoted_paise ?? 0);
    const cost = base + (a.extra_paise || 0) + (a.cancel_charge_paise || 0) - (a.credit_paise || 0);
    if (confirmed !== null || a.state === 'cancelled') s.courier_spend += cost; else s.courier_spend_pending += cost;
    if (JSON.parse(a.pricing || '{}').free) s.courier_free_orders += cost;
  }
  s.delivery_fees_net = s.delivery_fees_collected - s.delivery_fees_refunded;
  s.delivery_contribution = s.delivery_fees_net - s.courier_spend;
  const money = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === 'number' && !['orders'].includes(k) ? rs(v) : v]));
  const unmatched = await db.query('SELECT kind, line_date, awb, merchant_ref, amount_paise, reference FROM courier_statement WHERE order_id IS NULL AND kind<>\'topup\' AND line_date BETWEEN ? AND ? ORDER BY line_date', [from, to]);
  return { from, to, test: !!test, summary: money, rows, unmatched: unmatched.map((u) => ({ ...u, amount: rs(u.amount_paise) })),
    basis: {
      orders: 'order date (IST)', courier_spend: 'rider booking date (IST); confirmed by an invoice or wallet debit, else pending (booked fare or quote)',
      refunds: 'by order date', cod_remitted: 'as recorded on each order', contribution: 'net delivery fees collected − confirmed courier spend' } };
}
function reportCsv(r) {
  const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = Object.keys(r.rows[0] || { date: '', order: '' });
  const lines = [`Delivery accounts ${r.from} to ${r.to}${r.test ? ' (TEST records)' : ''}`, '', 'Summary'];
  for (const [k, v] of Object.entries(r.summary)) lines.push(`${esc(k)},${esc(typeof v === 'object' ? JSON.stringify(v) : v)}`);
  lines.push('', head.join(','), ...r.rows.map((x) => head.map((h) => esc(x[h])).join(',')));
  return lines.join('\n');
}

module.exports = { price, customerPrice, quote, useQuote, snapshot, basket, dispatch, checkBooking, markChecked, manualBooking, refresh, cancelBooking, webhookOk,
  webhook, verifyPayment, cod, refund, setCosts, importStatement, forStaff, forCustomer, queue, getSettings, saveSettings, areas, estimate, report, reportCsv,
  event, note, courierStep, LABEL, isQuick, dropOf, inChennai, pickupKey, providerTime };
