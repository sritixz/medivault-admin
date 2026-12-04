import express from 'express';
import mongoose from 'mongoose';
import { MedicalRecord, RECORD_CATEGORIES } from '../models/MedicalRecord.js';
import { AdminUser } from '../models/AdminUser.js';
import { recordAudit } from '../utils/audit.js';
import { escapeRegex, pageParams } from '../lib/http.js';

const router = express.Router();

// The record list shows metadata only; the document text needs break-glass access.
const LIST_FIELDS = '-ocr.text -ocr.extracted -labResults -versions -notes';

router.get('/', async (req, res) => {
  try {
    const { category, q } = req.query;
    const filter = {};
    if (category && category !== 'all') filter.category = category;
    if (q) {
      const regex = new RegExp(escapeRegex(String(q)), 'i');
      filter.$or = [{ title: regex }, { memberName: regex }, { provider: regex }, { recordCode: regex }];
    }
    const { limit, page, skip } = pageParams(req.query);
    const [records, total] = await Promise.all([
      MedicalRecord.find(filter).select(LIST_FIELDS).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      MedicalRecord.countDocuments(filter),
    ]);
    res.json({ records, categories: RECORD_CATEGORIES, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Break-glass: an admin opens a user's record for a stated reason. The admin re-enters their password,
 * and every access is written to the audit log.
 */
router.post('/:id/break-glass', async (req, res) => {
  try {
    const { reason, password } = req.body || {};
    if (!reason || !password) {
      return res.status(400).json({ error: 'A justification reason and your admin password are required.' });
    }
    const admin = await AdminUser.findById(req.admin._id);
    if (!admin || !(await admin.comparePassword(String(password)))) {
      await recordAudit(req, { action: 'BREAK_GLASS_DENIED', targetEntity: req.params.id, result: 'DENIED', details: reason });
      return res.status(403).json({ error: 'Password is incorrect. Access was not granted.' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Record not found.' });
    const record = await MedicalRecord.findById(req.params.id).lean();
    if (!record) return res.status(404).json({ error: 'Record not found.' });

    await recordAudit(req, {
      action: 'BREAK_GLASS_DECRYPT',
      targetEntity: `${record.recordCode || record._id} (${record.title})`,
      result: 'AUTHORIZED',
      details: reason,
    });

    res.json({ record, authorizedAt: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
