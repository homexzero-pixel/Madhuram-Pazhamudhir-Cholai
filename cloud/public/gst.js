/* GST returns for the owner (Reports → GST returns): GSTR-1 laid out like the GST portal's tables with every value ready to
   copy, the two files the GST system takes (JSON for the portal, Excel for the Offline Tool), the GSTR-3B figures,
   "Mark as filed", and the reminder to file before the 9th. The figures come from the server (src/gst.js). */
'use strict';

// The GST portal's GSTR-1 tiles, in its order: key, title, why there is nothing to report for this shop
const GSTR1_TILES = [
  ['b2b', '4A, 4B, 6B, 6C - B2B, SEZ, DE Invoices', 'No bills to customers with a GSTIN this month.'],
  ['b2cl', '5 - B2C (Large) Invoices', 'Only for bills above ₹1 lakh to buyers in another state. The shop sells within Tamil Nadu.'],
  ['exp', '6A - Exports Invoices', 'No exports.'],
  ['b2cs', '7 - B2C (Others)', 'No taxable sales to customers without a GSTIN this month.'],
  ['nil', '8A, 8B, 8C, 8D - Nil Rated Supplies', 'No exempt, nil-rated or non-GST sales this month.'],
  ['cdnr', '9B - Credit / Debit Notes (Registered)', 'No returns on bills of customers with a GSTIN.'],
  ['cdnur', '9B - Credit / Debit Notes (Unregistered)', 'Only for B2C (Large) or export bills. Returns on other bills are already taken off tables 7 and 8.'],
  ['at', '11A(1), 11A(2) - Tax Liability (Advances Received)', 'GST on advances is not payable for goods.'],
  ['atadj', '11B(1), 11B(2) - Adjustment of Advances', 'No advance tax to adjust.'],
  ['hsn', '12 - HSN-wise summary of outward supplies', 'No sales this month.'],
  ['docs', '13 - Documents Issued', 'No bills this month.'],
  ['eco', '14 - Supplies made through ECO', 'Only for sales through other apps (e-commerce operators). Orders on the shop\'s own website are the shop\'s own bills.'],
  ['eco95', '15 - Supplies U/s 9(5)', 'Only for e-commerce operators.'],
];
const GST_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const gstAmt = (p) => inr(p).replace('₹', '');                       // 7,14,286.00 as the portal shows amounts
const gstDate = (ymd) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;   // the portal's date boxes: dd/mm/yyyy
// a value to copy: click it, paste it in the same box on the GST portal (amounts without commas, dates dd/mm/yyyy)
const gstCp = (copy, show = copy) => `<button type="button" class="cp" data-c="${esc(copy)}" title="Click to copy">${esc(show)}</button>`;
const gstM = (p) => gstCp(Money.rs(p), gstAmt(p));
const gstCount = (n, one, many) => `${n} ${n === 1 ? one : many}`;

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {                                    // older browsers: copy through a hidden text box
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
}

// ------------------------------------------------------------------ the GST screen
async function gstView(main) {
  const tab = hashParam('tab') || 'gstr1';
  const want = hashParam('month') || '';
  const { report: r, paste } = await api(`/gst/gstr1${want ? `?month=${want}` : ''}`);
  const p = r.period;
  const filed = r.filed;
  const monthName = GST_MONTHS[Number(p.month.slice(5, 7)) - 1];
  const nowMonth = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7);
  const step = (n) => new Date(Date.UTC(Number(p.month.slice(0, 4)), Number(p.month.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
  const link = (m, tb = tab) => `#/reports?view=gst&month=${m}&tab=${tb}`;
  const head = `<div class="row gst-top"><h1>GST returns</h1>
      <div class="row gst-month"><a class="btn" href="#/reports">${ico('left')} Reports</a>
        <a class="btn" href="${link(step(-1))}" aria-label="Previous month">${ico('left')}</a>
        <input type="month" id="gmon" value="${p.month}" max="${nowMonth}" aria-label="Tax period">
        ${p.month < nowMonth ? `<a class="btn" href="${link(step(1))}" aria-label="Next month">${ico('right')}</a>` : ''}</div></div>
    <div class="cats gst-tabs">${[['gstr1', 'GSTR-1'], ['gstr3b', 'GSTR-3B'], ['how', 'How to file']].map(([k, l]) =>
    `<a class="btn ${k === tab ? 'primary' : ''}" href="${link(p.month, k)}">${l}</a>`).join('')}</div>`;
  const status = filed ? `<span class="ok">Filed${filed.on ? ` on ${esc(gstDate(filed.on))}` : ''}</span>${filed.arn ? ` · ARN ${gstCp(filed.arn)}` : ''}`
    : `<span class="${p.due < new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10) ? 'bad' : ''}">Not filed</span>`;
  const portalHead = (title, due, withStatus) => `<section class="gst-head"><div class="gst-title">${esc(title)}</div><dl class="gst-meta">
    <div><dt>GSTIN</dt><dd>${gstCp(r.gstin)}</dd></div><div><dt>Trade name</dt><dd>${esc(r.name)}</dd></div>
    <div><dt>Financial year</dt><dd>${esc(p.fy)}</dd></div><div><dt>Tax period</dt><dd>${esc(monthName)} ${esc(p.month.slice(0, 4))}</dd></div>
    ${withStatus ? `<div><dt>Status</dt><dd>${status}</dd></div>` : ''}<div><dt>Due date</dt><dd>${esc(gstDate(due))}</dd></div></dl></section>`;
  const files = `<div class="gst-actions">
    <a class="btn primary big" href="/api/gst/gstr1.json?month=${p.month}" download>${ico('download')} JSON for the GST portal</a>
    <a class="btn" href="/api/gst/gstr1.xlsx?month=${p.month}" download>${ico('download')} Excel (GST Offline Tool)</a>
    ${filed ? '<button type="button" id="gunfile">Mark as not filed</button>' : `<button type="button" id="gfile">${ico('check')} Mark as filed</button>`}</div>`;

  const body = tab === 'gstr3b' ? portalHead('GSTR-3B - Monthly return', `${p.due.slice(0, 8)}20`, false) + gstr3bHtml(r)
    : tab === 'how' ? howHtml(r) : portalHead('GSTR-1 - Details of outward supplies of goods or services', p.due, true) + files + gstr1Html(r);
  main.innerHTML = `<div class="gst" id="gstv">${head}${body}</div>`;
  const box = $('#gstv');           // the listeners live on this box: it is replaced with the screen, so they never pile up
  if (!box) return;                 // another screen was opened meanwhile
  $('#gmon', box).addEventListener('change', (e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) location.hash = link(e.target.value); });
  // click a value: copied, and marked so the owner sees what is already typed on the portal
  box.addEventListener('click', async (e) => {
    const c = e.target.closest('.cp');
    if (c) {
      if (await copyText(c.dataset.c)) { c.classList.add('done'); toast(`Copied: ${c.dataset.c}`); } else toast('Could not copy. Select the text and copy it.', true);
      return;
    }
    const rows = e.target.closest('[data-rows]');
    if (rows) {
      const [key, sheet] = rows.dataset.rows.split('|');
      const text = paste[key] || '';
      if (!text) { toast('Nothing to copy.'); return; }
      const n = text.split('\n').length;
      if (await copyText(text)) toast(`Copied ${gstCount(n, 'row', 'rows')}. In the Offline Tool's Excel template, open sheet "${sheet}" and paste in cell A5.`);
      else toast('Could not copy.', true);
      return;
    }
    const go = e.target.closest('[data-go]');
    if (go) { const s = $(`#gs-${go.dataset.go}`, box); if (s) s.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });
  if ($('#gfile', box)) $('#gfile', box).addEventListener('click', () => markFiledDialog(p));
  if ($('#gunfile', box)) $('#gunfile', box).addEventListener('click', () => submitting($('#gunfile', box), async () => {
    if (!confirm(`Mark GSTR-1 for ${p.label} as not filed? The reminder comes back and the month can be changed again.`)) return;
    await api('/gst/filed', { method: 'POST', body: { month: p.month, filed: false } });
    App.gstRm = null;
    toast('Marked as not filed.');
    route();
  }));
  if ($('#ghsnd', box)) $('#ghsnd', box).addEventListener('change', (e) => submitting(e.target, async () => {
    await api('/gst/prefs', { method: 'POST', body: { hsn_digits: e.target.value } });
    toast('Saved.');
    route();
  }));
  wireFixes(box, r);
}

// ------------------------------------------------------------------ GSTR-1 tab
function gstr1Html(r) {
  const t = r.totals;
  const p = r.period;
  const val = {
    b2b: [gstCount(r.b2b.length, 'invoice', 'invoices'), t.b2b.val], b2cs: [gstCount(r.b2cs.length, 'row', 'rows'), t.b2cs.txval],
    nil: [null, t.nil.nil + t.nil.expt + t.nil.ngsup], cdnr: [gstCount(r.cdnr.length, 'note', 'notes'), t.cdnr.val],
    hsn: [gstCount(r.hsn_b2b.length + r.hsn_b2c.length, 'row', 'rows'), t.hsn_b2b.txval + t.hsn_b2c.txval],
    docs: [gstCount(t.docs.net, 'document', 'documents'), null],
  };
  const has = (k) => (k === 'nil' ? r.nil.some((x) => x.nil || x.expt || x.ngsup) : k === 'hsn' ? r.hsn_b2b.length + r.hsn_b2c.length > 0
    : Array.isArray(r[k]) && r[k].length > 0);
  const tiles = `<h2 class="gst-h2">Add record details</h2><div class="gst-tiles">${GSTR1_TILES.map(([k, title, why]) => {
    if (!has(k)) return `<div class="gst-tile none"><b>${esc(title)}</b><span class="small">${esc(why)}</span></div>`;
    const [count, amount] = val[k] || [];
    return `<button type="button" class="gst-tile" data-go="${k}"><b>${esc(title)}</b>${count ? `<span>${esc(count)}</span>` : ''}
      ${amount !== null && amount !== undefined ? `<span class="n">${esc(inr(amount))}</span>` : ''}</button>`;
  }).join('')}</div>`;
  // every rupee of the month's bills is in a table: B2B + B2C + table 8 − credit notes to registered buyers = bills − returns
  const b2bTotal = t.b2b.txval + t.b2b.camt + t.b2b.samt;
  const b2cTotal = t.b2cs.txval + t.b2cs.camt + t.b2cs.samt;
  const nilTotal = t.nil.nil + t.nil.expt + t.nil.ngsup;
  const cdnrTotal = t.cdnr.txval + t.cdnr.camt + t.cdnr.samt;
  const net = r.sales_value - r.returns_value;
  const placed = b2bTotal + b2cTotal + nilTotal - cdnrTotal;
  const check = r.bills ? `<p class="gst-check ${placed === net ? '' : 'bad'}">${ico(placed === net ? 'check' : 'alert')}
    <span>${esc(p.label)}: <b>${r.bills}</b> bills ${esc(inr(r.sales_value))}${r.notes ? `, <b>${r.notes}</b> returns (credit notes) ${esc(inr(r.returns_value))}` : ''}.
    ${placed === net ? 'Every rupee is in a table:' : 'Check: the tables do not add up to the bills:'} B2B ${esc(inr(b2bTotal))} + B2C ${esc(inr(b2cTotal))}
    + nil / exempt / non-GST ${esc(inr(nilTotal))}${cdnrTotal ? ` − credit notes ${esc(inr(cdnrTotal))}` : ''} = ${esc(inr(placed))}.</span></p>`
    : `<p class="gst-check">${ico('info')}<span>No bills in ${esc(p.label)}. If the shop sold nothing this month, file a nil return: on the portal's GSTR-1 page tick "File Nil GSTR-1".</span></p>`;
  const quick = r.filed ? '' : `<div class="gst-quick"><b>To file:</b> 1. Fix anything listed in red below. 2. Download <b>JSON for the GST portal</b>.
    3. On gst.gov.in: Returns Dashboard → ${esc(p.fy)} → ${esc(GST_MONTHS[Number(p.month.slice(5, 7)) - 1])} → GSTR-1 → <b>Prepare Offline</b> → Upload → choose the file.
    4. When it shows "Processed": Prepare Online → Generate GSTR-1 Summary, check it with the summary at the bottom of this page, then file with EVC (OTP) or DSC.
    5. Press <b>Mark as filed</b> here. Typing on the portal instead? Open each tile there and click a value below to copy it.</div>`;
  return `${quick}${warningsHtml(r)}${check}${tiles}
    ${has('b2b') ? b2bHtml(r) : ''}${has('b2cs') ? b2csHtml(r) : ''}${has('nil') ? nilHtml(r) : ''}${has('cdnr') ? cdnrHtml(r) : ''}
    ${has('hsn') || r.bills ? hsnHtml(r) : ''}${has('docs') ? docsHtml(r) : ''}${summaryHtml(r)}`;
}

const secHead = (key, title, rows, note) => `<section class="gst-sec" id="gs-${key}"><div class="gst-sec-h"><h2>${esc(title)}</h2>
  ${rows ? `<button type="button" data-rows="${rows}">${ico('copy')} Copy rows (Excel)</button>` : ''}</div>${note ? `<p class="small muted gst-note">${note}</p>` : ''}`;
const th = (cols) => `<tr>${cols.map(([l, right]) => `<th${right ? ' class="r"' : ''}>${esc(l)}</th>`).join('')}</tr>`;

function b2bHtml(r) {
  const rows = r.b2b.map((inv) => inv.rates.map((x, i) => `<tr>${i === 0 ? `<td rowspan="${inv.rates.length}">${gstCp(inv.ctin)}</td>
      <td rowspan="${inv.rates.length}">${esc(inv.name)}</td><td rowspan="${inv.rates.length}">${gstCp(inv.inum)}</td>
      <td rowspan="${inv.rates.length}">${gstCp(gstDate(inv.idt))}</td><td class="r" rowspan="${inv.rates.length}">${gstM(inv.val)}</td>
      <td rowspan="${inv.rates.length}">${gstCp(r.pos_text)}</td><td rowspan="${inv.rates.length}">No</td><td rowspan="${inv.rates.length}">Regular B2B</td>` : ''}
      <td class="r">${gstCp(String(x.rt))}</td><td class="r">${gstM(x.txval)}</td><td class="r">${gstM(x.camt)}</td><td class="r">${gstM(x.samt)}</td><td class="r">0.00</td></tr>`).join('')).join('');
  const only = r.b2b_exempt_only.length ? `<p class="small muted">Bills to customers with a GSTIN that had only exempt goods are not invoices of this table: their value is in
    table 8 (intra-state supplies to registered person): ${r.b2b_exempt_only.map((x) => `${esc(x.inum)} (${esc(x.name)}, ${esc(inr(x.val))})`).join(', ')}.</p>` : '';
  return `${secHead('b2b', '4A, 4B, 6B, 6C - B2B, SEZ, DE Invoices', 'b2b|b2b,sez,de', 'Bills to customers with a GSTIN. On the portal: Add record, one invoice at a time; under "Item details" fill the line of each rate (the portal works the tax out: check it is the same).')}
    <div class="tablewrap"><table class="gst-t">${th([['Recipient GSTIN/UIN'], ['Recipient name'], ['Invoice no.'], ['Invoice date'], ['Total invoice value (₹)', 1],
    ['Place of supply'], ['Reverse charge'], ['Invoice type'], ['Rate (%)', 1], ['Taxable value (₹)', 1], ['Central tax (₹)', 1], ['State/UT tax (₹)', 1], ['Cess (₹)', 1]])}${rows}</table></div>${only}</section>`;
}

function b2csHtml(r) {
  const rows = r.b2cs.map((x) => `<tr><td>${gstCp(r.pos_text)}</td><td class="r">${gstCp(String(x.rt))}</td><td class="r">${gstM(x.txval)}</td>
    <td class="r">${gstM(x.camt)}</td><td class="r">${gstM(x.samt)}</td><td class="r">0.00</td><td>Intra-State</td></tr>`).join('');
  return `${secHead('b2cs', '7 - B2C (Others)', 'b2cs|b2cs', 'Counter and online bills of customers without a GSTIN, taxable goods, after this month\'s returns. On the portal: Add details, one line per rate: Place of supply, Rate, Taxable value.')}
    <div class="tablewrap"><table class="gst-t">${th([['Place of supply'], ['Rate (%)', 1], ['Taxable value (₹)', 1], ['Central tax (₹)', 1], ['State/UT tax (₹)', 1], ['Cess (₹)', 1], ['Supply type']])}${rows}</table></div></section>`;
}

function nilHtml(r) {
  const by = Object.fromEntries(r.nil.map((x) => [x.sply_ty, x]));
  const order = ['INTRB2B', 'INTRB2C', 'INTRAB2B', 'INTRAB2C'];          // the portal's order of the four rows
  const rows = order.map((k) => by[k]).map((x) => `<tr><td>${esc(x.portal_label)}</td><td class="r">${gstM(x.nil)}</td><td class="r">${gstM(x.expt)}</td><td class="r">${gstM(x.ngsup)}</td></tr>`).join('');
  return `${secHead('nil', '8A, 8B, 8C, 8D - Nil Rated Supplies', 'nil|exemp', 'Fresh vegetables, fruits and other exempt goods go to <b>Exempted</b>; goods at 0 % to <b>Nil rated</b>; goods outside GST to <b>Non-GST</b>. After this month\'s returns.')}
    <div class="tablewrap"><table class="gst-t">${th([['Description'], ['Nil rated supplies (₹)', 1], ['Exempted (other than nil rated/non-GST supply) (₹)', 1], ['Non-GST supplies (₹)', 1]])}${rows}</table></div></section>`;
}

function cdnrHtml(r) {
  const rows = r.cdnr.map((n) => n.rates.map((x, i) => `<tr>${i === 0 ? `<td rowspan="${n.rates.length}">${gstCp(n.ctin)}</td><td rowspan="${n.rates.length}">${esc(n.name)}</td>
      <td rowspan="${n.rates.length}">${gstCp(n.nt_num)}<div class="small muted">bill ${esc(n.bill_no)} of ${esc(gstDate(n.bill_date))}</div></td>
      <td rowspan="${n.rates.length}">${gstCp(gstDate(n.nt_dt))}</td><td rowspan="${n.rates.length}">Credit note</td><td class="r" rowspan="${n.rates.length}">${gstM(n.val)}</td>
      <td rowspan="${n.rates.length}">${gstCp(r.pos_text)}</td><td rowspan="${n.rates.length}">No</td><td rowspan="${n.rates.length}">Regular B2B</td>` : ''}
      <td class="r">${gstCp(String(x.rt))}</td><td class="r">${gstM(x.txval)}</td><td class="r">${gstM(x.camt)}</td><td class="r">${gstM(x.samt)}</td><td class="r">0.00</td></tr>`).join('')).join('');
  return `${secHead('cdnr', '9B - Credit / Debit Notes (Registered)', 'cdnr|cdnr', 'Returns on bills of customers with a GSTIN. The note value is the whole return; its taxable goods are the lines by rate (exempt goods in it are taken off table 8).')}
    <div class="tablewrap"><table class="gst-t">${th([['Recipient GSTIN/UIN'], ['Recipient name'], ['Note no.'], ['Note date'], ['Note type'], ['Note value (₹)', 1], ['Place of supply'],
    ['Reverse charge'], ['Note supply type'], ['Rate (%)', 1], ['Taxable value (₹)', 1], ['Central tax (₹)', 1], ['State/UT tax (₹)', 1], ['Cess (₹)', 1]])}${rows}</table></div></section>`;
}

function hsnHtml(r) {
  const table = (rows, kind) => (rows.length ? `<div class="tablewrap"><table class="gst-t">${th([['Sr. no.'], ['HSN'], ['Description'], ['Description as in bills'], ['UQC'],
    ['Total quantity', 1], ['Total taxable value (₹)', 1], ['Rate (%)', 1], ['Integrated tax (₹)', 1], ['Central tax (₹)', 1], ['State/UT tax (₹)', 1], ['Cess (₹)', 1]])}
    ${rows.map((h) => `<tr class="${h.problem ? 'gst-bad' : ''}"><td>${h.num}</td><td>${h.hsn ? gstCp(h.hsn) : '<span class="bad">none</span>'}${h.problem ? `<div class="small bad">${esc(h.problem)}: fix it above; it stays out of the JSON till then</div>` : ''}</td>
      <td class="small">${esc(h.desc)}</td><td>${h.user_desc ? gstCp(h.user_desc) : ''}</td><td>${gstCp(h.uqc)}</td><td class="r">${gstCp(String(h.qty))}</td>
      <td class="r">${gstM(h.txval)}</td><td class="r">${gstCp(String(h.rt))}</td><td class="r">0.00</td><td class="r">${gstM(h.camt)}</td><td class="r">${gstM(h.samt)}</td><td class="r">0.00</td></tr>`).join('')}</table></div>`
    : `<p class="muted small">No ${kind} sales this month.</p>`);
  return `${secHead('hsn', '12 - HSN-wise summary of outward supplies', '', 'Every product sold, by HSN code, unit and GST rate, after returns; non-GST goods are left out. The portal has two tabs: <b>B2B Supplies</b> (bills with the customer\'s GSTIN) and <b>B2C Supplies</b> (all other bills).')}
    <div class="gst-sub"><h3>B2B Supplies</h3><button type="button" data-rows="hsn_b2b|hsn(b2b)">${ico('copy')} Copy rows (Excel)</button></div>${table(r.hsn_b2b, 'B2B')}
    <div class="gst-sub"><h3>B2C Supplies</h3><button type="button" data-rows="hsn_b2c|hsn(b2c)">${ico('copy')} Copy rows (Excel)</button></div>${table(r.hsn_b2c, 'B2C')}
    <p class="small muted">HSN digits the GST portal asks of the shop: <select id="ghsnd" style="width:auto">
      <option value="4" ${r.prefs.hsn_digits === 4 ? 'selected' : ''}>4 digits (turnover up to ₹5 crore a year)</option>
      <option value="6" ${r.prefs.hsn_digits === 6 ? 'selected' : ''}>6 digits (turnover above ₹5 crore)</option></select></p></section>`;
}

function docsHtml(r) {
  const rows = r.docs.map((d) => `<tr><td>${esc(d.doc_typ)}</td><td>${gstCp(d.from)}</td><td>${gstCp(d.to)}</td><td class="r">${gstCp(String(d.totnum))}</td>
    <td class="r">${gstCp(String(d.cancel))}</td><td class="r">${d.net_issue}</td></tr>`).join('');
  return `${secHead('docs', '13 - Documents Issued', 'docs|docs', 'Bill numbers and credit note numbers of the month, each series (counter) on its own line. A number missing in a series is counted as cancelled.')}
    <div class="tablewrap"><table class="gst-t">${th([['Nature of document'], ['Sr. no. from'], ['Sr. no. to'], ['Total number', 1], ['Cancelled', 1], ['Net issued', 1]])}${rows}</table></div></section>`;
}

// what the portal's "Generate GSTR-1 Summary" should show after the upload
function summaryHtml(r) {
  const t = r.totals;
  const line = (label, n, value, tx) => `<tr><td>${esc(label)}</td><td class="r">${n}</td><td class="r">${gstAmt(value)}</td><td class="r">0.00</td>
    <td class="r">${tx ? gstAmt(tx[0]) : '–'}</td><td class="r">${tx ? gstAmt(tx[1]) : '–'}</td><td class="r">${tx ? '0.00' : '–'}</td></tr>`;
  return `<section class="gst-sec" id="gs-sum"><div class="gst-sec-h"><h2>GSTR-1 summary</h2></div>
    <p class="small muted gst-note">After the upload, the portal's "Generate GSTR-1 Summary" should show these figures.</p>
    <div class="tablewrap"><table class="gst-t">${th([['Description'], ['Records', 1], ['Value (₹)', 1], ['Integrated tax (₹)', 1], ['Central tax (₹)', 1], ['State/UT tax (₹)', 1], ['Cess (₹)', 1]])}
    ${line('4A, 4B, 6B, 6C - B2B, SEZ, DE Invoices (taxable value)', t.b2b.count, t.b2b.txval, [t.b2b.camt, t.b2b.samt])}
    ${line('7 - B2C (Others)', t.b2cs.count, t.b2cs.txval, [t.b2cs.camt, t.b2cs.samt])}
    ${line('8A, 8B, 8C, 8D - Nil Rated Supplies', r.nil.filter((x) => x.nil || x.expt || x.ngsup).length, t.nil.nil + t.nil.expt + t.nil.ngsup, null)}
    ${line('9B - Credit / Debit Notes (Registered) (taxable value)', t.cdnr.count, t.cdnr.txval, [t.cdnr.camt, t.cdnr.samt])}
    ${line('12 - HSN summary, B2B Supplies', t.hsn_b2b.count, t.hsn_b2b.txval, [t.hsn_b2b.camt, t.hsn_b2b.samt])}
    ${line('12 - HSN summary, B2C Supplies', t.hsn_b2c.count, t.hsn_b2c.txval, [t.hsn_b2c.camt, t.hsn_b2c.samt])}
    <tr><td>13 - Documents Issued (net issued)</td><td class="r">${t.docs.count}</td><td class="r">${t.docs.net}</td><td colspan="4"></td></tr>
    <tr class="tot"><td>Total liability (outward supplies other than reverse charge)</td><td></td><td class="r">${gstM(t.liability.txval)}</td><td class="r">0.00</td>
      <td class="r">${gstM(t.liability.camt)}</td><td class="r">${gstM(t.liability.samt)}</td><td class="r">0.00</td></tr></table></div></section>`;
}

// ------------------------------------------------------------------ things to fix before filing
// Products without a good HSN code, or billed while their GST type was "Not set yet". The server suggests a code (and
// "Exempt" for fresh vegetables and fruits) from the product's name and shelf; the owner checks the ticked rows and saves
// them all at once.
function warningsHtml(r) {
  if (!r.warnings.length) return '';
  const locked = !!r.filed;
  const rateOpts = [5, 12, 18, 28, 40, 3, 0.25].map((x) => `<option value="taxable:${x}">Taxable ${x} % (new bills)</option>`).join('');
  const who = (x) => `${esc(x.name)}${x.cat ? `<div class="small muted">${esc(x.cat)}</div>` : ''}`;
  const tick = (kind, x, on) => (locked ? '' : `<td class="tk"><input type="checkbox" data-tick="${kind}" data-id="${x.item_id}"${on ? ' checked' : ''} aria-label="Save ${esc(x.name)}"></td>`);
  const item = (w, x) => {
    if (w.kind === 'hsn') {
      const v = x.suggest || '';
      return `<tr>${tick('hsn', x, !!v)}<td>${who(x)}</td><td>${x.hsn ? esc(x.hsn) : '<span class="muted">none</span>'}</td><td class="small">${esc(x.problem)}</td><td class="r">${esc(inr(x.amount))}</td>
        ${locked ? '' : `<td class="gst-fixcell"><input class="gst-hsn" data-hsn="${x.item_id}" data-name="${esc(x.name)}" value="${esc(v)}" placeholder="HSN code, or type: tomato" autocomplete="off">
          <div class="small hsn-help" data-help="${x.item_id}"${v ? ` title="${esc(x.suggest_name || '')}"` : ''}>${v ? `<span class="muted">Suggested:</span> <span class="ok">${esc(x.suggest_name || '')}</span>` : ''}</div><div class="hsn-pick" data-pick="${x.item_id}" hidden></div></td>`}</tr>`;
    }
    if (w.kind === 'unset') {
      const opt = (v, label) => `<option value="${v}"${x.suggest === v ? ' selected' : ''}>${label}</option>`;
      return `<tr>${tick('cls', x, !!x.suggest)}<td>${who(x)}</td><td class="r">${esc(inr(x.amount))}</td>${locked ? '' : `<td><select data-cls="${x.item_id}" data-name="${esc(x.name)}">
        <option value="">Choose…</option>${opt('exempt', 'Exempt (fresh vegetables, fruits, milk…)')}${opt('nil', 'Nil-rated (0 %)')}${opt('nongst', 'Non-GST (outside GST)')}${rateOpts}</select>
        ${x.suggest ? '<div class="small muted">Suggested: fresh produce</div>' : ''}</td>`}</tr>`;
    }
    return `<tr><td>${who(x)}</td><td class="r">${esc(inr(x.amount))}</td><td>${x.rate ? `now ${esc(Number(x.rate))} %` : ''}</td></tr>`;
  };
  const all = (kind, on) => (locked ? '' : `<th class="tk"><input type="checkbox" data-all="${kind}"${on ? ' checked' : ''} aria-label="Tick all"></th>`);
  const head = (w) => {
    const some = (w.items || []).some((x) => !!x.suggest);
    if (w.kind === 'hsn') return `<tr>${all('hsn', some)}<th>Product</th><th>HSN now</th><th>Problem</th><th class="r">Sales (₹)</th>${locked ? '' : '<th>HSN to save</th>'}</tr>`;
    if (w.kind === 'unset') return `<tr>${all('cls', some)}<th>Product</th><th class="r">Sales (₹)</th>${locked ? '' : '<th>GST type to save</th>'}</tr>`;
    return th([['Product'], ['Sales (₹)', 1], ['GST now']]);
  };
  const bulk = (w, stick) => {
    if (locked || !['hsn', 'unset'].includes(w.kind) || !(w.items || []).length) return '';
    const kind = w.kind === 'hsn' ? 'hsn' : 'cls';
    const n = w.items.filter((x) => !!x.suggest).length;
    const tip = w.kind === 'hsn'
      ? 'Codes are suggested from the product name and shelf. Check each one: change a wrong code (type a word or the code and pick from the list), untick what you are not sure of.'
      : 'Fresh vegetables and fruits are set to Exempt. Choose the type for the rest, or untick them.';
    return `<div class="gst-bulk${stick ? ' stick' : ''}"><button type="button" class="primary" data-saveall="${kind}">${ico('check')}<span>Save ticked (<span data-n="${kind}">${n}</span>)</span></button>${stick ? '' : `<span class="small muted">${tip}</span>`}</div>`;
  };
  return `<section class="gst-warn"><h2>${ico('alert')} Fix before filing</h2>${locked ? '<p class="small">This month is marked filed. Mark it as not filed to change it.</p>' : ''}
    ${r.warnings.map((w) => `<div class="gst-w ${w.level}"><b>${esc(w.title)}</b><p class="small">${esc(w.text)}</p>
      ${w.items && w.items.length ? `${bulk(w)}<div class="tablewrap"><table class="gst-t">${head(w)}${w.items.map((x) => item(w, x)).join('')}</table></div>${w.items.length > 15 ? bulk(w, true) : ''}` : ''}</div>`).join('')}</section>`;
}

function wireFixes(box, r) {
  const month = r.period.month;
  const count = (kind) => { const n = $$(`[data-tick="${kind}"]:checked`, box).length; $$(`[data-n="${kind}"]`, box).forEach((el) => { el.textContent = n; }); };
  const tickOf = (kind, id) => $(`[data-tick="${kind}"][data-id="${id}"]`, box);
  // the HSN search opens when a box is first used: no request per row when the page loads
  $$('[data-hsn]', box).forEach((input) => {
    const id = input.dataset.hsn;
    const mark = () => { const t = tickOf('hsn', id); if (t) { t.checked = !!input.value.trim(); count('hsn'); } };
    let ready = false;
    input.addEventListener('focus', () => {
      if (ready) return;
      ready = true;
      hsnPicker(input, $(`[data-help="${id}"]`, box), $(`[data-pick="${id}"]`, box), () => input.dataset.name, mark);
    });
    input.addEventListener('input', mark);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  });
  $$('[data-cls]', box).forEach((sel) => sel.addEventListener('change', () => {
    const t = tickOf('cls', sel.dataset.cls);
    if (t) { t.checked = !!sel.value; count('cls'); }
  }));
  $$('[data-tick]', box).forEach((t) => t.addEventListener('change', () => count(t.dataset.tick)));
  $$('[data-all]', box).forEach((a) => a.addEventListener('change', () => {
    const kind = a.dataset.all;
    $$(`[data-tick="${kind}"]`, box).forEach((t) => {
      const v = kind === 'hsn' ? $(`[data-hsn="${t.dataset.id}"]`, box).value.trim() : $(`[data-cls="${t.dataset.id}"]`, box).value;
      t.checked = a.checked && !!v;                              // only rows with something to save
    });
    count(kind);
  }));
  $$('[data-saveall]', box).forEach((b) => b.addEventListener('click', () => {
    const kind = b.dataset.saveall;
    const ids = $$(`[data-tick="${kind}"]:checked`, box).map((t) => t.dataset.id);
    if (!ids.length) { toast('Tick the products to save.', true); return; }
    const items = [];
    for (const id of ids) {
      if (kind === 'hsn') {
        const input = $(`[data-hsn="${id}"]`, box);
        const code = input.value.trim();
        if (!/^\d{4,8}$/.test(code)) { toast(`${input.dataset.name}: pick the HSN code from the list (4 to 8 digits).`, true); input.focus(); return; }
        items.push({ item_id: Number(id), hsn: code });
      } else {
        const sel = $(`[data-cls="${id}"]`, box);
        if (!sel.value) { toast(`${sel.dataset.name}: choose the GST type.`, true); sel.focus(); return; }
        const [cls, rate] = sel.value.split(':');
        items.push({ item_id: Number(id), tax_class: cls, ...(rate ? { gst_rate: rate } : {}) });
      }
    }
    const taxable = items.filter((x) => x.tax_class === 'taxable').length;
    if (taxable && !confirm(`${taxable === 1 ? 'This product' : `${taxable} products`} will carry GST on new bills. This month's bills stay as billed (without GST). Go ahead?`)) return;
    submitting(b, async () => {
      const res = await api('/gst/fix-many', { method: 'POST', body: { month, items } });
      toast(res.count === 1 ? `Saved: ${res.changes.join(', ')}` : `Saved ${res.count} products`);
      route();
    });
  }));
}

function markFiledDialog(p) {
  const d = modal(`<h3>GSTR-1 for ${esc(p.label)} filed</h3>
    <p class="small muted">After filing on the GST portal, the portal shows an acknowledgement number (ARN). Type it here to keep it with the month. The reminder stops.</p>
    <form><label>ARN (optional)</label><input name="arn" maxlength="20" autocomplete="off" placeholder="e.g. AA3312260123456" style="text-transform:uppercase">
      <div class="actions"><button type="button" data-close>Cancel</button><button class="primary">Mark as filed</button></div></form>`);
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    submitting($('button.primary', d), async () => {
      await api('/gst/filed', { method: 'POST', body: { month: p.month, arn: e.target.arn.value.trim().toUpperCase() } });
      App.gstRm = null;
      d.close('ok');
      toast(`GSTR-1 for ${p.label} marked filed.`);
      route();
    });
  });
}

// ------------------------------------------------------------------ GSTR-3B tab
function gstr3bHtml(r) {
  const g = r.gstr3b;
  const cell = (v) => (v === null || v === undefined ? '<td class="r muted">–</td>' : `<td class="r">${gstM(v)}</td>`);
  const t31 = g.t31.map((x) => `<tr><td>${esc(x.label)}${x.note ? `<div class="small muted">${esc(x.note)}</div>` : ''}</td>${cell(x.txval)}${cell(x.iamt)}${cell(x.camt)}${cell(x.samt)}${cell(x.csamt)}</tr>`).join('');
  const itc = g.itc_estimate;
  const buys = g.purchases.length ? `<div class="tablewrap"><table class="gst-t">${th([['Supplier'], ['GSTIN'], ['Bill no.'], ['Bill date'], ['Bill total (₹)', 1], ['Taxable goods (₹)', 1], ['GST in it, about (₹)', 1]])}
    ${g.purchases.map((x) => `<tr><td>${esc(x.supplier)}</td><td>${gstCp(x.gstin)}</td><td>${esc(x.bill_ref || '')}</td><td>${esc(x.bill_date ? gstDate(x.bill_date) : '')}</td>
      <td class="r">${gstAmt(x.total)}</td><td class="r">${gstAmt(x.taxable_amt)}</td><td class="r">${gstAmt(x.itc_est)}</td></tr>`).join('')}</table></div>`
    : '<p class="muted small">No purchase bills from suppliers with a GSTIN saved for this month (Purchases).</p>';
  const payItc = itc.camt + itc.samt;
  return `<p class="gst-quick">GSTR-3B is due on the 20th. File GSTR-1 first: the portal fills table 3.1 of GSTR-3B from it (a change is made through GSTR-1A, not in GSTR-3B).
    Take the input tax credit (table 4) from <b>GSTR-2B</b> on the portal; the purchase bills below are to check it.</p>
    <section class="gst-sec"><div class="gst-sec-h"><h2>3.1 Details of outward supplies and inward supplies liable to reverse charge</h2></div>
    <div class="tablewrap"><table class="gst-t">${th([['Nature of supplies'], ['Total taxable value (₹)', 1], ['Integrated tax (₹)', 1], ['Central tax (₹)', 1], ['State/UT tax (₹)', 1], ['Cess (₹)', 1]])}${t31}</table></div></section>
    <section class="gst-sec"><div class="gst-sec-h"><h2>3.2 Inter-state supplies to unregistered persons, composition taxable persons and UIN holders</h2></div>
    <p class="small">Nothing: every sale is within Tamil Nadu.</p></section>
    <section class="gst-sec"><div class="gst-sec-h"><h2>4. Eligible ITC</h2></div>
    <p class="small">Use the figures of <b>GSTR-2B</b> for ${esc(r.period.label)} (portal: Returns Dashboard → GSTR-2B). From the purchase bills saved here the GST paid is about
      <b>${esc(inr(itc.camt))}</b> central tax and <b>${esc(inr(itc.samt))}</b> state tax (${gstCount(itc.from_bills, 'bill', 'bills')} from suppliers with a GSTIN).
      A bill missing in GSTR-2B gives no credit this month: ask the supplier to file it.</p>${buys}</section>
    <section class="gst-sec"><div class="gst-sec-h"><h2>5. Values of exempt, nil-rated and non-GST inward supplies</h2></div>
    <div class="tablewrap"><table class="gst-t">${th([['Nature of supplies'], ['Inter-State supplies (₹)', 1], ['Intra-State supplies (₹)', 1]])}
      <tr><td>From a supplier under composition scheme, Exempt and Nil rated supply</td><td class="r">${gstM(g.t5.inter_exempt)}</td><td class="r">${gstM(g.t5.intra_exempt)}</td></tr>
      <tr><td>Non GST supply</td><td class="r">${gstM(g.t5.inter_nongst)}</td><td class="r">${gstM(g.t5.intra_nongst)}</td></tr></table></div>
    <p class="small muted">From the purchase bills saved here: goods set as exempt, nil-rated (fresh vegetables, fruits…) and non-GST.</p></section>
    <section class="gst-sec"><div class="gst-sec-h"><h2>6.1 Payment of tax</h2></div>
    <div class="tablewrap"><table class="gst-t">${th([['Description'], ['Central tax (₹)', 1], ['State/UT tax (₹)', 1]])}
      <tr><td>Tax payable (from GSTR-1)</td><td class="r">${gstM(g.payable.camt)}</td><td class="r">${gstM(g.payable.samt)}</td></tr>
      <tr><td>Input tax credit (about, from the purchase bills: use GSTR-2B)</td><td class="r">${gstAmt(itc.camt)}</td><td class="r">${gstAmt(itc.samt)}</td></tr>
      <tr class="tot"><td>To pay in cash (about)</td><td class="r">${gstAmt(Math.max(0, g.payable.camt - itc.camt))}</td><td class="r">${gstAmt(Math.max(0, g.payable.samt - itc.samt))}</td></tr></table></div>
    <p class="small muted">${payItc > g.payable.camt + g.payable.samt ? 'Credit is more than the tax: the rest stays in the electronic credit ledger for next month.' : 'Pay by creating a challan (PMT-06) on the portal, or from the cash ledger, before filing GSTR-3B.'}</p></section>`;
}

// ------------------------------------------------------------------ How to file tab
function howHtml(r) {
  const p = r.period;
  return `<section class="gst-sec gst-how"><h2>Filing GSTR-1 for ${esc(p.label)}</h2>
    <p>Last date: <b>${esc(gstDate(p.due))}</b>. The shop's own target: before <b>${esc(gstDate(p.remind))}</b>. A reminder shows here from the 1st of every month until the month is marked filed${App.settings.shop_email ? ', and an email goes to the shop\'s email on the 1st, 6th and 9th' : ''}.</p>
    <h3>The quick way: upload the file</h3><ol>
      <li>Reports → GST returns → GSTR-1. Fix anything listed under <b>Fix before filing</b>.</li>
      <li>Press <b>JSON for the GST portal</b>. The file is saved in Downloads (returns_…_R1_${esc(r.gstin)}_offline.json).</li>
      <li>On <b>gst.gov.in</b>: Login → Services → Returns → Returns Dashboard → Financial year <b>${esc(p.fy)}</b>, period <b>${esc(GST_MONTHS[Number(p.month.slice(5, 7)) - 1])}</b> → Search.</li>
      <li>In the GSTR-1 box press <b>Prepare Offline</b> → Upload → Choose File → pick the JSON file. Wait till the status is <b>Processed</b> (a few minutes; press Refresh).
        If it says "Processed with error", open the error report, fix the product here, download the JSON again and upload it again.</li>
      <li>Back on the Returns Dashboard press <b>Prepare Online</b> in the GSTR-1 box. The tiles now show the same counts as this screen.</li>
      <li>Press <b>Generate GSTR-1 Summary</b> and check it with the <b>GSTR-1 summary</b> at the bottom of the GSTR-1 tab here.</li>
      <li>Tick the declaration, choose the authorised signatory, and file with <b>EVC</b> (OTP on the registered mobile) or <b>DSC</b>.</li>
      <li>Copy the ARN the portal shows, press <b>Mark as filed</b> here and paste it. The reminder stops.</li></ol>
    <h3>Typing it on the portal yourself</h3>
    <p>Prepare Online → open each tile with records (the GSTR-1 tab here lists the same tiles in the same order) → Add record. Click any value in the tables here to copy it and paste it in the same box on the portal. A value you copied turns green.</p>
    <h3>With the GST Offline Tool</h3>
    <p>Press <b>Excel (GST Offline Tool)</b>. In the Offline Tool: New → GSTR-1 → Import files → Import Excel → choose the file → Generate JSON file to upload, and upload that file on the portal as above.
      "Copy rows (Excel)" on each table copies its rows to paste into your own copy of the template (cell A5 of the same sheet).</p>
    <h3>Where each sale goes</h3><ul>
      <li>Bill of a customer with a GSTIN (Customers → GSTIN) → <b>4A B2B</b> (taxable goods, one line per GST rate). Add the GSTIN before billing: the bill keeps the GSTIN it was made with.</li>
      <li>Every other bill, taxable goods → <b>7 B2C (Others)</b>, one line per GST rate.</li>
      <li>Fresh vegetables, fruits and other exempt goods → <b>8 Exempted</b>; 0 % goods → <b>8 Nil rated</b>; goods outside GST → <b>8 Non-GST</b>. Set the GST type of each product (Products → GST type).</li>
      <li>Returns on bills with a GSTIN → <b>9B Credit notes (Registered)</b>; other returns are taken off tables 7 and 8 in the month of the return.</li>
      <li>Every product by HSN, unit and rate → <b>12 HSN summary</b>, B2B and B2C apart. Set the HSN of each product (Products → HSN; type a word to find the code).</li>
      <li>Bill numbers and credit note numbers → <b>13 Documents issued</b>.</li></ul></section>`;
}

// ------------------------------------------------------------------ the reminder: a bar on every screen (not the billing screen) and a dot on Reports
async function gstReminder() {
  if (App.gstRm && Date.now() - App.gstRm.at < 5 * 60000) return App.gstRm.data;
  const data = await api('/gst/reminder').catch(() => null);
  App.gstRm = { at: Date.now(), data };
  return data;
}
async function gstBar(target) {
  if (!can('reports')) return;
  const rm = await gstReminder();
  const main = $('#main');
  if (!main) return;
  const old = $('.gst-bar', main);
  if (old) old.remove();
  const due = rm && rm.reminder && !rm.reminder.filed ? rm.reminder : null;
  const dot = $('.nav a[data-r="reports"] .badge');
  if (dot) dot.innerHTML = due ? `<span class="dot bad-dot" title="${esc(rm.text)}"></span>` : '';
  if (!due || target === 'bill' || (target === 'reports' && hashParam('view') === 'gst')) return;
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  if (due.stage === 'soon' && localStorage.getItem('mpc_gst_bar') === `${due.month}:${today}`) return;     // hidden for today
  main.insertAdjacentHTML('afterbegin', `<div class="gst-bar ${due.stage}" role="status">${ico('bell')}<span>${esc(rm.text)}</span>
    <a class="btn" href="#/reports?view=gst&month=${due.month}">Open GST returns</a>
    ${due.stage === 'soon' ? '<button type="button" class="gst-x" aria-label="Hide for today" title="Hide for today">×</button>' : ''}</div>`);
  const x = $('.gst-bar .gst-x', main);
  if (x) x.addEventListener('click', () => { localStorage.setItem('mpc_gst_bar', `${due.month}:${today}`); $('.gst-bar', main).remove(); });
}
