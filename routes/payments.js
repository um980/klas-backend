// backend/routes/payments.js — ShamCash Integration
'use strict';
const express  = require('express');
const router   = express.Router();
const axios    = require('axios');
const crypto   = require('crypto');
const mongoose = require('mongoose');
const { protect, asyncHandler, paymentLimiter } = require('../middleware/index');

// ── Helper ──────────────────────────────────────────────
function getModel(name) { return mongoose.model(name); }

/**
 * Generate ShamCash request signature
 * HMAC-SHA256(merchantId + amount + currency + orderId + secretKey)
 */
function generateSignature(data) {
  const raw = `${data.merchantId}${data.amount}${data.currency}${data.orderId}${process.env.SHAMCASH_SECRET_KEY}`;
  return crypto.createHmac('sha256', process.env.SHAMCASH_SECRET_KEY).update(raw).digest('hex');
}

/**
 * Verify ShamCash callback signature
 */
function verifyCallbackSignature(payload, receivedSig) {
  const raw  = `${payload.txId}${payload.orderId}${payload.status}${process.env.SHAMCASH_SECRET_KEY}`;
  const expected = crypto.createHmac('sha256', process.env.SHAMCASH_SECRET_KEY).update(raw).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(receivedSig || ''));
}

// ══════════════════════════════════════════════════════
//  POST /api/payments/shamcash/initiate
//  Called after OTP verified — initiates ShamCash payment
// ══════════════════════════════════════════════════════
router.post('/shamcash/initiate', paymentLimiter, asyncHandler(async (req, res) => {
  const { orderNumber } = req.body;

  if (!orderNumber) {
    return res.status(400).json({ success: false, message: 'رقم الطلب مطلوب' });
  }

  const Order      = getModel('Order');
  const PaymentLog = getModel('PaymentLog');

  const order = await Order.findOne({ orderNumber });
  if (!order) {
    return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
  }

  if (order.paymentStatus === 'paid') {
    return res.status(400).json({ success: false, message: 'الطلب مدفوع بالفعل' });
  }

  if (order.paymentMethod !== 'shamcash') {
    return res.status(400).json({ success: false, message: 'هذا الطلب يستخدم الدفع عند الاستلام' });
  }

  const paymentData = {
    merchantId: process.env.SHAMCASH_MERCHANT_ID,
    orderId:    order.orderNumber,
    amount:     order.total,
    currency:   order.currency || 'SYP',
    customerPhone: order.customer.phone, // decrypted via virtual
    description: `طلب KLAS رقم ${order.orderNumber}`,
    callbackUrl: process.env.SHAMCASH_CALLBACK_URL,
    successUrl:  `${process.env.SHAMCASH_SUCCESS_URL}?order=${order.orderNumber}`,
    failUrl:     `${process.env.SHAMCASH_FAIL_URL}?order=${order.orderNumber}`,
    lang:        'ar',
  };

  paymentData.signature = generateSignature(paymentData);

  // Log payment initiation
  const payLog = await PaymentLog.create({
    orderId:     order._id,
    orderNumber: order.orderNumber,
    amount:      order.total,
    currency:    order.currency,
    status:      'initiated',
    rawRequest:  { ...paymentData, customerPhone: '[REDACTED]' },
    ip:          req.ip,
  });

  try {
    // Call ShamCash API
    const response = await axios.post(
      `${process.env.SHAMCASH_BASE_URL}/payment/initiate`,
      paymentData,
      {
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key':    process.env.SHAMCASH_API_KEY,
          'X-Merchant-ID':process.env.SHAMCASH_MERCHANT_ID,
        },
        timeout: 15000,
      }
    );

    const scData = response.data;

    // Update order with ShamCash reference
    order.shamcashRef   = scData.paymentRef || scData.ref;
    order.paymentStatus = 'pending';
    await order.save();

    // Update payment log
    payLog.txId        = scData.txId || scData.transactionId;
    payLog.status      = 'pending';
    payLog.rawResponse = scData;
    await payLog.save();

    res.json({
      success:    true,
      paymentUrl: scData.paymentUrl || scData.redirectUrl,
      txId:       payLog.txId,
      ref:        order.shamcashRef,
    });

  } catch (err) {
    // ShamCash API failed
    payLog.status      = 'failed';
    payLog.rawResponse = err.response?.data || { message: err.message };
    await payLog.save();

    if (global.logger) global.logger.error('ShamCash initiation failed', { err: err.message });

    // Development mock — returns a fake payment URL
    if (process.env.NODE_ENV === 'development') {
      console.log('\n💳 [DEV] Mock ShamCash Payment URL generated\n');
      return res.json({
        success:    true,
        paymentUrl: `/pages/payment-mock.html?order=${order.orderNumber}&amount=${order.total}`,
        txId:       `MOCK-${Date.now()}`,
        ref:        `REF-${order.orderNumber}`,
        _dev:       true,
      });
    }

    return res.status(502).json({
      success: false,
      message: 'تعذّر الاتصال ببوابة الدفع، يرجى المحاولة لاحقاً أو استخدام الدفع عند الاستلام',
    });
  }
}));

// ══════════════════════════════════════════════════════
//  POST /api/payments/shamcash/callback
//  Webhook called by ShamCash after payment
// ══════════════════════════════════════════════════════
router.post('/shamcash/callback', asyncHandler(async (req, res) => {
  const { txId, orderId, status, amount, currency, signature } = req.body;

  // 1. Verify signature
  if (!verifyCallbackSignature({ txId, orderId, status }, signature)) {
    if (global.logger) global.logger.warn('ShamCash callback: invalid signature', { body: req.body, ip: req.ip });
    return res.status(400).json({ success: false, message: 'Invalid signature' });
  }

  const Order      = getModel('Order');
  const PaymentLog = getModel('PaymentLog');

  const order = await Order.findOne({ orderNumber: orderId });
  if (!order) {
    return res.status(404).json({ success: false, message: 'Order not found' });
  }

  // Update payment log
  await PaymentLog.findOneAndUpdate(
    { txId },
    { status: status === 'SUCCESS' ? 'success' : 'failed', rawResponse: req.body },
    { upsert: true }
  );

  if (status === 'SUCCESS') {
    order.paymentStatus = 'paid';
    order.paymentStatus = 'paid';
    order.shamcashTxId  = txId;
    order.status        = 'confirmed';
    order.statusHistory.push({ status: 'confirmed', note: `دفع ناجح عبر شام كاش — رقم المعاملة: ${txId}` });

    // Decrement stock
    const Product = getModel('Product');
    for (const item of order.items) {
      if (item.variantId) {
        await Product.updateOne(
          { _id: item.product, 'variants._id': item.variantId },
          { $inc: { 'variants.$.stock': -item.qty, sold: item.qty } }
        );
      } else {
        await Product.updateOne({ _id: item.product }, { $inc: { totalStock: -item.qty, sold: item.qty } });
      }
    }

  } else {
    order.paymentStatus = 'failed';
    order.statusHistory.push({ status: 'pending', note: `فشل الدفع عبر شام كاش — الحالة: ${status}` });
  }

  await order.save();

  if (global.logger) {
    global.logger.info('ShamCash callback processed', { orderId, status, txId });
  }

  // ShamCash expects a 200 OK
  res.status(200).json({ success: true, message: 'Callback received' });
}));

// ══════════════════════════════════════════════════════
//  GET /api/payments/shamcash/status/:orderNumber
//  Check payment status (polling from frontend)
// ══════════════════════════════════════════════════════
router.get('/shamcash/status/:orderNumber', asyncHandler(async (req, res) => {
  const Order = getModel('Order');
  const order = await Order.findOne({ orderNumber: req.params.orderNumber })
    .select('orderNumber paymentStatus status total currency shamcashTxId');

  if (!order) {
    return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
  }

  res.json({
    success:       true,
    orderNumber:   order.orderNumber,
    paymentStatus: order.paymentStatus,
    orderStatus:   order.status,
    total:         order.total,
    currency:      order.currency,
    txId:          order.shamcashTxId,
  });
}));

// ══════════════════════════════════════════════════════
//  GET /api/payments/logs (admin)
// ══════════════════════════════════════════════════════
router.get('/logs', protect, asyncHandler(async (req, res) => {
  const PaymentLog = getModel('PaymentLog');
  const { page = 1, limit = 20 } = req.query;
  const total = await PaymentLog.countDocuments();
  const logs  = await PaymentLog.find()
    .sort('-createdAt')
    .skip((+page - 1) * +limit)
    .limit(+limit)
    .select('-rawRequest -rawResponse');
  res.json({ success: true, total, data: logs });
}));

module.exports = router;
