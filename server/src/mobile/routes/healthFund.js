// Health Fund (family savings for medical costs) and Emergency Health Loan requests.
import express from 'express';
import { z } from 'zod';
import { HealthFund } from '../../models/HealthFund.js';
import { LoanRequest } from '../../models/LoanRequest.js';
import { ah, parse, notFound, badRequest, shortCode, zDate } from '../../lib/http.js';
import { assertWrite, getMember } from '../middleware.js';

export const healthFundRouter = express.Router();
export const loanRouter = express.Router();

function summarize(f) {
  const entries = [...(f?.entries || [])].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const deposited = entries.filter((e) => e.kind === 'deposit').reduce((s, e) => s + e.amountInr, 0);
  const withdrawn = entries.filter((e) => e.kind === 'withdrawal').reduce((s, e) => s + e.amountInr, 0);
  const balanceInr = deposited - withdrawn;
  const goalInr = f?.goalInr || 0;
  const month = new Date().toISOString().slice(0, 7);
  const thisMonthInr = entries.filter((e) => e.kind === 'deposit' && e.date.startsWith(month)).reduce((s, e) => s + e.amountInr, 0);
  return {
    goalInr,
    monthlyTargetInr: f?.monthlyTargetInr || 0,
    balanceInr,
    depositedInr: deposited,
    withdrawnInr: withdrawn,
    thisMonthInr,
    progressPct: goalInr > 0 ? Math.min(100, Math.round((balanceInr / goalInr) * 100)) : 0,
    entries: entries.map((e) => ({ id: String(e._id), kind: e.kind, amountInr: e.amountInr, note: e.note, memberId: e.memberId, date: e.date })),
  };
}

const fundFor = (req) => HealthFund.findOne({ ownerId: req.vault.ownerId });

healthFundRouter.get(
  '/',
  ah(async (req, res) => res.json({ fund: summarize(await fundFor(req)) }))
);

healthFundRouter.put(
  '/goal',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(z.object({ goalInr: z.number().int().min(0).max(100000000), monthlyTargetInr: z.number().int().min(0).max(10000000).optional() }), req.body);
    const f = await HealthFund.findOneAndUpdate(
      { ownerId: req.vault.ownerId },
      { $set: { goalInr: body.goalInr, ...(body.monthlyTargetInr !== undefined ? { monthlyTargetInr: body.monthlyTargetInr } : {}) } },
      { new: true, upsert: true }
    );
    res.json({ fund: summarize(f) });
  })
);

healthFundRouter.post(
  '/entries',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(
      z.object({
        kind: z.enum(['deposit', 'withdrawal']),
        amountInr: z.number().int().min(1).max(100000000),
        note: z.string().trim().max(200).optional().default(''),
        memberId: z.string().optional().default(''),
        date: zDate.optional(),
      }),
      req.body
    );
    if (body.memberId) getMember(req, body.memberId);
    const f = (await fundFor(req)) || new HealthFund({ ownerId: req.vault.ownerId });
    if (body.kind === 'withdrawal' && summarize(f).balanceInr < body.amountInr) throw badRequest('That is more than the fund balance.');
    f.entries.push({ ...body, date: body.date || new Date().toISOString().slice(0, 10) });
    await f.save();
    res.status(201).json({ fund: summarize(f) });
  })
);

healthFundRouter.delete(
  '/entries/:entryId',
  ah(async (req, res) => {
    assertWrite(req);
    const f = await fundFor(req);
    const e = f?.entries.id(req.params.entryId);
    if (!e) throw notFound('Entry');
    e.deleteOne();
    await f.save();
    res.json({ fund: summarize(f) });
  })
);

const serializeLoan = (l) => ({
  id: String(l._id),
  requestCode: l.requestCode,
  memberId: l.memberId,
  amountInr: l.amountInr,
  purpose: l.purpose,
  hospital: l.hospital,
  treatmentDate: l.treatmentDate,
  status: l.status,
  partnerName: l.partnerName,
  noteToFamily: l.noteToFamily,
  createdAt: l.createdAt,
  updatedAt: l.updatedAt,
});

loanRouter.get(
  '/',
  ah(async (req, res) => {
    const items = await LoanRequest.find({ ownerId: req.vault.ownerId }).sort({ createdAt: -1 }).limit(50).lean();
    res.json({ requests: items.map(serializeLoan) });
  })
);

loanRouter.post(
  '/',
  ah(async (req, res) => {
    if (!req.vault.isOwner) throw badRequest('Only the account owner can request a loan.');
    const body = parse(
      z.object({
        memberId: z.string().min(1),
        amountInr: z.number().int().min(5000).max(5000000),
        purpose: z.string().trim().min(5).max(500),
        hospital: z.string().trim().max(160).optional().default(''),
        treatmentDate: zDate.or(z.literal('')).optional().default(''),
        monthlyIncomeInr: z.number().int().min(0).max(100000000).nullable().optional(),
        contactPhone: z.string().trim().min(8).max(20),
        consentToShare: z.literal(true, { errorMap: () => ({ message: 'Consent is needed to share these details with a lending partner.' }) }),
      }),
      req.body
    );
    getMember(req, body.memberId);
    const open = await LoanRequest.countDocuments({ ownerId: req.vault.ownerId, status: { $in: ['submitted', 'in_review', 'referred'] } });
    if (open >= 3) throw badRequest('You already have 3 open requests. Withdraw one or wait for an update.');
    const l = await LoanRequest.create({
      ...body,
      requestCode: shortCode('LOAN'),
      ownerId: req.vault.ownerId,
      history: [{ status: 'submitted', note: '', by: 'family' }],
    });
    res.status(201).json({ request: serializeLoan(l) });
  })
);

loanRouter.post(
  '/:id/withdraw',
  ah(async (req, res) => {
    const l = await LoanRequest.findOne({ _id: req.params.id, ownerId: req.vault.ownerId });
    if (!l) throw notFound('Loan request');
    if (!['submitted', 'in_review', 'referred'].includes(l.status)) throw badRequest('This request is already closed.');
    l.status = 'withdrawn';
    l.history.push({ status: 'withdrawn', by: 'family' });
    await l.save();
    res.json({ request: serializeLoan(l) });
  })
);
