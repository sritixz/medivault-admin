// M17/M20 In-app notifications and the reminder list (system + custom reminders).
import express from 'express';
import { z } from 'zod';
import { Notification } from '../../models/Notification.js';
import { Reminder, REMINDER_TYPES } from '../../models/Reminder.js';
import { ah, parse, badRequest, notFound, pageParams, zDate, zTime } from '../../lib/http.js';
import { zonedToUtc } from '../../lib/time.js';
import { scheduleUserReminder } from '../../services/reminders.js';
import { assertWrite, getMember } from '../middleware.js';
import { serializeNotification, serializeReminder } from '../serializers.js';

export const notificationsRouter = express.Router();
export const remindersRouter = express.Router();

// Notifications belong to the signed-in account (not to a shared vault).
notificationsRouter.get(
  '/',
  ah(async (req, res) => {
    const { limit, skip } = pageParams(req.query);
    const filter = { ownerId: req.user._id };
    if (req.query.unread === 'true') filter.readAt = null;
    if (req.query.type) filter.type = String(req.query.type);
    if (req.query.priority) filter.priority = String(req.query.priority);
    const [items, unread] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Notification.countDocuments({ ownerId: req.user._id, readAt: null }),
    ]);
    res.json({ notifications: items.map(serializeNotification), unread });
  })
);

notificationsRouter.post(
  '/read',
  ah(async (req, res) => {
    const { ids, all } = parse(z.object({ ids: z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(500).optional(), all: z.boolean().optional() }), req.body);
    if (!all && !ids?.length) throw badRequest('Send ids or { "all": true }.');
    const filter = { ownerId: req.user._id, readAt: null, ...(all ? {} : { _id: { $in: ids } }) };
    const r = await Notification.updateMany(filter, { readAt: new Date() });
    res.json({ updated: r.modifiedCount });
  })
);

notificationsRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const r = await Notification.deleteOne({ _id: req.params.id, ownerId: req.user._id });
    if (!r.deletedCount) throw notFound('Notification');
    res.json({ ok: true });
  })
);

// ---- reminders ---------------------------------------------------------------------------------

remindersRouter.get(
  '/',
  ah(async (req, res) => {
    const filter = { ownerId: req.vault.ownerId };
    if (req.query.memberId && req.query.memberId !== 'all') {
      getMember(req, req.query.memberId);
      filter.memberId = req.query.memberId;
    } else if (req.vault.memberIds) filter.memberId = { $in: [...req.vault.memberIds, ''] };
    if (req.query.type) filter.type = String(req.query.type);
    filter.status = req.query.status ? String(req.query.status) : { $in: ['active', 'paused'] };
    if (req.query.withinDays) {
      const days = Math.min(parseInt(req.query.withinDays, 10) || 7, 365);
      filter.nextFireAt = { $ne: null, $lte: new Date(Date.now() + days * 86400000) };
    }
    const items = await Reminder.find(filter).sort({ nextFireAt: 1 }).limit(500).lean();
    res.json({ reminders: items.map(serializeReminder) });
  })
);

const customSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().max(500).optional().default(''),
  memberId: z.string().optional().default(''),
  type: z.enum(REMINDER_TYPES).optional().default('custom'),
  repeat: z.enum(['once', 'daily', 'weekly', 'monthly', 'yearly']).default('once'),
  date: zDate, // first/only date
  time: zTime,
  daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
  endDate: zDate.optional(),
});

function scheduleFrom(body, tz) {
  if (body.repeat === 'once') return { kind: 'once', at: zonedToUtc(body.date, body.time, tz) };
  const s = { kind: body.repeat, times: [body.time], startDate: body.date, endDate: body.endDate || '' };
  if (body.repeat === 'weekly') s.daysOfWeek = body.daysOfWeek?.length ? body.daysOfWeek : [new Date(`${body.date}T00:00:00Z`).getUTCDay()];
  if (body.repeat === 'monthly') s.dayOfMonth = Number(body.date.slice(8, 10));
  if (body.repeat === 'yearly') s.monthDay = body.date.slice(5);
  return s;
}

remindersRouter.post(
  '/',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(customSchema, req.body);
    if (body.memberId) getMember(req, body.memberId);
    const tz = req.vault.owner.settings?.timezone || 'Asia/Kolkata';
    const r = new Reminder({
      ownerId: req.vault.ownerId,
      memberId: body.memberId,
      type: body.type,
      source: 'user',
      title: body.title,
      body: body.body,
      schedule: scheduleFrom(body, tz),
    });
    await scheduleUserReminder(r);
    if (r.status === 'completed') throw badRequest('That time is already in the past.');
    await r.save();
    res.status(201).json({ reminder: serializeReminder(r.toObject()) });
  })
);

async function loadReminder(req) {
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw notFound('Reminder');
  const r = await Reminder.findOne({ _id: req.params.id, ownerId: req.vault.ownerId });
  if (!r || (r.memberId && req.vault.memberIds && !req.vault.memberIds.includes(r.memberId))) throw notFound('Reminder');
  return r;
}

/** POST /reminders/:id/pause | /resume — works for system reminders too (e.g. mute one medicine). */
for (const action of ['pause', 'resume']) {
  remindersRouter.post(
    `/:id/${action}`,
    ah(async (req, res) => {
      assertWrite(req);
      const r = await loadReminder(req);
      if (action === 'pause') r.status = 'paused';
      else {
        r.status = 'active';
        await scheduleUserReminder(r);
      }
      await r.save();
      res.json({ reminder: serializeReminder(r.toObject()) });
    })
  );
}

/** POST /reminders/:id/snooze — { minutes } (default 10). */
remindersRouter.post(
  '/:id/snooze',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadReminder(req);
    const { minutes } = parse(z.object({ minutes: z.number().int().min(1).max(24 * 60).optional().default(10) }), req.body);
    r.nextFireAt = new Date(Date.now() + minutes * 60000);
    r.status = 'active';
    await r.save();
    res.json({ reminder: serializeReminder(r.toObject()) });
  })
);

remindersRouter.delete(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadReminder(req);
    if (r.source === 'system') throw badRequest('This reminder comes from a medicine, appointment, vaccination or policy. Pause it, or change that item.');
    await r.deleteOne();
    res.json({ ok: true });
  })
);
