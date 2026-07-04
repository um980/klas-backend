// backend/routes/orders.js — KLAS v2
'use strict';
const express  = require('express');
const router   = express.Router();
const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');
const { protect, asyncHandler, otpLimiter } = require('../middleware/index');
const { generateOTP, hashPhone, encrypt }    = require('../config/security');

function getModel(n) { return mongoose.model(n); }

// ── Send OTP via WhatsApp ────────────────────────────
async function sendOTP(phone, code) {
  const msg = `🔐 رمز التحقق KLAS:\n*${code}*\nصالح لمدة 5 دقائق\n\nلا تشارك هذا الرمز مع أحد`;

  if (process.env.NODE_ENV === 'production') {
    // Option 1: Twilio WhatsApp
    if (process.env.TWILIO_ACCOUNT_SID) {
      const twilio = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
      await twilio.messages.create({
        body: msg,
        from: process.env.TWILIO_WHATSAPP_FROM,
        to:   `whatsapp:${phone}`,
      });
      return;
    }
    // Option 2: CallMeBot WhatsApp
    if (process.env.WHATSAPP_API_KEY) {
      const axios = require('axios');
      const cleanPhone = phone.replace(/\+/g, '').replace(/\s/g, '');
      await axios.get(`${process.env.WHATSAPP_API_URL}`, {
        params: { phone: cleanPhone, text: msg, apikey: process.env.WHATSAPP_API_KEY },
        timeout: 10000,
      });
      return;
    }
  }
  // Dev: log to console
  console.log(`\n📱 ===== OTP [DEV MODE] =====`);
  console.log(`   Phone: ${phone}`);
  console.log(`   Code:  ${code}`);
  console.log(`===========================\n`);
}

// ══════════════════════════════════════════
//  POST /api/orders/init
//  Validate cart → calc totals → send OTP
// ══════════════════════════════════════════
router.post('/init', otpLimiter, asyncHandler(async (req, res) => {
  const { customer, items, couponCode, paymentMethod = 'cash_on_delivery' } = req.body;

  // Basic validation
  if (!customer?.fullName || !customer?.phone || !customer?.province || !customer?.address) {
    return res.status(400).json({ success: false, message: 'بيانات العميل ناقصة' });
  }
  if (!items?.length) {
    return res.status(400).json({ success: false, message: 'السلة فارغة' });
  }

  // Validate Syrian phone (09xxxxxxxx or +963xxxxxxxxx)
  const phoneClean = customer.phone.replace(/\s/g, '').replace(/^00963/, '+963').replace(/^09/, '+9639');
  const syriaPhoneRx = /^(\+963|09)\d{8,9}$/;
  if (!syriaPhoneRx.test(customer.phone.replace(/\s/g, '')) && !/^09\d{8}$/.test(customer.phone.replace(/\s/g, ''))) {
    // Allow international format too
    if (!/^\+?[1-9]\d{7,14}$/.test(customer.phone.replace(/\s/g, ''))) {
      return res.status(400).json({ success: false, message: 'رقم الهاتف غير صالح' });
    }
  }

  const Product      = getModel('Product');
  const ShippingRate = getModel('ShippingRate');
  const Coupon       = getModel('Coupon');
  const OTP          = getModel('OTP');

  // 1. Build & validate order items
  let subtotal   = 0;
  const orderItems = [];

  for (const item of items) {
    if (!mongoose.Types.ObjectId.isValid(item.productId)) {
      return res.status(400).json({ success: false, message: 'معرّف منتج غير صالح' });
    }
    const product = await Product.findById(item.productId);
    if (!product || !product.isActive) {
      return res.status(400).json({ success: false, message: `المنتج "${item.name || item.productId}" غير متوفر` });
    }

    let price, hasStock;
    if (item.variantId) {
      const v = product.variants.id(item.variantId);
      if (!v) return res.status(400).json({ success: false, message: 'المتغير غير موجود' });
      if (v.stock < item.qty) return res.status(400).json({ success: false, message: `الكمية المطلوبة من "${product.name}" غير كافية في المخزون` });
      price = v.price; hasStock = true;
      orderItems.push({ product: product._id, name: product.name, image: v.images?.[0] || product.images[0], price, qty: +item.qty, variantId: v._id, color: v.color, size: v.size });
    } else {
      if (product.totalStock < item.qty) return res.status(400).json({ success: false, message: `الكمية المطلوبة من "${product.name}" غير كافية في المخزون` });
      price = product.finalPrice; hasStock = true;
      orderItems.push({ product: product._id, name: product.name, image: product.images[0], price, qty: +item.qty });
    }
    subtotal += price * +item.qty;
  }

  // 2. Shipping
  const shippingDoc = await ShippingRate.findOne({ province: customer.province, isActive: true });
  const shippingCost = shippingDoc ? shippingDoc.cost : 0;

  // 3. Coupon
  let discount = 0, couponUsed = null;
  if (couponCode) {
    const coupon = await Coupon.findOne({ code: couponCode.toUpperCase().trim() });
    if (!coupon) return res.status(400).json({ success: false, message: 'كود الخصم غير صحيح' });
    const v = coupon.isValid(subtotal);
    if (!v.valid) return res.status(400).json({ success: false, message: v.msg });
    discount   = coupon.calcDiscount(subtotal);
    couponUsed = coupon.code;
  }

  const total = Math.max(0, subtotal + shippingCost - discount);

  // 4. Generate & hash OTP
  const code     = generateOTP(6);
  const codeHash = await bcrypt.hash(code, 10);
  const ph       = hashPhone(customer.phone);

  await OTP.deleteMany({ phoneHash: ph });
  await OTP.create({
    phoneHash: ph,
    code:      codeHash,
    orderData: {
      customer: {
        fullName:      customer.fullName,
        phone:         customer.phone,
        province:      customer.province,
        city:          customer.city || '',
        address:       customer.address,
      },
      items: orderItems,
      subtotal,
      shippingCost,
      discount,
      total,
      couponCode: couponUsed,
      paymentMethod,
    },
  });

  await sendOTP(customer.phone, code);

  res.json({
    success: true,
    message: 'تم إرسال رمز التحقق عبر واتساب',
    summary: { subtotal, shippingCost, discount, total, currency: 'SYP' },
  });
}));

// ══════════════════════════════════════════
//  POST /api/orders/verify
//  Verify OTP → create order
// ══════════════════════════════════════════
router.post('/verify', otpLimiter, asyncHandler(async (req, res) => {
  const { phone, code } = req.body;
  if (!phone || !code) return res.status(400).json({ success: false, message: 'رقم الهاتف والرمز مطلوبان' });

  const OTP     = getModel('OTP');
  const Order   = getModel('Order');
  const Product = getModel('Product');
  const Coupon  = getModel('Coupon');

  const ph     = hashPhone(phone);
  const otpDoc = await OTP.findOne({ phoneHash: ph });

  if (!otpDoc) {
    return res.status(400).json({ success: false, message: 'رمز التحقق غير موجود أو انتهت صلاحيته' });
  }

  if (otpDoc.attempts >= 5) {
    await otpDoc.deleteOne();
    return res.status(400).json({ success: false, message: 'تجاوزت عدد المحاولات — أعد الطلب من البداية' });
  }

  const isValid = await bcrypt.compare(String(code), otpDoc.code);
  if (!isValid) {
    otpDoc.attempts += 1;
    await otpDoc.save();
    return res.status(400).json({
      success: false,
      message: `رمز التحقق غير صحيح — ${5 - otpDoc.attempts} محاولات متبقية`,
    });
  }

  // ✅ OTP correct — create order
  const { orderData } = otpDoc;

  // Build order with encrypted phone
  const newOrder = new Order({
    customer: {
      fullName: orderData.customer.fullName,
      province: orderData.customer.province,
      city:     orderData.customer.city,
      address:  orderData.customer.address,
    },
    items:         orderData.items,
    subtotal:      orderData.subtotal,
    shippingCost:  orderData.shippingCost,
    discount:      orderData.discount,
    total:         orderData.total,
    couponCode:    orderData.couponCode,
    paymentMethod: orderData.paymentMethod,
    paymentStatus: orderData.paymentMethod === 'shamcash' ? 'pending' : 'unpaid',
    isVerified:    true,
    verifiedAt:    new Date(),
    ip:            req.ip,
    statusHistory: [{ status: 'confirmed', note: 'تم التحقق من رقم الواتساب' }],
  });

  // Encrypt phone via virtual setter
  newOrder.set('customer.phone', orderData.customer.phone);

  await newOrder.save();

  // Decrement stock (only for cash orders; ShamCash decrements on callback)
  if (orderData.paymentMethod === 'cash_on_delivery') {
    for (const item of orderData.items) {
      if (item.variantId) {
        await Product.updateOne(
          { _id: item.product, 'variants._id': item.variantId },
          { $inc: { 'variants.$.stock': -item.qty, sold: item.qty } }
        );
      } else {
        await Product.updateOne({ _id: item.product }, { $inc: { totalStock: -item.qty, sold: item.qty } });
      }
    }
    if (orderData.couponCode) {
      await Coupon.updateOne({ code: orderData.couponCode }, { $inc: { usedCount: 1 } });
    }
  }

  await otpDoc.deleteOne();

  // Send WhatsApp notifications (non-blocking)
  try {
    const { notifyAdminNewOrder, notifyCustomerOrderConfirmed } = require('../config/notifications');
    notifyAdminNewOrder(newOrder).catch(() => {});
    notifyCustomerOrderConfirmed(newOrder).catch(() => {});
  } catch {}

  res.status(201).json({
    success:       true,
    message:       'تم تأكيد طلبك بنجاح! سنتواصل معك قريباً.',
    orderNumber:   newOrder.orderNumber,
    paymentMethod: newOrder.paymentMethod,
    total:         newOrder.total,
  });
}));

// POST /api/orders/resend-otp
router.post('/resend-otp', otpLimiter, asyncHandler(async (req, res) => {
  const { phone } = req.body;
  const OTP = getModel('OTP');
  const ph  = hashPhone(phone);
  const doc = await OTP.findOne({ phoneHash: ph });
  if (!doc) return res.status(400).json({ success: false, message: 'لا يوجد طلب معلق لهذا الرقم' });

  const code     = generateOTP(6);
  const codeHash = await bcrypt.hash(code, 10);
  doc.code       = codeHash;
  doc.attempts   = 0;
  await doc.save();
  await sendOTP(phone, code);
  res.json({ success: true, message: 'تم إعادة إرسال الرمز' });
}));

// GET /api/orders/track/:orderNumber (public)
router.get('/track/:orderNumber', asyncHandler(async (req, res) => {
  const Order = getModel('Order');
  const order = await Order.findOne({ orderNumber: req.params.orderNumber.toUpperCase() })
    .select('orderNumber status statusHistory paymentStatus paymentMethod customer.fullName customer.province createdAt total currency');
  if (!order) return res.status(404).json({ success: false, message: 'رقم الطلب غير موجود' });
  res.json({ success: true, data: order });
}));

// ════════════════════════
//  ADMIN ROUTES
// ════════════════════════
router.get('/', protect, asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, status, paymentStatus, search } = req.query;
  const filter = {};
  if (status)        filter.status        = status;
  if (paymentStatus) filter.paymentStatus = paymentStatus;
  if (search) {
    filter.$or = [
      { orderNumber:           { $regex: search, $options: 'i' } },
      { 'customer.fullName':   { $regex: search, $options: 'i' } },
      { 'customer.phoneHash':  hashPhone(search) },
    ];
  }
  const total  = await getModel('Order').countDocuments(filter);
  const orders = await getModel('Order').find(filter)
    .sort('-createdAt').skip((+page-1)*+limit).limit(+limit)
    .select('orderNumber customer.fullName customer.province status paymentStatus paymentMethod total currency createdAt items');
  res.json({ success: true, total, pages: Math.ceil(total/+limit), data: orders });
}));

router.get('/stats/dashboard', protect, asyncHandler(async (req, res) => {
  const today     = new Date(); today.setHours(0,0,0,0);
  const thisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const Order     = getModel('Order');
  const [total, todayCount, pending, revenue, monthRev, recent] = await Promise.all([
    Order.countDocuments(),
    Order.countDocuments({ createdAt: { $gte: today } }),
    Order.countDocuments({ status: { $in: ['pending','confirmed'] } }),
    Order.aggregate([{ $match: { status: { $ne: 'cancelled' }, paymentStatus: { $ne: 'failed' } } }, { $group: { _id: null, t: { $sum: '$total' } } }]),
    Order.aggregate([{ $match: { createdAt: { $gte: thisMonth }, status: { $ne: 'cancelled' } } }, { $group: { _id: null, t: { $sum: '$total' } } }]),
    Order.find().sort('-createdAt').limit(5).select('orderNumber customer.fullName status paymentStatus total currency createdAt'),
  ]);
  res.json({ success: true, data: { totalOrders: total, todayOrders: todayCount, pendingOrders: pending, totalRevenue: revenue[0]?.t||0, monthRevenue: monthRev[0]?.t||0, recentOrders: recent } });
}));

router.get('/:id', protect, asyncHandler(async (req, res) => {
  const order = await getModel('Order').findById(req.params.id).populate('items.product','name images');
  if (!order) return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
  res.json({ success: true, data: order });
}));

router.patch('/:id/status', protect, asyncHandler(async (req, res) => {
  const { status, note, adminNote } = req.body;
  const valid = ['pending','confirmed','processing','shipped','delivered','cancelled'];
  if (status && !valid.includes(status)) return res.status(400).json({ success: false, message: 'حالة غير صالحة' });
  const order = await getModel('Order').findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
  if (status) { order.status = status; order.statusHistory.push({ status, note: note||'' }); }
  if (adminNote !== undefined) order.adminNote = adminNote;
  await order.save();

  // Notify customer of status change (non-blocking)
  if (status) {
    try {
      const { notifyCustomerStatusUpdate } = require('../config/notifications');
      notifyCustomerStatusUpdate(order, status).catch(() => {});
    } catch {}
  }

  res.json({ success: true, message: 'تم التحديث', data: order });
}));

module.exports = router;
