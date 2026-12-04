// M08 Medicine management: schedule, daily doses, taken/missed/skipped log, refills, history.
import express from 'express';
import { z } from 'zod';
import { Medicine, DoseLog, MEDICINE_FREQUENCIES } from '../../models/Medicine.js';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { ah, parse, badRequest, notFound, zDate, zTime, zObjectId, pageParams } from '../../lib/http.js';
import { localDateStr, localTimeStr, zonedToUtc, addDays, weekdayOf } from '../../lib/time.js';
import { syncMedicineReminders, removeRemindersFor, medicineTimes } from '../../services/reminders.js';
import { notify } from '../../services/notifications.js';
import { assertWrite, getMember, vaultFilter } from '../middleware.js';
import { serializeMedicine } from '../serializers.js';

const router = express.Router();
const MISSED_GRACE_MIN = 120;

const tzOf = (req) => req.vault.owner.settings?.timezone || 'Asia/Kolkata';

async function loadMedicine(req) {
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw notFound('Medicine');
  const m = await Medicine.findOne({ _id: req.params.id, ...vaultFilter(req) });
  if (!m) throw notFound('Medicine');
  return m;
}

export const baseSchema = z.object({
  name: z.string().trim().min(1).max(120),
  memberId: z.string().min(1),
  dose: z.string().max(200).optional(), // "1 tablet · After lunch"
  time: zTime.optional(), // app's single reminder time
  times: z.array(zTime).max(24).optional(),
  strength: z.string().max(40).optional(),
  form: z.string().max(40).optional(),
  dosageAmount: z.number().positive().max(100).optional(),
  frequency: z.enum(MEDICINE_FREQUENCIES).optional(),
  intervalHours: z.number().int().min(1).max(24).optional(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  foodTiming: z.enum(['before_food', 'after_food', 'with_food', 'empty_stomach', 'any', '']).optional(),
  startDate: zDate.optional(),
  endDate: zDate.or(z.literal('')).optional(),
  remindersEnabled: z.boolean().optional(),
  stockQuantity: z.number().min(0).max(100000).nullable().optional(),
  refillThreshold: z.number().min(0).max(1000).optional(),
  prescriptionRecordId: zObjectId.nullable().optional(),
  prescribedBy: z.string().max(120).optional(),
  notes: z.string().max(2000).optional(),
});

function applyBody(m, body) {
  for (const k of ['name', 'dose', 'strength', 'form', 'dosageAmount', 'frequency', 'intervalHours', 'daysOfWeek', 'foodTiming', 'startDate', 'endDate', 'remindersEnabled', 'prescribedBy', 'notes']) {
    if (body[k] !== undefined) m[k] = body[k];
  }
  if (body.times) m.times = [...new Set(body.times)].sort();
  else if (body.time) m.times = [body.time];
  if (body.stockQuantity !== undefined) m.stock.quantity = body.stockQuantity;
  if (body.refillThreshold !== undefined) m.stock.refillThreshold = body.refillThreshold;
  if (m.frequency === 'weekly' && !m.daysOfWeek?.length) throw badRequest('Weekly medicines need daysOfWeek.');
  if (m.frequency === 'every_x_hours' && !m.intervalHours) throw badRequest('Set intervalHours for "every_x_hours".');
  if (m.endDate && m.endDate < m.startDate) throw badRequest('End date is before start date.');
}

async function checkPrescription(req, id) {
  if (!id) return null;
  const rec = await MedicalRecord.exists({ _id: id, userId: req.vault.ownerId });
  if (!rec) throw badRequest('prescriptionRecordId does not belong to this vault.');
  return id;
}

/** Dose slots of one local day, merged with logged statuses. */
async function dosesForDay(req, date, memberId) {
  const tz = tzOf(req);
  const meds = await Medicine.find({
    ...vaultFilter(req, { memberId }),
    status: 'active',
    startDate: { $lte: date },
    $or: [{ endDate: '' }, { endDate: { $gte: date } }],
  }).lean();
  const logs = await DoseLog.find({ ownerId: req.vault.ownerId, scheduledDate: date, medicineId: { $in: meds.map((m) => m._id) } }).lean();
  const now = new Date();
  const slots = [];
  for (const m of meds) {
    if (m.frequency === 'weekly' && !m.daysOfWeek.includes(weekdayOf(date))) continue;
    for (const time of medicineTimes(m)) {
      const at = zonedToUtc(date, time, tz);
      const log = logs.find((l) => String(l.medicineId) === String(m._id) && l.scheduledTime === time);
      let status = log?.status;
      if (!status) status = now - at > MISSED_GRACE_MIN * 60000 ? 'missed' : at <= now ? 'due' : 'upcoming';
      slots.push({
        medicineId: String(m._id),
        name: m.name,
        dose: m.dose,
        memberId: m.memberId,
        date,
        time,
        scheduledAt: at.toISOString(),
        status,
        logged: !!log,
        loggedAt: log?.loggedAt || null,
      });
    }
    if (m.frequency === 'as_needed') {
      const taken = logs.filter((l) => String(l.medicineId) === String(m._id));
      slots.push({ medicineId: String(m._id), name: m.name, dose: m.dose, memberId: m.memberId, date, time: '', asNeeded: true, takenCount: taken.length, status: 'as_needed' });
    }
  }
  slots.sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  return slots;
}

router.get(
  '/',
  ah(async (req, res) => {
    const { status = 'all', memberId } = req.query;
    const filter = vaultFilter(req, { memberId });
    if (status !== 'all') {
      if (!['active', 'stopped', 'completed'].includes(status)) throw badRequest('status must be active, stopped, completed or all.');
      filter.status = status;
    }
    const tz = tzOf(req);
    const today = localDateStr(new Date(), tz);
    const meds = await Medicine.find(filter).sort({ status: 1, createdAt: -1 }).lean();
    const taken = await DoseLog.find({ ownerId: req.vault.ownerId, scheduledDate: today, status: 'taken', medicineId: { $in: meds.map((m) => m._id) } })
      .select('medicineId')
      .lean();
    const takenSet = new Set(taken.map((t) => String(t.medicineId)));
    res.json({ today, medicines: meds.map((m) => serializeMedicine(m, { tz, takenToday: takenSet.has(String(m._id)) })) });
  })
);

/** GET /medicines/today?date=&memberId= — dose schedule for a day (home screen + medicine screen). */
router.get(
  '/today',
  ah(async (req, res) => {
    const date = req.query.date ? parse(zDate, req.query.date) : localDateStr(new Date(), tzOf(req));
    const slots = await dosesForDay(req, date, req.query.memberId);
    const count = (s) => slots.filter((x) => x.status === s).length;
    res.json({
      date,
      doses: slots,
      summary: { total: slots.filter((s) => !s.asNeeded).length, taken: count('taken'), skipped: count('skipped'), missed: count('missed'), due: count('due'), upcoming: count('upcoming') },
    });
  })
);

/** GET /medicines/adherence?days=30&memberId= */
router.get(
  '/adherence',
  ah(async (req, res) => {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 180);
    const tz = tzOf(req);
    const today = localDateStr(new Date(), tz);
    const from = addDays(today, -(days - 1));
    let scheduled = 0;
    let taken = 0;
    const perDay = [];
    for (let d = from; d <= today; d = addDays(d, 1)) {
      const slots = (await dosesForDay(req, d, req.query.memberId)).filter((s) => !s.asNeeded && s.status !== 'upcoming');
      const t = slots.filter((s) => s.status === 'taken').length;
      scheduled += slots.length;
      taken += t;
      perDay.push({ date: d, scheduled: slots.length, taken: t });
    }
    res.json({ from, to: today, scheduled, taken, adherencePct: scheduled ? Math.round((taken / scheduled) * 1000) / 10 : null, perDay });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(baseSchema, req.body);
    getMember(req, body.memberId);
    const tz = tzOf(req);
    const m = new Medicine({ ownerId: req.vault.ownerId, memberId: body.memberId, name: body.name, startDate: body.startDate || localDateStr(new Date(), tz) });
    applyBody(m, body);
    if (!m.times.length && m.frequency !== 'as_needed') m.times = medicineTimes(m);
    m.prescriptionRecordId = await checkPrescription(req, body.prescriptionRecordId);
    await m.save();
    if (m.prescriptionRecordId) await MedicalRecord.updateOne({ _id: m.prescriptionRecordId }, { $addToSet: { linkedMedicineIds: m._id } });
    await syncMedicineReminders(m);
    res.status(201).json({ medicine: serializeMedicine(m.toObject(), { tz }) });
  })
);

router.get(
  '/:id',
  ah(async (req, res) => {
    const m = await loadMedicine(req);
    const recent = await DoseLog.find({ medicineId: m._id }).sort({ scheduledAt: -1 }).limit(30).lean();
    res.json({
      medicine: serializeMedicine(m.toObject(), { tz: tzOf(req) }),
      recentDoses: recent.map((l) => ({ date: l.scheduledDate, time: l.scheduledTime, status: l.status, loggedAt: l.loggedAt, note: l.note })),
    });
  })
);

router.patch(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const m = await loadMedicine(req);
    const body = parse(baseSchema.partial(), req.body);
    if (body.memberId && body.memberId !== m.memberId) {
      getMember(req, body.memberId);
      m.memberId = body.memberId;
    }
    applyBody(m, body);
    if (body.prescriptionRecordId !== undefined) m.prescriptionRecordId = await checkPrescription(req, body.prescriptionRecordId);
    await m.save();
    await syncMedicineReminders(m);
    res.json({ medicine: serializeMedicine(m.toObject(), { tz: tzOf(req) }) });
  })
);

for (const [action, status] of [
  ['stop', 'stopped'],
  ['complete', 'completed'],
  ['resume', 'active'],
]) {
  router.post(
    `/:id/${action}`,
    ah(async (req, res) => {
      assertWrite(req);
      const m = await loadMedicine(req);
      m.status = status;
      m.stoppedReason = status === 'stopped' ? String(req.body?.reason || '').slice(0, 300) : '';
      if (status === 'completed' && !m.endDate) m.endDate = localDateStr(new Date(), tzOf(req));
      if (status === 'active' && m.endDate && m.endDate < localDateStr(new Date(), tzOf(req))) m.endDate = '';
      await m.save();
      await syncMedicineReminders(m);
      res.json({ medicine: serializeMedicine(m.toObject(), { tz: tzOf(req) }) });
    })
  );
}

router.delete(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    if (req.query.confirm !== 'true') throw badRequest('Add ?confirm=true to delete this medicine and its dose history. Use /stop to keep history.');
    const m = await loadMedicine(req);
    await removeRemindersFor('Medicine', m._id);
    await DoseLog.deleteMany({ medicineId: m._id });
    await MedicalRecord.updateMany({ linkedMedicineIds: m._id }, { $pull: { linkedMedicineIds: m._id } });
    await m.deleteOne();
    res.json({ ok: true });
  })
);

// ---- dose logging -----------------------------------------------------------------------------

const doseSchema = z.object({
  date: zDate.optional(),
  time: zTime.optional(),
  status: z.enum(['taken', 'skipped', 'missed']).default('taken'),
  note: z.string().max(300).optional(),
});

async function adjustStock(req, m, delta) {
  if (m.stock?.quantity == null) return;
  m.stock.quantity = Math.max(0, m.stock.quantity + delta);
  if (delta > 0 && m.stock.quantity > m.stock.refillThreshold) m.stock.refillAlertSentAt = null;
  if (delta < 0 && m.stock.quantity <= m.stock.refillThreshold && !m.stock.refillAlertSentAt) {
    m.stock.refillAlertSentAt = new Date();
    const prefs = req.vault.owner.settings?.notifications;
    if (prefs?.refillReminders !== false) {
      await notify(req.vault.ownerId, {
        type: 'refill',
        memberId: m.memberId,
        title: `Refill ${m.name}`,
        body: `Only ${m.stock.quantity} left. Reorder soon.`,
        pushTitle: 'Refill reminder',
        pushBody: 'A medicine is running low.',
        data: { medicineId: String(m._id) },
      });
    }
  }
  await m.save();
}

function resolveSlot(req, m, body) {
  const tz = tzOf(req);
  const date = body.date || localDateStr(new Date(), tz);
  const times = medicineTimes(m);
  let time = body.time;
  if (!time) {
    if (m.frequency === 'as_needed') time = localTimeStr(new Date(), tz);
    else {
      // Default: the latest slot that has started, else the first of the day.
      const nowT = localTimeStr(new Date(), tz);
      time = [...times].reverse().find((t) => t <= nowT) || times[0];
    }
  }
  if (m.frequency !== 'as_needed' && !times.includes(time)) throw badRequest(`"${time}" is not a scheduled time for this medicine (${times.join(', ')}).`);
  return { date, time, at: zonedToUtc(date, time, tz) };
}

/** POST /medicines/:id/doses — log taken / skipped / missed for a slot (defaults to the current slot). */
router.post(
  '/:id/doses',
  ah(async (req, res) => {
    assertWrite(req);
    const m = await loadMedicine(req);
    const body = parse(doseSchema, req.body);
    const { date, time, at } = resolveSlot(req, m, body);
    const prev = await DoseLog.findOne({ medicineId: m._id, scheduledDate: date, scheduledTime: time });
    const log = await DoseLog.findOneAndUpdate(
      { medicineId: m._id, scheduledDate: date, scheduledTime: time },
      { ownerId: req.vault.ownerId, memberId: m.memberId, scheduledAt: at, status: body.status, loggedAt: new Date(), note: body.note || '' },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    const wasTaken = prev?.status === 'taken';
    const isTaken = body.status === 'taken';
    if (wasTaken !== isTaken) await adjustStock(req, m, (isTaken ? -1 : 1) * (m.dosageAmount || 1));
    res.status(prev ? 200 : 201).json({
      dose: { medicineId: String(m._id), date, time, status: log.status, loggedAt: log.loggedAt },
      medicine: serializeMedicine(m.toObject(), { tz: tzOf(req) }),
    });
  })
);

/** POST /medicines/:id/toggle-taken — same behaviour as the app's AppState.toggleMedicineTaken. */
router.post(
  '/:id/toggle-taken',
  ah(async (req, res) => {
    assertWrite(req);
    const m = await loadMedicine(req);
    const { date, time, at } = resolveSlot(req, m, parse(doseSchema.pick({ date: true, time: true }), req.body));
    const existing = await DoseLog.findOne({ medicineId: m._id, scheduledDate: date, scheduledTime: time });
    let taken;
    if (existing?.status === 'taken') {
      await existing.deleteOne();
      await adjustStock(req, m, m.dosageAmount || 1);
      taken = false;
    } else {
      await DoseLog.findOneAndUpdate(
        { medicineId: m._id, scheduledDate: date, scheduledTime: time },
        { ownerId: req.vault.ownerId, memberId: m.memberId, scheduledAt: at, status: 'taken', loggedAt: new Date() },
        { upsert: true }
      );
      await adjustStock(req, m, -(m.dosageAmount || 1));
      taken = true;
    }
    res.json({ medicineId: String(m._id), date, time, taken, medicine: serializeMedicine(m.toObject(), { tz: tzOf(req), takenToday: taken }) });
  })
);

/** DELETE /medicines/:id/doses?date=&time= — undo a log entry. */
router.delete(
  '/:id/doses',
  ah(async (req, res) => {
    assertWrite(req);
    const m = await loadMedicine(req);
    const { date, time } = parse(z.object({ date: zDate, time: zTime }), req.query);
    const log = await DoseLog.findOneAndDelete({ medicineId: m._id, scheduledDate: date, scheduledTime: time });
    if (!log) throw notFound('Dose log');
    if (log.status === 'taken') await adjustStock(req, m, m.dosageAmount || 1);
    res.json({ ok: true });
  })
);

/** GET /medicines/:id/doses?from=&to= — dose history. */
router.get(
  '/:id/doses',
  ah(async (req, res) => {
    const m = await loadMedicine(req);
    const { limit, skip } = pageParams(req.query, { defaultLimit: 100, maxLimit: 500 });
    const filter = { medicineId: m._id };
    if (req.query.from || req.query.to) {
      filter.scheduledDate = {};
      if (req.query.from) filter.scheduledDate.$gte = parse(zDate, req.query.from);
      if (req.query.to) filter.scheduledDate.$lte = parse(zDate, req.query.to);
    }
    const logs = await DoseLog.find(filter).sort({ scheduledAt: -1 }).skip(skip).limit(limit).lean();
    res.json({ doses: logs.map((l) => ({ date: l.scheduledDate, time: l.scheduledTime, status: l.status, loggedAt: l.loggedAt, note: l.note })) });
  })
);

/** POST /medicines/:id/refill — { quantity } adds stock. */
router.post(
  '/:id/refill',
  ah(async (req, res) => {
    assertWrite(req);
    const m = await loadMedicine(req);
    const { quantity } = parse(z.object({ quantity: z.number().positive().max(100000) }), req.body);
    m.stock.quantity = (m.stock.quantity || 0) + quantity;
    m.stock.refillAlertSentAt = null;
    await m.save();
    res.json({ medicine: serializeMedicine(m.toObject(), { tz: tzOf(req) }) });
  })
);

export default router;
