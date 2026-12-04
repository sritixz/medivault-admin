// Support tickets raised from the app; they appear in the admin console's Support module.
import express from 'express';
import { z } from 'zod';
import { SupportTicket } from '../../models/SupportTicket.js';
import { ah, parse, notFound, shortCode } from '../../lib/http.js';

const router = express.Router();

const serialize = (t) => ({
  id: String(t._id),
  caseCode: t.caseCode,
  subject: t.subject,
  description: t.description,
  category: t.category,
  priority: t.priority,
  status: t.status,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
  // The opening description is the first message; internal notes are never included.
  messages: [
    { from: 'user', authorName: t.customerName, body: t.description, createdAt: t.createdAt },
    ...(t.messages || []).map((m) => ({ from: m.from, authorName: m.authorName, body: m.body, createdAt: m.createdAt })),
  ],
  awaitingReply: (t.messages || []).length > 0 && t.messages[t.messages.length - 1].from === 'support' && !['Resolved', 'Closed'].includes(t.status),
});

router.get(
  '/',
  ah(async (req, res) => {
    const items = await SupportTicket.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ tickets: items.map(serialize) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    const body = parse(
      z.object({
        subject: z.string().trim().min(3).max(160),
        description: z.string().trim().min(5).max(5000),
        category: z.enum(['Upload Issue', 'OCR Correction', 'Login Help', 'Billing', 'App Bug', 'Provider Info', 'Sharing', 'Privacy', 'Other']).optional().default('Other'),
      }),
      req.body
    );
    const t = await SupportTicket.create({
      caseCode: shortCode('CASE'),
      userId: req.user._id,
      source: 'app',
      customerName: req.user.name,
      subject: body.subject,
      description: body.description,
      category: body.category,
      priority: 'Medium',
    });
    res.status(201).json({ ticket: serialize(t) });
  })
);

router.get(
  '/:id',
  ah(async (req, res) => {
    const t = await SupportTicket.findOne({ _id: req.params.id, userId: req.user._id }).lean();
    if (!t) throw notFound('Ticket');
    res.json({ ticket: serialize(t) });
  })
);

/** POST /support/:id/messages — the family adds to the conversation (reopens a resolved case). */
router.post(
  '/:id/messages',
  ah(async (req, res) => {
    const { body } = parse(z.object({ body: z.string().trim().min(1).max(5000) }), req.body);
    const t = await SupportTicket.findOne({ _id: req.params.id, userId: req.user._id });
    if (!t) throw notFound('Ticket');
    t.messages.push({ from: 'user', authorName: req.user.name, body });
    if (['Resolved', 'Closed'].includes(t.status)) t.status = 'Open';
    await t.save();
    res.status(201).json({ ticket: serialize(t.toObject()) });
  })
);

export default router;
