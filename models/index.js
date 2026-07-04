// backend/models/index.js  — All KLAS v2 Models
'use strict';
const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');
const { encrypt, decrypt } = require('../config/security');

// ══════════════════════════════════════════
//  CATEGORY
// ══════════════════════════════════════════
const CategorySchema = new mongoose.Schema({
  name:     { type: String, required: true, trim: true },
  nameEn:   { type: String, trim: true },
  slug:     { type: String, lowercase: true, trim: true, unique: true },
  parent:   { type: mongoose.Schema.Types.ObjectId, ref: 'Category', default: null },
  image:    { type: String },
  isActive: { type: Boolean, default: true },
  order:    { type: Number, default: 0 },
}, { timestamps: true, toJSON: { virtuals: true } });

CategorySchema.virtual('children', {
  ref: 'Category', localField: '_id', foreignField: 'parent',
});
CategorySchema.index({ slug: 1 });
CategorySchema.index({ parent: 1, isActive: 1 });
mongoose.model('Category', CategorySchema);

// ══════════════════════════════════════════
//  PRODUCT
// ══════════════════════════════════════════
const VariantSchema = new mongoose.Schema({
  color: String, colorHex: String, size: String,
  price: { type: Number, required: true, min: 0 },
  stock: { type: Number, default: 0, min: 0 },
  sku:   String,
  images:[String],
}, { _id: true });

const ProductSchema = new mongoose.Schema({
  name:        { type: String, required: true, trim: true, maxlength: 200 },
  nameEn:      { type: String, trim: true },
  slug:        { type: String, unique: true, lowercase: true, trim: true },
  description: { type: String, required: true, maxlength: 5000 },
  category:    { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
  basePrice:   { type: Number, required: true, min: 0 },
  costPrice:   { type: Number, default: 0 },
  currency:    { type: String, default: 'SYP', enum: ['SYP', 'USD'] },
  images:      [{ type: String, required: true }],
  video:       String,
  variants:    [VariantSchema],
  totalStock:  { type: Number, default: 0 },
  sold:        { type: Number, default: 0 },
  rating:      { type: Number, default: 0, min: 0, max: 5 },
  numReviews:  { type: Number, default: 0 },
  discount:    { type: Number, default: 0, min: 0, max: 100 },
  isActive:    { type: Boolean, default: true },
  isFeatured:  { type: Boolean, default: false },
  tags:        [String],
  reviews: [{
    name:    { type: String, required: true },
    rating:  { type: Number, required: true, min: 1, max: 5 },
    comment: String,
    date:    { type: Date, default: Date.now },
  }],
}, { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } });

ProductSchema.virtual('finalPrice').get(function () {
  return this.discount > 0 ? +(this.basePrice * (1 - this.discount / 100)).toFixed(0) : this.basePrice;
});
ProductSchema.virtual('inStock').get(function () {
  if (this.variants.length) return this.variants.some(v => v.stock > 0);
  return this.totalStock > 0;
});
ProductSchema.pre('save', function (next) {
  if (this.variants.length) this.totalStock = this.variants.reduce((s, v) => s + v.stock, 0);
  if (this.reviews.length) {
    this.numReviews = this.reviews.length;
    this.rating     = +(this.reviews.reduce((s, r) => s + r.rating, 0) / this.numReviews).toFixed(1);
  }
  next();
});
ProductSchema.index({ name: 'text', description: 'text', tags: 'text' });
ProductSchema.index({ category: 1, isActive: 1 });
ProductSchema.index({ slug: 1 });
ProductSchema.index({ isFeatured: 1, isActive: 1 });
ProductSchema.index({ sold: -1 });
mongoose.model('Product', ProductSchema);

// ══════════════════════════════════════════
//  ORDER  (phone encrypted at rest)
// ══════════════════════════════════════════
const OrderItemSchema = new mongoose.Schema({
  product:   { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  name:      { type: String, required: true },
  image:     String,
  price:     { type: Number, required: true },
  qty:       { type: Number, required: true, min: 1 },
  variantId: mongoose.Schema.Types.ObjectId,
  color:     String, size: String,
}, { _id: false });

const OrderSchema = new mongoose.Schema({
  orderNumber: { type: String, unique: true },
  customer: {
    fullName:      { type: String, required: true, trim: true },
    phoneEncrypted:{ type: String },           // encrypted storage
    phoneHash:     { type: String, index: true },// for lookup
    province:      { type: String, required: true },
    city:          { type: String },
    address:       { type: String, required: true, trim: true },
  },
  items:         [OrderItemSchema],
  subtotal:      { type: Number, required: true },
  shippingCost:  { type: Number, required: true, default: 0 },
  discount:      { type: Number, default: 0 },
  total:         { type: Number, required: true },
  currency:      { type: String, default: 'SYP' },
  couponCode:    String,
  paymentMethod: { type: String, enum: ['cash_on_delivery', 'shamcash'], default: 'cash_on_delivery' },
  paymentStatus: { type: String, enum: ['unpaid', 'pending', 'paid', 'failed', 'refunded'], default: 'unpaid' },
  shamcashTxId:  String,
  shamcashRef:   String,
  status:        { type: String, enum: ['pending','confirmed','processing','shipped','delivered','cancelled'], default: 'pending' },
  statusHistory: [{ status: String, note: String, date: { type: Date, default: Date.now } }],
  adminNote:     String,
  isVerified:    { type: Boolean, default: false },
  verifiedAt:    Date,
  ip:            String,
}, { timestamps: true });

// Virtual getter/setter for phone (encrypts on write, decrypts on read)
OrderSchema.virtual('customer.phone')
  .get(function () { return decrypt(this.customer.phoneEncrypted); })
  .set(function (phone) {
    const { hashPhone, encrypt } = require('../config/security');
    this.customer.phoneEncrypted = encrypt(phone);
    this.customer.phoneHash      = hashPhone(phone);
  });

OrderSchema.pre('save', async function (next) {
  if (!this.orderNumber) {
    const count      = await mongoose.model('Order').countDocuments();
    this.orderNumber = `KLAS-${String(count + 1).padStart(6, '0')}`;
  }
  next();
});

OrderSchema.set('toJSON', {
  virtuals: true,
  transform(doc, ret) {
    // Never expose encrypted field directly
    delete ret.customer?.phoneEncrypted;
    delete ret.customer?.phoneHash;
    return ret;
  },
});

OrderSchema.index({ orderNumber: 1 });
OrderSchema.index({ 'customer.phoneHash': 1 });
OrderSchema.index({ status: 1, createdAt: -1 });
OrderSchema.index({ paymentStatus: 1 });
mongoose.model('Order', OrderSchema);

// ══════════════════════════════════════════
//  ADMIN
// ══════════════════════════════════════════
const AdminSchema = new mongoose.Schema({
  email:         { type: String, required: true, unique: true, lowercase: true, trim: true },
  password:      { type: String, required: true, minlength: 8 },
  name:          { type: String, default: 'مدير المتجر' },
  role:          { type: String, enum: ['superadmin', 'admin'], default: 'admin' },
  lastLogin:     Date,
  loginAttempts: { type: Number, default: 0 },
  lockUntil:     Date,
  twoFASecret:   String,
  refreshTokens: [{ token: String, expiresAt: Date }],
}, { timestamps: true });

AdminSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 14); // cost 14 for production
  next();
});
AdminSchema.methods.comparePassword = function (plain)  { return bcrypt.compare(plain, this.password); };
AdminSchema.methods.isLocked        = function ()        { return this.lockUntil && this.lockUntil > Date.now(); };
AdminSchema.methods.incrementAttempts = async function () {
  this.loginAttempts += 1;
  if (this.loginAttempts >= parseInt(process.env.MAX_LOGIN_ATTEMPTS) || 5) {
    this.lockUntil     = new Date(Date.now() + (parseInt(process.env.LOCK_TIME_MINUTES) || 30) * 60000);
    this.loginAttempts = 0;
  }
  return this.save();
};
mongoose.model('Admin', AdminSchema);

// ══════════════════════════════════════════
//  OTP (TTL index — auto-delete after 5 min)
// ══════════════════════════════════════════
const OTPSchema = new mongoose.Schema({
  phoneHash:  { type: String, required: true, index: true },
  code:       { type: String, required: true },  // hashed
  orderData:  mongoose.Schema.Types.Mixed,
  attempts:   { type: Number, default: 0 },
  createdAt:  { type: Date, default: Date.now, expires: (parseInt(process.env.OTP_EXPIRES_MINUTES) || 5) * 60 },
});
mongoose.model('OTP', OTPSchema);

// ══════════════════════════════════════════
//  COUPON
// ══════════════════════════════════════════
const CouponSchema = new mongoose.Schema({
  code:      { type: String, required: true, unique: true, uppercase: true, trim: true },
  type:      { type: String, enum: ['percentage', 'fixed'], required: true },
  value:     { type: Number, required: true, min: 0 },
  minOrder:  { type: Number, default: 0 },
  maxUses:   { type: Number, default: null },
  usedCount: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
  isActive:  { type: Boolean, default: true },
}, { timestamps: true });

CouponSchema.methods.isValid = function (total) {
  if (!this.isActive)            return { valid: false, msg: 'الكوبون غير نشط' };
  if (new Date() > this.expiresAt) return { valid: false, msg: 'انتهت صلاحية الكوبون' };
  if (this.maxUses && this.usedCount >= this.maxUses) return { valid: false, msg: 'تجاوز الكوبون حد الاستخدام' };
  if (total < this.minOrder)     return { valid: false, msg: `الحد الأدنى للطلب ${this.minOrder.toLocaleString('ar-SY')} ل.س` };
  return { valid: true };
};
CouponSchema.methods.calcDiscount = function (total) {
  return this.type === 'percentage' ? Math.round(total * this.value / 100) : Math.min(this.value, total);
};
mongoose.model('Coupon', CouponSchema);

// ══════════════════════════════════════════
//  SHIPPING RATE (Syrian provinces)
// ══════════════════════════════════════════
const ShippingRateSchema = new mongoose.Schema({
  province: { type: String, required: true, unique: true },
  cost:     { type: Number, required: true, min: 0 },
  currency: { type: String, default: 'SYP' },
  days:     { type: String, default: '2-4 أيام' },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });
mongoose.model('ShippingRate', ShippingRateSchema);

// ══════════════════════════════════════════
//  BANNER
// ══════════════════════════════════════════
const BannerSchema = new mongoose.Schema({
  title:    String,
  subtitle: String,
  image:    { type: String, required: true },
  link:     String,
  order:    { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });
mongoose.model('Banner', BannerSchema);

// ══════════════════════════════════════════
//  PAYMENT LOG (ShamCash transactions)
// ══════════════════════════════════════════
const PaymentLogSchema = new mongoose.Schema({
  orderId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
  orderNumber: String,
  provider:  { type: String, default: 'shamcash' },
  txId:      String,
  amount:    Number,
  currency:  String,
  status:    { type: String, enum: ['initiated','pending','success','failed','refunded'], default: 'initiated' },
  rawRequest:  mongoose.Schema.Types.Mixed,
  rawResponse: mongoose.Schema.Types.Mixed,
  ip:        String,
}, { timestamps: true });
PaymentLogSchema.index({ txId: 1 });
PaymentLogSchema.index({ orderId: 1 });
mongoose.model('PaymentLog', PaymentLogSchema);

console.log('✅ All models registered');
