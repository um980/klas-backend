// backend/config/db.js
const mongoose = require('mongoose');

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGO_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    console.log(`✅ MongoDB: ${conn.connection.host}`);
    mongoose.connection.on('error',        err => logger.error('MongoDB error', { err }));
    mongoose.connection.on('disconnected', ()  => { logger.warn('MongoDB disconnected'); setTimeout(connectDB, 5000); });
  } catch (err) {
    console.error('❌ MongoDB failed:', err.message);
    process.exit(1);
  }
};

module.exports = connectDB;

// ─────────────────────────────────────────────────
// Logger (winston)
// ─────────────────────────────────────────────────
const path    = require('path');
const fs      = require('fs');
const winston = require('winston');

const logsDir = path.join(__dirname, '../logs');
if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });

const logger = winston.createLogger({
  level: process.env.NODE_ENV === 'production' ? 'warn' : 'debug',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: path.join(logsDir, 'error.log'),   level: 'error', maxsize: 5*1024*1024, maxFiles: 5 }),
    new winston.transports.File({ filename: path.join(logsDir, 'combined.log'),               maxsize: 5*1024*1024, maxFiles: 5 }),
    ...(process.env.NODE_ENV !== 'production'
      ? [new winston.transports.Console({ format: winston.format.combine(winston.format.colorize(), winston.format.simple()) })]
      : []
    ),
  ],
  exceptionHandlers: [new winston.transports.File({ filename: path.join(logsDir, 'exceptions.log') })],
});

global.logger = logger;
module.exports.logger = logger;

// ─────────────────────────────────────────────────
// In-memory cache
// ─────────────────────────────────────────────────
const NodeCache = require('node-cache');
const cache     = new NodeCache({ stdTTL: parseInt(process.env.CACHE_TTL) || 300, checkperiod: 60 });
module.exports.cache = cache;
