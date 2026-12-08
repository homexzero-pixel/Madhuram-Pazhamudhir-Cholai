'use strict';
// GST returns: customer GSTIN on the bill, every sale and return put in its GSTR-1 table, the GST portal's JSON, the
// Offline Tool's Excel, fixes from the GST screen, "filed", and the reminder before the 9th.
process.env.NODE_ENV = 'test';
process.env.MPC_NO_AUTOSTART = '1';
process.env.MAIL_PROVIDER = 'test';
process.env.BACKUP_DIR = require('path').join(require('os').tmpdir(), `mpc_backup_gst_${process.pid}`);
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const zlib = require('zlib');
const db = require('../src/db');
const gst = require('../src/gst');
const { nowIST } = require('../src/money');
const { createApp } = require('../server');

let base;
let server;
class Browser {
  constructor() { this.cookie = ''; }
  async call(method, path, body) {
    const res = await fetch(base + path, { method, headers: { Origin: base, Cookie: this.cookie,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') && !path.includes('.json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  }
  get(p) { return this.call('GET', p); }
  post(p, b) { return this.call('POST', p, b ?? {}); }
}
const uuid = () => crypto.randomUUID();
const owner = new Browser();
const cashier = new Browser();
const today = nowIST().slice(0, 10);
const month = today.slice(0, 7);
const dmy = `${today.slice(8, 10)}-${today.slice(5, 7)}-${today.slice(0, 4)}`;
const P = (v) => Math.round(Number(v) * 100);           // rupees from the database → paise
const hotelGstin = `33AABCH1234K1Z${gst.gstinCheckChar('33AABCH1234K1Z')}`;
const it = {};
let hotel;
let b2bBill;
let b2cBill;

// the .xlsx is a zip: read its files (our writer puts the sizes in each local header)
function unzip(buf) {
  const files = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8);
    const size = buf.readUInt32LE(i + 18);
    const nlen = buf.readUInt16LE(i + 26);
    const xlen = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nlen).toString('utf8');
    const data = buf.subarray(i + 30 + nlen + xlen, i + 30 + nlen + xlen + size);
    files[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    i += 30 + nlen + xlen + size;
  }
  return files;
}

test.before(async () => {
  if (!/test/.test(process.env.DB_NAME || '')) throw new Error('DB_NAME must be a test database.');
  for (const t of (await db.query('SHOW TABLES')).map((r) => Object.values(r)[0])) await db.query(`DROP TABLE \`${t}\``);
  await db.migrate();
  require('../src/settings').reset();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await owner.post('/api/setup', { username: 'owner', password: 'owner-pass-1', pin: '4321', name: 'Raja' });
  await owner.post('/api/users', { username: 'priya', name: 'Priya', role: 'cashier', password: 'cash-pass-1' });
  await owner.post('/api/users', { username: 'kumar', name: 'Kumar', role: 'manager', password: 'mgr-pass-1', pin: '2468' });
  await cashier.post('/api/login', { username: 'priya', password: 'cash-pass-1' });
  await owner.post('/api/settings', { shop_email: 'shop@example.com' });
  const add = async (key, body) => {
    const r = await owner.post('/api/products', body);
    assert.equal(r.data.ok, true, JSON.stringify(r.data));
    it[key] = r.data.item;
  };
  await add('rice', { name: 'Ponni rice 1 kg', price: '75', mrp: '80', gst_rate: '5', tax_class: 'taxable', hsn: '1006', barcode: '201' });
  await add('soap', { name: 'Bath soap 100 g', price: '59', mrp: '62', gst_rate: '18', tax_class: 'taxable', hsn: '3401', barcode: '202' });
  await add('tomato', { name: 'Tomato', unit: 'kg', price: '40', gst_rate: '0', tax_class: 'exempt', hsn: '0702', plu: '301' });
  await add('mystery', { name: 'Mixture packet', price: '20', barcode: '204' });                      // GST type not set yet, no HSN
  await add('card', { name: 'Gift card', price: '100', gst_rate: '0', tax_class: 'nongst', barcode: '205' });
  await cashier.post('/api/shift/open', { counter: 'Counter 1', float: '1000' });
});
test.after(async () => { server.close(); await db.end(); });

test('GSTIN and HSN are checked as the GST portal checks them', async () => {
  assert.equal(gst.gstinProblem('33BCDPA6967J1ZJ'), null);
  assert.equal(gst.gstinProblem(hotelGstin), null);
  assert.match(gst.gstinProblem('33BCDPA6967J1ZK'), /not a valid GSTIN/);
  assert.match(gst.gstinProblem('33BCDPA6967'), /15 letters/);
  assert.match(gst.gstinProblem('3XBCDPA6967J1ZJ'), /not a GSTIN/);
  assert.equal(gst.hsnProblem('0702'), null);
  assert.match(gst.hsnProblem('07'), /at least 4 digits/);
  assert.match(gst.hsnProblem('1234'), /HSN list/);
  assert.match(gst.hsnProblem('0702', 6), /at least 6 digits/);
  assert.equal(gst.hsnSearch('tomato')[0].hsn, '0702');
  assert.equal(gst.hsnSearch('rice')[0].hsn, '1006');
  assert.ok(!gst.hsnSearch('rice').some((x) => /LIQUORICE/i.test(x.name)), 'word starts only');
  // the product form refuses an HSN the portal would not take, and keeps one already saved
  let r = await owner.post('/api/products', { name: 'Bad HSN', price: '10', tax_class: 'exempt', hsn: '1234' });
  assert.match(r.data.error, /HSN 1234: Not in the GST portal's HSN list/);
  r = await owner.post('/api/products', { name: 'Short HSN', price: '10', tax_class: 'exempt', hsn: '07' });
  assert.match(r.data.error, /at least 4 digits/);
  await db.query("UPDATE items SET hsn='1234' WHERE id=?", [it.card.id]);           // an old product imported with a wrong code
  r = await owner.post('/api/products', { ...it.card, id: it.card.id, price: '100', hsn: '1234', codes: ['205'] });
  assert.equal(r.data.ok, true, 'an unchanged HSN does not block other edits');
  await db.query("UPDATE items SET hsn='' WHERE id=?", [it.card.id]);
  // a customer's GSTIN
  assert.match((await owner.post('/api/customers', { name: 'Hotel Saravana', phone: '9840000001', gstin: '33AABCH1234K1ZA' })).data.error, /not a valid GSTIN/);
  assert.match((await owner.post('/api/customers', { name: 'Ourselves', phone: '9840000002', gstin: '33bcdpa6967j1zj' })).data.error, /shop's own GSTIN/);
  r = await cashier.post('/api/customers', { name: 'Hotel Saravana', phone: '9840000001', gstin: ` ${hotelGstin.toLowerCase()} ` });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  hotel = r.data.id;
  const list = (await owner.get('/api/customers?q=Saravana')).data;
  assert.equal((list.customers || list.list || []).find((c) => c.id === hotel).gstin, hotelGstin);
});

test('bills: a GSTIN customer\'s bill keeps the GSTIN, every line keeps its HSN and GST type', async () => {
  let r = await cashier.post('/api/checkout', { uuid: uuid(), counter: 'Counter 1',
    lines: [{ id: it.rice.id, qty: 2 }, { id: it.tomato.id, qty: '1.5' }, { id: it.mystery.id, qty: 1 }], payments: [{ method: 'cash', amount: '230' }] });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  b2cBill = r.data.bill;
  assert.equal(b2cBill.buyer_gstin, '');
  r = await cashier.post('/api/checkout', { uuid: uuid(), counter: 'Counter 1',
    lines: [{ id: it.soap.id, qty: 1 }, { id: it.card.id, qty: 1 }], payments: [{ method: 'upi', amount: '159' }] });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  r = await cashier.post('/api/checkout', { uuid: uuid(), counter: 'Counter 1', customer: { id: hotel },
    lines: [{ id: it.rice.id, qty: 10 }, { id: it.soap.id, qty: 2 }, { id: it.tomato.id, qty: 2 }], payments: [{ method: 'cash', amount: '948' }] });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  b2bBill = r.data.bill;
  assert.equal(b2bBill.buyer_gstin, hotelGstin);
  assert.equal(b2bBill.buyer_name, 'Hotel Saravana');
  assert.equal((await cashier.get(`/api/bills/${b2bBill.id}`)).data.bill.buyer_gstin, hotelGstin);
  const lines = await db.query('SELECT item_id, hsn, tax_class FROM sale_lines WHERE sale_id=? ORDER BY id', [b2bBill.id]);
  assert.deepEqual(lines.map((l) => [l.hsn, l.tax_class]), [['1006', 'taxable'], ['3401', 'taxable'], ['0702', 'exempt']]);
  // a later change of the customer's GSTIN does not change a bill already given
  await owner.post('/api/customers', { id: hotel, name: 'Hotel Saravana', phone: '9840000001', gstin: '' });
  assert.equal((await db.one('SELECT buyer_gstin FROM sales WHERE id=?', [b2bBill.id])).buyer_gstin, hotelGstin);
  await owner.post('/api/customers', { id: hotel, name: 'Hotel Saravana', phone: '9840000001', gstin: hotelGstin });

  // returns: 1 rice + 0.5 kg tomato from the hotel's bill (a credit note to a registered buyer), 1 rice from the counter bill
  const ap = async () => (await cashier.post('/api/approve', { username: 'kumar', pin: '2468', perm: 'refund' })).data.token;
  const sale = async (no) => (await cashier.get(`/api/returns/find?bill=${encodeURIComponent(no)}`)).data.bill;
  const hb = await sale(b2bBill.bill_no);
  r = await cashier.post('/api/returns', { sale_id: hb.id, counter: 'Counter 1', method: 'cash', reason: 'Extra', approval: await ap(),
    lines: [{ line_id: hb.lines.find((l) => l.item_id === it.rice.id || l.name.startsWith('Ponni')).id, qty: 1 },
      { line_id: hb.lines.find((l) => l.name === 'Tomato').id, qty: '0.5' }] });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.equal(r.data.result.total, '95.00');
  const cb = await sale(b2cBill.bill_no);
  r = await cashier.post('/api/returns', { sale_id: cb.id, counter: 'Counter 1', method: 'cash', reason: 'Damaged', approval: await ap(),
    lines: [{ line_id: cb.lines.find((l) => l.name.startsWith('Ponni')).id, qty: 1 }] });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
});

test('GSTR-1: every sale and return in its table, as the GST portal lists them', async () => {
  assert.equal((await cashier.get(`/api/gst/gstr1?month=${month}`)).status, 403);
  const res = await owner.get(`/api/gst/gstr1?month=${month}`);
  assert.equal(res.data.ok, true, JSON.stringify(res.data));
  const g = res.data.report;
  assert.equal(g.gstin, '33BCDPA6967J1ZJ');
  assert.equal(g.period.fp, `${month.slice(5, 7)}${month.slice(0, 4)}`);
  assert.equal(g.pos_text, '33-Tamil Nadu');
  // what the database says, worked out apart from the GST module
  const sum = async (sql, args) => P((await db.one(sql, args)).v || 0);
  const lineSum = (col, rate, b2b) => sum(`SELECT SUM(l.${col}) v FROM sale_lines l JOIN sales x ON x.id=l.sale_id
    WHERE x.business_date LIKE ? AND l.gst_rate=? AND (x.buyer_gstin<>'')=?`, [`${month}%`, rate, b2b ? 1 : 0]);
  const retSum = (col, rate, b2b) => sum(`SELECT SUM(rl.${col}) v FROM return_lines rl JOIN sale_lines l ON l.id=rl.sale_line_id
    JOIN sales x ON x.id=l.sale_id JOIN sale_returns r ON r.id=rl.return_id WHERE r.business_date LIKE ? AND l.gst_rate=? AND (x.buyer_gstin<>'')=?`,
  [`${month}%`, rate, b2b ? 1 : 0]);

  // 4A B2B: the hotel's bill, one line per GST rate (rice 5 %: ₹750 → 714.29 + 17.86 + 17.85; soap 18 %: ₹118 → 100 + 9 + 9)
  assert.equal(g.b2b.length, 1);
  const inv = g.b2b[0];
  assert.deepEqual([inv.ctin, inv.name, inv.inum, inv.idt, inv.val], [hotelGstin, 'Hotel Saravana', b2bBill.bill_no, today, 94800]);
  assert.deepEqual(inv.rates.map((x) => [x.rt, x.txval, x.camt, x.samt]), [[5, 71429, 1786, 1785], [18, 10000, 900, 900]]);
  // 7 B2C Others: the counter bills by rate, less the counter return
  assert.deepEqual(g.b2cs.map((x) => [x.typ, x.pos, x.sply_ty, x.rt]), [['OE', '33', 'INTRA', 5], ['OE', '33', 'INTRA', 18]]);
  assert.equal(g.b2cs[0].txval, (await lineSum('taxable', 5, false)) - (await retSum('taxable', 5, false)));
  assert.equal(g.b2cs[0].camt + g.b2cs[0].samt, (await lineSum('cgst', 5, false)) + (await lineSum('sgst', 5, false))
    - (await retSum('cgst', 5, false)) - (await retSum('sgst', 5, false)));
  assert.deepEqual([g.b2cs[1].txval, g.b2cs[1].camt, g.b2cs[1].samt], [5000, 450, 450]);
  // 8 Nil rated, exempted and non-GST: vegetables go to Exempted; "Not set yet" counted as exempt (and warned); the gift card is non-GST
  const nil = Object.fromEntries(g.nil.map((x) => [x.sply_ty, [x.nil, x.expt, x.ngsup]]));
  assert.deepEqual(nil, { INTRB2B: [0, 0, 0], INTRAB2B: [0, 6000, 0], INTRB2C: [0, 0, 0], INTRAB2C: [0, 8000, 10000] });
  assert.deepEqual(g.nil.map((x) => x.sply_ty), ['INTRB2B', 'INTRAB2B', 'INTRB2C', 'INTRAB2C']);
  // 9B credit note to the hotel: its value is the whole note (rice 75 + tomato 20), the taxable part is the rice
  assert.equal(g.cdnr.length, 1);
  const n = g.cdnr[0];
  assert.equal(n.ctin, hotelGstin);
  assert.equal(n.val, 9500);
  assert.equal(n.bill_no, b2bBill.bill_no);
  assert.deepEqual(n.rates.map((x) => x.rt), [5]);
  assert.equal(n.rates[0].txval, await retSum('taxable', 5, true));
  // 12 HSN: B2B and B2C apart, net of returns, by HSN + unit + rate; non-GST left out
  assert.deepEqual(g.hsn_b2b.map((h) => [h.hsn, h.uqc, h.rt, h.qty]), [['0702', 'KGS-KILOGRAMS', 0, 1.5], ['1006', 'PCS-PIECES', 5, 9], ['3401', 'PCS-PIECES', 18, 2]]);
  assert.deepEqual(g.hsn_b2c.map((h) => [h.hsn, h.uqc, h.rt, h.qty]), [['', 'PCS-PIECES', 0, 1], ['0702', 'KGS-KILOGRAMS', 0, 1.5], ['1006', 'PCS-PIECES', 5, 1], ['3401', 'PCS-PIECES', 18, 1]]);
  assert.equal(g.hsn_b2b[1].txval, 71429 - (await retSum('taxable', 5, true)));
  assert.equal(g.hsn_b2b[1].desc, 'RICE');
  assert.equal(g.hsn_b2b[1].user_desc, 'Ponni rice 1 kg');
  assert.match(g.hsn_b2c[0].problem, /No HSN/);
  // 13 documents: the bills and the credit notes, each series from–to
  assert.deepEqual(g.docs.map((d) => [d.doc_num, d.totnum, d.cancel, d.net_issue]), [[1, 3, 0, 3], [5, 2, 0, 2]]);
  assert.equal(g.docs[0].doc_typ, 'Invoices for outward supply');
  assert.equal(g.docs[1].doc_typ, 'Credit Note');
  // tables with nothing to report for a shop selling in its own state
  for (const k of ['b2cl', 'exp', 'cdnur', 'at', 'atadj', 'eco']) assert.deepEqual(g[k], [], k);
  // things to fix before filing
  assert.deepEqual(g.warnings.map((w) => w.kind).sort(), ['hsn', 'unset']);
  assert.equal(g.warnings.find((w) => w.kind === 'unset').items[0].item_id, it.mystery.id);
  // what is owed, and GSTR-3B table 3.1
  const t = g.totals;
  assert.equal(t.liability.txval, t.b2b.txval + t.b2cs.txval - t.cdnr.txval);
  assert.equal(g.gstr3b.t31[0].txval, t.liability.txval);
  assert.equal(g.gstr3b.t31[0].camt, t.liability.camt);
  assert.equal(g.gstr3b.t31[2].txval, 14000);         // (c) nil rated + exempted
  assert.equal(g.gstr3b.t31[4].txval, 10000);         // (e) non-GST
  assert.equal(g.filed, null);
  // the documents count matches what was billed
  assert.equal(g.bills, 3);
  assert.equal(g.notes, 2);
});

test('JSON for the GST portal, in the GST Offline Tool\'s format', async () => {
  const res = await owner.get(`/api/gst/gstr1.json?month=${month}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /filename="returns_\d{8}_R1_33BCDPA6967J1ZJ_offline\.json"/);
  const j = JSON.parse(res.data.toString('utf8'));
  assert.deepEqual(Object.keys(j), ['gstin', 'fp', 'version', 'hash', 'b2b', 'b2cs', 'nil', 'cdnr', 'hsn', 'doc_issue']);
  assert.deepEqual([j.gstin, j.fp, j.version, j.hash], ['33BCDPA6967J1ZJ', `${month.slice(5, 7)}${month.slice(0, 4)}`, 'GST3.2.4', 'hash']);
  assert.equal(j.b2b[0].ctin, hotelGstin);
  assert.equal(j.b2b[0].cname, undefined, 'buyer names are not in the file');
  assert.deepEqual(j.b2b[0].inv[0], { inum: b2bBill.bill_no, idt: dmy, val: 948, pos: '33', rchrg: 'N', inv_typ: 'R', itms: [
    { num: 501, itm_det: { txval: 714.29, rt: 5, camt: 17.86, samt: 17.85, csamt: 0 } },
    { num: 1801, itm_det: { txval: 100, rt: 18, camt: 9, samt: 9, csamt: 0 } }] });
  assert.deepEqual(j.b2cs[1], { sply_ty: 'INTRA', rt: 18, typ: 'OE', pos: '33', txval: 50, camt: 4.5, samt: 4.5, csamt: 0 });
  assert.deepEqual(j.nil, { inv: [{ sply_ty: 'INTRAB2B', expt_amt: 60, nil_amt: 0, ngsup_amt: 0 }, { sply_ty: 'INTRAB2C', expt_amt: 80, nil_amt: 0, ngsup_amt: 100 }] });
  const note = j.cdnr[0].nt[0];
  assert.deepEqual([j.cdnr[0].ctin, note.ntty, note.nt_dt, note.val, note.pos, note.rchrg, note.inv_typ, note.itms[0].num], [hotelGstin, 'C', dmy, 95, '33', 'N', 'R', 501]);
  assert.deepEqual(Object.keys(j.hsn), ['hsn_b2b', 'hsn_b2c']);
  assert.deepEqual(j.hsn.hsn_b2b[0], { num: 1, hsn_sc: '0702', desc: 'TOMATOES, FRESH OR CHILLED', user_desc: 'Tomato', uqc: 'KGS', qty: 1.5, rt: 0, txval: 60, iamt: 0, camt: 0, samt: 0, csamt: 0 });
  assert.deepEqual(j.hsn.hsn_b2c.map((h) => h.hsn_sc), ['0702', '1006', '3401'], 'a line without a valid HSN stays out (it is listed to fix)');
  assert.deepEqual(j.doc_issue.doc_det.map((d) => [d.doc_num, d.doc_typ, d.docs[0].totnum, d.docs[0].cancel, d.docs[0].net_issue]),
    [[1, 'Invoices for outward supply', 3, 0, 3], [5, 'Credit Note', 2, 0, 2]]);
});

test('Excel in the Offline Tool\'s template: same sheets, same columns, data from row 5', async () => {
  const res = await owner.get(`/api/gst/gstr1.xlsx?month=${month}`);
  assert.equal(res.status, 200);
  assert.equal(res.data.subarray(0, 2).toString(), 'PK');
  const files = unzip(res.data);
  const names = [...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names.slice(0, 8), ['Help Instruction', 'b2b,sez,de', 'b2ba', 'b2cl', 'b2cla', 'b2cs', 'b2csa', 'cdnr']);
  assert.ok(names.includes('exemp') && names.includes('hsn(b2b)') && names.includes('hsn(b2c)') && names.includes('docs'));
  assert.equal(names[names.length - 1], 'master');
  assert.match(files['xl/workbook.xml'], /<sheet name="master" sheetId="\d+" state="hidden"/);
  const b2b = files['xl/worksheets/sheet2.xml'];
  assert.match(b2b, /<c r="A4"[^>]*><is><t xml:space="preserve">GSTIN\/UIN of Recipient<\/t>/);
  assert.match(b2b, new RegExp(`<c r="A5"[^>]*><is><t xml:space="preserve">${hotelGstin}</t>`));
  const monName = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(today.slice(5, 7)) - 1];
  assert.match(b2b, new RegExp(`<c r="D5"[^>]*><is><t xml:space="preserve">${today.slice(8, 10)}-${monName}-${today.slice(0, 4)}</t>`));
  assert.match(b2b, /<c r="F5"[^>]*><is><t xml:space="preserve">33-Tamil Nadu<\/t>/);
  assert.match(b2b, /<c r="I5"[^>]*><is><t xml:space="preserve">Regular B2B<\/t>/);
  assert.match(b2b, /<c r="E3"[^>]*><f>SUM\(E5:E1048576\)<\/f><v>1896<\/v>/, 'invoice value summed per rate line, as the template does');
  const exemp = files[`xl/worksheets/sheet${names.indexOf('exemp') + 1}.xml`];
  assert.match(exemp, /<c r="A6"[^>]*><is><t xml:space="preserve">Intra-State supplies to registered persons<\/t><\/is><\/c><c r="B6"[^>]*><v>0<\/v><\/c><c r="C6"[^>]*><v>60<\/v>/);
  // "Copy rows" gives the same rows, tab-separated, for pasting into the template from row 5
  const paste = (await owner.get(`/api/gst/gstr1?month=${month}`)).data.paste;
  assert.equal(paste.b2cs.split('\n')[1], 'OE\t33-Tamil Nadu\t\t18\t50.00\t\t');
  assert.equal(paste.docs.split('\n')[0].split('\t')[0], 'Invoices for outward supply');
});

test('fixes from the GST screen, "filed", and the reminder before the 9th', async () => {
  // a filed month is locked
  let r = await owner.post('/api/gst/filed', { month, arn: 'AA3312260001234' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.equal(r.data.filed.arn, 'AA3312260001234');
  assert.equal((await owner.get(`/api/gst/gstr1?month=${month}`)).data.report.filed.arn, 'AA3312260001234');
  assert.match((await owner.post('/api/gst/fix', { month, item_id: it.mystery.id, tax_class: 'nil' })).data.error, /marked filed/);
  assert.equal((await cashier.post('/api/gst/filed', { month, filed: false })).status, 403);
  await owner.post('/api/gst/filed', { month, filed: false });
  // "Not set yet" → Nil-rated, and an HSN: the month's bill lines follow
  r = await owner.post('/api/gst/fix', { month, item_id: it.mystery.id, tax_class: 'nil', hsn: '2106' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.match((await owner.post('/api/gst/fix', { month, item_id: it.mystery.id, hsn: '1234' })).data.error, /HSN 1234/);
  assert.equal((await cashier.post('/api/gst/fix', { month, item_id: it.mystery.id, hsn: '2106' })).status, 403);
  const g = (await owner.get(`/api/gst/gstr1?month=${month}`)).data.report;
  const nil = Object.fromEntries(g.nil.map((x) => [x.sply_ty, [x.nil, x.expt, x.ngsup]]));
  assert.deepEqual(nil.INTRAB2C, [2000, 6000, 10000]);
  assert.deepEqual(g.warnings, []);
  assert.deepEqual(g.hsn_b2c.map((h) => h.hsn), ['0702', '1006', '2106', '3401']);
  const item = (await owner.get(`/api/products/${it.mystery.id}`)).data.item;
  assert.deepEqual([item.tax_class, item.hsn], ['nil', '2106']);

  // the reminder: last month's GSTR-1 from the 1st of this month until it is marked filed
  const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 7);
  let rm = await gst.reminder(`${next}-05`);
  assert.deepEqual([rm.month, rm.stage, rm.days_to_9th, rm.days_to_due, rm.remind, rm.due], [month, 'soon', 4, 6, `${next}-09`, `${next}-11`]);
  assert.match(gst.reminderText(rm), /file before 9 /);
  assert.equal((await gst.reminder(`${next}-09`)).stage, 'today');
  assert.equal((await gst.reminder(`${next}-11`)).stage, 'last');
  assert.equal((await gst.reminder(`${next}-14`)).stage, 'late');
  // email on the 1st, 6th and 9th from 9 am, once each, until filed
  const mail = require('../src/mail');
  mail.sentForTests.length = 0;
  assert.equal(await gst.remindTick(`${next}-06 08:30:00`), null, 'not before 9 am');
  assert.equal(await gst.remindTick(`${next}-06 10:00:00`), `${month}:6`);
  assert.equal(await gst.remindTick(`${next}-06 11:00:00`), null, 'once a step');
  assert.equal(await gst.remindTick(`${next}-07 10:00:00`), null);
  assert.equal(await gst.remindTick(`${next}-09 09:00:00`), `${month}:9`);
  assert.equal(mail.sentForTests.length, 2);
  assert.equal(mail.sentForTests[0].to, 'shop@example.com');
  assert.match(mail.sentForTests[0].subject, /^GSTR-1 for .+: file before 9th$/);
  assert.match(mail.sentForTests[0].text, /Prepare offline → Upload/);
  await owner.post('/api/gst/filed', { month });
  assert.equal((await gst.reminder(`${next}-10`)).stage, 'filed');
  assert.equal(await gst.remindTick(`${next}-10 10:00:00`), null, 'no email once filed');
  const api = (await owner.get('/api/gst/reminder')).data;
  assert.equal(api.ok, true);
  // and the screen's numbers for the audit trail
  assert.ok((await db.one("SELECT COUNT(*) n FROM audit WHERE action IN ('gst_fix','gstr1_filed')")).n >= 3);
});

test('document series: gaps are counted as cancelled, each counter its own series', () => {
  const s = gst.series(['MPC/1226/T1/1', 'MPC/1226/T1/2', 'MPC/1226/T1/4', 'MPC/1226/T2/1']);
  assert.deepEqual(s.map((x) => [x.from, x.to, x.totnum, x.cancel, x.net_issue]), [
    ['MPC/1226/T1/1', 'MPC/1226/T1/4', 4, 1, 3], ['MPC/1226/T2/1', 'MPC/1226/T2/1', 1, 0, 1]]);
  assert.equal(gst.userDesc(new Map([['Tomato (Nattu) தக்காளி', 5], ['Tomato Hybrid', 9]])), 'Tomato Hybrid / Tomato Nattu');
  assert.equal(gst.period('2026-03').fy, '2025-26');
  assert.equal(gst.period('2026-04').fy, '2026-27');
});

test('suggested HSN codes and GST types, saved all at once from the GST screen', async () => {
  // from the product's name and shelf: what the product is beats what it is made of
  const S = [['Idly Rave', 'Food Items', '1103'], ['Tomato Blr', 'Vegetables', '0702'], ['Bisleri 500 ml', 'Food Items', '2201'],
    ['Hamam 100g', 'Soap Items', '3401'], ['Parachute Coconut Oil 100ml', 'Hair Oil', '3305'], ['Paneer Grapes', 'Vegetables', '0806'],
    ['Chilli Cheese Sandwich', 'Food Items', '1905'], ['Aachi Mango Pickle 200g', 'Food Items', '2001'], ['Something odd', 'Fruits', '0810'],
    ['Gift voucher', '', '']];
  for (const [name, cat, code] of S) assert.equal(gst.suggestHsn(name, cat), code, name);
  assert.equal(gst.suggestClass('Beans', 'Vegetables'), 'exempt');
  assert.equal(gst.suggestClass('Tomato Pickle 200g', 'Vegetables'), '', 'a pickle is not fresh produce');
  assert.equal(gst.suggestClass('Chilli Cheese Sandwich', 'Food Items'), '');
  assert.equal(gst.suggestClass('Coconut', 'Food Items'), '', 'coconut is exempt only fresh: not guessed off the produce shelf');
  // every code a suggestion can give is in the GST portal's HSN list
  const src = require('fs').readFileSync(require.resolve('../src/gst'), 'utf8');
  const codes = [...new Set([...src.matchAll(/'(\d{4})'\]/g)].map((m) => m[1]))];
  assert.ok(codes.length > 80, String(codes.length));
  for (const code of codes) assert.equal(gst.hsnProblem(code), null, code);
  assert.match(gst.hsnName('3307'), /AGARBATTI/, 'the master\'s copied text for 3307 is put right');
  // two products billed this month: a vegetable with no GST type and no HSN, a soap with no HSN
  await owner.post('/api/gst/filed', { month, filed: false });
  const vegCat = (await db.query("INSERT INTO categories (name) VALUES ('Vegetables')")).insertId;
  const add = async (body) => { const r = await owner.post('/api/products', body); assert.equal(r.data.ok, true, JSON.stringify(r.data)); return r.data.item; };
  const beans = await add({ name: 'Beans Ooty', unit: 'kg', price: '60', plu: '302' });
  const lux = await add({ name: 'Lux soap 100g', price: '40', mrp: '40', gst_rate: '18', tax_class: 'taxable', barcode: '206' });
  await db.query('UPDATE items SET category_id=? WHERE id=?', [vegCat, beans.id]);
  const r = await cashier.post('/api/checkout', { uuid: uuid(), counter: 'Counter 1',
    lines: [{ id: beans.id, qty: 1 }, { id: lux.id, qty: 1 }], payments: [{ method: 'cash', amount: '100' }] });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  let g = (await owner.get(`/api/gst/gstr1?month=${month}`)).data.report;
  const rows = g.warnings.find((w) => w.kind === 'hsn').items;
  assert.deepEqual(rows.map((x) => [x.name, x.suggest, x.cat || '']).sort(), [['Beans Ooty', '0708', 'Vegetables'], ['Lux soap 100g', '3401', '']]);
  assert.match(rows.find((x) => x.item_id === lux.id).suggest_name, /^SOAP/);
  assert.deepEqual(g.warnings.find((w) => w.kind === 'unset').items.map((x) => [x.item_id, x.suggest]), [[beans.id, 'exempt']]);
  const before = Object.fromEntries(g.nil.map((x) => [x.sply_ty, x.expt]));
  // every row is checked before anything is saved
  const bad = await owner.post('/api/gst/fix-many', { month, items: [{ item_id: beans.id, hsn: '0708' }, { item_id: lux.id, hsn: '1234' }] });
  assert.match(bad.data.error, /HSN 1234/);
  assert.ok(!(await db.one('SELECT hsn FROM items WHERE id=?', [beans.id])).hsn, 'nothing saved');
  assert.equal((await cashier.post('/api/gst/fix-many', { month, items: [{ item_id: lux.id, hsn: '3401' }] })).status, 403);
  // saved at once: the products and this month's bill lines
  const res = await owner.post('/api/gst/fix-many', { month, items: [{ item_id: beans.id, hsn: '0708', tax_class: 'exempt' }, { item_id: lux.id, hsn: '3401' }] });
  assert.equal(res.data.ok, true, JSON.stringify(res.data));
  assert.equal(res.data.count, 2);
  assert.deepEqual(await db.query('SELECT hsn, tax_class FROM sale_lines WHERE item_id=?', [beans.id]), [{ hsn: '0708', tax_class: 'exempt' }]);
  assert.equal((await db.one('SELECT hsn FROM sale_lines WHERE item_id=?', [lux.id])).hsn, '3401');
  g = (await owner.get(`/api/gst/gstr1?month=${month}`)).data.report;
  assert.deepEqual(g.warnings, []);
  assert.equal(g.nil.find((x) => x.sply_ty === 'INTRAB2C').expt, before.INTRAB2C, 'counted as exempt while not set, and still exempt now that it is set');
  assert.deepEqual(g.hsn_b2c.filter((h) => h.hsn === '0708').map((h) => [h.uqc, h.rt, h.qty, h.txval]), [['KGS-KILOGRAMS', 0, 1, 6000]]);
  assert.match((await db.one("SELECT summary FROM audit WHERE action='gst_fix' ORDER BY id DESC LIMIT 1")).summary, /2 products \(Beans Ooty: HSN - → 0708, GST type → Exempt/);
});
