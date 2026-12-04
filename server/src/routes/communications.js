import express from 'express';
import mongoose from 'mongoose';
import { Communication } from '../models/Communication.js';
import { recordAudit } from '../utils/audit.js';

const router = express.Router();
const FIELDS = ['title', 'body', 'audience', 'expiresAt', 'status', 'partnerName', 'promoCode'];
const pick = (src) => Object.fromEntries(FIELDS.filter((k) => src?.[k] !== undefined).map((k) => [k, src[k]]));

router.get('/', async (req, res) => {
  try {
    // Anything past its date is shown as expired (and is no longer served to the app).
    const today = new Date().toISOString().slice(0, 10);
    await Communication.updateMany({ status: 'Published', expiresAt: { $lt: today } }, { status: 'Expired' });
    const all = await Communication.find().sort({ createdAt: -1 }).lean();
    res.json({
      advisories: all.filter((item) => item.type === 'advisory'),
      offers: all.filter((item) => item.type === 'offer'),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const type = req.body?.type;
    if (!['advisory', 'offer'].includes(type)) return res.status(400).json({ error: 'Type must be advisory or offer.' });
    const item = await Communication.create({ type, ...pick(req.body) });
    await recordAudit(req, {
      action: item.type === 'advisory' ? 'PUBLISH_HEALTH_ALERT' : 'PUBLISH_PARTNER_OFFER',
      targetEntity: item.title,
    });
    res.status(201).json({ item });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

async function load(req, res) {
  const item = mongoose.isValidObjectId(req.params.id) ? await Communication.findById(req.params.id) : null;
  if (!item) res.status(404).json({ error: 'Item not found.' });
  return item;
}

router.patch('/:id', async (req, res) => {
  try {
    const item = await load(req, res);
    if (!item) return;
    Object.assign(item, pick(req.body));
    await item.save();
    await recordAudit(req, { action: item.type === 'advisory' ? 'HEALTH_ALERT_EDITED' : 'PARTNER_OFFER_EDITED', targetEntity: item.title });
    res.json({ item });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** Takes an advisory or offer out of the app now. */
router.post('/:id/expire', async (req, res) => {
  try {
    const item = await load(req, res);
    if (!item) return;
    item.status = 'Expired';
    item.expiresAt = new Date().toISOString().slice(0, 10);
    await item.save();
    await recordAudit(req, { action: item.type === 'advisory' ? 'HEALTH_ALERT_EXPIRED' : 'PARTNER_OFFER_EXPIRED', targetEntity: item.title });
    res.json({ item });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const item = await load(req, res);
    if (!item) return;
    await item.deleteOne();
    await recordAudit(req, { action: item.type === 'advisory' ? 'HEALTH_ALERT_DELETED' : 'PARTNER_OFFER_DELETED', targetEntity: item.title });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
