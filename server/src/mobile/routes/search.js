// M19 Global search across records (incl. OCR text), medicines, doctors, facilities, insurance, family.
import express from 'express';
import { z } from 'zod';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { Medicine } from '../../models/Medicine.js';
import { Appointment } from '../../models/Appointment.js';
import { Vaccination } from '../../models/Vaccination.js';
import { InsurancePolicy } from '../../models/Insurance.js';
import { User } from '../../models/User.js';
import { ah, parse, ciRegex, zStringList } from '../../lib/http.js';
import { vaultFilter, visibleMembers } from '../middleware.js';
import { serializeAppointment, serializeMedicine, serializeMember, serializePolicy, serializeRecord, serializeVaccination } from '../serializers.js';
import { buildRecordQuery } from './records.js';
import { localDateStr } from '../../lib/time.js';

const router = express.Router();

const schema = z.object({
  q: z.string().trim().max(200).optional().default(''),
  memberId: z.string().optional(),
  category: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  doctor: z.string().max(100).optional(),
  facility: z.string().max(100).optional(),
  types: zStringList.optional(),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
});

function snippet(text, q) {
  if (!text || !q) return '';
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return '';
  return `${i > 40 ? '…' : ''}${text.slice(Math.max(0, i - 40), i + q.length + 60).replace(/\s+/g, ' ')}…`;
}

router.get(
  '/',
  ah(async (req, res) => {
    const q = parse(schema, req.query);
    const types = q.types?.length ? q.types : ['records', 'medicines', 'appointments', 'vaccinations', 'insurance', 'members', 'doctors', 'facilities'];
    const term = q.q;
    const rx = term ? ciRegex(term) : null;
    const tz = req.vault.owner.settings?.timezone;
    const today = localDateStr(new Date(), tz);
    const f = vaultFilter(req, { memberId: q.memberId });
    const out = {};

    if (types.includes('records')) {
      const filter = buildRecordQuery(req, { ...q, archived: 'all', q: term });
      const recs = await MedicalRecord.find(filter).sort({ recordDate: -1 }).limit(q.limit).lean();
      out.records = recs.map((r) => ({ ...serializeRecord(r), matchedText: rx && !rx.test(r.title) ? snippet(r.ocr?.text, term) : '' }));
    }
    if (types.includes('medicines') && !q.category) {
      const meds = await Medicine.find({ ...f, ...(rx ? { $or: [{ name: rx }, { dose: rx }, { prescribedBy: rx }, { notes: rx }] } : {}) }).limit(q.limit).lean();
      out.medicines = meds.map((m) => serializeMedicine(m, { tz }));
    }
    if (types.includes('appointments') && !q.category) {
      const appts = await Appointment.find({ ...f, ...(rx ? { $or: [{ title: rx }, { provider: rx }, { doctor: rx }, { facility: rx }, { notes: rx }] } : {}) })
        .sort({ startAt: -1 })
        .limit(q.limit)
        .lean();
      out.appointments = appts.map(serializeAppointment);
    }
    if (types.includes('vaccinations') && !q.category) {
      const vs = await Vaccination.find({ ...f, ...(rx ? { $or: [{ vaccineName: rx }, { provider: rx }] } : {}) }).limit(q.limit).lean();
      out.vaccinations = vs.map((v) => serializeVaccination(v, today));
    }
    if (types.includes('insurance') && !q.category && req.vault.isOwner) {
      const ps = await InsurancePolicy.find({ ownerId: req.vault.ownerId, ...(rx ? { $or: [{ name: rx }, { provider: rx }, { policyNumber: rx }, { 'tpa.name': rx }] } : {}) }).limit(q.limit).lean();
      out.insurance = ps.map((p) => serializePolicy(p, today));
    }
    if (types.includes('members')) {
      out.members = visibleMembers(req)
        .filter((m) => !rx || rx.test(m.name) || rx.test(m.relation))
        .map(serializeMember);
    }
    if ((types.includes('doctors') || types.includes('facilities')) && rx) {
      const base = vaultFilter(req, { ownerField: 'userId', memberId: q.memberId });
      if (types.includes('doctors')) {
        const [a, b] = await Promise.all([MedicalRecord.distinct('doctor', { ...base, doctor: rx }), Appointment.distinct('doctor', { ...f, doctor: rx })]);
        out.doctors = [...new Set([...a, ...b].filter(Boolean))].slice(0, q.limit);
      }
      if (types.includes('facilities')) {
        const [a, b] = await Promise.all([MedicalRecord.distinct('facility', { ...base, facility: rx }), MedicalRecord.distinct('lab', { ...base, lab: rx })]);
        out.facilities = [...new Set([...a, ...b].filter(Boolean))].slice(0, q.limit);
      }
    }

    if (term.length >= 2) {
      const recent = [{ q: term, at: new Date() }, ...(req.user.recentSearches || []).filter((s) => s.q.toLowerCase() !== term.toLowerCase())].slice(0, 10);
      await User.updateOne({ _id: req.user._id }, { recentSearches: recent });
    }
    const total = Object.values(out).reduce((s, v) => s + (Array.isArray(v) ? v.length : 0), 0);
    res.json({ q: term, total, results: out });
  })
);

router.get('/recent', (req, res) => res.json({ recent: (req.user.recentSearches || []).map((s) => ({ q: s.q, at: s.at })) }));

router.delete(
  '/recent',
  ah(async (req, res) => {
    await User.updateOne({ _id: req.user._id }, { recentSearches: [] });
    res.json({ ok: true });
  })
);

export default router;
