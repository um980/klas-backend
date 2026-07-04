// backend/routes/index.js — All remaining routes
'use strict';
const express  = require('express');
const jwt      = require('jsonwebtoken');
const slugify  = require('slugify');
const mongoose = require('mongoose');
const { protect, asyncHandler, upload, authLimiter } = require('../middleware/index');
const { cache } = require('../config/db');

const fn = n => mongoose.model(n);
const ah = asyncHandler;

// ══════════════════════════════════════════
//  PRODUCTS ROUTER
// ══════════════════════════════════════════
const productsRouter = express.Router();

productsRouter.get('/', ah(async (req, res) => {
  const { page=1,limit=12,sort='-createdAt',category,minPrice,maxPrice,search,featured } = req.query;
  const filter = { isActive: true };
  if (category) {
    const Category = fn('Category');
    const cat = mongoose.Types.ObjectId.isValid(category)
      ? await Category.findById(category)
      : await Category.findOne({ slug: category });
    if (cat) {
      const subs = await Category.find({ parent: cat._id }).select('_id');
      filter.category = { $in: [cat._id, ...subs.map(s=>s._id)] };
    }
  }
  if (minPrice || maxPrice) { filter.basePrice = {}; if(minPrice) filter.basePrice.$gte=+minPrice; if(maxPrice) filter.basePrice.$lte=+maxPrice; }
  if (featured==='true')    filter.isFeatured = true;
  if (search) filter.$or = [{ name:{$regex:search,$options:'i'} },{ tags:{$in:[new RegExp(search,'i')]} }];

  const skip  = (+page-1)*+limit;
  const total = await fn('Product').countDocuments(filter);
  const data  = await fn('Product').find(filter)
    .select('name slug basePrice discount images totalStock sold rating numReviews isFeatured variants category currency')
    .populate('category','name slug').sort(sort).skip(skip).limit(+limit).lean();
  res.json({ success:true, total, page:+page, pages:Math.ceil(total/+limit), data });
}));

productsRouter.get('/featured',     ah(async (req,res) => { const d=await fn('Product').find({isActive:true,isFeatured:true}).select('name slug basePrice discount images totalStock rating variants currency').limit(8).lean(); res.json({success:true,data:d}); }));
productsRouter.get('/bestsellers',  ah(async (req,res) => { const d=await fn('Product').find({isActive:true}).select('name slug basePrice discount images totalStock rating sold variants currency').sort('-sold').limit(8).lean(); res.json({success:true,data:d}); }));
productsRouter.get('/search',       ah(async (req,res) => {
  const { q } = req.query;
  if (!q||q.length<2) return res.json({success:true,data:[]});
  const d = await fn('Product').find({ isActive:true, $or:[{name:{$regex:q,$options:'i'}},{tags:{$in:[new RegExp(q,'i')]}}] }).select('name slug basePrice images currency').limit(8).lean();
  res.json({success:true,data:d});
}));
productsRouter.get('/:slug',        ah(async (req,res) => {
  const p = await fn('Product').findOne({slug:req.params.slug,isActive:true}).populate('category','name slug parent');
  if (!p) return res.status(404).json({success:false,message:'المنتج غير موجود'});
  res.json({success:true,data:p});
}));

// Admin CRUD
productsRouter.post('/', protect, upload.fields([{name:'images',maxCount:10},{name:'video',maxCount:1}]), ah(async (req,res) => {
  const data  = JSON.parse(req.body.data||'{}');
  const images= req.files?.images?.map(f=>`/uploads/images/${f.filename}`) || data.images || [];
  const video = req.files?.video?.[0] ? `/uploads/videos/${req.files.video[0].filename}` : null;
  if (!images.length) return res.status(400).json({success:false,message:'يجب رفع صورة واحدة على الأقل'});
  let slug = slugify(data.name||'product',{lower:true,strict:true,locale:'ar'});
  if (await fn('Product').findOne({slug})) slug += '-'+Date.now();
  const product = await fn('Product').create({...data,slug,images,video});
  res.status(201).json({success:true,message:'تم إنشاء المنتج',data:product});
}));
productsRouter.put('/:id', protect, upload.fields([{name:'images',maxCount:10},{name:'video',maxCount:1}]), ah(async (req,res) => {
  const p = await fn('Product').findById(req.params.id);
  if (!p) return res.status(404).json({success:false,message:'المنتج غير موجود'});
  const data = JSON.parse(req.body.data||'{}');
  if (req.files?.images?.length) data.images = req.files.images.map(f=>`/uploads/images/${f.filename}`);
  if (req.files?.video?.[0])     data.video  = `/uploads/videos/${req.files.video[0].filename}`;
  Object.assign(p,data); await p.save();
  res.json({success:true,message:'تم التحديث',data:p});
}));
productsRouter.delete('/:id', protect, ah(async (req,res) => {
  const p = await fn('Product').findById(req.params.id);
  if (!p) return res.status(404).json({success:false,message:'المنتج غير موجود'});
  await p.deleteOne();
  res.json({success:true,message:'تم الحذف'});
}));
productsRouter.patch('/:id/stock', protect, ah(async (req,res) => {
  const p = await fn('Product').findById(req.params.id);
  if (!p) return res.status(404).json({success:false,message:'المنتج غير موجود'});
  const {variantId,stock,totalStock} = req.body;
  if (variantId) { const v=p.variants.id(variantId); if(v) v.stock=+stock; }
  else p.totalStock = +totalStock;
  await p.save();
  res.json({success:true,data:p});
}));

module.exports.productsRouter = productsRouter;

// ══════════════════════════════════════════
//  CATEGORIES ROUTER
// ══════════════════════════════════════════
const categoriesRouter = express.Router();

categoriesRouter.get('/', ah(async (req,res) => {
  const cacheKey = 'categories_tree';
  const cached   = cache.get(cacheKey);
  if (cached) return res.json({success:true,data:cached,_cache:true});
  const cats = await fn('Category').find({isActive:true,parent:null}).sort('order')
    .populate({path:'children',match:{isActive:true},options:{sort:{order:1}}});
  cache.set(cacheKey,cats,300);
  res.json({success:true,data:cats});
}));
categoriesRouter.get('/flat', ah(async (req,res) => {
  const cats = await fn('Category').find({isActive:true}).sort('order');
  res.json({success:true,data:cats});
}));
categoriesRouter.post('/', protect, upload.single('image'), ah(async (req,res) => {
  const {name,nameEn,parent,order} = req.body;
  let slug = slugify(name,{lower:true,strict:true,locale:'ar'});
  if (await fn('Category').findOne({slug})) slug+='-'+Date.now();
  const image = req.file?`/uploads/images/${req.file.filename}`:null;
  const cat   = await fn('Category').create({name,nameEn,slug,parent:parent||null,image,order:+order||0});
  cache.del('categories_tree');
  res.status(201).json({success:true,data:cat});
}));
categoriesRouter.put('/:id', protect, upload.single('image'), ah(async (req,res) => {
  const cat = await fn('Category').findById(req.params.id);
  if (!cat) return res.status(404).json({success:false,message:'القسم غير موجود'});
  const {name,nameEn,parent,order,isActive} = req.body;
  if (name) { cat.name=name; cat.slug=slugify(name,{lower:true,strict:true,locale:'ar'}); }
  if (nameEn!==undefined)   cat.nameEn   = nameEn;
  if (parent!==undefined)   cat.parent   = parent||null;
  if (order!==undefined)    cat.order    = +order;
  if (isActive!==undefined) cat.isActive = isActive==='true'||isActive===true;
  if (req.file) cat.image = `/uploads/images/${req.file.filename}`;
  await cat.save(); cache.del('categories_tree');
  res.json({success:true,data:cat});
}));
categoriesRouter.delete('/:id', protect, ah(async (req,res) => {
  await fn('Category').findByIdAndDelete(req.params.id); cache.del('categories_tree');
  res.json({success:true,message:'تم الحذف'});
}));
module.exports.categoriesRouter = categoriesRouter;

// ══════════════════════════════════════════
//  ADMIN AUTH ROUTER
// ══════════════════════════════════════════
const adminRouter = express.Router();

adminRouter.post('/login', authLimiter, ah(async (req,res) => {
  const {email,password} = req.body;
  if (!email||!password) return res.status(400).json({success:false,message:'البريد وكلمة المرور مطلوبان'});
  const admin = await fn('Admin').findOne({email:email.toLowerCase().trim()});
  if (!admin) return res.status(401).json({success:false,message:'بيانات الدخول غير صحيحة'});
  if (admin.isLocked()) {
    const mins = Math.ceil((admin.lockUntil-Date.now())/60000);
    return res.status(423).json({success:false,message:`الحساب مقفل — حاول بعد ${mins} دقيقة`});
  }
  const ok = await admin.comparePassword(password);
  if (!ok) { await admin.incrementAttempts(); return res.status(401).json({success:false,message:'بيانات الدخول غير صحيحة'}); }
  admin.loginAttempts = 0; admin.lockUntil = undefined; admin.lastLogin = new Date();
  await admin.save();
  const token = jwt.sign({id:admin._id},process.env.JWT_SECRET,{expiresIn:process.env.JWT_EXPIRE||'7d'});
  if (global.logger) global.logger.info('Admin login',{email:admin.email,ip:req.ip});
  res.json({success:true,token,admin:{id:admin._id,name:admin.name,email:admin.email,role:admin.role}});
}));
adminRouter.get('/me', protect, (req,res) => res.json({success:true,data:req.admin}));
adminRouter.put('/change-password', protect, ah(async (req,res) => {
  const {currentPassword,newPassword} = req.body;
  if (!currentPassword||!newPassword||newPassword.length<8) return res.status(400).json({success:false,message:'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل'});
  const admin = await fn('Admin').findById(req.admin._id);
  if (!await admin.comparePassword(currentPassword)) return res.status(400).json({success:false,message:'كلمة المرور الحالية غير صحيحة'});
  admin.password = newPassword; await admin.save();
  res.json({success:true,message:'تم تغيير كلمة المرور'});
}));
module.exports.adminRouter = adminRouter;

// ══════════════════════════════════════════
//  COUPONS ROUTER
// ══════════════════════════════════════════
const couponsRouter = express.Router();
couponsRouter.post('/validate', ah(async (req,res) => {
  const {code,orderTotal} = req.body;
  const coupon = await fn('Coupon').findOne({code:code?.toUpperCase().trim()});
  if (!coupon) return res.status(404).json({success:false,message:'كود الخصم غير صحيح'});
  const v = coupon.isValid(+orderTotal||0);
  if (!v.valid) return res.status(400).json({success:false,message:v.msg});
  res.json({success:true,discount:coupon.calcDiscount(+orderTotal||0),type:coupon.type,value:coupon.value});
}));
couponsRouter.get('/',    protect, ah(async (req,res) => { res.json({success:true,data:await fn('Coupon').find().sort('-createdAt')}); }));
couponsRouter.post('/',   protect, ah(async (req,res) => { const c=await fn('Coupon').create(req.body); res.status(201).json({success:true,data:c}); }));
couponsRouter.put('/:id', protect, ah(async (req,res) => { const c=await fn('Coupon').findByIdAndUpdate(req.params.id,req.body,{new:true,runValidators:true}); if(!c)return res.status(404).json({success:false,message:'غير موجود'}); res.json({success:true,data:c}); }));
couponsRouter.delete('/:id',protect,ah(async(req,res)=>{await fn('Coupon').findByIdAndDelete(req.params.id);res.json({success:true,message:'تم الحذف'});}));
module.exports.couponsRouter = couponsRouter;

// ══════════════════════════════════════════
//  SHIPPING ROUTER
// ══════════════════════════════════════════
const shippingRouter = express.Router();
shippingRouter.get('/',   ah(async(req,res)=>{res.json({success:true,data:await fn('ShippingRate').find({isActive:true}).sort('province')});}));
shippingRouter.put('/',   protect,ah(async(req,res)=>{
  const {rates}=req.body;
  const ops=rates.map(r=>({updateOne:{filter:{province:r.province},update:{$set:{cost:r.cost,days:r.days,currency:r.currency||'SYP'}},upsert:true}}));
  await fn('ShippingRate').bulkWrite(ops);
  res.json({success:true,message:'تم تحديث أسعار الشحن'});
}));
module.exports.shippingRouter = shippingRouter;

// ══════════════════════════════════════════
//  BANNERS ROUTER
// ══════════════════════════════════════════
const bannersRouter = express.Router();
bannersRouter.get('/',     ah(async(req,res)=>{res.json({success:true,data:await fn('Banner').find({isActive:true}).sort('order')});}));
bannersRouter.post('/',   protect,upload.single('image'),ah(async(req,res)=>{if(!req.file)return res.status(400).json({success:false,message:'صورة البنر مطلوبة'});const b=await fn('Banner').create({...req.body,image:`/uploads/images/${req.file.filename}`});res.status(201).json({success:true,data:b});}));
bannersRouter.put('/:id', protect,upload.single('image'),ah(async(req,res)=>{const b=await fn('Banner').findById(req.params.id);if(!b)return res.status(404).json({success:false,message:'غير موجود'});Object.assign(b,req.body);if(req.file)b.image=`/uploads/images/${req.file.filename}`;await b.save();res.json({success:true,data:b});}));
bannersRouter.delete('/:id',protect,ah(async(req,res)=>{await fn('Banner').findByIdAndDelete(req.params.id);res.json({success:true,message:'تم الحذف'});}));
module.exports.bannersRouter = bannersRouter;
