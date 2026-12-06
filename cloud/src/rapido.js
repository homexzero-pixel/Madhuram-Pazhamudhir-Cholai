'use strict';
// Home delivery: the shop books a Rapido parcel rider for each order, and the customer pays the Rapido fee to the rider
// on delivery (the shop does not charge it). The customer sees an estimate of that fee before ordering, from the
// distance between the shop and the delivery pin (straight line × 1.3 for the roads) and the rates in Settings:
// a minimum fare up to a first few km, then a rate per km. Up to 20 kg. Rapido's own price can be a little different.
const { UserError } = require('./money');

const km = (a, b) => {
  const R = 6371; const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
// road km and the estimated Rapido fee (₹, rounded up to 5) for a delivery pin
function estimate(cfg, drop) {
  const shop = { lat: Number(cfg.shop_lat), lng: Number(cfg.shop_lng) };
  const road = Math.round(km(shop, drop) * 1.3 * 10) / 10;
  const min = Number(cfg.rapido_min_fare) || 0;
  const minKm = Number(cfg.rapido_min_km) || 0;
  const per = Number(cfg.rapido_per_km) || 0;
  const fee = Math.ceil((min + Math.max(0, road - minKm) * per) / 5) * 5;
  return { km: road, fee, max_kg: Number(cfg.rapido_max_kg) || 20 };
}
// the delivery pin of an order: one of the customer's saved addresses, or the pin sent with a typed address
async function dropOf(db, customerId, body) {
  const n = (v) => (v === undefined || v === null || String(v).trim() === '' ? NaN : Number(v));
  if (Number(body.address_id)) {
    const a = await db.one('SELECT * FROM customer_addresses WHERE id=? AND customer_id=?', [Number(body.address_id), customerId]);
    if (!a) throw new UserError('Please choose the delivery address again.');
    return { lat: n(a.lat), lng: n(a.lng), pincode: a.pincode || '' };
  }
  return { lat: n(body.lat), lng: n(body.lng), pincode: String(body.pincode || '').replace(/\D/g, '').slice(0, 6) };
}

module.exports = { estimate, dropOf, km };
