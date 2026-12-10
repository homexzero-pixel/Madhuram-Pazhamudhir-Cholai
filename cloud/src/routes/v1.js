'use strict';
// The product API for other selling platforms (src/productapi.js), on both sites. Every call but the guide needs an API key
// the owner made in Settings & backup → Online selling platforms. Read only.
const express = require('express');
const papi = require('../productapi');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

r.get(['/', '/docs'], wrap((req, res) => papi.docs(req, res)));
r.use(wrap(async (req, res, next) => { req.apiKey = await papi.authenticate(req); next(); }));
r.get('/products', wrap((req, res) => papi.listProducts(req, res)));
r.get('/products/:id', wrap((req, res) => papi.oneProduct(req, res)));
r.get('/stock', wrap((req, res) => papi.stockList(req, res)));
r.get('/sections', wrap((req, res) => papi.sectionList(req, res)));
r.use((req, res) => res.status(404).json({ ok: false, error: 'Not found. The guide: /api/v1/docs' }));

module.exports = r;
