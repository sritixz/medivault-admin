// M11 Vaccination & preventive health.
import express from 'express';
import { z } from 'zod';
import { Vaccination } from '../../models/Vaccination.js';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { ah, parse, badRequest, notFound, zDate, zObjectId } from '../../lib/http.js';
import { localDateStr, addDays } from '../../lib/time.js';
import { syncVaccinationReminders, removeRemindersFor } from '../../services/reminders.js';
import { assertWrite, getMember, vaultFilter } from '../middleware.js';
import { serializeVaccination } from '../serializers.js';

const router = express.Router();
const today = (req) => localDateStr(new Date(), req.vault.owner.settings?.timezone || 'Asia/Kolkata');

const schema = z.object({
  memberId: z.string().min(1),
  vaccineName: z.string().trim().min(1).max(120),
  doseNumber: z.number().int().min(1).max(20).optional(),
  totalDoses: z.number().int().min(1).max(20).nullable().optional(),
  dateGiven: zDate.or(z.literal('')).optional(),
  dueDate: zDate.or(z.literal('')).optional(),
  provider: z.string().max(160).optional(),
  batchNumber: z.string().max(60).optional(),
  recordId: zObjectId.nullable().optional(),
  category: z.enum(['vaccination', 'preventive_check']).optional(),
  reminderEnabled: z.boolean().optional(),
  notes: z.string().max(1000).optional(),
});

async function load(req) {
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw notFound('Vaccination');
  const v = await Vaccination.findOne({ _id: req.params.id, ...vaultFilter(req) });
  if (!v) throw notFound('Vaccination');
  return v;
}

async function apply(req, v, body) {
  for (const k of ['vaccineName', 'doseNumber', 'totalDoses', 'dateGiven', 'dueDate', 'provider', 'batchNumber', 'category', 'reminderEnabled', 'notes']) {
    if (body[k] !== undefined) v[k] = body[k];
  }
  if (body.recordId !== undefined) {
    if (body.recordId && !(await MedicalRecord.exists({ _id: body.recordId, userId: req.vault.ownerId }))) throw badRequest('Record not found.');
    v.recordId = body.recordId;
  }
  if (!v.dateGiven && !v.dueDate) throw badRequest('Give either the date it was given or the due date.');
}

/** GET /vaccinations?memberId=&status=completed|pending|overdue|upcoming */
router.get(
  '/',
  ah(async (req, res) => {
    const t = today(req);
    const items = await Vaccination.find(vaultFilter(req, { memberId: req.query.memberId })).sort({ dueDate: 1, dateGiven: -1 }).lean();
    let out = items.map((v) => serializeVaccination(v, t));
    const { status } = req.query;
    if (status === 'upcoming') out = out.filter((v) => v.status === 'pending' && v.dueDate <= addDays(t, 60));
    else if (status) out = out.filter((v) => v.status === status);
    res.json({
      today: t,
      vaccinations: out,
      summary: {
        completed: out.filter((v) => v.status === 'completed').length,
        pending: out.filter((v) => v.status === 'pending').length,
        overdue: out.filter((v) => v.status === 'overdue').length,
      },
    });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(schema, req.body);
    getMember(req, body.memberId);
    const v = new Vaccination({ ownerId: req.vault.ownerId, memberId: body.memberId });
    await apply(req, v, body);
    await v.save();
    await syncVaccinationReminders(v);
    res.status(201).json({ vaccination: serializeVaccination(v.toObject(), today(req)) });
  })
);

router.get('/:id', ah(async (req, res) => res.json({ vaccination: serializeVaccination((await load(req)).toObject(), today(req)) })));

router.patch(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const v = await load(req);
    const body = parse(schema.partial(), req.body);
    if (body.memberId && body.memberId !== v.memberId) {
      getMember(req, body.memberId);
      v.memberId = body.memberId;
    }
    await apply(req, v, body);
    await v.save();
    await syncVaccinationReminders(v);
    res.json({ vaccination: serializeVaccination(v.toObject(), today(req)) });
  })
);

/** POST /vaccinations/:id/mark-given — { dateGiven?, provider?, batchNumber?, nextDueDate? } */
router.post(
  '/:id/mark-given',
  ah(async (req, res) => {
    assertWrite(req);
    const v = await load(req);
    const body = parse(z.object({ dateGiven: zDate.optional(), provider: z.string().max(160).optional(), batchNumber: z.string().max(60).optional(), nextDueDate: zDate.optional() }), req.body);
    v.dateGiven = body.dateGiven || today(req);
    if (body.provider) v.provider = body.provider;
    if (body.batchNumber) v.batchNumber = body.batchNumber;
    await v.save();
    await syncVaccinationReminders(v);
    let next = null;
    if (body.nextDueDate && (!v.totalDoses || v.doseNumber < v.totalDoses)) {
      next = await Vaccination.create({
        ownerId: v.ownerId,
        memberId: v.memberId,
        vaccineName: v.vaccineName,
        doseNumber: v.doseNumber + 1,
        totalDoses: v.totalDoses,
        dueDate: body.nextDueDate,
        category: v.category,
      });
      await syncVaccinationReminders(next);
    }
    res.json({ vaccination: serializeVaccination(v.toObject(), today(req)), ...(next ? { nextDose: serializeVaccination(next.toObject(), today(req)) } : {}) });
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const v = await load(req);
    await removeRemindersFor('Vaccination', v._id);
    await v.deleteOne();
    res.json({ ok: true });
  })
);

export default router;
