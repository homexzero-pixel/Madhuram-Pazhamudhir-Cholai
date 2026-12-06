'use strict';
// The customers' site for search engines and AI agents: robots.txt with Content Signals and the sitemap, sitemap.xml, llms.txt,
// About / Contact / Terms / Privacy and section pages (HTML and Markdown), the home page's canonical, JSON-LD, one <h1>, footer
// links, Link header and Markdown copy, the MCP server and its card. The billing site keeps crawlers out.
process.env.NODE_ENV = 'test';
process.env.MPC_NO_AUTOSTART = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { createApp } = require('../server');

let base;
let server;
async function call(method, p, { body, headers = {}, cookie = '' } = {}) {
  const res = await fetch(base + p, { method, headers: { Origin: base, Cookie: cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const type = res.headers.get('content-type') || '';
  const text = await res.text();
  return { status: res.status, headers: res.headers, type, text, json: type.includes('json') && text ? JSON.parse(text) : null, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}
const asShop = async (fn) => { process.env.SITE_ROLE = 'shop'; try { return await fn(); } finally { delete process.env.SITE_ROLE; } };
const rpc = (msg, headers = {}) => call('POST', '/mcp', { body: msg, headers: { Accept: 'application/json, text/event-stream', ...headers } });

test.before(async () => {
  if (!process.env.DB_NAME || !/test/.test(process.env.DB_NAME)) throw new Error('Set DB_NAME to a test database (its name must contain "test").');
  for (const t of (await db.query('SHOW TABLES')).map((r) => Object.values(r)[0])) await db.query(`DROP TABLE \`${t}\``);
  await db.migrate();
  require('../src/settings').reset();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const s = await call('POST', '/api/setup', { body: { username: 'owner', password: 'owner-pass-1', pin: '4321', name: 'Raja' } });
  const owner = s.cookie;
  const set = await call('POST', '/api/settings', { cookie: owner, body: { phone: '98411 23414', address: 'NO.1, Arcot Pettai, Manapakkam, Chennai-600125', online_enabled: '1',
    online_delivery: '1', gstin: '33ABCDE1234F1Z5', shop_email: 'shop@example.com', shop_profiles: 'https://maps.example.com/madhuram\nhttps://instagram.example.com/madhuram' } });
  assert.equal(set.json.ok, true, set.text);
  for (const [name, price, unit] of [['Tomato', '40', 'kg'], ['Onion', '35', 'kg'], ['Banana', '6', 'pcs']]) {
    const r = await call('POST', '/api/products', { cookie: owner, body: { name, price, unit, cat: name === 'Banana' ? 'Fruits' : 'Vegetables' } });
    assert.equal(r.json.ok, true, r.text);
  }
  // the shop's email and links to it on other sites are checked when saved
  assert.equal((await call('POST', '/api/settings', { cookie: owner, body: { shop_email: 'not an email' } })).status, 400);
  assert.match((await call('POST', '/api/settings', { cookie: owner, body: { shop_profiles: 'http://insecure.example.com' } })).json.error, /must start with https:\/\//);
});
test.after(async () => { server.close(); await db.end(); });

test('robots.txt: crawl rules, Content Signals and the sitemap; sitemap.xml lists the pages', () => asShop(async () => {
  const r = await call('GET', '/robots.txt');
  assert.equal(r.status, 200);
  assert.match(r.type, /text\/plain/);
  assert.match(r.text, /^User-agent: \*$/m);
  assert.match(r.text, /^Content-Signal: search=yes, ai-input=yes, ai-train=no$/m);
  assert.match(r.text, /^Disallow: \/api\/$/m);
  assert.match(r.text, new RegExp(`^Sitemap: ${base}/sitemap.xml$`, 'm'));
  const sm = await call('GET', '/sitemap.xml');
  assert.match(sm.type, /xml/);
  const locs = [...sm.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(base, ''));
  assert.deepEqual(locs.slice(0, 5), ['/', '/about', '/contact', '/terms', '/privacy']);
  assert.ok(locs.includes('/c/veg') && locs.includes('/c/fruits'), locs.join(' '));
  for (const p of locs) assert.equal((await call('GET', p)).status, 200, p);       // every listed page opens
}));

test('home page: canonical, one <h1>, JSON-LD about the shop, footer links with the phone, Link header, Markdown when asked', () => asShop(async () => {
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('vary') || '', /Accept/);
  const link = r.headers.get('link') || '';
  assert.match(link, new RegExp(`<${base}/index.md>; rel="alternate"; type="text/markdown"`));
  assert.match(link, /llms\.txt>; rel="describedby"/);
  assert.match(r.text, new RegExp(`<link rel="canonical" href="${base}/">`));
  assert.match(r.text, /<meta name="description" content="[^"]{40,}">/);
  assert.equal((r.text.match(/<h1[\s>]/g) || []).length, 1);
  for (const p of ['/about', '/contact', '/terms', '/privacy']) assert.match(r.text, new RegExp(`<a href="${p}">`));
  assert.match(r.text, /<a href="tel:\+919841123414">/);
  const copy = /<p class="sf-copy">© \d{4} Madhuram Pazhamudhir Solai\. All rights reserved\. Powered by <a href="https:\/\/zeravista\.com" target="_blank" rel="noopener">Zera Vista<\/a><\/p>/;
  assert.match(r.text, copy);
  assert.match((await call('GET', '/about')).text, copy);
  const ld = JSON.parse(r.text.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const [store, site, page] = ld['@graph'];
  assert.deepEqual(store['@type'], ['GroceryStore', 'LocalBusiness']);
  assert.equal(store.telephone, '+919841123414');
  assert.equal(store.email, 'shop@example.com');
  assert.deepEqual(store.address, { '@type': 'PostalAddress', streetAddress: 'NO.1, Arcot Pettai, Manapakkam', addressLocality: 'Chennai', postalCode: '600125',
    addressRegion: 'Tamil Nadu', addressCountry: 'IN' });
  assert.deepEqual(store.sameAs, ['https://wa.me/919841123414', 'https://maps.example.com/madhuram', 'https://instagram.example.com/madhuram']);
  assert.equal(store.taxID, '33ABCDE1234F1Z5');
  assert.ok(store.hasOfferCatalog.itemListElement.some((c) => c.url === `${base}/c/veg`));
  assert.equal(site['@type'], 'WebSite');
  assert.equal(site.potentialAction['@type'], 'SearchAction');
  assert.equal(page['@type'], 'WebPage');
  const offers = page.mainEntity.itemListElement.map((e) => e.item);
  assert.ok(offers.some((p) => p.name === 'Tomato' && p.offers.price === '40.00' && p.offers.priceCurrency === 'INR'));
  assert.match(r.text, /<h2>Today's prices<\/h2>[\s\S]*Tomato<\/a>: ₹40 per kg/);
  assert.match(r.text, /<a href="\/c\/veg">/);

  const md = await call('GET', '/', { headers: { Accept: 'text/markdown' } });
  assert.match(md.type, /^text\/markdown/);
  assert.match(md.text, /^# /);
  assert.match(md.text, /\[About us\]\(.*\/about\)/);
  assert.equal((await call('GET', '/index.md')).text, md.text);
  // a browser still gets the page
  assert.match((await call('GET', '/', { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } })).type, /text\/html/);
}));

test('About, Contact, Terms, Privacy and section pages: HTML with one <h1> and a canonical, and Markdown', () => asShop(async () => {
  for (const p of ['/about', '/contact', '/terms', '/privacy', '/c/veg']) {
    const r = await call('GET', p);
    assert.equal(r.status, 200, p);
    assert.equal((r.text.match(/<h1[\s>]/g) || []).length, 1, p);
    assert.match(r.text, new RegExp(`<link rel="canonical" href="${base}${p}">`));
    JSON.parse(r.text.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    const md = await call('GET', `${p}.md`);
    assert.match(md.type, /^text\/markdown/, p);
    assert.equal((await call('GET', p, { headers: { Accept: 'text/markdown' } })).text, md.text, p);
  }
  const contact = (await call('GET', '/contact')).text;
  assert.match(contact, /href="tel:\+919841123414"/);
  assert.match(contact, /href="mailto:shop@example.com"/);
  assert.match((await call('GET', '/c/veg.md')).text, /- \[Tomato\]\(.*#p=\d+\): ₹40 per kg/);
  assert.equal((await call('GET', '/c/nothing')).status, 404);
  const llms = await call('GET', '/llms.txt');
  assert.match(llms.text, /^# .+\n\n> /);
  assert.match(llms.text, /\[About us\]\(.*\/about\.md\)/);
  assert.match(llms.text, /\/mcp\): Streamable HTTP/);
}));

test('MCP server: card, initialize, tools, a product search; mistakes answered in JSON-RPC', () => asShop(async () => {
  const c = await call('GET', '/.well-known/mcp/server-card.json');
  assert.equal(c.status, 200);
  assert.equal(c.headers.get('access-control-allow-origin'), '*');
  assert.equal(c.json.$schema, 'https://static.modelcontextprotocol.io/schemas/mcp-server-card/v1.json');
  assert.deepEqual(c.json.transport, { type: 'streamable-http', endpoint: '/mcp' });
  assert.ok(c.json.serverInfo.name && c.json.serverInfo.version);
  assert.deepEqual(c.json.capabilities, { tools: { listChanged: false } });
  assert.deepEqual(c.json.tools.map((t) => t.name), ['search_products', 'list_categories', 'get_shop_info']);

  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal(init.json.result.protocolVersion, '2025-03-26');
  assert.deepEqual(init.json.result.capabilities, { tools: { listChanged: false } });
  assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json.result.tools.length, 3);
  const found = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_products', arguments: { query: 'tomato' } } });
  const data = found.json.result.structuredContent;
  assert.equal(found.json.result.isError, false);
  assert.deepEqual(data.products.map((p) => [p.name, p.price_inr, p.unit]), [['Tomato', 40, 'per kg']]);
  assert.deepEqual(JSON.parse(found.json.result.content[0].text), data);
  const info = (await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_shop_info', arguments: {} } })).json.result.structuredContent;
  assert.equal(info.phone, '+919841123414');
  assert.equal(info.home_delivery.estimate.minimum_fare_inr, 65);
  const cats = (await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_categories', arguments: {} } })).json.result.structuredContent;
  assert.ok(cats.sections.some((s) => s.key === 'veg'));
  assert.equal((await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'search_products', arguments: {} } })).json.result.isError, true);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'place_order' } })).json.error.code, -32602);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 8, method: 'nope' })).json.error.code, -32601);
  const bad = await rpc('{not json');
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, -32700);
  assert.equal((await call('GET', '/mcp')).status, 405);
  // no cookie or Origin needed (agents are not browsers)
  const plain = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }) });
  assert.deepEqual(await plain.json(), { jsonrpc: '2.0', id: 9, result: {} });
}));

test('the billing site keeps crawlers and agents out', async () => {
  process.env.SITE_ROLE = 'billing';
  try {
    const r = await call('GET', '/robots.txt');
    assert.match(r.text, /^Disallow: \/$/m);
    assert.doesNotMatch(r.text, /Sitemap:/);
    for (const p of ['/llms.txt', '/sitemap.xml', '/about', '/c/veg', '/.well-known/mcp/server-card.json']) assert.equal((await call('GET', p)).status, 404, p);
    assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404);
  } finally {
    delete process.env.SITE_ROLE;
  }
});
