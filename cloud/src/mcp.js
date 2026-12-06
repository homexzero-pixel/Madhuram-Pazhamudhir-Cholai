'use strict';
// A small read-only MCP server for AI agents on the customers' site (Model Context Protocol, Streamable HTTP transport:
// a JSON-RPC message in each POST to /mcp, one JSON answer, no sessions, no login). Tools: search the products available
// now, list the shop's sections, and the shop's details. Nothing can be changed through it; ordering stays on the website.
// Its card (SEP-1649) is at /.well-known/mcp/server-card.json.
const express = require('express');
const shop = require('./shop');
const site = require('./site');

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const say = (msg) => Object.assign(new Error(msg), { expose: true });        // a message meant for the agent

const TOOLS = [
  {
    name: 'search_products',
    title: 'Search products',
    description: 'Search the products the shop can sell online right now (vegetables, fruits, dairy, groceries, household items) by name, in English or '
      + 'Tamil. Returns each product\'s current price in Indian rupees (per kg for loose items, else each), MRP, any offer and a link to it.',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: 'What to look for, e.g. "tomato", "toor dal", "milk", "thakkali"' },
      category: { type: 'string', description: 'Optional section key from list_categories, e.g. "veg" or "fruits"' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many products (default 20)' } }, required: ['query'], additionalProperties: false },
    annotations: { title: 'Search products', ...READ_ONLY },
    async run(args, f) {
      const q = String(args.query || '').trim().slice(0, 80);
      const sec = String(args.category || '').trim().toLowerCase();
      if (!q && !sec) throw say('Give a product name to search for.');
      if (f.cfg.online_enabled !== '1') return { open: false, note: 'Online orders are paused at the moment; call the shop.', products: [] };
      const items = await shop.catalogue({ q, sec, limit: Math.min(Math.max(Math.trunc(Number(args.limit)) || 20, 1), 50) });
      return { open: true, query: q, products: items.filter((i) => i.in_stock).map((i) => ({
        id: i.id, name: i.name, tamil_name: i.name_ta || undefined, price_inr: Number(i.price), unit: i.unit === 'kg' ? 'per kg' : 'each',
        mrp_inr: i.mrp && Number(i.mrp) > Number(i.price) ? Number(i.mrp) : undefined, offer_until: i.offer_to || undefined, url: `${f.base}/#p=${i.id}` })) };
    },
  },
  {
    name: 'list_categories',
    title: 'List sections',
    description: 'List the shop\'s sections (Fresh Vegetables, Fresh Fruits, Dairy, Atta, Rice, Oil & Dals and so on) that have products available online now, '
      + 'with how many products each has and a page with all their prices.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'List sections', ...READ_ONLY },
    async run(args, f) {
      return { sections: f.secs.map((s) => ({ key: s.key, name: s.name, products: s.count, prices_page: `${f.base}/c/${s.key}`, markdown: `${f.base}/c/${s.key}.md` })) };
    },
  },
  {
    name: 'get_shop_info',
    title: 'Shop details',
    description: 'The shop\'s name, address, phone and WhatsApp, online order hours, the next delivery or takeaway time slots, delivery charges, '
      + 'payment methods, and links to its about, contact, terms and privacy pages.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Shop details', ...READ_ONLY },
    async run(args, f) {
      const c = f.cfg;
      const next = [];
      for (const d of shop.slots(c)) for (const v of d.slots) if (next.length < 6) next.push(`${d.date} ${shop.slotTime(v, c)}`);
      return {
        name: f.name, tamil_name: f.nameTa || undefined, address: f.addr.full || undefined, phone: f.tel || undefined, whatsapp: f.waNum ? `https://wa.me/${f.waNum}` : undefined,
        email: f.email || undefined, gstin: c.gstin || undefined, fssai_licence: c.fssai || undefined,
        online_orders: { taking_orders: c.online_enabled === '1', slots_from: c.online_open, slots_to: c.online_close, next_slots: next },
        home_delivery: c.online_delivery === '1' ? { by: 'Rapido parcel rider booked by the shop; the customer pays the Rapido fee to the rider',
          estimate: { minimum_fare_inr: Number(c.rapido_min_fare) || 0, minimum_fare_km: Number(c.rapido_min_km) || 0, per_km_after_inr: Number(c.rapido_per_km) || 0 },
          max_kg: Number(c.rapido_max_kg) || 20, payment: 'UPI after ordering (no cash on delivery)',
          minimum_order_inr: Number(c.online_min_order) || 0, area: c.online_area || undefined } : null,
        takeaway: c.online_pickup !== '0',
        payment: ['home delivery: UPI after ordering', 'takeaway: cash or UPI at pickup, or UPI after ordering'],
        how_to_order: `Open ${f.base}/ , add products to the basket, choose home delivery or takeaway and a time, then place the order. The customer places the order.`,
        pages: { shop: `${f.base}/`, about: `${f.base}/about`, contact: `${f.base}/contact`, terms: `${f.base}/terms`, privacy: `${f.base}/privacy`, llms_txt: `${f.base}/llms.txt` },
      };
    },
  },
];
const listed = () => TOOLS.map(({ run, ...t }) => t);

function serverInfo(req, f) {
  const host = String(req.headers.host || 'shop').replace(/:\d+$/, '').toLowerCase();
  return { name: `${host.split('.').reverse().join('.')}/shop`, title: `${f.name} shop`, version: require('./pages').shop || '1.0.0' };
}
const INSTRUCTIONS = 'Read-only tools for the online shop of a fruit, vegetable and grocery store in Chennai, India. Use search_products for prices and '
  + 'availability (prices in Indian rupees, loose items per kg), list_categories for the sections, get_shop_info for hours, delivery and contact. '
  + 'Orders are placed by the customer on the website.';

function card(req, f) {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/mcp-server-card/v1.json',
    version: '1.0',
    protocolVersion: PROTOCOLS[0],
    serverInfo: serverInfo(req, f),
    description: `Live product prices, sections and shop details of ${f.name}${f.place ? `, ${f.place}` : ''}. Read-only; no login.`,
    iconUrl: `${f.base}/img/shop-icon-192.png?v=3`,
    documentationUrl: `${f.base}/llms.txt`,
    transport: { type: 'streamable-http', endpoint: '/mcp' },
    capabilities: { tools: { listChanged: false } },
    authentication: { required: false, schemes: [] },
    instructions: INSTRUCTIONS,
    tools: listed().map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema })),
  };
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID');
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, MCP-Protocol-Version');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function answer(m, req, f) {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(m && m.id !== undefined ? m.id : null, -32600, 'Invalid Request');
  if (m.id === undefined || m.id === null) return null;                       // a notification (e.g. notifications/initialized): nothing to answer
  const p = m.params || {};
  switch (m.method) {
    case 'initialize':
      return ok(m.id, { protocolVersion: PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } }, serverInfo: serverInfo(req, f), instructions: INSTRUCTIONS });
    case 'ping': return ok(m.id, {});
    case 'tools/list': return ok(m.id, { tools: listed() });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === p.name);
      if (!tool) return fail(m.id, -32602, `Unknown tool: ${String(p.name).slice(0, 60)}`);
      try {
        const data = await tool.run(p.arguments && typeof p.arguments === 'object' ? p.arguments : {}, f);
        return ok(m.id, { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false });
      } catch (e) {
        return ok(m.id, { content: [{ type: 'text', text: e.expose ? e.message : 'The tool failed. Try again.' }], isError: true });
      }
    }
    case 'resources/list': return ok(m.id, { resources: [] });
    case 'prompts/list': return ok(m.id, { prompts: [] });
    default: return fail(m.id, -32601, `Method not found: ${m.method.slice(0, 60)}`);
  }
}

const parse = express.json({ limit: '64kb', type: () => true });
function mount(app, facts) {
  const forShop = (req) => req.site === 'shop' || req.site === 'both';
  app.get('/.well-known/mcp/server-card.json', (req, res, next) => {
    if (!forShop(req)) return next();
    return facts(req).then((f) => { cors(res); res.setHeader('Cache-Control', 'public, max-age=3600'); res.json(card(req, f)); }).catch(next);
  });
  app.options('/mcp', (req, res, next) => (forShop(req) ? (cors(res), res.status(204).end()) : next()));
  app.post('/mcp', (req, res, next) => {
    if (!forShop(req)) return next();
    cors(res);
    const wait = site.take('mcp', req.ip || 'x');
    if (wait) { res.setHeader('Retry-After', String(wait)); return res.status(429).json(fail(null, -32000, 'Too many requests. Please wait a moment.')); }
    return parse(req, res, async (err) => {
      if (err) return res.status(400).json(fail(null, -32700, 'Parse error'));
      try {
        const f = await facts(req);
        const batch = Array.isArray(req.body);
        const list = batch ? req.body.slice(0, 20) : [req.body];
        const out = (await Promise.all(list.map((m) => answer(m, req, f)))).filter(Boolean);
        if (!out.length) return res.status(202).end();
        return res.json(batch ? out : out[0]);
      } catch (e) {
        return res.status(500).json(fail(null, -32603, 'Internal error'));
      }
    });
  });
  // no server-sent stream and no sessions: only POST
  app.all('/mcp', (req, res, next) => {
    if (!forShop(req)) return next();
    cors(res);
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json(fail(null, -32000, 'Method not allowed: send JSON-RPC messages with POST.'));
  });
}

module.exports = { mount, TOOLS, PROTOCOLS, card };
