'use strict';
/* global App, $, $$, esc, inr, ico, api, modal, formData, submitting, toast, route, can, tabs, hashParam, today, Money, managerApproval */
// Home delivery by Shiprocket Quick (staff): the delivery part of an order (payment check, "Dispatch with Shiprocket Quick",
// the rider's steps, cash on delivery, refunds), the Delivery page (to do, area estimates, Owner → Delivery settings, accounts).

const DSTATE = { requested: 'Requesting', unknown: 'To be checked', booked: 'Booked', failed: 'Failed', cancelled: 'Cancelled', delivered: 'Delivered', returned: 'Returned' };
const rsP = (p) => (p === null || p === undefined ? '–' : inr(Money.rs(p)));
const ist = (v) => (v ? new Date(`${String(v).replace(' ', 'T')}+05:30`).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');
const ACTIVE = ['courier_accepted', 'rider_assigned', 'arrived', 'picked_up', 'on_the_way', 'booking_requested'];

// ------------------------------------------------------------------ one order: the delivery part of its window
async function loadDeliveryPanel(d, id, o) {
  const box = $('#odlv', d);
  if (!box) return;
  let v;
  try { v = await api(`/orders/${id}/delivery`); } catch (e) { box.innerHTML = `<p class="bad small">${esc(e.message)}</p>`; return; }
  const quick = v.provider === 'quick';
  const p = v.pricing;
  const last = v.attempts[v.attempts.length - 1];
  const active = last && ['requested', 'unknown', 'booked'].includes(last.state) && !['delivered', 'returned'].includes(last.status);
  const pay = v.pay;
  box.innerHTML = `<div class="card dlv-card"><h3 style="margin-top:0">${ico('scooter')} Delivery${quick ? ' by Shiprocket Quick' : ''}${v.simulated ? ' <span class="pill off">TEST</span>' : ''}
      ${v.delivery_label ? ` · <span class="pill">${esc(v.delivery_label)}</span>` : ''}</h3>
    ${v.drop.lat ? `<p class="small">${ico('pin')} Pin ${esc(Number(v.drop.lat).toFixed(5))}, ${esc(Number(v.drop.lng).toFixed(5))} · <a target="_blank" rel="noopener" href="https://maps.google.com/?q=${esc(v.drop.lat)},${esc(v.drop.lng)}">Open map</a>
      ${v.drop.pincode ? ` · PIN ${esc(v.drop.pincode)}` : ''}${v.drop.recipient ? ` · Receiver ${esc(v.drop.recipient)} ${esc(v.drop.recipient_phone)}` : ''}</p>` : ''}
    ${p ? `<table class="small"><tr><td>Courier quote (${esc(p.courier || '')}${p.eta ? `, ${esc(p.eta)}` : ''})</td><td class="r">${rsP(p.courier_paise)}</td></tr>
      <tr><td>Store fee</td><td class="r">${rsP(p.store_fee_paise)}</td></tr>${p.discount_paise ? `<tr><td>Free delivery discount</td><td class="r">−${rsP(p.discount_paise)}</td></tr>` : ''}
      <tr><td><b>Customer's delivery charge</b> (one line on the bill)</td><td class="r"><b>${rsP(p.customer_paise)}</b></td></tr>
      <tr><td class="muted">Quoted ${esc(ist(p.quoted_at))}, valid till ${esc(ist(p.expires_at))}${p.provider_expiry ? '' : ' (shop\'s rule)'} · ${(p.weight_g / 1000).toFixed(1)} kg · tax: ${esc(p.tax_basis || '?')}</td><td></td></tr></table>` : ''}
    <div class="row" style="gap:8px;margin:8px 0;flex-wrap:wrap">
      <b>Payment:</b> ${pay.pref === 'upi' ? `UPI · ${pay.status === 'verified' ? `<span class="pill">Received ${esc(pay.verified_ref)} ${rsP(pay.verified_paise)}</span>` : pay.claimed_ref ? `customer sent <b>${esc(pay.claimed_ref)}</b>, not checked` : 'not paid yet'}`
    : `Cash on delivery · ${esc(v.cod.status || 'expected')}${v.cod.expected ? ` ${rsP(v.cod.expected)}` : ''}${v.cod.remitted ? ` · remitted ${rsP(v.cod.remitted)}${v.cod.remit_date ? ` on ${esc(v.cod.remit_date)}` : ''}` : ''}`}
      ${pay.pref === 'upi' && pay.status !== 'verified' ? '<button class="small" data-dv="pay">Payment received…</button>' : ''}
      ${pay.pref !== 'upi' ? '<button class="small" data-dv="cod">Cash on delivery…</button>' : ''}</div>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      ${quick && can('dispatch') && !active && ['ready', 'out'].includes(o.status) ? '<button class="primary" data-dv="dispatch">Dispatch with Shiprocket Quick</button>' : ''}
      ${quick && can('dispatch') && !active && o.status === 'packing' ? '<span class="small muted">Mark the basket "Ready for pickup" to call the rider.</span>' : ''}
      ${active && last.state === 'booked' && !last.manual ? '<button data-dv="refresh">Refresh status</button>' : ''}
      ${active && can('dispatch') && !['picked_up', 'on_the_way'].includes(last.status) ? `<button class="danger" data-dv="cancel" data-a="${last.id}">Cancel rider</button>` : ''}
      ${last && last.state === 'unknown' && can('dispatch') ? `<button data-dv="checked" data-a="${last.id}">Checked in Shiprocket…</button>` : ''}
      ${!active && can('dispatch') && o.sale_id && o.status !== 'done' && o.status !== 'cancelled' ? '<button data-dv="manual">Record a booking made by hand…</button>' : ''}
      ${can('refund') ? '<button data-dv="refund">Refund…</button>' : ''}</div>
    ${v.attempts.length ? `<h4>Rider bookings</h4><table class="small"><tr><th>#</th><th>Reference</th><th>State</th><th>Courier</th><th class="r">Quoted</th><th class="r">Booked</th><th class="r">Invoiced</th><th></th></tr>
      ${v.attempts.map((a) => `<tr><td>${a.attempt_no}${a.manual ? ' (hand)' : ''}</td><td>${esc(a.merchant_ref)}${a.awb ? `<div class="muted">AWB ${esc(a.awb)}</div>` : ''}</td>
        <td>${esc(DSTATE[a.state] || a.state)}<div class="muted">${esc(a.label || '')}${a.error ? ` · ${esc(a.error)}` : ''}</div></td><td>${esc(a.courier_name)}${a.eta ? `<div class="muted">${esc(a.eta)}</div>` : ''}</td>
        <td class="r">${rsP(a.quoted_paise)}</td><td class="r">${rsP(a.booked_paise)}</td><td class="r">${rsP(a.invoiced_paise)}${a.cancel_charge_paise ? `<div class="muted">cancel ${rsP(a.cancel_charge_paise)}</div>` : ''}</td>
        <td>${a.tracking_url ? `<a target="_blank" rel="noopener" href="${esc(a.tracking_url)}">Track</a>` : ''} ${can('delivery_accounts') ? `<button class="small" data-dv="costs" data-a="${a.id}">Costs</button>` : ''}</td></tr>`).join('')}</table>` : ''}
    ${v.refunds.length ? `<h4>Refunds</h4><table class="small">${v.refunds.map((r) => `<tr><td>${esc(ist(r.at))}</td><td>Groceries ${rsP(r.goods_paise)}</td><td>Delivery fee ${rsP(r.delivery_paise)}</td>
      <td>Courier charge to shop ${rsP(r.courier_charge_paise)}</td><td>${esc(r.method)} ${esc(r.reference)}</td></tr>`).join('')}</table>` : ''}
    <details ${v.events.length < 8 ? 'open' : ''}><summary><b>Delivery story</b> (${v.events.length})</summary><table class="small">${v.events.map((e) => `<tr class="${e.applied ? '' : 'muted'}">
      <td>${esc(ist(e.event_time))}</td><td><b>${esc(e.label)}</b>${e.applied ? '' : ' (older update, not applied)'}</td><td>${esc(e.raw_status)}</td><td>${esc(e.source)}</td><td>${esc(e.reason)}</td></tr>`).join('')}</table></details></div>`;
  const again = () => { d.close(); window.orderDialogOpen(id); };
  const ask = (html, url, map = (x) => x, done = 'Saved.') => {
    const m = modal(`${html}<div class="actions"><button type="button" data-close>Back</button><button class="primary">Save</button></div></form>`);
    $('form', m).addEventListener('submit', (e) => {
      e.preventDefault();
      submitting($('button.primary', m), async () => { await api(url, { method: 'POST', body: map(formData(e.target)) }); m.close(); toast(done); again(); });
    });
  };
  $$('[data-dv]', box).forEach((b) => b.addEventListener('click', () => submitting(b, async () => {
    const k = b.dataset.dv; const aid = b.dataset.a;
    if (k === 'dispatch') {
      const r = await api(`/orders/${id}/quick-dispatch`, { method: 'POST', body: {} });
      toast(r.already ? 'A rider is already booked for this order.' : r.recovered ? 'The booking had gone through: found it.' : 'Rider requested from Shiprocket Quick.');
      again(); return;
    }
    if (k === 'refresh') { const r = await api(`/orders/${id}/quick-refresh`, { method: 'POST', body: {} }); toast(r.changed ? 'Status updated.' : 'No new update.'); again(); return; }
    if (k === 'pay') {
      ask(`<h3>UPI payment received</h3><p class="muted">Open the shop's UPI app (PhonePe business) and find this payment. Only then confirm.</p>
        <form><label>UPI transaction number (UTR)</label><input name="ref" value="${esc(pay.claimed_ref || '')}" required autofocus>
        <label>Amount received ₹</label><input name="amount" inputmode="decimal" value="${p ? esc(Money.rs(p.total_paise)) : ''}" required>`, `/orders/${id}/payment`, (x) => x, 'Payment confirmed.');
      return;
    }
    if (k === 'cod') {
      ask(`<h3>Cash on delivery</h3><form><label>What happened?</label><select name="action"><option value="collected">Collected by the rider / shop</option>
        <option value="refused">Customer refused to pay</option><option value="remitted">Courier paid it into the bank (remittance)</option></select>
        <label>Amount ₹</label><input name="amount" inputmode="decimal"><label>Remittance date</label><input type="date" name="date" value="${today()}">
        <label>Remittance reference (UTR / NEFT)</label><input name="ref"><label>Deductions by the courier ₹ (fees, if any)</label><input name="deductions" inputmode="decimal">
        <label>Note</label><input name="note">`, `/orders/${id}/cod`);
      return;
    }
    if (k === 'cancel') {
      ask(`<h3>Cancel the rider</h3><p class="muted">Only before the rider picks up the basket. Shiprocket may charge a cancellation fee: type it if shown.</p>
        <form><label>Why?</label><input name="reason" required autofocus><label>Courier cancellation charge to the shop ₹</label><input name="cancel_charge" inputmode="decimal">`,
      `/delivery/attempts/${aid}/cancel`, (x) => x, 'Rider booking cancelled.');
      return;
    }
    if (k === 'checked') {
      ask(`<h3>Checked in the Shiprocket dashboard</h3><p class="muted">Search the reference <b>${esc(last.merchant_ref)}</b> in the Shiprocket dashboard.</p>
        <form><label>Result</label><select name="result"><option value="booked">It is booked (type its AWB below)</option><option value="not_booked">Not booked: I will dispatch again</option></select>
        <label>AWB / reference shown there</label><input name="awb"><label>Fare shown there ₹</label><input name="fare" inputmode="decimal"><label>Note</label><input name="note">`,
      `/delivery/attempts/${aid}/check`);
      return;
    }
    if (k === 'manual') {
      ask(`<h3>Booking made by hand</h3><p class="muted">When the rider was booked directly in the Shiprocket Quick app: its reference and fare go on this order.</p>
        <form><label>Booking reference / AWB</label><input name="reference" required autofocus><label>Fare charged ₹</label><input name="fare" inputmode="decimal" required>
        <label>Courier / partner</label><input name="courier_name" value="Shiprocket Quick"><label>Tracking link (https://…)</label><input name="tracking_url">`, `/orders/${id}/quick-manual`);
      return;
    }
    if (k === 'refund') {
      ask(`<h3>Refund</h3><p class="muted">Keep the amounts apart: groceries, the customer's delivery fee, and any courier charge the shop paid.</p>
        <form><label>Groceries refunded ₹</label><input name="goods" inputmode="decimal"><label>Delivery fee refunded ₹ (at most ${p ? rsP(p.customer_paise) : 'the delivery charge'})</label>
        <input name="delivery" inputmode="decimal"><label>Courier cancellation / return charge to the shop ₹</label><input name="courier_charge" inputmode="decimal">
        <label>How refunded</label><select name="method"><option value="upi">UPI</option><option value="cash">Cash</option><option value="none">No money back (charge only)</option></select>
        <label>Reference</label><input name="ref"><label>Note</label><input name="note">`, `/orders/${id}/delivery-refund`);
      return;
    }
    if (k === 'costs') {
      const a = v.attempts.find((x) => String(x.id) === aid);
      ask(`<h3>Courier costs · ${esc(a.merchant_ref)}</h3><p class="muted">From the Shiprocket invoice or wallet statement. An invoice and a wallet debit for the same trip are counted once.</p>
        <form><label>Invoiced cost ₹</label><input name="invoiced" inputmode="decimal" value="${a.invoiced_paise !== null ? esc(Money.rs(a.invoiced_paise)) : ''}">
        <label>Wallet debit ₹</label><input name="wallet" inputmode="decimal" value="${a.wallet_paise !== null ? esc(Money.rs(a.wallet_paise)) : ''}">
        <label>Credits / refunds from the courier ₹</label><input name="credit" inputmode="decimal" value="${esc(Money.rs(a.credit_paise))}">
        <label>Extra charges ₹</label><input name="extra" inputmode="decimal" value="${esc(Money.rs(a.extra_paise))}">
        <label>Cancellation charge ₹</label><input name="cancel_charge" inputmode="decimal" value="${esc(Money.rs(a.cancel_charge_paise))}">`, `/delivery/attempts/${aid}/costs`);
    }
  })));
}
window.loadDeliveryPanel = loadDeliveryPanel;

async function quickDispatch(id) {
  const r = await api(`/orders/${id}/quick-dispatch`, { method: 'POST', body: {} });
  toast(r.already ? 'A rider is already booked for this order.' : 'Rider requested from Shiprocket Quick.');
  route();
}
window.quickDispatch = quickDispatch;

// ------------------------------------------------------------------ the Delivery page
const DTABS = () => [['todo', 'To do'], ['areas', 'Area estimates'], ['settings', 'Delivery settings'], ...(can('delivery_accounts') ? [['accounts', 'Accounts']] : [])];
App.views.delivery = async (main) => {
  const tab = hashParam('tab') || 'todo';
  main.innerHTML = `<h1>Delivery</h1>${tabs(DTABS(), tab, 'delivery')}<div id="dbody">Loading…</div>`;
  const body = $('#dbody');
  if (tab === 'areas') return areasTab(body);
  if (tab === 'settings') return settingsTab(body);
  if (tab === 'accounts') return accountsTab(body);
  const { orders } = await api('/delivery/queue');
  body.innerHTML = orders.length ? `<table><tr><th>Order</th><th>Customer</th><th>Status</th><th>Rider</th><th>Needs</th></tr>
    ${orders.map((o) => `<tr class="click" data-id="${o.id}"><td><b>${esc(o.number)}</b>${o.simulated ? ' <span class="pill off">TEST</span>' : ''}</td><td>${esc(o.name)}</td><td>${esc(o.status)}</td>
      <td>${esc(o.label || '–')}${o.awb ? `<div class="small muted">${esc(o.awb)}</div>` : ''}${o.updated_at ? `<div class="small muted">${esc(ist(o.updated_at))}</div>` : ''}</td>
      <td class="${o.attention ? 'warn' : ''}">${esc(o.attention || '')}</td></tr>`).join('')}</table>` : '<p class="muted">No home deliveries in progress.</p>';
  $$('tr[data-id]', body).forEach((tr) => tr.addEventListener('click', () => window.orderDialogOpen(Number(tr.dataset.id))));
  return undefined;
};

async function areasTab(body) {
  body.innerHTML = `<p class="small muted">Planning only: road km from the shop's pin to one point in each named area or ward (Chennai_Delivery_Estimates.xlsx, OpenStreetMap
    contributors, 26 Nov 2026). Customers always pay the live Shiprocket Quick price for their exact pin. An address can be ordered even when its area is not in this list.</p>
    <form id="arf" class="row" style="gap:8px;flex-wrap:wrap"><input name="q" placeholder="Area, ward number or zone (e.g. Velachery, 174, Adyar)" style="flex:1;min-width:220px">
      <input name="basket" placeholder="Basket ₹ (for free delivery)" inputmode="decimal" style="width:190px"><button class="primary">Search</button></form>
    <form id="geof" class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap"><input name="q" placeholder="Or any Chennai address / landmark" style="flex:1;min-width:220px"><button>Find address</button></form>
    <div id="arOut" style="margin-top:12px"></div><div id="arCmp"></div>`;
  const out = $('#arOut', body); const cmp = $('#arCmp', body);
  const compare = async (extra) => {
    cmp.innerHTML = '<p class="muted">Asking Shiprocket Quick…</p>';
    const e = await api('/delivery/estimate', { method: 'POST', body: { basket: $('#arf').basket.value, ...extra } });
    const L = e.live || {};
    cmp.innerHTML = `<div class="card"><h3 style="margin-top:0">Compare${e.area ? `: ${esc(e.area.name)}` : ''}</h3><table>
      <tr><th></th><th class="r">Planning estimate</th><th class="r">Live Shiprocket quote${L.test ? ' (TEST)' : ''}</th></tr>
      <tr><td>Road distance</td><td class="r">${e.area ? `${e.area.road_km} km${e.area.stale ? ' <span class="warn">(stale: shop pin moved)</span>' : ''}` : '–'}</td><td class="r">${esc(e.straight_km)} km straight line</td></tr>
      <tr><td>Courier</td><td class="r">${e.area ? inr(e.area.planning_courier) : '–'}</td><td class="r">${L.available ? `${inr(L.courier_quote)}<div class="small muted">${esc(L.courier)} ${esc(L.eta || '')}</div>` : esc(L.message || '–')}</td></tr>
      <tr><td>Store fee</td><td class="r">${e.area ? inr(e.area.store_fee) : '–'}</td><td class="r">${L.available ? inr(L.store_fee) : '–'}</td></tr>
      <tr><td>Free-delivery discount</td><td class="r">${e.area ? `−${inr(e.area.free_discount)}` : '–'}</td><td class="r">${L.available ? `−${inr(L.free_discount)}` : '–'}</td></tr>
      <tr><td><b>Customer pays for delivery</b></td><td class="r"><b>${e.area ? inr(e.area.customer_pays) : '–'}</b></td><td class="r"><b>${L.available ? inr(L.customer_pays) : '–'}</b></td></tr></table>
      <p class="small muted">The customer sees one "Delivery charge" (courier + store fee, less any free delivery). Planning uses ₹${esc(App.dset ? App.dset.delivery_plan_rate : '10')} per road km
        and omits minimums, partner extras and taxes. A rider's route and time can differ.</p></div>`;
  };
  $('#arf', body).addEventListener('submit', (ev) => {
    ev.preventDefault();
    submitting($('button', ev.target), async () => {
      const { areas } = await api(`/delivery/areas?q=${encodeURIComponent(ev.target.q.value)}&limit=60`);
      out.innerHTML = areas.length ? `<table><tr><th>Area</th><th>Ward / zone</th><th class="r">Road km</th><th class="r">Courier est.</th><th class="r">Paid delivery est.</th><th></th></tr>
        ${areas.map((a) => `<tr><td>${esc(a.name)}${a.alt_name ? `<div class="small muted">${esc(a.alt_name)}</div>` : ''}${a.nearby_metro ? ' <span class="pill off">nearby metro: live quote</span>' : ''}</td>
          <td>${a.ward ? `Ward ${a.ward}` : ''} ${esc(a.zone)}</td><td class="r">${a.road_km}${a.stale ? ' <span class="warn" title="The shop pin moved">*</span>' : ''}</td>
          <td class="r">${inr(a.planning_courier)}</td><td class="r">${inr(a.planning_paid)}</td><td><button class="small" data-area="${a.id}">Compare</button></td></tr>`).join('')}</table>`
        : '<p class="muted">Not in the planning list. Find the address instead: if Shiprocket Quick serves its pin, the customer can order.</p>';
      $$('[data-area]', out).forEach((b) => b.addEventListener('click', () => submitting(b, () => compare({ area_id: Number(b.dataset.area) }))));
    });
  });
  $('#geof', body).addEventListener('submit', (ev) => {
    ev.preventDefault();
    submitting($('button', ev.target), async () => {
      const { places } = await api(`/delivery/geo-search?q=${encodeURIComponent(ev.target.q.value)}`);
      out.innerHTML = places.length ? places.map((x, i) => `<div class="row" style="gap:8px;margin:4px 0"><span style="flex:1">${esc(x.name)}${x.pincode ? ` · ${esc(x.pincode)}` : ''}</span>
        <button class="small" data-pl="${i}">Compare</button></div>`).join('') : '<p class="muted">Address not found.</p>';
      $$('[data-pl]', out).forEach((b) => b.addEventListener('click', () => { const x = places[Number(b.dataset.pl)]; submitting(b, () => compare({ lat: x.lat, lng: x.lng, pincode: x.pincode })); }));
    });
  });
}

async function settingsTab(body) {
  const r = await api('/delivery/settings');
  const s = r.settings; App.dset = s;
  const ro = r.can_edit ? '' : 'disabled';
  const f = (k, label, attrs = '') => `<div><label>${label}</label><input name="${k}" value="${esc(s[k] ?? '')}" ${attrs} ${ro}></div>`;
  const chk = (k, label) => `<label class="row" style="font-weight:400"><input type="checkbox" name="${k}" style="width:auto" ${s[k] === '1' ? 'checked' : ''} ${ro}> ${label}</label>`;
  const conn = { live: '<span class="pill">Connected</span>', test: '<span class="pill off">TEST courier (simulated prices)</span>', off: '<span class="pill off">Not connected</span>' }[r.connected];
  body.innerHTML = `<form id="dsf" class="card">
    ${r.can_edit ? '' : '<p class="notice">Only the owner can change Delivery settings.</p>'}
    <h2 style="margin-top:0">Free delivery</h2>
    ${chk('free_delivery_on', '<b>Free delivery</b> when the items (after item discounts) reach the amount below')}
    <div class="grid3">${f('free_delivery_above', 'Free delivery from ₹ (the basket reaching this amount or more)', 'inputmode="decimal" placeholder="e.g. 600"')}
      ${f('delivery_store_fee', 'Store fee added to each paid delivery ₹ (inside the one delivery charge)', 'inputmode="decimal"')}<div></div></div>
    <p class="small muted">Free delivery waives the whole delivery charge, store fee included; the shop still pays the courier. Customers see "Add ₹X more for free delivery" or "Free delivery applied".</p>
    <h2>Shiprocket Quick ${conn}</h2>
    <div class="grid3"><div><label>Home delivery prices</label><select name="delivery_provider" ${ro}><option value="own">The shop's own delivery person (flat charge in Settings)</option>
      <option value="quick" ${s.delivery_provider === 'quick' ? 'selected' : ''}>Shiprocket Quick: live price for each basket and address</option></select></div>
      <div><label>Courier's rate and GST</label><select name="delivery_tax_basis" ${ro}><option value="">Not chosen yet (live prices stay off)</option>
      <option value="inclusive" ${s.delivery_tax_basis === 'inclusive' ? 'selected' : ''}>Rates already include GST</option>
      <option value="plus_gst18" ${s.delivery_tax_basis === 'plus_gst18' ? 'selected' : ''}>Rates are before GST: add 18%</option></select></div>
      ${f('delivery_quote_minutes', 'A price is used for (minutes, shop rule)', 'inputmode="numeric"')}</div>
    ${chk('delivery_cod_full', 'The Quick partner collects the <b>full bill</b> in cash (confirmed in writing): offer cash on delivery. Off = online UPI payment only for home delivery.')}
    <div class="grid3">${f('delivery_pack_g', 'Bags and packing added to the weight (g)', 'inputmode="numeric"')}${f('delivery_piece_g', 'Weight of one piece when unknown (g)', 'inputmode="numeric"')}
      ${f('delivery_bike_max_kg', 'Heavier than this (kg): staff check a larger vehicle', 'inputmode="numeric"')}</div>
    <h2>Pickup point (where riders collect)</h2>
    <div class="grid3">${f('pickup_lat', 'Pin latitude')}${f('pickup_lng', 'Pin longitude')}<div><label>&nbsp;</label><a class="btn" target="_blank" rel="noopener" href="https://maps.google.com/?q=${esc(s.pickup_lat)},${esc(s.pickup_lng)}">Check the pin on the map</a></div></div>
    <div class="grid2">${f('pickup_address', 'Full pickup address')}${f('pickup_pincode', 'PIN code', 'inputmode="numeric"')}</div>
    <div class="grid3">${f('pickup_contact', 'Contact person')}${f('pickup_phone', 'Contact phone', 'inputmode="tel"')}${f('pickup_sr_location', 'Pickup location name in Shiprocket (exactly as there)')}</div>
    ${f('pickup_note', 'Where riders collect (entrance, gate)', 'placeholder="Side door near the vegetables"')}
    ${chk('pickup_confirmed', 'I checked the pin and entrance (the proposed pin came from the public store listing)')}
    <h2>Planning</h2><div class="grid3">${f('delivery_plan_rate', 'Planning rate ₹ per road km (Area estimates only)', 'inputmode="decimal"')}<div></div><div></div></div>
    ${r.can_edit ? '<button class="primary">Save delivery settings</button>' : ''}</form>
    <div class="card small"><h3 style="margin-top:0">Connection</h3>
      <p>Hostinger → environment variables of <b>both</b> apps (billing and customers' site): <code>SHIPROCKET_EMAIL</code>, <code>SHIPROCKET_PASSWORD</code>
        (a Shiprocket API user, Settings → API → Create an API user). Billing app only: <code>SHIPROCKET_WEBHOOK_TOKEN</code> (any long random text, also typed in
        Shiprocket → Settings → API → Webhooks as the security token). Webhook address:
        <code>${esc(location.origin)}/hooks/courier-updates</code>. Webhook token ${r.webhook_token_set ? 'is set' : '<b>is not set</b>'}.</p>
      <p>From the documentation (${esc(r.docs)}): ${Object.entries(r.features).map(([k, on]) => `${esc(k.replace(/_/g, ' '))}: ${on ? 'yes' : 'no'}`).join(' · ')}.</p></div>`;
  if (!r.can_edit) return;
  $('#dsf').addEventListener('submit', (e) => {
    e.preventDefault();
    submitting($('button.primary', e.target), async () => {
      const v = formData(e.target);
      for (const k of ['free_delivery_on', 'delivery_cod_full', 'pickup_confirmed']) v[k] = v[k] ? '1' : '0';
      await api('/delivery/settings', { method: 'POST', body: v });
      toast('Delivery settings saved.');
      route();
    });
  });
}

async function accountsTab(body) {
  const from = hashParam('from') || `${today().slice(0, 8)}01`;
  const to = hashParam('to') || today();
  const test = hashParam('test') === '1';
  const rep = await api(`/delivery/report?from=${from}&to=${to}${test ? '&test=1' : ''}`);
  const s = rep.summary;
  const d = (x) => new Date(Date.now() + 330 * 60000 - x * 86400000).toISOString().slice(0, 10);
  const preset = [['Today', d(0), d(0)], ['7 days', d(6), d(0)], ['This month', `${d(0).slice(0, 8)}01`, d(0)], ['30 days', d(29), d(0)]];
  const row = (l, v, cls = '') => `<tr><td>${l}</td><td class="r ${cls}">${inr(v)}</td></tr>`;
  body.innerHTML = `<div class="row" style="gap:6px;flex-wrap:wrap">${preset.map(([l, a, b]) => `<a class="btn ${a === from && b === to ? 'primary' : ''}" href="#/delivery?tab=accounts&from=${a}&to=${b}${test ? '&test=1' : ''}">${l}</a>`).join('')}
    <form id="acf" class="row" style="gap:6px;flex-wrap:nowrap"><input type="date" name="from" value="${from}" style="width:auto"><input type="date" name="to" value="${to}" style="width:auto"><button>Show</button></form>
    <a class="btn" href="/api/delivery/report?from=${from}&to=${to}${test ? '&test=1' : ''}&format=csv">${ico('download')} CSV</a>
    <a class="btn" href="#/delivery?tab=accounts&from=${from}&to=${to}${test ? '' : '&test=1'}">${test ? 'Real records' : 'Test records'}</a></div>
    ${test ? '<p class="notice">TEST records (simulated courier): never part of the real accounts.</p>' : ''}
    <div class="grid2" style="margin-top:12px"><div class="card"><h3 style="margin-top:0">Orders ${esc(from)} to ${esc(to)}</h3><table>
      <tr><td>Orders</td><td class="r">${s.orders}</td></tr>
      ${Object.entries(s.by_status).map(([k, n]) => `<tr><td class="muted">&nbsp;&nbsp;${esc(k)}</td><td class="r">${n}</td></tr>`).join('')}
      ${row('Merchandise (completed)', s.merchandise_done)}${row('Merchandise (still open)', s.merchandise_open, 'muted')}
      <tr><td>Rider bookings</td><td class="r">${Object.entries(s.deliveries_by_state).map(([k, n]) => `${esc(k)} ${n}`).join(', ') || '0'}</td></tr></table></div>
    <div class="card"><h3 style="margin-top:0">Delivery money</h3><table>
      ${row('Delivery fees collected (completed orders)', s.delivery_fees_collected)}${row('Delivery fees refunded', s.delivery_fees_refunded)}
      ${row('<b>Net delivery fees</b>', s.delivery_fees_net)}${row('Of which store fees (₹20) collected', s.store_fees_collected)}
      ${row('Store fees given up (free delivery)', s.store_fees_foregone, 'muted')}${row('Free-delivery discounts', s.delivery_discounts)}
      ${row('Courier spend (confirmed, net of credits)', s.courier_spend)}${row('Courier spend pending (booked, no invoice yet)', s.courier_spend_pending, 'muted')}
      ${row('Courier cost of free-delivery orders', s.courier_free_orders)}
      ${row('<b>Delivery contribution</b> (net fees − confirmed courier spend)', s.delivery_contribution, Number(s.delivery_contribution) < 0 ? 'bad' : 'ok')}
      ${row('Delivery fees still to collect (open orders)', s.delivery_fees_pending, 'muted')}</table></div>
    <div class="card"><h3 style="margin-top:0">Cash on delivery and refunds</h3><table>
      ${row('COD expected', s.cod_expected)}${row('COD collected', s.cod_collected)}${row('COD remitted to the bank', s.cod_remitted)}${row('<b>COD outstanding</b>', s.cod_outstanding)}
      ${row('Grocery refunds', s.goods_refunds)}${row('Prepaid (UPI) refunds', s.prepaid_refunds)}</table></div>
    <div class="card"><h3 style="margin-top:0">Courier statement</h3>
      <p class="small">Paste lines from the Shiprocket invoice, wallet or COD remittance export (or a bank statement for UPI settlements):
        <code>kind,date,awb,merchant_ref,amount,reference</code>. Kinds: freight, wallet_debit, credit, extra, cancel_charge, cod_remit, topup, settlement.
        Lines are matched by AWB or our reference (e.g. ON-00012-1); the same line twice is skipped; a wallet top-up is never a delivery cost.</p>
      <form id="stf"><textarea name="csv" rows="5" placeholder="kind,date,awb,merchant_ref,amount,reference"></textarea><button class="primary">Import</button></form>
      ${rep.unmatched.length ? `<p class="warn">Not matched to an order (${rep.unmatched.length}):</p><table class="small">${rep.unmatched.map((u) => `<tr><td>${esc(u.line_date)}</td><td>${esc(u.kind)}</td><td>${esc(u.awb || u.merchant_ref)}</td><td class="r">${inr(u.amount)}</td><td>${esc(u.reference)}</td></tr>`).join('')}</table>` : ''}</div></div>
    <p class="small muted">Dates: ${Object.entries(rep.basis).map(([k, v]) => `${esc(k.replace(/_/g, ' '))}: ${esc(v)}`).join(' · ')}.</p>`;
  $('#acf', body).addEventListener('submit', (e) => { e.preventDefault(); location.hash = `#/delivery?tab=accounts&from=${e.target.from.value}&to=${e.target.to.value}${test ? '&test=1' : ''}`; });
  $('#stf', body).addEventListener('submit', (e) => {
    e.preventDefault();
    submitting($('button', e.target), async () => {
      const r = await api('/delivery/statement', { method: 'POST', body: { csv: e.target.csv.value } });
      toast(`${r.added} lines added, ${r.duplicate} already there, ${r.matched} matched${r.unmatched.length ? `, ${r.unmatched.length} not matched` : ''}${r.bad.length ? `, lines not read: ${r.bad.join(', ')}` : ''}.`);
      route();
    });
  });
}
