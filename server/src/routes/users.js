import express from 'express';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { AppSession } from '../models/AppSession.js';
import { MedicalRecord } from '../models/MedicalRecord.js';
import { MedicineOrder } from '../models/MedicineOrder.js';
import { recordAudit } from '../utils/audit.js';
import { escapeRegex, pageParams } from '../lib/http.js';
import { config } from '../config/env.js';
import { notify } from '../services/notifications.js';
import { revokeSessions } from '../mobile/sessions.js';
import { buildUserExport } from '../services/export.js';

const router = express.Router();

const validId = (id) => mongoose.isValidObjectId(id);

router.get('/', async (req, res) => {
  try {
    const { q, plan, status } = req.query;
    const filter = {};
    if (plan && plan !== 'all') filter.plan = plan;
    if (status && status !== 'all') filter.status = status;
    if (q) {
      const regex = new RegExp(escapeRegex(String(q)), 'i');
      filter.$or = [{ name: regex }, { email: regex }, { phone: regex }, { userCode: regex }];
    }
    const { limit, page, skip } = pageParams(req.query);
    const [users, total] = await Promise.all([
      User.find(filter).select('-recentSearches').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      User.countDocuments(filter),
    ]);
    // Record counts come from the records themselves (the per-member counter is only a cache).
    const counts = await MedicalRecord.aggregate([
      { $match: { userId: { $in: users.map((u) => u._id) } } },
      { $group: { _id: '$userId', count: { $sum: 1 } } },
    ]);
    const byUser = Object.fromEntries(counts.map((c) => [String(c._id), c.count]));
    res.json({ users: users.map((u) => ({ ...u, recordTotal: byUser[String(u._id)] || 0 })), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Account detail for the admin drawer: profile, family, signed-in devices and activity counts. */
router.get('/:id', async (req, res) => {
  try {
    if (!validId(req.params.id)) return res.status(404).json({ error: 'User not found.' });
    const user = await User.findById(req.params.id).select('-recentSearches').lean();
    if (!user) return res.status(404).json({ error: 'User not found.' });
    const [appSessions, recordCount, orders] = await Promise.all([
      AppSession.find({ userId: user._id, revokedAt: null, expiresAt: { $gt: new Date() } })
        .select('sessionId device ip lastActiveAt createdAt')
        .sort({ lastActiveAt: -1 })
        .lean(),
      MedicalRecord.countDocuments({ userId: user._id }),
      MedicineOrder.countDocuments({ ownerId: user._id }),
    ]);
    res.json({
      user,
      appSessions: appSessions.map((s) => ({
        sessionId: s.sessionId,
        device: s.device?.name || 'Unknown device',
        platform: s.device?.platform || 'other',
        appVersion: s.device?.appVersion || '',
        ip: s.ip || '',
        lastActiveAt: s.lastActiveAt,
        createdAt: s.createdAt,
      })),
      stats: { records: recordCount, medicineOrders: orders, familyMembers: (user.familyMembers || []).filter((m) => !m.archived).length },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/:id/status', async (req, res) => {
  try {
    const { status, reason = '' } = req.body || {};
    if (!['active', 'suspended', 'pending_deletion'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status value.' });
    }
    if (!validId(req.params.id)) return res.status(404).json({ error: 'User not found.' });
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { status, suspensionReason: String(reason).slice(0, 500) },
      { new: true }
    );
    if (!user) return res.status(404).json({ error: 'User not found.' });
    // A suspended account is signed out of every device at once.
    if (status === 'suspended') await revokeSessions({ userId: user._id }, 'admin_suspended');

    await recordAudit(req, {
      action: `USER_STATUS_${status.toUpperCase()}`,
      targetEntity: `${user.userCode} (${user.name})`,
      details: reason,
    });

    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Support changes a family's plan without a payment: a complimentary upgrade (for example a
 * goodwill gesture) or moving them back to Free. Paid upgrades go through the app's checkout.
 */
router.patch('/:id/plan', async (req, res) => {
  try {
    const { plan, memberIds, months = 1, reason = '' } = req.body || {};
    if (!['free', 'family_premium'].includes(plan)) return res.status(400).json({ error: 'Plan must be free or family_premium.' });
    if (!String(reason).trim()) return res.status(400).json({ error: 'A reason is required.' });
    if (!validId(req.params.id)) return res.status(404).json({ error: 'User not found.' });
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    const active = (user.familyMembers || []).filter((m) => !m.archived).map((m) => m.memberId);
    if (plan === 'family_premium') {
      const ids = Array.isArray(memberIds) && memberIds.length ? memberIds.filter((id) => active.includes(id)) : active;
      if (!ids.length) return res.status(400).json({ error: 'Choose at least one family member.' });
      const m = Math.min(Math.max(parseInt(months, 10) || 1, 1), 24);
      const renews = new Date();
      renews.setMonth(renews.getMonth() + m);
      user.plan = 'family_premium';
      user.subscription = {
        ...(user.subscription?.toObject?.() || {}),
        status: 'active',
        memberIds: ids,
        priceInrPerMember: 0,
        billingCycle: 'complimentary',
        startedAt: user.subscription?.startedAt || new Date(),
        renewsAt: renews,
        lastTransactionId: `admin:${req.admin.email}`,
      };
      user.storageQuotaMb = Math.max(config.plans.freeStorageMb, ids.length * config.plans.premiumStorageMbPerMember);
    } else {
      user.plan = 'free';
      if (user.subscription) {
        user.subscription.status = 'cancelled';
        user.subscription.memberIds = [];
      }
      user.storageQuotaMb = config.plans.freeStorageMb;
    }
    await user.save();
    await notify(user._id, {
      type: 'system',
      title: plan === 'free' ? 'Your family is now on the Free plan' : 'Family Care Premium is active',
      body: plan === 'free' ? String(reason).slice(0, 300) : `Complimentary from MediVault support. ${String(reason).slice(0, 300)}`,
      pushBody: plan === 'free' ? 'Your MediVault plan has changed.' : 'Family Care Premium is now active.',
    }).catch(() => {});
    await recordAudit(req, { action: plan === 'free' ? 'PLAN_SET_FREE' : 'PLAN_COMPLIMENTARY_PREMIUM', targetEntity: `${user.userCode} (${user.name})`, details: reason });
    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:id/sessions/:sessionId', async (req, res) => {
  try {
    if (!validId(req.params.id)) return res.status(404).json({ error: 'User not found.' });
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    user.sessions = user.sessions.filter((s) => s.sessionId !== req.params.sessionId);
    await user.save();
    // Also sign that device out of the mobile app (its refresh token stops working).
    await revokeSessions({ userId: user._id, sessionId: req.params.sessionId }, 'admin_terminated');

    await recordAudit(req, {
      action: 'SESSION_TERMINATED',
      targetEntity: `${user.userCode} / ${req.params.sessionId}`,
    });

    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** DPDP data export on the user's behalf (e.g. a support request). Returns the same file the app gives. */
router.post('/:id/export', async (req, res) => {
  try {
    if (!validId(req.params.id)) return res.status(404).json({ error: 'User not found.' });
    const user = await User.findById(req.params.id).lean();
    if (!user) return res.status(404).json({ error: 'User not found.' });

    const payload = await buildUserExport(user);
    await recordAudit(req, {
      action: 'DPDP_DATA_EXPORT',
      targetEntity: `${user.userCode} (${user.email || user.phone || 'no contact'})`,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
