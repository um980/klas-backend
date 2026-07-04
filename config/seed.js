// backend/config/seed.js — Syria Edition seed
'use strict';
require('dotenv').config({ path: require('path').join(__dirname,'../.env') });
const mongoose = require('mongoose');
require('../models/index');

const SYRIA_PROVINCES = [
  { province:'دمشق',         cost:5000,  days:'نفس اليوم — 24 ساعة' },
  { province:'ريف دمشق',    cost:8000,  days:'1-2 يوم' },
  { province:'حلب',          cost:12000, days:'2-3 أيام' },
  { province:'حمص',          cost:10000, days:'1-2 يوم' },
  { province:'حماة',         cost:11000, days:'2-3 أيام' },
  { province:'اللاذقية',     cost:12000, days:'2-3 أيام' },
  { province:'طرطوس',        cost:12000, days:'2-3 أيام' },
  { province:'إدلب',         cost:15000, days:'3-5 أيام' },
  { province:'دير الزور',    cost:18000, days:'3-5 أيام' },
  { province:'الرقة',        cost:18000, days:'3-5 أيام' },
  { province:'الحسكة',       cost:18000, days:'3-5 أيام' },
  { province:'القنيطرة',     cost:10000, days:'1-2 يوم' },
  { province:'السويداء',     cost:10000, days:'1-2 يوم' },
  { province:'درعا',         cost:10000, days:'1-2 يوم' },
];

const connectDB = require('./db');

async function seed() {
  await connectDB();
  const Admin        = mongoose.model('Admin');
  const ShippingRate = mongoose.model('ShippingRate');
  const Coupon       = mongoose.model('Coupon');
  const Category     = mongoose.model('Category');

  console.log('🌱 Seeding KLAS v2 Syria database...\n');

  // ── Admin ────────────────────────────────────────────
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@klas.sy';
  if (!await Admin.findOne({ email: adminEmail })) {
    await Admin.create({
      email:    adminEmail,
      password: process.env.ADMIN_PASSWORD || 'Admin@KLAS_Syria2025!',
      name:     'مدير KLAS سوريا',
      role:     'superadmin',
    });
    console.log('✅ Admin created:', adminEmail);
  } else {
    console.log('ℹ️  Admin already exists');
  }

  // ── Shipping rates ────────────────────────────────────
  await ShippingRate.deleteMany({});
  await ShippingRate.insertMany(SYRIA_PROVINCES.map(p => ({ ...p, currency: 'SYP' })));
  console.log(`✅ ${SYRIA_PROVINCES.length} Syrian provinces seeded`);

  // ── Categories ────────────────────────────────────────
  const slugify = require('slugify');
  const catCount = await Category.countDocuments();
  if (catCount === 0) {
    const parents = [
      { name:'ملابس رجالية', nameEn:'Men Fashion', order:1 },
      { name:'ملابس نسائية', nameEn:'Women Fashion', order:2 },
      { name:'ملابس أطفال',  nameEn:'Kids',          order:3 },
      { name:'أحذية وحقائب', nameEn:'Shoes & Bags',  order:4 },
      { name:'إلكترونيات',   nameEn:'Electronics',   order:5 },
      { name:'عناية وجمال',  nameEn:'Beauty',        order:6 },
      { name:'منزل وديكور',  nameEn:'Home Decor',    order:7 },
    ];
    const childMap = {
      'ملابس رجالية': ['قمصان','بناطيل','جاكيتات','كنزات'],
      'ملابس نسائية': ['فساتين','عبايات','بلوزات','تنانير'],
      'ملابس أطفال':  ['أولاد','بنات','مواليد'],
      'أحذية وحقائب': ['أحذية رجالية','أحذية نسائية','حقائب'],
      'إلكترونيات':   ['هواتف','سماعات','إكسسوارات'],
      'عناية وجمال':  ['عطور','مكياج','عناية بشرة'],
      'منزل وديكور':  ['مطبخ','ديكور','إضاءة'],
    };
    for (const p of parents) {
      const slug = slugify(p.name,{lower:true,strict:true,locale:'ar'})+'-'+Date.now();
      const parent = await Category.create({...p, slug});
      for (const s of childMap[p.name]||[]) {
        await Category.create({ name:s, slug: slugify(s,{lower:true,strict:true,locale:'ar'})+'-'+Date.now(), parent:parent._id });
      }
    }
    console.log('✅ Categories seeded');
  }

  // ── Demo coupons ──────────────────────────────────────
  const couponCount = await Coupon.countDocuments();
  if (couponCount === 0) {
    await Coupon.insertMany([
      { code:'KLAS15',   type:'percentage', value:15, minOrder:50000,  maxUses:200, expiresAt:new Date('2026-12-31') },
      { code:'SYRIA20',  type:'percentage', value:20, minOrder:100000, maxUses:100, expiresAt:new Date('2026-12-31') },
      { code:'WELCOME',  type:'fixed',      value:25000, minOrder:0,   maxUses:500, expiresAt:new Date('2026-12-31') },
    ]);
    console.log('✅ Demo coupons seeded (KLAS15, SYRIA20, WELCOME)');
  }

  console.log('\n✨ Seed complete!\n');
  console.log('━'.repeat(40));
  console.log('  Admin Email:    ', process.env.ADMIN_EMAIL    || 'admin@klas.sy');
  console.log('  Admin Password: ', process.env.ADMIN_PASSWORD || 'Admin@KLAS_Syria2025!');
  console.log('━'.repeat(40));
  console.log('  ⚠️  غيّر كلمة المرور فور الدخول!\n');

  process.exit(0);
}

seed().catch(err => { console.error('❌ Seed failed:', err); process.exit(1); });
