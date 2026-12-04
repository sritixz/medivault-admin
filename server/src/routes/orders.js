// Medicine orders placed from the app. Fulfilment happens with a pharmacy partner; the support team
// moves each order through its status here.
import express from 'express';
import mongoose from 'mongoose';
import { MedicineOrder } from '../models/MedicineOrder.js';
import { User } from '../models/User.js';
import { recordAudit } from '../utils/audit.js';
import { notify } from '../services/notifications.js';
import { pageParams } from '../lib/http.js';

const router = express.Router();

const STATUSES = ['requested', 'confirmed', 'dispatched', 'delivered', 'cancelled'];
// Allowed moves; a delivered or cancelled order is final.
const NEXT = {
  requested: ['confirmed', 'cancelled'],
  confirmed: ['dispatched', 'cancelled'],
  dispatched: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

router.get('/', async (req, res) => {
  try {
    const filter = {};
    if (req.query.status && req.query.status !== 'all') {
      if (!STATUSES.includes(req.query.status)) return res.status(400).json({ error: 'Invalid status filter.' });
      filter.status = req.query.status;
    }
    const { limit, page, skip } = pageParams(req.query);
    const [orders, total] = await Promise.all([
      MedicineOrder.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      MedicineOrder.countDocuments(filter),
    ]);
    const owners = await User.find({ _id: { $in: [...new Set(orders.map((o) => String(o.ownerId)))] } })
      .select('name userCode familyMembers.memberId familyMembers.name')
      .lean();
    const byId = Object.fromEntries(owners.map((u) => [String(u._id), u]));
    res.json({
      orders: orders.map((o) => {
        const owner = byId[String(o.ownerId)];
        const member = owner?.familyMembers?.find((m) => m.memberId === o.memberId);
        return {
          ...o,
          customerName: owner?.name || 'Deleted account',
          userCode: owner?.userCode || '',
          memberName: member?.name || o.memberId,
        };
      }),
      statuses: STATUSES,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/:id/status', async (req, res) => {
  try {
    const { status, note = '' } = req.body || {};
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status value.' });
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Order not found.' });
    const order = await MedicineOrder.findById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    if (!NEXT[order.status].includes(status)) {
      return res.status(409).json({ error: `An order that is ${order.status} cannot be marked ${status}.` });
    }
    order.status = status;
    if (note) order.notes = String(note).slice(0, 500);
    await order.save();

    await recordAudit(req, { action: `MEDICINE_ORDER_${status.toUpperCase()}`, targetEntity: order.orderCode, details: note });
    await notify(order.ownerId, {
      type: 'order',
      memberId: order.memberId,
      title: `Medicine order ${order.orderCode} is ${status}`,
      body: note || 'Open MediVault to see the order.',
      pushTitle: 'MediVault',
      pushBody: `Your medicine order is ${status}.`,
      data: { orderId: String(order._id) },
    }).catch(() => {});

    res.json({ order });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
