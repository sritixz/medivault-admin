// Membership plans (Free vs Member Plan at INR 499 / member / month) with Razorpay checkout.
import express from 'express';
import { z } from 'zod';
import { config } from '../../config/env.js';
import { User } from '../../models/User.js';
import { SubscriptionTransaction } from '../../models/SubscriptionTransaction.js';
import { ah, parse, badRequest, shortCode, HttpError } from '../../lib/http.js';
import { createOrder, verifyPayment, verifyWebhook } from '../../services/payments.js';
import { recordAudit } from '../../utils/audit.js';
import { getMember } from '../middleware.js';
import { serializeUser } from '../serializers.js';

export const plansRouter = express.Router();
export const paymentsWebhookRouter = express.Router();

const price = () => config.payments.memberPlanPriceInr;

function plans() {
  return [
    {
      id: 'free',
      name: 'Free Plan',
      priceInr: 0,
      storageMb: config.plans.freeStorageMb,
      features: ['Secure health locker', 'Family profiles', 'Medicine reminders', 'Emergency profile', 'Record sharing'],
    },
    {
      id: 'family_premium',
      name: 'Member Plan',
      priceInrPerMemberPerMonth: price(),
      billingCycle: 'monthly',
      storageMbPerMember: config.plans.premiumStorageMbPerMember,
      features: ['Everything in Free', 'More storage per covered member', 'Priority OCR and support', 'Partner offers'],
    },
  ];
}

plansRouter.get('/', (req, res) =>
  res.json({ plans: plans(), current: { plan: req.user.plan, subscription: req.user.subscription }, paymentsDriver: config.payments.driver })
);

export const checkoutSchema = z.object({ memberIds: z.array(z.string()).min(1).max(20) });

/** POST /plans/checkout — prices the selection and creates a payment order. */
plansRouter.post(
  '/checkout',
  ah(async (req, res) => {
    if (!req.vault.isOwner) throw new HttpError(403, 'Only the account owner can change the plan.');
    const { memberIds } = parse(checkoutSchema, req.body);
    const unique = [...new Set(memberIds)];
    unique.forEach((id) => getMember(req, id));
    const amountInr = unique.length * price();
    const order = await createOrder({ amountInr, receipt: shortCode('RCPT', 8), notes: { userId: String(req.user._id), memberIds: unique.join(',') } });
    res.json({
      review: { memberIds: unique, memberCount: unique.length, pricePerMemberInr: price(), totalInr: amountInr, billingCycle: 'monthly' },
      order,
      ...(order.driver === 'preview' ? { note: 'Preview mode: no payment is taken. Confirm with the returned orderId.' } : {}),
    });
  })
);

async function activate(user, { memberIds, orderId, paymentId, amountInr }) {
  const renews = new Date();
  renews.setMonth(renews.getMonth() + 1);
  user.plan = 'family_premium';
  user.subscription = {
    ...(user.subscription?.toObject?.() || {}),
    status: 'active',
    memberIds,
    priceInrPerMember: price(),
    billingCycle: 'monthly',
    startedAt: user.subscription?.startedAt || new Date(),
    renewsAt: renews,
    lastTransactionId: paymentId || orderId,
  };
  user.storageQuotaMb = Math.max(config.plans.freeStorageMb, memberIds.length * config.plans.premiumStorageMbPerMember);
  await user.save();
  await SubscriptionTransaction.create({
    transactionId: paymentId || orderId,
    userId: user._id,
    orderId: orderId || '',
    customerName: user.name,
    amountInr,
    memberCount: memberIds.length,
    plan: 'Family Care Premium',
    status: 'Success',
    dateLabel: new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
  });
}

/** POST /plans/confirm — verifies the Razorpay signature (or preview order) and activates the plan. */
plansRouter.post(
  '/confirm',
  ah(async (req, res) => {
    if (!req.vault.isOwner) throw new HttpError(403, 'Only the account owner can change the plan.');
    const body = parse(
      checkoutSchema.extend({ orderId: z.string().min(5).max(100), paymentId: z.string().max(100).optional(), signature: z.string().max(200).optional() }),
      req.body
    );
    const unique = [...new Set(body.memberIds)];
    unique.forEach((id) => getMember(req, id));
    if (!verifyPayment({ orderId: body.orderId, paymentId: body.paymentId, signature: body.signature })) {
      throw badRequest('Payment could not be verified.');
    }
    if (await SubscriptionTransaction.exists({ transactionId: body.paymentId || body.orderId })) throw badRequest('This payment was already used.');
    await activate(req.user, { memberIds: unique, orderId: body.orderId, paymentId: body.paymentId, amountInr: unique.length * price() });
    res.json({ user: serializeUser(req.user), subscription: req.user.subscription });
  })
);

/** POST /plans/downgrade — back to the Free plan (storage beyond the free quota stays readable). */
plansRouter.post(
  '/downgrade',
  ah(async (req, res) => {
    if (!req.vault.isOwner) throw new HttpError(403, 'Only the account owner can change the plan.');
    req.user.plan = 'free';
    req.user.subscription.status = 'cancelled';
    req.user.subscription.memberIds = [];
    req.user.storageQuotaMb = config.plans.freeStorageMb;
    await req.user.save();
    res.json({ user: serializeUser(req.user), subscription: req.user.subscription });
  })
);

/** POST /api/app/payments/razorpay/webhook — raw-body webhook; records failed/refunded payments. */
paymentsWebhookRouter.post(
  '/razorpay/webhook',
  express.raw({ type: 'application/json', limit: '1mb' }),
  ah(async (req, res) => {
    if (!verifyWebhook(req.body, req.headers['x-razorpay-signature'])) throw new HttpError(400, 'Invalid signature.');
    const event = JSON.parse(req.body.toString('utf8'));
    const payment = event.payload?.payment?.entity;
    if (payment && (event.event === 'payment.failed' || event.event === 'refund.processed')) {
      const status = event.event === 'payment.failed' ? 'Failed' : 'Refunded';
      await SubscriptionTransaction.updateOne(
        { transactionId: payment.id },
        {
          $set: { status },
          $setOnInsert: { customerName: payment.email || payment.contact || 'Unknown', amountInr: Math.round((payment.amount || 0) / 100), dateLabel: new Date().toLocaleDateString('en-IN') },
        },
        { upsert: true }
      );
      if (status === 'Refunded') {
        const userId = payment.notes?.userId;
        if (userId) await User.updateOne({ _id: userId }, { plan: 'free', 'subscription.status': 'cancelled' });
      }
      req.admin = null;
      await recordAudit(req, { action: `PAYMENT_${status.toUpperCase()}`, targetEntity: payment.id });
    }
    res.json({ ok: true });
  })
);
