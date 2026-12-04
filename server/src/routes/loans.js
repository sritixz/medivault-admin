// Support reviews emergency health loan requests from the app and records the partner's outcome.
import express from 'express';
import mongoose from 'mongoose';
import { LoanRequest, LOAN_STATUSES } from '../models/LoanRequest.js';
import { User } from '../models/User.js';
import { recordAudit } from '../utils/audit.js';
import { notify } from '../services/notifications.js';
import { pageParams } from '../lib/http.js';

const router = express.Router();

const NEXT = {
  submitted: ['in_review', 'declined'],
  in_review: ['referred', 'declined'],
  referred: ['approved', 'declined'],
  approved: [],
  declined: [],
  withdrawn: [],
};

const MESSAGE = {
  in_review: 'Our team is reviewing your request and may call you.',
  referred: 'We have shared your request with a lending partner. They will contact you.',
  approved: 'The lending partner has approved your loan. They will share the next steps.',
  declined: 'We could not arrange a loan for this request.',
};

router.get('/', async (req, res) => {
  try {
    const { limit, page, skip } = pageParams(req.query);
    const filter = {};
    if (req.query.status && req.query.status !== 'all') filter.status = String(req.query.status);
    const [items, total] = await Promise.all([
      LoanRequest.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      LoanRequest.countDocuments(filter),
    ]);
    const owners = await User.find({ _id: { $in: items.map((l) => l.ownerId) } }).select('name userCode familyMembers.memberId familyMembers.name').lean();
    const byId = Object.fromEntries(owners.map((u) => [String(u._id), u]));
    res.json({
      requests: items.map((l) => {
        const o = byId[String(l.ownerId)];
        return { ...l, customerName: o?.name || 'Deleted account', userCode: o?.userCode || '', memberName: o?.familyMembers?.find((m) => m.memberId === l.memberId)?.name || l.memberId };
      }),
      statuses: LOAN_STATUSES,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const { status, note = '', partnerName } = req.body || {};
    const l = mongoose.isValidObjectId(req.params.id) ? await LoanRequest.findById(req.params.id) : null;
    if (!l) return res.status(404).json({ error: 'Loan request not found.' });
    if (!NEXT[l.status]?.includes(status)) return res.status(409).json({ error: `A ${l.status.replace('_', ' ')} request cannot move to ${status}.` });
    if (status === 'referred' && !String(partnerName || l.partnerName).trim()) return res.status(400).json({ error: 'Name the lending partner.' });
    l.status = status;
    if (partnerName) l.partnerName = String(partnerName).trim().slice(0, 120);
    l.noteToFamily = String(note).trim().slice(0, 500) || MESSAGE[status];
    l.history.push({ status, note: String(note).slice(0, 500), by: req.admin.email });
    await l.save();
    await notify(l.ownerId, {
      type: 'system',
      title: `Loan request ${l.requestCode}: ${status.replace('_', ' ')}`,
      body: l.noteToFamily,
      pushBody: 'There is an update on your health loan request.',
      data: { loanRequestId: String(l._id) },
    }).catch(() => {});
    await recordAudit(req, { action: `LOAN_REQUEST_${status.toUpperCase()}`, targetEntity: l.requestCode, details: note });
    res.json({ request: l });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Early-access interest by feature (online consultation, medicine delivery, ...). */
router.get('/waitlist', async (req, res) => {
  try {
    const rows = await User.aggregate([
      { $unwind: '$waitlist' },
      { $group: { _id: '$waitlist.feature', count: { $sum: 1 }, latest: { $max: '$waitlist.joinedAt' } } },
      { $sort: { count: -1 } },
    ]);
    res.json({ waitlist: rows.map((r) => ({ feature: r._id, count: r.count, latest: r.latest })) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
