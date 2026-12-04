import express from 'express';
import mongoose from 'mongoose';
import { SupportTicket } from '../models/SupportTicket.js';
import { recordAudit } from '../utils/audit.js';
import { notify } from '../services/notifications.js';
import { pageParams } from '../lib/http.js';

const router = express.Router();
const STATUSES = ['Open', 'In Progress', 'Resolved', 'Closed'];

router.get('/', async (req, res) => {
  try {
    const { limit, page, skip } = pageParams(req.query, { defaultLimit: 100 });
    const filter = {};
    if (req.query.status && req.query.status !== 'all') filter.status = String(req.query.status);
    const [tickets, total] = await Promise.all([
      SupportTicket.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(),
      SupportTicket.countDocuments(filter),
    ]);
    res.json({ tickets, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function load(req, res) {
  const t = mongoose.isValidObjectId(req.params.id) ? await SupportTicket.findById(req.params.id) : null;
  if (!t) res.status(404).json({ error: 'Ticket not found.' });
  return t;
}

router.get('/:id', async (req, res) => {
  const t = await load(req, res);
  if (t) res.json({ ticket: t });
});

router.patch('/:id', async (req, res) => {
  try {
    const ticket = await load(req, res);
    if (!ticket) return;
    const { status, internalNote, priority } = req.body || {};
    if (status && !STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status.' });
    if (status) ticket.status = status;
    if (priority && ['Low', 'Medium', 'High', 'Urgent'].includes(priority)) ticket.priority = priority;
    if (internalNote && String(internalNote).trim()) {
      ticket.internalNotes.push({ note: String(internalNote).trim().slice(0, 2000), author: req.admin?.name || 'Admin' });
    }
    await ticket.save();
    await recordAudit(req, { action: 'SUPPORT_TICKET_UPDATED', targetEntity: `${ticket.caseCode} -> ${ticket.status}` });
    if (status === 'Resolved' && ticket.userId) {
      await notify(ticket.userId, {
        type: 'system',
        title: `Support case ${ticket.caseCode} resolved`,
        body: 'Reply in the app if you still need help.',
        pushBody: 'Your support case was resolved.',
        data: { ticketId: String(ticket._id) },
      }).catch(() => {});
    }
    res.json({ ticket });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Reply to the family. They see it in the app and get a notification. */
router.post('/:id/reply', async (req, res) => {
  try {
    const ticket = await load(req, res);
    if (!ticket) return;
    const body = String(req.body?.body || '').trim();
    if (body.length < 2) return res.status(400).json({ error: 'Write a reply first.' });
    const status = req.body?.status && STATUSES.includes(req.body.status) ? req.body.status : 'In Progress';
    ticket.messages.push({ from: 'support', authorName: `${(req.admin?.name || 'Support').split(' ')[0]} from MediVault`, body: body.slice(0, 5000) });
    ticket.status = status;
    await ticket.save();
    if (ticket.userId) {
      await notify(ticket.userId, {
        type: 'system',
        title: `Reply on support case ${ticket.caseCode}`,
        body: body.slice(0, 200),
        pushBody: 'MediVault support replied to your case.',
        data: { ticketId: String(ticket._id) },
      }).catch(() => {});
    }
    await recordAudit(req, { action: 'SUPPORT_REPLY_SENT', targetEntity: ticket.caseCode });
    res.json({ ticket, delivered: !!ticket.userId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
