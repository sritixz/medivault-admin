// M02 Home dashboard: one call that fills the home screen.
import express from 'express';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { Medicine, DoseLog } from '../../models/Medicine.js';
import { Appointment } from '../../models/Appointment.js';
import { Vaccination } from '../../models/Vaccination.js';
import { InsurancePolicy } from '../../models/Insurance.js';
import { EmergencyProfile } from '../../models/EmergencyProfile.js';
import { Share } from '../../models/Share.js';
import { Notification } from '../../models/Notification.js';
import { Communication } from '../../models/Communication.js';
import { Vital } from '../../models/Vital.js';
import { ah } from '../../lib/http.js';
import { localDateStr, addDays } from '../../lib/time.js';
import { medicineTimes } from '../../services/reminders.js';
import { getMember, vaultFilter, visibleMembers } from '../middleware.js';
import {
  serializeAppointment,
  serializeEmergency,
  serializeMedicine,
  serializeMember,
  serializeNotification,
  serializePolicy,
  serializeRecord,
  serializeShare,
  serializeUser,
} from '../serializers.js';

const router = express.Router();

export const QUICK_ACTIONS = [
  { id: 'scan_record', label: 'Scan Record' },
  { id: 'upload', label: 'Upload' },
  { id: 'add_medicine', label: 'Add Medicine' },
  { id: 'add_insurance', label: 'Add Insurance' },
  { id: 'emergency_profile', label: 'Emergency Profile' },
  { id: 'find_nearby', label: 'Find Nearby' },
];

router.get(
  '/',
  ah(async (req, res) => {
    const tz = req.vault.owner.settings?.timezone || 'Asia/Kolkata';
    const today = localDateStr(new Date(), tz);
    const in7 = addDays(today, 7);
    const memberId = req.query.memberId && req.query.memberId !== 'all' ? req.query.memberId : 'all';
    const members = visibleMembers(req);
    const active = memberId === 'all' ? members.find((m) => m.isSelf) || members[0] : getMember(req, memberId);
    const ownerId = req.vault.ownerId;
    const f = vaultFilter(req, { memberId });
    const rf = vaultFilter(req, { ownerField: 'userId', memberId });
    const now = new Date();

    const [records, viewed, recordCount, pendingReview, meds, takenLogs, appts, vaccs, policies, emergency, shares, unread, latestNotifs, advisories, offers, vitals] =
      await Promise.all([
        MedicalRecord.find({ ...rf, isArchived: false }).select('-ocr.text').sort({ recordDate: -1, createdAt: -1 }).limit(6).lean(),
        MedicalRecord.find({ ...rf, isArchived: false, lastViewedAt: { $ne: null } }).select('-ocr.text').sort({ lastViewedAt: -1 }).limit(5).lean(),
        MedicalRecord.countDocuments({ ...rf, isArchived: false }),
        MedicalRecord.countDocuments({ ...rf, reviewStatus: 'pending_review' }),
        Medicine.find({ ...f, status: 'active' }).sort({ createdAt: -1 }).lean(),
        DoseLog.find({ ownerId, scheduledDate: today }).lean(),
        Appointment.find({ ...f, status: 'scheduled', startAt: { $gte: new Date(now.getTime() - 3600000) } }).sort({ startAt: 1 }).limit(5).lean(),
        Vaccination.find({ ...f, dateGiven: '', dueDate: { $ne: '', $lte: in7 } }).sort({ dueDate: 1 }).limit(5).lean(),
        InsurancePolicy.find({ ownerId, ...(memberId !== 'all' ? { coveredMemberIds: memberId } : req.vault.memberIds ? { coveredMemberIds: { $in: req.vault.memberIds } } : {}) }).sort({ expiryDate: -1 }).lean(),
        active ? EmergencyProfile.findOne({ ownerId, memberId: active.memberId }).lean() : null,
        req.vault.isOwner ? Share.find({ ownerId }).sort({ createdAt: -1 }).limit(3).lean() : [],
        Notification.countDocuments({ ownerId: req.user._id, readAt: null }),
        Notification.find({ ownerId: req.user._id }).sort({ createdAt: -1 }).limit(3).lean(),
        req.vault.owner.settings?.notifications?.healthAdvisories === false
          ? []
          : Communication.find({ type: 'advisory', status: 'Published', expiresAt: { $gte: today } }).sort({ createdAt: -1 }).limit(3).lean(),
        Communication.find({ type: 'offer', status: 'Published', expiresAt: { $gte: today } }).sort({ createdAt: -1 }).limit(3).lean(),
        active
          ? Vital.aggregate([
              { $match: { ownerId, memberId: active.memberId } },
              { $sort: { measuredAt: -1 } },
              { $group: { _id: '$type', value: { $first: '$value' }, value2: { $first: '$value2' }, unit: { $first: '$unit' }, measuredAt: { $first: '$measuredAt' } } },
            ])
          : [],
      ]);

    // Today's doses for the home "Regular Medicines" card.
    const doses = [];
    for (const m of meds.filter((x) => x.startDate <= today && (!x.endDate || x.endDate >= today))) {
      for (const time of medicineTimes(m)) {
        const log = takenLogs.find((l) => String(l.medicineId) === String(m._id) && l.scheduledTime === time);
        doses.push({ medicineId: String(m._id), name: m.name, dose: m.dose, memberId: m.memberId, time, status: log?.status || 'pending' });
      }
    }
    doses.sort((a, b) => a.time.localeCompare(b.time));
    const takenSet = new Set(takenLogs.filter((l) => l.status === 'taken').map((l) => String(l.medicineId)));

    const upcoming = [
      ...appts.map((a) => ({ type: 'appointment', id: String(a._id), title: a.title, subtitle: a.provider, date: a.date, time: a.time, memberId: a.memberId })),
      ...vaccs.map((v) => ({ type: 'vaccination', id: String(v._id), title: `${v.vaccineName} (dose ${v.doseNumber})`, subtitle: v.dueDate < today ? 'Overdue' : 'Due', date: v.dueDate, time: '', memberId: v.memberId })),
      ...policies
        .filter((p) => (p.renewalDate || p.expiryDate) && (p.renewalDate || p.expiryDate) >= today && (p.renewalDate || p.expiryDate) <= addDays(today, 30))
        .map((p) => ({ type: 'insurance_renewal', id: String(p._id), title: `${p.name} renewal`, subtitle: p.provider, date: p.renewalDate || p.expiryDate, time: '', memberId: '' })),
      ...meds
        .filter((m) => m.stock?.quantity != null && m.stock.quantity <= (m.stock.refillThreshold ?? 5))
        .map((m) => ({ type: 'refill', id: String(m._id), title: `Refill ${m.name}`, subtitle: `${m.stock.quantity} left`, date: today, time: '', memberId: m.memberId })),
    ].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));

    const primaryPolicy = policies.find((p) => !p.expiryDate || p.expiryDate >= today) || policies[0];

    res.json({
      today,
      user: serializeUser(req.vault.owner),
      vault: { ownerId: String(ownerId), isOwner: req.vault.isOwner, permission: req.vault.permission },
      selectedMemberId: memberId,
      members: members.map(serializeMember),
      activeMember: active ? serializeMember(active) : null,
      counts: { records: recordCount, pendingReview, activeMedicines: meds.length, upcomingAppointments: appts.length, policies: policies.length },
      homeRecords: records.map((r) => serializeRecord(r)),
      recentlyViewed: viewed.map((r) => serializeRecord(r)),
      homeMedicines: meds.map((m) => serializeMedicine(m, { tz, takenToday: takenSet.has(String(m._id)) })),
      todayDoses: doses,
      appointments: appts.map(serializeAppointment),
      upcoming,
      insurance: primaryPolicy ? serializePolicy(primaryPolicy, today) : null,
      emergency: active ? serializeEmergency(emergency, active) : null,
      vitals: vitals.map((v) => ({ type: v._id, value: v.value, value2: v.value2, unit: v.unit, measuredAt: v.measuredAt })),
      recentlyShared: shares.map((s) => serializeShare(s)),
      alerts: {
        unreadNotifications: unread,
        latest: latestNotifs.map(serializeNotification),
        advisories: advisories.map((a) => ({ id: String(a._id), title: a.title, body: a.body, audience: a.audience, expiresAt: a.expiresAt })),
      },
      offers: offers.map((o) => ({ id: String(o._id), title: o.title, body: o.body, partnerName: o.partnerName, promoCode: o.promoCode, expiresAt: o.expiresAt, label: 'Offer' })),
      quickActions: QUICK_ACTIONS,
    });
  })
);

export default router;
