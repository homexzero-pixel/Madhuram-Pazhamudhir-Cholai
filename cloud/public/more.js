/* Madhuram cloud: online orders, returns, customers & credit, purchases & suppliers, reports, owner tools. */
'use strict';

// ------------------------------------------------------------------ WhatsApp (free: opens the shop's own WhatsApp with the text ready)
function waPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  return d.length === 10 ? `91${d}` : d;
}
function waLink(phone, text) {
  const p = waPhone(phone);
  const t = encodeURIComponent(text);
  if (/Android|iPhone|iPad/i.test(navigator.userAgent)) return `https://wa.me/${p}?text=${t}`;
  return App.settings.whatsapp_open === 'web' ? `https://web.whatsapp.com/send?phone=${p}&text=${t}` : `whatsapp://send?phone=${p}&text=${t}`;
}
function billText(b) {
  const s = App.settings;
  const L = [`*${s.name}*`, `Bill ${b.bill_no} · ${b.at.slice(0, 16)}`, ''];
  for (const l of b.lines) L.push(`${l.name}  ${l.qty}${l.unit === 'kg' ? ' kg' : ''} × ${l.rate} = ${l.net}`);
  L.push('', `*Total ${inr(b.total)}*`);
  for (const p of b.payments) L.push(`${p.method.toUpperCase()} ${inr(p.amount)}`);
  L.push('', s.bill_footer || 'Thank you!');
  return L.join('\n');
}
const tabs = (list, cur, base) => `<div class="cats" style="margin-bottom:12px">${list.map(([k, l]) =>
  `<a class="btn ${k === cur ? 'primary' : ''}" href="#/${base}?tab=${k}">${esc(l)}</a>`).join('')}</div>`;
const hashParam = (k) => (location.hash.match(new RegExp(`[?&]${k}=([^&]*)`)) || [])[1];

// ------------------------------------------------------------------ online orders: live alert on every staff screen
// New orders arrive by a live connection (Server-Sent Events) with a chime and a red count; a poll every 20 s backs it up.
let lastOrder = null;
let orderTimer = null;
let orderStream = null;
function chime() {
  try {
    const a = new AudioContext();
    [880, 1320, 1760].forEach((f, i) => { const o = a.createOscillator(); const g = a.createGain(); o.frequency.value = f; g.gain.value = 0.09;
      o.connect(g); g.connect(a.destination); o.start(a.currentTime + i * 0.22); o.stop(a.currentTime + i * 0.22 + 0.18); });
  } catch (_) { /* no sound */ }
}
async function pollOrders() {
  if (!App.me || !can('orders')) return;
  try {
    const b = await api('/orders/badge');
    const link = $('.nav a[data-r="orders"] .badge');
    if (link) link.innerHTML = b.new ? `<span class="count">${b.new}</span>` : '';
    if (lastOrder !== null && b.last > lastOrder) { chime(); toast('New online order!'); }
    lastOrder = b.last;
  } catch (_) { /* offline: try again later */ }
}
const EVENT_TEXT = { NEW_ONLINE_ORDER: (e) => `New online order ${e.number} · ${e.items} items · ${inr(e.total)}`, ORDER_INVOICED: (e) => `${e.number} billed (${e.bill_no})`,
  ORDER_DISPATCHED: (e) => `${e.number} out for delivery with ${e.agent}`, ORDER_COMPLETED: (e) => `${e.number} completed`, ORDER_CANCELLED: (e) => `${e.number} cancelled` };
function liveOrders() {
  if (orderStream || !window.EventSource || !can('orders')) return;
  orderStream = new EventSource('/api/events');
  orderStream.addEventListener('order', (m) => {
    let e = {};
    try { e = JSON.parse(m.data); } catch (_) { return; }
    if (e.type === 'NEW_ONLINE_ORDER') chime();
    if (EVENT_TEXT[e.type]) toast(EVENT_TEXT[e.type](e));
    pollOrders();
    if (location.hash.startsWith('#/orders') && !$('dialog[open]')) route();
  });
  orderStream.onerror = () => { /* the browser reconnects by itself; the poll keeps the count right meanwhile */ };
}
App.afterFrame.push(() => {
  pollOrders();
  liveOrders();
  if (!orderTimer) orderTimer = setInterval(pollOrders, 20000);
});

// ================================================================== Online orders (staff)
const ORDER_TABS = [['open', 'To do'], ['done', 'Completed'], ['cancelled', 'Cancelled'], ['all', 'All'], ['perf', 'Performance']];
// how the customer pays, as a clear tag: UPI paid / UPI not paid yet / cash on delivery or at pickup
const payTag = (o) => (o.pay_pref === 'upi'
  ? (o.pay_ref ? `<span class="paytag upi paid">${ico('qr')}UPI paid</span><div class="small muted">ref ${esc(o.pay_ref)}</div>` : `<span class="paytag upi">${ico('qr')}UPI · not paid yet</span>`)
  : `<span class="paytag cash">${ico('cash')}${o.mode === 'delivery' ? 'Cash on delivery' : 'Pay at pickup'}</span>`);
const statusPill = (o) => `<span class="pill ${{ new: 'bad', cancelled: 'off', done: 'ok' }[o.status] || ''}">${esc(o.status_label)}</span>`;
// the one next step for an order, as a button on the list
function nextStep(o) {
  if (o.status === 'new') return ['accept', 'Accept'];
  if (!o.sale_id && ['accepted', 'ready', 'out'].includes(o.status)) return can('bill') && !isPhone() ? ['bill', 'Bill & pack'] : null;   // billing is on the counter PCs
  if (o.status === 'packing') return o.mode === 'delivery' ? ['dispatch', 'Booked on Rapido: out for delivery'] : ['ready', 'Ready for pickup'];
  if (['ready', 'out'].includes(o.status)) return ['complete', 'Process completed'];
  return null;
}
App.views.orders = async (main) => {
  const tab = hashParam('tab') || 'open';
  if (tab === 'perf') return ordersPerformance(main);
  const { orders, cod, shop_url: shopUrl, online_enabled: onlineOn, requests_new: reqNew } = await api(`/orders?tab=${tab}`);
  App.shopUrl = shopUrl;
  App.settings.online_enabled = onlineOn;
  const counts = { new: orders.filter((o) => o.status === 'new').length, busy: orders.filter((o) => ['accepted', 'packing', 'ready', 'out'].includes(o.status)).length };
  main.innerHTML = `<div class="row" style="justify-content:space-between"><h1>Online orders</h1>
      <div class="row"><button id="preqs">Product requests${reqNew ? ` <span class="pill bad">${reqNew} new</span>` : ''}</button>
        <a class="btn" href="${esc(shopUrl)}" target="_blank" rel="noopener">Open customer site</a><button id="poster">QR poster for customers</button></div></div>
    ${App.settings.online_enabled !== '1' ? `<div class="notice">Online orders are switched off. Turn on in ${can('settings') ? '<a href="#/settings">Settings</a>' : 'Settings'} → Online orders.</div>` : ''}
    ${tab === 'open' ? `<div class="cards"><div class="card stat"><div class="l">New</div><div class="v ${counts.new ? 'bad' : ''}">${counts.new}</div><div class="l">waiting to be accepted</div></div>
      <div class="card stat"><div class="l">In progress</div><div class="v">${counts.busy}</div><div class="l">being packed or delivered</div></div>
      <div class="card stat"><div class="l">Cash on delivery out</div><div class="v ${Number(cod.amount) ? 'warn' : ''}">${inr(cod.amount)}</div><div class="l">${cod.orders} orders not completed</div></div></div>` : ''}
    ${tabs(ORDER_TABS, tab, 'orders')}
    ${orders.length ? `<table><tr><th>Order</th><th>Slot</th><th>Customer</th><th class="hide-sm">Type</th><th>Status</th><th>Payment</th><th class="r">Amount</th><th></th></tr>
      ${orders.map((o) => { const n = nextStep(o); return `<tr class="click" data-id="${o.id}"><td><b>${esc(o.number)}</b><div class="small muted">${o.items} items${o.bill_no ? ` · ${esc(o.bill_no)}` : ''}</div></td>
      <td>${esc(o.slot_label)}</td><td>${esc(o.name)}<div class="small muted">${esc(o.phone)}</div></td>
      <td class="hide-sm">${o.mode === 'delivery' ? 'Delivery' : 'Takeaway'}${o.agent_name ? `<div class="small muted">${esc(o.agent_name)}</div>` : ''}${o.mode === 'delivery' && o.rapido_fee !== null && o.rapido_fee !== undefined ? `<div class="small muted">Rapido about ${esc(Number(o.rapido_km))} km · ${inr(o.rapido_fee)}</div>` : ''}</td>
      <td>${statusPill(o)}${o.rating ? `<div class="small stars" title="Customer rating">${'★'.repeat(o.rating)}${'☆'.repeat(5 - o.rating)}</div>` : ''}</td><td>${payTag(o)}</td>
      <td class="r">${inr(o.bill_total || Money.rs(Money.paise(o.est_items) + Money.paise(o.delivery_charge)))}</td>
      <td class="r">${n ? `<button class="small ${n[0] === 'complete' || n[0] === 'accept' ? 'primary' : ''}" data-go="${n[0]}" data-oid="${o.id}">${esc(n[1])}</button>` : ''}</td></tr>`; }).join('')}</table>`
    : '<p class="muted">No orders here.</p>'}`;
  $$('tr[data-id]').forEach((tr) => tr.addEventListener('click', (e) => { if (!e.target.closest('[data-go]')) orderDialog(Number(tr.dataset.id)); }));
  $$('[data-go]').forEach((b) => b.addEventListener('click', () => submitting(b, () => orderStep(b.dataset.go, Number(b.dataset.oid)))));
  $('#poster').addEventListener('click', posterPrint);
  $('#preqs').addEventListener('click', () => submitting($('#preqs'), productRequestsDialog));
  const t = setInterval(() => { if (!$('dialog[open]') && document.visibilityState === 'visible') route(); }, 30000);
  App.leave = () => clearInterval(t);
};

async function ordersPerformance(main) {
  const period = hashParam('period') || 'month';
  const p = await api(`/orders-stats?period=${period}`);
  main.innerHTML = `<h1>Online orders</h1>${tabs(ORDER_TABS, 'perf', 'orders')}
    ${periodChips(period, 'orders?tab=perf')}
    <div class="cards">
      <div class="card stat"><div class="l">Orders</div><div class="v">${p.orders}</div><div class="l">${p.delivery} delivery · ${p.pickup} takeaway</div></div>
      <div class="card stat"><div class="l">Completed · billed</div><div class="v ok">${p.done}</div><div class="l">${inr(p.sales)} from ${p.billed} bills</div></div>
      <div class="card stat"><div class="l">Cancelled</div><div class="v ${p.cancelled ? 'bad' : ''}">${p.cancelled}</div><div class="l">${p.open} still open</div></div>
      <div class="card stat"><div class="l">Time to accept</div><div class="v">${p.accept_minutes === null ? '–' : `${p.accept_minutes} min`}</div><div class="l">average</div></div>
      <div class="card stat"><div class="l">Items not available</div><div class="v ${p.removed_items ? 'warn' : ''}">${p.removed_items}</div><div class="l">${inr(p.removed_value)} not charged</div></div></div>
    <div class="grid2"><div class="card"><h2 style="margin-top:0">Most ordered online</h2><table>${p.top.map((t) => `<tr><td>${esc(t.name)}</td><td class="r">${t.orders} orders</td><td class="r">${esc(t.qty)} ${esc(t.unit)}</td></tr>`).join('') || '<tr><td class="muted">No orders</td></tr>'}</table></div>
      <div class="card"><h2 style="margin-top:0">Why orders were cancelled</h2><table>${p.cancel_reasons.map((c) => `<tr><td>${esc(c.reason || '(no reason)')}</td><td class="r">${c.n}</td></tr>`).join('') || '<tr><td class="muted">None</td></tr>'}</table></div></div>`;
  return undefined;
}

// ------------------------------------------------------------------ one order
// what the customer asked for when an item is not available
const SUB_TEXT = { call: 'call the customer', replace: 'replace with a similar item', remove: 'remove it' };
const STEP_NAMES = (o) => ['Order placed', 'Billed & packed', o.mode === 'delivery' ? 'Delivery person assigned' : 'Ready for pickup', 'Process completed'];
function stepBar(o) {
  const done = [true, !!o.sale_id, o.mode === 'delivery' ? !!o.dispatched_at && ['out', 'done'].includes(o.status) : ['ready', 'done'].includes(o.status), o.status === 'done'];
  if (o.status === 'cancelled') return '<div class="notice">This order is cancelled.</div>';
  return `<ol class="ostep">${STEP_NAMES(o).map((n, i) => `<li class="${done[i] ? 'done' : ''}">${esc(n)}</li>`).join('')}</ol>`;
}
async function orderStep(kind, id) {
  if (kind === 'accept') { const r = await api(`/orders/${id}/accept`, { method: 'POST', body: {} }); sendUpdate(r.whatsapp, 'Accepted.'); route(); return; }
  if (kind === 'ready') { const r = await api(`/orders/${id}/ready`, { method: 'POST', body: {} }); sendUpdate(r.whatsapp, 'Ready for pickup.'); route(); return; }
  if (kind === 'bill') { await billAtCounter(id); return; }
  if (kind === 'dispatch') { dispatchDialog(id); return; }
  if (kind === 'complete') { await completeDialog(id); return; }
  if (kind === 'cancel') cancelDialog(id);
}
// After each step the customer's order page (their tracker) shows the new status by itself. A WhatsApp message is only sent
// when the staff choose: "Send WhatsApp" stays here for a while, and the order's window always has "WhatsApp the customer".
function sendUpdate(wa, text = 'Saved.') {
  const msg = `${text} The customer sees it on their order page.`;
  if (!wa || !wa.phone) { toast(msg); return; }
  let bar = $('#wabar');
  if (!bar) { bar = document.createElement('div'); bar.id = 'wabar'; bar.setAttribute('role', 'status'); document.body.appendChild(bar); }
  bar.innerHTML = `<span>${esc(msg)}</span><a class="btn okbtn" target="_blank" rel="noopener" href="${esc(waLink(wa.phone, wa.text))}">${ico('chat')} Send WhatsApp</a>
    <button type="button" class="wb-x" title="No message" aria-label="Close">${ico('x')}</button>`;
  bar.className = 'show';
  const hide = () => { bar.className = ''; clearTimeout(sendUpdate.timer); };
  $('a', bar).addEventListener('click', () => setTimeout(hide, 300));
  $('.wb-x', bar).addEventListener('click', hide);
  clearTimeout(sendUpdate.timer);
  sendUpdate.timer = setTimeout(hide, 20000);
}
async function billAtCounter(id) {
  if (!myCounter()) throw new Error('Choose this PC\'s counter first (Billing).');
  const cur = JSON.parse(localStorage.getItem(`mpc_bill_${myCounter()}`) || 'null');
  if (cur && cur.lines && cur.lines.length) throw new Error('Finish, hold (F8) or cancel the bill on the billing screen first.');
  const { bill } = await api(`/orders/${id}/bill`, { method: 'POST', body: {} });
  const lines = bill.lines.map((l) => ({ id: l.id, qty: Money.milli(l.qty), rate: null, disc: 0, note: '' }));
  if (bill.delivery) lines.push({ id: bill.delivery.id, qty: 1000, rate: Money.paise(bill.delivery.rate), disc: 0, note: '', delivery: true, name: bill.delivery.name });
  localStorage.setItem(`mpc_bill_${myCounter()}`, JSON.stringify({ uuid: crypto.randomUUID(), lines, customer: bill.customer, order_id: bill.order_id,
    order_no: bill.number, order_pay: bill.pay_pref, order_ref: bill.pay_ref, order_mode: bill.mode }));
  $$('dialog[open]').forEach((d) => d.close());
  toast(`${bill.number} is on the bill. Weigh loose items (F4), then take payment: "Cash on delivery" if the customer pays later.`);
  location.hash = '#/bill';
}
function dispatchDialog(id, o = {}) {
  const d = modal(`<h3>Out for delivery</h3><p class="muted">The customer sees the name on their order page and can call this number.</p>
    <form><label>Delivery person's name</label><input name="agent_name" value="${esc(o.agent_name || localStorage.getItem('mpc_agent_name') || '')}" required autofocus>
      <label>Delivery person's mobile</label><input name="agent_phone" inputmode="tel" value="${esc(o.agent_phone || localStorage.getItem('mpc_agent_phone') || '')}" required>
      <label>Tracking (optional: vehicle number, or a https:// tracking link)</label><input name="tracking" value="${esc(o.tracking || '')}" maxlength="200">
      <div class="actions"><button type="button" data-close>Cancel</button><button class="primary">Send out</button></div></form>`);
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    submitting($('button.primary', d), async () => {
      const body = formData(e.target);
      const r = await api(`/orders/${id}/dispatch`, { method: 'POST', body });
      localStorage.setItem('mpc_agent_name', body.agent_name); localStorage.setItem('mpc_agent_phone', body.agent_phone);
      d.close();
      sendUpdate(r.whatsapp, 'Out for delivery.');
      route();
    });
  });
}
async function completeDialog(id) {
  const { preview: p } = await api(`/orders/${id}/complete`);
  const cod = Money.paise(p.cod);
  const d = modal(`<h3>Process completed · ${esc(p.number)}</h3>
    <p class="muted">Bill <b>${esc(p.bill_no)}</b> · ${inr(p.total)}${p.agent ? ` · delivered by ${esc(p.agent.name)}` : ''}. When you confirm, these items leave the stock,
      the held stock is released and the customer can download the invoice.</p>
    <table>${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r">${esc(l.qty)} ${esc(l.unit)}</td><td class="r small muted">stock now ${esc(l.on_hand)}</td><td class="r">${inr(l.amount)}</td></tr>`).join('')}</table>
    <form>${cod ? `<h3 style="margin:14px 0 6px">Cash on delivery: ${inr(p.cod)}</h3>
      <label class="row" style="font-weight:400;flex-wrap:nowrap"><input type="radio" name="method" value="cash" checked style="width:auto"> Cash, handed in at <b>${esc(myCounter() || 'this counter')}</b> (goes into its cash drawer)</label>
      <label class="row" style="font-weight:400;flex-wrap:nowrap"><input type="radio" name="method" value="upi" style="width:auto"> Paid by UPI to the delivery person or the shop</label>
      <div id="upiRef" hidden><label>UPI transaction number (UTR)</label><input name="ref" value="${esc(p.pay_ref)}"></div>`
    : `<p class="ok">Already paid: ${p.payments.map((x) => `${esc(x.method.toUpperCase())} ${inr(x.amount)}${x.reference ? ` (${esc(x.reference)})` : ''}`).join(', ')}.</p>`}
      <div class="actions"><button type="button" data-close>Back</button><button class="primary">Process completed</button></div></form>`);
  d.classList.add('wide');
  const f = $('form', d);
  if (cod) $$('[name=method]', d).forEach((r) => r.addEventListener('change', () => { $('#upiRef', d).hidden = f.method.value !== 'upi'; }));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    submitting($('button.primary', d), async () => {
      const r = await api(`/orders/${id}/complete`, { method: 'POST', body: { counter: myCounter(), method: cod ? f.method.value : '', ref: f.ref ? f.ref.value : '' } });
      d.close();
      sendUpdate(r.whatsapp, `${r.result.number} completed${Money.paise(r.result.cod) ? `: ${inr(r.result.cod)} by ${r.result.settle}` : ''}.`);
      route();
    });
  });
}
function cancelDialog(id, o = {}) {
  const billed = !!o.sale_id;
  const d = modal(`<h3>Cancel ${esc(o.number || 'order')}</h3>
    ${billed ? `<p class="notice">This order is already billed (${esc(o.bill_no)}). A credit note reverses the bill; nothing was taken out of stock yet.
      ${can('refund') ? '' : 'A manager approves with their PIN.'}</p>` : '<p class="muted">The held items become available again in the shop.</p>'}
    <form><label>Why is it cancelled? (the customer sees this)</label><input name="note" required autofocus>
      <div class="actions"><button type="button" data-close>Back</button><button class="danger">Cancel the order</button></div></form>`);
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    submitting($('button.danger', d), async () => {
      let approval;
      if (billed && !can('refund')) {
        approval = await managerApproval('refund', `Cancel ${o.number} and reverse bill ${o.bill_no} (${inr(o.bill_total)})`);
        if (!approval) return;
      }
      const r = await api(`/orders/${id}/cancel`, { method: 'POST', body: { note: e.target.note.value, approval, counter: myCounter() } });
      d.close();
      const cr = r.credit;
      sendUpdate(r.whatsapp, cr ? `Cancelled. Credit note ${cr.no}${Number(cr.refund_cash) ? `: give ${inr(cr.refund_cash)} cash back` : ''}${Number(cr.refund_upi) ? `: refund ${inr(cr.refund_upi)} by UPI` : ''}.` : 'Cancelled.');
      route();
    });
  });
}

// products customers asked the shop to keep (customer site: Profile, Suggest products)
async function productRequestsDialog() {
  const { requests } = await api('/product-requests');
  modal(`<h3>Product requests from customers</h3>
    <p class="small muted">Products customers did not find on the website and asked you to keep (newest first).</p>
    ${requests.length ? `<table><tr><th>When</th><th>Customer</th><th>Product asked for</th></tr>${requests.map((x) => `<tr><td class="small">${esc(String(x.created_at).replace('T', ' ').slice(0, 16))}${x.seen ? '' : ' <span class="pill bad">new</span>'}</td>
      <td>${esc(x.name)}<div class="small muted">${esc(x.phone)}</div></td><td>${esc(x.text)}</td></tr>`).join('')}</table>` : '<p class="muted">No requests yet.</p>'}
    <div class="actions"><button data-close>Close</button></div>`);
  if (requests.some((x) => !x.seen)) await api('/product-requests/seen', { method: 'POST', body: {} }).catch(() => {});
}

async function orderDialog(id) {
  const { order: o, whatsapp } = await api(`/orders/${id}`);
  const open = ['new', 'accepted', 'packing', 'ready', 'out'].includes(o.status);
  const editable = open && !o.sale_id;
  const n = nextStep(o);
  const d = modal(`<h3>${esc(o.number)} · ${esc(o.status_label)}</h3>${stepBar(o)}
    <p><b>${esc(o.name)}</b> · ${esc(o.phone)} ${o.phone_verified ? '<span class="pill">Phone verified</span>' : '<span class="pill off">phone not verified</span>'} · ${o.mode === 'delivery' ? 'Home delivery' : 'Takeaway'}<br>${esc(o.slot_label)}
    ${o.address ? `<br>${ico('pin')} ${esc(o.address)}` : ''}${o.notes ? `<br>Note: ${esc(o.notes)}` : ''}
    <br>If an item is not available: <b>${esc(SUB_TEXT[o.sub_pref] || SUB_TEXT.call)}</b>${o.drop_note ? `<br>For the delivery person: <b>${esc(o.drop_note)}</b>` : ''}
    <br><span style="display:inline-block;margin-top:6px">${payTag(o)}</span>${o.pay_ref ? ' <span class="small">Check the ref in your UPI app.</span>' : ''}
    ${o.bill_no ? `<br>Bill <b>${esc(o.bill_no)}</b> ${inr(o.bill_total)}${Money.paise(o.cod_due || '0') && o.status !== 'done' ? ` · <b class="warn">cash on delivery ${inr(o.cod_due)}</b>` : ''}` : ''}
    ${o.agent_name ? `<br>${ico('scooter')} ${esc(o.agent_name)} · ${esc(o.agent_phone)}${o.tracking ? ` · ${esc(o.tracking)}` : ''}` : ''}
    ${o.status_note ? `<br><i>${esc(o.status_note)}</i>` : ''}
    ${o.rating ? `<br>Customer rating: <b class="stars">${'★'.repeat(o.rating)}${'☆'.repeat(5 - o.rating)}</b>${o.review ? ` · “${esc(o.review)}”` : ''}` : ''}
    ${o.mode === 'delivery' ? `<div class="rapido-box">${ico('scooter')}<div><b>Book this on Rapido (parcel)</b>${o.rapido_fee !== null && o.rapido_fee !== undefined ? ` · about ${esc(Number(o.rapido_km))} km · customer was shown about ${inr(o.rapido_fee)}` : ''}
      <br><span class="small">The customer pays the Rapido fee to the rider. Order paid online by UPI.</span>
      ${o.drop_lat !== null && o.drop_lat !== undefined ? `<br><a target="_blank" rel="noopener" href="https://www.google.com/maps?q=${encodeURIComponent(`${o.drop_lat},${o.drop_lng}`)}">${ico('pin')} Open the delivery pin in Google Maps</a>` : ''}
      ${o.recipient ? `<br>Receiver: <b>${esc(o.recipient)}</b>${o.recipient_phone ? ` · ${esc(o.recipient_phone)}` : ''}` : ''}</div></div>` : ''}</p>
    <table>${o.lines.map((l) => `<tr class="${Number(l.qty) ? '' : 'struck'}"><td>${esc(l.name)}<div class="small ta muted">${esc(l.name_ta)}</div>
      ${l.note ? `<div class="small warn">${esc(l.note)}${l.ordered_qty !== null ? ` (ordered ${esc(Number(l.ordered_qty))})` : ''}</div>` : ''}</td>
      <td class="r">${esc(l.qty)} ${esc(l.unit)}</td><td class="r">${inr(Money.line(Money.paise(l.price), Money.milli(l.qty)))}</td>
      <td class="r">${editable ? `<button class="small" data-less="${l.id}" title="Less is available">Less</button>
        ${Number(l.qty) ? `<button class="small danger" data-na="${l.id}" title="Remove: not available">Not available</button>` : ''}` : ''}</td></tr>`).join('')}
      ${Number(o.delivery_charge) ? `<tr><td>Delivery charge</td><td></td><td class="r">${inr(o.delivery_charge)}</td></tr>` : ''}
      <tr><td><b>${o.bill_no ? 'Order total (approx.)' : 'Approx. total'}</b></td><td></td><td class="r"><b>${inr(o.est_total)}</b></td></tr></table>
    <div class="actions" style="justify-content:flex-start">
      ${n ? `<button class="primary" data-step="${n[0]}">${esc(n[1])}</button>` : ''}
      ${o.status === 'packing' && o.mode === 'pickup' ? '<button data-step="complete">Process completed</button>' : ''}
      ${o.status === 'out' ? '<button data-step="dispatch">Change Rapido rider</button>' : ''}
      ${o.status === 'accepted' && !o.sale_id && can('bill') && !isPhone() && (!n || n[0] !== 'bill') ? '<button data-step="bill">Bill & pack</button>' : ''}
      <a class="btn" target="_blank" rel="noopener" href="${esc(waLink(whatsapp.phone, whatsapp.text))}">WhatsApp the customer</a>
      <button id="opack">Print packing list</button>
      ${open ? '<button class="danger" data-step="cancel">Cancel order</button>' : ''}
      <button data-close>Close</button></div>`);
  d.classList.add('wide');
  const lineChange = async (lineId, qty) => {
    const r = await api(`/orders/${id}/line`, { method: 'POST', body: { line_id: lineId, qty } });
    d.close();
    sendUpdate(r.whatsapp, 'Order changed.');
    orderDialog(id);
  };
  $$('[data-na]', d).forEach((b) => b.addEventListener('click', () => submitting(b, () => lineChange(Number(b.dataset.na), '0'))));
  $$('[data-less]', d).forEach((b) => b.addEventListener('click', () => submitting(b, async () => {
    const q = prompt('How much is available? (0 = none)');
    if (q === null) return;
    await lineChange(Number(b.dataset.less), q.trim() || '0');
  })));
  $$('[data-step]', d).forEach((b) => b.addEventListener('click', () => submitting(b, async () => {
    const k = b.dataset.step;
    if (k === 'dispatch') { d.close(); dispatchDialog(id, o); return; }
    if (k === 'cancel') { d.close(); cancelDialog(id, o); return; }
    if (k === 'complete') { d.close(); await completeDialog(id); return; }
    d.close();
    await orderStep(k, id);
  })));
  $('#opack', d).addEventListener('click', () => {
    $('#print-area').innerHTML = `<div class="receipt"><h2>${esc(o.number)} packing list</h2><div>${esc(o.name)} ${esc(o.phone)}</div>
      <div>${esc(o.slot_label)} · ${o.mode === 'delivery' ? 'DELIVERY' : 'TAKEAWAY'}</div>${o.address ? `<div>${esc(o.address)}</div>` : ''}${o.bill_no ? `<div>Bill ${esc(o.bill_no)}</div>` : ''}<hr>
      <table>${o.lines.filter((l) => Number(l.qty)).map((l) => `<tr><td>[ ] ${esc(l.name)}<br><span class="ta">${esc(l.name_ta)}</span></td><td class="r">${esc(l.qty)} ${esc(l.unit)}</td></tr>`).join('')}</table>
      <hr>${o.notes ? `<div>Note: ${esc(o.notes)}</div>` : ''}<div>Not available: ${esc(SUB_TEXT[o.sub_pref] || SUB_TEXT.call)}</div>
      ${o.drop_note ? `<div>Delivery: ${esc(o.drop_note)}</div>` : ''}</div>`;
    setTimeout(() => window.print(), 50);
  });
}

window.orderDialogOpen = (id) => orderDialog(id);

function posterPrint() {
  const s = App.settings;
  $('#print-area').innerHTML = `<div style="width:190mm;padding:12mm;text-align:center;font-family:'Segoe UI','Nirmala UI',sans-serif">
    <img src="/img/logo-full.webp" style="width:120mm" alt=""><h1 style="font-size:30px;margin:6mm 0">Order from your phone!</h1>
    <div class="ta" style="font-size:22px">உங்கள் மொபைலில் ஆர்டர் செய்யுங்கள்!</div>
    <img src="/api/orders-poster.svg" style="width:110mm;margin:8mm 0">
    <div style="font-size:20px">Scan → choose → <b>Takeaway</b> or <b>Home delivery</b> → pick a time</div>
    <div style="font-size:18px;margin-top:4mm">${esc(App.shopUrl || `${location.origin}/shop/`)}</div>
    <div style="font-size:18px;margin-top:6mm">${esc(s.name)} ${s.phone ? `· ${esc(s.phone)}` : ''}</div></div>`;
  const img = $('#print-area img[src$="svg"]');
  img.onload = () => window.print();
}

// ================================================================== Returns
App.views.returns = async (main) => {
  main.innerHTML = `<h1>Returns</h1>
    <div class="card" style="margin-bottom:14px"><form id="rf" class="row"><input name="bill" placeholder="Bill number (e.g. 107 or MU/1126/T2/107)" style="max-width:340px" autofocus required>
      <button class="primary">Find bill</button></form><div id="rbill"></div></div>
    <h2>Returns today</h2><div id="rlist"></div>`;
  const list = async () => {
    const { returns } = await api(`/returns?date=${today()}`);
    $('#rlist').innerHTML = returns.length ? `<table><tr><th>Return</th><th>Bill</th><th>Time</th><th>By</th><th>Money back</th><th>Reason</th><th class="r">Amount</th></tr>
      ${returns.map((r) => `<tr><td>${esc(r.return_no)}</td><td>${esc(r.bill_no)}</td><td>${esc(r.created_at.slice(11, 16))}</td><td>${esc(r.who)}${r.approver && r.approver !== r.who ? ` (OK ${esc(r.approver)})` : ''}</td>
      <td>${esc(r.method.toUpperCase())}</td><td>${esc(r.reason)}</td><td class="r">${inr(r.total)}</td></tr>`).join('')}</table>` : '<p class="muted">None.</p>';
  };
  $('#rf').addEventListener('submit', (e) => { e.preventDefault(); submitting($('button', e.target), async () => {
    const { bill } = await api(`/returns/find?bill=${encodeURIComponent(e.target.bill.value)}`);
    const box = $('#rbill');
    box.innerHTML = `<h2>${esc(bill.bill_no)} · ${esc(bill.at.slice(0, 16))} · ${inr(bill.total)}${bill.customer ? ` · ${esc(bill.customer.name)}` : ''}</h2>
      <form id="rret"><table><tr><th>Product</th><th class="r">Sold</th><th class="r">Already returned</th><th>Return qty</th><th>Back on shelf?</th></tr>
      ${bill.lines.map((l) => `<tr><td>${esc(l.name)}<div class="small muted">${esc(l.qty)} × ${inr(l.rate)} = ${inr(l.net)}</div></td><td class="r">${esc(l.qty)}</td>
        <td class="r">${esc(l.returned_qty)}</td><td><input name="q${l.id}" data-line="${l.id}" inputmode="decimal" style="width:90px" placeholder="0"></td>
        <td><label class="row" style="font-weight:400"><input type="checkbox" name="s${l.id}" style="width:auto" checked> Yes (not damaged)</label></td></tr>`).join('')}</table>
      <div class="grid3"><div><label>Money back by</label><select name="method"><option value="cash">Cash from this counter</option><option value="upi">UPI</option>
        ${bill.customer ? '<option value="credit">Reduce customer\'s credit</option>' : ''}</select></div>
        <div style="grid-column:span 2"><label>Reason</label><input name="reason" required placeholder="Damaged / expired / wrong item / customer changed mind"></div></div>
      <p id="rsum" class="muted"></p><button class="primary big">Make return</button></form>`;
    const form = $('#rret');
    form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting($('button.primary', form), async () => {
      const lines = $$('[data-line]', form).filter((i) => i.value).map((i) => ({ line_id: Number(i.dataset.line), qty: i.value, restock: form[`s${i.dataset.line}`].checked }));
      if (!lines.length) throw new Error('Enter the quantity to return.');
      let approval;
      if (!can('refund')) { approval = await managerApproval('refund', `Return on ${bill.bill_no}`); if (!approval) return; }
      const { result } = await api('/returns', { method: 'POST', body: { sale_id: bill.id, counter: myCounter(), method: form.method.value, reason: form.reason.value, lines, approval } });
      box.innerHTML = `<div class="notice">Return <b>${esc(result.return_no)}</b> saved: give back <b>${inr(result.total)}</b> by ${esc(result.method.toUpperCase())}.</div>`;
      $('#print-area').innerHTML = `<div class="receipt"><div class="c"><h2>${esc(App.settings.name)}</h2><div>RETURN / CREDIT NOTE</div></div><hr>
        <div>${esc(result.return_no)} · against ${esc(result.bill_no)}</div><div>${new Date().toLocaleString('en-IN')}</div><hr>
        <table><tr class="tot"><td>Refund (${esc(result.method.toUpperCase())})</td><td class="r">${inr(result.total)}</td></tr></table><hr>
        <div>Reason: ${esc(form.reason.value)}</div><br><div>Customer sign: ____________</div></div>`;
      setTimeout(() => window.print(), 50);
      list();
    }); });
  }); });
  await list();
};

// ================================================================== Customers & credit (udhaar)
App.views.customers = async (main) => {
  main.innerHTML = `<div class="row" style="justify-content:space-between"><h1>Customers & credit</h1><div class="row">
    ${can('reports') ? `<a class="btn" href="/api/customers/export">${ico('download')} Download all (Excel)</a>` : ''}<button class="primary" id="cadd">+ Add customer</button></div></div>
    <div class="row" style="margin-bottom:10px"><input id="cq" placeholder="Name or mobile" style="max-width:300px">
    <label class="row" style="font-weight:400;margin:0"><input type="checkbox" id="cown" style="width:auto"> Only those who owe money</label></div><div id="clist"></div>`;
  const load = async () => {
    const { customers } = await api(`/customers/list?q=${encodeURIComponent($('#cq').value)}&owing=${$('#cown').checked ? 1 : 0}`);
    if (!$('#clist')) return;
    $('#clist').innerHTML = customers.length ? `<table><tr><th>Name</th><th>Mobile</th><th class="r hide-sm">Bills</th><th class="r hide-sm">Spent</th><th class="hide-sm">Last visit</th><th class="r">Owes</th></tr>
      ${customers.map((c) => `<tr class="click" data-id="${c.id}"><td>${esc(c.name)}${c.gstin ? ` <span class="pill" title="GSTIN ${esc(c.gstin)}: bills go to B2B in GSTR-1">GST</span>` : ''}</td><td>${esc(c.phone || '')}</td><td class="r hide-sm">${c.bills}</td>
      <td class="r hide-sm">${c.spent ? inr(c.spent) : ''}</td><td class="hide-sm">${esc((c.last_visit || '').slice(0, 10))}</td>
      <td class="r ${Number(c.balance) > 0 ? 'bad' : ''}">${Number(c.balance) ? inr(c.balance) : ''}</td></tr>`).join('')}</table>` : '<p class="muted">No customers.</p>';
    $$('#clist tr[data-id]').forEach((tr) => tr.addEventListener('click', () => customerCard(Number(tr.dataset.id), load)));
  };
  let t;
  $('#cq').addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 300); });
  $('#cown').addEventListener('change', load);
  $('#cadd').addEventListener('click', () => customerCard(null, load));
  await load();
};

async function customerCard(id, onDone) {
  const c = id ? (await api(`/customers/${id}`)).customer : { name: '', phone: '', address: '', credit_limit: '0', balance: '0', ledger: [], bills: [] };
  const owes = Money.paise(c.balance) > 0;
  const remind = `Dear ${c.name},\nThis is a friendly reminder from *${App.settings.name}*. Your pending balance is *${inr(c.balance)}*.` +
    ` Please pay at the counter or by UPI${App.settings.upi_id ? ` (${App.settings.upi_id})` : ''} at your convenience.\n` +
    `அன்புடையீர், உங்கள் நிலுவைத் தொகை ${inr(c.balance)}. வசதியான நேரத்தில் செலுத்தவும்.\nThank you! 🙏`;
  const d = modal(`<h3>${id ? esc(c.name) : 'Add customer'}</h3>
    <form id="cf"><div class="grid2"><div><label>Name</label><input name="name" value="${esc(c.name)}" required></div>
      <div><label>Mobile</label><input name="phone" value="${esc(c.phone || '')}" inputmode="tel"></div></div>
      <div class="grid2"><div><label>Address</label><input name="address" value="${esc(c.address || '')}"></div>
      <div><label>Credit limit ₹ (0 = no limit set)</label><input name="credit_limit" value="${esc(c.credit_limit)}" inputmode="decimal"></div></div>
      <label>GSTIN (business customers only)</label><input name="gstin" value="${esc(c.gstin || '')}" maxlength="15" placeholder="e.g. 33ABCDE1234F1Z5" style="text-transform:uppercase" autocomplete="off">
      <p class="small muted" style="margin:2px 0 0">With a GSTIN, this customer's bills are B2B tax invoices: the GSTIN is printed on the bill and the bill goes to B2B in GSTR-1.</p>
      <div class="actions"><button type="button" data-close>Close</button><button class="primary">Save</button></div></form>
    ${id ? `<p class="small">Online shop account: ${c.online ? `<b>yes</b>${c.verified ? ', phone verified' : ''}` : 'none'}
      ${c.phone ? ' · <button type="button" id="cpw" class="small">Set online password</button>' : ''}</p>` : ''}
    ${id && App.settings.loyalty_enabled === '1' ? `<h3 style="margin-top:10px">Loyalty points: ${Number(c.points)}
      <span class="small muted">(worth ${inr((Number(c.points) * Number(App.settings.loyalty_point_value || 0)).toFixed(2))})</span></h3>
      ${can('settings') ? '<button type="button" id="cpts" class="small">Add / take away points</button>' : ''}
      ${c.points_log && c.points_log.length ? `<div style="max-height:150px;overflow:auto;margin-top:6px"><table>${c.points_log.map((l) => `<tr><td class="small">${esc(l.at.slice(0, 16))}</td>
        <td>${esc({ earn: 'Earned', redeem: 'Used', return: 'Return', adjust: 'Adjusted', refer: 'Friend joined and bought' }[l.kind] || l.kind)}</td><td class="small">${esc(l.ref)}</td>
        <td class="r ${Number(l.points) < 0 ? 'bad' : 'ok'}">${Number(l.points) > 0 ? '+' : ''}${Number(l.points)}</td></tr>`).join('')}</table></div>` : ''}` : ''}
    ${id ? `<h3 style="margin-top:10px">Owes: <span class="${owes ? 'bad' : 'ok'}">${inr(c.balance)}</span></h3>
      ${owes && can('cash') ? `<form id="cpay" class="row"><input name="amount" inputmode="decimal" placeholder="Amount ₹" style="width:120px" required>
        <select name="method" style="width:110px"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option></select>
        <button class="primary">Payment received</button></form>` : ''}
      ${owes && c.phone ? `<a class="btn" style="margin-top:8px" target="_blank" rel="noopener" href="${esc(waLink(c.phone, remind))}">WhatsApp reminder</a>` : ''}
      <div style="max-height:220px;overflow:auto;margin-top:10px"><table>${c.ledger.map((l) => `<tr><td class="small">${esc(l.at.slice(0, 16))}</td>
        <td>${esc({ sale: 'Bought on credit', payment: `Paid ${l.method.toUpperCase()}`, return: 'Return', adjust: 'Adjusted' }[l.kind] || l.kind)}</td>
        <td class="small">${esc(l.ref)}</td><td class="r">${inr(l.amount)}</td></tr>`).join('')}</table></div>
      <h3>Recent bills</h3><div style="max-height:160px;overflow:auto"><table>${c.bills.map((b) => `<tr class="click" data-b="${b.id}"><td>${esc(b.bill_no)}</td>
        <td>${esc(b.created_at.slice(0, 16))}</td><td class="r">${inr(b.total)}</td></tr>`).join('')}</table></div>` : ''}`);
  $('#cf', d).addEventListener('submit', (e) => { e.preventDefault(); submitting($('button.primary', e.target), async () => {
    await api('/customers', { method: 'POST', body: { ...formData(e.target), id } });
    toast('Saved.'); d.close(); if (onDone) onDone();
  }); });
  if ($('#cpts', d)) $('#cpts', d).addEventListener('click', () => submitting($('#cpts', d), async () => {
    const pts = prompt(`Points to add for ${c.name} (use minus to take away, e.g. -20):`);
    if (!pts) return;
    const reason = prompt('Reason (e.g. old loyalty card, mistake):');
    if (!reason) return;
    await api(`/customers/${id}/points`, { method: 'POST', body: { points: pts, reason } });
    toast('Points updated.'); d.close(); customerCard(id, onDone);
  }));
  if ($('#cpw', d)) $('#cpw', d).addEventListener('click', () => submitting($('#cpw', d), async () => {
    const pw = prompt(`New online-shop password for ${c.name} (${c.phone}). At least 6 characters. Tell it to the customer:`);
    if (!pw) return;
    await api(`/customers/${id}/online-password`, { method: 'POST', body: { password: pw } });
    toast('Password set. The customer logs in with the mobile number and this password.');
  }));
  if ($('#cpay', d)) $('#cpay', d).addEventListener('submit', (e) => { e.preventDefault(); submitting($('button', e.target), async () => {
    const r = await api('/customers/pay', { method: 'POST', body: { ...formData(e.target), customer_id: id, counter: myCounter() } });
    toast(`Saved. Still owes ${inr(r.balance)}.`); d.close(); if (onDone) onDone();
  }); });
  $$('[data-b]', d).forEach((tr) => tr.addEventListener('click', () => showBill(tr.dataset.b)));
}

// ================================================================== Purchases & suppliers
App.views.purchases = async (main) => {
  const tab = hashParam('tab') || 'new';
  main.innerHTML = `<h1>Purchases & suppliers</h1>${tabs([['new', '+ Goods received (supplier bill)'], ['list', 'Purchase bills'], ['suppliers', 'Suppliers']], tab, 'purchases')}<div id="pbody"></div>`;
  const body = $('#pbody');
  const { suppliers } = await api('/suppliers?all=1');
  if (tab === 'suppliers') return supplierList(body, suppliers);
  if (tab === 'list') {
    const { purchases } = await api('/purchases');
    body.innerHTML = purchases.length ? `<table><tr><th>GRN</th><th>Date</th><th>Supplier</th><th>Bill no.</th><th class="r">Lines</th><th class="r">Total</th></tr>
      ${purchases.map((p) => `<tr class="click" data-id="${p.id}"><td>${esc(p.grn_no)}</td><td>${esc(p.created_at.slice(0, 10))}</td><td>${esc(p.supplier)}</td>
      <td>${esc(p.bill_ref)}</td><td class="r">${p.line_count}</td><td class="r">${inr(p.total)}</td></tr>`).join('')}</table>` : '<p class="muted">No purchases yet.</p>';
    $$('tr[data-id]', body).forEach((tr) => tr.addEventListener('click', async () => {
      const { purchase: p } = await api(`/purchases/${tr.dataset.id}`);
      modal(`<h3>${esc(p.grn_no)} · ${esc(p.supplier)}</h3><p>Bill ${esc(p.bill_ref)} ${esc(p.bill_date || '')} · by ${esc(p.who)}</p>
        <table><tr><th>Product</th><th class="r">Qty</th><th class="r">Free</th><th class="r">Cost/unit</th><th>Expiry</th><th class="r">Amount</th></tr>
        ${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r">${esc(l.qty)}</td><td class="r">${esc(l.free_qty)}</td><td class="r">${esc(Number(l.cost).toFixed(2))}</td>
        <td>${esc(l.expiry || '')}</td><td class="r">${inr(l.amount)}</td></tr>`).join('')}<tr><td colspan="5"><b>Total</b></td><td class="r"><b>${inr(p.total)}</b></td></tr></table>
        <div class="actions"><button data-close>Close</button></div>`);
    }));
    return undefined;
  }
  // new goods received
  const lines = [];
  body.innerHTML = `<div class="card"><div class="grid3"><div><label>Supplier</label><select id="psup"><option value="">Choose…</option>
      ${suppliers.filter((s) => s.active).map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>
      <a href="#/purchases?tab=suppliers" class="small">+ new supplier</a></div>
    <div><label>Supplier's bill number</label><input id="pref"></div><div><label>Bill date</label><input id="pdate" type="date" value="${today()}"></div></div>
    <label>Add product (name, barcode or SKU)</label><input id="pq" placeholder="Type or scan…" autocomplete="off"><div class="results" id="pres" hidden></div>
    <div id="plines" style="margin-top:10px"></div>
    <div class="row" style="justify-content:space-between;margin-top:10px"><span class="muted small">Cost per unit = amount ÷ (qty + free). Free goods lower the cost.</span>
      <b id="ptot">₹0.00</b></div>
    <button class="primary big" id="psave" style="margin-top:10px">Save purchase</button></div>`;
  const draw = () => {
    $('#plines').innerHTML = lines.length ? `<table><tr><th>Product</th><th>Qty</th><th>Free</th><th>Rate ₹</th><th>Amount ₹</th><th>Expiry</th><th>New selling price</th><th></th></tr>
      ${lines.map((l, i) => `<tr data-i="${i}"><td>${esc(l.name)}<div class="small muted">stock ${esc(l.on_hand)} ${esc(l.unit)} · now ₹${esc(l.cur_price || '-')}</div></td>
      <td><input data-k="qty" value="${esc(l.qty)}" inputmode="decimal" style="width:70px"></td><td><input data-k="free_qty" value="${esc(l.free_qty)}" inputmode="decimal" style="width:60px"></td>
      <td><input data-k="rate" value="${esc(l.rate)}" inputmode="decimal" style="width:80px"></td><td><input data-k="amount" value="${esc(l.amount)}" inputmode="decimal" style="width:90px"></td>
      <td><input data-k="expiry" type="date" value="${esc(l.expiry)}" style="width:140px"></td><td><input data-k="price" value="${esc(l.price)}" inputmode="decimal" style="width:80px"></td>
      <td><button class="danger icon-btn" data-del="${i}" title="Remove">${ico('x')}</button></td></tr>`).join('')}</table>` : '<p class="muted">No products added yet.</p>';
    $$('#plines input').forEach((inp) => inp.addEventListener('input', () => {
      const l = lines[Number(inp.closest('tr').dataset.i)];
      l[inp.dataset.k] = inp.value;
      if (inp.dataset.k === 'rate' || inp.dataset.k === 'qty') {
        const r = Money.paise(l.rate); const q = Money.milli(l.qty);
        if (r !== null && q) { l.amount = Money.rs(Money.line(r, q)); inp.closest('tr').querySelector('[data-k=amount]').value = l.amount; }
      }
      total();
    }));
    $$('[data-del]').forEach((b) => b.addEventListener('click', () => { lines.splice(Number(b.dataset.del), 1); draw(); }));
    total();
  };
  const total = () => { $('#ptot').textContent = `Total ${inr(lines.reduce((s, l) => s + (Money.paise(l.amount) || 0), 0))}`; };
  let t;
  $('#pq').addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
    const q = $('#pq').value.trim();
    if (q.length < 2) { $('#pres').hidden = true; return; }
    const { items } = await api(`/products?q=${encodeURIComponent(q)}`);
    $('#pres').hidden = !items.length;
    $('#pres').innerHTML = items.slice(0, 15).map((i) => `<div data-id="${i.id}"><span>${esc(i.name)}</span><span class="muted small">${esc(i.on_hand)} ${esc(i.unit)}</span></div>`).join('');
    $$('#pres div').forEach((row) => row.addEventListener('click', () => {
      const i = items.find((x) => x.id === Number(row.dataset.id));
      lines.push({ item_id: i.id, name: i.name, unit: i.unit, on_hand: i.on_hand, cur_price: i.price, qty: '', free_qty: '', rate: Number(i.cost) ? Number(i.cost).toFixed(2) : '', amount: '', expiry: '', price: '' });
      $('#pq').value = ''; $('#pres').hidden = true; draw();
      $$('#plines tr[data-i]').pop().querySelector('[data-k=qty]').focus();
    }));
  }, 250); });
  $('#psave').addEventListener('click', () => submitting($('#psave'), async () => {
    const r = await api('/purchases', { method: 'POST', body: { supplier_id: $('#psup').value, bill_ref: $('#pref').value, bill_date: $('#pdate').value,
      lines: lines.map((l) => ({ ...l, rate: l.amount ? undefined : l.rate })) } });
    toast(`${r.grn_no} saved: ${inr(r.total)}. Stock updated.`);
    location.hash = '#/purchases?tab=list';
  }));
  draw();
  return undefined;
};

function supplierList(body, suppliers) {
  body.innerHTML = `<button class="primary" id="sadd" style="margin-bottom:10px">+ Add supplier</button>
    <table><tr><th>Supplier</th><th>Phone</th><th class="hide-sm">GSTIN</th><th class="hide-sm">Last bill</th><th class="r">We owe</th></tr>
    ${suppliers.map((s) => `<tr class="click" data-id="${s.id}"><td>${esc(s.name)}${s.active ? '' : ' <span class="pill off">off</span>'}</td><td>${esc(s.phone)}</td>
    <td class="hide-sm">${esc(s.gstin)}</td><td class="hide-sm">${esc((s.last_purchase || '').slice(0, 10))}</td>
    <td class="r ${Number(s.balance) > 0 ? 'warn' : ''}">${inr(s.balance)}</td></tr>`).join('')}</table>`;
  const edit = async (s) => {
    const led = s ? await api(`/suppliers/${s.id}`) : null;
    const d = modal(`<h3>${s ? esc(s.name) : 'Add supplier'}</h3><form id="sf">
      <div class="grid2"><div><label>Name</label><input name="name" value="${esc(s ? s.name : '')}" required></div><div><label>Phone</label><input name="phone" value="${esc(s ? s.phone : '')}"></div></div>
      <div class="grid2"><div><label>GSTIN</label><input name="gstin" value="${esc(s ? s.gstin : '')}"></div><div><label>Address</label><input name="address" value="${esc(s ? s.address : '')}"></div></div>
      <label class="row" style="font-weight:400"><input type="checkbox" name="active" style="width:auto" ${!s || s.active ? 'checked' : ''}> Active</label>
      <div class="actions"><button type="button" data-close>Close</button><button class="primary">Save</button></div></form>
      ${led ? `<h3>We owe: ${inr(led.balance)}</h3>${can('supplier_pay') ? `<form id="spay" class="row"><input name="amount" placeholder="₹" inputmode="decimal" style="width:110px" required>
        <select name="method" style="width:170px"><option value="cash">Cash from this counter</option><option value="upi">UPI</option><option value="bank">Bank / cheque</option></select>
        <input name="reference" placeholder="Ref." style="width:120px"><button class="primary">Pay</button></form>` : ''}
        <div style="max-height:220px;overflow:auto;margin-top:8px"><table>${led.rows.map((r) => `<tr><td class="small">${esc(String(r.at).slice(0, 10))}</td><td>${r.kind === 'bill' ? 'Bill' : 'Paid'}</td>
        <td class="small">${esc(r.ref)} ${esc(r.note || '')}</td><td class="r">${inr(r.amount)}</td></tr>`).join('')}</table></div>` : ''}`);
    $('#sf', d).addEventListener('submit', (e) => { e.preventDefault(); submitting($('button.primary', e.target), async () => {
      await api('/suppliers', { method: 'POST', body: { ...formData(e.target), id: s ? s.id : undefined } });
      toast('Saved.'); d.close(); route();
    }); });
    if ($('#spay', d)) $('#spay', d).addEventListener('submit', (e) => { e.preventDefault(); submitting($('button', e.target), async () => {
      await api('/suppliers/pay', { method: 'POST', body: { ...formData(e.target), supplier_id: s.id, counter: myCounter() } });
      toast('Payment saved.'); d.close(); route();
    }); });
  };
  $('#sadd').addEventListener('click', () => edit(null));
  $$('tr[data-id]', body).forEach((tr) => tr.addEventListener('click', () => edit(suppliers.find((s) => s.id === Number(tr.dataset.id)))));
}

// ================================================================== Reports
// The Reports page: one look tells what is happening in the shop. Pick a period; sales by day, categories by day (pivot),
// best products, payments and busy hours. The detailed reports (Excel) are below.
const PAY_LABEL = { cash: 'Cash', upi: 'UPI', card: 'Card', credit: 'Credit (udhaar)', cod: 'Cash on delivery', points: 'Points' };
const rupees = (v) => { const r = Math.round((Money.paise(String(v)) || 0) / 100); return `₹${r.toLocaleString('en-IN')}`; };
App.views.reports = async (main) => {
  if (hashParam('view') === 'gst') return gstView(main);          // GST returns (gst.js)
  const name = hashParam('r') || '';
  const period = hashParam('period') || (hashParam('from') ? '' : 'month');
  const d = await api(`/reports/dashboard?${period ? `period=${period}` : `from=${hashParam('from')}&to=${hashParam('to')}`}`);
  const s = d.summary;
  const from = s.from;
  const to = s.to;
  const P = (v) => Money.paise(String(v ?? 0)) || 0;
  const maxDay = Math.max(1, ...d.days.map((x) => P(x.sales)));
  const label = (k) => (d.by === 'month' ? new Date(`${k}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })
    : `${Number(k.slice(8))}`);
  const week = (k) => (d.by === 'month' ? '' : new Date(`${k}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' }));
  // pivot: the busiest categories, every day of the period
  const catTotal = new Map();
  for (const c of d.cats) catTotal.set(c.cat, (catTotal.get(c.cat) || 0) + P(c.sales));
  const cats = [...catTotal.entries()].sort((x, y) => y[1] - x[1]);
  const shown = cats.slice(0, 10).map((x) => x[0]);
  const cell = new Map();
  for (const c of d.cats) {
    const row = shown.includes(c.cat) ? c.cat : 'Others';
    const key = `${row}|${c.d}`;
    cell.set(key, (cell.get(key) || 0) + P(c.sales));
  }
  const rows = cats.length > 10 ? [...shown, 'Others'] : shown;
  const maxCell = Math.max(1, ...cell.values());
  const rowTotal = (r) => (r === 'Others' ? cats.slice(10).reduce((t, x) => t + x[1], 0) : catTotal.get(r));
  const payTotal = d.pay.reduce((t, x) => t + P(x.amount), 0) || 1;
  const hours = d.hours.filter((h) => h.bills);
  const maxHour = Math.max(1, ...hours.map((h) => P(h.sales)));
  const best = hours.slice().sort((x, y) => P(y.sales) - P(x.sales))[0];
  const netProfit = P(s.net_profit);
  main.innerHTML = `<div class="row" style="justify-content:space-between"><h1>Reports</h1>
    <a class="btn primary" href="#/reports?view=gst">${ico('file')} GST returns (GSTR-1, GSTR-3B)</a><form id="rr" class="row">
      <input type="date" name="from" value="${from}" style="width:160px"> to <input type="date" name="to" value="${to}" style="width:160px">
      <button class="primary">Show</button></form></div>
    ${periodChips(period, 'reports')}
    <p class="dash-say">From <b>${esc(from)}</b> to <b>${esc(to)}</b> the shop sold <b>${inr(s.net)}</b> in <b>${s.bills}</b> bills.
      Profit on the goods: <b class="ok">${inr(s.margin)}</b> (${s.margin_pct}%). After expenses of ${inr(s.expenses)}:
      <b class="${netProfit < 0 ? 'bad' : 'ok'}">${inr(s.net_profit)}</b>.${best ? ` Busiest hour: <b>${best.h}:00–${best.h + 1}:00</b>.` : ''}</p>
    <div class="dash-kpis">
      <div class="kpi"><span>Sales</span><b>${rupees(s.net)}</b><small>${s.bills} bills · ${inr(s.avg_bill)} a bill</small></div>
      <div class="kpi"><span>Profit</span><b class="ok">${rupees(s.margin)}</b><small>${s.margin_pct}% of sales</small></div>
      <div class="kpi"><span>Expenses</span><b>${rupees(s.expenses)}</b><small>Net profit ${inr(s.net_profit)}</small></div>
      <div class="kpi"><span>Returns · discounts</span><b>${rupees(s.returns)}</b><small>Discounts ${inr(s.discount)}</small></div></div>
    <section class="dash-card"><h2>Sales by ${d.by}</h2>
      <div class="vbars" style="--n:${d.days.length}">${d.days.map((x) => `<div class="vb" title="${esc(x.d)}: ${inr(x.sales)} · ${x.bills} bills · profit ${inr(x.profit)}">
        <em>${P(x.sales) && d.days.length <= 14 ? rupees(x.sales) : ''}</em><i style="height:${Math.round((P(x.sales) / maxDay) * 100)}%"></i><span>${esc(label(x.d))}<br><small>${esc(week(x.d))}</small></span></div>`).join('')}</div></section>
    <section class="dash-card"><h2>Categories by ${d.by}</h2>
      ${rows.length ? `<div class="scroll"><table class="pivot"><tr><th>Category</th>${d.days.map((x) => `<th class="r">${esc(label(x.d))}</th>`).join('')}<th class="r">Total</th></tr>
      ${rows.map((r) => `<tr><td>${esc(r)}</td>${d.days.map((x) => { const v = cell.get(`${r}|${x.d}`) || 0;
    return `<td class="r" style="background:rgba(30,155,38,${v ? (0.08 + 0.55 * (v / maxCell)).toFixed(2) : 0})">${v ? rupees(Money.rs(v)) : ''}</td>`; }).join('')}
        <td class="r"><b>${rupees(Money.rs(rowTotal(r)))}</b></td></tr>`).join('')}
      <tr class="tot"><td>All</td>${d.days.map((x) => `<td class="r">${P(x.sales) ? rupees(x.sales) : ''}</td>`).join('')}<td class="r"><b>${rupees(s.sales)}</b></td></tr></table></div>`
    : '<p class="muted">No sales in this period.</p>'}</section>
    <div class="dash-two">
      <section class="dash-card"><h2>Best products</h2>${d.top.length ? `<table><tr><th>Product</th><th class="r">Sold</th><th class="r">Sales</th><th class="r">Profit</th></tr>
        ${d.top.map((t) => `<tr><td>${esc(t.name)}</td><td class="r">${esc(t.qty)} ${t.unit === 'kg' ? 'kg' : ''}</td><td class="r">${rupees(t.sales)}</td>
        <td class="r ${P(t.profit) < 0 ? 'bad' : 'ok'}">${rupees(t.profit)}</td></tr>`).join('')}</table>` : '<p class="muted">No sales.</p>'}</section>
      <section class="dash-card"><h2>How customers paid</h2>${d.pay.map((x) => `<div class="hbar"><span>${esc(PAY_LABEL[x.method] || x.method)}</span>
        <i><u style="width:${Math.round((P(x.amount) / payTotal) * 100)}%"></u></i><b>${rupees(x.amount)}</b></div>`).join('') || '<p class="muted">No payments.</p>'}
        <h2 style="margin-top:18px">Busy hours</h2>${hours.length ? `<div class="vbars hours" style="--n:${hours.length}">${hours.map((h) => `<div class="vb" title="${h.h}:00: ${inr(h.sales)} · ${h.bills} bills">
          <em></em><i style="height:${Math.round((P(h.sales) / maxHour) * 100)}%"></i><span>${h.h}</span></div>`).join('')}</div>` : '<p class="muted">No bills.</p>'}</section></div>
    <section class="dash-card"><h2>Detailed reports (Excel)</h2>
      <div class="cats">${(await api('/reports?period=today')).list.map((x) => `<a class="btn ${x.name === name ? 'primary' : ''}" href="#/reports?from=${from}&to=${to}&r=${x.name}">${esc(x.title)}</a>`).join('')}</div>
      <div id="rout" style="margin-top:12px"></div></section>`;
  const go = (f, t) => { location.hash = `#/reports?from=${f}&to=${t}${name ? `&r=${name}` : ''}`; };
  $('#rr').addEventListener('submit', (e) => { e.preventDefault(); go(e.target.from.value, e.target.to.value); });
  if (!name) return;
  const r = await api(`/reports/${name}?from=${from}&to=${to}`);
  const cols = r.rows.length ? Object.keys(r.rows[0]) : [];
  const money = (k) => /sales|returns|net|cash|upi|card|credit|margin|taxable|cgst|sgst|total|value|amount|balance|bills$|paid|discount|float|expected|counted|variance|gross|spent/.test(k) && !/^bills$/.test(k);
  $('#rout').innerHTML = `<div class="row" style="justify-content:space-between"><h2>${esc(r.title)} · ${esc(r.from)} to ${esc(r.to)}</h2>
    <a class="btn" href="/api/reports/${name}?from=${from}&to=${to}&format=csv">${ico('download')} Excel (CSV)</a></div>
    ${r.rows.length ? `<div style="overflow:auto"><table><tr>${cols.map((c) => `<th class="${money(c) ? 'r' : ''}">${esc(c.replace(/_/g, ' '))}</th>`).join('')}</tr>
    ${r.rows.map((row) => `<tr>${cols.map((c) => `<td class="${money(c) ? 'r' : ''}">${money(c) && row[c] !== null && /^-?\d+(\.\d+)?$/.test(String(row[c])) ? inr(String(row[c])) : esc(row[c] ?? '')}</td>`).join('')}</tr>`).join('')}</table></div>`
    : '<p class="muted">Nothing in this period.</p>'}`;
};

// ================================================================== Owner tools
App.views.owner = async (main) => {
  const tab = hashParam('tab') || 'prices';
  const T = [['prices', "Today's prices"], ['offers', 'Offers'], ['expenses', 'Expenses'], ['board', 'Price board'],
    ['labels', 'Barcode labels'], ...(can('reports') ? [['day', 'Day summary (WhatsApp)']] : [])];
  main.innerHTML = `<h1>Daily tools</h1>${tabs(T, tab, 'owner')}<div id="obody"></div>`;
  const body = $('#obody');
  if (tab === 'day') {
    const period = hashParam('period') || 'today';
    const { text, owner_whatsapp: ownerNo } = await api(`/owner/day?period=${period}`);
    body.innerHTML = `<div class="card" style="max-width:680px">${periodChips(period, 'owner?tab=day')}
      <label>Send to (owner's WhatsApp)</label><input id="dph" inputmode="tel" value="${esc(ownerNo || localStorage.getItem('mpc_owner_phone') || '')}">
      <pre style="white-space:pre-wrap;font-family:inherit;background:#f7f9fc;padding:12px;border-radius:10px">${esc(text)}</pre>
      <div class="row"><a class="btn primary big" id="dwa" target="_blank" rel="noopener">Send on WhatsApp</a><button id="dcopy">Copy text</button></div></div>`;
    const upd = () => { localStorage.setItem('mpc_owner_phone', $('#dph').value); $('#dwa').href = waLink($('#dph').value, text); };
    $('#dph').addEventListener('input', upd); upd();
    $('#dcopy').addEventListener('click', async () => { await navigator.clipboard.writeText(text); toast('Copied.'); });
  }
  if (tab === 'prices') await todaysPrices(body);
  if (tab === 'board') {
    // Price board: every product as a big card; tick the ones to print; they print one after another on the bill printer.
    // The price is today's price as saved on Today's prices (today's offer when there is one), for the weight or the pieces
    // chosen there (₹20 per 250 g, ₹10 per 3 pieces, per piece), read fresh from the shop every time this tab opens and
    // again when printing. A product with two or more prices has a card for each price chosen on Today's prices (both
    // Tomato prices: two Tomato cards), each with the price's name.
    const fmt = (v) => (v % 1 ? v.toFixed(2) : v.toFixed(0));
    const cardsOf = (i, every) => {
      const per = PerPrice.of(i);
      const show = (v) => (v === null || v === undefined || v === '' || Money.paise(v) === null ? null : PerPrice.forPer(Money.paise(v), per) / 100);
      const card = (x) => {
        const offer = !x && Number(i.offer) > 0;
        const base = show(x ? x.price : i.price);
        const mrp = show(x ? (x.mrp ?? i.mrp) : i.mrp);
        return { key: x ? `${i.id}:${x.id}` : String(i.id), i, now: fmt(offer ? show(i.offer) : base), was: offer ? fmt(base) : null,
          // MRP and the saving: packed goods (sold by the piece) only; produce weighed at the counter has no MRP
          mrp: i.unit !== 'kg' && !offer && mrp && base && mrp > base ? { mrp: fmt(mrp), save: fmt(Math.round((mrp - base) * 100) / 100) } : null,
          unit: PerPrice.label(per), label: x ? x.label : '',
          tag: x ? x.label || `Price ${i.prices.indexOf(x) + 2}` : i.prices.length && (every || i.board !== 'main') ? 'Price 1' : '' };
      };
      const one = i.prices.find((x) => x.id === i.board);
      return (every || i.board === 'all' ? [null, ...i.prices] : one ? [one] : [null]).filter((x) => (x ? Number(x.price) > 0 : Number(i.price) > 0)).map(card);
    };
    const cat = decodeURIComponent(hashParam('cat') || '');
    const q = decodeURIComponent(hashParam('q') || '');
    // without a category or search: the Today's prices list plus every product added or changed today (any section)
    const { items, cats } = await api(`/owner/prices?cat=${encodeURIComponent(cat)}&q=${encodeURIComponent(q)}&board=1`);
    const cards = items.flatMap((i) => cardsOf(i, false));
    const fresh = cards.filter((c) => c.i.changed_today);
    const picked = new Set(JSON.parse(sessionStorage.getItem('mpc_board') || '[]').map(String));
    body.innerHTML = `<div class="row" style="margin-bottom:10px">
      <input id="bfind" placeholder="Scan barcode or type a name, Enter" value="${esc(q)}" style="max-width:260px">
      <select id="bcat" style="max-width:220px"><option value="">Fruit & vegetables</option>${cats.map((c) => `<option ${c === cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <button id="ball">Select all shown</button>${fresh.length ? `<button id="btoday">Select updated today (${fresh.length})</button>` : ''}<button id="bnone">Clear</button>
      <button class="primary big" id="bprint">${ico('printer')}<span>Print selected (<span id="bn">0</span>)</span></button></div>
      <p class="small muted" style="margin:0 0 8px">Products added or changed today on Today's prices come first${fresh.length ? ` (${fresh.length} today)` : ''}.
        The weight or pieces (per kg, per 250 g, per piece) and which prices get a card are chosen on Today's prices.</p>
      <div class="boards">${cards.map((c) => `<button class="board ${picked.has(c.key) ? 'on' : ''}" data-key="${c.key}">
        ${c.i.changed_today ? '<span class="pill" style="position:absolute;top:6px;right:6px;font-size:.7rem">Updated today</span>' : ''}<span class="bn">${esc(c.i.name)}</span><span class="bt ta">${esc(c.i.name_ta)}</span>
        ${c.tag ? `<span class="bl">${esc(c.tag)}</span>` : ''}
        <span class="bp">₹${esc(c.now)}<small> ${esc(c.unit)}</small></span>${c.was ? `<span class="small muted">Today's offer (was ₹${esc(c.was)})</span>` : ''}</button>`).join('') || '<p class="muted">Nothing found.</p>'}</div>`;
    const count = () => { $('#bn').textContent = picked.size; sessionStorage.setItem('mpc_board', JSON.stringify([...picked])); };
    $$('.board', body).forEach((b) => b.addEventListener('click', () => {
      if (picked.has(b.dataset.key)) picked.delete(b.dataset.key); else picked.add(b.dataset.key);
      b.classList.toggle('on'); count();
    }));
    $('#ball').addEventListener('click', () => { $$('.board', body).forEach((b) => { picked.add(b.dataset.key); b.classList.add('on'); }); count(); });
    if ($('#btoday')) $('#btoday').addEventListener('click', () => { for (const c of fresh) picked.add(c.key); $$('.board', body).forEach((b) => b.classList.toggle('on', picked.has(b.dataset.key))); count(); });
    $('#bnone').addEventListener('click', () => { picked.clear(); $$('.board', body).forEach((b) => b.classList.remove('on')); count(); });
    $('#bcat').addEventListener('change', (e) => { location.hash = `#/owner?tab=board&cat=${encodeURIComponent(e.target.value)}`; });
    $('#bfind').addEventListener('keydown', (e) => { if (e.key === 'Enter') location.hash = `#/owner?tab=board&q=${encodeURIComponent(e.target.value.trim())}`; });
    $('#bprint').addEventListener('click', async () => {
      if (!picked.size) { toast('Tap the products to print first.', true); return; }
      // the latest prices at the moment of printing (also for cards ticked in another category)
      const all = new Map();
      const add = (list) => { for (const i of list) for (const c of cardsOf(i, true)) all.set(c.key, c); };
      try { add((await api(`/owner/prices?cat=${encodeURIComponent(cat)}&q=${encodeURIComponent(q)}&board=1`)).items); } catch (_) { add(items); }
      for (const id of new Set([...picked].filter((k) => !all.has(k)).map((k) => Number(k.split(':')[0])))) {
        try { const r = await api(`/owner/prices?q=${encodeURIComponent((await api(`/products/${id}`)).item.name)}`); add(r.items.filter((x) => x.id === id)); } catch (_) { /* removed */ }
      }
      const date = new Date().toLocaleDateString('en-IN');
      $('#print-area').innerHTML = [...picked].map((k) => all.get(k)).filter(Boolean).map((c) => `<div class="pricelabel">
        <div class="pl-shop">${esc(App.settings.name)}</div><div class="pl-name">${esc(c.i.name)}</div><div class="pl-ta ta">${esc(c.i.name_ta)}</div>
        ${c.label ? `<div class="pl-tag">${esc(c.label)}</div>` : ''}
        <div class="pl-price">₹${esc(c.now)}</div><div class="pl-per">${esc(c.unit)}</div>
        ${c.was ? `<div class="pl-mrp">Today's offer · was ₹${esc(c.was)}</div>` : c.mrp ? `<div class="pl-mrp">MRP ₹${esc(c.mrp.mrp)} · Save ₹${esc(c.mrp.save)}</div>` : ''}
        <div class="pl-date">${esc(date)}</div></div>`).join('');
      setTimeout(() => window.print(), 50);
    });
    count();
  }
  if (tab === 'offers') await offersTab(body);
  if (tab === 'expenses') await expensesTab(body);
  if (tab === 'labels') await labelsTab(body);
};


// ================================================================== Price for: the weight or the pieces a price is typed and shown for
// Prices are saved per kg (a product weighed at the counter) or per piece. Today's prices lets the owner type them for
// 1 kg, 500 g, 250 g, 100 g or any weight, for a piece or for a number of pieces (3 for ₹10); the Price board shows
// them the same way. per = { mode: 'kg' | 'pcs', n: grams or pieces, custom: typed by hand (not one of the choices) }
const PerPrice = {
  of: (i) => {
    const n = i.unit === 'kg' ? Number(i.per_g) || 1000 : Number(i.per_pcs) || 1;
    return i.unit === 'kg' ? { mode: 'kg', n, custom: ![1000, 500, 250, 100].includes(n) } : { mode: 'pcs', n, custom: n !== 1 };
  },
  k: (per) => (per.mode === 'kg' ? per.n / 1000 : per.n),        // how many kg (or pieces) the price is for
  // a price typed for `per` (paise) → per kg / per piece. Rounded down when it is for more than 1 kg or 1 piece, so a
  // bill never charges more than the board says: ₹10 for 3 pieces is ₹3.33 a piece.
  toUnit: (paise, per) => { const k = PerPrice.k(per); return k > 1 ? Math.floor(paise / k + 1e-9) : Math.round(paise / k); },
  // a price per kg / per piece (paise) → for `per`. For more than 1 kg or 1 piece: the round figure that was typed
  // (₹10 for 3 pieces, not ₹9.99), when there is one within what rounding down took off.
  forPer: (unit, per) => {
    const k = PerPrice.k(per);
    const x = unit * k;
    if (k <= 1) return Math.round(x);
    for (const step of [100, 50, 10]) { const r = Math.ceil(x / step - 1e-9) * step; if (r - x < k - 1e-9) return r; }
    return Math.ceil(x - 1e-9);
  },
  label: (per) => (per.mode === 'kg' ? (per.n === 1000 ? 'per kg' : per.n > 1000 ? `per ${Number((per.n / 1000).toFixed(3))} kg` : `per ${per.n} g`)
    : per.n === 1 ? 'per piece' : `per ${per.n} pieces`),
};
const PER_CHOICES = [['kg:1000', 'per 1 kg'], ['kg:500', 'per 500 g'], ['kg:250', 'per 250 g'], ['kg:100', 'per 100 g'], ['kg:x', 'per other weight (g)'],
  ['pcs:1', 'per piece'], ['pcs:x', 'per number of pieces']];

// ================================================================== Today's prices: the price, today's offer and the stock on the shelf
// The list loads once per category and switches in place (no page reload). What is typed is kept until Save, even when the
// category is changed. Each price is typed for the weight or the pieces chosen next to it; choosing pieces for a product
// weighed at the counter (or a weight for one sold by the piece) changes how it is sold, at the counters and online, after
// Save. A product with two or more selling prices (Products → Add another selling price) has a drop-down: one of its
// prices or all of them, each with its own box; the Price board prints a card for each price chosen here.
async function todaysPrices(body) {
  const cache = new Map();
  const pending = new Map();      // id → { name, item, price?, offer?, stock?, xp?: { price id: typed }, per?, which? } as typed / chosen
  const saved = new Set();
  const state = { cat: '', q: '' };
  let catsShown = false;
  let list = [];
  body.innerHTML = `<div class="row tp-bar">
      <input id="pfind" placeholder="Scan barcode or type a name, Enter" style="max-width:260px">
      <select id="pcat" style="max-width:250px"><option value="">Fruit & vegetables</option></select>
      ${can('products') ? '<button id="padd2">+ Add product</button>' : ''}
      <button class="primary" id="psave">Save changes <span id="pn"></span></button><span id="pmsg" class="small muted"></span></div>
    <p class="small muted">Type the price for what is chosen under it: 1 kg, 500 g, 250 g, 100 g or another weight, a piece or a number of pieces
      (choosing pieces for a weighed product sells it by the piece). A product with two or more prices has a drop-down: one price, or all of them;
      the Price board prints a card for each. Enter goes to the next box. Changed boxes turn <b class="bad">red</b>; after Save they turn <b class="ok">green</b>.</p>
    <div id="ptable" class="tablewrap"></div>`;
  const count = () => { $('#pn').textContent = pending.size ? `(${pending.size})` : ''; };
  const perOf = (p, i) => p.per || PerPrice.of(i);
  const whichOf = (p, i) => (p.which !== undefined ? p.which : i.board);
  const nameOf = (i, x) => (x ? x.label || `Price ${i.prices.indexOf(x) + 2}` : 'Price 1');
  const shownFor = (v, per) => { const p = v === null || v === undefined ? null : Money.paise(v); return p === null ? '' : Money.rs(PerPrice.forPer(p, per)); };
  const modeNote = (i, per) => (per.mode !== (i.unit === 'kg' ? 'kg' : 'pcs')
    ? `<span class="bad">After Save: sold ${per.mode === 'pcs' ? 'by the piece' : 'by weight (kg)'}. Check the price and the stock.${Number(i.mrp) > 0 ? ` The MRP (₹${esc(Money.rs(Money.paise(i.mrp)))} ${i.unit === 'kg' ? 'a kg' : 'a piece'}) is taken off.` : ''}</span>` : '');
  const row = (i) => {
    const p = pending.get(i.id) || {};
    const per = perOf(p, i);
    const which = whichOf(p, i);
    const multi = i.prices.length > 0;
    const one = typeof which === 'number' ? i.prices.find((x) => x.id === which) : null;
    const shown = !multi || which === 'main' || (which !== 'all' && !one) ? [null] : which === 'all' ? [null, ...i.prices] : [one];
    const box = (x) => {
      const typed = x ? (p.xp || {})[x.id] : p.price;
      return `<div class="tp-pr">${multi ? `<span class="tp-pl">${esc(nameOf(i, x))}</span>` : ''}<input class="tpi ${typed !== undefined ? 'changed' : ''}"
        ${x ? `data-k="xp" data-pid="${x.id}"` : 'data-k="price"'} inputmode="decimal" value="${esc(typed !== undefined ? typed : shownFor(x ? x.price : i.price, per))}"
        aria-label="${esc(`${i.name}: ${multi ? `${nameOf(i, x)}, ` : ''}price ₹`)}"></div>`;
    };
    const choice = per.custom ? `${per.mode}:x` : `${per.mode}:${per.n}`;
    const perChanged = !!p.per && (per.mode !== (i.unit === 'kg' ? 'kg' : 'pcs') || per.n !== (per.mode === 'kg' ? i.per_g : i.per_pcs));
    return `<tr data-id="${i.id}" class="${saved.has(i.id) ? 'saved' : ''}"><td><b>${esc(i.name)}</b>${can('products') ? ` <button type="button" class="icon-btn danger tp-del" data-del="${i.id}" title="Delete: remove from sale" aria-label="Delete ${esc(i.name)}">${ico('trash')}</button>` : ''}<div class="small ta muted">${esc(i.name_ta)}</div>
        <div class="small">${i.online ? '<span class="ok">In the online shop</span>' : `<span class="muted">Not online yet (needs ${i.always ? 'a price' : 'price and stock'})</span>`}</div>
        <div class="small tp-mode">${modeNote(i, per)}</div></td>
      <td class="tp-pc">${multi ? `<select class="tp-which ${p.which !== undefined && String(p.which) !== String(i.board) ? 'changed' : ''}" data-k="which" aria-label="${esc(i.name)}: which price">
          <option value="main" ${which === 'main' || (which !== 'all' && !one) ? 'selected' : ''}>Price 1 · ₹${esc(shownFor(i.price, per) || '-')}</option>
          ${i.prices.map((x) => `<option value="${x.id}" ${one === x ? 'selected' : ''}>${esc(nameOf(i, x))} · ₹${esc(shownFor(x.price, per))}</option>`).join('')}
          <option value="all" ${which === 'all' ? 'selected' : ''}>${i.prices.length === 1 ? 'Both prices' : `All ${i.prices.length + 1} prices`}</option></select>` : ''}
        ${shown.map(box).join('')}
        <div class="tp-per"><select class="${perChanged ? 'changed' : ''}" data-k="per" aria-label="${esc(i.name)}: price for">
          ${PER_CHOICES.map(([v, l]) => `<option value="${v}" ${v === choice ? 'selected' : ''}>${l}</option>`).join('')}</select>
          ${per.custom ? `<input class="tp-n ${perChanged ? 'changed' : ''}" data-k="pern" inputmode="numeric" value="${per.n}" aria-label="${per.mode === 'kg' ? 'Weight in grams' : 'Number of pieces'}"><span class="small muted">${per.mode === 'kg' ? 'g' : 'pieces'}</span>` : ''}</div></td>
      <td><input class="tpi ${p.offer !== undefined ? 'changed' : ''}" data-k="offer" inputmode="decimal" value="${esc(p.offer !== undefined ? p.offer : shownFor(i.offer, per))}" placeholder="none" aria-label="${esc(i.name)}: today's offer ₹">
        ${multi ? '<div class="small muted">on Price 1</div>' : ''}</td>
      <td><input class="tpi ${p.stock !== undefined ? 'changed' : ''}" data-k="stock" inputmode="${per.mode === 'kg' ? 'decimal' : 'numeric'}" value="${esc(p.stock ?? '')}" placeholder="${esc(i.on_hand)}" aria-label="${esc(i.name)}: stock on the shelf">
        <div class="small muted">now ${esc(i.on_hand)}${i.unit === 'kg' ? ' kg' : ''}</div></td></tr>`;
  };
  // a row again after a choice (which price, price for): what is typed stays, the rest is shown for the new choice
  const redraw = (tr, focus) => {
    const it = list.find((x) => x.id === Number(tr.dataset.id));
    tr.insertAdjacentHTML('afterend', row(it));
    const nt = tr.nextElementSibling;
    tr.remove();
    wire(nt);
    const f = focus && $(focus, nt);
    if (f) { f.focus(); if (f.select) f.select(); }
  };
  // the boxes not typed in: shown again for the weight / pieces typed in the "other" box (no redraw: the cursor stays)
  const reshow = (tr, it, e) => {
    const per = perOf(e, it);
    $$('.tpi[data-k=price], .tpi[data-k=xp], .tpi[data-k=offer]', tr).forEach((inp) => {
      const k = inp.dataset.k;
      const typed = k === 'xp' ? (e.xp || {})[inp.dataset.pid] : e[k];
      if (typed !== undefined) return;
      inp.value = shownFor(k === 'price' ? it.price : k === 'offer' ? it.offer : (it.prices.find((x) => x.id === Number(inp.dataset.pid)) || {}).price, per);
    });
    const w = $('[data-k=which]', tr);
    if (w) [...w.options].forEach((o) => { if (o.value !== 'all') { const x = it.prices.find((y) => String(y.id) === o.value); o.textContent = `${nameOf(it, x)} · ₹${shownFor(x ? x.price : it.price, per) || '-'}`; } });
    $$('[data-k=per], [data-k=pern]', tr).forEach((s) => s.classList.add('changed'));
  };
  const wire = (tr) => {
    const id = Number(tr.dataset.id);
    const it = list.find((x) => x.id === id);
    const entry = () => { if (!pending.has(id)) pending.set(id, { name: it.name, item: it }); saved.delete(id); tr.classList.remove('saved'); return pending.get(id); };
    $$('.tpi', tr).forEach((inp) => inp.addEventListener('input', () => {
      const e = entry();
      if (inp.dataset.k === 'xp') (e.xp = e.xp || {})[inp.dataset.pid] = inp.value; else e[inp.dataset.k] = inp.value;
      inp.classList.add('changed'); count();
    }));
    const which = $('[data-k=which]', tr);
    if (which) which.addEventListener('change', () => {
      const e = entry();
      e.which = which.value === 'main' || which.value === 'all' ? which.value : Number(which.value);
      count(); redraw(tr, '[data-k=which]');
    });
    const per = $('[data-k=per]', tr);
    per.addEventListener('change', () => {
      const e = entry();
      const old = perOf(e, it);
      const [mode, v] = per.value.split(':');
      const keep = old.mode === mode ? old.n : Number(mode === 'kg' ? it.per_g : it.per_pcs) || (mode === 'kg' ? 1000 : 1);
      e.per = v === 'x' ? { mode, n: keep, custom: true } : { mode, n: Number(v), custom: false };
      count(); redraw(tr, v === 'x' ? '[data-k=pern]' : '[data-k=per]');
    });
    const n = $('[data-k=pern]', tr);
    if (n) {
      const valid = (mode, v) => Number.isInteger(v) && (mode === 'kg' ? v >= 10 && v <= 50000 : v >= 1 && v <= 100);
      n.addEventListener('input', () => {
        const e = entry();
        const cur = perOf(e, it);
        const v = Number(n.value);
        if (!valid(cur.mode, v)) return;
        e.per = { mode: cur.mode, n: v, custom: true };
        count(); reshow(tr, it, e);
      });
      n.addEventListener('change', () => {
        const cur = perOf(pending.get(id) || {}, it);
        if (valid(cur.mode, Number(n.value))) return;
        toast(cur.mode === 'kg' ? 'Type the weight in grams: 10 to 50000 (1 kg = 1000 g).' : 'Type the number of pieces: 1 to 100.', true);
        n.value = cur.n;
      });
    }
    const del = $('[data-del]', tr);
    if (del) del.addEventListener('click', () => {
      if (!confirm(`Delete ${it.name}?\n\nIt is taken off sale: the counters, the online shop and these lists. Old bills keep it.\nTo sell it again: Products & stock, choose "Not selling / removed", open it, tick "Selling".`)) return;
      submitting(del, async () => {
        await api(`/owner/prices/${it.id}/remove`, { method: 'POST', body: {} });
        pending.delete(it.id); count(); cache.clear(); await load();
        toast(`${it.name} deleted (taken off sale).`);
      });
    });
  };
  const draw = (items) => {
    if (!$('#ptable')) return;
    list = items;
    $('#ptable').innerHTML = `<table class="tp"><tr><th>Product</th><th>Price ₹</th><th>Today's offer ₹</th><th>Stock on the shelf</th></tr>
      ${items.map(row).join('') || '<tr><td colspan="4" class="muted">Nothing found.</td></tr>'}</table>`;
    $$('tr[data-id]', $('#ptable')).forEach(wire);
  };
  // Enter goes to the next box (rows drawn again keep their place)
  $('#ptable').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input')) return;
    e.preventDefault();
    const inputs = $$('#ptable input');
    (inputs[inputs.indexOf(e.target) + 1] || $('#psave')).focus();
  });
  const load = async () => {
    const key = `${state.cat}|${state.q}`;
    if (!cache.has(key)) {
      $('#pmsg').textContent = 'Loading…';
      try {
        const r = await api(`/owner/prices?cat=${encodeURIComponent(state.cat)}&q=${encodeURIComponent(state.q)}`);
        cache.set(key, r.items);
        if (!$('#pcat')) return;
        if (!catsShown) { catsShown = true; $('#pcat').insertAdjacentHTML('beforeend', r.cats.map((c) => `<option>${esc(c)}</option>`).join('')); }
      } finally { if ($('#pmsg')) $('#pmsg').textContent = ''; }
    }
    draw(cache.get(key));
  };
  $('#pcat').addEventListener('change', (e) => { state.cat = e.target.value; state.q = ''; $('#pfind').value = ''; load(); });
  $('#pfind').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); state.q = e.target.value.trim(); load(); } });
  if ($('#padd2')) $('#padd2').addEventListener('click', () => productDialog(null, () => { cache.clear(); load(); }));
  $('#psave').addEventListener('click', () => submitting($('#psave'), async () => {
    if (!pending.size) throw new Error('Nothing was changed.');
    const changes = [];
    for (const [id, p] of pending) {
      const it = p.item;
      const per = perOf(p, it);
      const ch = { id };
      if (per.mode !== (it.unit === 'kg' ? 'kg' : 'pcs')) ch.unit = per.mode;
      if (per.n !== (per.mode === 'kg' ? it.per_g : it.per_pcs)) ch.per = per.n;
      if (p.which !== undefined && String(p.which) !== String(it.board)) ch.board = p.which;
      // typed for the weight / pieces chosen; saved per kg / per piece
      const unitPrice = (v, what) => {
        const x = Money.paise(v);
        if (x === null) throw new Error(`Check the ${what} of ${p.name}.`);
        return Money.rs(PerPrice.toUnit(x, per));
      };
      if (p.price !== undefined && String(p.price).trim() !== '') ch.price = unitPrice(p.price, it.prices.length ? 'Price 1' : 'price');
      if (p.offer !== undefined) ch.offer = String(p.offer).trim() === '' ? '' : unitPrice(p.offer, 'offer');
      const xp = Object.entries(p.xp || {}).filter(([, v]) => String(v).trim() !== '');
      if (xp.length) ch.xp = xp.map(([pid, v]) => ({ pid: Number(pid), price: unitPrice(v, nameOf(it, it.prices.find((x) => x.id === Number(pid)))) }));
      if (p.stock !== undefined && String(p.stock).trim() !== '') {
        const q = Money.milli(p.stock);
        if (q === null) throw new Error(`Check the stock of ${p.name}.`);
        if (per.mode !== 'kg' && q % 1000) throw new Error(`${p.name}: type the stock as a count (1, 2, 3).`);
        ch.stock = Money.qty(q);
      }
      changes.push(ch);
    }
    const r = await api('/owner/prices', { method: 'POST', body: { changes } });
    for (const id of pending.keys()) saved.add(id);
    pending.clear(); cache.clear(); count();
    await load();
    toast(`Saved: ${r.changed} changes${r.stock ? `, ${r.stock} stock counts` : ''}. The counters, the online shop and the Price board have them.`);
  }));
  await load();
}

// ================================================================== Offers: a special price between two dates
async function pickProduct(input, onPick) {
  input.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = input.value.trim();
    if (!v) return;
    const { items } = await api(`/products?q=${encodeURIComponent(v)}`);
    const it = items.find((x) => x.codes.includes(v) || x.sku === v) || (items.length === 1 ? items[0] : null);
    if (it) { input.value = ''; onPick(it); return; }
    if (!items.length) { toast('Not found.', true); return; }
    const d = modal(`<h3>Choose the product</h3><div class="results">${items.slice(0, 20).map((x) => `<div data-id="${x.id}"><span>${esc(x.name)}</span><b>${inr(x.price || 0)}</b></div>`).join('')}</div>
      <div class="actions"><button data-close>Close</button></div>`);
    $$('[data-id]', d).forEach((row) => row.addEventListener('click', () => { d.close(); input.value = ''; onPick(items.find((x) => x.id === Number(row.dataset.id))); }));
  });
}

async function offersTab(body) {
  const [{ offers }, info] = await Promise.all([api('/offers'), api('/shop-categories').catch(() => ({ cats: [] }))]);
  const msg = sessionStorage.getItem('mpc_offer_msg') || `*${App.settings.name}*\nThis week's offers are on! Fresh fruits, vegetables and daily needs at the best price.` +
    `\nOrder online: ${App.shopUrl || ''}\nOr visit the shop${App.settings.phone ? ` · ${App.settings.phone}` : ''}`;
  body.innerHTML = `<div class="card share-card" style="margin-bottom:12px"><h2 style="margin-top:0">${ico('share')} Tell your customers</h2>
      <p class="small muted" style="margin-top:0">Send the offer to everyone: <b>Share on WhatsApp</b> opens WhatsApp, where you choose a broadcast list, a group or your status.
        To make a broadcast list, download the customers' numbers and add them in WhatsApp (New broadcast).</p>
      <textarea id="omsg" rows="5">${esc(msg)}</textarea>
      <div class="row" style="margin-top:8px"><a class="btn primary" id="oshare" target="_blank" rel="noopener">Share on WhatsApp</a><button id="ocopy">Copy message</button>
        ${can('reports') ? `<a class="btn" href="/api/customers/export">${ico('download')} Customers' numbers (Excel)</a>` : ''}</div></div>
    <div class="card" style="margin-bottom:12px"><h2 style="margin-top:0">Offer on a whole category (festival offer)</h2>
      <p class="small muted" style="margin-top:0">Every product in the category gets this discount on its selling price for these dates, at the counters and online.
        The selling price comes back by itself after the last day.</p>
      <div class="grid3"><div><label>Category</label><select id="bcat"><option value="">All products</option>
        ${(info.cats || []).map((c) => `<option value="${c.id}">${esc(c.name)} (${c.items})</option>`).join('')}</select></div>
        <div><label>Discount %</label><input id="bpct" inputmode="decimal" placeholder="e.g. 5"></div>
        <div><label>From – to</label><div class="row" style="flex-wrap:nowrap"><input id="bfrom" type="date"><input id="bto" type="date"></div></div></div>
      <div class="row" style="margin-top:10px"><button class="primary" id="bsave">Apply discount</button><button class="danger" id="bclear">Remove offers in this category</button></div></div>
    <div class="card" style="margin-bottom:12px"><h2 style="margin-top:0">New offer</h2>
      <div class="grid3"><div><label>Product (scan or type, Enter)</label><input id="ofind" placeholder="Barcode or name"></div>
        <div><label>Offer price ₹, or % off</label><div class="row" style="flex-wrap:nowrap"><input id="oprice" inputmode="decimal" placeholder="₹"><input id="opct" inputmode="decimal" placeholder="%" style="width:80px"></div></div>
        <div><label>From – to (empty = no limit)</label><div class="row" style="flex-wrap:nowrap"><input id="ofrom" type="date"><input id="oto" type="date"></div></div></div>
      <div id="opick" class="muted small" style="margin-top:8px">Choose a product.</div>
      <button class="primary" id="osave" style="margin-top:10px">Save offer</button></div>
    <div class="tablewrap"><table><tr><th>Product</th><th class="r">Normal</th><th class="r">Offer</th><th>From</th><th>To</th><th>Status</th><th></th></tr>
    ${offers.map((o) => `<tr><td>${esc(o.name)}</td><td class="r">${inr(o.price || 0)}</td><td class="r"><b>${inr(o.offer_price)}</b></td>
      <td>${esc(o.offer_from || 'now')}</td><td>${esc(o.offer_to || 'no end')}</td><td><span class="state ${o.state}">${o.state}</span></td>
      <td class="r"><button class="danger" data-off="${o.id}">Stop</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">No offers.</td></tr>'}</table></div>`;
  $('#bsave').addEventListener('click', () => submitting($('#bsave'), async () => {
    const cat = $('#bcat');
    const label = cat.value ? cat.options[cat.selectedIndex].text : 'ALL products';
    if (!confirm(`Give ${$('#bpct').value || '?'}% off on ${label}?`)) return;
    const r = await api('/offers/bulk', { method: 'POST', body: { category_id: cat.value, percent: $('#bpct').value, offer_from: $('#bfrom').value, offer_to: $('#bto').value } });
    toast(`Offer set on ${r.count} products. Now tell your customers.`);
    const when = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');
    sessionStorage.setItem('mpc_offer_msg', `*${App.settings.name}*\n${$('#bpct').value}% OFF on ${cat.value ? label : 'everything in the shop'}` +
      `${$('#bfrom').value ? ` from ${when($('#bfrom').value)}` : ''}${$('#bto').value ? ` till ${when($('#bto').value)}` : ''}!` +
      `\nOrder online: ${App.shopUrl || ''}\nOr visit the shop${App.settings.phone ? ` · ${App.settings.phone}` : ''}`);
    route();
  }));
  $('#bclear').addEventListener('click', () => submitting($('#bclear'), async () => {
    const cat = $('#bcat');
    if (!confirm(`Remove all offers on ${cat.value ? cat.options[cat.selectedIndex].text : 'ALL products'}?`)) return;
    const r = await api('/offers/clear', { method: 'POST', body: { category_id: cat.value } });
    toast(`Offers removed from ${r.count} products.`);
    route();
  }));
  const shareLink = () => {
    const t = encodeURIComponent($('#omsg').value);
    $('#oshare').href = /Android|iPhone|iPad/i.test(navigator.userAgent) ? `https://wa.me/?text=${t}`
      : App.settings.whatsapp_open === 'web' ? `https://web.whatsapp.com/send?text=${t}` : `whatsapp://send?text=${t}`;
  };
  $('#omsg').addEventListener('input', () => { sessionStorage.setItem('mpc_offer_msg', $('#omsg').value); shareLink(); });
  shareLink();
  $('#ocopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#omsg').value); toast('Copied. Paste it in WhatsApp.'); } catch (_) { toast('Select the text and copy it.', true); } });
  let item = null;
  pickProduct($('#ofind'), (it) => { item = it; $('#opick').innerHTML = `<b>${esc(it.name)}</b> · normal price ${inr(it.price || 0)}`; $('#oprice').focus(); });
  $('#osave').addEventListener('click', () => submitting($('#osave'), async () => {
    if (!item) throw new Error('Choose the product first.');
    await api('/offers', { method: 'POST', body: { item_id: item.id, offer_price: $('#oprice').value, percent: $('#opct').value, offer_from: $('#ofrom').value, offer_to: $('#oto').value } });
    toast('Offer saved. Counters and the online shop use it on those dates.');
    route();
  }));
  $$('[data-off]').forEach((b) => b.addEventListener('click', () => submitting(b, async () => {
    await api('/offers', { method: 'POST', body: { item_id: Number(b.dataset.off), offer_price: '' } }); route();
  })));
}

// ================================================================== Expenses
async function expensesTab(body) {
  const period = hashParam('period') || 'month';
  const x = await api(`/expenses?period=${period}`);
  body.innerHTML = `<div class="grid2"><form class="card" id="exf"><h2 style="margin-top:0">Add expense</h2>
      <div class="grid2"><div><label>Category</label><select name="category">${x.categories.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
        <div><label>Amount ₹</label><input name="amount" inputmode="decimal" required></div></div>
      <div class="grid2"><div><label>Paid by</label><select name="method"><option value="cash">Cash${myCounter() ? ` from ${esc(myCounter())} drawer` : ''}</option>
        <option value="upi">UPI</option><option value="bank">Bank / cheque</option></select></div><div><label>Date</label><input name="date" type="date" value="${today()}"></div></div>
      <label>Note</label><input name="note" placeholder="e.g. EB bill, helper salary">
      <button class="primary" style="margin-top:10px">Save</button></form>
    <div class="card"><h2 style="margin-top:0">Total ${inr(x.total)}</h2><p class="small muted">${esc(x.from)} to ${esc(x.to)}</p>
      ${x.by_category.map((c) => `<div class="row" style="justify-content:space-between"><span>${esc(c.category)}</span><b>${inr(c.total)}</b></div>`).join('') || '<p class="muted">No expenses.</p>'}</div></div>
    ${periodChips(period, 'owner?tab=expenses')}
    <div class="tablewrap"><table><tr><th>Date</th><th>Category</th><th>Note</th><th>Paid by</th><th>By</th><th class="r">Amount</th><th></th></tr>
    ${x.rows.map((e) => `<tr><td>${esc(e.business_date)}</td><td>${esc(e.category)}</td><td>${esc(e.note)}</td><td>${esc(e.method)}${e.shift_id ? ' (drawer)' : ''}</td>
      <td>${esc(e.who)}</td><td class="r">${inr(e.amount)}</td><td class="r">${can('reports') ? `<button class="icon-btn danger" data-del="${e.id}" title="Delete">${ico('x')}</button>` : ''}</td></tr>`).join('')
      || '<tr><td colspan="7" class="muted">None.</td></tr>'}</table></div>`;
  $('#exf').addEventListener('submit', (e) => { e.preventDefault(); submitting($('button.primary', e.target), async () => {
    const r = await api('/expenses', { method: 'POST', body: { ...formData(e.target), counter: myCounter() } });
    toast(r.from_drawer ? 'Saved. Taken from the drawer in cash closing.' : 'Saved.');
    route();
  }); });
  $$('[data-del]').forEach((b) => b.addEventListener('click', () => submitting(b, async () => {
    if (!confirm('Delete this expense?')) return;
    await api(`/expenses/${b.dataset.del}/delete`, { method: 'POST', body: {} }); route();
  })));
}

// ================================================================== Barcode labels (EAN-13 / EAN-8) for shop-packed goods, on the bill printer
const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const EAN_R = EAN_L.map((p) => p.replace(/./g, (c) => (c === '0' ? '1' : '0')));
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
function eanBits(code) {
  if (/^\d{12}$/.test(code)) code = `0${code}`;                    // UPC-A as EAN-13
  if (/^\d{13}$/.test(code)) {
    const par = EAN_PARITY[Number(code[0])];
    let b = '101';
    for (let i = 1; i <= 6; i++) b += (par[i - 1] === 'L' ? EAN_L : EAN_G)[Number(code[i])];
    b += '01010';
    for (let i = 7; i <= 12; i++) b += EAN_R[Number(code[i])];
    return `${b}101`;
  }
  if (/^\d{8}$/.test(code)) {
    let b = '101';
    for (let i = 0; i < 4; i++) b += EAN_L[Number(code[i])];
    b += '01010';
    for (let i = 4; i < 8; i++) b += EAN_R[Number(code[i])];
    return `${b}101`;
  }
  return null;
}
// Code 128 (B) for any other barcode (short shop codes like "7", letters): the counter scanners read it too.
const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132',
  '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112',
  '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331',
  '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311',
  '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112',
  '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211',
  '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412',
  '211214', '211232'];
function code128Bits(text) {
  if (!/^[\x20-\x7e]{1,40}$/.test(text)) return null;
  const vals = [104, ...[...text].map((ch) => ch.charCodeAt(0) - 32)];
  const check = vals.reduce((t, v, i) => t + v * (i || 1), 0) % 103;
  let bits = '';
  for (const w of [...vals, check].map((v) => C128[v]).concat('2331112')) {
    [...w].forEach((n, i) => { bits += (i % 2 ? '0' : '1').repeat(Number(n)); });
  }
  return bits;
}
function barcodeSvg(code) {
  const bits = eanBits(code) || code128Bits(String(code || ''));
  if (!bits) return '';
  const rects = [];
  for (let i = 0; i < bits.length; i++) if (bits[i] === '1') rects.push(`<rect x="${i + 10}" y="0" width="1" height="50"/>`);
  return `<svg viewBox="0 0 ${bits.length + 20} 50" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg"><g fill="#000">${rects.join('')}</g></svg>`;
}

// ================================================================== Barcode labels (stickers)
// Scan or type a product: it comes with its name, price and barcode. Everything on the sticker can be changed before
// printing: the name, the weight or count in the pack (250 g, 1 kg, 6 pcs), the price for that pack, the packed date,
// the expiry date, the barcode and the number of copies. Printed in the shop's colour design (75 × 50 mm) or small
// (50 × 25 mm). A weighed product packed in a fixed weight gets its own pack barcode, so the counter bills that weight.
// What to print on: the shop's sticker rolls already carry the logo, address and FSSAI (printed by a press), so on them
// only the product details are printed into the blank space: "old" = the current roll (red MADHURAM PAZHAMUDHIR SOLAI),
// "new" = the new roll made from the template (Download the template for the printing shop). "Full" prints everything.
const LABEL_SIZES = [['old', 'Old sticker roll: print only the details'], ['new', 'New sticker roll: print only the details'],
  ['75x50', 'Full design 75 × 50 mm (prints everything)'], ['100x50', 'Full design 100 × 50 mm'], ['50x25', 'Small 50 × 25 mm']];
const labelPage = (size) => (size === 'old' || size === 'new' ? [75, 50] : size.split('x').map(Number));
const dmy = (v) => (v ? `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)}` : '');
function labelWeight(q) {                      // "250 g", "1.5 kg", "6 pcs" for the sticker
  if (q.unit === 'kg') {
    const g = Number(q.grams) || 0;
    if (!g) return '';
    return g >= 1000 && g % 100 === 0 ? `${g / 1000} kg` : `${g} g`;
  }
  return Number(q.pieces) > 1 ? `${Number(q.pieces)} pcs` : '';
}
function labelPrice(q) {
  const v = Number(q.price || 0);
  const per = q.unit === 'kg' && !(Number(q.grams) > 0) ? '/kg' : '';
  return `₹${v.toFixed(2)}${per}`;
}
// ---- straight to a Zebra sticker printer (ZPL), through Zebra's free "Browser Print" app on this computer: no print window,
// the exact sticker size, nothing but the sticker's details (no page header, no web address)
const zplText = (v) => String(v || '').replace(/[\^~\\]/g, ' ').replace(/₹/g, 'Rs.').replace(/[^\x20-\x7e]/g, '').trim();
function labelZpl(q, size, { off = { x: 0, y: 0 }, rot = 180, W = 0, H = 0 } = {}) {
  const [w, h] = labelPage(size);
  const SW = W || w; const SH = H || h;                                  // the sticker on the roll, mm
  // the old roll is laid out by its own printed parts, so its places follow the sticker's real size (no shrinking)
  const k = size === 'old' ? 1 : Math.min(1, SW / w, SH / h);
  const d = (mm) => Math.max(0, Math.round(mm * 8 * k));                 // 203 dpi = 8 dots per mm
  const ox = Number(off.x) || 0; const oy = Number(off.y) || 0;
  const wt = labelWeight(q);
  const price = zplText(labelPrice(q));
  // where each detail goes, in mm on the sticker: the old roll's blank space, else a plain layout over the whole sticker
  // old roll (apple top left, red MADHURAM PAZHAMUDHIR SOLAI across the top, address and FSSAI along the bottom): the blank band
  // between them holds the name and price on one line, then the dates on the left and the barcode on the right
  const L = size === 'old'
    ? { nx: SW * 0.2, ny: SH * 0.31, nw: SW * 0.46, nh: SH * 0.065, px: SW * 0.2, pw: SW * 0.74, py: SH * 0.3, ph: SH * 0.095,
      dx: SW * 0.05, dy: SH * 0.56, dh: SH * 0.058, bx: SW * 0.46, by: SH * 0.47, bw: SW * 0.5, bh: SH * 0.21 }
    : { nx: 3, ny: 3, nw: w * 0.62, nh: Math.min(4.2, h / 6), px: 3, pw: w - 6, py: 3, ph: Math.min(5, h / 5), bx: 3, by: h * 0.42, bw: w * 0.55, bh: h * 0.3, dx: w * 0.62, dy: h * 0.48, dh: Math.min(2.7, h / 9) };
  const code = String(q.code || '').replace(/\D/g, '') === String(q.code || '') && String(q.code || '').length === 13 && eanBits(q.code) ? 'ean' : 'c128';
  const modules = code === 'ean' ? 95 : 11 * (Math.ceil(String(q.code || '').length / (/^\d+$/.test(q.code || '') ? 2 : 1)) + 3) + 13;
  const bar = Math.max(1, Math.min(3, Math.floor(d(L.bw) / modules)));
  const f = (mm) => Math.max(14, d(mm));                                 // font height in dots
  const lines = [
    '^XA', '^CI0', `^PW${Math.round(SW * 8)}`, `^LL${Math.round(SH * 8)}`, `^PO${rot === 180 ? 'I' : 'N'}`, `^LH${d(ox)},${d(oy)}`,
    `^FO${d(L.nx)},${d(L.ny)}^A0N,${f(L.nh)},${f(L.nh)}^FB${d(L.nw)},2,0,L^FD${zplText(q.name)}^FS`,
    wt ? `^FO${d(L.nx)},${d(L.ny) + 2 * f(L.nh) + 3}^A0N,${f(L.dh)},${f(L.dh)}^FDNet wt ${zplText(wt)}^FS` : '',
    `^FO${d(L.px)},${d(L.py)}^A0N,${f(L.ph)},${f(L.ph)}^FB${d(L.pw)},1,0,R^FD${price}^FS`,
    `^FO${d(L.bx)},${d(L.by)}^BY${bar}`,
    code === 'ean' ? `^BEN,${d(L.bh - 2.5)},Y,N^FD${q.code.slice(0, 12)}^FS` : `^BCN,${d(L.bh - 2.5)},Y,N,N^FD${zplText(q.code)}^FS`,
    `^FO${d(L.dx)},${d(L.dy)}^A0N,${f(L.dh)},${f(L.dh)}^FDPKD: ${dmy(q.pkd) || '__________'}^FS`,
    `^FO${d(L.dx)},${d(L.dy) + f(L.dh) + d(2.2)}^A0N,${f(L.dh)},${f(L.dh)}^FDEXP: ${dmy(q.exp) || '__________'}^FS`,
    `^PQ${Math.max(1, Math.min(500, Number(q.n) || 1))}`, '^XZ'];
  return lines.filter(Boolean).join('\n');
}
// Zebra Browser Print listens on this computer only (http 9100, https 9101)
const ZBP = ['http://127.0.0.1:9100', 'http://localhost:9100', 'https://localhost:9101'];
async function zebraSend(zpl) {
  let lastErr = null;
  for (const base of ZBP) {
    try {
      const r = await fetch(`${base}/default?type=printer`, { cache: 'no-store' });
      const txt = await r.text();
      if (!r.ok || !txt.trim()) throw new Error('No printer chosen in Zebra Browser Print.');
      const device = JSON.parse(txt);
      const w = await fetch(`${base}/write`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ device, data: zpl }) });
      if (!w.ok) throw new Error(`The printer did not take the stickers (${w.status}).`);
      return device.name || 'Zebra';
    } catch (e) { lastErr = e; }
  }
  throw new Error(lastErr && /printer chosen|did not take/.test(lastErr.message) ? lastErr.message
    : 'Zebra Browser Print is not running on this computer. Install it once (see the steps under the button), start it, then try again.');
}
function labelHtml(q, size, off = { x: 0, y: 0 }) {
  const s = App.settings;
  const wt = labelWeight(q);
  const shift = `transform:translate(${Number(off.x) || 0}mm, ${Number(off.y) || 0}mm)`;
  if (size === 'old') {          // the current roll: the details go in the blank space right of the apple, above the address
    return `<div class="olabel"><div class="ol-in" style="${shift}">
      <div class="ol-name">${esc(q.name)}${wt ? `<small>Net wt ${esc(wt)}</small>` : ''}</div><div class="ol-price">${esc(labelPrice(q))}</div>
      <div class="ol-code">${barcodeSvg(q.code)}<div>${esc(q.code)}</div></div>
      <div class="ol-dates"><div>PKD: <b>${esc(dmy(q.pkd)) || '__________'}</b></div><div>EXP: <b>${esc(dmy(q.exp)) || '__________'}</b></div></div></div></div>`;
  }
  if (size === '50x25') {
    return `<div class="blabel"><div class="bl-n">${esc(q.name)}${wt ? ` · ${esc(wt)}` : ''}</div>
      <div class="bl-p"><span>${q.exp ? `EXP ${esc(dmy(q.exp))}` : q.pkd ? `PKD ${esc(dmy(q.pkd))}` : esc(s.name).slice(0, 22)}</span><b>${esc(labelPrice(q))}</b></div>
      ${barcodeSvg(q.code)}<div class="bl-c">${esc(q.code)}</div></div>`;
  }
  const addr = String(s.address || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join(', ').replace(/,(?=\S)/g, ', ');   // the full address
  const mode = size === 'new' ? 'dataonly' : size === 'template' ? 'tplonly' : '';
  return `<div class="slabel s${size === 'new' || size === 'template' ? '75x50' : size} ${mode}"><div class="sl-wrap" style="${size === 'new' ? shift : ''}">
    <div class="sl-top tp"><img class="sl-apple" src="/img/shop-logo.webp" alt=""><img class="sl-logo" src="/img/logo-full.webp" alt="${esc(s.name)}">
      <span class="sl-veg" title="Vegetarian"><i></i></span></div>
    <div class="sl-mid"><div class="sl-name dt">${esc(q.name)}${wt ? `<small>Net wt ${esc(wt)}</small>` : ''}</div><div class="sl-price dt">${esc(labelPrice(q))}</div></div>
    <div class="sl-bc"><div class="sl-code dt">${barcodeSvg(q.code)}<div class="sl-num">${esc(q.code)}</div></div>
      <div class="sl-dates"><div><b class="tp">PKD Date:</b> <span><em class="dt">${esc(dmy(q.pkd)) || '&nbsp;'}</em></span></div><div><b class="tp">Expiry Date:</b> <span><em class="dt">${esc(dmy(q.exp)) || '&nbsp;'}</em></span></div></div></div>
    <div class="sl-foot tp"><div>${esc(addr)}</div><div>${[s.phone ? `Ph: ${esc(s.phone)}` : '', s.fssai ? `FSSAI: ${esc(s.fssai)}` : ''].filter(Boolean).join(' <i>|</i> ')}</div></div></div></div>`;
}

async function labelsTab(body) {
  const queue = JSON.parse(sessionStorage.getItem('mpc_labels') || '[]');
  const save = () => sessionStorage.setItem('mpc_labels', JSON.stringify(queue));
  let size = localStorage.getItem('mpc_label_size') || 'old';
  if (!LABEL_SIZES.some(([v]) => v === size)) size = 'old';
  const off = JSON.parse(localStorage.getItem('mpc_label_off') || '{"x":0,"y":0}');
  // this PC's sticker printer: which way round the sticker comes out, and the sticker size on its roll (empty = the design's size)
  let rot = Number(localStorage.getItem('mpc_label_rot') ?? '180');
  if (![0, 90, 180, 270].includes(rot)) rot = 180;
  const paper = JSON.parse(localStorage.getItem('mpc_label_paper') || '{"w":"","h":""}');
  const draw = () => {
    body.innerHTML = `<div class="card" style="margin-bottom:12px"><div class="grid2"><div><label>Product (scan or type, Enter)</label><input id="lfind" placeholder="Barcode or name"></div>
      <div><label>Print on</label><div class="row"><select id="lsize" style="max-width:330px">${LABEL_SIZES.map(([v, l]) => `<option value="${v}" ${v === size ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="primary" id="lzebra">${ico('printer')} Print straight to the Zebra</button>
        <button id="lprint">${ico('printer')} Print (print window)</button><button id="lclear">Clear list</button></div></div></div>
      <p class="small muted" style="margin:8px 0 0">Every box can be changed before printing. For a weighed product type the weight in the pack (250 g):
      the price for that pack is worked out from today's price per kg (you can change it). The sticker printer prints in colour; choose its paper size
      in the print window. Products without a barcode get a shop barcode that scans at the counter.</p></div>
      <div class="tablewrap"><table class="lbt"><tr><th>Product name</th><th>Weight / count</th><th class="r">Price ₹</th><th>Packed date</th><th>Expiry date</th><th>Barcode</th><th>Copies</th><th></th></tr>
      ${queue.map((q, i) => `<tr data-i="${i}"><td><input data-k="name" value="${esc(q.name)}"></td>
        <td>${q.unit === 'kg' ? `<div class="row" style="flex-wrap:nowrap;gap:4px"><input data-k="grams" inputmode="numeric" value="${esc(q.grams || '')}" placeholder="per kg" style="width:80px"><span class="muted">g</span></div>`
    : `<div class="row" style="flex-wrap:nowrap;gap:4px"><input data-k="pieces" inputmode="numeric" value="${esc(q.pieces || '1')}" style="width:60px"><span class="muted">pcs</span></div>`}</td>
        <td><input data-k="price" inputmode="decimal" value="${esc(Number(q.price || 0).toFixed(2))}" style="width:90px;text-align:right"></td>
        <td><input data-k="pkd" type="date" value="${esc(q.pkd || '')}"></td><td><input data-k="exp" type="date" value="${esc(q.exp || '')}"></td>
        <td><input data-k="code" value="${esc(q.code || '')}" style="width:150px"></td>
        <td><input data-k="n" value="${q.n}" inputmode="numeric" style="width:60px"></td>
        <td class="r"><button class="icon-btn danger" data-x="${i}" aria-label="Remove">${ico('x')}</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">No products added.</td></tr>'}</table></div>
      ${size === 'old' || size === 'new' ? `<div class="row" style="margin-top:10px;gap:10px;align-items:end">
        <div><label>Move the print right (mm)</label><input id="offx" inputmode="decimal" value="${off.x}" style="width:90px"></div>
        <div><label>Move the print down (mm)</label><input id="offy" inputmode="decimal" value="${off.y}" style="width:90px"></div>
        <p class="small muted" style="margin:0;flex:1">If the details do not sit in the blank space of the roll, print one sticker and move them here (minus moves left / up).</p></div>` : ''}
      <div class="row" style="margin-top:10px;gap:10px;align-items:end">
        <div><label>Turn the print</label><select id="lrot" style="width:190px">${[[0, 'Not turned'], [180, 'Upside down (180°)'], [90, 'Quarter turn right (90°)'], [270, 'Quarter turn left (270°)']]
    .map(([v, l]) => `<option value="${v}" ${v === rot ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label>Sticker width on the roll (mm)</label><input id="lpw" inputmode="decimal" value="${esc(paper.w)}" placeholder="${labelPage(size)[0]}" style="width:110px"></div>
        <div><label>Sticker height (mm)</label><input id="lph" inputmode="decimal" value="${esc(paper.h)}" placeholder="${labelPage(size)[1]}" style="width:110px"></div>
        <p class="small muted" style="margin:0;flex:1">If the sticker comes out the wrong way round, change "Turn the print". If your roll's stickers are
          smaller, type their size: the print is made smaller to fit. Saved on this computer.</p></div>
      <details class="small muted" style="margin-top:10px"><summary><b>Print straight to the Zebra: set up once on this computer</b></summary>
        <ol style="margin:6px 0 0;padding-left:18px">
          <li>On zebra.com search "Browser Print", download <b>Zebra Browser Print for Windows</b> and install it.</li>
          <li>Start it (the Zebra icon near the clock). Right-click the icon, <b>Settings</b>, Default Devices: choose <b>ZD220</b>.</li>
          <li>Press <b>Print straight to the Zebra</b> here. The first time, Browser Print asks if this website may print: click <b>Yes</b>.</li>
        </ol>
        It prints only the sticker's details at the sticker size typed above (or the design's size), turned as chosen; no print window, no web address.
        "Turn the print" works with Not turned and Upside down here.</details>
      <div class="row" style="margin-top:10px"><button id="ltpl">${ico('download')} New sticker design for the printing shop</button></div>
      ${queue.length ? `<h3>Preview</h3><div class="lprev ${size === 'old' ? 'lprev-old' : size === 'new' ? 'lprev-new' : ''}">${labelHtml(queue[0], size, off)}</div>
        ${size === 'old' || size === 'new' ? '<p class="small muted">The grey parts are already on the roll; only the black details are printed.</p>' : ''}` : ''}`;
    pickProduct($('#lfind'), (it) => submitting(null, async () => {
      const own = it.codes.filter((c) => !/^28\d{11}$/.test(c));            // not a pack barcode made for an earlier sticker
      const found = own.find((c) => eanBits(c)) || own[0] || (await api(`/products/${it.id}/barcode/internal`, { method: 'POST', body: {} })).code;
      queue.push({ id: it.id, name: it.name, base: Number(it.price || 0), price: Number(it.price || 0), mrp: it.mrp, unit: it.unit, grams: '', pieces: 1,
        pkd: today(), exp: '', code: found, code0: found, n: 1 });
      save(); draw(); $('#lfind').focus();
    }));
    $$('tr[data-i] input').forEach((inp) => inp.addEventListener('change', () => {
      const q = queue[Number(inp.closest('tr').dataset.i)];
      const k = inp.dataset.k;
      const v = inp.value.trim();
      if (k === 'n') q.n = Math.max(1, Math.min(500, Number(v) || 1));
      else if (k === 'price') { q.price = Number(v) || 0; q.priceSet = true; }
      else if (k === 'grams') { q.grams = v.replace(/[^\d]/g, ''); if (!q.priceSet) q.price = Math.round(q.base * (Number(q.grams) || 1000) / 10) / 100; }
      else if (k === 'pieces') { q.pieces = Math.max(1, Number(v) || 1); if (!q.priceSet) q.price = Math.round(q.base * q.pieces * 100) / 100; }
      else q[k] = v;
      save(); draw();
    }));
    $('#lsize').addEventListener('change', (e) => { size = e.target.value; localStorage.setItem('mpc_label_size', size); draw(); });
    $('#lrot').addEventListener('change', (e) => { rot = Number(e.target.value); localStorage.setItem('mpc_label_rot', String(rot)); });
    for (const [id, k] of [['#lpw', 'w'], ['#lph', 'h']]) {
      $(id).addEventListener('change', (e) => { const v = Number(e.target.value); paper[k] = v >= 15 && v <= 200 ? String(v) : ''; localStorage.setItem('mpc_label_paper', JSON.stringify(paper)); draw(); });
    }
    for (const k of ['x', 'y']) {
      if ($(`#off${k}`)) $(`#off${k}`).addEventListener('change', (e) => { off[k] = Math.max(-20, Math.min(20, Number(e.target.value) || 0)); localStorage.setItem('mpc_label_off', JSON.stringify(off)); draw(); });
    }
    $('#ltpl').addEventListener('click', () => {      // the new roll's design (no product details), 75 × 50 mm, for the press
      const w = window.open('', '_blank');
      if (!w) { toast('Allow pop-ups for this site to open the design.', true); return; }
      const css = [...document.styleSheets].map((ss) => { try { return [...ss.cssRules].map((r) => r.cssText).join('\n'); } catch (_) { return ''; } }).join('\n');
      w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Madhuram sticker design 75x50 mm</title><base href="${location.origin}/">
        <style>${css}\n@page { size: 75mm 50mm; margin: 0; } body { margin: 0; background: #fff; } .note { font: 14px Arial; padding: 12px; } @media print { .note { display: none; } }</style></head>
        <body><div class="note">Sticker design 75 × 50 mm for the printing shop. Print to PDF (Save as PDF, no margins) and send the PDF.
        The blank spaces are for the product name, price, barcode and dates printed by the shop's sticker printer.</div>
        ${labelHtml({ name: '', price: 0, code: '', unit: 'pcs' }, 'template')}</body></html>`);
      w.document.close();
      setTimeout(() => w.print(), 800);
    });
    $$('[data-x]').forEach((b) => b.addEventListener('click', () => { queue.splice(Number(b.dataset.x), 1); save(); draw(); }));
    $('#lclear').addEventListener('click', () => { queue.length = 0; save(); draw(); });
    const prepare = async () => {
      for (const q of queue) {
        // today's price when nothing was typed; the sticker's barcode linked to the product (a pack barcode for a fixed weight)
        try { const { item } = await api(`/products/${q.id}`); q.base = Number(item.price || 0); q.unit = item.unit;
          if (!q.priceSet) q.price = q.unit === 'kg' ? Math.round(q.base * (Number(q.grams) || 1000) / 10) / 100 : Math.round(q.base * (Number(q.pieces) || 1) * 100) / 100; } catch (_) { /* as typed */ }
        const pack = q.unit === 'kg' && Number(q.grams) > 0 && Number(q.grams) !== 1000;
        if (q.code !== q.code0 || pack) {
          const r = await api(`/products/${q.id}/label-barcode`, { method: 'POST', body: { code: q.code !== q.code0 ? q.code : '', grams: pack ? Number(q.grams) : 0 } });
          q.code = r.code; q.code0 = pack ? q.code0 : r.code;
        }
      }
      save();
    };
    $('#lzebra').addEventListener('click', () => submitting($('#lzebra'), async () => {
      if (!queue.length) { toast('Add products first.', true); return; }
      if (rot === 90 || rot === 270) { toast('For the Zebra choose "Not turned" or "Upside down" in Turn the print.', true); return; }
      await prepare();
      const zpl = queue.map((q) => labelZpl(q, size, { off: size === 'old' || size === 'new' ? off : { x: 0, y: 0 }, rot, W: Number(paper.w) || 0, H: Number(paper.h) || 0 })).join('\n');
      const name = await zebraSend(zpl);
      toast(`Sent to ${name}: ${queue.reduce((t, q) => t + Number(q.n || 1), 0)} stickers.`);
      draw();
    }));
    $('#lprint').addEventListener('click', () => submitting($('#lprint'), async () => {
      if (!queue.length) { toast('Add products first.', true); return; }
      await prepare();
      // one page per sticker, the size of the sticker on the roll; the design is turned and made smaller to fit it
      const [w, h] = labelPage(size);
      const side = rot === 90 || rot === 270;
      const W = Number(paper.w) || (side ? h : w);
      const H = Number(paper.h) || (side ? w : h);
      const k = Math.min(1, W / (side ? h : w), H / (side ? w : h));
      let pg = document.getElementById('pgsize');
      if (!pg) { pg = document.createElement('style'); pg.id = 'pgsize'; document.head.appendChild(pg); }
      pg.textContent = `@media print { @page { size: ${W}mm ${H}mm; margin: 0; } }`;
      const one = (q) => `<div class="lpage" style="width:${W}mm;height:${H}mm"><div class="lturn" style="width:${w}mm;height:${h}mm;left:${(W - w) / 2}mm;top:${(H - h) / 2}mm;transform:rotate(${rot}deg) scale(${k})">${labelHtml(q, size, off)}</div></div>`;
      $('#print-area').innerHTML = `<div class="label-sheet">${queue.flatMap((q) => Array.from({ length: q.n }, () => one(q))).join('')}</div>`;
      const title = document.title;
      document.title = ' ';                    // the print window's page header (if switched on) shows no shop name
      const done = () => { pg.textContent = ''; document.title = title; window.removeEventListener('afterprint', done); };
      window.addEventListener('afterprint', done);
      setTimeout(() => window.print(), 300);
      draw();
    }));
  };
  draw();
}

// ================================================================== Low stock (instead of purchases)
App.views.lowstock = async (main) => {
  const [alert, out] = await Promise.all([api('/products?status=alert&limit=200'), api('/products?status=out&limit=100')]);
  const table = (items) => `<table><tr><th>Product</th><th class="r">Stock</th><th class="r hide-sm">Alert at</th><th></th></tr>
    ${items.map((i) => `<tr class="click" data-id="${i.id}"><td>${esc(i.name)}<div class="small ta muted">${esc(i.name_ta)}</div></td>
      <td class="r ${Number(i.on_hand) <= 0 ? 'bad' : 'warn'}"><b>${esc(i.on_hand)}</b> ${i.unit === 'kg' ? 'kg' : 'pcs'}</td>
      <td class="r hide-sm">${Number(i.reorder_level) ? `${esc(i.reorder_level)} ${i.unit === 'kg' ? 'kg' : 'pcs'}` : ''}</td>
      <td class="r">${can('receive') ? '<button class="small" data-add>Add stock</button>' : ''}</td></tr>`).join('')}</table>`;
  main.innerHTML = `<h1>Low stock</h1>
    <p class="muted small">Products at or below their <b>low stock alert</b>. Set the alert in each product (Products & stock, open the product,
      "Low stock alert when stock ≤"). Tap a product to add stock or count it.</p>
    <h2>Below the alert (${alert.total})</h2>
    ${alert.items.length ? table(alert.items) : '<p class="muted">Nothing is below its alert.</p>'}
    <h2 style="margin-top:18px">Selling, but no stock (${out.total})</h2>
    <p class="small muted">Best sellers first${out.total > out.items.length ? `; the first ${out.items.length} are shown` : ''}. These do not show in the online shop until stock is added.</p>
    ${out.items.length ? table(out.items) : '<p class="muted">Every selling product has stock.</p>'}`;
  const all = [...alert.items, ...out.items];
  $$('tr[data-id]', main).forEach((tr) => tr.addEventListener('click', (e) => {
    const it = all.find((x) => x.id === Number(tr.dataset.id));
    if (e.target.closest('[data-add]') || can('receive')) stockDialog(it, 'in', () => route());
    else productDialog(it.id, () => route());
  }));
};

// ================================================================== Settings: API keys for other selling platforms
// Another app or website that sells online reads the shop's product list with an API key the owner makes here
// (src/productapi.js): every product with its price, MRP, offer, stock, kg or piece, GST and photo. The key is shown once,
// with the address and a message ready to send; after that only its first and last letters show. Removing a key stops it at once.
async function platformKeysCard(box) {
  const when = (v) => (v ? `${dmy(v)} ${v.slice(11, 16)}` : '');
  const copyBtn = (text, label = 'Copy') => `<button type="button" class="small" data-copy="${esc(text)}">${ico('copy')} ${label}</button>`;
  const draw = async () => {
    const r = await api('/platform-keys');
    box.innerHTML = `<h2 style="margin-top:0">Online selling platforms (API key)</h2>
      <p class="small">Another app or website that sells online can list your products with an API key: every product with its price, MRP,
        offer, stock, kg or piece, GST and photo, always up to date. It can only read the list: it cannot change anything, and it never sees
        bills, customers or buying prices.</p>
      <p class="small"><b>${r.products}</b> products in the list, <b>${r.in_stock}</b> in stock now.</p>
      <div class="papi-addr small">
        <div><span class="muted">Address to give them</span><div class="papi-line"><code>${esc(r.address)}</code>${copyBtn(r.address)}</div></div>
        <div><span class="muted">Guide for their developers</span><div class="papi-line"><a href="${esc(r.guide)}" target="_blank" rel="noopener">${esc(r.guide)}</a>${copyBtn(r.guide)}</div></div>
      </div>
      ${r.keys.length ? `<div class="papi-scroll"><table class="papi-keys small"><tr><th>Platform</th><th>Key</th><th class="hide-sm">Made</th><th>Last used</th><th></th></tr>
        ${r.keys.map((k) => `<tr><td><b>${esc(k.name)}</b></td><td><code>${esc(k.hint)}</code></td>
          <td class="hide-sm">${when(k.created_at)}${k.made_by ? `<div class="muted">${esc(k.made_by)}</div>` : ''}</td>
          <td>${k.last_used_at ? `${when(k.last_used_at)}<div class="muted">${k.uses} ${k.uses === 1 ? 'time' : 'times'}</div>` : '<span class="muted">Not yet</span>'}</td>
          <td class="r"><button type="button" class="small danger" data-rm="${k.id}" data-name="${esc(k.name)}" title="Remove this key" aria-label="Remove the key for ${esc(k.name)}">${ico('trash')}<span class="hide-sm"> Remove</span></button></td></tr>`).join('')}</table></div>`
        : '<p class="small muted">No API keys yet.</p>'}
      <button type="button" class="primary" id="papiNew" style="margin-top:10px">${ico('plus')} New API key</button>`;
    $$('[data-copy]', box).forEach((b) => b.addEventListener('click', async () => {
      toast(await copyText(b.dataset.copy) ? 'Copied.' : 'Select the text and copy it.', false);
    }));
    $$('[data-rm]', box).forEach((b) => b.addEventListener('click', () => submitting(b, async () => {
      if (!confirm(`Remove the API key for ${b.dataset.name}? It stops working at once: ${b.dataset.name} can no longer read your products.`)) return;
      await api(`/platform-keys/${b.dataset.rm}/remove`, { method: 'POST', body: {} });
      toast('API key removed.');
      await draw();
    })));
    $('#papiNew', box).addEventListener('click', () => newKey(r));
  };
  const newKey = (r) => {
    const d = modal(`<h3>New API key</h3><form>
      <label>Name of the platform (to tell the keys apart)</label>
      <input name="name" maxlength="60" required autofocus autocomplete="off" placeholder="The app or website that will list your products">
      <p class="small muted">Make one key for each platform. You can remove a key any time.</p>
      <div class="actions"><button type="button" data-close>Cancel</button><button class="primary">Make the key</button></div></form>`);
    $('form', d).addEventListener('submit', (e) => {
      e.preventDefault();
      submitting($('button.primary', d), async () => {
        const { key } = await api('/platform-keys', { method: 'POST', body: { name: $('input[name=name]', d).value } });
        d.close();
        showKey(key, r);
        await draw();
      });
    });
  };
  const showKey = (k, r) => {
    const msg = [`${App.settings.name || 'Our shop'}: product API`, `Address: ${r.address}`, `API key: ${k.key}`,
      'Send the key in the X-Api-Key header of each request.', `Guide: ${r.guide}`].join('\n');
    const d = modal(`<h3>API key for ${esc(k.name)}</h3>
      <p class="papi-once"><b>Copy it now: it is shown only this once.</b> Anyone with this key can read your product list.
        If it gets out, remove it in Settings and make a new one.</p>
      <label>API key</label>
      <div class="row papi-key"><input readonly value="${esc(k.key)}" aria-label="API key">${copyBtn(k.key, 'Copy key')}</div>
      <label>Message for the platform (address, key and guide)</label>
      <textarea readonly rows="6" aria-label="Message for the platform">${esc(msg)}</textarea>
      <div class="actions">${copyBtn(msg, 'Copy message')}<button type="button" class="primary" data-close>Done</button></div>`);
    $$('[data-copy]', d).forEach((b) => b.addEventListener('click', async () => {
      toast(await copyText(b.dataset.copy) ? 'Copied. Send it only to the platform.' : 'Select the text and copy it.', false);
    }));
    $('input', d).addEventListener('focus', (e) => e.target.select());
  };
  box.innerHTML = '<h2 style="margin-top:0">Online selling platforms (API key)</h2><p class="small muted">Loading…</p>';
  await draw();
}
