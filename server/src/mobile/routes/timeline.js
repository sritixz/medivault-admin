// M18 Health timeline and summary.
import express from 'express';
import { z } from 'zod';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { Appointment } from '../../models/Appointment.js';
import { Vaccination } from '../../models/Vaccination.js';
import { Medicine } from '../../models/Medicine.js';
import { InsuranceClaim } from '../../models/Insurance.js';
import { ah, parse, ciRegex, pageParams, zDate, zStringList } from '../../lib/http.js';
import { localDateStr } from '../../lib/time.js';
import { buildSummary } from '../../services/summary.js';
import { getMember, vaultFilter } from '../middleware.js';

export const timelineRouter = express.Router();
export const summaryRouter = express.Router();

const MAJOR = new Set(['Discharge summaries', 'Surgery & procedures', 'Radiology & imaging']);
const KINDS = ['records', 'appointments', 'vaccinations', 'medicines', 'claims'];

const schema = z.object({
  memberId: z.string().optional(),
  types: zStringList.optional(),
  category: z.string().optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  doctor: z.string().max(100).optional(),
  facility: z.string().max(100).optional(),
  majorOnly: z.enum(['true', 'false']).optional(),
});

/** GET /timeline — chronological events across records, appointments, vaccines, medicines and claims. */
timelineRouter.get(
  '/',
  ah(async (req, res) => {
    const q = parse(schema, req.query);
    const { limit, skip, page } = pageParams(req.query, { defaultLimit: 50, maxLimit: 200 });
    const kinds = q.types?.length ? q.types.filter((t) => KINDS.includes(t)) : KINDS;
    const f = vaultFilter(req, { memberId: q.memberId });
    const range = (field) => (q.from || q.to ? { [field]: { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) } } : {});
    const who = (fields) => {
      const and = [];
      if (q.doctor) and.push({ $or: fields.map((x) => ({ [x]: ciRegex(q.doctor) })) });
      if (q.facility) and.push({ $or: fields.map((x) => ({ [x]: ciRegex(q.facility) })) });
      return and.length ? { $and: and } : {};
    };
    const events = [];

    if (kinds.includes('records')) {
      const rf = { ...vaultFilter(req, { ownerField: 'userId', memberId: q.memberId }), isArchived: false, ...range('recordDate'), ...who(['provider', 'doctor', 'facility', 'lab']) };
      if (q.category && q.category !== 'All records') rf.category = q.category;
      const recs = await MedicalRecord.find(rf).select('title category recordDate memberId provider doctor facility').limit(2000).lean();
      for (const r of recs) {
        events.push({ id: `record:${r._id}`, kind: 'record', refId: String(r._id), date: r.recordDate, time: '', title: r.title, subtitle: r.provider || r.doctor || r.facility || '', category: r.category, memberId: r.memberId, major: MAJOR.has(r.category) });
      }
    }
    if (kinds.includes('appointments') && !q.category) {
      const appts = await Appointment.find({ ...f, ...range('date'), ...who(['provider', 'doctor', 'facility']) }).limit(1000).lean();
      for (const a of appts) {
        events.push({ id: `appointment:${a._id}`, kind: 'appointment', refId: String(a._id), date: a.date, time: a.time, title: a.title, subtitle: `${a.provider || ''}${a.status !== 'scheduled' ? ` · ${a.status}` : ''}`, category: 'Appointment', memberId: a.memberId, major: false, status: a.status });
      }
    }
    if (kinds.includes('vaccinations') && !q.category && !q.doctor) {
      const vs = await Vaccination.find({ ...f, dateGiven: { $ne: '' }, ...range('dateGiven') }).limit(1000).lean();
      for (const v of vs) events.push({ id: `vaccination:${v._id}`, kind: 'vaccination', refId: String(v._id), date: v.dateGiven, time: '', title: `${v.vaccineName} (dose ${v.doseNumber})`, subtitle: v.provider, category: 'Vaccinations', memberId: v.memberId, major: false });
    }
    if (kinds.includes('medicines') && !q.category && !q.facility) {
      const meds = await Medicine.find({ ...f, ...range('startDate'), ...(q.doctor ? { prescribedBy: ciRegex(q.doctor) } : {}) }).limit(1000).lean();
      for (const m of meds) {
        events.push({ id: `medicine:${m._id}`, kind: 'medicine_started', refId: String(m._id), date: m.startDate, time: '', title: `Started ${m.name}`, subtitle: m.dose, category: 'Medicines', memberId: m.memberId, major: false });
        if (m.status !== 'active' && m.endDate) events.push({ id: `medicine-end:${m._id}`, kind: 'medicine_ended', refId: String(m._id), date: m.endDate, time: '', title: `${m.status === 'stopped' ? 'Stopped' : 'Completed'} ${m.name}`, subtitle: m.stoppedReason || '', category: 'Medicines', memberId: m.memberId, major: false });
      }
    }
    if (kinds.includes('claims') && !q.category && !q.doctor) {
      const claims = await InsuranceClaim.find({ ...f, ...range('admissionDate'), ...(q.facility ? { hospital: ciRegex(q.facility) } : {}) }).limit(500).lean();
      for (const c of claims) if (c.admissionDate) events.push({ id: `claim:${c._id}`, kind: 'insurance_claim', refId: String(c._id), date: c.admissionDate, time: '', title: `Insurance claim${c.hospital ? ` · ${c.hospital}` : ''}`, subtitle: c.status, category: 'Insurance', memberId: c.memberId, major: true });
    }

    let out = events.filter((e) => e.date);
    if (q.majorOnly === 'true') out = out.filter((e) => e.major);
    out.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
    res.json({ total: out.length, page, limit, events: out.slice(skip, skip + limit) });
  })
);

/** GET /summary/:memberId — quick health summary. ?format=html returns a printable page. */
summaryRouter.get(
  '/:memberId',
  ah(async (req, res) => {
    const m = getMember(req, req.params.memberId);
    const today = localDateStr(new Date(), req.vault.owner.settings?.timezone);
    const s = await buildSummary(req.vault.ownerId, m, { today });
    if (req.query.format !== 'html') return res.json({ summary: s });
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const rows = (items, fmt) => (items.length ? items.map(fmt).join('') : '<tr><td colspan="3">None</td></tr>');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('Content-Disposition', `inline; filename="health-summary-${m.memberId}.html"`);
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Health summary – ${esc(m.name)}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;color:#1d2b2a;background:#fff}h1{margin:0}h2{font-size:15px;margin:20px 0 6px;border-bottom:1px solid #ddd}table{width:100%;border-collapse:collapse}td{padding:4px 6px;border-bottom:1px solid #eee}.muted{color:#666}</style></head><body>
<h1>${esc(s.member.name)}</h1><p class="muted">${esc(s.member.relation)} · ${s.member.age != null ? `${esc(s.member.age)} yrs · ` : ''}Blood group ${esc(s.member.bloodGroup)} · generated ${esc(s.generatedAt.slice(0, 10))}</p>
<h2>Allergies</h2><p>${esc(s.allergies.join(', ') || 'None known')}</p>
<h2>Conditions</h2><p>${esc(s.conditions.join(', ') || 'None reported')}</p>
<h2>Current medicines</h2><table>${rows(s.activeMedicines, (x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.dose)}</td><td>since ${esc(x.since)}</td></tr>`)}</table>
<h2>Recent reports</h2><table>${rows(s.recentReports, (x) => `<tr><td>${esc(x.title)}</td><td>${esc(x.provider)}</td><td>${esc(x.date)}</td></tr>`)}</table>
<h2>Major events</h2><table>${rows(s.majorEvents, (x) => `<tr><td>${esc(x.title)}</td><td>${esc(x.category)}</td><td>${esc(x.date)}</td></tr>`)}</table>
<h2>Vaccinations</h2><table>${rows(s.vaccinations.completed, (x) => `<tr><td>${esc(x.vaccineName)}</td><td>dose ${esc(x.doseNumber)}</td><td>${esc(x.dateGiven)}</td></tr>`)}</table>
<h2>Insurance</h2><table>${rows(s.insurance, (x) => `<tr><td>${esc(x.provider)} · ${esc(x.name)}</td><td>${esc(x.policyNumber)}</td><td>till ${esc(x.expiryDate)}</td></tr>`)}</table>
<p class="muted">${esc(s.disclaimer)}</p></body></html>`);
  })
);
