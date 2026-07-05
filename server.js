// backend/server.js — KLAS v2 | Syria Edition
'use strict';
require('dotenv').config();

const express        = require('express');
const cors           = require('cors');
const helmet         = require('helmet');
const compression    = require('compression');
const morgan         = require('morgan');
const mongoSanitize  = require('express-mongo-sanitize');
const hpp            = require('hpp');
const path           = require('path');
const mongoose       = require('mongoose');

// ── Bootstrap ─────────────────────────────────────────
const connectDB      = require('./config/db');
require('./config/db');          // initializes logger + cache
require('./models/index');       // register all models

// ── Routes ────────────────────────────────────────────
const ordersRouter   = require('./routes/orders');
const paymentsRouter = require('./routes/payments');
const {
  productsRouter, categoriesRouter, adminRouter,
  couponsRouter,  shippingRouter,   bannersRouter,
} = require('./routes/index');

const { errorHandler, apiLimiter, securityHeaders } = require('./middleware/index');
const analyticsRouter = require('./routes/analytics');

const app = express();

// ── Connect DB ────────────────────────────────────────
connectDB().then(async () => {
  try {
    const Admin = mongoose.model("Admin");
    const count = await Admin.countDocuments();
    if (count === 0) {
      console.log("🌱 No admin — running auto-seed...");
      const { execSync } = require("child_process");
      execSync("node config/seed.js", { stdio: "inherit", cwd: __dirname });
    }
  } catch(e) { console.log("⚠️ Seed skipped:", e.message); }
});

// ── Trust proxy (Render / Netlify / CF) ──────────────
app.set('trust proxy', 1);

// ── Helmet — security headers ─────────────────────────
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:  ["'self'"],
      scriptSrc:   ["'self'", "'unsafe-inline'", 'cdn.jsdelivr.net', 'fonts.googleapis.com'],
      styleSrc:    ["'self'", "'unsafe-inline'", 'cdn.jsdelivr.net', 'fonts.googleapis.com'],
      fontSrc:     ["'self'", 'fonts.gstatic.com', 'cdn.jsdelivr.net'],
      imgSrc:      ["'self'", 'data:', 'blob:', '*.cloudinary.com'],
      connectSrc:  ["'self'", process.env.SHAMCASH_BASE_URL || 'https://api.shamcash.com'].filter(Boolean),
      objectSrc:   ["'none'"],
      frameSrc:    ["'none'"],
    },
  },
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

// ── CORS ──────────────────────────────────────────────
const allowedOrigins = [
  process.env.FRONTEND_URL,
  process.env.ADMIN_URL,
  'http://localhost:3000',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
  'http://127.0.0.1:3000',
].filter(Boolean);

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.some(o => origin.startsWith(o))) return cb(null, true);
    if (global.logger) global.logger.warn(`CORS blocked: ${origin}`);
    return cb(null, false); // silently reject instead of error
  },
  credentials: true,
  methods:     ['GET','POST','PUT','PATCH','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization','X-Requested-With'],
  maxAge: 86400,
}));

// ── Body parsers ──────────────────────────────────────
app.use(express.json({ limit: '10mb', strict: true }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ── Security middleware ───────────────────────────────
app.use(mongoSanitize({             // prevent NoSQL injection
  replaceWith: '_',
  onSanitize: ({ req, key }) => { if (global.logger) global.logger.warn(`MongoSanitize: removed key "${key}"`, { ip: req.ip }); },
}));
app.use(hpp({ whitelist: ['sort', 'fields', 'page', 'limit'] }));  // prevent HTTP param pollution
app.use(securityHeaders);

// ── Compression ───────────────────────────────────────
app.use(compression({ level: 6, threshold: 1024 }));

// ── Logging ───────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev', {
    skip: (req) => req.path === '/api/health',
    stream: { write: msg => global.logger ? global.logger.http(msg.trim()) : console.log(msg.trim()) },
  }));
}

// ── Static files ──────────────────────────────────────
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
  maxAge: '7d',
  etag:   true,
  setHeaders: (res, filePath) => {
    // No directory listing
    if (filePath.endsWith('/')) res.status(403).end();
  },
}));

// ── Global rate limit ─────────────────────────────────
app.use('/api/', apiLimiter);

// ── Routes ────────────────────────────────────────────
app.use('/api/products',   productsRouter);
app.use('/api/orders',     ordersRouter);
app.use('/api/payments',   paymentsRouter);
app.use('/api/admin',      adminRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/coupons',    couponsRouter);
app.use('/api/shipping',   shippingRouter);
app.use('/api/banners',    bannersRouter);
app.use('/api',            analyticsRouter);

// ── Health check ──────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({
    success: true,
    status:  'KLAS v2 API — Syria Edition ✅',
    time:    new Date().toISOString(),
    db:      mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    env:     process.env.NODE_ENV,
  });
});

// ── 404 ───────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ success: false, message: `المسار ${req.originalUrl} غير موجود` });
});

// ── Global error handler ──────────────────────────────
app.use(errorHandler);

// ── Start server ──────────────────────────────────────
const PORT   = parseInt(process.env.PORT) || 5000;
const server = app.listen(PORT, () => {
  if (global.logger) global.logger.info(`🚀 KLAS v2 API on port ${PORT} [${process.env.NODE_ENV}]`);
  console.log(`\n🚀 KLAS v2 API — http://localhost:${PORT}/api/health\n`);
});

// ── Graceful shutdown ─────────────────────────────────
const shutdown = (signal) => {
  if (global.logger) global.logger.info(`${signal} received — shutting down`);
  server.close(() => {
    mongoose.connection.close(false, () => {
      console.log('🔴 Server closed');
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(1), 10000);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  if (global.logger) global.logger.error('Unhandled Rejection', { reason });
  else console.error('Unhandled Rejection:', reason);
});

module.exports = app;
