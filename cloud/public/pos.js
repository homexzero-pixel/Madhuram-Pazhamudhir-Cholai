/* Madhuram cloud: billing counter. The product list is kept in this browser, so scanning and searching need no
   trip to the server; only "Complete sale" goes to the cloud. The open bill is kept on this PC until it is saved. */
'use strict';

const POS = {
  cat: null, catAt: 0, byId: new Map(), byCode: new Map(), byPlu: new Map(), bySku: new Map(), cats: [],
  bill: null, sel: -1, results: [], resSel: 0, tileCat: '', shift: null, busy: false, last: null,
};

// ------------------------------------------------------------------ product list in the browser
async function loadCatalogue(force = false) {
  if (!force && POS.cat && Date.now() - POS.catAt < 15000) return;     // cheap: the server answers 304 when nothing changed
  const res = await fetch('/api/catalog', { credentials: 'same-origin', cache: force ? 'no-cache' : 'default' });
  if (!res.ok) throw new Error('Could not load the product list. Check the internet and reload.');
  const data = await res.json();
  if (POS.cat && POS.cat.version === data.version) { POS.catAt = Date.now(); return; }
  POS.cat = data;
  POS.catAt = Date.now();
  POS.byId.clear(); POS.byCode.clear(); POS.byPlu.clear(); POS.bySku.clear();
  const count = new Map();
  for (const r of data.items) {
    const it = { id: r[0], sku: r[1], plu: r[2], name: r[3], name_ta: r[4], unit: r[5], price: Money.paise(r[6]), mrp: r[7] === null ? null : Money.paise(r[7]),
      gst: r[8], tax: r[9], stock: r[10], cat: r[11], sold: r[12] || 0, image: r[13] ? `/img/p/${r[13]}` : '', key: `${r[3]} ${r[4]} ${r[1]}`.toLowerCase() };
    POS.byId.set(it.id, it);
    if (it.plu) POS.byPlu.set(it.plu, it);
    POS.bySku.set(it.sku.toUpperCase(), it);
    if (it.cat) count.set(it.cat, (count.get(it.cat) || 0) + 1 + it.sold * 5);
  }
  for (const [code, id, per] of data.barcodes) POS.byCode.set(code, { id, per: Money.milli(per) || 1000 });
  for (const [itemId, pid, price, mrp, label] of data.prices || []) {      // Products → Add another selling price
    const it = POS.byId.get(itemId);
    if (it) (it.prices = it.prices || []).push({ id: pid, price: Money.paise(price), mrp: mrp === null ? null : Money.paise(mrp), label: label || '' });
  }
  POS.cats = [...count.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
}
// Stock shown on the tiles is refreshed every minute (billing is never stopped by stock).
async function refreshStock() {
  const { stock } = await api('/stock/now');
  for (const [id, q] of stock) { const it = POS.byId.get(id); if (it) it.stock = q; }
}
// Loose produce and items without MRP (fruit, vegetables, dairy, bakery ...): billed most often by tapping.
const isLoose = (it) => it.unit === 'kg' || it.mrp === null || /fruit|vegetable|veg|dairy|milk|bakery|flower|greens/i.test(it.cat || '');

// ------------------------------------------------------------------ the open bill (saved on this PC per counter)
const billKey = () => `mpc_bill_${myCounter()}`;
const newBill = () => ({ uuid: crypto.randomUUID(), lines: [], customer: null });
function loadBill() {
  try { POS.bill = JSON.parse(localStorage.getItem(billKey())) || newBill(); } catch (_) { POS.bill = newBill(); }
  if (!POS.bill.uuid) POS.bill = newBill();
}
function saveBill() { localStorage.setItem(billKey(), JSON.stringify(POS.bill)); }

const linePick = (l, it) => (l.pick && it && it.prices ? it.prices.find((x) => x.id === l.pick) || null : null);
function lineCalc(l) {
  const it = POS.byId.get(l.id);
  const pk = linePick(l, it);
  const base = pk ? pk.price : it ? it.price : 0;
  const rate = l.rate ?? base;
  const gross = Money.line(rate, l.qty);
  return { it, pk, base, mrp: pk && pk.mrp !== null ? pk.mrp : it ? it.mrp : null, rate, gross, net: gross - (l.disc || 0) };
}
function totals() {
  let total = 0; let items = 0; let saved = 0;
  for (const l of POS.bill.lines) {
    const c = lineCalc(l);
    total += c.net; items += 1;
    if (c.mrp) saved += Math.max(0, Money.line(c.mrp, l.qty) - c.net);
  }
  return { total, items, saved };
}

// pick: undefined = not chosen yet (a product with more selling prices asks first), null = its own price, or one of its other prices
function addItem(it, qty, pick) {
  if (!it) return;
  if (it.price === null) { toast(`${it.name} has no price. Set it in Products.`, true); return; }
  if (pick === undefined && it.prices && it.prices.length) { choosePrice(it, qty); return; }
  const weighed = it.unit === 'kg';
  if (!qty) {
    if (weighed) { weightDialog(it, null, pick || null); return; }
    qty = 1000;
  }
  if (!weighed && qty % 1000) { toast(`${it.name} is sold by the piece.`, true); return; }
  const pid = pick ? pick.id : null;
  const same = !weighed && POS.bill.lines.findIndex((l) => l.id === it.id && l.rate == null && !l.disc && (l.pick || null) === pid);
  if (same !== false && same >= 0) {
    POS.bill.lines[same].qty += qty;
    POS.sel = same;
  } else {
    POS.bill.lines.push({ id: it.id, qty, rate: null, disc: 0, note: '', ...(pid ? { pick: pid } : {}) });
    POS.sel = POS.bill.lines.length - 1;
  }
  saveBill();
  renderBill();
  beep();
}

// A product with more than one selling price (Products → Add another selling price): the cashier chooses the price.
// Keys 1 to 9 or a tap; Enter takes the highlighted one (the first at the start). A barcode scanned while this is open
// is kept and goes on the bill after the choice.
function choosePrice(it, qty) {
  const opts = [{ id: null, price: it.price, mrp: it.mrp, label: '' }, ...it.prices];
  const d = modal(`<h3>${esc(it.name)}</h3><p class="muted" style="margin:-4px 0 10px">Choose the price${it.unit === 'kg' ? ' per kg' : ''}: press 1 to ${opts.length}, or tap.</p>
    <div class="pp-list">${opts.map((o, n) => `<button type="button" class="pp" data-n="${n}"><span class="k">${n + 1}</span>
      <span><span class="pv">${inr(o.price)}</span>${o.label ? `<span class="pl">${esc(o.label)}</span>` : ''}</span>
      <span class="pm">${o.mrp ? `MRP ${inr(o.mrp)}` : ''}</span></button>`).join('')}</div>
    <div class="actions"><button type="button" data-close>Cancel</button></div>`);
  d.classList.add('pickprice');
  const btns = $$('.pp', d);
  let done = false; let buf = ''; let timer = null; let queued = '';
  const choose = (n) => {
    if (done) return;
    if (!opts[n]) { toast(`Press 1 to ${opts.length}.`, true); return; }
    done = true;
    d.close('ok');
    addItem(it, qty, opts[n].id ? opts[n] : null);
  };
  btns.forEach((b) => b.addEventListener('click', () => choose(Number(b.dataset.n))));
  setTimeout(() => { if (btns[0]) btns[0].focus(); }, 30);
  d.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); clearTimeout(timer);
      const typed = buf; buf = '';
      if (typed.length >= 6) { queued = typed; toast(`Choose the price of ${it.name} first. The item you scanned goes on the bill after it.`); return; }
      if (/^[1-9]$/.test(typed)) { choose(Number(typed) - 1); return; }
      if (typed) { toast(`Press 1 to ${opts.length} to choose the price.`, true); return; }
      if (document.activeElement && document.activeElement.matches('[data-close]')) { d.close('cancel'); return; }
      const i = btns.indexOf(document.activeElement);
      choose(i >= 0 ? i : 0);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = btns.indexOf(document.activeElement);
      btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length].focus();
      return;
    }
    if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    buf += e.key;
    clearTimeout(timer);
    // one key 1 to 9 is a choice; a barcode scanner types many keys quickly and ends with Enter
    if (/^[1-9]$/.test(buf)) timer = setTimeout(() => { const n = Number(buf) - 1; buf = ''; choose(n); }, 150);
    else timer = setTimeout(() => { buf = ''; }, 600);
  });
  d.addEventListener('close', () => {
    clearTimeout(timer);
    if (!queued) return;
    const text = queued; queued = '';
    setTimeout(() => afterDialogs(() => { const sc = $('#scan'); if (sc) { sc.value = text; onScan({ target: sc }); } }), 0);
  });
}
// run fn once no window is open (e.g. after the weight window that follows the price choice)
function afterDialogs(fn) {
  const open = $('dialog[open]');
  if (open) open.addEventListener('close', () => setTimeout(() => afterDialogs(fn), 0), { once: true }); else fn();
}

let audio;
function beep() {
  try {
    audio = audio || new AudioContext();
    const o = audio.createOscillator(); const g = audio.createGain();
    o.frequency.value = 1500; g.gain.value = 0.04; o.connect(g); g.connect(audio.destination);
    o.start(); o.stop(audio.currentTime + 0.05);
  } catch (_) { /* no sound */ }
}

// ------------------------------------------------------------------ what was scanned or typed
function ean13ok(code) {
  let s = 0;
  for (let i = 0; i < 12; i++) s += Number(code[i]) * (i % 2 ? 3 : 1);
  return (10 - (s % 10)) % 10 === Number(code[12]);
}
function scaleLabel(code) {
  const s = App.settings;
  if (s.scale_enabled !== '1' || !/^\d+$/.test(code) || code.length !== 13) return null;
  const prefixes = s.scale_prefixes.split(',').map((p) => p.trim()).filter(Boolean);
  if (!prefixes.some((p) => code.startsWith(p))) return null;
  if (s.scale_check_digit === '1' && !ean13ok(code)) throw new Error('Scale label check digit is wrong. Scan again or type the weight.');
  const itemCode = String(Number(code.substr(Number(s.scale_item_start), Number(s.scale_item_length))));
  const raw = code.substr(Number(s.scale_value_start), Number(s.scale_value_length));
  const dec = Number(s.scale_value_decimals);
  const qty = Math.round(Number(raw) * 10 ** (3 - dec));
  const it = POS.byPlu.get(itemCode) || POS.byPlu.get(itemCode.padStart(Number(s.scale_item_length), '0'));
  if (!it) throw new Error(`Scale item code ${itemCode} is not a PLU of any product.`);
  if (!qty) throw new Error('Scale label shows zero weight.');
  return { it, qty };
}
function resolve(text) {
  let qty = null;
  const m = text.match(/^(\d+(?:\.\d+)?)\s*[*xX]\s*(.+)$/);       // "3*8901234567890" = 3 of that item
  if (m) { qty = Money.milli(m[1]); text = m[2].trim(); }
  const bc = POS.byCode.get(text);                                // a known barcode first (shop-printed labels start with 2 too)
  if (bc) {
    const item = POS.byId.get(bc.id);
    // a weighed product's own barcode: the weight is asked (a pack barcode, e.g. a 250 g sticker, bills its weight)
    if (item && item.unit === 'kg' && bc.per === 1000 && !qty) return { it: item, qty: null };
    return { it: item, qty: qty ? Math.round(qty * bc.per / 1000) : bc.per };
  }
  const sl = scaleLabel(text);
  if (sl) return sl;
  const byPlu = POS.byPlu.get(text) || POS.byPlu.get(String(Number(text)));
  if (byPlu && /^\d{1,5}$/.test(text)) return { it: byPlu, qty };
  const bySku = POS.bySku.get(text.toUpperCase());
  if (bySku) return { it: bySku, qty };
  return { it: null, qty, text };
}
function search(text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const out = [];
  for (const it of POS.byId.values()) {
    if (words.every((w) => it.key.includes(w))) { out.push(it); if (out.length >= 400) break; }
  }
  const first = words[0];
  const score = (it) => (it.name.toLowerCase().startsWith(first) ? 100000 : 0) + it.sold * 10 + (Number(it.stock) > 0 ? 1 : 0);
  return out.sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name)).slice(0, 40);
}

// Typed digits (not a scanner): products whose shop code (PLU), product code or barcode starts with them, the exact
// match first, then those containing them, then names containing them, then related products (same category).
function searchCode(digits) {
  const hit = new Map();
  const add = (it, score) => { if (it && it.active !== false && (!hit.has(it.id) || hit.get(it.id) < score)) hit.set(it.id, score); };
  for (const it of POS.byId.values()) {
    const plu = String(it.plu || ''); const sku = String(it.sku || '');
    if (plu === digits || sku === digits) add(it, 1000);
    else if (plu.startsWith(digits) || sku.startsWith(digits)) add(it, 600 - plu.length);
    else if (plu.includes(digits) || sku.includes(digits)) add(it, 300);
    else if (it.key.includes(digits)) add(it, 200);
  }
  for (const [code, bc] of POS.byCode) {
    if (code === digits) add(POS.byId.get(bc.id), 1000);
    else if (code.startsWith(digits)) add(POS.byId.get(bc.id), 500);
    else if (digits.length >= 4 && code.includes(digits)) add(POS.byId.get(bc.id), 250);
  }
  const ranked = [...hit.entries()].map(([id, sc]) => [POS.byId.get(id), sc]).filter(([it]) => it)
    .sort((a, b) => b[1] - a[1] || b[0].sold - a[0].sold || a[0].name.localeCompare(b[0].name)).map(([it]) => it);
  const top = ranked[0];
  if (top && top.cat && ranked.length < 40) {          // related: best sellers of the same category
    const seen = new Set(ranked.map((x) => x.id));
    const rel = [...POS.byId.values()].filter((x) => x.cat === top.cat && !seen.has(x.id)).sort((a, b) => b.sold - a.sold).slice(0, 40 - ranked.length);
    ranked.push(...rel);
  }
  return ranked.slice(0, 40);
}

function onScan(e) {
  const input = e.target;
  const text = input.value.trim();
  if (!text) return;
  // typed a name, or a short code with suggestions open: an exact code goes on the bill; otherwise the highlighted suggestion
  if (POS.results.length && !/^\d{6,}$/.test(text)) {
    let exact = null;
    if (/^\d+$/.test(text) && POS.resSel === 0) { try { exact = resolve(text).it; } catch (_) { exact = null; } }
    addItem(exact || POS.results[POS.resSel]);
    input.value = ''; showResults([]);
    return;
  }
  let r;
  try { r = resolve(text); } catch (err) { toast(err.message, true); input.select(); return; }
  input.value = '';
  showResults([]);
  if (r.it) { addItem(r.it, r.qty); return; }
  if (/^\d{8,14}$/.test(r.text)) { unknownBarcode(r.text); return; }
  const found = search(r.text);
  if (found.length === 1) addItem(found[0], r.qty);
  else if (found.length) { input.value = r.text; showResults(found); }
  else toast(`"${r.text}" not found.`, true);
}

async function unknownBarcode(code, again = true) {
  // a sticker printed a moment ago on another PC: read the product list again before calling the barcode new
  if (again) {
    try { await loadCatalogue(true); } catch (_) { /* offline: ask */ }
    const r = resolve(code);
    if (r.it) { addItem(r.it, r.qty); return; }
  }
  posEvent('unknown_barcode', 0, `Unknown barcode ${code}`);
  const d = modal(`<h3>New barcode: ${esc(code)}</h3><p>This product is not in the list yet.</p>
    <div class="actions"><button data-close>Cancel</button><button id="link">Search & link to a product</button><button class="primary" id="add" autofocus>Add new product</button></div>`);
  $('#add', d).addEventListener('click', async () => {
    d.close();
    let approval = null;
    if (!can('products')) {
      approval = await managerApproval('products', 'Adding a new product needs the owner or a manager.');
      if (!approval) return;
    }
    productDialog(null, async (item) => {
      await loadCatalogue(true);
      addItem(POS.byId.get(item.id));
      renderTiles();
    }, { barcode: code, approval });
  });
  $('#link', d).addEventListener('click', async () => {
    d.close();
    let approval = null;
    if (!can('products')) {
      approval = await managerApproval('products', 'Linking a barcode to a product needs the owner or a manager.');
      if (!approval) return;
    }
    linkDialog(code, approval);
  });
}
function linkDialog(code, approval) {
  const d = modal(`<h3>Link barcode ${esc(code)}</h3><input id="lq" placeholder="Type the product name" autofocus><div class="results" id="lr" style="margin-top:8px"></div>
    <div class="actions"><button data-close>Cancel</button></div>`);
  $('#lq', d).addEventListener('input', (e) => {
    $('#lr', d).innerHTML = search(e.target.value).slice(0, 15).map((it) => `<div data-id="${it.id}"><span>${esc(it.name)}</span><b>${inr(it.price)}</b></div>`).join('');
    $$('#lr div', d).forEach((row) => row.addEventListener('click', async () => {
      const r = await api(`/products/${row.dataset.id}`);
      try {
        await api('/products', { method: 'POST', body: { ...r.item, codes: [...r.item.codes, code], approval } });
        d.close();
        await loadCatalogue(true);
        addItem(POS.byId.get(Number(row.dataset.id)));
        toast('Barcode linked.');
      } catch (err) { toast(err.message, true); }
    }));
  });
}

function weightDialog(it, lineIndex = null, pick = null) {
  const cur = lineIndex !== null ? POS.bill.lines[lineIndex].qty : null;
  const price = lineIndex !== null ? lineCalc(POS.bill.lines[lineIndex]).rate : pick ? pick.price : it.price;
  const d = modal(`<h3>${esc(it.name)}</h3><p class="muted">${inr(price)} per ${it.unit === 'kg' ? 'kg' : 'piece'}${pick && pick.label ? ` · ${esc(pick.label)}` : ''}</p>
    <form><label>${it.unit === 'kg' ? 'Weight in kg (0.5 = 500 g, 0.25 = 250 g)' : 'Quantity'}</label>
    <input name="q" inputmode="decimal" value="${cur ? Money.qty(cur) : ''}" autofocus required>
    <div class="row" style="margin-top:8px">${(it.unit === 'kg' ? ['0.25', '0.5', '1', '1.5', '2'] : ['1', '2', '3', '5', '10']).map((v) => `<button type="button" data-v="${v}">${v}</button>`).join('')}</div>
    <p id="amt" class="muted"></p>
    <div class="actions"><button type="button" data-close>Cancel</button><button class="primary">OK</button></div></form>`);
  d.classList.add('weightdlg');
  const input = $('[name=q]', d);
  const show = () => { const q = Money.milli(input.value); $('#amt', d).textContent = q ? `Amount: ${inr(Money.line(price, q))}` : ''; };
  input.addEventListener('input', show); show();
  $$('[data-v]', d).forEach((b) => b.addEventListener('click', () => { input.value = b.dataset.v; show(); input.focus(); }));
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    const q = Money.milli(input.value);
    if (!q || q <= 0) { toast('Enter the quantity.', true); return; }
    if (it.unit !== 'kg' && q % 1000) { toast('Use a whole number for this item.', true); return; }
    d.close('ok');
    if (lineIndex !== null) { POS.bill.lines[lineIndex].qty = q; saveBill(); renderBill(); } else addItem(it, q, pick || null);
  });
}

// ------------------------------------------------------------------ line changes
function changeQty() {
  const l = POS.bill.lines[POS.sel];
  if (!l || l.delivery) return;
  weightDialog(POS.byId.get(l.id) || { name: 'Item', price: lineCalc(l).rate, unit: 'pcs' }, POS.sel);
}
// plus / minus on a bill line: one piece, or 250 g of a loose item; minus on the last one takes the line off the bill
function stepLine(i, dir) {
  const l = POS.bill.lines[i];
  if (!l || l.delivery) return;
  const it = POS.byId.get(l.id);
  const unit = it && it.unit === 'kg' ? 250 : 1000;
  POS.sel = i;
  const next = l.qty + dir * unit;
  if (next <= 0) { removeLine(); return; }
  l.qty = next;
  saveBill();
  renderBill();
}
function posEvent(action, value, summary) {
  api('/pos/event', { method: 'POST', body: { action, value: Money.rs(value || 0), summary, counter: myCounter() } }).catch(() => {});
}
function removeLine() {
  if (POS.sel < 0 || !POS.bill.lines[POS.sel]) return;
  const gone = POS.bill.lines[POS.sel];
  const c = lineCalc(gone);
  posEvent('line_remove', c.net, `Removed ${c.it ? c.it.name : gone.name || 'item'} ${Money.qty(gone.qty)} (${inr(c.net)})`);
  POS.bill.lines.splice(POS.sel, 1);
  POS.sel = Math.min(POS.sel, POS.bill.lines.length - 1);
  saveBill(); renderBill();
}
function priceDialog() {
  const l = POS.bill.lines[POS.sel];
  if (!l) { toast('Select a line on the bill first.', true); return; }
  const c = lineCalc(l);
  const d = modal(`<h3>Price / discount: ${esc(c.it ? c.it.name : '')}</h3>
    <form><div class="grid2"><div><label>Price ₹ (list ${inr(c.base)})</label><input name="rate" inputmode="decimal" value="${Money.rs(c.rate)}" autofocus></div>
    <div><label>Discount on this line ₹</label><input name="disc" inputmode="decimal" value="${l.disc ? Money.rs(l.disc) : ''}"></div></div>
    <label>Reason</label><input name="note" value="${esc(l.note || '')}" placeholder="e.g. damaged pack, regular customer">
    <p class="small muted">${can('price_override') ? '' : 'A manager must approve with their PIN.'}</p>
    <div class="actions"><button type="button" data-close>Cancel</button><button class="primary">Apply</button></div></form>`);
  $('form', d).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = formData(e.target);
    const rate = Money.paise(f.rate);
    const disc = Money.paise(f.disc || '0') || 0;
    if (rate === null || rate < 0 || disc < 0) { toast('Check the amounts.', true); return; }
    const listPrice = c.it ? c.base : rate;
    if (disc > Money.line(rate, l.qty)) { toast('Discount is more than the line amount.', true); return; }
    if ((rate !== listPrice || disc) && f.note.trim().length < 3) { toast('Write the reason.', true); return; }
    d.close('ok');
    const upd = { rate: rate === listPrice ? null : rate, disc, note: f.note.trim() };
    if (upd.rate !== null && !can('price_override')) {
      upd.approval_price = await managerApproval('price_override', `Price of ${c.it.name}: ${inr(listPrice)} → ${inr(rate)}`);
      if (!upd.approval_price) return;
    }
    if (disc && !can('discount_approve')) {
      upd.approval_disc = await managerApproval('discount_approve', `Discount ${inr(disc)} on ${c.it.name}`);
      if (!upd.approval_disc) return;
    }
    Object.assign(l, upd);
    saveBill(); renderBill();
  });
}

// ------------------------------------------------------------------ customer (F7)
function customerDialog({ onPick, after } = {}) {
  const pick = (c) => { if (onPick) onPick(c); else { POS.bill.customer = c; saveBill(); renderBill(); } };
  const d = modal(`<h3>Customer</h3><input id="cq" placeholder="Search name or mobile number" autofocus>
    <div class="results" id="cr" style="margin-top:8px"></div>
    <h3 style="margin-top:14px">New customer</h3><form class="grid2"><div><label>Mobile (10 digits)</label><input name="phone" inputmode="tel" required></div>
    <div><label>Name</label><input name="name"></div><div class="actions" style="grid-column:1/-1">
    ${POS.bill.customer && !onPick ? '<button type="button" id="cnone">Remove customer</button>' : ''}<button type="button" data-close>Close</button><button class="primary">Use this customer</button></div></form>`,
  { onClose: () => { if (after) after(); } });
  let t;
  $('#cq', d).addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const { customers } = await api(`/customers?q=${encodeURIComponent(e.target.value)}`);
      $('#cr', d).innerHTML = customers.map((c) => `<div data-id="${c.id}"><span><b>${esc(c.name)}</b> ${esc(c.phone || '')}${loyaltyOn() && Number(c.points) ? ` <span class="pill">${Number(c.points)} pts</span>` : ''}</span>${Number(c.balance) > 0 ? `<span class="bad">owes ${inr(c.balance)}</span>` : ''}</div>`).join('') ||
        '<div class="muted">No match. Add as a new customer below.</div>';
      $$('#cr div[data-id]', d).forEach((row) => row.addEventListener('click', () => {
        const c = customers.find((x) => x.id === Number(row.dataset.id));
        pick({ id: c.id, name: c.name, phone: c.phone, balance: c.balance, points: c.points });
        d.close();
      }));
    }, 250);
  });
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    const f = formData(e.target);
    const phone = f.phone.replace(/\D/g, '').slice(-10);
    if (phone.length !== 10) { toast('Mobile number must have 10 digits.', true); return; }
    pick({ phone, name: f.name.trim() || 'Customer' });
    d.close();
  });
  if ($('#cnone', d)) $('#cnone', d).addEventListener('click', () => { POS.bill.customer = null; saveBill(); renderBill(); d.close(); });
}

// ------------------------------------------------------------------ hold / cancel
const heldKey = () => `mpc_held_${myCounter()}`;
const heldList = () => JSON.parse(localStorage.getItem(heldKey()) || '[]');
function holdCurrent() {
  const held = heldList();
  const t = totals();
  const names = POS.bill.lines.map((l) => { const c = lineCalc(l); return `${l.delivery ? l.name : c.it ? c.it.name : 'item'} ${Money.qty(l.qty)} × ${inr(c.rate)} = ${inr(c.net)}`; });
  held.push({ ...POS.bill, at: new Date().toTimeString().slice(0, 5), total: t.total, names });
  localStorage.setItem(heldKey(), JSON.stringify(held));
  POS.bill = newBill(); POS.sel = -1; saveBill(); renderBill();
  return t;
}
// F10: the bill goes on hold at once and a new bill starts (on an empty bill it shows the held bills).
function holdKey() {
  if (POS.bill.lines.length) {
    const t = holdCurrent();
    toast(`Bill ${heldList().length} on hold (${t.items} items, ${inr(t.total)}). F11 brings it back.`);
    return;
  }
  recallDialog();
}
const heldName = (b) => (b.customer && b.customer.name ? b.customer.name : '');
function recall(i) {
  const list = heldList();
  const [b] = list.splice(i, 1);
  if (!b) return;
  localStorage.setItem(heldKey(), JSON.stringify(list));
  if (POS.bill.lines.length) holdCurrent();
  delete b.at; delete b.total; delete b.names;
  POS.bill = b; POS.sel = b.lines.length - 1; saveBill(); renderBill();
  toast(`Bill brought back${heldName(b) ? ` (${heldName(b)})` : ''}. Scan to add more.`);
}
// F11: the held bills, numbered 1, 2, 3…; the first is selected; press its number (or Enter) to bring it back.
function recallDialog() {
  const held = heldList();
  if (!held.length) { toast('No bills on hold. F10 holds the bill on screen.'); return; }
  let sel = 0;
  const d = modal(`<h3>Bills on hold</h3><p class="small muted">Press the number, or ↑ ↓ and Enter. The bill on screen is held first, so nothing is lost.</p>
    <div class="results held-pick">${held.map((b, i) => `<div data-i="${i}" class="${i === 0 ? 'sel' : ''}"><span><span class="hnum">${i + 1}</span>
      <b>${esc(heldName(b) || inr(b.total || 0))}</b>${heldName(b) ? ` · ${inr(b.total || 0)}` : ''} · ${b.lines.length} item${b.lines.length === 1 ? '' : 's'} · ${esc(b.at || '')}
      <div class="held-lines">${(b.names || []).slice(0, 4).map((n) => `<div>${esc(n)}</div>`).join('')}${(b.names || []).length > 4 ? `<div>… ${b.names.length - 4} more</div>` : ''}</div></span>
      <b>Bring back ›</b></div>`).join('')}</div>
    <div class="actions"><button data-close>Close (Esc)</button></div>`);
  d.tabIndex = -1;
  const draw = () => $$('[data-i]', d).forEach((r, i) => r.classList.toggle('sel', i === sel));
  $$('[data-i]', d).forEach((row) => row.addEventListener('click', () => { d.close(); recall(Number(row.dataset.i)); }));
  d.addEventListener('keydown', (e) => {
    if (/^[1-9]$/.test(e.key) && Number(e.key) <= held.length) { e.preventDefault(); d.close(); recall(Number(e.key) - 1); } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + held.length) % held.length; draw();
    } else if (e.key === 'Enter' || e.key === 'F11') { e.preventDefault(); d.close(); recall(sel); }
  });
  setTimeout(() => d.focus(), 40);
}
// the held bills as small numbered chips in the top bar: tap one to bring it back
function renderHeld() {
  const box = $('#held');
  if (!box) return;
  const held = heldList();
  box.innerHTML = held.map((b, i) => `<button type="button" class="hchip" data-h="${i}" title="Bring back (F11, then ${i + 1})"><span class="hnum">${i + 1}</span>
    ${heldName(b) ? `<b>${esc(heldName(b))}</b> ` : ''}${inr(b.total || 0)}</button>`).join('');
  $$('[data-h]', box).forEach((b) => b.addEventListener('click', () => recall(Number(b.dataset.h))));
}
function cancelBill() {
  if (!POS.bill.lines.length) return;
  if (!confirm('Cancel this bill? All items will be removed.')) return;
  const t = totals();
  posEvent('bill_cancel', t.total, `Bill cancelled with ${t.items} items (${inr(t.total)})${POS.bill.order_no ? `; online order ${POS.bill.order_no} stays open` : ''}`);
  POS.bill = newBill(); POS.sel = -1; saveBill(); renderBill();
}

// ------------------------------------------------------------------ payment
const loyaltyOn = () => App.settings.loyalty_enabled === '1';
// ₹ the customer's points can pay on this bill (whole points, not more than the bill), or 0
function pointsCanPay(total) {
  const c = POS.bill.customer;
  const val = Number(App.settings.loyalty_point_value) || 0;
  if (!loyaltyOn() || !c || !c.id || !val) return 0;
  const have = Math.floor(Number(c.points) || 0);
  if (have < (Number(App.settings.loyalty_min_redeem) || 0)) return 0;
  const step = Math.round(val * 100);
  return Math.min(have * step, Math.floor(total / step) * step);
}
function payDialog() {
  if (!POS.bill.lines.length) return;
  const { total } = totals();
  const ptsMax = pointsCanPay(total);
  const C = POS.bill.customer;
  const B = POS.bill;
  // an online order: the invoice goes in the bag; the money usually comes on delivery (collected at "Process completed")
  const online = B.order_id ? `<div class="notice" style="margin:0 0 10px">Online order <b>${esc(B.order_no)}</b>${B.order_mode === 'delivery' ? ' · home delivery' : ' · takeaway'}.
      ${B.order_ref ? `Customer paid by UPI, ref <b>${esc(B.order_ref)}</b> (check it in your UPI app).` : 'The customer pays when they get the order.'}
      <div class="row" style="margin-top:8px"><button type="button" class="primary" id="codB">Cash on delivery – collect later</button>
      ${B.order_ref ? '<button type="button" id="upiPaid">Paid by UPI (ref above)</button>' : ''}</div></div>` : '';
  const d = modal(`<div class="pay-head"><h3>Payment · <span style="color:var(--brand)">${inr(total)}</span></h3>
      <button type="button" class="pay-cust" id="pcu">${C ? `${ico('user')} <b>${esc(C.name)}</b> ${esc(C.phone || '')} · change <kbd>F7</kbd>`
    : `${ico('user')} Add customer <kbd>F7</kbd>`}</button></div>${online}
    <div class="pm-tabs" role="tablist" aria-label="How the customer pays">
      <button type="button" class="pm-cash on" data-pm="cash" role="tab">${ico('cash')}<b>Cash</b></button>
      <button type="button" class="pm-upi" data-pm="upi" role="tab">${ico('qr')}<b>UPI</b></button>
      <button type="button" class="pm-card" data-pm="card" role="tab">${ico('card')}<b>Card</b></button></div>
    <form><div class="pm-sec" data-sec="cash"><label>Cash given by customer ₹</label>
      <div class="row"><input name="cash" inputmode="decimal" autofocus style="flex:1;font-size:1.3rem">
        <button type="button" id="exact" class="primary">Exact ${inr(total)}</button></div>
      <div class="row" style="margin-top:8px">${[10, 20, 50, 100, 200, 500, 2000].map((v) => `<button type="button" data-v="${v}">₹${v}</button>`).join('')}</div></div>
      <div class="pm-sec" data-sec="ref" hidden><label>UPI / card reference (optional)</label><input name="ref" autocomplete="off"></div>
      <div id="paybox" class="card" style="margin-top:10px;padding:10px"></div>
      <details class="split"><summary>Split the payment (part cash, part UPI or card)</summary>
        <div class="grid2"><div><label>UPI ₹</label><input name="upi" inputmode="decimal"></div>
        <div><label>Card ₹</label><input name="card" inputmode="decimal"></div></div></details>
      ${ptsMax ? `<label>Pay with points ₹ (${esc(C.name)} has ${Number(C.points)} points, worth up to ${inr(Money.rs(ptsMax))} on this bill)</label>
        <div class="row"><input name="points" inputmode="decimal" style="flex:1"><button type="button" id="allpts">Use ${inr(Money.rs(ptsMax))}</button></div>`
      : loyaltyOn() && C && C.id ? `<p class="small muted">${esc(C.name)} has ${Number(C.points || 0)} points${Number(C.points || 0) < Number(App.settings.loyalty_min_redeem || 0) ? ` (can use from ${Number(App.settings.loyalty_min_redeem)})` : ''}.</p>` : ''}
      ${POS.bill.customer ? `<label>Credit / udhaar ₹ (${esc(POS.bill.customer.name)} pays later${POS.bill.customer.balance && Number(POS.bill.customer.balance) ? `, already owes ${inr(POS.bill.customer.balance)}` : ''})</label>
        <input name="credit" inputmode="decimal">` : '<p class="small muted">For credit (udhaar), choose the customer first (F7).</p>'}
      <div class="actions"><button type="button" data-close>Cancel</button><button class="primary big">Complete sale (Enter)</button></div></form>`);
  const f = $('form', d);
  const val = (n) => (f[n] ? Money.paise(f[n].value || '0') || 0 : 0);
  const calc = () => {
    const upi = val('upi'); const card = val('card'); const credit = val('credit'); const pts = val('points');
    const nonCash = upi + card + credit + pts;
    const given = f.cash.value ? Money.paise(f.cash.value) ?? 0 : null;
    const cashDue = Math.max(0, total - nonCash);
    const cashUsed = given === null ? cashDue : Math.min(given, cashDue);
    const remaining = total - nonCash - cashUsed;
    const change = given === null ? 0 : Math.max(0, given - cashDue);
    const box = $('#paybox', d);
    if (pts > ptsMax) box.innerHTML = `<b class="bad">Points can pay at most ${inr(Money.rs(ptsMax))}.</b>`;
    else if (nonCash > total) box.innerHTML = '<b class="bad">UPI + card + credit + points is more than the bill.</b>';
    else if (remaining > 0) {
      box.innerHTML = `<div class="bad" style="font-size:1.4rem;font-weight:800">Remaining ${inr(remaining)}</div>
        <div class="small muted">Cash ${inr(cashUsed)} taken. Take the rest by:</div>
        <div class="row" style="margin-top:6px"><button type="button" data-rest="upi" class="primary">Rest by UPI</button><button type="button" data-rest="card">Rest by card</button>
        ${POS.bill.customer ? '<button type="button" data-rest="credit">Rest on credit</button>' : ''}</div>`;
      $$('[data-rest]', box).forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.rest; f[k].value = Money.rs(val(k) + remaining); calc(); f.querySelector('button.primary.big').focus();
      }));
    } else if (!cashDue && (upi || card) && !f.cash.value) {
      box.innerHTML = `<div class="pm-ok">${ico('check')}<span>${upi ? `UPI <b>${inr(upi)}</b>` : ''}${upi && card ? ' + ' : ''}${card ? `Card <b>${inr(card)}</b>` : ''}
        · check the money has come in, then press <b>Complete sale</b>.</span></div>`;
    } else {
      box.innerHTML = `<div class="row" style="justify-content:space-between"><span>Cash to take <b>${inr(cashDue)}</b></span>
        <span>Change <span class="change">${inr(change)}</span></span></div>`;
    }
    return { upi, card, credit, pts, cashUsed, given, remaining, nonCash };
  };
  if ($('#allpts', d)) $('#allpts', d).addEventListener('click', () => { f.points.value = Money.rs(ptsMax); calc(); f.cash.focus(); });
  // Cash / UPI / Card: one tap puts the whole amount (less points and credit) on that method
  const pick = (m) => {
    $$('[data-pm]', d).forEach((b) => b.classList.toggle('on', b.dataset.pm === m));
    $('[data-sec="cash"]', d).hidden = m !== 'cash';
    $('[data-sec="ref"]', d).hidden = m === 'cash';
    const rest = Math.max(0, total - val('credit') - val('points'));
    if (m === 'cash') { f.upi.value = ''; f.card.value = ''; f.cash.focus(); } else {
      f.cash.value = '';
      f.upi.value = m === 'upi' ? Money.rs(rest) : '';
      f.card.value = m === 'card' ? Money.rs(rest) : '';
      f.ref.focus();
    }
    calc();
  };
  $$('[data-pm]', d).forEach((b) => b.addEventListener('click', () => pick(b.dataset.pm)));
  const toCustomer = () => { d.close('customer'); customerDialog({ after: () => { if (POS.bill.lines.length) payDialog(); } }); };
  $('#pcu', d).addEventListener('click', toCustomer);
  d.addEventListener('keydown', (e) => { if (e.key === 'F7') { e.preventDefault(); toCustomer(); } });
  if ($('#codB', d)) $('#codB', d).addEventListener('click', () => { d.close('ok'); complete([{ method: 'cod', amount: Money.rs(total) }]); });
  if ($('#upiPaid', d)) $('#upiPaid', d).addEventListener('click', () => { d.close('ok'); complete([{ method: 'upi', amount: Money.rs(total), reference: B.order_ref }]); });
  ['upi', 'card', 'cash', 'credit', 'points'].forEach((n) => f[n] && f[n].addEventListener('input', calc));
  $$('[data-v]', d).forEach((b) => b.addEventListener('click', () => { f.cash.value = b.dataset.v; calc(); f.cash.focus(); }));
  $('#exact', d).addEventListener('click', () => { f.cash.value = Money.rs(Math.max(0, total - val('upi') - val('card') - val('credit') - val('points'))); calc(); });
  calc();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const c = calc();
    if (c.pts > ptsMax) { toast(`Points can pay at most ${inr(Money.rs(ptsMax))}.`, true); return; }
    if (c.pts && c.pts % Math.round((Number(App.settings.loyalty_point_value) || 1) * 100)) { toast(`Points pay in steps of ₹${App.settings.loyalty_point_value}.`, true); return; }
    if (c.nonCash > total) { toast('UPI + card + credit + points is more than the bill.', true); return; }
    if (c.remaining > 0) { toast(`Still ${inr(c.remaining)} to take.`, true); return; }
    const pays = [];
    if (c.cashUsed > 0) pays.push({ method: 'cash', amount: Money.rs(c.cashUsed), tendered: Money.rs(c.given === null ? c.cashUsed : c.given) });
    if (c.upi) pays.push({ method: 'upi', amount: Money.rs(c.upi), reference: f.ref.value });
    if (c.card) pays.push({ method: 'card', amount: Money.rs(c.card), reference: f.ref.value });
    if (c.credit) pays.push({ method: 'credit', amount: Money.rs(c.credit) });
    if (c.pts) pays.push({ method: 'points', amount: Money.rs(c.pts) });
    d.close('ok');
    if (c.credit && !can('credit_sale') && !POS.bill.approval_credit) {
      const tok = await managerApproval('credit_sale', `${inr(c.credit)} on credit for ${POS.bill.customer.name}`);
      if (!tok) return;
      POS.bill.approval_credit = tok; saveBill();
    }
    complete(pays);
  });
}

// After every sale: the bill on screen in the printer's format. Enter = print, Space = next customer, W = WhatsApp,
// F7 = add customer. Once the bill has printed, Enter goes to the next customer as well: a second Enter never prints a
// second copy (P or the Print again button does, on purpose). Esc also goes to the next customer.
function billPreview(bill, { reprint = false } = {}) {
  const phone = bill.customer && bill.customer.phone;
  const d = modal(`<div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(bill.bill_no)} · ${inr(bill.total)}</h3>
      ${(() => { const cash = bill.payments.find((p) => p.method === 'cash'); return cash && Number(cash.change_amt) ? `<span class="change">Change ${inr(cash.change_amt)}</span>` : ''; })()}</div>
    <div class="preview">${receiptHtml(bill)}</div>
    <div class="actions" style="justify-content:space-between">
      <button class="primary big" id="bp"><kbd>Enter</kbd> Print</button>
      ${phone ? `<a class="btn big" id="bw" target="_blank" rel="noopener" href="${esc(waLink(phone, billText(bill)))}"><kbd>W</kbd> WhatsApp</a>`
        : '<button class="big" id="bwc"><kbd>F7</kbd> Add customer</button>'}
      <button class="big" data-close><kbd>Space</kbd> Next customer</button></div>`);
  d.classList.add('wide');
  let printed = false;
  const print = () => printBill(bill, reprint || bill.print_count > 0).then((done) => {
    if (!done) return;                              // already printing: the press is ignored
    printed = true;
    bill.print_count = (bill.print_count || 0) + 1;
    $('#bp', d).innerHTML = '<kbd>P</kbd> Print again';
  });
  $('#bp', d).addEventListener('click', print);
  // the customer asks for the bill after paying: add them to this saved bill, then W sends it on WhatsApp
  const addCustomer = () => customerDialog({ onPick: async (c) => {
    try {
      const r = await api(`/bills/${bill.id}/customer`, { method: 'POST', body: { customer: c } });
      if (POS.last && POS.last.id === r.bill.id) POS.last = r.bill;
      d.close();
      billPreview(r.bill, { reprint });
      toast(`${r.bill.customer.name} added to ${r.bill.bill_no}. Press W to send the bill on WhatsApp.`);
    } catch (e) { toast(e.message, true); }
  } });
  const wa = () => { if (phone) window.open(waLink(phone, billText(bill)), '_blank', 'noopener'); else addCustomer(); };
  if ($('#bwc', d)) $('#bwc', d).addEventListener('click', addCustomer);
  d.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    // the cursor moved to another button (Tab): Enter and Space press that button
    const other = e.target !== d && e.target.id !== 'bp' && e.target.matches('a, button');
    if (e.key === 'F7') { e.preventDefault(); if (!bill.customer) addCustomer(); }
    else if ((e.key === 'Enter' || e.key === ' ') && other) return;
    else if (e.key === 'Enter') { e.preventDefault(); if (e.repeat) return; if (printed) d.close(); else print(); }    // a key held down counts once
    else if (k === 'p') { e.preventDefault(); if (!e.repeat) print(); }
    else if (k === 'w') { e.preventDefault(); wa(); }
    else if (e.key === ' ' || k === 'n') { e.preventDefault(); d.close(); }
  });
  setTimeout(() => $('#bp', d).focus(), 30);
  d.addEventListener('close', () => { const sc = $('#scan'); if (sc) sc.focus(); });
}

async function complete(payments) {
  if (POS.busy || !POS.bill.lines.length) return;
  if (!POS.shift) { toast(`Open the shift on ${myCounter()} first (Cash closing).`, true); return; }
  POS.busy = true;
  const btns = $$('.paybtn'); btns.forEach((b) => { b.disabled = true; });
  $('#status').textContent = 'Saving bill…';
  try {
    const body = {
      uuid: POS.bill.uuid, counter: myCounter(), customer: POS.bill.customer, order_id: POS.bill.order_id, approval_credit: POS.bill.approval_credit,
      lines: POS.bill.lines.map((l) => ({ id: l.id, qty: Money.qty(l.qty), rate: l.rate == null ? undefined : Money.rs(l.rate), delivery: l.delivery || undefined, pick: l.pick || undefined,
        disc: l.disc ? Money.rs(l.disc) : undefined, note: l.note, approval_price: l.approval_price, approval_disc: l.approval_disc })),
      payments,
    };
    const { bill } = await api('/checkout', { method: 'POST', body });
    const wasOrder = POS.bill.order_no;
    const wasMode = POS.bill.order_mode;
    POS.last = bill;
    POS.bill = newBill(); POS.sel = -1; saveBill();
    renderBill();
    const cash = bill.payments.find((p) => p.method === 'cash');
    $('#status').innerHTML = `<b>${esc(bill.bill_no)}</b> saved · ${inr(bill.total)}${cash && Number(cash.change_amt) ? ` · <span class="change">Change ${inr(cash.change_amt)}</span>` : ''}`;
    $('#blast').disabled = false;
    billPreview(bill);
    if (wasOrder) toast(`${wasOrder} is billed and packed. Next: Online orders → ${wasMode === 'pickup' ? 'Ready for pickup' : 'Out for delivery'}.`);
    refreshStock().then(renderTiles).catch(() => {});
  } catch (err) {
    $('#status').textContent = '';
    if (err.offline) toast('Not saved: no internet. The bill is kept on screen. Try the payment key again when the internet is back.', true);
    else toast(err.message, true);
  } finally {
    POS.busy = false;
    btns.forEach((b) => { b.disabled = false; });
    const s = $('#scan'); if (s) s.focus();
  }
}

// ------------------------------------------------------------------ screen
function showResults(list) {
  POS.results = list; POS.resSel = 0;
  const box = $('#results');
  if (!box) return;
  box.hidden = !list.length;
  box.innerHTML = list.map((it, i) => `<div data-i="${i}" class="${i === 0 ? 'sel' : ''}"><span>${esc(it.name)} <span class="ta muted small">${esc(it.name_ta)}</span>
    <span class="small ${Number(it.stock) > 0 ? 'muted' : 'warn'}">· stock ${esc(it.stock)}</span></span><b>${inr(it.price)}${it.unit === 'kg' ? '/kg' : ''}</b></div>`).join('');
  $$('div[data-i]', box).forEach((row) => row.addEventListener('mousedown', (e) => {
    e.preventDefault();
    addItem(POS.results[Number(row.dataset.i)]); $('#scan').value = ''; showResults([]);
  }));
}
function moveResult(step) {
  if (!POS.results.length) return false;
  POS.resSel = (POS.resSel + step + POS.results.length) % POS.results.length;
  $$('#results div[data-i]').forEach((r, i) => r.classList.toggle('sel', i === POS.resSel));
  const sel = $('#results .sel'); if (sel) sel.scrollIntoView({ block: 'nearest' });
  return true;
}

// The category tabs in the order the shop works: best sellers, loose items, then its main categories, then the rest by sales.
const CAT_ORDER = [/^food/i, /^veg/i, /^clean/i, /^shampoo/i, /^(flour|floor)/i, /^medicine/i, /^face ?cream/i, /^paste/i, /^tea ?powder/i];
function orderedCats() {
  const rank = (c) => { const i = CAT_ORDER.findIndex((re) => re.test(c)); return i < 0 ? CAT_ORDER.length : i; };
  return POS.cats.map((c, i) => [c, rank(c), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
}
function renderTiles() {
  const box = $('#tiles');
  if (!box) return;
  $('#cats').innerHTML = [['', 'Best sellers'], ['_loose', 'Loose & no MRP'], ...orderedCats().map((c) => [c, c])].map(([v, l]) =>
    `<button data-c="${esc(v)}" class="${POS.tileCat === v ? 'on' : ''}">${esc(l)}</button>`).join('');
  $$('#cats button').forEach((b) => b.addEventListener('click', () => { POS.tileCat = b.dataset.c; renderTiles(); $('#scan').focus(); }));
  const all = [...POS.byId.values()];
  const bySold = (a, b) => b.sold - a.sold || a.name.localeCompare(b.name);
  let list;
  if (POS.tileCat === '') {
    list = all.filter((it) => it.sold).sort(bySold);
    if (list.length < 24) list = list.concat(all.filter((it) => !it.sold && isLoose(it)).sort(bySold)).slice(0, 60);
  } else if (POS.tileCat === '_loose') list = all.filter(isLoose).sort(bySold);
  else list = all.filter((it) => it.cat === POS.tileCat).sort(bySold);
  list = list.slice(0, 120);
  box.innerHTML = list.map((it) => `<button class="tile ${it.image ? 'has-img' : ''}" data-id="${it.id}">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy">` : ''}<b>${esc(it.name)}</b><span class="s ta">${esc(it.name_ta)}</span>
    <span class="p">${inr(it.price)}${it.unit === 'kg' ? '/kg' : ''}</span>
    <span class="s ${Number(it.stock) > 0 ? '' : 'warn'}">${Number(it.stock) > 0 ? `Stock ${esc(it.stock)}` : 'No stock entered'}</span></button>`).join('') ||
    `<p class="muted">${POS.byId.size ? 'No products here.' : 'No products are selling yet. Add products (Products & stock) or import the list.'}</p>`;
  $$('.tile', box).forEach((t) => t.addEventListener('click', () => { addItem(POS.byId.get(Number(t.dataset.id))); $('#scan').focus(); }));
}

function renderBill() {
  const box = $('#lines');
  if (!box) return;
  const b = POS.bill;
  box.innerHTML = b.lines.length ? `<table>${b.lines.map((l, i) => {
    const c = lineCalc(l);
    const name = l.delivery ? l.name : c.it ? c.it.name : '(product removed, delete this line)';
    const kg = !!(c.it && c.it.unit === 'kg');
    const last = l.qty - (kg ? 250 : 1000) <= 0;
    return `<tr data-i="${i}" class="click ${i === POS.sel ? 'sel' : ''}"><td><div class="nm">${esc(name)}</div>
      <div class="sub">${inr(c.rate)}${kg ? ' per kg' : ' each'}${c.pk ? `<span class="tag">${esc(c.pk.label || `price ${(c.it.prices.indexOf(c.pk) + 2)}`)}</span>` : ''}${l.pick && !c.pk ? ' <span class="bad">price removed: delete this line and scan again</span>' : ''}${l.rate != null ? ' (price changed)' : ''}${l.disc ? ` · discount ${inr(l.disc)}` : ''}</div></td>
      <td class="qc">${l.delivery ? `<span class="muted small">${Money.qty(l.qty)}</span>` : `<div class="stp">
        <button type="button" class="dn${last ? ' rm' : ''}" data-dn="${i}" aria-label="${last ? 'Remove' : 'One less'}" title="${last ? 'Remove from the bill' : 'One less (minus key)'}">${last ? ico('trash') : ico('minus')}</button>
        <button type="button" class="q" data-q="${i}" title="Tap to type the quantity (F4)">${Money.qty(l.qty)}${kg ? '<small>kg</small>' : ''}</button>
        <button type="button" class="up" data-up="${i}" aria-label="One more" title="One more (plus key)">${ico('plus')}</button></div>`}</td>
      <td class="r"><b>${inr(c.net)}</b></td></tr>`;
  }).join('')}</table>` : '<div class="empty-bill">Scan a barcode, type a name, or tap a product.</div>';
  $$('tr[data-i]', box).forEach((tr) => tr.addEventListener('click', () => { POS.sel = Number(tr.dataset.i); renderBill(); }));
  // after plus / minus the cursor goes back to the scan box, so the next barcode goes straight onto the bill
  const back = () => setTimeout(() => { const s = $('#scan'); if (s && !$('dialog[open]')) s.focus(); }, 0);
  $$('[data-up]', box).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); stepLine(Number(b.dataset.up), 1); back(); }));
  $$('[data-dn]', box).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); stepLine(Number(b.dataset.dn), -1); back(); }));
  $$('[data-q]', box).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); POS.sel = Number(b.dataset.q); changeQty(); }));
  const sel = $('tr.sel', box); if (sel) sel.scrollIntoView({ block: 'nearest' });
  const t = totals();
  const hn = heldList().length;
  if ($('#heldn')) $('#heldn').textContent = hn ? String(hn) : '';
  renderHeld();
  $('#total').textContent = inr(t.total);
  $('#count').textContent = `${t.items} item${t.items === 1 ? '' : 's'}${t.saved ? ` · saves ${inr(t.saved)} on MRP` : ''}`;
  $('#cust').innerHTML = (b.order_no ? `<span class="pill">Online order ${esc(b.order_no)}</span> ` : '') +
    (b.customer ? `Customer: <b>${esc(b.customer.name)}</b> ${esc(b.customer.phone || '')}${loyaltyOn() && b.customer.id ? ` <span class="pill">${Number(b.customer.points || 0)} points</span>` : ''}${Number(b.customer.balance) > 0 ? ` <span class="bad small">owes ${inr(b.customer.balance)}</span>` : ''}`
      : '<span class="muted">No customer (F7)</span>');
}

function renderShift() {
  const box = $('#shiftbox');
  if (!box) return;
  if (POS.shift) {
    box.innerHTML = `<span class="pill">${esc(POS.shift.cashier)}</span>`;
    return;
  }
  const last = POS.lastClosed;
  box.innerHTML = can('cash') ? `<form id="qopen" class="openbox"><b class="bad">Open the shift to start billing</b>
      <span class="small">${last ? `Last closing on ${esc(myCounter())}: <b>${inr(last.counted)}</b> (${esc(String(last.closed_at).slice(0, 16))}${last.closed_by ? `, ${esc(last.closed_by)}` : ''}).
        Count the drawer and confirm.` : 'Count the cash in the drawer.'}</span>
      <span class="row"><input name="float" inputmode="decimal" placeholder="Opening cash ₹" style="width:150px" required value="${last ? esc(last.counted) : ''}">
      <button class="primary">Open shift</button></span></form>`
    : '<span class="pill bad">No shift open. Ask the manager.</span>';
  if ($('#qopen')) $('#qopen').addEventListener('submit', (e) => { e.preventDefault(); submitting($('button', e.target), async () => {
    const amount = Money.paise(e.target.float.value);
    if (last && amount !== Money.paise(last.counted) &&
      !confirm(`Opening ${inr(amount)} is different from the last closing ${inr(last.counted)}. Open anyway? (The owner will see it.)`)) return;
    await api('/shift/open', { method: 'POST', body: { counter: myCounter(), float: e.target.float.value } });
    await refreshShift();
    toast('Shift opened. Start billing.');
    $('#scan').focus();
  }); });
}
async function refreshShift() {
  let { shift, last_closed: lastClosed } = await api(`/shift?counter=${encodeURIComponent(myCounter())}`);
  if (!shift && can('cash') && !POS.opening) {          // open it at once, carrying on from the last closing count
    POS.opening = true;
    try {
      await api('/shift/open', { method: 'POST', body: { counter: myCounter(), float: lastClosed ? String(lastClosed.counted) : '0' } });
      ({ shift, last_closed: lastClosed } = await api(`/shift?counter=${encodeURIComponent(myCounter())}`));
    } catch (e) { toast(e.message, true); } finally { POS.opening = false; }
  }
  POS.shift = shift;
  POS.lastClosed = lastClosed;
  renderShift();
}

const exactCash = () => { const t = Money.rs(totals().total); complete([{ method: 'cash', amount: t, tendered: t }]); };
function keys(e) {
  if ($('dialog[open]')) return;
  // the cursor had moved to the menu (Tab, or after a click): Enter there would open another page, e.g. Online orders
  if (e.target.closest && e.target.closest('.side, .topbar') && !e.target.matches('input, select, textarea')) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const sc = $('#scan'); if (sc) sc.focus(); return; }
  }
  // a letter or digit typed while the cursor is not in a box goes into the scan box
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)
    && e.key !== '+' && e.key !== '-' && e.key !== ' ') {
    const sc = $('#scan'); if (sc && document.activeElement !== sc) sc.focus();
    return;
  }
  const inScan = e.target.id === 'scan';
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) && !inScan;
  const fk = { F2: () => $('#scan').focus(), F3: () => complete([{ method: 'upi', amount: Money.rs(totals().total) }]), F4: changeQty,
    F5: priceDialog, F6: exactCash, F7: () => customerDialog(), F8: () => toast('Hold is F10 now, and the bills on hold are F11.'), F9: cancelBill,
    F10: holdKey, F11: recallDialog, F12: payDialog };
  if (fk[e.key]) { e.preventDefault(); if (!typing) fk[e.key](); return; }
  if (typing) return;
  if (inScan && e.key === 'ArrowDown' && moveResult(1)) { e.preventDefault(); return; }
  if (inScan && e.key === 'ArrowUp' && moveResult(-1)) { e.preventDefault(); return; }
  if (inScan && e.target.value) { if (e.key === 'Escape') { e.target.value = ''; showResults([]); } return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = POS.bill.lines.length; if (!n) return;
    POS.sel = Math.max(0, Math.min(n - 1, POS.sel + (e.key === 'ArrowDown' ? 1 : -1))); renderBill();
  } else if (e.key === 'Delete') { e.preventDefault(); removeLine(); }
  else if ((e.key === '+' || e.key === '-') && POS.sel >= 0 && POS.bill.lines[POS.sel]) {
    e.preventDefault();
    const l = POS.bill.lines[POS.sel];
    const it = POS.byId.get(l.id);
    // the minus key never takes a line off (Delete does that); plus / minus change it by one piece or 250 g
    if (e.key === '-' && l.qty - (it && it.unit === 'kg' ? 250 : 1000) <= 0) return;
    stepLine(POS.sel, e.key === '+' ? 1 : -1);
  }
}

App.views.bill = async (main) => {
  if (!myCounter()) {
    main.innerHTML = '<h1>Billing</h1><p>First choose which counter this PC is.</p><button class="primary big" id="pc">Choose counter</button>';
    $('#pc').addEventListener('click', () => pickCounter(route));
    return;
  }
  await loadCatalogue();
  loadBill();
  POS.sel = POS.bill.lines.length - 1;
  main.innerHTML = `<div class="pos">
    <div class="pos-left">
      <div class="pos-head"><button class="counter-btn" id="pc" title="Change counter">${esc(myCounter())}</button><span id="shiftbox"></span>
        <div class="held-strip" id="held"></div><span class="muted small" id="status"></span></div>
      <input id="scan" class="scan" placeholder="Scan barcode, or type name / PLU / code and press Enter" autocomplete="off" autofocus>
      <div class="results" id="results" hidden></div>
      <div class="cats" id="cats"></div>
      <div class="tiles" id="tiles"></div>
    </div>
    <div class="pos-right">
      <div class="row cust"><span id="cust" style="flex:1"></span><button id="cbtn">Customer F7</button></div>
      <div class="bill"><div class="bill-lines" id="lines"></div>
        <div class="bill-total"><span class="muted" id="count"></span><span class="t" id="total">₹0.00</span></div></div>
      <div class="pay-row pay3"><button class="paybtn pm-cash" id="pcash">${ico('cash')}<span><b>Cash</b><small>exact · F6</small></span></button>
        <button class="paybtn pm-upi" id="pupi">${ico('qr')}<span><b>UPI</b><small>F3</small></span></button>
        <button class="paybtn pm-card" id="pcard">${ico('card')}<span><b>Card</b><small>full amount</small></span></button>
        <button class="paybtn pm-more" id="pany">${ico('wallet')}<span><b>Payment</b><small>cash given, change, split · F12</small></span></button></div>
      <div class="row"><button id="bqty">Qty F4</button><button id="bprice">Price/Disc F5</button><button id="bdel">Remove Del</button>
        <button id="bhold">Hold F10</button><button id="brecall">On hold F11 <span class="pill" id="heldn"></span></button>
        <button class="danger" id="bcancel">Cancel F9</button><button id="blast" ${POS.last ? '' : 'disabled'}>Last bill</button></div>
      <div class="keys"><span><kbd>F2</kbd> scan box</span><span><kbd>↑↓</kbd> select line</span><span><kbd>+</kbd>/<kbd>−</kbd> qty</span>
        <span><kbd>3*code</kbd> = 3 pieces</span><span><kbd>F10</kbd> hold</span><span><kbd>F11</kbd> bills on hold</span></div>
    </div></div>`;
  const scan = $('#scan');
  scan.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onScan(e); } });
  // suggestions while typing: names at once; digits a moment after the last key, so a barcode scanner (which types the
  // whole code and Enter in a few milliseconds) never shows the list
  let codeTimer = null;
  scan.addEventListener('input', () => {
    clearTimeout(codeTimer);
    const v = scan.value.trim();
    const bare = v.replace(/^\d+(\.\d+)?\s*[*xX]\s*/, '');
    if (/^\d+$/.test(bare)) {
      showResults([]);
      if (bare.length >= 2 && bare.length <= 13) codeTimer = setTimeout(() => { if (scan.value.trim() === v) showResults(searchCode(bare)); }, 250);
    } else if (v.length >= 2) showResults(search(bare)); else showResults([]);
  });
  // a scanner set to end with Tab: Tab in the scan box works like Enter and the cursor stays in the box
  scan.addEventListener('keydown', (e) => { if (e.key === 'Tab' && scan.value.trim()) { e.preventDefault(); onScan(e); } });
  $('#pc').addEventListener('click', () => pickCounter(route));
  $('#cbtn').addEventListener('click', () => customerDialog());
  $('#pcash').addEventListener('click', exactCash);
  $('#pupi').addEventListener('click', () => complete([{ method: 'upi', amount: Money.rs(totals().total) }]));
  $('#pcard').addEventListener('click', () => complete([{ method: 'card', amount: Money.rs(totals().total) }]));
  $('#pany').addEventListener('click', payDialog);
  $('#bqty').addEventListener('click', changeQty);
  $('#bprice').addEventListener('click', priceDialog);
  $('#bdel').addEventListener('click', removeLine);
  $('#bhold').addEventListener('click', holdKey);
  $('#brecall').addEventListener('click', recallDialog);
  $('#bcancel').addEventListener('click', cancelBill);
  $('#blast').addEventListener('click', () => POS.last && billPreview(POS.last, { reprint: true }));
  renderTiles();
  renderBill();
  await refreshShift();
  document.addEventListener('keydown', keys);
  // A barcode scanner types the whole code in a few milliseconds and ends with Enter. It is caught wherever the cursor is
  // (a quantity box, a button, nothing at all), so there is no need to click the scan box first: the code goes on the bill.
  // Anything the scanner typed into another box is taken out again. In the quantity / weight window the scan also
  // confirms the quantity typed there (OK), then adds the scanned product. The price chooser keeps its own scans.
  const wedge = { buf: '', last: 0, gaps: [], el: null, before: null };
  const scanAnywhere = (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.key === 'Shift') return;
    const now = performance.now();
    if (e.key.length === 1) {
      if (now - wedge.last > 80) {               // a new burst of keys
        wedge.buf = ''; wedge.gaps = []; wedge.el = e.target;
        wedge.before = e.target && typeof e.target.value === 'string' ? e.target.value : null;
      } else wedge.gaps.push(now - wedge.last);
      wedge.buf += e.key; wedge.last = now;
      return;
    }
    if (e.key !== 'Enter') { wedge.buf = ''; return; }
    const code = wedge.buf.trim();
    const fast = code.length >= 6 && now - wedge.last < 100 && wedge.gaps.length >= 4 && Math.max(...wedge.gaps) < 60;
    wedge.buf = '';
    if (!fast) return;
    const dlg = $('dialog[open]');
    if (!dlg && e.target === scan) return;      // typed into the scan box: it handles it
    if (dlg && dlg.classList.contains('pickprice')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (wedge.el && wedge.before !== null && wedge.el !== scan) wedge.el.value = wedge.before;
    const go = () => { if (!scan.isConnected) return; scan.value = code; showResults([]); onScan({ target: scan }); scan.focus(); };
    if (dlg) {
      const form = $('form', dlg);
      if (dlg.classList.contains('weightdlg') && form && form.checkValidity()) form.requestSubmit();
      else toast(`Scanned ${code}: it goes on the bill when this window is closed.`);
      afterDialogs(go);
    } else go();
  };
  document.addEventListener('keydown', scanAnywhere, true);
  // the scan box is always ready: clicking anywhere that is not a field puts the cursor back in it
  const keepFocus = (e) => {
    if ($('dialog[open]') || e.target.closest('input, select, textarea, a')) return;
    setTimeout(() => { if (!$('dialog[open]') && document.activeElement !== scan) scan.focus(); }, 0);
  };
  document.addEventListener('click', keepFocus);
  const refocus = (e) => {
    if (e.target.tagName !== 'DIALOG') return;
    // after a window closes the browser can leave the box looking focused while keys go nowhere: focus it afresh
    setTimeout(() => { if (!$('dialog[open]') && scan.isConnected) { if (document.activeElement === scan) scan.blur(); scan.focus({ preventScroll: true }); } }, 0);
  };
  document.addEventListener('close', refocus, true);
  // The cursor is in the scan box at all times on the billing screen, ready for a typed code, a product name or the
  // scanner: after a click anywhere, a button, printing a bill, coming back to the window or the tab. Only an open window
  // (payment, quantity, customer...) or another box the cashier clicked into keeps the cursor.
  const guard = () => {
    if (!scan.isConnected || document.hidden || $('dialog[open]')) return;
    const a = document.activeElement;
    if (a === scan) return;
    if (a && a.matches('input, textarea, select') && !a.closest('.side, .topbar')) return;
    scan.focus({ preventScroll: true });
    if (scan.value) scan.select();                 // old text is highlighted: the next scan or typing replaces it
  };
  const guardSoon = () => setTimeout(guard, 0);
  const guardLater = () => setTimeout(guard, 300);
  const guardTimer = setInterval(guard, 800);
  document.addEventListener('focusout', guardSoon);
  window.addEventListener('focus', guardLater);
  window.addEventListener('afterprint', guardLater);
  document.addEventListener('visibilitychange', guardLater);
  const refresh = setInterval(() => loadCatalogue().then(renderTiles).catch(() => {}), 60000);
  const stockTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshStock().then(() => { if (!$('dialog[open]')) renderTiles(); }).catch(() => {}); }, 60000);
  App.leave = () => {
    document.removeEventListener('keydown', keys); document.removeEventListener('keydown', scanAnywhere, true); document.removeEventListener('click', keepFocus); document.removeEventListener('close', refocus, true);
    clearInterval(guardTimer); document.removeEventListener('focusout', guardSoon); window.removeEventListener('focus', guardLater);
    window.removeEventListener('afterprint', guardLater); document.removeEventListener('visibilitychange', guardLater);
    clearInterval(refresh); clearInterval(stockTimer);
  };
  scan.focus();
};
