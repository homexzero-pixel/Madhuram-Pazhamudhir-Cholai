'use strict';
// The courier connection for home delivery by Shiprocket Quick.
//
// Only operations in Shiprocket's published API documentation (https://apidocs.shiprocket.in/, "Hyperlocal" section,
// read 29 November 2026) are used:
//   POST /v1/external/auth/login                      email + password of the API user → token (valid 10 days)
//   GET  /v1/external/courier/serviceability/         is_new_hyperlocal=1, lat_from/long_from/lat_to/long_to, pickup_postcode,
//                                                     delivery_postcode, cod (1/0), weight (kg) → couriers with rates
//   POST /v1/external/orders/create/adhoc             our order (order_id = our merchant reference, must be new) → order_id, shipment_id
//   POST /v1/external/courier/assign/awb              shipment_id (+ courier_id) → AWB: the rider is requested
//   GET  /v1/external/courier/track/shipment/{id}     tracking_data: shipment_status, shipment_track_activities, track_url, etd
//   GET  /v1/external/orders?search=<our reference>   find an order we may already have created (after a timeout)
//   POST /v1/external/orders/cancel                   ids: [Shiprocket order id]
//   Webhook: POST to our URL, header x-api-key = the security token set in Shiprocket (Settings → API → Webhooks)
// Not in the documentation for this account type, so not used: a quote id or quote expiry, idempotency keys, rider live location,
// delivery OTP, statement / wallet APIs (accounts import the exported CSV instead).
//
// Without SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD the courier is "not connected": checkout says live prices are not
// available and staff can record a booking made by hand. SHIPROCKET_MODE=test (never with real customers) uses the
// fixtures below; every quote, booking and order from it is marked simulated and kept out of the accounts.
const config = require('../config');
const { UserError } = require('../money');

const env = process.env;
const BASE = 'https://apiv2.shiprocket.in/v1/external';

class CourierError extends Error {
  // kind: outside (no courier serves this route) | unavailable (try again) | needs_prepaid | needs_vehicle | auth | rejected | unknown
  constructor(kind, message, extra = {}) { super(message); this.kind = kind; Object.assign(this, extra); }
}

function mode() {
  if (env.SHIPROCKET_MODE === 'test' || (config.test && env.SHIPROCKET_MODE !== 'live')) return 'test';
  if (env.SHIPROCKET_EMAIL && env.SHIPROCKET_PASSWORD) return 'live';
  return 'off';
}

// ---------------------------------------------------------------- live (documented API)
let token = null;
let tokenAt = 0;
async function call(method, path, { query, body, timeout = 15000, auth = true } = {}) {
  if (auth && (!token || Date.now() - tokenAt > 9 * 86400000)) await login();
  const url = `${BASE}${path}${query ? `?${new URLSearchParams(query)}` : ''}`;
  let r;
  try {
    r = await fetch(url, { method, signal: AbortSignal.timeout(timeout),
      headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    throw new CourierError('timeout', 'The courier did not answer in time.', { maybeDone: method !== 'GET' });
  }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && auth) { token = null; throw new CourierError('auth', 'The courier login expired. Try again.'); }
  if (r.status >= 500) throw new CourierError('unavailable', 'The courier service is busy. Try again in a minute.', { maybeDone: method !== 'GET' });
  if (!r.ok) throw new CourierError('rejected', String(d.message || (d.errors && JSON.stringify(d.errors)) || `Courier error ${r.status}`).slice(0, 240));
  return d;
}
async function login() {
  const d = await call('POST', '/auth/login', { body: { email: env.SHIPROCKET_EMAIL, password: env.SHIPROCKET_PASSWORD }, auth: false });
  if (!d.token) throw new CourierError('auth', 'Shiprocket login failed: check SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD (an API user).');
  token = d.token; tokenAt = Date.now();
}
const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
// One courier option from the serviceability answer, in paise (the documented example has "rates"; standard answers carry
// "rate" / "freight_charge" and "cod"). Missing price = not usable.
function option(x) {
  const rate = [x.rates, x.rate, x.total, x.freight_charge].map(num).find((n) => Number.isFinite(n) && n > 0);
  if (!rate) return null;
  return { courier_name: String(x.courier_name || 'Shiprocket Quick').slice(0, 80), courier_id: String(x.courier_company_id || x.id || '').slice(0, 20),
    paise: Math.round(rate * 100), cod: x.cod === undefined ? null : Number(x.cod) === 1,
    eta: String(x.etd || x.estimated_delivery_time || x.edd || (x.etd_hours ? `${x.etd_hours} h` : '') || '').slice(0, 60),
    components: Object.fromEntries(['freight_charge', 'cod_charges', 'other_charges', 'coverage_charges', 'rate', 'rates'].filter((k) => x[k] !== undefined).map((k) => [k, x[k]])),
    quote_ref: String(x.quote_id || x.quote_ref || '').slice(0, 60), expires_at: x.expires_at || x.valid_till || null };
}

const live = {
  async quote({ pickup, drop, weightKg, cod }) {
    const d = await call('GET', '/courier/serviceability/', { query: { pickup_postcode: pickup.pincode, delivery_postcode: drop.pincode || pickup.pincode,
      cod: cod ? 1 : 0, weight: weightKg.toFixed(2), is_new_hyperlocal: 1, lat_from: pickup.lat, long_from: pickup.lng, lat_to: drop.lat, long_to: drop.lng } });
    const list = Array.isArray(d.data) ? d.data : (d.data && (d.data.available_courier_companies || d.data.couriers)) || [];
    if (d.status === false || !list.length) throw new CourierError('outside', 'No Shiprocket Quick rider serves this address right now.');
    return list.map(option).filter(Boolean);
  },
  async book({ ref, order, pickup, drop, weightKg, cod, courierId }) {
    const created = await call('POST', '/orders/create/adhoc', { timeout: 20000, body: {
      order_id: ref, order_date: order.date, pickup_location: pickup.sr_location, comment: pickup.note || '',
      billing_customer_name: drop.name, billing_last_name: '', billing_address: drop.address.slice(0, 190), billing_city: 'Chennai',
      billing_pincode: drop.pincode, billing_state: 'Tamil Nadu', billing_country: 'India', billing_email: order.email || pickup.email || 'orders@madhurampazhamudhirsolai.com',
      billing_phone: drop.phone, shipping_is_billing: true, order_items: order.items, payment_method: cod ? 'COD' : 'Prepaid',
      sub_total: order.sub_total, length: 30, breadth: 25, height: 20, weight: weightKg.toFixed(2), order_type: 'ESSENTIALS' } });
    const out = { sr_order_id: String(created.order_id || ''), shipment_id: String(created.shipment_id || ''), raw_status: String(created.status || 'NEW') };
    if (!out.shipment_id) throw new CourierError('rejected', 'The courier did not create the shipment.');
    const a = await call('POST', '/courier/assign/awb', { body: { shipment_id: out.shipment_id, ...(courierId ? { courier_id: courierId } : {}) }, timeout: 20000 });
    const data = (a.response && a.response.data) || a.data || {};
    return { ...out, awb: String(data.awb_code || ''), courier_name: String(data.courier_name || ''), courier_id: String(data.courier_company_id || courierId || ''),
      raw_status: data.awb_code ? 'AWB ASSIGNED' : out.raw_status, booked_paise: Number(data.applied_weight_amount || data.freight_charges) > 0
        ? Math.round(Number(data.applied_weight_amount || data.freight_charges) * 100) : null };
  },
  async find(ref) {
    const d = await call('GET', '/orders', { query: { search: ref } });
    const o = (d.data || []).find((x) => String(x.channel_order_id) === ref);
    if (!o) return null;
    const sh = (o.shipments || [])[0] || {};
    return { sr_order_id: String(o.id), shipment_id: String(sh.id || ''), awb: String(sh.awb || ''), courier_name: String(sh.courier || ''), raw_status: String(o.status || '') };
  },
  async track(att) {
    const path = att.shipment_id ? `/courier/track/shipment/${encodeURIComponent(att.shipment_id)}` : `/courier/track/awb/${encodeURIComponent(att.awb)}`;
    const d = await call('GET', path);
    const t = d.tracking_data || (Array.isArray(d) && d[0] && d[0].tracking_data) || {};
    const st = (t.shipment_track || [])[0] || {};
    return { status_code: Number(t.shipment_status) || null, current: String(st.current_status || ''), track_url: String(t.track_url || ''), eta: String(t.etd || st.edd || ''),
      pod: /^https:\/\//.test(st.pod_status || '') ? st.pod_status : '', awb: String(st.awb_code || att.awb || ''),
      events: (t.shipment_track_activities || []).map((e) => ({ time: e.date, raw: `${e['sr-status-label'] || e.status || ''} ${e.activity || ''}`.trim(), code: Number(e['sr-status']) || null })) };
  },
  async cancel(att) {
    if (!att.sr_order_id) throw new CourierError('rejected', 'No Shiprocket order to cancel.');
    await call('POST', '/orders/cancel', { body: { ids: [Number(att.sr_order_id)] } });
    return { ok: true };
  },
};

// ---------------------------------------------------------------- test fixtures (SHIPROCKET_MODE=test, automated tests)
// Fare: ₹25 + ₹9 per km (straight line × 1.3) for a bike up to 15 kg, all-in; no rider beyond 45 km; a drop pin at latitude
// 13.300000 is "outside"; 13.200000 makes the courier time out; a basket over 20 kg needs a larger vehicle.
// test.next lets a test force the next answer.
const km = (a, b) => {
  const R = 6371; const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const fixtures = { next: null, booked: new Map(), seq: 0, bookCalls: 0 };
const test = {
  fixtures,
  async quote({ pickup, drop, weightKg, cod }) {
    if (fixtures.next) { const n = fixtures.next; fixtures.next = null; if (n instanceof Error) throw n; return n; }
    if (Number(drop.lat) === 13.2) throw new CourierError('unavailable', 'The courier did not answer in time.');
    const d = km(pickup, drop) * 1.3;
    if (Number(drop.lat) === 13.3 || d > 45) throw new CourierError('outside', 'No Shiprocket Quick rider serves this address right now.');
    if (weightKg > 20) throw new CourierError('needs_vehicle', 'This basket is too heavy for a bike: the shop checks a larger vehicle.');
    const base = Math.round((2500 + d * 900) / 100) * 100;
    return [{ courier_name: 'Test Quick Bike', courier_id: 'T1', paise: base, cod: !!cod, eta: '35 min', components: { rate: base / 100 }, quote_ref: '', expires_at: null },
      { courier_name: 'Test Quick Bike Plus', courier_id: 'T2', paise: base + 1500, cod: !!cod, eta: '25 min', components: { rate: (base + 1500) / 100 }, quote_ref: '', expires_at: null }];
  },
  async book({ ref, courierId }) {
    fixtures.bookCalls += 1;
    if (fixtures.failBook) { const e = fixtures.failBook; fixtures.failBook = null; if (e.kind === 'timeout') fixtures.booked.set(ref, { late: true, courierId }); throw e; }
    fixtures.seq += 1;
    const b = { sr_order_id: `T${9000 + fixtures.seq}`, shipment_id: `S${9000 + fixtures.seq}`, awb: `TESTAWB${9000 + fixtures.seq}`, courier_name: 'Test Quick Bike',
      courier_id: courierId || 'T1', raw_status: 'AWB ASSIGNED', booked_paise: null };
    fixtures.booked.set(ref, b);
    return b;
  },
  async find(ref) {
    const b = fixtures.booked.get(ref);
    if (!b) return null;
    if (b.late) { fixtures.seq += 1; const n = { sr_order_id: `T${9000 + fixtures.seq}`, shipment_id: `S${9000 + fixtures.seq}`, awb: `TESTAWB${9000 + fixtures.seq}`,
      courier_name: 'Test Quick Bike', courier_id: b.courierId || 'T1', raw_status: 'AWB ASSIGNED' }; fixtures.booked.set(ref, n); return n; }
    return b;
  },
  async track(att) {
    const t = fixtures.track && fixtures.track[att.awb];
    return t || { status_code: 27, current: 'Pickup Booked', track_url: `https://example.test/track/${att.awb}`, eta: '30 min', pod: '', awb: att.awb, events: [] };
  },
  async cancel() { return { ok: true }; },
};

function adapter() {
  const m = mode();
  if (m === 'test') return { name: 'test', simulated: true, ...test };
  if (m === 'live') return { name: 'shiprocket', simulated: false, ...live };
  return null;
}
function needAdapter() {
  const a = adapter();
  if (!a) throw new UserError('Shiprocket Quick is not connected yet (SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD in Hostinger).');
  return a;
}

// Shiprocket shipment status codes (documentation, "Shipment Status Codes") → our delivery steps.
const SR_STATUS = {
  27: 'courier_accepted', 52: 'courier_accepted', 19: 'rider_assigned', 42: 'picked_up', 6: 'picked_up', 51: 'picked_up',
  18: 'on_the_way', 17: 'on_the_way', 22: 'on_the_way', 38: 'on_the_way', 7: 'delivered', 26: 'delivered', 23: 'failed',
  21: 'attempt_failed', 13: 'pickup_failed', 20: 'pickup_failed', 15: 'booking_requested', 8: 'cancelled', 45: 'cancelled', 16: 'cancel_requested',
  9: 'returning', 46: 'returning', 40: 'returning', 41: 'returning', 14: 'returned', 10: 'returned', 12: 'failed', 24: 'failed', 25: 'failed',
};
const BY_LABEL = [[/deliver(ed)?$|^delivered/i, 'delivered'], [/out for delivery/i, 'on_the_way'], [/in transit/i, 'on_the_way'],
  [/picked ?up|shipped/i, 'picked_up'], [/out for pickup|rider assigned|assigned/i, 'rider_assigned'], [/reached|arrived/i, 'arrived'],
  [/pickup (booked|scheduled|generated)|awb assigned|manifest/i, 'courier_accepted'], [/undeliver|not delivered/i, 'attempt_failed'],
  [/pickup (error|exception)/i, 'pickup_failed'], [/rto delivered|returned/i, 'returned'], [/rto/i, 'returning'], [/cancel/i, 'cancelled'], [/lost|damaged|destroyed/i, 'failed']];
function mapStatus(code, label) {
  if (code && SR_STATUS[code]) return SR_STATUS[code];
  for (const [re, s] of BY_LABEL) if (re.test(String(label || ''))) return s;
  return '';
}

module.exports = { adapter, needAdapter, mode, mapStatus, CourierError, fixtures, km, DOCS_READ: '2026-11-29 https://apidocs.shiprocket.in/ (Hyperlocal)' };
