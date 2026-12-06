'use strict';
// The customers' site for search engines and AI agents. Everything is made from Settings and the live stock:
//   /robots.txt     crawl rules, Content Signals (search yes, AI answers yes, AI training no) and the sitemap
//   /sitemap.xml    the home page, About, Contact, Terms, Privacy and one page per shop section
//   /llms.txt       a short guide to the site for AI agents (llmstxt.org)
//   /about /contact /terms /privacy /c/<section>   plain pages that need no JavaScript, each also as Markdown
//                   (the same address + ".md", or the address itself with "Accept: text/markdown")
//   /  (home)       the shop app with its canonical address, JSON-LD, footer links and a Link header; /index.md is its Markdown
//   /.well-known/mcp/server-card.json   the card of the read-only MCP server at /mcp (src/mcp.js)
// The billing site's robots.txt keeps every crawler out.
const fs = require('fs');
const path = require('path');
const settings = require('./settings');
const sections = require('./sections');
const shop = require('./shop');
const { cached } = require('./cache');
const { nowIST } = require('./money');

const PUB = path.join(__dirname, '..', 'public');
const LOGO = '/img/shop-logo.webp?v=3';
const ICON = '/img/shop-icon-192.png?v=3';
const UPDATED = '28 November 2026';               // when the Terms and Privacy texts last changed

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const digits = (p) => String(p || '').replace(/\D/g, '');
function intl(p) {                                    // "98411 23414" → "+919841123414"
  const d = digits(p);
  if (!d) return '';
  return d.length === 10 ? `+91${d}` : `+${d.replace(/^0+/, '')}`;
}
function show(p) {                                    // "+91 98411 23414"
  const i = intl(p);
  const m = i.match(/^\+91(\d{5})(\d{5})$/);
  return m ? `+91 ${m[1]} ${m[2]}` : i;
}
const inr = (v) => { const n = Number(v) || 0; return `₹${n % 1 ? n.toFixed(2) : n.toFixed(0)}`; };
const today = () => nowIST().slice(0, 10);

// "NO.1,ARCOT PETTAI,METTU COLONY, Manapakkam,Chennai-600125" → street, place, city, PIN code
function addressParts(text) {
  const full = settings.oneLine(text);
  const pin = (full.match(/\b(\d{6})\b/) || [])[1] || '';
  const parts = full.replace(/\b\d{6}\b/, '').split(',').map((x) => x.replace(/[\s\-–]+$/, '').trim()).filter(Boolean);
  const city = parts.length > 1 ? parts.pop() : '';
  const area = parts.length > 1 ? parts[parts.length - 1] : '';
  return { full, street: parts.join(', '), city, area, pin, region: /chennai|tamil\s*nadu/i.test(full) ? 'Tamil Nadu' : '' };
}

// This site's own address: the "Customer website address" in Settings when it is this site, else the address asked for
function base(req, cfg) {
  const host = String(req.headers.host || '').toLowerCase();
  const u = String(cfg.shop_url || '').trim();
  if (u) {
    try {
      const x = new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`);
      if (x.host.replace(/^www\./, '') === host.replace(/^www\./, '')) return x.origin;
    } catch (_) { /* not a web address */ }
  }
  // a real domain is always served over https (Hostinger, with SSL); local test addresses keep what was asked
  const local = /^(localhost|127\.|\[|\d+\.\d+\.\d+\.\d+)/.test(host);
  return `${local ? req.protocol : 'https'}://${host}`;
}

async function facts(req) {
  const cfg = await settings.load();
  const b = base(req, cfg);
  const addr = addressParts(cfg.address);
  const wa = digits(cfg.support_whatsapp || cfg.phone);
  const waNum = wa.length === 10 ? `91${wa}` : wa;
  const email = /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(String(cfg.shop_email || '').trim()) ? String(cfg.shop_email).trim() : '';
  const profiles = String(cfg.shop_profiles || '').split(/\s+/).filter((u) => /^https:\/\/[^\s"'<>]+$/i.test(u)).slice(0, 10);
  const secs = await sections.list();
  const name = cfg.name || 'Madhuram Pazhamudhir Solai';
  const place = [addr.area, addr.city].filter(Boolean).join(', ');
  return {
    cfg, base: b, addr, place, secs, name, nameTa: cfg.name_ta || '', email, waNum, profiles,
    tel: intl(cfg.phone), telShow: show(cfg.phone), waShow: show(cfg.support_whatsapp || cfg.phone),
    sameAs: [...(waNum ? [`https://wa.me/${waNum}`] : []), ...profiles],
    products: secs.reduce((n, s) => n + s.count, 0),
    description: `Fresh fruits, vegetables, dairy and groceries from ${name}${place ? `, ${place}` : ''}. Order online for home delivery or takeaway.`,
  };
}

// ---------------------------------------------------------------- what the shop offers online, in plain lines
function serviceLines(f) {
  const c = f.cfg;
  const L = [];
  if (c.online_enabled !== '1') L.push('**Online orders are paused** at the moment. Call the shop to order.');
  L.push(`**Online orders:** time slots from ${c.online_open || '08:00'} to ${c.online_close || '21:00'}, every day.`);
  if (c.online_delivery === '1') {
    const min = Number(c.online_min_order) || 0;
    L.push(`**Home delivery${c.online_area ? ` (${c.online_area})` : ''}:** by a Rapido parcel rider booked by the shop; the customer pays the Rapido fee to the rider (about ${inr(Number(c.rapido_min_fare) || 0)} up to ${Number(c.rapido_min_km) || 0} km, then about ${inr(Number(c.rapido_per_km) || 0)} per km; the basket shows the estimate). Up to ${Number(c.rapido_max_kg) || 20} kg. Paid online by UPI, no cash on delivery${min ? `. Minimum order for delivery: ${inr(min)}` : ''}.`);
  }
  if (c.online_pickup !== '0') L.push('**Takeaway:** collect your order at the shop at the time you choose.');
  L.push('**Payment:** home delivery by UPI right after ordering; takeaway by cash or UPI at the shop, or UPI right after ordering.');
  return L;
}
const contactLines = (f) => [
  ...(f.tel ? [`**Phone:** [${f.telShow}](tel:${f.tel})`] : []),
  ...(f.waNum ? [`**WhatsApp:** [${f.waShow}](https://wa.me/${f.waNum})`] : []),
  ...(f.email ? [`**Email:** [${f.email}](mailto:${f.email})`] : []),
  ...(f.addr.full ? [`**Address:** ${f.addr.full}`] : []),
];
const pageLinks = (f) => [`[About us](${f.base}/about)`, `[Contact](${f.base}/contact)`, `[Terms of sale](${f.base}/terms)`, `[Privacy policy](${f.base}/privacy)`];

// ---------------------------------------------------------------- the pages, written once in Markdown
function homeMd(f) {
  return [`# ${f.name}`, '', `> ${f.description} Prices and stock on the site are live.`, '',
    `- **Order online:** [${f.base}/](${f.base}/) (choose home delivery or takeaway, and a time)`,
    ...contactLines(f).map((x) => `- ${x}`), ...serviceLines(f).map((x) => `- ${x}`), '',
    '## Shop by category', '', ...f.secs.map((s) => `- [${s.name}](${f.base}/c/${s.key}): ${s.count} products`), '',
    '## About the shop', '', ...pageLinks(f).map((x) => `- ${x}`), '',
    '## For AI agents', '',
    `- [llms.txt](${f.base}/llms.txt): a short guide to this site`,
    `- MCP server: ${f.base}/mcp (Streamable HTTP, read-only tools: search_products, list_categories, get_shop_info). Server card: [server-card.json](${f.base}/.well-known/mcp/server-card.json)`,
    `- Every page here is also available as Markdown: add .md to the address, or ask with "Accept: text/markdown".`, ''].join('\n');
}

function aboutMd(f) {
  const c = f.cfg;
  const per = Number(c.loyalty_points_per_100) || 0;
  return [`# About ${f.name}`, '',
    `${f.name}${f.nameTa ? ` (${f.nameTa})` : ''} is a fruit, vegetable and grocery shop${f.addr.full ? ` at ${f.addr.full}` : ''}. ${c.tagline ? `${c.tagline}.` : ''}`, '',
    '## What we sell', '',
    `Fresh vegetables and fruits every day, dairy, bread and eggs, groceries and daily needs: ${f.products} products in ${f.secs.length} sections can be ordered online today.`, '',
    ...f.secs.map((s) => `- [${s.name}](${f.base}/c/${s.key}): ${s.count} products`), '',
    '## Order online', '',
    `Order at [${f.base}/](${f.base}/) from your phone or computer. Choose home delivery or takeaway and a time slot. Your order page shows each step as the shop does it: accepted, billed and packed, ready for pickup or out for delivery, delivered or collected.`, '',
    ...serviceLines(f).map((x) => `- ${x}`),
    ...(c.loyalty_enabled === '1' && per ? [`- **Loyalty points:** earn ${per} point${per === 1 ? '' : 's'} for every ₹100 you spend, in the shop and online.`] : []), '',
    '## Business details', '',
    ...(c.gstin ? [`- **GSTIN:** ${c.gstin}`] : []), ...(c.fssai ? [`- **FSSAI licence:** ${c.fssai}`] : []),
    ...contactLines(f).map((x) => `- ${x}`), '', `[Contact us](${f.base}/contact) · [Terms of sale](${f.base}/terms) · [Privacy policy](${f.base}/privacy)`, ''].join('\n');
}

function contactMd(f) {
  const c = f.cfg;
  const map = f.addr.full ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${f.name}, ${f.addr.full}`)}` : '';
  return [`# Contact ${f.name}`, '',
    ...contactLines(f).map((x) => `- ${x}`), ...(map ? [`- **Map:** [Open the address in Google Maps](${map})`] : []),
    `- **Online orders:** time slots from ${c.online_open || '08:00'} to ${c.online_close || '21:00'}, every day`, '',
    `Questions about an order: open it from **Orders** on [the shop](${f.base}/), or call the shop with the order number.`, '',
    ...(c.gstin || c.fssai ? ['## Business details', '', ...(c.gstin ? [`- **GSTIN:** ${c.gstin}`] : []), ...(c.fssai ? [`- **FSSAI licence:** ${c.fssai}`] : []), ''] : []),
    `[About us](${f.base}/about) · [Terms of sale](${f.base}/terms) · [Privacy policy](${f.base}/privacy)`, ''].join('\n');
}

function termsMd(f) {
  const c = f.cfg;
  const per = Number(c.loyalty_points_per_100) || 0;
  return ['# Terms of sale', '',
    `These terms apply to orders placed on [${f.base}/](${f.base}/) with ${f.name}${f.addr.full ? `, ${f.addr.full}` : ''}. Last updated ${UPDATED}.`, '',
    '## Orders', '',
    '- Choose the products, home delivery or takeaway, and a time slot, then place the order.',
    '- Your order page shows each step: accepted by the shop, billed and packed, ready for pickup or out for delivery, delivered or collected.',
    '- If an item is not available, the shop does what you chose when ordering: call you, replace it with a similar item, or remove it.', '',
    '## Prices', '',
    '- Prices are in Indian rupees and include GST where it applies; the bill shows the GST.',
    '- Fruits, vegetables and other loose items are sold by weight. They are weighed when your order is packed, and the bill shows the exact weight and price, which can be a little more or less than the estimate in your basket.',
    '- Items that are not available are not charged.', '',
    '## Delivery and takeaway', '', ...serviceLines(f).map((x) => `- ${x}`), '',
    '## Payment', '',
    '- Pay by cash or UPI when you receive or collect the order, or pay by UPI right after ordering and type the UPI transaction number on the order page.',
    '- The site never asks for card or bank details.', '',
    '## Cancellation', '',
    '- You can cancel an order on its order page until the shop bills it. After that, call the shop.',
    '- The shop may cancel an order it cannot fulfil. The reason is shown on the order page, and anything already paid is refunded.', '',
    '## Problems with an order', '',
    '- If something is missing or not fresh, call or WhatsApp the shop. Items not available are not charged; anything already paid for them is refunded.', '',
    ...(c.loyalty_enabled === '1' && per ? ['## Loyalty points', '',
      `- You earn ${per} point${per === 1 ? '' : 's'} for every ₹100 you spend, in the shop and online. 1 point = ${inr(c.loyalty_point_value)} off a later bill${Number(c.loyalty_min_redeem) ? `, from ${Number(c.loyalty_min_redeem)} points` : ''}. Ask the cashier to use them.`, ''] : []),
    '## Contact', '', ...contactLines(f).map((x) => `- ${x}`), ''].join('\n');
}

async function privacyMd(f) {
  const sms = require('./custauth').smsEnabled();
  const ai = (await require('./ai/gateway').status('shop').catch(() => ({ on: false }))).on;
  return ['# Privacy policy', '',
    `${f.name}${f.addr.full ? ` (${f.addr.full})` : ''} runs this website. This page says what we keep about you and why. Last updated ${UPDATED}.`, '',
    '## What we keep', '',
    '- Your name and mobile number, and your email if you add one.',
    '- Your delivery addresses, if you order for home delivery.',
    '- Your orders and bills, and your loyalty points.',
    '- Your password, stored only as a one-way code that cannot be turned back into the password.', '',
    '## Why', '',
    '- To take, pack and deliver your orders, and to contact you about them.',
    '- To show your orders, invoices and points when you log in.', '',
    '## Who sees it', '',
    '- The shop\'s staff, to handle your orders.',
    '- The delivery person, who sees the name, phone number and address of the order they deliver.',
    ...(sms ? ['- If the site sends you a code by SMS, your mobile number goes to the SMS service for that message.'] : []),
    ...(ai ? ['- If you use "Ask the shop", your question is sent to an AI service to write the answer. Do not type personal details there.'] : []),
    '- We do not sell your details or use them for advertising.', '',
    '## Cookies and storage', '',
    '- One cookie keeps you logged in. Your basket, saved items and choices are stored on your own phone or computer.',
    '- The site has no advertising or tracking scripts.', '',
    '## Your choices', '',
    '- You can see and change your name, mobile number, email and addresses under **Profile**.',
    '- To delete your account and details, call or WhatsApp the shop. Bills are kept as long as the tax law requires.', '',
    '## Contact', '', ...contactLines(f).map((x) => `- ${x}`), ''].join('\n');
}

async function sectionItems(key) {
  const out = [];
  for (let offset = 0; offset < 600; offset += 150) {
    const part = await shop.catalogue({ sec: key, sort: 'name', limit: 150, offset });
    out.push(...part.filter((i) => i.in_stock));
    if (part.length < 150) break;
  }
  return out;
}
const priceText = (i) => `${inr(i.price)} ${i.unit === 'kg' ? 'per kg' : 'each'}${i.mrp && Number(i.mrp) > Number(i.price) ? ` (MRP ${inr(i.mrp)})` : ''}${i.offer_to ? `, offer till ${i.offer_to}` : ''}`;
function categoryMd(f, sec, items) {
  return [`# ${sec.name} at ${f.name}`, '',
    items.length ? `${items.length} products available today. Prices are in Indian rupees; loose items are priced per kg and weighed when the order is packed.`
      : 'Nothing from this section can be ordered online right now.', '',
    `[Order ${sec.name} online](${f.base}/#sec=${sec.key})`, '',
    ...items.map((i) => `- [${i.name}](${f.base}/#p=${i.id}): ${priceText(i)}`), '',
    `Other sections: ${f.secs.filter((s) => s.key !== sec.key).map((s) => `[${s.name}](${f.base}/c/${s.key})`).join(' · ')}`, ''].join('\n');
}

function llmsTxt(f) {
  return [`# ${f.name}`, '',
    `> ${f.name}${f.nameTa ? ` (${f.nameTa})` : ''} is a fruit, vegetable and grocery shop${f.place ? ` in ${f.place}` : ''}, India. Customers order at ${f.base}/ for home delivery or takeaway; the prices and stock shown are live.`, '',
    ...contactLines(f).map((x) => `- ${x}`), ...serviceLines(f).map((x) => `- ${x}`), '',
    '## Pages', '',
    `- [Home](${f.base}/index.md): what the shop sells, how to order, contact`,
    `- [About us](${f.base}/about.md): the shop, what it sells and its business details`,
    `- [Contact](${f.base}/contact.md): phone, WhatsApp, address and hours`,
    `- [Terms of sale](${f.base}/terms.md): orders, prices by weight, delivery, payment, cancellation`,
    `- [Privacy policy](${f.base}/privacy.md): what customer data is kept and why`, '',
    '## Products by section', '', ...f.secs.map((s) => `- [${s.name}](${f.base}/c/${s.key}.md): ${s.count} products with today's prices`), '',
    '## Tools', '',
    `- [MCP server](${f.base}/mcp): Streamable HTTP, no login. Read-only tools: search_products, list_categories, get_shop_info. Card: ${f.base}/.well-known/mcp/server-card.json`,
    '- In the browser, the shop page offers the same tools through WebMCP, and also add_to_basket and view_basket. The customer places the order.', '',
    '## Optional', '', `- [Sitemap](${f.base}/sitemap.xml)`, ''].join('\n');
}

// ---------------------------------------------------------------- Markdown → HTML (only what these pages use)
function inline(s) {
  return esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => `<a href="${u}">${t}</a>`);
}
function mdHtml(md) {
  const out = [];
  let list = null;
  let para = [];
  const flushP = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushL = () => { if (list) { out.push(`<ul>${list.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`); list = null; } };
  for (const line of md.split('\n')) {
    const t = line.trim();
    const h = t.match(/^(#{1,3})\s+(.*)$/);
    if (!t) { flushP(); flushL(); } else if (h) { flushP(); flushL(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); } else if (t.startsWith('> ')) {
      flushP(); flushL(); out.push(`<p class="lead">${inline(t.slice(2))}</p>`);
    } else if (t.startsWith('- ')) { flushP(); (list = list || []).push(t.slice(2)); } else { flushL(); para.push(t); }
  }
  flushP(); flushL();
  return out.join('\n');
}

// ---------------------------------------------------------------- structured data (JSON-LD)
function storeNode(f, full) {
  const a = f.addr;
  const node = {
    '@type': ['GroceryStore', 'LocalBusiness'], '@id': `${f.base}/#store`, name: f.name, url: `${f.base}/`,
    ...(f.tel ? { telephone: f.tel } : {}), ...(f.email ? { email: f.email } : {}),
    ...(a.full ? { address: { '@type': 'PostalAddress', streetAddress: a.street || a.full, ...(a.city ? { addressLocality: a.city } : {}),
      ...(a.pin ? { postalCode: a.pin } : {}), ...(a.region ? { addressRegion: a.region } : {}), addressCountry: 'IN' } } : {}),
  };
  if (!full) return node;
  return {
    ...node,
    alternateName: [f.nameTa, 'Madhuram Super Market'].filter(Boolean),
    description: f.description,
    logo: { '@type': 'ImageObject', url: `${f.base}${LOGO}`, width: 560, height: 546 },
    image: `${f.base}${LOGO}`,
    ...(f.place ? { areaServed: f.cfg.online_area || f.place } : {}),
    currenciesAccepted: 'INR', paymentAccepted: 'Cash, UPI', priceRange: '₹',
    ...(f.tel ? { contactPoint: [{ '@type': 'ContactPoint', contactType: 'customer service', telephone: f.tel, ...(f.email ? { email: f.email } : {}),
      areaServed: 'IN', availableLanguage: ['English', 'Tamil'] }] } : {}),
    ...(f.sameAs.length ? { sameAs: f.sameAs } : {}),
    ...(f.cfg.gstin ? { taxID: f.cfg.gstin } : {}),
    ...(f.cfg.fssai ? { identifier: { '@type': 'PropertyValue', propertyID: 'FSSAI licence', value: f.cfg.fssai } } : {}),
    hasOfferCatalog: { '@type': 'OfferCatalog', name: 'Products available online', numberOfItems: f.products,
      itemListElement: f.secs.map((s) => ({ '@type': 'OfferCatalog', name: s.name, url: `${f.base}/c/${s.key}`, numberOfItems: s.count })) },
  };
}
const website = (f) => ({
  '@type': 'WebSite', '@id': `${f.base}/#website`, url: `${f.base}/`, name: f.name, inLanguage: ['en-IN', 'ta-IN'], publisher: { '@id': `${f.base}/#store` },
  potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: `${f.base}/#q={search_term_string}` }, 'query-input': 'required name=search_term_string' },
});
const crumbs = (f, name, p) => ({ '@type': 'BreadcrumbList', itemListElement: [
  { '@type': 'ListItem', position: 1, name: f.name, item: `${f.base}/` }, { '@type': 'ListItem', position: 2, name, item: `${f.base}${p}` }] });
const ldJson = (graph) => JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');

// ---------------------------------------------------------------- a plain page (no JavaScript), in the shop's colours
const CSS = `@font-face{font-family:Poppins;src:url(/fonts/poppins-400.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:Poppins;src:url(/fonts/poppins-600.woff2) format("woff2");font-weight:600;font-display:swap}
*{box-sizing:border-box}body{margin:0;font-family:Poppins,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2a1f;background:#f6f8f3;line-height:1.6}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px max(16px,calc(50% - 400px));background:#fff;border-bottom:1px solid #e5eadf}
.brand{display:flex;align-items:center;gap:10px;color:#1d2a1f;text-decoration:none;font-weight:600}.brand img{border-radius:50%;background:#fff}
.go{background:#1f8a3b;color:#fff;text-decoration:none;padding:8px 16px;border-radius:22px;font-weight:600;font-size:.92rem;white-space:nowrap}
main{max-width:800px;margin:0 auto;padding:20px 16px 8px}h1{font-size:1.6rem;line-height:1.25;margin:.4em 0 .6em}h2{font-size:1.15rem;margin:1.6em 0 .4em}
a{color:#1f7a34}ul{padding-left:1.2em}li{margin:.25em 0}.lead{font-size:1.05rem;color:#3c4a3e}
.foot{max-width:800px;margin:24px auto 0;padding:16px;border-top:1px solid #e5eadf;color:#5d6b5f;font-size:.88rem;text-align:center}
.foot nav{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 18px;margin-bottom:6px}.foot p{margin:4px 0}
.sf-copy{margin-top:10px!important;font-size:.8rem;color:#768578}`;
function footHtml(f) {
  return `<nav class="sf-links" aria-label="About the shop"><a href="/about">About us</a><a href="/contact">Contact</a><a href="/terms">Terms of sale</a><a href="/privacy">Privacy policy</a></nav>
<p class="sf-c">${f.tel ? `<a href="tel:${f.tel}">Call ${esc(f.telShow)}</a>` : ''}${f.waNum ? `${f.tel ? ' · ' : ''}<a href="https://wa.me/${f.waNum}">WhatsApp ${esc(f.waShow)}</a>` : ''}${f.email ? ` · <a href="mailto:${esc(f.email)}">${esc(f.email)}</a>` : ''}${f.addr.full ? `<br>${esc(f.addr.full)}` : ''}</p>
<p class="sf-copy">© ${nowIST().slice(0, 4)} ${esc(f.name)}. All rights reserved. Powered by <a href="https://zeravista.com" target="_blank" rel="noopener">Zera Vista</a></p>`;
}
function htmlPage(f, { p, title, description, md, graph }) {
  const url = `${f.base}${p}`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<link rel="alternate" type="text/markdown" href="${esc(`${url}.md`)}">
<link rel="icon" href="${ICON}">
<meta name="theme-color" content="#f2f6ec">
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(f.name)}"><meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${esc(f.base + LOGO)}">
<style>${CSS}</style>
<script type="application/ld+json">${ldJson(graph)}</script>
</head><body>
<header class="top"><a class="brand" href="/"><img src="${ICON}" alt="" width="40" height="40"><span>${esc(f.name)}</span></a><a class="go" href="/">Order online</a></header>
<main>
${mdHtml(md)}
</main>
<footer class="foot">${footHtml(f)}</footer>
</body></html>`;
}

// ---------------------------------------------------------------- answering: HTML, or Markdown when an agent asks for it
function wantsMarkdown(req) {
  const a = String(req.headers.accept || '').toLowerCase();
  if (!/text\/(x-)?markdown/.test(a)) return false;
  const q = (type) => {
    const part = a.split(',').map((x) => x.trim()).find((x) => x.startsWith(type));
    if (!part) return -1;
    const m = part.match(/;\s*q=([\d.]+)/);
    return m ? Number(m[1]) : 1;
  };
  return Math.max(q('text/markdown'), q('text/x-markdown')) >= q('text/html');
}
function sendMd(res, md) {
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.send(md);
}

const PAGES = {
  about: { title: (f) => `About ${f.name}`, description: (f) => `${f.name}${f.place ? `, ${f.place}` : ''}: what we sell, how to order online, and our business details.`,
    md: aboutMd, type: 'AboutPage' },
  contact: { title: (f) => `Contact ${f.name}`, description: (f) => `Phone, WhatsApp, address and online order hours of ${f.name}${f.place ? `, ${f.place}` : ''}.`,
    md: contactMd, type: 'ContactPage' },
  terms: { title: (f) => `Terms of sale | ${f.name}`, description: (f) => `How online orders at ${f.name} work: prices by weight, delivery, payment, cancellation and refunds.`,
    md: termsMd, type: 'WebPage' },
  privacy: { title: (f) => `Privacy policy | ${f.name}`, description: (f) => `What ${f.name} keeps about its customers, why, and who sees it.`,
    md: privacyMd, type: 'WebPage' },
};

async function page(req, res, key, asMd) {
  const f = await facts(req);
  const def = PAGES[key];
  const md = await def.md(f);
  res.setHeader('Vary', 'Accept');
  res.setHeader('Link', `<${f.base}/${key}.md>; rel="alternate"; type="text/markdown"`);
  if (asMd || wantsMarkdown(req)) return sendMd(res, md);
  const title = def.title(f);
  const graph = [storeNode(f, key === 'about' || key === 'contact'), website(f),
    { '@type': def.type, '@id': `${f.base}/${key}#webpage`, url: `${f.base}/${key}`, name: title, description: def.description(f),
      isPartOf: { '@id': `${f.base}/#website` }, about: { '@id': `${f.base}/#store` }, inLanguage: 'en-IN' },
    crumbs(f, title, `/${key}`)];
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.type('html').send(htmlPage(f, { p: `/${key}`, title, description: def.description(f), md, graph }));
}

async function category(req, res, key, asMd) {
  const f = await facts(req);
  const known = sections.SECTIONS.find((s) => s[0] === key);
  if (!known) return false;
  const sec = f.secs.find((s) => s.key === key) || { key, name: known[1], count: 0 };
  const items = await cached(`agents:c:${key}`, () => sectionItems(key), 300000);
  const md = categoryMd(f, sec, items);
  res.setHeader('Vary', 'Accept');
  res.setHeader('Link', `<${f.base}/c/${key}.md>; rel="alternate"; type="text/markdown"`);
  res.setHeader('Cache-Control', 'public, max-age=300');
  if (asMd || wantsMarkdown(req)) { sendMd(res, md); return true; }
  const title = `${sec.name} | ${f.name}`;
  const description = `${sec.name} at ${f.name}: ${items.length} products with today's prices. Order online for home delivery or takeaway.`;
  const graph = [storeNode(f, false), website(f),
    { '@type': 'CollectionPage', '@id': `${f.base}/c/${key}#webpage`, url: `${f.base}/c/${key}`, name: title, description, isPartOf: { '@id': `${f.base}/#website` },
      about: { '@id': `${f.base}/#store` }, inLanguage: 'en-IN',
      mainEntity: { '@type': 'ItemList', numberOfItems: items.length, itemListElement: items.slice(0, 100).map((i, n) => ({ '@type': 'ListItem', position: n + 1,
        item: { '@type': 'Product', name: i.name, url: `${f.base}/#p=${i.id}`, ...(i.image ? { image: `${f.base}${i.image}` } : {}),
          offers: { '@type': 'Offer', price: Number(i.price).toFixed(2), priceCurrency: 'INR', availability: 'https://schema.org/InStock', seller: { '@id': `${f.base}/#store` } } } })) } },
    crumbs(f, sec.name, `/c/${key}`)];
  res.type('html').send(htmlPage(f, { p: `/c/${key}`, title, description, md, graph }));
  return true;
}

// ---------------------------------------------------------------- the home page: the shop app, with what agents need
let template = null;
async function home(req, res) {
  const f = await facts(req);
  res.setHeader('Vary', 'Accept');
  res.setHeader('Link', [`<${f.base}/index.md>; rel="alternate"; type="text/markdown"`, `<${f.base}/llms.txt>; rel="describedby"; type="text/markdown"`,
    `<${f.base}/about>; rel="about"`, `<${f.base}/terms>; rel="terms-of-service"`, `<${f.base}/privacy>; rel="privacy-policy"`].join(', '));
  if (wantsMarkdown(req)) return sendMd(res, homeMd(f));
  if (!template) template = fs.readFileSync(path.join(PUB, 'shop.html'), 'utf8');
  // today's prices of the most bought products, readable without JavaScript (Product + Offer) and linked price pages
  const top = (await cached('agents:top', () => shop.catalogue({ sort: 'popular', limit: 30 }), 300000)).filter((i) => i.in_stock);
  const graph = [storeNode(f, true), website(f), { '@type': 'WebPage', '@id': `${f.base}/#webpage`, url: `${f.base}/`, name: `${f.name} | Order online`,
    description: f.description, isPartOf: { '@id': `${f.base}/#website` }, about: { '@id': `${f.base}/#store` }, primaryImageOfPage: `${f.base}${LOGO}`, inLanguage: 'en-IN',
    mainEntity: { '@type': 'ItemList', name: "Today's prices", numberOfItems: top.length, itemListElement: top.map((i, n) => ({ '@type': 'ListItem', position: n + 1,
      item: { '@type': 'Product', name: i.name, url: `${f.base}/#p=${i.id}`, ...(i.image ? { image: `${f.base}${i.image}` } : {}),
        offers: { '@type': 'Offer', price: Number(i.price).toFixed(2), priceCurrency: 'INR', availability: 'https://schema.org/InStock',
          ...(i.unit === 'kg' ? { priceSpecification: { '@type': 'UnitPriceSpecification', price: Number(i.price).toFixed(2), priceCurrency: 'INR', unitCode: 'KGM' } } : {}),
          seller: { '@id': `${f.base}/#store` } } } })) } }];
  const prices = `<section class="sf-prices"><h2>Today's prices</h2><ul>${top.slice(0, 12).map((i) => `<li><a href="/#p=${i.id}">${esc(i.name)}</a>: ${esc(priceText(i))}</li>`).join('')}</ul>
<p>All prices by section: ${f.secs.map((x) => `<a href="/c/${x.key}">${esc(x.name)}</a>`).join(' · ')}</p></section>`;
  const head = `<link rel="canonical" href="${esc(f.base)}/">
<link rel="alternate" type="text/markdown" href="${esc(f.base)}/index.md">
<script type="application/ld+json">${ldJson(graph)}</script>`;
  res.setHeader('Cache-Control', 'no-cache');
  return res.type('html').send(template.replace('<!--agent-head-->', head).replace('<!--agent-foot-->', prices + footHtml(f).replace(/^<nav[\s\S]*?<\/nav>\n/, '')));
}

// ---------------------------------------------------------------- robots.txt, sitemap.xml, llms.txt
function robots(req, f) {
  if (req.site === 'billing') {
    return ['# Staff billing software: not for search engines, crawlers or AI agents.', 'User-agent: *', 'Content-Signal: search=no, ai-input=no, ai-train=no',
      'Disallow: /', ''].join('\n');
  }
  return [`# ${f.name}: online shop`, '#',
    '# Content signals (contentsignals.org) say how the content of this site may be used:',
    '#   search   building a search index and showing search results (links and short extracts)',
    '#   ai-input using the content as input to AI models to answer questions (retrieval, grounding, AI search answers)',
    '#   ai-train training or fine-tuning AI models',
    '# yes = allowed, no = not allowed.', '',
    'User-agent: *', 'Content-Signal: search=yes, ai-input=yes, ai-train=no', 'Allow: /', 'Disallow: /api/', '',
    `Sitemap: ${f.base}/sitemap.xml`, ''].join('\n');
}
function sitemap(f) {
  const d = today();
  const url = (p, freq, pri, mod) => `  <url><loc>${esc(f.base + p)}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ''}<changefreq>${freq}</changefreq><priority>${pri}</priority></url>`;
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    url('/', 'daily', '1.0', d), url('/about', 'monthly', '0.6'), url('/contact', 'monthly', '0.6'), url('/terms', 'yearly', '0.3'), url('/privacy', 'yearly', '0.3'),
    ...f.secs.map((s) => url(`/c/${s.key}`, 'daily', '0.8', d)), '</urlset>', ''].join('\n');
}

// ---------------------------------------------------------------- routes
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const forShop = (req) => req.site === 'shop' || req.site === 'both';
function mount(app) {
  app.get('/robots.txt', wrap(async (req, res) => {
    const f = req.site === 'billing' ? null : await facts(req);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('text/plain').send(robots(req, f));
  }));
  app.get('/sitemap.xml', wrap(async (req, res, next) => {
    if (!forShop(req)) return next();
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.type('application/xml').send(sitemap(await facts(req)));
  }));
  app.get('/llms.txt', wrap(async (req, res, next) => {
    if (!forShop(req)) return next();
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.type('text/markdown').send(llmsTxt(await facts(req)));
  }));
  app.get('/index.md', wrap(async (req, res, next) => (forShop(req) ? sendMd(res, homeMd(await facts(req))) : next())));
  app.get(/^\/(about|contact|terms|privacy)(\.md)?$/, wrap(async (req, res, next) => (forShop(req) ? page(req, res, req.params[0], !!req.params[1]) : next())));
  app.get(/^\/c\/([a-z]+)(\.md)?$/, wrap(async (req, res, next) => {
    if (!forShop(req) || !(await category(req, res, req.params[0], !!req.params[1]))) return next();
    return undefined;
  }));
  require('./mcp').mount(app, facts);
}

module.exports = { mount, home, facts, wantsMarkdown, addressParts, intl, show, mdHtml, llmsTxt, robots, sitemap, inr, LOGO, ICON };
