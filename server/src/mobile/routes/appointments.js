// M16 Appointments: manual entries, reminders (24 h and 2 h before), status changes, attached records.
import express from 'express';
import { z } from 'zod';
import { Appointment } from '../../models/Appointment.js';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { ah, parse, badRequest, notFound, zDate, zTime, zObjectId } from '../../lib/http.js';
import { zonedToUtc } from '../../lib/time.js';
import { syncAppointmentReminders, removeRemindersFor } from '../../services/reminders.js';
import { assertWrite, getMember, vaultFilter } from '../middleware.js';
import { serializeAppointment } from '../serializers.js';

const router = express.Router();
const tzOf = (req) => req.vault.owner.settings?.timezone || 'Asia/Kolkata';

export const schema = z.object({
  title: z.string().trim().min(1).max(160),
  provider: z.string().max(160).optional(),
  memberId: z.string().min(1),
  date: zDate,
  time: zTime,
  doctor: z.string().max(120).optional(),
  facility: z.string().max(160).optional(),
  specialty: z.string().max(80).optional(),
  location: z
    .object({
      address: z.string().max(300).optional(),
      placeId: z.string().max(200).optional(),
      lat: z.number().min(-90).max(90).nullable().optional(),
      lng: z.number().min(-180).max(180).nullable().optional(),
      phone: z.string().max(30).optional(),
    })
    .optional(),
  durationMin: z.number().int().min(5).max(24 * 60).optional(),
  notes: z.string().max(2000).optional(),
  attachedRecordIds: z.array(zObjectId).max(50).optional(),
  reminderOffsetsMin: z.array(z.number().int().min(0).max(60 * 24 * 14)).max(5).optional(),
  booking: z.object({ source: z.string().max(40), externalId: z.string().max(100) }).partial().optional(),
});

async function load(req) {
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw notFound('Appointment');
  const a = await Appointment.findOne({ _id: req.params.id, ...vaultFilter(req) });
  if (!a) throw notFound('Appointment');
  return a;
}

async function checkRecords(req, ids) {
  if (!ids?.length) return [];
  const n = await MedicalRecord.countDocuments({ _id: { $in: ids }, userId: req.vault.ownerId });
  if (n !== new Set(ids).size) throw badRequest('Some attached records were not found.');
  return ids;
}

function apply(req, a, body) {
  for (const k of ['title', 'provider', 'date', 'time', 'doctor', 'facility', 'specialty', 'durationMin', 'notes', 'reminderOffsetsMin']) {
    if (body[k] !== undefined) a[k] = body[k];
  }
  if (body.location) a.location = { ...(a.location?.toObject?.() || {}), ...body.location };
  if (body.booking) a.booking = { ...(a.booking?.toObject?.() || {}), ...body.booking };
  if (!a.provider) a.provider = a.doctor || a.facility || '';
  a.startAt = zonedToUtc(a.date, a.time, tzOf(req));
}

/** GET /appointments?scope=upcoming|past|all&memberId=&status= */
router.get(
  '/',
  ah(async (req, res) => {
    const filter = vaultFilter(req, { memberId: req.query.memberId });
    const scope = req.query.scope || 'all';
    const now = new Date();
    if (scope === 'upcoming') {
      filter.startAt = { $gte: new Date(now.getTime() - 60 * 60000) };
      filter.status = 'scheduled';
    } else if (scope === 'past') {
      filter.$or = [{ startAt: { $lt: now } }, { status: { $in: ['completed', 'cancelled'] } }];
    }
    if (req.query.status) filter.status = String(req.query.status);
    const items = await Appointment.find(filter).sort({ startAt: scope === 'past' ? -1 : 1 }).limit(500).lean();
    res.json({ appointments: items.map(serializeAppointment) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(schema, req.body);
    getMember(req, body.memberId);
    const a = new Appointment({ ownerId: req.vault.ownerId, memberId: body.memberId });
    apply(req, a, body);
    a.attachedRecordIds = await checkRecords(req, body.attachedRecordIds);
    a.statusHistory.push({ status: 'scheduled', note: 'Created' });
    await a.save();
    await syncAppointmentReminders(a);
    res.status(201).json({ appointment: serializeAppointment(a.toObject()) });
  })
);

router.get(
  '/:id',
  ah(async (req, res) => {
    const a = await load(req);
    const records = a.attachedRecordIds.length
      ? await MedicalRecord.find({ _id: { $in: a.attachedRecordIds } }).select('title category recordDate memberId').lean()
      : [];
    res.json({
      appointment: serializeAppointment(a.toObject()),
      attachedRecords: records.map((r) => ({ id: String(r._id), title: r.title, category: r.category, date: r.recordDate, memberId: r.memberId })),
    });
  })
);

router.patch(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const a = await load(req);
    const body = parse(schema.partial(), req.body);
    if (body.memberId && body.memberId !== a.memberId) {
      getMember(req, body.memberId);
      a.memberId = body.memberId;
    }
    apply(req, a, body);
    if (body.attachedRecordIds) a.attachedRecordIds = await checkRecords(req, body.attachedRecordIds);
    await a.save();
    await syncAppointmentReminders(a);
    res.json({ appointment: serializeAppointment(a.toObject()) });
  })
);

/**
 * POST /appointments/:id/status — { status: completed|cancelled|rescheduled, note?, date?, time? }.
 * "rescheduled" with a new date/time creates the new appointment and links it to this one.
 */
router.post(
  '/:id/status',
  ah(async (req, res) => {
    assertWrite(req);
    const a = await load(req);
    const body = parse(
      z.object({ status: z.enum(['scheduled', 'completed', 'cancelled', 'rescheduled']), note: z.string().max(300).optional(), date: zDate.optional(), time: zTime.optional() }),
      req.body
    );
    let next = null;
    if (body.status === 'rescheduled') {
      if (!body.date || !body.time) throw badRequest('Rescheduling needs the new date and time.');
      // eslint-disable-next-line no-unused-vars
      const { _id, createdAt, updatedAt, __v, statusHistory, ...copy } = a.toObject();
      next = new Appointment({ ...copy, rescheduledFromId: a._id, status: 'scheduled' });
      next.date = body.date;
      next.time = body.time;
      next.startAt = zonedToUtc(body.date, body.time, tzOf(req));
      next.statusHistory.push({ status: 'scheduled', note: `Rescheduled from ${a.date} ${a.time}` });
      await next.save();
      await syncAppointmentReminders(next);
    }
    a.status = body.status;
    a.statusHistory.push({ status: body.status, note: body.note || '' });
    await a.save();
    await syncAppointmentReminders(a);
    res.json({ appointment: serializeAppointment(a.toObject()), ...(next ? { newAppointment: serializeAppointment(next.toObject()) } : {}) });
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const a = await load(req);
    await removeRemindersFor('Appointment', a._id);
    await a.deleteOne();
    res.json({ ok: true });
  })
);

export default router;
