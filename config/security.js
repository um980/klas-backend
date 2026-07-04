// backend/config/security.js
'use strict';
const crypto = require('crypto');

const ALGO = 'aes-256-gcm';
const KEY  = Buffer.from((process.env.ENCRYPTION_KEY || '').padEnd(32, '0').slice(0, 32));

/**
 * Encrypt sensitive data (phone, address)
 */
function encrypt(text) {
  if (!text) return text;
  const iv  = crypto.randomBytes(16);
  const cip = crypto.createCipheriv(ALGO, KEY, iv);
  let enc   = cip.update(String(text), 'utf8', 'hex');
  enc      += cip.final('hex');
  const tag = cip.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc}`;
}

/**
 * Decrypt sensitive data
 */
function decrypt(encrypted) {
  if (!encrypted || !encrypted.includes(':')) return encrypted;
  try {
    const [ivHex, tagHex, enc] = encrypted.split(':');
    const iv  = Buffer.from(ivHex,  'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const dec = crypto.createDecipheriv(ALGO, KEY, iv);
    dec.setAuthTag(tag);
    let plain  = dec.update(enc, 'hex', 'utf8');
    plain     += dec.final('utf8');
    return plain;
  } catch {
    return encrypted; // fallback if not encrypted
  }
}

/**
 * Hash phone number for lookups (one-way)
 */
function hashPhone(phone) {
  return crypto.createHmac('sha256', process.env.JWT_SECRET || 'secret')
    .update(String(phone))
    .digest('hex');
}

/**
 * Generate cryptographically secure OTP
 */
function generateOTP(length = 6) {
  const max   = Math.pow(10, length);
  const bytes = crypto.randomBytes(4);
  const num   = bytes.readUInt32BE(0) % max;
  return String(num).padStart(length, '0');
}

/**
 * Constant-time string comparison (prevents timing attacks)
 */
function safeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    // Still compare to prevent timing leak on length
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Sanitize object — strip dangerous keys
 */
function sanitizeInput(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const dangerous = ['$where', '$expr', 'constructor', '__proto__', 'prototype'];
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (dangerous.includes(k) || k.startsWith('$')) continue;
    clean[k] = typeof v === 'object' ? sanitizeInput(v) : String(v).slice(0, 2000);
  }
  return clean;
}

module.exports = { encrypt, decrypt, hashPhone, generateOTP, safeCompare, sanitizeInput };
