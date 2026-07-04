// backend/middleware/index.js — KLAS v2 Middleware
'use strict';
const jwt      = require('jsonwebtoken');
const multer   = require('multer');
const path     = require('path');
const fs       = require('fs');
const rateLimit = require('express-rate-limit');
const { validationResult } = require('express-validator');
const mongoose = require('mongoose');

// ── Async handler wrapper ─────────────────────────────
const asyncHandler = fn => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
module.exports.asyncHandler = asyncHandler;

// ══════════════════════════════════════════════════════
//  AUTH MIDDLEWARE
// ══════════════════════════════════════════════════════
module.exports.protect = asyncHandler(async (req, res, next) => {
  let token;

  if (req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'يجب تسجيل الدخول أولاً' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const Admin   = mongoose.model('Admin');
    const admin   = await Admin.findById(decoded.id).select('-password -refreshTokens -twoFASecret');

    if (!admin) {
      return res.status(401).json({ success: false, message: 'المدير غير موجود' });
    }

    req.admin = admin;
    next();
  } catch (err) {
    const msg = err.name === 'TokenExpiredError'
      ? 'انتهت جلسة العمل، يرجى تسجيل الدخول مجدداً'
      : 'رمز التحقق غير صالح';
    return res.status(401).json({ success: false, message: msg });
  }
});

// ══════════════════════════════════════════════════════
//  VALIDATION MIDDLEWARE
// ══════════════════════════════════════════════════════
module.exports.validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      message: errors.array()[0].msg,
      errors:  errors.array(),
    });
  }
  next();
};

// ══════════════════════════════════════════════════════
//  RATE LIMITERS
// ══════════════════════════════════════════════════════
module.exports.apiLimiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  max:      parseInt(process.env.RATE_LIMIT_MAX)        || 100,
  message:  { success: false, message: 'طلبات كثيرة جداً، يرجى الانتظار قليلاً' },
  standardHeaders: true,
  legacyHeaders:   false,
  keyGenerator: req => req.ip,
});

module.exports.authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'محاولات دخول كثيرة، حاول بعد 15 دقيقة' },
  skipSuccessfulRequests: true,
});

module.exports.otpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 5,
  message: { success: false, message: 'طلبات OTP كثيرة، حاول بعد 5 دقائق' },
});

module.exports.paymentLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: { success: false, message: 'طلبات دفع كثيرة، حاول لاحقاً' },
});

// ══════════════════════════════════════════════════════
//  FILE UPLOAD MIDDLEWARE
// ══════════════════════════════════════════════════════
const UPLOAD_DIR = path.join(__dirname, '../uploads');
['images', 'videos'].forEach(sub => {
  const dir = path.join(UPLOAD_DIR, sub);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const sub = file.fieldname === 'video' ? 'videos' : 'images';
    cb(null, path.join(UPLOAD_DIR, sub));
  },
  filename: (req, file, cb) => {
    const ext  = path.extname(file.originalname).toLowerCase();
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}${ext}`;
    cb(null, name);
  },
});

const fileFilter = (req, file, cb) => {
  const allowed = /jpeg|jpg|png|webp|mp4|mov|webm/;
  const ext     = path.extname(file.originalname).toLowerCase().slice(1);
  if (allowed.test(ext)) return cb(null, true);
  cb(new Error('نوع الملف غير مدعوم'));
};

module.exports.upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: parseInt(process.env.MAX_FILE_SIZE) || 5 * 1024 * 1024 },
});

// ══════════════════════════════════════════════════════
//  GLOBAL ERROR HANDLER
// ══════════════════════════════════════════════════════
module.exports.errorHandler = (err, req, res, next) => {
  // Log all errors
  if (global.logger) {
    global.logger.error(err.message, {
      stack: err.stack,
      url:   req.originalUrl,
      method:req.method,
      ip:    req.ip,
    });
  } else {
    console.error('🔴', err.message);
  }

  let status  = err.statusCode || 500;
  let message = err.message    || 'خطأ داخلي في الخادم';

  if (err.name === 'ValidationError') {
    status  = 400;
    message = Object.values(err.errors).map(e => e.message).join(', ');
  }
  if (err.code === 11000) {
    status  = 400;
    message = 'هذه القيمة مستخدمة مسبقاً';
  }
  if (err.name === 'JsonWebTokenError')  { status = 401; message = 'رمز التحقق غير صالح'; }
  if (err.name === 'TokenExpiredError')  { status = 401; message = 'انتهت الجلسة'; }
  if (err.name === 'CastError')          { status = 400; message = 'معرّف غير صالح'; }
  if (err.type  === 'entity.too.large')  { status = 413; message = 'حجم الطلب كبير جداً'; }

  // Never expose stack in production
  res.status(status).json({
    success: false,
    message,
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
};

// ══════════════════════════════════════════════════════
//  REQUEST LOGGER MIDDLEWARE (audit trail)
// ══════════════════════════════════════════════════════
module.exports.auditLog = (req, res, next) => {
  if (global.logger && req.path.includes('/admin')) {
    global.logger.info('Admin request', {
      method: req.method,
      path:   req.path,
      ip:     req.ip,
      admin:  req.admin?.email,
    });
  }
  next();
};

// ══════════════════════════════════════════════════════
//  SECURITY HEADERS extra
// ══════════════════════════════════════════════════════
module.exports.securityHeaders = (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options',        'DENY');
  res.setHeader('X-XSS-Protection',       '1; mode=block');
  res.removeHeader('X-Powered-By');
  next();
};
