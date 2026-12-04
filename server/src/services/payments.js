// Membership payments. "razorpay" creates real orders and verifies signatures; "preview" (development
// only) activates the plan without charging, matching the app's current "No payment taken" preview.
import crypto from 'crypto';
import { config } from '../config/env.js';
import { HttpError } from '../lib/http.js';

function rzpAuth() {
  const { razorpayKeyId: id, razorpayKeySecret: secret } = config.payments;
  if (!id || !secret) throw new HttpError(503, 'Payments are not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).');
  return `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
}

export async function createOrder({ amountInr, receipt, notes }) {
  if (config.payments.driver === 'preview') {
    return { driver: 'preview', orderId: `preview_${crypto.randomUUID()}`, amountPaise: amountInr * 100, currency: 'INR' };
  }
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: rzpAuth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: amountInr * 100, currency: 'INR', receipt, notes }),
  });
  const json = await res.json();
  if (!res.ok) throw new HttpError(502, `Razorpay order failed: ${json.error?.description || res.status}`);
  return { driver: 'razorpay', orderId: json.id, amountPaise: json.amount, currency: json.currency, keyId: config.payments.razorpayKeyId };
}

/** Verifies the checkout signature returned to the app by Razorpay. */
/** Refunds all or part of a captured payment (amount in rupees). Preview mode only records it. */
export async function refundPayment({ paymentId, amountInr, notes = {} }) {
  if (config.payments.driver !== 'razorpay') return { driver: 'preview', refundId: `rfnd_preview_${Date.now()}` };
  const res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`, {
    method: 'POST',
    headers: { Authorization: rzpAuth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: Math.round(amountInr * 100), notes }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error?.description || `Razorpay refund failed (${res.status}).`);
  return { driver: 'razorpay', refundId: json.id };
}

export function verifyPayment({ orderId, paymentId, signature }) {
  if (config.payments.driver === 'preview') return orderId.startsWith('preview_');
  const expected = crypto.createHmac('sha256', config.payments.razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Verifies a Razorpay webhook (X-Razorpay-Signature over the raw body). */
export function verifyWebhook(rawBody, signature) {
  const secret = config.payments.razorpayWebhookSecret;
  if (!secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
