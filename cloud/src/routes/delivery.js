'use strict';
// Home delivery by Shiprocket Quick: checkout price (customers), dispatch and the delivery story (staff with "dispatch"),
// Delivery settings (owner), area estimates (staff), delivery accounts (owner).
const express = require('express');
const auth = require('../auth');
const cust = require('../custauth');
const delivery = require('../delivery');
const geo = require('../geo');
const { UserError } = require('../money');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const ok = (res, data = {}) => res.json({ ok: true, ...data });
const need = (perm) => (req, res, next) => {
  if (!req.user) return next(new UserError('Please log in again.', 401));
  if (perm && !auth.can(req.user, perm)) return next(new UserError('Your login is not allowed to do this. Ask the owner.', 403));
  return next();
};
const customer = async (req) => { const c = await cust.current(req); if (!c) throw new UserError('Please log in.', 401); return c; };

// ---- customers
r.post('/shop/delivery/quote', wrap(async (req, res) => ok(res, await delivery.quote(await customer(req), req.body || {}))));
r.get('/shop/geo/search', wrap(async (req, res) => ok(res, { places: await geo.search(req.query.q) })));

// ---- staff: one order's delivery
r.get('/orders/:id/delivery', need('orders'), wrap(async (req, res) => ok(res, await delivery.forStaff(Number(req.params.id)))));
r.post('/orders/:id/quick-dispatch', need('dispatch'), wrap(async (req, res) => ok(res, await delivery.dispatch(Number(req.params.id), req.user))));
r.post('/orders/:id/quick-manual', need('dispatch'), wrap(async (req, res) => ok(res, await delivery.manualBooking(Number(req.params.id), req.body || {}, req.user))));
r.post('/orders/:id/quick-refresh', need('orders'), wrap(async (req, res) => ok(res, await delivery.refresh(Number(req.params.id)))));
r.post('/orders/:id/payment', need('orders'), wrap(async (req, res) => ok(res, await delivery.verifyPayment(Number(req.params.id), req.body || {}, req.user))));
r.post('/orders/:id/cod', need('orders'), wrap(async (req, res) => ok(res, await delivery.cod(Number(req.params.id), req.body || {}, req.user))));
r.post('/orders/:id/delivery-refund', need('refund'), wrap(async (req, res) => ok(res, await delivery.refund(Number(req.params.id), req.body || {}, req.user))));
r.post('/delivery/attempts/:id/check', need('dispatch'), wrap(async (req, res) => ok(res, await delivery.markChecked(Number(req.params.id), req.body || {}, req.user))));
r.post('/delivery/attempts/:id/cancel', need('dispatch'), wrap(async (req, res) => ok(res, await delivery.cancelBooking(Number(req.params.id), req.body || {}, req.user))));
r.post('/delivery/attempts/:id/costs', need('delivery_accounts'), wrap(async (req, res) => ok(res, await delivery.setCosts(Number(req.params.id), req.body || {}, req.user))));
r.get('/delivery/queue', need('orders'), wrap(async (req, res) => ok(res, { orders: await delivery.queue() })));

// ---- area estimates (staff)
r.get('/delivery/areas', need('orders'), wrap(async (req, res) => ok(res, { areas: await delivery.areas(req.query.q || '', req.query.limit) })));
r.post('/delivery/estimate', need('orders'), wrap(async (req, res) => ok(res, await delivery.estimate(req.body || {}))));
r.get('/delivery/geo-search', need('orders'), wrap(async (req, res) => ok(res, { places: await geo.search(req.query.q) })));

// ---- owner
r.get('/delivery/settings', need('orders'), wrap(async (req, res) => ok(res, { ...(await delivery.getSettings()), can_edit: auth.can(req.user, 'delivery_settings') })));
r.post('/delivery/settings', need('delivery_settings'), wrap(async (req, res) => ok(res, await delivery.saveSettings(req.body || {}, req.user))));
r.get('/delivery/report', need('delivery_accounts'), wrap(async (req, res) => {
  const rep = await delivery.report({ from: req.query.from, to: req.query.to, test: req.query.test === '1' });
  if (req.query.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="delivery-${rep.from}-to-${rep.to}.csv"`);
    return res.send(delivery.reportCsv(rep));
  }
  return ok(res, rep);
}));
r.post('/delivery/statement', need('delivery_accounts'), wrap(async (req, res) => ok(res, await delivery.importStatement((req.body || {}).csv, req.user))));

module.exports = r;
