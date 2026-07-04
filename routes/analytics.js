// backend/routes/analytics.js — Advanced Analytics + Store Settings
'use strict';
const express  = require('express');
const router   = express.Router();
const mongoose = require('mongoose');
const { protect, asyncHandler } = require('../middleware/index');
const { cache } = require('../config/db');

const fn = n => mongoose.model(n);
const ah = asyncHandler;

// ══════════════════════════════════════════════
//  STORE SETTINGS MODEL (inline)
// ══════════════════════════════════════════════
if (!mongoose.modelNames().includes('StoreSettings')) {
  const SettingsSchema = new mongoose.Schema({
    key:       { type: String, required: true, unique: true },
    value:     { type: mongoose.Schema.Types.Mixed },
    updatedAt: { type: Date, default: Date.now },
  });
  mongoose.model('StoreSettings', SettingsSchema);
}

// ══════════════════════════════════════════════
//  ANALYTICS ROUTES (admin only)
// ══════════════════════════════════════════════

// GET /api/analytics/overview
router.get('/overview', protect, ah(async (req, res) => {
  const cacheKey = 'analytics_overview';
  const cached   = cache.get(cacheKey);
  if (cached) return res.json({ success: true, data: cached, _cache: true });

  const Order   = fn('Order');
  const Product = fn('Product');
  const today   = new Date(); today.setHours(0, 0, 0, 0);
  const week    = new Date(today); week.setDate(week.getDate() - 7);
  const month   = new Date(today); month.setDate(1);
  const lastMonth = new Date(month); lastMonth.setMonth(lastMonth.getMonth() - 1);

  const [
    totalOrders,
    todayOrders,
    weekOrders,
    pendingOrders,
    totalRevenue,
    weekRevenue,
    monthRevenue,
    lastMonthRevenue,
    totalProducts,
    outOfStock,
    topProducts,
    ordersByStatus,
    ordersByPayment,
    provinceStats,
    dailySales,
  ] = await Promise.all([
    Order.countDocuments(),
    Order.countDocuments({ createdAt: { $gte: today } }),
    Order.countDocuments({ createdAt: { $gte: week } }),
    Order.countDocuments({ status: { $in: ['pending', 'confirmed'] } }),
    Order.aggregate([{ $match: { status: { $ne: 'cancelled' } } }, { $group: { _id: null, t: { $sum: '$total' } } }]),
    Order.aggregate([{ $match: { status: { $ne: 'cancelled' }, createdAt: { $gte: week } } }, { $group: { _id: null, t: { $sum: '$total' } } }]),
    Order.aggregate([{ $match: { status: { $ne: 'cancelled' }, createdAt: { $gte: month } } }, { $group: { _id: null, t: { $sum: '$total' } } }]),
    Order.aggregate([{ $match: { status: { $ne: 'cancelled' }, createdAt: { $gte: lastMonth, $lt: month } } }, { $group: { _id: null, t: { $sum: '$total' } } }]),
    Product.countDocuments({ isActive: true }),
    Product.countDocuments({ isActive: true, totalStock: 0, 'variants.0': { $exists: false } }),

    // Top 5 selling products
    Product.find({ isActive: true }).sort('-sold').limit(5).select('name sold basePrice images'),

    // Orders by status
    Order.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),

    // Orders by payment method
    Order.aggregate([{ $group: { _id: '$paymentMethod', count: { $sum: 1 }, revenue: { $sum: '$total' } } }]),

    // Top provinces
    Order.aggregate([
      { $match: { status: { $ne: 'cancelled' } } },
      { $group: { _id: '$customer.province', count: { $sum: 1 }, revenue: { $sum: '$total' } } },
      { $sort: { count: -1 } },
      { $limit: 5 },
    ]),

    // Daily sales last 7 days
    Order.aggregate([
      { $match: { createdAt: { $gte: week }, status: { $ne: 'cancelled' } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          orders: { $sum: 1 },
          revenue: { $sum: '$total' },
        },
      },
      { $sort: { _id: 1 } },
    ]),
  ]);

  const prevMonthRev = lastMonthRevenue[0]?.t || 0;
  const curMonthRev  = monthRevenue[0]?.t      || 0;
  const revenueGrowth = prevMonthRev > 0
    ? (((curMonthRev - prevMonthRev) / prevMonthRev) * 100).toFixed(1)
    : 0;

  const data = {
    orders: {
      total:   totalOrders,
      today:   todayOrders,
      week:    weekOrders,
      pending: pendingOrders,
    },
    revenue: {
      total:      totalRevenue[0]?.t    || 0,
      week:       weekRevenue[0]?.t     || 0,
      month:      curMonthRev,
      lastMonth:  prevMonthRev,
      growth:     revenueGrowth,
    },
    products: {
      total:      totalProducts,
      outOfStock: outOfStock,
    },
    charts: {
      dailySales,
      ordersByStatus: Object.fromEntries(ordersByStatus.map(s => [s._id, s.count])),
      ordersByPayment,
      provinceStats,
      topProducts,
    },
  };

  cache.set(cacheKey, data, 120); // cache 2 minutes
  res.json({ success: true, data });
}));

// GET /api/analytics/sales-chart?period=7|30|90
router.get('/sales-chart', protect, ah(async (req, res) => {
  const days  = Math.min(parseInt(req.query.period) || 7, 90);
  const since = new Date(); since.setDate(since.getDate() - days);

  const Order = fn('Order');
  const data  = await Order.aggregate([
    { $match: { createdAt: { $gte: since }, status: { $ne: 'cancelled' } } },
    {
      $group: {
        _id:     { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
        orders:  { $sum: 1 },
        revenue: { $sum: '$total' },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  // Fill in missing days with zeros
  const filled = [];
  for (let i = days - 1; i >= 0; i--) {
    const d   = new Date(); d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const found = data.find(x => x._id === key);
    filled.push({ date: key, orders: found?.orders || 0, revenue: found?.revenue || 0 });
  }

  res.json({ success: true, data: filled });
}));

// GET /api/analytics/products-performance
router.get('/products-performance', protect, ah(async (req, res) => {
  const Product = fn('Product');
  const Order   = fn('Order');

  const [topSellers, lowStock, recentlyAdded] = await Promise.all([
    Product.find({ isActive: true }).sort('-sold').limit(10).select('name sold basePrice totalStock images category discount').populate('category', 'name'),
    Product.find({ isActive: true, totalStock: { $gt: 0, $lte: 5 } }).limit(10).select('name totalStock images'),
    Product.find({ isActive: true }).sort('-createdAt').limit(5).select('name createdAt images basePrice'),
  ]);

  res.json({ success: true, data: { topSellers, lowStock, recentlyAdded } });
}));

// ══════════════════════════════════════════════
//  STORE SETTINGS ROUTES (admin only)
// ══════════════════════════════════════════════

// GET /api/settings
router.get('/settings', protect, ah(async (req, res) => {
  const Settings = fn('StoreSettings');
  const all      = await Settings.find();
  const obj      = Object.fromEntries(all.map(s => [s.key, s.value]));
  res.json({ success: true, data: obj });
}));

// PUT /api/settings
router.put('/settings', protect, ah(async (req, res) => {
  const Settings = fn('StoreSettings');
  const updates  = req.body; // { storeName: '...', phone: '...', ... }

  const ops = Object.entries(updates).map(([key, value]) => ({
    updateOne: {
      filter: { key },
      update: { $set: { key, value, updatedAt: new Date() } },
      upsert: true,
    },
  }));

  await Settings.bulkWrite(ops);
  cache.flushAll(); // clear all caches on settings change
  res.json({ success: true, message: 'تم حفظ الإعدادات' });
}));

// GET /api/settings/public (no auth — for frontend)
router.get('/settings/public', ah(async (req, res) => {
  const Settings = fn('StoreSettings');
  const PUBLIC_KEYS = ['storeName', 'storePhone', 'storeWhatsapp', 'storeFacebook', 'storeInstagram', 'storeTelegram', 'storeAddress', 'currency', 'minOrderFreeShipping', 'returnDays', 'storeEmail'];
  const all  = await Settings.find({ key: { $in: PUBLIC_KEYS } });
  const obj  = Object.fromEntries(all.map(s => [s.key, s.value]));
  res.json({ success: true, data: obj });
}));

module.exports = router;
