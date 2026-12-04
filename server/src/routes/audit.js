import express from 'express';
import { AuditLog } from '../models/AuditLog.js';
import { escapeRegex, pageParams } from '../lib/http.js';

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    const { limit, page, skip } = pageParams(req.query, { defaultLimit: 100, maxLimit: 1000 });
    const filter = {};
    if (req.query.q) {
      const rx = new RegExp(escapeRegex(String(req.query.q)), 'i');
      filter.$or = [{ action: rx }, { operator: rx }, { targetEntity: rx }];
    }
    const [logs, total] = await Promise.all([
      AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      AuditLog.countDocuments(filter),
    ]);
    res.json({ logs, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
