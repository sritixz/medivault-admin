import express from 'express';
import mongoose from 'mongoose';
import { SubscriptionTransaction, nextSequence } from '../models/SubscriptionTransaction.js';
import { User } from '../models/User.js';
import { config } from '../config/env.js';
import { pageParams } from '../lib/http.js';
import { refundPayment } from '../services/payments.js';
import { recordAudit } from '../utils/audit.js';
import { notify } from '../services/notifications.js';

const router = express.Router();
const round2 = (n) => Math.round(n * 100) / 100;

router.get('/', async (req, res) => {
  try {
    const { limit, page, skip } = pageParams(req.query);
    const filter = {};
    if (req.query.status && req.query.status !== 'all') filter.status = String(req.query.status);
    const [transactions, total, freeCount, premiumCount, collected] = await Promise.all([
      SubscriptionTransaction.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      SubscriptionTransaction.countDocuments(filter),
      User.countDocuments({ plan: 'free' }),
      User.countDocuments({ plan: 'family_premium' }),
      SubscriptionTransaction.aggregate([
        { $match: { status: { $in: ['Success', 'Partially Refunded'] } } },
        { $group: { _id: null, sum: { $sum: { $subtract: ['$amountInr', { $ifNull: ['$refundedAmountInr', 0] }] } } } },
      ]),
    ]);
    const mrrInr = collected[0]?.sum || 0;
    res.json({
      plans: [
        { id: 'free', name: 'Free Health Locker', priceInr: 0, usersCount: freeCount },
        { id: 'family_premium', name: 'Family Care Premium', priceInrPerMember: config.payments.memberPlanPriceInr, usersCount: premiumCount, mrrInr },
      ],
      transactions,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function loadTx(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: 'Transaction not found.' });
    return null;
  }
  const tx = await SubscriptionTransaction.findById(req.params.id);
  if (!tx) res.status(404).json({ error: 'Transaction not found.' });
  return tx;
}

function financialYear(d) {
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${String(y).slice(2)}${String(y + 1).slice(2)}`;
}

/**
 * GST tax invoice for a membership payment. Prices are GST-inclusive. Place of supply is the
 * customer's state when given (?state=), otherwise the seller's state (no customer address on file).
 */
router.get('/:id/invoice', async (req, res) => {
  try {
    const tx = await loadTx(req, res);
    if (!tx) return;
    if (tx.status === 'Failed') return res.status(409).json({ error: 'No invoice for a failed payment.' });
    const c = config.company;
    const paidAt = tx.createdAt || new Date();
    if (!tx.invoiceNumber) {
      const fy = financialYear(paidAt);
      const seq = await nextSequence(`invoice-${fy}`);
      tx.invoiceNumber = `${c.invoicePrefix}/${fy}/${String(seq).padStart(5, '0')}`;
      await tx.save();
      await recordAudit(req, { action: 'GST_INVOICE_ISSUED', targetEntity: `${tx.invoiceNumber} (${tx.transactionId})` });
    }
    const user = tx.userId ? await User.findById(tx.userId).select('name email phone userCode').lean() : null;
    const placeOfSupply = String(req.query.state || c.state).trim();
    const intraState = placeOfSupply.toLowerCase() === c.state.toLowerCase();
    const total = tx.amountInr;
    const taxable = round2(total / (1 + c.gstRatePct / 100));
    const tax = round2(total - taxable);
    const unitPrice = tx.memberCount ? round2(taxable / tx.memberCount) : taxable;
    res.json({
      invoice: {
        invoiceNumber: tx.invoiceNumber,
        invoiceDate: paidAt,
        seller: { name: c.legalName, address: c.address, gstin: c.gstin || 'Not configured (set COMPANY_GSTIN)', state: c.state, stateCode: c.stateCode },
        buyer: {
          name: user?.name || tx.customerName,
          contact: user?.email || user?.phone || '',
          accountCode: user?.userCode || '',
          placeOfSupply,
        },
        lines: [
          {
            description: `${tx.plan} membership (monthly)`,
            sac: c.sac,
            quantity: tx.memberCount || 1,
            unit: 'member',
            unitPriceInr: unitPrice,
            taxableValueInr: taxable,
          },
        ],
        taxes: intraState
          ? [
              { name: 'CGST', ratePct: c.gstRatePct / 2, amountInr: round2(tax / 2) },
              { name: 'SGST', ratePct: c.gstRatePct / 2, amountInr: round2(tax - round2(tax / 2)) },
            ]
          : [{ name: 'IGST', ratePct: c.gstRatePct, amountInr: tax }],
        totalInr: total,
        refundedInr: tx.refundedAmountInr || 0,
        payment: { transactionId: tx.transactionId, orderId: tx.orderId || '', status: tx.status },
        reverseCharge: 'No',
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Full or partial refund. A full refund also moves the family back to the Free plan. */
router.post('/:id/refund', async (req, res) => {
  try {
    const tx = await loadTx(req, res);
    if (!tx) return;
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ error: 'A reason is required for a refund.' });
    if (!['Success', 'Partially Refunded'].includes(tx.status)) return res.status(409).json({ error: `A ${tx.status.toLowerCase()} payment cannot be refunded.` });
    const remaining = tx.amountInr - (tx.refundedAmountInr || 0);
    const amountInr = req.body?.amountInr === undefined || req.body?.amountInr === '' ? remaining : Number(req.body.amountInr);
    if (!(amountInr > 0) || amountInr > remaining) return res.status(400).json({ error: `Refund between ₹1 and ₹${remaining}.` });
    if (config.payments.driver === 'razorpay' && !tx.transactionId.startsWith('pay_')) {
      return res.status(409).json({ error: 'This payment has no Razorpay payment id to refund.' });
    }

    const r = await refundPayment({ paymentId: tx.transactionId, amountInr, notes: { reason } });
    tx.refundedAmountInr = (tx.refundedAmountInr || 0) + amountInr;
    tx.refunds.push({ refundId: r.refundId, amountInr, reason, by: req.admin?.email || '' });
    const full = tx.refundedAmountInr >= tx.amountInr;
    tx.status = full ? 'Refunded' : 'Partially Refunded';
    await tx.save();

    if (full && tx.userId) {
      await User.updateOne({ _id: tx.userId }, { plan: 'free', 'subscription.status': 'cancelled', 'subscription.memberIds': [], storageQuotaMb: config.plans.freeStorageMb });
    }
    if (tx.userId) {
      await notify(tx.userId, {
        type: 'system',
        title: `Refund of ₹${amountInr} started`,
        body: `${reason}. It usually reaches your account in 5–7 working days.${full ? ' Your family is now on the Free plan.' : ''}`,
        pushBody: `Your refund of ₹${amountInr} has started.`,
      }).catch(() => {});
    }
    await recordAudit(req, { action: full ? 'PAYMENT_REFUNDED' : 'PAYMENT_PARTIALLY_REFUNDED', targetEntity: `${tx.transactionId} ₹${amountInr}`, details: reason });
    res.json({ transaction: tx });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

export default router;
