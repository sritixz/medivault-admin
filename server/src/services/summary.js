// Health summary for one family member (doc M18), used by the app and by shared links.
import { MedicalRecord } from '../models/MedicalRecord.js';
import { Medicine } from '../models/Medicine.js';
import { Vaccination } from '../models/Vaccination.js';
import { Appointment } from '../models/Appointment.js';
import { InsurancePolicy } from '../models/Insurance.js';
import { EmergencyProfile } from '../models/EmergencyProfile.js';
import { Vital } from '../models/Vital.js';
import { ageFromDob } from '../lib/time.js';

export async function buildSummary(ownerId, member, { today } = {}) {
  const memberId = member.memberId;
  const [emergency, meds, recentReports, vaccinations, upcoming, policies, majorEvents, vitals] = await Promise.all([
    EmergencyProfile.findOne({ ownerId, memberId }).lean(),
    Medicine.find({ ownerId, memberId, status: 'active' }).sort({ createdAt: -1 }).lean(),
    MedicalRecord.find({ userId: ownerId, memberId, isArchived: false, category: { $in: ['Lab reports', 'Radiology & imaging'] } })
      .select('title category recordDate provider lab labResults')
      .sort({ recordDate: -1 })
      .limit(5)
      .lean(),
    Vaccination.find({ ownerId, memberId }).sort({ dateGiven: -1, dueDate: 1 }).lean(),
    Appointment.find({ ownerId, memberId, status: 'scheduled', startAt: { $gte: new Date() } }).sort({ startAt: 1 }).limit(5).lean(),
    InsurancePolicy.find({ ownerId, coveredMemberIds: memberId }).lean(),
    MedicalRecord.find({ userId: ownerId, memberId, isArchived: false, category: { $in: ['Discharge summaries', 'Surgery & procedures'] } })
      .select('title category recordDate provider')
      .sort({ recordDate: -1 })
      .limit(10)
      .lean(),
    Vital.aggregate([
      { $match: { ownerId, memberId } },
      { $sort: { measuredAt: -1 } },
      { $group: { _id: '$type', value: { $first: '$value' }, value2: { $first: '$value2' }, unit: { $first: '$unit' }, measuredAt: { $first: '$measuredAt' } } },
    ]),
  ]);
  const allergies = [...new Set([...(member.allergies || []), ...(emergency?.allergies || [])])];
  const conditions = [...new Set([...(member.conditions || []), ...(emergency?.conditions || [])])];
  return {
    generatedAt: new Date().toISOString(),
    member: {
      id: memberId,
      name: member.name,
      relation: member.relation,
      age: member.dob ? ageFromDob(member.dob) : member.age ?? null,
      dob: member.dob || '',
      gender: member.gender || '',
      bloodGroup: member.bloodGroup || 'Unknown',
    },
    allergies,
    conditions,
    activeMedicines: meds.map((m) => ({ id: String(m._id), name: m.name, dose: m.dose, times: m.times, since: m.startDate, prescribedBy: m.prescribedBy })),
    recentReports: recentReports.map((r) => ({
      id: String(r._id),
      title: r.title,
      category: r.category,
      date: r.recordDate,
      provider: r.lab || r.provider,
      flaggedResults: (r.labResults || []).filter((l) => l.flag === 'high' || l.flag === 'low' || l.flag === 'abnormal'),
    })),
    majorEvents: majorEvents.map((r) => ({ id: String(r._id), title: r.title, category: r.category, date: r.recordDate, provider: r.provider })),
    vaccinations: {
      completed: vaccinations.filter((v) => v.dateGiven).map((v) => ({ vaccineName: v.vaccineName, doseNumber: v.doseNumber, dateGiven: v.dateGiven })),
      due: vaccinations
        .filter((v) => !v.dateGiven && v.dueDate)
        .map((v) => ({ vaccineName: v.vaccineName, doseNumber: v.doseNumber, dueDate: v.dueDate, overdue: today ? v.dueDate < today : false })),
    },
    upcomingAppointments: upcoming.map((a) => ({ id: String(a._id), title: a.title, provider: a.provider, date: a.date, time: a.time })),
    insurance: policies.map((p) => ({ id: String(p._id), name: p.name, provider: p.provider, policyNumber: p.policyNumber, expiryDate: p.expiryDate, tpaPhone: p.tpa?.phone || '' })),
    latestVitals: vitals.map((v) => ({ type: v._id, value: v.value, value2: v.value2, unit: v.unit, measuredAt: v.measuredAt })),
    disclaimer: 'Summary compiled from records stored by the user. It is not a diagnosis; confirm details with the original documents.',
  };
}
