// Self-recorded vitals (blood pressure, sugar, pulse, weight...) for the home "Health history" cards.
import express from 'express';
import { z } from 'zod';
import { Vital, VITAL_TYPES } from '../../models/Vital.js';
import { ah, parse, notFound } from '../../lib/http.js';
import { assertWrite, getMember, vaultFilter } from '../middleware.js';

const router = express.Router();

const serialize = (v) => ({
  id: String(v._id),
  memberId: v.memberId,
  type: v.type,
  label: VITAL_TYPES[v.type]?.label || v.type,
  value: v.value,
  value2: v.value2,
  display: v.type === 'blood_pressure' && v.value2 != null ? `${v.value}/${v.value2}` : String(v.value),
  unit: v.unit,
  measuredAt: v.measuredAt,
  notes: v.notes,
});

router.get('/types', (req, res) => res.json({ types: Object.entries(VITAL_TYPES).map(([id, t]) => ({ id, ...t })) }));

router.get(
  '/',
  ah(async (req, res) => {
    const filter = vaultFilter(req, { memberId: req.query.memberId });
    if (req.query.type) filter.type = String(req.query.type);
    const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
    const items = await Vital.find(filter).sort({ measuredAt: -1 }).limit(limit).lean();
    res.json({ vitals: items.map(serialize) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(
      z
        .object({
          memberId: z.string().min(1),
          type: z.enum(Object.keys(VITAL_TYPES)),
          value: z.number().min(0).max(100000),
          value2: z.number().min(0).max(100000).nullable().optional(),
          measuredAt: z.string().datetime().optional(),
          notes: z.string().max(300).optional(),
        })
        .refine((b) => b.type !== 'blood_pressure' || b.value2 != null, { message: 'Blood pressure needs value (systolic) and value2 (diastolic).' }),
      req.body
    );
    getMember(req, body.memberId);
    const v = await Vital.create({
      ownerId: req.vault.ownerId,
      memberId: body.memberId,
      type: body.type,
      value: body.value,
      value2: body.value2 ?? null,
      unit: VITAL_TYPES[body.type].unit,
      measuredAt: body.measuredAt ? new Date(body.measuredAt) : new Date(),
      notes: body.notes || '',
    });
    res.status(201).json({ vital: serialize(v) });
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await Vital.deleteOne({ _id: req.params.id, ...vaultFilter(req) });
    if (!r.deletedCount) throw notFound('Reading');
    res.json({ ok: true });
  })
);

export default router;
