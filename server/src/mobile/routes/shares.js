// M14 Doctor / healthcare record sharing: preview, confirm, secure expiring link, revoke, history.
import express from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { config } from '../../config/env.js';
import { Share } from '../../models/Share.js';
import { MedicalRecord, RECORD_CATEGORIES } from '../../models/MedicalRecord.js';
import { ActivityLog } from '../../models/ActivityLog.js';
import { ah, parse, badRequest, notFound, randomToken, sha256, zObjectId } from '../../lib/http.js';
import { logActivity } from '../../services/activity.js';
import { assertOwner, getMember } from '../middleware.js';
import { serializeShare } from '../serializers.js';

const router = express.Router();
const MAX_HOURS = 24 * 90;

const shareSchema = z
  .object({
    recordIds: z.array(zObjectId).max(200).optional(),
    memberId: z.string().optional(),
    categories: z.array(z.enum(RECORD_CATEGORIES)).max(RECORD_CATEGORIES.length).optional(),
    includeSummary: z.boolean().optional().default(false),
    recipient: z
      .object({
        name: z.string().trim().max(120).optional().default(''),
        type: z.enum(['doctor', 'hospital', 'caregiver', 'family', 'other']).optional().default('doctor'),
        contact: z.string().max(120).optional().default(''),
      })
      .optional()
      .default({}),
    purpose: z.string().max(300).optional().default(''),
    expiresInHours: z.number().int().min(1).max(MAX_HOURS).optional(),
    expiresAt: z.string().datetime().optional(),
    allowDownload: z.boolean().optional().default(true),
    pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4-6 digits').optional(),
    confirm: z.boolean().optional(),
  })
  .refine((b) => b.recordIds?.length || b.categories?.length || b.memberId || b.includeSummary, {
    message: 'Choose records, categories, a family member or the health summary to share.',
  });

/** Resolves the selection into a concrete, ordered record list (a snapshot taken at share time). */
async function resolveSelection(req, body) {
  const filter = { userId: req.vault.ownerId, isArchived: false };
  if (body.memberId && body.memberId !== 'all') {
    getMember(req, body.memberId);
    filter.memberId = body.memberId;
  }
  if (body.recordIds?.length) {
    filter._id = { $in: body.recordIds };
    delete filter.isArchived;
  } else if (body.categories?.length) {
    filter.category = { $in: body.categories };
  } else if (!body.memberId) {
    return [];
  }
  const records = await MedicalRecord.find(filter).select('title category recordDate memberId memberName provider pages').sort({ recordDate: -1 }).lean();
  if (body.recordIds?.length && records.length !== new Set(body.recordIds).size) throw badRequest('Some selected records were not found.');
  if (body.includeSummary && !body.memberId) {
    const members = new Set(records.map((r) => r.memberId));
    if (members.size !== 1) throw badRequest('Choose a family member to include their health summary.');
    body.memberId = [...members][0];
  }
  return records;
}

function expiryOf(body) {
  const at = body.expiresAt ? new Date(body.expiresAt) : new Date(Date.now() + (body.expiresInHours || 24 * 7) * 3600000);
  if (at <= new Date()) throw badRequest('Expiry must be in the future.');
  if (at > new Date(Date.now() + MAX_HOURS * 3600000)) throw badRequest('Links can last at most 90 days.');
  return at;
}

/** POST /shares/preview — shows exactly what will be shared, without creating anything. */
router.post(
  '/preview',
  ah(async (req, res) => {
    assertOwner(req);
    const body = parse(shareSchema, req.body);
    const records = await resolveSelection(req, body);
    if (!records.length && !body.includeSummary) throw badRequest('Nothing to share with this selection.');
    res.json({
      preview: {
        records: records.map((r) => ({ id: String(r._id), title: r.title, category: r.category, date: r.recordDate, memberName: r.memberName, pageCount: r.pages?.length || 0 })),
        recordCount: records.length,
        includeSummary: body.includeSummary,
        memberId: body.memberId || '',
        recipient: body.recipient,
        purpose: body.purpose,
        expiresAt: expiryOf(body).toISOString(),
        allowDownload: body.allowDownload,
        pinProtected: !!body.pin,
      },
      confirmRequired: true,
    });
  })
);

/** POST /shares — creates the link. Requires { confirm: true } after the user reviewed the preview. */
router.post(
  '/',
  ah(async (req, res) => {
    assertOwner(req);
    const body = parse(shareSchema, req.body);
    if (body.confirm !== true) throw badRequest('Review the preview and send { "confirm": true } to create the share.', { code: 'CONFIRM_REQUIRED' });
    const records = await resolveSelection(req, body);
    if (!records.length && !body.includeSummary) throw badRequest('Nothing to share with this selection.');
    const token = randomToken(32);
    const share = await Share.create({
      ownerId: req.vault.ownerId,
      memberId: body.memberId && body.memberId !== 'all' ? body.memberId : '',
      recordIds: records.map((r) => r._id),
      categories: body.categories || [],
      includeSummary: body.includeSummary,
      recipient: body.recipient,
      purpose: body.purpose,
      tokenHash: sha256(token),
      tokenHint: token.slice(-4),
      pinHash: body.pin ? await bcrypt.hash(body.pin, 10) : '',
      allowDownload: body.allowDownload,
      expiresAt: expiryOf(body),
    });
    await logActivity(req, {
      action: 'SHARE_CREATED',
      entityType: 'share',
      entityId: share._id,
      summary: `Shared ${records.length} record(s)${body.includeSummary ? ' + summary' : ''} with ${body.recipient.name || 'a recipient'}`,
    });
    const url = `${config.publicBaseUrl}/s/${token}`;
    // The link is only returned now; the server keeps just its hash.
    res.status(201).json({ share: serializeShare(share), url, qrPayload: url });
  })
);

router.get(
  '/',
  ah(async (req, res) => {
    assertOwner(req);
    const now = new Date();
    const filter = { ownerId: req.vault.ownerId };
    const { status = 'all' } = req.query;
    if (status === 'active') Object.assign(filter, { revokedAt: null, expiresAt: { $gt: now } });
    else if (status === 'expired') Object.assign(filter, { revokedAt: null, expiresAt: { $lte: now } });
    else if (status === 'revoked') filter.revokedAt = { $ne: null };
    const shares = await Share.find(filter).sort({ createdAt: -1 }).limit(200).lean();
    res.json({
      shares: shares.map((s) => serializeShare(s, now)),
      activeCount: shares.filter((s) => !s.revokedAt && s.expiresAt > now).length,
    });
  })
);

async function load(req) {
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw notFound('Share');
  const s = await Share.findOne({ _id: req.params.id, ownerId: req.vault.ownerId });
  if (!s) throw notFound('Share');
  return s;
}

router.get(
  '/:id',
  ah(async (req, res) => {
    assertOwner(req);
    const s = await load(req);
    const [records, access] = await Promise.all([
      MedicalRecord.find({ _id: { $in: s.recordIds } }).select('title category recordDate memberName').lean(),
      ActivityLog.find({ ownerId: req.vault.ownerId, entityType: 'share', entityId: String(s._id) }).sort({ createdAt: -1 }).limit(100).lean(),
    ]);
    res.json({
      share: serializeShare(s.toObject()),
      records: records.map((r) => ({ id: String(r._id), title: r.title, category: r.category, date: r.recordDate, memberName: r.memberName })),
      activity: access.map((a) => ({ action: a.action, summary: a.summary, actor: a.actor?.type, ip: a.ip, createdAt: a.createdAt })),
    });
  })
);

router.post(
  '/:id/revoke',
  ah(async (req, res) => {
    assertOwner(req);
    const s = await load(req);
    if (!s.revokedAt) {
      s.revokedAt = new Date();
      await s.save();
      await logActivity(req, { action: 'SHARE_REVOKED', entityType: 'share', entityId: s._id, summary: `Revoked access for ${s.recipient.name || 'a recipient'}` });
    }
    res.json({ share: serializeShare(s.toObject()) });
  })
);

router.post(
  '/:id/extend',
  ah(async (req, res) => {
    assertOwner(req);
    const s = await load(req);
    if (s.revokedAt) throw badRequest('A revoked share cannot be extended. Create a new one.');
    const { expiresInHours } = parse(z.object({ expiresInHours: z.number().int().min(1).max(MAX_HOURS) }), req.body);
    s.expiresAt = expiryOf({ expiresInHours });
    s.expiryNoticeSentAt = null;
    await s.save();
    await logActivity(req, { action: 'SHARE_EXTENDED', entityType: 'share', entityId: s._id, summary: `Extended access until ${s.expiresAt.toISOString().slice(0, 10)}` });
    res.json({ share: serializeShare(s.toObject()) });
  })
);

export default router;
