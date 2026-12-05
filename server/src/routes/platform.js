import express from 'express';
import { PlatformConfig } from '../models/PlatformConfig.js';
import { StoredFile } from '../models/StoredFile.js';
import { User } from '../models/User.js';
import { MedicalRecord, RECORD_CATEGORIES } from '../models/MedicalRecord.js';
import { OCRJob } from '../models/OCRJob.js';
import { NEARBY_CATEGORIES } from '../services/places.js';
import { getPlatformConfig, invalidatePlatformConfig, NOTIFICATION_TYPES, LOCKED_TYPES } from '../services/platformConfig.js';
import { recordAudit } from '../utils/audit.js';

// Platform settings the console changes without an app release (doc M22), and storage /
// processing monitoring.
const router = express.Router();

const str = (v, max) => String(v ?? '').trim().slice(0, max);

router.get('/config', async (req, res) => {
  try {
    res.json({
      config: await getPlatformConfig(),
      options: {
        notificationTypes: NOTIFICATION_TYPES,
        recordCategories: RECORD_CATEGORIES,
        nearbyCategories: Object.entries(NEARBY_CATEGORIES).map(([id, c]) => ({ id, label: c.label })),
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function save(req, res, section, value, summary) {
  await PlatformConfig.findOneAndUpdate(
    { key: 'platform' },
    { $set: { [section]: value, updatedBy: req.admin?.email || '' } },
    { upsert: true, setDefaultsOnInsert: true }
  );
  invalidatePlatformConfig();
  await recordAudit(req, { action: 'UPDATE_PLATFORM_CONFIG', targetEntity: section, details: summary });
  res.json({ config: await getPlatformConfig() });
}

/** PUT /platform/notification-templates  { templates: [{ type, enabled, pushEnabled, pushTitle, pushBody }] } */
router.put('/notification-templates', async (req, res) => {
  try {
    const list = Array.isArray(req.body?.templates) ? req.body.templates : null;
    if (!list) return res.status(400).json({ error: 'Send templates as a list.' });
    const out = [];
    for (const t of list) {
      if (!NOTIFICATION_TYPES[t?.type]) return res.status(400).json({ error: `Unknown notification type: ${t?.type}` });
      out.push({
        type: t.type,
        label: NOTIFICATION_TYPES[t.type],
        enabled: LOCKED_TYPES.has(t.type) ? true : t.enabled !== false,
        pushEnabled: t.pushEnabled !== false,
        pushTitle: str(t.pushTitle, 60),
        pushBody: str(t.pushBody, 160),
      });
    }
    await save(req, res, 'notificationTemplates', out, `${out.filter((t) => !t.enabled).length} type(s) off`);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** PUT /platform/record-categories  { categories: [{ name, enabled, order, description }] } */
router.put('/record-categories', async (req, res) => {
  try {
    const list = Array.isArray(req.body?.categories) ? req.body.categories : null;
    if (!list) return res.status(400).json({ error: 'Send categories as a list.' });
    const out = [];
    for (const [i, c] of list.entries()) {
      if (!RECORD_CATEGORIES.includes(c?.name)) return res.status(400).json({ error: `Unknown category: ${c?.name}` });
      out.push({ name: c.name, enabled: c.enabled !== false, order: Number.isFinite(Number(c.order)) ? Number(c.order) : i, description: str(c.description, 200) });
    }
    if (out.length && !out.some((c) => c.enabled)) return res.status(400).json({ error: 'Keep at least one category switched on.' });
    await save(req, res, 'recordCategories', out, `${out.filter((c) => !c.enabled).length} category(ies) hidden`);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** PUT /platform/nearby  { defaultRadiusKm, enabledCategories, showCurated, curatedLimit } */
router.put('/nearby', async (req, res) => {
  try {
    const b = req.body || {};
    const radius = Number(b.defaultRadiusKm);
    if (!Number.isFinite(radius) || radius < 1 || radius > 50) return res.status(400).json({ error: 'Radius must be between 1 and 50 km.' });
    const limit = b.curatedLimit === undefined ? 10 : Number(b.curatedLimit);
    if (!Number.isInteger(limit) || limit < 0 || limit > 50) return res.status(400).json({ error: 'Verified listings must be between 0 and 50.' });
    const cats = Array.isArray(b.enabledCategories) ? b.enabledCategories : [];
    const bad = cats.find((c) => !NEARBY_CATEGORIES[c]);
    if (bad) return res.status(400).json({ error: `Unknown nearby category: ${bad}` });
    const value = { defaultRadiusKm: radius, enabledCategories: cats, showCurated: b.showCurated !== false, curatedLimit: limit };
    await save(req, res, 'nearby', value, `radius ${radius} km, ${cats.length || 'all'} categories`);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** GET /platform/storage — file storage by type and driver, heaviest accounts, processing queue. */
router.get('/storage', async (req, res) => {
  try {
    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000);
    const [byPurpose, byDriver, last24h, topUsers, ocrJobs, recordOcr, pendingReview, recentFailures] = await Promise.all([
      StoredFile.aggregate([{ $group: { _id: '$purpose', files: { $sum: 1 }, bytes: { $sum: '$sizeBytes' } } }, { $sort: { bytes: -1 } }]),
      StoredFile.aggregate([{ $group: { _id: '$driver', files: { $sum: 1 }, bytes: { $sum: '$sizeBytes' } } }]),
      StoredFile.aggregate([{ $match: { createdAt: { $gte: dayAgo } } }, { $group: { _id: null, files: { $sum: 1 }, bytes: { $sum: '$sizeBytes' } } }]),
      User.find({ storageUsedMb: { $gt: 0 } }).sort({ storageUsedMb: -1 }).limit(10).select('name userCode storageUsedMb storageQuotaMb').lean(),
      OCRJob.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      MedicalRecord.aggregate([{ $group: { _id: '$ocr.status', count: { $sum: 1 } } }]),
      MedicalRecord.countDocuments({ reviewStatus: 'pending_review' }),
      MedicalRecord.find({ 'ocr.status': 'failed' }).sort({ updatedAt: -1 }).limit(10).select('title category ocr.error updatedAt').lean(),
    ]);
    const mb = (b) => Math.round(((b || 0) / (1024 * 1024)) * 10) / 10;
    const totalBytes = byPurpose.reduce((n, p) => n + p.bytes, 0);
    res.json({
      totals: { files: byPurpose.reduce((n, p) => n + p.files, 0), mb: mb(totalBytes), last24h: { files: last24h[0]?.files || 0, mb: mb(last24h[0]?.bytes) } },
      byPurpose: byPurpose.map((p) => ({ purpose: p._id, files: p.files, mb: mb(p.bytes) })),
      byDriver: byDriver.map((d) => ({ driver: d._id, files: d.files, mb: mb(d.bytes) })),
      topUsers: topUsers.map((u) => ({
        name: u.name,
        userCode: u.userCode,
        usedMb: Math.round((u.storageUsedMb || 0) * 10) / 10,
        quotaMb: u.storageQuotaMb,
        pct: u.storageQuotaMb ? Math.round(((u.storageUsedMb || 0) / u.storageQuotaMb) * 100) : null,
      })),
      processing: {
        ocrJobs: Object.fromEntries(ocrJobs.map((j) => [j._id || 'unknown', j.count])),
        records: Object.fromEntries(recordOcr.map((r) => [r._id || 'not_requested', r.count])),
        pendingReview,
        recentFailures: recentFailures.map((r) => ({ id: String(r._id), title: r.title, category: r.category, error: r.ocr?.error || '', at: r.updatedAt })),
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
