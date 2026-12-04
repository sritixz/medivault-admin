// "Order prescribed medicines" requests. This API records the request; fulfilment is done by the
// pharmacy partner / support team, who update the status from the admin side.
import express from 'express';
import { z } from 'zod';
import { MedicineOrder } from '../../models/MedicineOrder.js';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { ah, parse, badRequest, notFound, shortCode, zObjectId } from '../../lib/http.js';
import { assertWrite, getMember, vaultFilter } from '../middleware.js';

const router = express.Router();

const serialize = (o) => ({
  id: String(o._id),
  orderCode: o.orderCode,
  memberId: o.memberId,
  prescriptionRecordId: o.prescriptionRecordId ? String(o.prescriptionRecordId) : null,
  items: o.items,
  deliveryAddress: o.deliveryAddress,
  contactPhone: o.contactPhone,
  paymentMode: o.paymentMode,
  status: o.status,
  notes: o.notes,
  createdAt: o.createdAt,
});

router.get(
  '/',
  ah(async (req, res) => {
    const items = await MedicineOrder.find(vaultFilter(req, { memberId: req.query.memberId })).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ orders: items.map(serialize) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(
      z.object({
        memberId: z.string().min(1),
        prescriptionRecordId: zObjectId.optional(),
        items: z.array(z.object({ name: z.string().trim().min(1).max(120), quantity: z.number().int().min(1).max(1000).default(1) })).max(50).optional().default([]),
        deliveryAddress: z.string().trim().min(10).max(500),
        contactPhone: z.string().trim().min(8).max(20),
        paymentMode: z.enum(['cod', 'upi']).optional().default('cod'),
        notes: z.string().max(500).optional().default(''),
      }),
      req.body
    );
    getMember(req, body.memberId);
    if (!body.items.length && !body.prescriptionRecordId) throw badRequest('Add items or attach a prescription.');
    if (body.prescriptionRecordId && !(await MedicalRecord.exists({ _id: body.prescriptionRecordId, userId: req.vault.ownerId }))) throw badRequest('Prescription not found.');
    const o = await MedicineOrder.create({ ...body, orderCode: shortCode('ORD'), ownerId: req.vault.ownerId });
    res.status(201).json({ order: serialize(o), message: 'Order request received. You will be contacted to confirm availability and delivery time.' });
  })
);

router.post(
  '/:id/cancel',
  ah(async (req, res) => {
    assertWrite(req);
    const o = await MedicineOrder.findOne({ _id: req.params.id, ...vaultFilter(req) });
    if (!o) throw notFound('Order');
    if (!['requested', 'confirmed'].includes(o.status)) throw badRequest('This order can no longer be cancelled.');
    o.status = 'cancelled';
    await o.save();
    res.json({ order: serialize(o) });
  })
);

export default router;
