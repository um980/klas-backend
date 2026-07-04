// backend/config/notifications.js — WhatsApp Admin Notifications
'use strict';
const axios = require('axios');

/**
 * إرسال إشعار واتساب للمدير عند ورود طلب جديد
 */
async function notifyAdminNewOrder(order) {
  const adminPhone = process.env.ADMIN_WHATSAPP_PHONE;
  if (!adminPhone || process.env.NODE_ENV !== 'production') {
    console.log(`\n🔔 [DEV] New order notification: ${order.orderNumber}\n`);
    return;
  }

  const items = (order.items || [])
    .map(i => `• ${i.name} × ${i.qty}`)
    .join('\n');

  const msg = `🛍️ *طلب جديد — KLAS*

📦 *رقم الطلب:* ${order.orderNumber}
👤 *العميل:* ${order.customer?.fullName}
📍 *المحافظة:* ${order.customer?.province}
💰 *الإجمالي:* ${Number(order.total).toLocaleString('ar-SY')} ل.س
💳 *الدفع:* ${order.paymentMethod === 'shamcash' ? 'شام كاش 💳' : 'عند الاستلام 💵'}

*المنتجات:*
${items}

🔗 راجع الطلب في لوحة التحكم`;

  try {
    if (process.env.TWILIO_ACCOUNT_SID) {
      const twilio = require('twilio')(
        process.env.TWILIO_ACCOUNT_SID,
        process.env.TWILIO_AUTH_TOKEN
      );
      await twilio.messages.create({
        body: msg,
        from: process.env.TWILIO_WHATSAPP_FROM,
        to:   `whatsapp:${adminPhone}`,
      });
    } else if (process.env.WHATSAPP_API_KEY) {
      const clean = adminPhone.replace(/\+/g, '').replace(/\s/g, '');
      await axios.get(process.env.WHATSAPP_API_URL, {
        params: { phone: clean, text: msg, apikey: process.env.WHATSAPP_API_KEY },
        timeout: 8000,
      });
    }

    if (global.logger) global.logger.info('Admin notified of new order', { orderNumber: order.orderNumber });
  } catch (err) {
    if (global.logger) global.logger.warn('Admin notification failed', { err: err.message });
  }
}

/**
 * إشعار العميل بتأكيد الطلب
 */
async function notifyCustomerOrderConfirmed(order) {
  const phone = order.customer?.phone;
  if (!phone || process.env.NODE_ENV !== 'production') {
    console.log(`[DEV] Customer confirm notification: ${order.orderNumber}`);
    return;
  }

  const msg = `✅ *تأكيد طلبك — KLAS*

مرحباً ${order.customer.fullName} 👋

تم تأكيد طلبك بنجاح!

📦 *رقم الطلب:* ${order.orderNumber}
💰 *الإجمالي:* ${Number(order.total).toLocaleString('ar-SY')} ل.س
📍 *التوصيل إلى:* ${order.customer.province}

سيتواصل معك فريقنا قريباً لتأكيد موعد التوصيل.

لتتبع طلبك: ${process.env.FRONTEND_URL}/pages/track.html?order=${order.orderNumber}

شكراً لثقتك بـ KLAS 🌿`;

  try {
    if (process.env.TWILIO_ACCOUNT_SID) {
      const twilio = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
      await twilio.messages.create({
        body: msg,
        from: process.env.TWILIO_WHATSAPP_FROM,
        to:   `whatsapp:${phone}`,
      });
    }
  } catch (err) {
    if (global.logger) global.logger.warn('Customer notification failed', { err: err.message });
  }
}

/**
 * إشعار العميل بتحديث حالة الطلب
 */
async function notifyCustomerStatusUpdate(order, newStatus) {
  const phone = order.customer?.phone;
  if (!phone || process.env.NODE_ENV !== 'production') return;

  const statusMessages = {
    processing: `📦 طلبك رقم ${order.orderNumber} قيد التجهيز الآن`,
    shipped:    `🚚 طلبك رقم ${order.orderNumber} في الطريق إليك!`,
    delivered:  `🎉 تم تسليم طلبك رقم ${order.orderNumber} بنجاح. شكراً لتسوّقك من KLAS!`,
    cancelled:  `❌ تم إلغاء طلبك رقم ${order.orderNumber}. للاستفسار تواصل معنا.`,
  };

  const msg = statusMessages[newStatus];
  if (!msg) return;

  try {
    if (process.env.TWILIO_ACCOUNT_SID) {
      const twilio = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
      await twilio.messages.create({
        body: msg,
        from: process.env.TWILIO_WHATSAPP_FROM,
        to:   `whatsapp:${phone}`,
      });
    }
  } catch (err) {
    if (global.logger) global.logger.warn('Status notification failed', { err: err.message });
  }
}

module.exports = { notifyAdminNewOrder, notifyCustomerOrderConfirmed, notifyCustomerStatusUpdate };
