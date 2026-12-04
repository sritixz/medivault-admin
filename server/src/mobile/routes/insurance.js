// M12 Insurance / Mediclaim: policies, documents (policy PDF, e-card), renewal reminders, claims.
import express from 'express';
import { z } from 'zod';
import { InsurancePolicy, InsuranceClaim } from '../../models/Insurance.js';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { StoredFile } from '../../models/StoredFile.js';
import { ah, parse, badRequest, notFound, zDate, zObjectId } from '../../lib/http.js';
import { localDateStr } from '../../lib/time.js';
import { assertQuota, saveUpload, sendFile, deleteFile } from '../../services/storage.js';
import { syncInsuranceReminders, removeRemindersFor } from '../../services/reminders.js';
import { assertWrite, getMember, upload, uploadErrors } from '../middleware.js';
import { serializePolicy, serializeClaim } from '../serializers.js';

const router = express.Router();
const today = (req) => localDateStr(new Date(), req.vault.owner.settings?.timezone || 'Asia/Kolkata');

/** Accepts 500000, "500000" or the app's display form "5,00,000". */
const zAmount = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[₹,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter an amount in rupees' });
    return z.NEVER;
  }
  return n;
});

const policySchema = z.object({
  name: z.string().trim().min(1).max(120),
  provider: z.string().trim().min(1).max(120),
  policyNumber: z.string().trim().min(1).max(60),
  coverAmount: zAmount.optional(), // app field name
  sumInsured: zAmount.optional(),
  premiumInr: zAmount.nullable().optional(),
  policyType: z.enum(['individual', 'family_floater', 'group', 'top_up', 'other']).optional(),
  policyHolder: z.string().max(120).optional(),
  coveredMemberIds: z.array(z.string()).max(20).optional(),
  startDate: zDate.or(z.literal('')).optional(),
  expiryDate: zDate.or(z.literal('')).optional(),
  renewalDate: zDate.or(z.literal('')).optional(),
  tpa: z.object({ name: z.string().max(120), phone: z.string().max(30), email: z.string().max(120) }).partial().optional(),
  cashless: z.boolean().optional(),
  networkHospitalsUrl: z.string().url().or(z.literal('')).optional(),
  showInEmergency: z.boolean().optional(),
  renewalRemindersEnabled: z.boolean().optional(),
  notes: z.string().max(2000).optional(),
});

// Insurance is account-level (a policy can cover several members); caregivers limited to some
// members only see policies covering one of them.
function policyFilter(req) {
  const f = { ownerId: req.vault.ownerId };
  if (req.vault.memberIds) f.coveredMemberIds = { $in: req.vault.memberIds };
  return f;
}

async function loadPolicy(req, id = req.params.id) {
  if (!/^[a-f\d]{24}$/i.test(id)) throw notFound('Policy');
  const p = await InsurancePolicy.findOne({ _id: id, ...policyFilter(req) });
  if (!p) throw notFound('Policy');
  return p;
}

function applyPolicy(req, p, body) {
  for (const k of ['name', 'provider', 'policyNumber', 'premiumInr', 'policyType', 'policyHolder', 'startDate', 'expiryDate', 'renewalDate', 'cashless', 'networkHospitalsUrl', 'showInEmergency', 'renewalRemindersEnabled', 'notes']) {
    if (body[k] !== undefined) p[k] = body[k];
  }
  const amount = body.sumInsured ?? body.coverAmount;
  if (amount !== undefined) p.sumInsured = amount;
  if (body.tpa) p.tpa = { ...(p.tpa?.toObject?.() || {}), ...body.tpa };
  if (body.coveredMemberIds) {
    body.coveredMemberIds.forEach((id) => getMember(req, id));
    p.coveredMemberIds = body.coveredMemberIds;
  }
  if (p.startDate && p.expiryDate && p.expiryDate < p.startDate) throw badRequest('Expiry date is before start date.');
}

router.get(
  '/',
  ah(async (req, res) => {
    const filter = policyFilter(req);
    if (req.query.memberId && req.query.memberId !== 'all') {
      getMember(req, req.query.memberId);
      filter.coveredMemberIds = req.query.memberId;
    }
    const policies = await InsurancePolicy.find(filter).sort({ expiryDate: 1 }).lean();
    const t = today(req);
    res.json({ policies: policies.map((p) => serializePolicy(p, t)) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(policySchema, req.body);
    const p = new InsurancePolicy({ ownerId: req.vault.ownerId });
    applyPolicy(req, p, body);
    if (!p.coveredMemberIds.length) {
      const self = req.vault.owner.familyMembers.find((m) => m.isSelf);
      if (self) p.coveredMemberIds = [self.memberId];
    }
    if (!p.policyHolder) p.policyHolder = req.vault.owner.name;
    await p.save();
    await syncInsuranceReminders(p);
    res.status(201).json({ policy: serializePolicy(p.toObject(), today(req)) });
  })
);

router.get(
  '/:id',
  ah(async (req, res) => {
    const p = await loadPolicy(req);
    const claims = await InsuranceClaim.find({ policyId: p._id }).sort({ createdAt: -1 }).lean();
    res.json({ policy: serializePolicy(p.toObject(), today(req)), claims: claims.map(serializeClaim) });
  })
);

router.patch(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    const p = await loadPolicy(req);
    applyPolicy(req, p, parse(policySchema.partial(), req.body));
    await p.save();
    await syncInsuranceReminders(p);
    res.json({ policy: serializePolicy(p.toObject(), today(req)) });
  })
);

/** POST /insurance/:id/renew — { startDate?, expiryDate, premiumInr? } after renewing with the insurer. */
router.post(
  '/:id/renew',
  ah(async (req, res) => {
    assertWrite(req);
    const p = await loadPolicy(req);
    const body = parse(z.object({ startDate: zDate.optional(), expiryDate: zDate, premiumInr: zAmount.optional(), policyNumber: z.string().max(60).optional() }), req.body);
    p.startDate = body.startDate || p.expiryDate || today(req);
    p.expiryDate = body.expiryDate;
    p.renewalDate = body.expiryDate;
    if (body.premiumInr !== undefined) p.premiumInr = body.premiumInr;
    if (body.policyNumber) p.policyNumber = body.policyNumber;
    await p.save();
    await syncInsuranceReminders(p);
    res.json({ policy: serializePolicy(p.toObject(), today(req)) });
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    assertWrite(req);
    if (req.query.confirm !== 'true') throw badRequest('Add ?confirm=true to delete this policy, its claims and documents.');
    const p = await loadPolicy(req);
    const claims = await InsuranceClaim.find({ policyId: p._id });
    for (const c of claims) for (const f of c.documentFileIds) await deleteFile(f);
    for (const f of p.documentFileIds) await deleteFile(f);
    await InsuranceClaim.deleteMany({ policyId: p._id });
    await removeRemindersFor('InsurancePolicy', p._id);
    await p.deleteOne();
    res.json({ ok: true });
  })
);

// ---- policy documents ("Download Policy Card") --------------------------------------------

router.post(
  '/:id/documents',
  upload.array('files', 10),
  uploadErrors,
  ah(async (req, res) => {
    assertWrite(req);
    const p = await loadPolicy(req);
    const files = req.files || [];
    if (!files.length) throw badRequest('Attach files in "files".');
    await assertQuota(req.vault.ownerId, files.reduce((s, f) => s + f.buffer.length, 0));
    for (const f of files) {
      const stored = await saveUpload(f, { ownerId: req.vault.ownerId, purpose: 'insurance_document' });
      p.documentFileIds.push(stored._id);
    }
    await p.save();
    res.status(201).json({ policy: serializePolicy(p.toObject(), today(req)) });
  })
);

router.get(
  '/:id/documents/:fileId',
  ah(async (req, res) => {
    const p = await loadPolicy(req);
    if (!p.documentFileIds.map(String).includes(req.params.fileId)) throw notFound('Document');
    const f = await StoredFile.findById(req.params.fileId);
    if (!f) throw notFound('Document');
    await sendFile(res, f, { download: req.query.download === '1' });
  })
);

router.delete(
  '/:id/documents/:fileId',
  ah(async (req, res) => {
    assertWrite(req);
    const p = await loadPolicy(req);
    if (!p.documentFileIds.map(String).includes(req.params.fileId)) throw notFound('Document');
    p.documentFileIds = p.documentFileIds.filter((f) => String(f) !== req.params.fileId);
    await p.save();
    await deleteFile(req.params.fileId);
    res.json({ policy: serializePolicy(p.toObject(), today(req)) });
  })
);

// ---- claims ------------------------------------------------------------------------------------

const claimSchema = z.object({
  memberId: z.string().min(1),
  claimNumber: z.string().max(60).optional(),
  claimType: z.enum(['cashless', 'reimbursement']).optional(),
  hospital: z.string().max(160).optional(),
  diagnosis: z.string().max(300).optional(),
  admissionDate: zDate.or(z.literal('')).optional(),
  dischargeDate: zDate.or(z.literal('')).optional(),
  amountClaimed: zAmount.nullable().optional(),
  amountApproved: zAmount.nullable().optional(),
  status: z.enum(['draft', 'submitted', 'in_review', 'approved', 'partially_approved', 'rejected', 'settled']).optional(),
  linkedRecordIds: z.array(zObjectId).max(50).optional(),
  notes: z.string().max(2000).optional(),
});

async function loadClaim(req) {
  const p = await loadPolicy(req);
  if (!/^[a-f\d]{24}$/i.test(req.params.claimId)) throw notFound('Claim');
  const c = await InsuranceClaim.findOne({ _id: req.params.claimId, policyId: p._id });
  if (!c) throw notFound('Claim');
  return { p, c };
}

async function applyClaim(req, c, body) {
  for (const k of ['claimNumber', 'claimType', 'hospital', 'diagnosis', 'admissionDate', 'dischargeDate', 'amountClaimed', 'amountApproved', 'status', 'notes']) {
    if (body[k] !== undefined) c[k] = body[k];
  }
  if (body.memberId) {
    getMember(req, body.memberId);
    c.memberId = body.memberId;
  }
  if (body.linkedRecordIds) {
    const n = await MedicalRecord.countDocuments({ _id: { $in: body.linkedRecordIds }, userId: req.vault.ownerId });
    if (n !== new Set(body.linkedRecordIds).size) throw badRequest('Some linked records were not found.');
    c.linkedRecordIds = body.linkedRecordIds;
  }
}

router.get(
  '/:id/claims',
  ah(async (req, res) => {
    const p = await loadPolicy(req);
    const claims = await InsuranceClaim.find({ policyId: p._id }).sort({ createdAt: -1 }).lean();
    res.json({ claims: claims.map(serializeClaim) });
  })
);

router.post(
  '/:id/claims',
  ah(async (req, res) => {
    assertWrite(req);
    const p = await loadPolicy(req);
    const c = new InsuranceClaim({ ownerId: req.vault.ownerId, policyId: p._id });
    await applyClaim(req, c, parse(claimSchema, req.body));
    await c.save();
    res.status(201).json({ claim: serializeClaim(c.toObject()) });
  })
);

router.patch(
  '/:id/claims/:claimId',
  ah(async (req, res) => {
    assertWrite(req);
    const { c } = await loadClaim(req);
    await applyClaim(req, c, parse(claimSchema.partial(), req.body));
    await c.save();
    res.json({ claim: serializeClaim(c.toObject()) });
  })
);

router.delete(
  '/:id/claims/:claimId',
  ah(async (req, res) => {
    assertWrite(req);
    const { c } = await loadClaim(req);
    for (const f of c.documentFileIds) await deleteFile(f);
    await c.deleteOne();
    res.json({ ok: true });
  })
);

router.post(
  '/:id/claims/:claimId/documents',
  upload.array('files', 10),
  uploadErrors,
  ah(async (req, res) => {
    assertWrite(req);
    const { c } = await loadClaim(req);
    const files = req.files || [];
    if (!files.length) throw badRequest('Attach files in "files".');
    await assertQuota(req.vault.ownerId, files.reduce((s, f) => s + f.buffer.length, 0));
    for (const f of files) c.documentFileIds.push((await saveUpload(f, { ownerId: req.vault.ownerId, purpose: 'claim_document' }))._id);
    await c.save();
    res.status(201).json({ claim: serializeClaim(c.toObject()) });
  })
);

router.get(
  '/:id/claims/:claimId/documents/:fileId',
  ah(async (req, res) => {
    const { c } = await loadClaim(req);
    if (!c.documentFileIds.map(String).includes(req.params.fileId)) throw notFound('Document');
    const f = await StoredFile.findById(req.params.fileId);
    if (!f) throw notFound('Document');
    await sendFile(res, f, { download: req.query.download === '1' });
  })
);

export default router;
