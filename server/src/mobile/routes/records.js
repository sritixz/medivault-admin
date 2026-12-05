// M03 scan & upload, M04 OCR/indexing, M05 health locker, M07 prescriptions, M09 lab reports, M10 dental.
import express from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { MedicalRecord, RECORD_CATEGORIES } from '../../models/MedicalRecord.js';
import { visibleRecordCategories } from '../../services/platformConfig.js';
import { Medicine, MEDICINE_FREQUENCIES } from '../../models/Medicine.js';
import { StoredFile } from '../../models/StoredFile.js';
import { Share } from '../../models/Share.js';
import {
  ah,
  parse,
  badRequest,
  conflict,
  notFound,
  ciRegex,
  pageParams,
  shortCode,
  zBool,
  zDate,
  zObjectId,
  zStringList,
  zTime,
} from '../../lib/http.js';
import { assertQuota, saveUpload, sendFile, deleteFile, sniffMime, isPasswordProtectedPdf } from '../../services/storage.js';
import { processRecordOcr, queueRecordOcr } from '../../services/ocr.js';
import { logActivity } from '../../services/activity.js';
import { syncMedicineReminders } from '../../services/reminders.js';
import { localDateStr } from '../../lib/time.js';
import { config } from '../../config/env.js';
import { assertWrite, getMember, vaultFilter, upload, uploadErrors } from '../middleware.js';
import { serializeRecord, serializeMedicine } from '../serializers.js';

const router = express.Router();

const zCategory = z.enum(RECORD_CATEGORIES);
const SOURCES = ['camera', 'pdf_upload', 'gallery', 'manual'];
const fileTypeOf = (mime) => (mime === 'application/pdf' ? 'PDF' : mime === 'image/png' ? 'PNG' : 'JPG');

function tzOf(req) {
  return req.vault.owner.settings?.timezone || 'Asia/Kolkata';
}

/** Loads a record of the current vault (and visible member) or throws 404. */
async function loadRecord(req, id = req.params.id) {
  if (!/^[a-f\d]{24}$/i.test(id)) throw notFound('Record');
  const r = await MedicalRecord.findOne({ _id: id, ...vaultFilter(req, { ownerField: 'userId' }) });
  if (!r) throw notFound('Record');
  return r;
}

// ---- list / search -------------------------------------------------------------------------

const listSchema = z.object({
  memberId: z.string().optional(),
  category: z.string().optional(),
  q: z.string().max(200).optional(),
  bookmarked: zBool.optional(),
  important: zBool.optional(),
  archived: z.enum(['false', 'true', 'all']).optional().default('false'),
  tags: zStringList.optional(),
  doctor: z.string().max(100).optional(),
  facility: z.string().max(100).optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  reviewStatus: z.enum(['pending_review', 'confirmed']).optional(),
  sort: z.enum(['date_desc', 'date_asc', 'recent', 'title', 'uploaded']).optional().default('date_desc'),
});

export function buildRecordQuery(req, q) {
  const filter = vaultFilter(req, { ownerField: 'userId', memberId: q.memberId });
  if (q.category && q.category !== 'All records' && q.category !== 'all') {
    if (!RECORD_CATEGORIES.includes(q.category)) throw badRequest('Unknown category.', { categories: RECORD_CATEGORIES });
    filter.category = q.category;
  }
  if (q.archived !== 'all') filter.isArchived = q.archived === 'true';
  if (q.bookmarked !== undefined) filter.bookmarked = q.bookmarked;
  if (q.important !== undefined) filter.important = q.important;
  if (q.tags?.length) filter.tags = { $all: q.tags };
  if (q.reviewStatus) filter.reviewStatus = q.reviewStatus;
  if (q.from || q.to) filter.recordDate = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  const and = [];
  if (q.doctor) and.push({ $or: [{ doctor: ciRegex(q.doctor) }, { provider: ciRegex(q.doctor) }] });
  if (q.facility) and.push({ $or: [{ facility: ciRegex(q.facility) }, { lab: ciRegex(q.facility) }, { provider: ciRegex(q.facility) }] });
  if (q.q && q.q.trim()) {
    const rx = ciRegex(q.q);
    and.push({
      $or: [
        { title: rx },
        { provider: rx },
        { doctor: rx },
        { facility: rx },
        { lab: rx },
        { category: rx },
        { memberName: rx },
        { tags: rx },
        { notes: rx },
        { recordCode: rx },
        { 'ocr.text': rx },
      ],
    });
  }
  if (and.length) filter.$and = and;
  return filter;
}

const SORTS = {
  date_desc: { recordDate: -1, createdAt: -1 },
  date_asc: { recordDate: 1, createdAt: 1 },
  recent: { lastViewedAt: -1, updatedAt: -1 },
  title: { title: 1 },
  uploaded: { createdAt: -1 },
};

export async function listRecords(req, res) {
  const q = parse(listSchema, req.query);
  const { limit, skip, page } = pageParams(req.query);
  const filter = buildRecordQuery(req, q);
  const [records, total] = await Promise.all([
    MedicalRecord.find(filter).select('-ocr.text').sort(SORTS[q.sort]).skip(skip).limit(limit).lean(),
    MedicalRecord.countDocuments(filter),
  ]);
  res.json({ records: records.map((r) => serializeRecord(r)), total, page, limit, categories: ['All records', ...(await visibleRecordCategories())] });
}

router.get('/', ah(listRecords));

/** GET /records/recent — recently viewed, then recently added. */
router.get(
  '/recent',
  ah(async (req, res) => {
    const limit = Math.min(parseInt(req.query.limit, 10) || 10, 50);
    const base = { ...vaultFilter(req, { ownerField: 'userId', memberId: req.query.memberId }), isArchived: false };
    const [viewed, added] = await Promise.all([
      MedicalRecord.find({ ...base, lastViewedAt: { $ne: null } }).select('-ocr.text').sort({ lastViewedAt: -1 }).limit(limit).lean(),
      MedicalRecord.find(base).select('-ocr.text').sort({ createdAt: -1 }).limit(limit).lean(),
    ]);
    res.json({ recentlyViewed: viewed.map((r) => serializeRecord(r)), recentlyAdded: added.map((r) => serializeRecord(r)) });
  })
);

/** GET /records/stats — counts per category (for the filter chips) and per member. */
router.get(
  '/stats',
  ah(async (req, res) => {
    const match = { ...vaultFilter(req, { ownerField: 'userId', memberId: req.query.memberId }), isArchived: false };
    const [byCategory, byMember, pendingReview, bookmarked] = await Promise.all([
      MedicalRecord.aggregate([{ $match: match }, { $group: { _id: '$category', count: { $sum: 1 } } }]),
      MedicalRecord.aggregate([{ $match: match }, { $group: { _id: '$memberId', count: { $sum: 1 } } }]),
      MedicalRecord.countDocuments({ ...match, reviewStatus: 'pending_review' }),
      MedicalRecord.countDocuments({ ...match, bookmarked: true }),
    ]);
    const total = byCategory.reduce((s, c) => s + c.count, 0);
    res.json({
      total,
      pendingReview,
      bookmarked,
      categories: [{ category: 'All records', count: total }, ...RECORD_CATEGORIES.map((c) => ({ category: c, count: byCategory.find((x) => x._id === c)?.count || 0 }))],
      members: byMember.map((m) => ({ memberId: m._id, count: m.count })),
    });
  })
);

/** GET /records/tags — tags in use, for autocomplete. */
router.get(
  '/tags',
  ah(async (req, res) => {
    const tags = await MedicalRecord.distinct('tags', vaultFilter(req, { ownerField: 'userId' }));
    res.json({ tags: tags.sort() });
  })
);

// ---- lab trends (M09) --------------------------------------------------------------------------

router.get(
  '/lab-tests',
  ah(async (req, res) => {
    const rows = await MedicalRecord.aggregate([
      { $match: { ...vaultFilter(req, { ownerField: 'userId', memberId: req.query.memberId }), 'labResults.0': { $exists: true } } },
      { $unwind: '$labResults' },
      { $group: { _id: { $toLower: '$labResults.testName' }, name: { $first: '$labResults.testName' }, count: { $sum: 1 }, last: { $max: '$recordDate' } } },
      { $sort: { count: -1 } },
    ]);
    res.json({ tests: rows.map((r) => ({ testName: r.name, readings: r.count, lastDate: r.last })) });
  })
);

router.get(
  '/lab-trends',
  ah(async (req, res) => {
    const { test, memberId } = parse(z.object({ test: z.string().min(1).max(80), memberId: z.string().optional() }), req.query);
    const rx = new RegExp(`^${test.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const rows = await MedicalRecord.aggregate([
      { $match: { ...vaultFilter(req, { ownerField: 'userId', memberId }), 'labResults.testName': rx } },
      { $unwind: '$labResults' },
      { $match: { 'labResults.testName': rx } },
      { $sort: { recordDate: 1 } },
      {
        $project: {
          _id: 0,
          recordId: { $toString: '$_id' },
          memberId: 1,
          date: '$recordDate',
          title: 1,
          lab: { $ifNull: ['$lab', '$provider'] },
          value: '$labResults.value',
          numericValue: '$labResults.numericValue',
          unit: '$labResults.unit',
          referenceRange: '$labResults.referenceRange',
          flag: '$labResults.flag',
        },
      },
    ]);
    res.json({ test, points: rows });
  })
);

// ---- create (scan / upload / manual) ---------------------------------------------------------

export const createSchema = z.object({
  title: z.string().trim().max(160).optional(),
  category: zCategory.optional(),
  subCategory: z.string().max(60).optional(),
  memberId: z.string().min(1),
  date: zDate.optional(),
  provider: z.string().max(160).optional(),
  doctor: z.string().max(120).optional(),
  facility: z.string().max(160).optional(),
  lab: z.string().max(160).optional(),
  notes: z.string().max(5000).optional(),
  tags: zStringList.optional(),
  source: z.enum(SOURCES).optional(),
  runOcr: zBool.optional(),
  ocrMode: z.enum(['async', 'sync']).optional().default('async'),
  allowDuplicate: zBool.optional(),
});

async function storePages(req, files, recordId, startOrder = 0) {
  const pages = [];
  for (let i = 0; i < files.length; i++) {
    const stored = await saveUpload(files[i], { ownerId: req.vault.ownerId, purpose: 'record_page', recordId });
    pages.push({ fileId: stored._id, order: startOrder + i, stored });
  }
  return pages;
}

function precheckFiles(files) {
  for (const f of files) {
    const mime = sniffMime(f.buffer);
    if (!mime) throw badRequest(`Unsupported file "${f.originalname}". Allowed: PDF, JPG, PNG.`);
  }
  return files.map((f) => crypto.createHash('sha256').update(f.buffer).digest('hex'));
}

async function findDuplicate(req, hashes) {
  if (!hashes.length) return null;
  return MedicalRecord.findOne({ userId: req.vault.ownerId, contentHashes: { $in: hashes } }).select('title recordDate memberId').lean();
}

/**
 * POST /records — multipart/form-data. Pages go in "files" (1..20, PDF/JPG/PNG, in page order);
 * without files a manual record is created (title, category and date required).
 */
router.post(
  '/',
  upload.array('files'),
  uploadErrors,
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(createSchema, req.body);
    const member = getMember(req, body.memberId);
    const files = req.files || [];
    const today = localDateStr(new Date(), tzOf(req));

    if (!files.length && (!body.title || !body.category)) {
      throw badRequest('A record without files needs a title and a category.');
    }
    const hashes = precheckFiles(files);
    if (!body.allowDuplicate) {
      const dup = await findDuplicate(req, hashes);
      if (dup) {
        throw conflict('This document is already in your locker.', {
          code: 'DUPLICATE_RECORD',
          duplicateOf: { id: String(dup._id), title: dup.title, date: dup.recordDate, memberId: dup.memberId },
        });
      }
    }
    await assertQuota(req.vault.ownerId, files.reduce((s, f) => s + f.buffer.length, 0));

    const runOcr = files.length > 0 && body.runOcr !== false && config.ocr.driver !== 'none';
    const typed = ['title', 'category', 'date', 'provider', 'doctor', 'facility'].filter((k) => body[k]);
    const firstMime = files[0] ? sniffMime(files[0].buffer) : null;
    const record = new MedicalRecord({
      recordCode: shortCode('REC'),
      title: body.title || (files[0]?.originalname?.replace(/\.[^.]+$/, '').slice(0, 120) || 'Scanned document'),
      titleAuto: !body.title,
      category: body.category || 'Other medical',
      subCategory: body.subCategory || '',
      userId: req.vault.ownerId,
      memberId: member.memberId,
      memberName: member.name,
      memberRelation: member.relation,
      provider: body.provider || body.doctor || body.facility || '',
      doctor: body.doctor || '',
      facility: body.facility || '',
      lab: body.lab || '',
      recordDate: body.date || today,
      fileType: firstMime ? fileTypeOf(firstMime) : 'NONE',
      uploadSource: body.source || (files.length ? (firstMime === 'application/pdf' ? 'pdf_upload' : 'camera') : 'manual'),
      notes: body.notes || '',
      tags: body.tags || [],
      contentHashes: hashes,
      userEnteredFields: typed,
      reviewStatus: runOcr && !body.category ? 'pending_review' : 'confirmed',
      passwordProtected: files.some((f) => isPasswordProtectedPdf(f.buffer)),
      ocr: { status: runOcr ? 'pending' : 'not_requested' },
    });

    const pages = await storePages(req, files, record._id);
    record.pages = pages.map(({ fileId, order }) => ({ fileId, order }));
    record.sizeBytes = files.reduce((s, f) => s + f.buffer.length, 0);
    try {
      await record.save();
    } catch (err) {
      for (const p of pages) await deleteFile(p.fileId); // don't leave orphaned files
      throw err;
    }

    await logActivity(req, { action: 'RECORD_ADDED', entityType: 'record', entityId: record._id, summary: `Added "${record.title}" for ${member.name}` });

    let out = record;
    if (runOcr) {
      if (body.ocrMode === 'sync') out = (await processRecordOcr(record._id)) || record;
      else queueRecordOcr(record._id);
    }
    res.status(201).json({ record: serializeRecord(out.toObject ? out.toObject() : out, { detail: true }) });
  })
);

// ---- single record -------------------------------------------------------------------------------

router.get(
  '/:id',
  ah(async (req, res) => {
    const r = await loadRecord(req);
    r.viewCount = (r.viewCount || 0) + 1;
    r.lastViewedAt = new Date();
    await MedicalRecord.updateOne({ _id: r._id }, { $inc: { viewCount: 1 }, lastViewedAt: r.lastViewedAt }, { timestamps: false });
    if (!req.vault.isOwner) {
      await logActivity(req, { action: 'RECORD_VIEWED', entityType: 'record', entityId: r._id, summary: `Caregiver ${req.user.name} viewed "${r.title}"` });
    }
    const linked = r.linkedMedicineIds?.length ? await Medicine.find({ _id: { $in: r.linkedMedicineIds } }).lean() : [];
    res.json({ record: serializeRecord(r.toObject(), { detail: true }), linkedMedicines: linked.map((m) => serializeMedicine(m)) });
  })
);

export const patchSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  category: zCategory.optional(),
  subCategory: z.string().max(60).optional(),
  memberId: z.string().optional(),
  date: zDate.optional(),
  provider: z.string().max(160).optional(),
  doctor: z.string().max(120).optional(),
  facility: z.string().max(160).optional(),
  lab: z.string().max(160).optional(),
  notes: z.string().max(5000).optional(),
  tags: zStringList.optional(),
  bookmarked: z.boolean().optional(),
  archived: z.boolean().optional(),
  important: z.boolean().optional(),
});

function applyPatch(req, r, body) {
  const map = { date: 'recordDate', archived: 'isArchived' };
  for (const k of ['title', 'category', 'subCategory', 'date', 'provider', 'doctor', 'facility', 'lab', 'notes', 'tags', 'bookmarked', 'archived', 'important']) {
    if (body[k] !== undefined) r[map[k] || k] = body[k];
  }
  if (body.memberId && body.memberId !== r.memberId) {
    const m = getMember(req, body.memberId);
    r.memberId = m.memberId;
    r.memberName = m.name;
    r.memberRelation = m.relation;
  }
  const typed = new Set(r.userEnteredFields || []);
  for (const k of ['title', 'category', 'date', 'provider', 'doctor', 'facility']) if (body[k] !== undefined) typed.add(k);
  r.userEnteredFields = [...typed];
  if (body.title) r.titleAuto = false;
  if ((body.doctor !== undefined || body.facility !== undefined) && body.provider === undefined && !typed.has('provider')) {
    r.provider = r.doctor || r.facility || r.lab || r.provider;
  }
}

router.patch(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    applyPatch(req, r, parse(patchSchema, req.body));
    await r.save();
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

/** POST /records/:id/confirm — user confirms (and optionally corrects) the OCR suggestions. */
router.post(
  '/:id/confirm',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    applyPatch(req, r, parse(patchSchema, req.body));
    r.reviewStatus = 'confirmed';
    await r.save();
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

for (const [path, field] of [
  ['bookmark', 'bookmarked'],
  ['archive', 'isArchived'],
  ['important', 'important'],
]) {
  router.post(
    `/:id/${path}`,
    ah(async (req, res) => {
      assertWrite(req);
      const r = await loadRecord(req);
      const value = typeof req.body?.value === 'boolean' ? req.body.value : !r[field];
      r[field] = value;
      await r.save();
      res.json({ record: serializeRecord(r.toObject()) });
    })
  );
}

/** DELETE /records/:id?confirm=true — permanently deletes the record and every file/version. */
router.delete(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    if (req.query.confirm !== 'true') throw badRequest('Deleting is permanent. Add ?confirm=true to proceed, or archive the record instead.');
    const r = await loadRecord(req);
    const fileIds = new Set([...r.pages.map((p) => String(p.fileId)), ...r.versions.flatMap((v) => v.pages.map((p) => String(p.fileId)))]);
    for (const fid of fileIds) await deleteFile(fid);
    await Share.updateMany({ ownerId: req.vault.ownerId }, { $pull: { recordIds: r._id } });
    await Medicine.updateMany({ prescriptionRecordId: r._id }, { prescriptionRecordId: null });
    await r.deleteOne();
    await logActivity(req, { action: 'RECORD_DELETED', entityType: 'record', entityId: r._id, summary: `Deleted "${r.title}"` });
    res.json({ ok: true, deleted: String(r._id), filesDeleted: fileIds.size });
  })
);

// ---- files, pages, versions -----------------------------------------------------------------

router.get(
  '/:id/files/:fileId',
  ah(async (req, res) => {
    const r = await loadRecord(req);
    const all = [...r.pages, ...r.versions.flatMap((v) => v.pages)].map((p) => String(p.fileId));
    if (!all.includes(req.params.fileId)) throw notFound('File');
    const f = await StoredFile.findOne({ _id: req.params.fileId, ownerId: req.vault.ownerId });
    if (!f) throw notFound('File');
    const download = req.query.download === '1' || req.query.download === 'true';
    if (download) await logActivity(req, { action: 'RECORD_DOWNLOADED', entityType: 'record', entityId: r._id, summary: `Downloaded "${r.title}"` });
    await sendFile(res, f, { download });
  })
);

function snapshotVersion(r, note) {
  r.versions.push({ versionNo: r.currentVersion || 1, pages: r.pages.map((p) => ({ fileId: p.fileId, order: p.order })), note });
  r.currentVersion = (r.currentVersion || 1) + 1;
}

async function addFilesToRecord(req, r, files, { replace, note }) {
  if (!files.length) throw badRequest('Attach at least one file in "files".');
  const hashes = precheckFiles(files);
  const total = (replace ? 0 : r.pages.length) + files.length;
  if (total > config.storage.maxPages) throw badRequest(`A record can have at most ${config.storage.maxPages} pages.`);
  await assertQuota(req.vault.ownerId, files.reduce((s, f) => s + f.buffer.length, 0));
  snapshotVersion(r, note);
  const start = replace ? 0 : r.pages.length;
  const pages = await storePages(req, files, r._id, start);
  r.pages = [...(replace ? [] : r.pages.map((p) => ({ fileId: p.fileId, order: p.order }))), ...pages.map(({ fileId, order }) => ({ fileId, order }))];
  r.contentHashes = [...new Set([...r.contentHashes, ...hashes])];
  r.sizeBytes += files.reduce((s, f) => s + f.buffer.length, 0);
  if (replace) r.fileType = fileTypeOf(sniffMime(files[0].buffer));
}

/** POST /records/:id/pages — append scanned pages (previous page set is kept as a version). */
router.post(
  '/:id/pages',
  upload.array('files'),
  uploadErrors,
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    await addFilesToRecord(req, r, req.files || [], { replace: false, note: 'Before pages were added' });
    await r.save();
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

/** PUT /records/:id/pages/order — { fileIds: [...] } in the new order. */
router.put(
  '/:id/pages/order',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    const { fileIds } = parse(z.object({ fileIds: z.array(zObjectId).min(1) }), req.body);
    const current = r.pages.map((p) => String(p.fileId));
    if (fileIds.length !== current.length || !fileIds.every((id) => current.includes(id))) {
      throw badRequest('fileIds must list every current page exactly once.');
    }
    r.pages = fileIds.map((fileId, order) => ({ fileId, order }));
    await r.save();
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

/** DELETE /records/:id/pages/:fileId — removes a page from the current version (kept in history). */
router.delete(
  '/:id/pages/:fileId',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    if (!r.pages.some((p) => String(p.fileId) === req.params.fileId)) throw notFound('Page');
    if (r.pages.length === 1) throw badRequest('A record needs at least one page. Delete the record instead.');
    snapshotVersion(r, 'Before a page was removed');
    r.pages = r.pages
      .filter((p) => String(p.fileId) !== req.params.fileId)
      .sort((a, b) => a.order - b.order)
      .map((p, i) => ({ fileId: p.fileId, order: i }));
    await r.save();
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

/** POST /records/:id/versions — upload a new version (replaces pages; old ones stay downloadable). */
router.post(
  '/:id/versions',
  upload.array('files'),
  uploadErrors,
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    const note = String(req.body?.note || 'Replaced by a new version').slice(0, 200);
    await addFilesToRecord(req, r, req.files || [], { replace: true, note });
    r.ocr.status = 'pending';
    await r.save();
    if (req.body?.runOcr !== 'false') queueRecordOcr(r._id);
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

/**
 * POST /records/:id/unlocked-copy — for password-protected PDFs: the app opens the PDF with the
 * password on the device and uploads the decrypted copy. The locked original is kept as a version.
 */
router.post(
  '/:id/unlocked-copy',
  upload.single('file'),
  uploadErrors,
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    if (!req.file) throw badRequest('Attach the unlocked PDF in "file".');
    if (isPasswordProtectedPdf(req.file.buffer)) throw badRequest('This copy is still password-protected.');
    await addFilesToRecord(req, r, [req.file], { replace: true, note: 'Password-protected original' });
    r.passwordProtected = false;
    r.ocr.status = 'pending';
    r.ocr.error = '';
    await r.save();
    queueRecordOcr(r._id);
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

// ---- OCR ------------------------------------------------------------------------------------

router.post(
  '/:id/ocr/retry',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    if (!r.pages.length) throw badRequest('This record has no files to read.');
    r.ocr.status = 'pending';
    r.ocr.error = '';
    await r.save();
    if (req.query.mode === 'sync') {
      const out = await processRecordOcr(r._id);
      return res.json({ record: serializeRecord(out.toObject(), { detail: true }) });
    }
    queueRecordOcr(r._id);
    res.status(202).json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

/** PATCH /records/:id/ocr — user corrections to the extracted text/fields. */
router.patch(
  '/:id/ocr',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    const body = parse(
      z.object({
        text: z.string().max(200000).optional(),
        extracted: z
          .object({
            category: z.string().max(60),
            recordDate: z.string().max(10),
            doctor: z.string().max(120),
            facility: z.string().max(160),
            lab: z.string().max(160),
            patientName: z.string().max(120),
            medicines: z.array(z.record(z.string(), z.string())).max(30),
          })
          .partial()
          .optional(),
      }),
      req.body
    );
    if (body.text !== undefined) r.ocr.text = body.text;
    if (body.extracted) r.ocr.extracted = { ...(r.ocr.extracted?.toObject?.() || r.ocr.extracted || {}), ...body.extracted };
    r.ocr.userCorrected = true;
    await r.save();
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

// ---- lab results ------------------------------------------------------------------------------

router.put(
  '/:id/lab-results',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    const { labResults } = parse(
      z.object({
        labResults: z
          .array(
            z.object({
              testName: z.string().trim().min(1).max(80),
              value: z.string().max(40).default(''),
              unit: z.string().max(30).default(''),
              referenceRange: z.string().max(40).default(''),
              flag: z.enum(['normal', 'low', 'high', 'abnormal', '']).default(''),
            })
          )
          .max(200),
      }),
      req.body
    );
    r.labResults = labResults.map((l) => ({ ...l, numericValue: Number.isFinite(parseFloat(l.value)) ? parseFloat(l.value) : null }));
    await r.save();
    res.json({ record: serializeRecord(r.toObject(), { detail: true }) });
  })
);

// ---- prescription -> medicine tracker (M07/M08) ------------------------------------------------

const FREQ_TIMES = { once_daily: ['09:00'], twice_daily: ['09:00', '21:00'], thrice_daily: ['08:00', '14:00', '20:00'], four_times_daily: ['08:00', '12:00', '16:00', '20:00'] };

/** POST /records/:id/medicines — "Add to Tracker": creates medicines linked to this prescription. */
router.post(
  '/:id/medicines',
  ah(async (req, res) => {
    assertWrite(req);
    const r = await loadRecord(req);
    const body = parse(
      z.object({
        fromExtracted: z.array(z.number().int().min(0)).optional(),
        medicines: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(120),
              dose: z.string().max(200).optional(),
              time: zTime.optional(),
              times: z.array(zTime).max(24).optional(),
              frequency: z.enum(MEDICINE_FREQUENCIES).optional(),
              startDate: zDate.optional(),
              endDate: zDate.optional(),
            })
          )
          .optional(),
      }),
      req.body
    );
    const today = localDateStr(new Date(), tzOf(req));
    const items = [...(body.medicines || [])];
    for (const idx of body.fromExtracted || []) {
      const ex = r.ocr?.extracted?.medicines?.[idx];
      if (!ex) throw badRequest(`No extracted medicine at index ${idx}.`);
      items.push({
        name: [ex.name, ex.strength].filter(Boolean).join(' '),
        dose: [ex.dosage, ex.timing].filter(Boolean).join(' · '),
        frequency: ex.frequency || 'once_daily',
        durationText: ex.duration,
      });
    }
    if (!items.length) throw badRequest('Send "medicines" or "fromExtracted".');

    const created = [];
    for (const it of items) {
      const frequency = it.frequency || 'once_daily';
      let endDate = it.endDate || '';
      const dur = /(\d+)\s*(day|week|month)/i.exec(it.durationText || '');
      if (!endDate && dur) {
        const days = +dur[1] * ({ day: 1, week: 7, month: 30 }[dur[2].toLowerCase()] || 1);
        const d = new Date(`${it.startDate || today}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() + days - 1);
        endDate = d.toISOString().slice(0, 10);
      }
      const med = await Medicine.create({
        ownerId: req.vault.ownerId,
        memberId: r.memberId,
        name: it.name,
        dose: it.dose || '',
        frequency,
        times: it.times || (it.time ? [it.time] : FREQ_TIMES[frequency] || []),
        startDate: it.startDate || today,
        endDate,
        prescriptionRecordId: r._id,
        prescribedBy: r.doctor || r.provider || '',
      });
      await syncMedicineReminders(med);
      created.push(med);
    }
    r.linkedMedicineIds = [...(r.linkedMedicineIds || []), ...created.map((m) => m._id)];
    await r.save();
    res.status(201).json({ medicines: created.map((m) => serializeMedicine(m.toObject())) });
  })
);

export default router;
