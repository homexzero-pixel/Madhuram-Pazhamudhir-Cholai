'use strict';
// Log in with a code sent to the email ID, the shop's UPI QR and ID, location allowed on the customers' site.
process.env.NODE_ENV = 'test';
process.env.MPC_NO_AUTOSTART = '1';
process.env.MAIL_PROVIDER = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const cust = require('../src/custauth');

let base; let server;
class B {
  constructor() { this.cookie = ''; }
  async call(method, p, body) {
    const r = await fetch(base + p, { method, headers: { Origin: base, Cookie: this.cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const c = r.headers.get('set-cookie'); if (c) this.cookie = c.split(';')[0];
    return { status: r.status, data: await r.json() };
  }
  get(p) { return this.call('GET', p); } post(p, b) { return this.call('POST', p, b || {}); }
}
test.before(async () => {
  if (!/test/.test(process.env.DB_NAME || '')) throw new Error('DB_NAME must be a test database.');
  for (const t of (await db.query('SHOW TABLES')).map((r) => Object.values(r)[0])) await db.query(`DROP TABLE \`${t}\``);
  await db.migrate();
  require('../src/settings').reset();
  server = require('../server').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await db.end(); });

test('email login code, UPI fallback, geolocation header', async () => {
  const owner = new B();
  await owner.post('/api/setup', { username: 'owner', password: 'owner-pass-1', pin: '4321' });
  const mail = require('../src/mail');
  const c = new B();
  const acct = await c.get('/api/shop/account');
  assert.equal(acct.data.email_codes, true);
  const r0 = await c.post('/api/shop/account/signup', { name: 'Meena', phone: '9840099999', password: 'secret-1', email: 'Meena@Example.com' });
  assert.equal(r0.data.ok, true, JSON.stringify(r0.data));
  // another account cannot take the same email ID
  const d = new B();
  assert.match((await d.post('/api/shop/account/signup', { name: 'Other', phone: '9840088888', password: 'secret-1', email: 'meena@example.com' })).data.error, /already used/);
  // unknown email ID
  assert.match((await d.post('/api/shop/account/email-code', { email: 'nobody@example.com' })).data.error, /No account/);
  // code sent by email, wrong code, right code logs in
  const e = new B();
  assert.equal((await e.post('/api/shop/account/email-code', { email: 'meena@example.com' })).data.sent, true);
  const sent = mail.sentForTests.at(-1);
  assert.equal(sent.to, 'meena@example.com');
  const code = sent.text.match(/\b(\d{6})\b/)[1];
  assert.match(sent.subject, new RegExp(code));
  assert.match((await e.post('/api/shop/account/email-login', { email: 'meena@example.com', code: code === '123456' ? '654321' : '123456' })).data.error, /not correct/);
  const ok = await e.post('/api/shop/account/email-login', { email: 'meena@example.com', code });
  assert.equal(ok.data.me.name, 'Meena');
  assert.equal((await e.get('/api/shop/account')).data.me.phone, '9840099999');
  // the code works once
  assert.match((await new B().post('/api/shop/account/email-login', { email: 'meena@example.com', code })).data.error, /expired/);

  // the shop's own UPI ID and QR when Settings has none
  const info = (await c.get('/api/shop/info')).data;
  assert.equal(info.shop.upi_id, 'Q046158185@ybl');
  assert.equal(info.upi_qr, '/img/upi-qr.webp');
  assert.equal((await fetch(base + info.upi_qr)).status, 200);
  await owner.post('/api/settings', { upi_id: 'shop@okaxis' });
  require('../src/settings').reset();
  assert.equal((await c.get('/api/shop/info')).data.shop.upi_id, 'shop@okaxis');

  // the page may ask for the phone's location (delivery address)
  const h = await fetch(base + '/', { headers: { Accept: 'text/html' } });
  assert.match(h.headers.get('permissions-policy'), /geolocation=\(self\)/);
  assert.equal((await c.get('/api/shop/geo?lat=abc&lng=1')).status, 400);
});
