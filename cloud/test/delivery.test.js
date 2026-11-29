'use strict';
// Home delivery by Shiprocket Quick, with the test courier (fixtures, marked simulated): checkout price with the ₹20 store fee
// inside one delivery charge, free delivery, re-quotes, dispatch once, booking timeout, tracking webhook order, payments,
// cash on delivery remittance, refunds, the courier statement and the delivery accounts.
process.env.NODE_ENV = 'test';
process.env.MPC_NO_AUTOSTART = '1';
process.env.SHIPROCKET_MODE = 'test';
process.env.SHIPROCKET_WEBHOOK_TOKEN = 'test-hook-token-123456';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const db = require('../src/db');
const provider = require('../src/delivery/provider');
const delivery = require('../src/delivery');

let base; let server;
class B {
  constructor() { this.cookie = ''; }
  async call(method, p, body, headers = {}) {
    const r = await fetch(base + p, { method, headers: { Origin: base, Cookie: this.cookie, 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    const c = r.headers.get('set-cookie'); if (c) this.cookie = c.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, data: type.includes('json') ? await r.json() : await r.text() };
  }
  get(p) { return this.call('GET', p); } post(p, b) { return this.call('POST', p, b || {}); }
}
const owner = new B(); const cashier = new B(); const cust = new B();
const uuid = () => crypto.randomUUID();
let veg; let dal; let slot; let shopPin;
// map points from the planning sheet (one locality point each)
const VELACHERY = { lat: 12.979, lng: 80.2209, pincode: '600042' };     // about 10.8 road km
const ANNA_NAGAR = { lat: 13.0850, lng: 80.2101, pincode: '600040' };   // about 13.5 road km
const PORUR = { lat: 13.0358, lng: 80.1574, pincode: '600116' };

test.before(async () => {
  if (!/test/.test(process.env.DB_NAME || '')) throw new Error('DB_NAME must be a test database.');
  for (const t of (await db.query('SHOW TABLES')).map((r) => Object.values(r)[0])) await db.query(`DROP TABLE \`${t}\``);
  await db.migrate();
  require('../src/settings').reset();
  server = require('../server').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await owner.post('/api/setup', { username: 'owner', password: 'owner-pass-1', pin: '4321' });
  await owner.post('/api/users', { username: 'priya', name: 'Priya', role: 'cashier', password: 'cash-pass-1' });
  await cashier.post('/api/login', { username: 'priya', password: 'cash-pass-1' });
  await cashier.post('/api/shift/open', { counter: 'Counter 1', float: '0' });
  veg = (await owner.post('/api/products', { name: 'Tomato', unit: 'kg', price: '50', opening_qty: '500' })).data.item;
  dal = (await owner.post('/api/products', { name: 'Toor dal 1kg', price: '200', opening_qty: '200' })).data.item;
  basket600 = [{ id: dal.id, qty: '3' }];
  await owner.post('/api/settings', { online_enabled: '1', online_open: '00:00', online_close: '23:59', online_lead_minutes: '30', online_min_order: '0' });
  require('../src/settings').reset();
  await cust.post('/api/shop/account/signup', { name: 'Meena', phone: '9840011223', password: 'secret-1' });
  slot = (await cust.get('/api/shop/info')).data.slots[0].slots[0].v;
});
test.after(async () => { server.close(); await db.end(); });

const quote = (lines, extra = {}) => cust.post('/api/shop/delivery/quote', { lines, pay: 'upi', ...VELACHERY, ...extra });
const order = (q, lines, extra = {}) => cust.post('/api/shop/order', { mode: 'delivery', slot, pay: 'upi', address: 'No 5, 2nd Street, Velachery, Chennai', lines,
  quote: q.quote, accepted_total: q.total, ...VELACHERY, ...extra });
let basket600;                                           // ₹600 (3 × Toor dal)

test('owner delivery settings: Shiprocket Quick, pickup pin, free delivery needs an amount; staff cannot change them', async () => {
  let s = (await owner.get('/api/delivery/settings')).data;
  assert.equal(s.settings.delivery_provider, 'own');
  assert.equal(s.settings.pickup_lat, '13.0167807');
  assert.equal(s.settings.free_delivery_on, '0');
  assert.equal(s.settings.free_delivery_above, '');
  assert.equal(s.settings.delivery_store_fee, '20');
  assert.match((await owner.post('/api/delivery/settings', { free_delivery_on: '1', free_delivery_above: '' })).data.error, /more than ₹0/);
  assert.equal((await cashier.post('/api/delivery/settings', { delivery_provider: 'quick' })).status, 403);
  // the general settings form cannot change them either
  await cashier.post('/api/settings', { free_delivery_on: '1', free_delivery_above: '1', delivery_store_fee: '0' });
  require('../src/settings').reset();
  s = (await owner.get('/api/delivery/settings')).data;
  assert.equal(s.settings.delivery_store_fee, '20');
  const r = await owner.post('/api/delivery/settings', { delivery_provider: 'quick', pickup_confirmed: '1', pickup_sr_location: 'Madhuram', delivery_tax_basis: 'inclusive',
    pickup_phone: '9840000001', pickup_note: 'Side door near the vegetables' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  require('../src/settings').reset();
  shopPin = { lat: 13.0167807, lng: 80.1763917 };
  assert.ok(provider.km(shopPin, VELACHERY) > 5);           // straight line; about 10.8 km by road
});

test('checkout price: ₹135 all-in quote + hidden ₹20 store fee = one ₹155 delivery charge; ₹600 basket pays ₹755', async () => {
  provider.fixtures.next = [{ courier_name: 'Quick Bike', courier_id: 'Q1', paise: 13500, cod: false, eta: '40 min', components: { rates: '135' } },
    { courier_name: 'Quick Bike Plus', courier_id: 'Q2', paise: 16000, cod: false, eta: '30 min', components: {} }];
  const q = (await quote(basket600)).data;
  assert.equal(q.available, true, JSON.stringify(q));
  assert.equal(q.delivery_charge, '155.00');
  assert.equal(q.total, '755.00');
  assert.equal(q.free, false);
  // the customer never sees the parts
  const text = JSON.stringify(q);
  for (const k of ['store_fee', 'courier', 'gross', '"135']) assert.ok(!text.includes(k), `customer quote shows ${k}`);
  const o = await order(q, basket600);
  assert.equal(o.data.ok, true, JSON.stringify(o.data));
  const row = await db.one('SELECT * FROM online_orders WHERE number=?', [o.data.number]);
  const p = JSON.parse(row.pricing);
  assert.deepEqual([p.courier_paise, p.store_fee_paise, p.gross_paise, p.discount_paise, p.customer_paise, p.total_paise, p.courier], [13500, 2000, 15500, 0, 15500, 75500, 'Quick Bike']);
  assert.equal(row.delivery_charge, '155.00');
  assert.deepEqual([Number(row.drop_lat), row.drop_pincode, row.delivery_provider, row.simulated], [VELACHERY.lat, '600042', 'quick', 1]);
  // the same quote cannot be used twice
  assert.equal((await order(q, basket600)).status, 409);
});

test('re-quote when the address, basket, payment or validity changes; the customer accepts a new total', async () => {
  let q = (await quote(basket600)).data;
  // address moved: the pin must be quoted again
  let r = await order(q, basket600, { ...ANNA_NAGAR });
  assert.equal(r.status, 409); assert.equal(r.data.requote, true);
  // basket changed
  r = await order(q, [{ id: dal.id, qty: '4' }]);
  assert.equal(r.status, 409); assert.match(r.data.error, /basket/);
  // payment mode changed (cash on delivery is not offered: the courier has not confirmed full-bill COD)
  assert.equal((await quote(basket600, { pay: 'cash' })).data.kind, 'needs_prepaid');
  r = await order(q, basket600, { pay: 'cash' });
  assert.equal(r.status, 409);
  // the customer saw a different total: refused with the latest total
  r = await order(q, basket600, { accepted_total: '700' });
  assert.equal(r.status, 409); assert.equal(r.data.total, q.total);
  // expired
  await db.query('UPDATE delivery_quotes SET expires_at=? WHERE token=?', ['2020-01-01 00:00:00', q.quote]);
  r = await order(q, basket600);
  assert.equal(r.status, 409); assert.match(r.data.error, /expired/);
  // a heavier basket: re-quoted, and too heavy for a bike
  const heavy = (await quote([{ id: veg.id, qty: '25' }])).data;
  assert.deepEqual([heavy.available, heavy.kind], [false, 'needs_vehicle']);
  // greater than 10 km and 10 km both serviceable; an unserviceable pin and a pin outside Chennai are not
  q = (await quote(basket600, ANNA_NAGAR)).data;
  assert.equal(q.available, true);
  assert.equal((await quote(basket600, PORUR)).data.available, true);
  assert.equal((await quote(basket600, { lat: 13.3, lng: 80.2 })).data.kind, 'outside');
  assert.equal((await quote(basket600, { lat: 12.97, lng: 77.59 })).data.kind, 'outside');     // Bengaluru
  assert.equal((await quote(basket600, { lat: '', lng: '' })).data.kind, 'need_pin');
  assert.equal((await quote(basket600, { lat: 13.2, lng: 80.2 })).data.kind, 'unavailable');   // courier timed out
  // a far order (> 10 km) goes through
  r = await order(q, basket600, { ...ANNA_NAGAR });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  // the pickup pin moved: earlier prices no longer apply
  q = (await quote(basket600)).data;
  await owner.post('/api/delivery/settings', { pickup_lat: '13.0168', pickup_lng: '80.1764' });
  require('../src/settings').reset();
  r = await order(q, basket600);
  assert.equal(r.status, 409);
  const areas = (await owner.get('/api/delivery/areas?q=Porur')).data.areas;
  assert.equal(areas[0].stale, true);
  await owner.post('/api/delivery/settings', { pickup_lat: '13.0167807', pickup_lng: '80.1763917' });
  require('../src/settings').reset();
});

test('free delivery: below, exactly at and above the threshold; switched off; old orders keep their policy', async () => {
  await owner.post('/api/delivery/settings', { free_delivery_on: '1', free_delivery_above: '600' });
  require('../src/settings').reset();
  const fix = () => { provider.fixtures.next = [{ courier_name: 'Quick Bike', courier_id: 'Q1', paise: 13500, cod: false, eta: '', components: {} }]; };
  fix();
  let q = (await quote([{ id: dal.id, qty: '2' }, { id: veg.id, qty: '3.98' }])).data;   // ₹599
  assert.deepEqual([q.merchandise, q.delivery_charge, q.free, q.need_more], ['599.00', '155.00', false, '1.00']);
  fix();
  q = (await quote(basket600)).data;                                                      // exactly ₹600
  assert.deepEqual([q.delivery_charge, q.total, q.free], ['0.00', '600.00', true]);
  const o = await order(q, basket600);
  assert.equal(o.data.ok, true);
  fix();
  q = (await quote([{ id: dal.id, qty: '4' }])).data;                                     // ₹800
  assert.deepEqual([q.delivery_charge, q.free], ['0.00', true]);
  await owner.post('/api/delivery/settings', { free_delivery_on: '0' });
  require('../src/settings').reset();
  fix();
  q = (await quote(basket600)).data;
  assert.deepEqual([q.delivery_charge, q.free], ['155.00', false]);
  // the free order keeps the rule that applied when it was placed
  const p = JSON.parse((await db.one('SELECT pricing FROM online_orders WHERE number=?', [o.data.number])).pricing);
  assert.deepEqual([p.free, p.discount_paise, p.customer_paise, p.policy.free_delivery_above_paise, p.courier_paise], [true, 15500, 0, 60000, 13500]);
  // takeaway: no delivery fee at all
  await closeEarlier();
  const t = await cust.post('/api/shop/order', { mode: 'pickup', slot, pay: 'cash', lines: basket600 });
  assert.equal(t.data.ok, true, JSON.stringify(t.data));
  assert.equal((await db.one('SELECT delivery_charge FROM online_orders WHERE number=?', [t.data.number])).delivery_charge, '0.00');
});

// the shop's limits (3 open orders per customer, 5 orders an hour per connection) do not matter here: earlier test orders are closed
const closeEarlier = () => db.query("UPDATE online_orders SET ip='earlier', status=IF(status IN ('new','accepted'), 'done', status)");
// bill an order at the counter the way the staff screen does
async function billOrder(id, payMethod) {
  await cashier.post(`/api/orders/${id}/accept`);
  const b = (await cashier.post(`/api/orders/${id}/bill`)).data.bill;
  const lines = [...b.lines, ...(b.delivery ? [{ id: b.delivery.id, qty: '1', rate: b.delivery.rate, delivery: true }] : [])];
  const total = lines.reduce((t, l) => t + Math.round(Number(l.rate || l.price || 0) * 100 * Number(l.qty)), 0);
  const est = await db.one('SELECT est_items, delivery_charge FROM online_orders WHERE id=?', [id]);
  const amount = (Math.round(Number(est.est_items) * 100) + Math.round(Number(est.delivery_charge) * 100)) / 100;
  const sale = await cashier.post('/api/checkout', { uuid: uuid(), counter: 'Counter 1', order_id: b.order_id, customer: b.customer, lines,
    payments: [{ method: payMethod, amount: String(amount) }] });
  assert.equal(sale.data.ok, true, JSON.stringify(sale.data) + total);
  return sale.data.bill;
}

test('dispatch: payment checked first, one booking per click storm, timeout recovered by look-up, webhook order, delivered', async () => {
  await closeEarlier();
  provider.fixtures.next = [{ courier_name: 'Quick Bike', courier_id: 'Q1', paise: 13500, cod: false, eta: '40 min', components: {} }];
  const q = (await quote(basket600)).data;
  const o = await order(q, basket600);
  const row = await db.one('SELECT id, token FROM online_orders WHERE number=?', [o.data.number]);
  await billOrder(row.id, 'upi');
  // not ready yet, and the UPI payment is not checked yet
  assert.match((await cashier.post(`/api/orders/${row.id}/quick-dispatch`)).data.error, /Ready for pickup/);
  assert.equal((await cashier.post(`/api/orders/${row.id}/ready`)).data.ok, true);
  assert.match((await cashier.post(`/api/orders/${row.id}/quick-dispatch`)).data.error, /UPI payment/);
  // the customer sends the UPI reference; staff confirm (twice: the second changes nothing)
  await cust.post(`/api/shop/track/${row.token}/payref`, { ref: 'UTR123456789' });
  assert.equal((await cashier.post(`/api/orders/${row.id}/payment`, { ref: 'UTR123456789', amount: '755' })).data.verified, true);
  assert.equal((await cashier.post(`/api/orders/${row.id}/payment`, { ref: 'UTR123456789', amount: '755' })).data.already, true);
  assert.match((await cashier.post(`/api/orders/${row.id}/payment`, { ref: 'UTR999999999', amount: '755' })).data.error, /already confirmed/);
  // five clicks at once: one booking
  const before = provider.fixtures.bookCalls;
  const clicks = await Promise.all([1, 2, 3, 4, 5].map(() => cashier.post(`/api/orders/${row.id}/quick-dispatch`)));
  assert.equal(provider.fixtures.bookCalls - before, 1, JSON.stringify(clicks.map((c) => c.data)));
  assert.equal(Number((await db.one('SELECT COUNT(*) n FROM delivery_attempts WHERE order_id=?', [row.id])).n), 1);
  const att = await db.one('SELECT * FROM delivery_attempts WHERE order_id=?', [row.id]);
  assert.deepEqual([att.state, att.status, att.merchant_ref, att.quoted_paise, att.simulated], ['booked', 'courier_accepted', `${o.data.number}-1`, 13500, 1]);
  // a cancelled order needs the rider booking cancelled first
  assert.match((await cashier.post(`/api/orders/${row.id}/cancel`, { note: 'customer asked', counter: 'Counter 1', approval: { pin: '4321' } })).data.error, /rider booking/i);

  // webhook: wrong token refused
  const hook = (body, token = process.env.SHIPROCKET_WEBHOOK_TOKEN) => fetch(`${base}/hooks/courier-updates`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': token }, body: JSON.stringify(body) });
  assert.equal((await hook({ awb: att.awb }, 'wrong-token-0000000000')).status, 403);
  const ev = (id, label, ts) => ({ awb: att.awb, order_id: att.merchant_ref, current_status: label, current_status_id: id, current_timestamp: ts });
  assert.equal((await (await hook(ev(19, 'OUT FOR PICKUP', '2026-11-29 10:00:00'))).json()).applied, true);
  assert.equal((await (await hook(ev(42, 'PICKED UP', '2026-11-29 10:10:00'))).json()).applied, true);
  let st = await db.one('SELECT status, delivery_state FROM online_orders WHERE id=?', [row.id]);
  assert.deepEqual([st.status, st.delivery_state], ['out', 'picked_up']);
  assert.equal((await (await hook(ev(7, 'DELIVERED', '2026-11-29 10:40:00'))).json()).applied, true);
  // an older callback arriving late does not move it back; the same callback twice is ignored
  assert.equal((await (await hook(ev(18, 'IN TRANSIT', '2026-11-29 10:20:00'))).json()).applied, false);
  assert.equal((await (await hook(ev(7, 'DELIVERED', '2026-11-29 10:40:00'))).json()).duplicate, true);
  st = await db.one('SELECT delivery_state FROM online_orders WHERE id=?', [row.id]);
  assert.equal(st.delivery_state, 'delivered');
  const late = await db.one("SELECT applied FROM delivery_events WHERE order_id=? AND status='on_the_way'", [row.id]);
  assert.equal(late.applied, 0);
  // the delivery status never marks the payment settled
  assert.equal((await db.one('SELECT settlement FROM online_orders WHERE id=?', [row.id])).settlement, 'pending');

  // the customer's own page: steps with times, payment, one delivery charge, no shop costs
  const t = (await cust.get(`/api/shop/track/${row.token}`)).data.order;
  assert.deepEqual(t.delivery.steps.map((x) => x.status).filter((x) => ['picked_up', 'delivered'].includes(x)), ['picked_up', 'delivered']);
  assert.deepEqual([t.delivery.payment.status, t.delivery.delivery_charge], ['Received', '155.00']);
  assert.ok(!JSON.stringify(t).includes('store_fee') && !JSON.stringify(t).includes('courier_paise'));
  // someone else with the link sees no delivery details
  assert.equal((await new B().get(`/api/shop/track/${row.token}`)).data.order.delivery, undefined);

  // complete: stock out, order done
  const c = await cashier.post(`/api/orders/${row.id}/complete`, { counter: 'Counter 1', method: '' });
  assert.equal(c.data.ok, true, JSON.stringify(c.data));

  // a booking whose answer timed out is looked up by our reference, never booked twice
  provider.fixtures.next = [{ courier_name: 'Quick Bike', courier_id: 'Q1', paise: 14000, cod: false, eta: '', components: {} }];
  const q2 = (await quote(basket600)).data;
  await closeEarlier();
  const o2 = await order(q2, basket600);
  const r2 = await db.one('SELECT id, token FROM online_orders WHERE number=?', [o2.data.number]);
  await billOrder(r2.id, 'upi');
  await cashier.post(`/api/orders/${r2.id}/ready`);
  await cashier.post(`/api/orders/${r2.id}/payment`, { ref: 'UTR22222222', amount: '760' });
  provider.fixtures.failBook = new provider.CourierError('timeout', 'The courier did not answer in time.', { maybeDone: true });
  const calls = provider.fixtures.bookCalls;
  const d = await cashier.post(`/api/orders/${r2.id}/quick-dispatch`);
  assert.equal(d.data.recovered, true, JSON.stringify(d.data));
  assert.equal(provider.fixtures.bookCalls - calls, 1);
  const a2 = await db.one('SELECT * FROM delivery_attempts WHERE order_id=?', [r2.id]);
  assert.equal(a2.state, 'booked');
  // pickup failed → staff cancel (courier charge ₹15) and book again: attempt 2, both kept
  await (await hook({ awb: a2.awb, current_status: 'PICKUP EXCEPTION', current_status_id: 20, current_timestamp: '2026-11-29 11:00:00' })).json();
  assert.equal((await db.one('SELECT status FROM delivery_attempts WHERE id=?', [a2.id])).status, 'courier_accepted');   // lower step: not applied
  assert.equal((await cashier.post(`/api/delivery/attempts/${a2.id}/cancel`, { reason: 'rider did not come', cancel_charge: '15' })).data.ok, true);
  const again = await cashier.post(`/api/orders/${r2.id}/quick-dispatch`);
  assert.equal(again.data.ok, true, JSON.stringify(again.data));
  const all = await db.query('SELECT attempt_no, state, merchant_ref FROM delivery_attempts WHERE order_id=? ORDER BY id', [r2.id]);
  assert.deepEqual(all.map((x) => x.state), ['cancelled', 'booked']);
  assert.equal(all[1].merchant_ref, `${o2.data.number}-2`);
  // status look-up (polling) works too
  provider.fixtures.track = { [ (await db.one('SELECT awb FROM delivery_attempts WHERE order_id=? AND state=\'booked\'', [r2.id])).awb ]: {
    status_code: 42, current: 'PICKED UP', track_url: 'https://example.test/t/1', eta: '20 min', pod: '', awb: '', events: [{ time: '2026-11-29 11:30:00', raw: 'PICKED UP', code: 42 }] } };
  const ref = await cashier.post(`/api/orders/${r2.id}/quick-refresh`);
  assert.equal(ref.data.ok, true, JSON.stringify(ref.data));
  assert.equal((await db.one('SELECT delivery_state FROM online_orders WHERE id=?', [r2.id])).delivery_state, 'picked_up');
});

test('manual booking, cash on delivery with partial remittance, refunds, statement import and delivery accounts', async () => {
  await owner.post('/api/delivery/settings', { delivery_cod_full: '1' });
  require('../src/settings').reset();
  provider.fixtures.next = [{ courier_name: 'Quick Bike', courier_id: 'Q1', paise: 13500, cod: true, eta: '', components: {} }];
  const q = (await quote(basket600, { pay: 'cash' })).data;
  assert.equal(q.available, true, JSON.stringify(q));
  await closeEarlier();
  const o = await order(q, basket600, { pay: 'cash' });
  assert.equal(o.data.ok, true, JSON.stringify(o.data));
  const row = await db.one('SELECT * FROM online_orders WHERE number=?', [o.data.number]);
  assert.deepEqual([row.cod_status, row.cod_expected_paise], ['expected', 75500]);
  await billOrder(row.id, 'cod');
  await cashier.post(`/api/orders/${row.id}/ready`);
  // a genuine booking made by hand in the Shiprocket app
  const m = await cashier.post(`/api/orders/${row.id}/quick-manual`, { reference: 'SRQ778899', fare: '142' });
  assert.equal(m.data.ok, true, JSON.stringify(m.data));
  assert.match((await cashier.post(`/api/orders/${row.id}/quick-dispatch`)).data.error || '', /^$|already/);
  await db.query("UPDATE online_orders SET status='out' WHERE id=?", [row.id]);
  // the rider collects the cash; the courier remits it later
  { const cc = await cashier.post(`/api/orders/${row.id}/complete`, { counter: 'Counter 1', method: 'courier' }); assert.equal(cc.data.ok, true, JSON.stringify(cc.data)); }
  let r = await db.one('SELECT cod_status, cod_collected_paise FROM online_orders WHERE id=?', [row.id]);
  assert.deepEqual([r.cod_status, r.cod_collected_paise], ['collected', 75500]);
  assert.equal((await cashier.post(`/api/orders/${row.id}/cod`, { action: 'remitted', amount: '500', date: '2026-11-30', ref: 'NEFT1' })).data.ok, true);
  r = await db.one('SELECT cod_status, cod_remitted_paise FROM online_orders WHERE id=?', [row.id]);
  assert.deepEqual([r.cod_status, r.cod_remitted_paise], ['part_remitted', 50000]);
  // refund: groceries and delivery fee kept apart; never more delivery fee than was charged
  assert.match((await owner.post(`/api/orders/${row.id}/delivery-refund`, { goods: '0', delivery: '200' })).data.error, /At most/);
  assert.equal((await owner.post(`/api/orders/${row.id}/delivery-refund`, { goods: '50', delivery: '155', courier_charge: '0', method: 'upi', ref: 'R1' })).data.ok, true);
  // the courier's statement: freight + wallet debit for the same trip count once; a top-up is never a delivery cost; duplicates skipped
  const day = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const csv = ['kind,date,awb,merchant_ref,amount,reference', `freight,${day},SRQ778899,,140,INV-1`, `wallet_debit,${day},SRQ778899,,140,W-1`,
    `topup,${day},,,1000,TOP-1`, `cod_remit,${day},,${o.data.number}-1,255,NEFT2`, `freight,${day},UNKNOWN1,,99,INV-9`, `freight,${day},SRQ778899,,140,INV-1`].join('\n');
  const imp = (await owner.post('/api/delivery/statement', { csv })).data;
  assert.deepEqual([imp.added, imp.duplicate, imp.matched, imp.unmatched.length], [5, 1, 3, 1], JSON.stringify(imp));
  r = await db.one('SELECT cod_status, cod_remitted_paise FROM online_orders WHERE id=?', [row.id]);
  assert.deepEqual([r.cod_status, r.cod_remitted_paise], ['remitted', 75500]);
  // accounts: staff cannot see them; the owner's summary (test records) and CSV
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  assert.equal((await cashier.get(`/api/delivery/report?from=${today}&to=${today}`)).status, 403);
  const rep = (await owner.get(`/api/delivery/report?from=${today}&to=${today}&test=1`)).data;
  assert.equal(rep.ok, true, JSON.stringify(rep));
  const s = rep.summary;
  assert.ok(s.orders >= 6);
  assert.equal(s.delivery_fees_refunded, '155.00');
  assert.equal(s.cod_remitted, '755.00');
  assert.ok(Number(s.courier_spend) >= 140 + 15, JSON.stringify(s));          // the invoiced trip once, plus the cancellation charge
  assert.equal(rep.unmatched.length, 1);
  // real accounts leave the simulated deliveries out (only the real takeaway order is there)
  const real = (await owner.get(`/api/delivery/report?from=${today}&to=${today}`)).data.summary;
  assert.deepEqual([real.orders, real.delivery_fees_collected, real.courier_spend, real.courier_spend_pending], [1, '0.00', '0.00', '0.00']);
  const file = await owner.get(`/api/delivery/report?from=${today}&to=${today}&test=1&format=csv`);
  assert.match(file.data, /Delivery accounts/);
  assert.match(file.data, /delivery_contribution/);
});

test('area estimates: workbook reference checks and the staff compare screen', async () => {
  const pick = async (name) => (await owner.get(`/api/delivery/areas?q=${encodeURIComponent(name)}`)).data.areas.find((a) => a.name === name && a.kind === 'area');
  const want = { Porur: [4.31, '63.10'], Guindy: [7.55, '95.50'], Velachery: [10.82, '128.20'], 'Anna Nagar': [13.49, '154.90'] };
  for (const [name, [km, paid]] of Object.entries(want)) {
    const a = await pick(name);
    assert.deepEqual([a.road_km, a.planning_paid, a.store_fee], [km, paid, '20.00'], name);
  }
  const wards = (await owner.get('/api/delivery/areas?q=Ward&limit=200')).data.areas.filter((a) => a.kind === 'ward');
  assert.equal(wards.length, 200);
  const vel = await pick('Velachery');
  const e = (await cashier.post('/api/delivery/estimate', { area_id: vel.id, basket: '600' })).data;
  assert.equal(e.ok, true, JSON.stringify(e));
  assert.equal(e.area.planning_paid, '128.20');
  assert.equal(e.live.available, true);
  assert.equal(e.live.test, true);
  assert.equal(e.live.store_fee, '20.00');
  // planning rate changes the estimate only
  await owner.post('/api/delivery/settings', { delivery_plan_rate: '12' });
  require('../src/settings').reset();
  assert.equal((await pick('Porur')).planning_paid, '71.72');
  assert.equal(delivery.price({ delivery_store_fee: '20', free_delivery_on: '0' }, 13500, 60000).total_paise, 75500);
});
