'use strict';
// "Use my current location" at checkout: the phone gives a map point; this finds the street address for it with
// OpenStreetMap (Nominatim), politely: one lookup per point, results kept for a day, at most one request a second.
const { UserError } = require('./money');

const cache = new Map();
let last = 0;
const num = (v, lim) => { const n = Number(v); if (!Number.isFinite(n) || Math.abs(n) > lim) throw new UserError('Location not found.'); return Math.round(n * 1e5) / 1e5; };

async function reverse(latRaw, lngRaw) {
  const lat = num(latRaw, 90);
  const lng = num(lngRaw, 180);
  const map = `https://maps.google.com/?q=${lat},${lng}`;
  const key = `${lat},${lng}`;
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - 86400000) return hit.out;
  let out = { lat, lng, map, address: '', pincode: '' };
  const wait = last + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?${new URLSearchParams({ format: 'jsonv2', lat, lon: lng, zoom: 18, addressdetails: 1 })}`, {
      headers: { 'User-Agent': 'MadhuramPazhamudhirSolai-shop/1.0 (+https://madhurampazhamudhirsolai.com)', 'Accept-Language': 'en' },
      signal: AbortSignal.timeout(8000) });
    const d = r.ok ? await r.json() : {};
    const a = d.address || {};
    const parts = [a.house_number && a.road ? `${a.house_number}, ${a.road}` : a.road, a.neighbourhood, a.suburb || a.village, a.city || a.town || a.county, a.state_district]
      .filter(Boolean);
    out = { ...out, address: [...new Set(parts)].join(', ').slice(0, 180), pincode: /^\d{6}$/.test(a.postcode || '') ? a.postcode : '' };
  } catch (_) { /* no street name: the map point alone still finds the house */ }
  cache.set(key, { at: Date.now(), out });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return out;
}

// Address search for the map pin (OpenStreetMap Nominatim), limited to Chennai and nearby; results kept for a day.
async function search(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (t.length < 3) return [];
  const key = `s:${t.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - 86400000) return hit.out;
  const wait = last + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  let out = [];
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q: /chennai/i.test(t) ? t : `${t}, Chennai`, format: 'jsonv2',
      addressdetails: 1, limit: 6, countrycodes: 'in', viewbox: '79.85,13.45,80.45,12.55', bounded: 1 })}`, {
      headers: { 'User-Agent': 'MadhuramPazhamudhirSolai-shop/1.0 (+https://madhurampazhamudhirsolai.com)', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(8000) });
    const d = r.ok ? await r.json() : [];
    out = (Array.isArray(d) ? d : []).map((x) => ({ name: String(x.display_name || '').split(', ').slice(0, 4).join(', ').slice(0, 160),
      lat: Math.round(Number(x.lat) * 1e6) / 1e6, lng: Math.round(Number(x.lon) * 1e6) / 1e6,
      pincode: /^\d{6}$/.test((x.address || {}).postcode || '') ? x.address.postcode : '' })).filter((x) => Number.isFinite(x.lat));
  } catch (_) { out = []; }
  cache.set(key, { at: Date.now(), out });
  return out;
}

module.exports = { reverse, search };
