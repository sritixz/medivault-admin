// M17 Offers (partner promotions) and health alerts/advisories, kept separate from medical reminders.
import express from 'express';
import { Communication } from '../../models/Communication.js';
import { ah, notFound } from '../../lib/http.js';
import { localDateStr } from '../../lib/time.js';

export const offersRouter = express.Router();
export const alertsRouter = express.Router();

const today = (req) => localDateStr(new Date(), req.user.settings?.timezone);

offersRouter.get(
  '/',
  ah(async (req, res) => {
    const items = await Communication.find({ type: 'offer', status: 'Published', expiresAt: { $gte: today(req) } }).sort({ createdAt: -1 }).lean();
    res.json({
      label: 'Offers & partner promotions',
      offers: items.map((o) => ({ id: String(o._id), title: o.title, body: o.body, partnerName: o.partnerName, promoCode: o.promoCode, expiresAt: o.expiresAt, audience: o.audience })),
    });
  })
);

/** POST /offers/:id/redeem — records interest and returns the promo code. */
offersRouter.post(
  '/:id/redeem',
  ah(async (req, res) => {
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw notFound('Offer');
    const o = await Communication.findOneAndUpdate(
      { _id: req.params.id, type: 'offer', status: 'Published', expiresAt: { $gte: today(req) } },
      { $inc: { redemptions: 1 } },
      { new: true }
    ).lean();
    if (!o) throw notFound('Offer');
    res.json({ promoCode: o.promoCode, partnerName: o.partnerName, title: o.title, expiresAt: o.expiresAt });
  })
);

alertsRouter.get(
  '/',
  ah(async (req, res) => {
    const items = await Communication.find({ type: 'advisory', status: 'Published', expiresAt: { $gte: today(req) } }).sort({ createdAt: -1 }).lean();
    res.json({ alerts: items.map((a) => ({ id: String(a._id), title: a.title, body: a.body, audience: a.audience, expiresAt: a.expiresAt })) });
  })
);
