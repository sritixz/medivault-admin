// Response shapes for the Flutter app. Field names match lib/core/models/*.dart
// (FamilyMember, MedicalRecord, MedicineItem, AppointmentItem, InsurancePolicy, EmergencyProfile);
// extra fields are additive. All ids are strings.
import { config } from '../config/env.js';
import { ageFromDob, localDateStr } from '../lib/time.js';
import { medicineTimes } from '../services/reminders.js';

const api = (p) => `${config.publicBaseUrl}/api/app${p}`;
const iso = (d) => (d ? new Date(d).toISOString() : null);
const inr = (n) => (n == null ? '' : new Intl.NumberFormat('en-IN').format(n));

export function serializeUser(u) {
  return {
    id: String(u._id),
    userCode: u.userCode,
    name: u.name,
    email: u.email || '',
    phone: u.phoneE164 || u.phone || '',
    emailVerified: !!u.emailVerified,
    phoneVerified: !!u.phoneVerified,
    initials: u.initials,
    dob: u.dob || '',
    gender: u.gender || '',
    bloodGroup: u.bloodGroup || 'Unknown',
    photoUrl: u.photoFileId ? api('/me/photo') : '',
    emergencyContacts: (u.emergencyContacts || []).map((c) => ({ id: String(c._id), name: c.name, relation: c.relation, phone: c.phone })),
    profileCompleted: !!u.profileCompleted,
    plan: u.plan,
    isMemberPlanActive: u.plan === 'family_premium' && u.subscription?.status === 'active',
    subscribedMembers: u.subscription?.memberIds || [],
    remindersEnabled: u.settings?.remindersEnabled !== false,
    storage: { usedMb: Math.round((u.storageUsedMb || 0) * 10) / 10, quotaMb: u.storageQuotaMb },
    status: u.status,
    deletionRequestedAt: iso(u.deletionRequestedAt),
    createdAt: iso(u.createdAt),
  };
}

function memberAge(m) {
  if (m.dob) return ageFromDob(m.dob);
  return Number.isInteger(m.age) ? m.age : null;
}

export function serializeMember(m) {
  return {
    id: m.memberId,
    name: m.name,
    shortName: m.shortName || m.name.split(' ')[0],
    relation: m.relation,
    // FamilyMember.age is a non-nullable int in the app: 0 when unknown.
    age: memberAge(m) ?? 0,
    initials: m.initials,
    color: m.color,
    bloodGroup: m.bloodGroup || 'Unknown',
    dob: m.dob || '',
    gender: m.gender || '',
    allergies: m.allergies || [],
    conditions: m.conditions || [],
    notes: m.notes || '',
    isSelf: !!m.isSelf,
    recordCount: m.recordCount || 0,
    emergencyQrActive: !!m.emergencyQrActive,
    photoUrl: m.photoFileId ? api(`/family/${encodeURIComponent(m.memberId)}/photo`) : '',
  };
}

function fileUrl(recordId, fileId) {
  return api(`/records/${recordId}/files/${fileId}`);
}

export function serializeRecord(r, { detail = false } = {}) {
  const id = String(r._id);
  const pages = (r.pages || []).slice().sort((a, b) => a.order - b.order);
  const out = {
    id,
    recordCode: r.recordCode,
    title: r.title,
    category: r.category,
    subCategory: r.subCategory || '',
    memberId: r.memberId,
    memberName: r.memberName,
    provider: r.provider || r.doctor || r.facility || '',
    doctor: r.doctor || '',
    facility: r.facility || '',
    lab: r.lab || '',
    date: r.recordDate,
    // The app's MedicalRecord.type is 'PDF' | 'Image' (default 'PDF'); records without a file use the
    // default, and hasFile / fileType tell them apart.
    type: r.fileType === 'JPG' || r.fileType === 'PNG' ? 'Image' : 'PDF',
    fileType: r.fileType,
    hasFile: pages.length > 0,
    notes: r.notes || '',
    bookmarked: !!r.bookmarked,
    archived: !!r.isArchived,
    important: !!r.important,
    tags: r.tags || [],
    source: r.uploadSource,
    reviewStatus: r.reviewStatus,
    passwordProtected: !!r.passwordProtected,
    pageCount: pages.length,
    thumbnailUrl: pages[0] ? fileUrl(id, pages[0].fileId) : '',
    ocr: {
      status: r.ocr?.status || 'not_requested',
      confidence: r.ocr?.confidence || 0,
      engine: r.ocr?.engine || '',
      error: r.ocr?.error || '',
      processedAt: iso(r.ocr?.processedAt),
      userCorrected: !!r.ocr?.userCorrected,
      extracted: r.ocr?.extracted || {},
    },
    currentVersion: r.currentVersion || 1,
    lastViewedAt: iso(r.lastViewedAt),
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
  if (detail) {
    out.pages = pages.map((p) => ({ fileId: String(p.fileId), order: p.order, url: fileUrl(id, p.fileId) }));
    out.ocr.text = r.ocr?.text || '';
    out.labResults = r.labResults || [];
    out.linkedMedicineIds = (r.linkedMedicineIds || []).map(String);
    out.versions = [
      { versionNo: r.currentVersion || 1, current: true, pageCount: pages.length, createdAt: iso(r.updatedAt), note: 'Current' },
      ...(r.versions || [])
        .slice()
        .sort((a, b) => b.versionNo - a.versionNo)
        .map((v) => ({
          versionNo: v.versionNo,
          current: false,
          pageCount: v.pages.length,
          note: v.note,
          createdAt: iso(v.createdAt),
          pages: v.pages.map((p) => ({ fileId: String(p.fileId), order: p.order, url: fileUrl(id, p.fileId) })),
        })),
    ];
    out.viewCount = r.viewCount || 0;
  }
  return out;
}

export function serializeMedicine(m, { tz, takenToday } = {}) {
  const times = medicineTimes(m);
  return {
    id: String(m._id),
    name: m.name,
    dose: m.dose || '',
    time: times[0] || '',
    memberId: m.memberId,
    stopped: m.status === 'stopped',
    completed: m.status === 'completed',
    status: m.status,
    times,
    strength: m.strength,
    form: m.form,
    dosageAmount: m.dosageAmount,
    frequency: m.frequency,
    intervalHours: m.intervalHours,
    daysOfWeek: m.daysOfWeek,
    foodTiming: m.foodTiming,
    startDate: m.startDate,
    endDate: m.endDate || '',
    remindersEnabled: m.remindersEnabled,
    stock: {
      quantity: m.stock?.quantity ?? null,
      refillThreshold: m.stock?.refillThreshold ?? 5,
      needsRefill: m.stock?.quantity != null && m.stock.quantity <= (m.stock.refillThreshold ?? 5),
    },
    prescriptionRecordId: m.prescriptionRecordId ? String(m.prescriptionRecordId) : null,
    prescribedBy: m.prescribedBy || '',
    notes: m.notes || '',
    stoppedReason: m.stoppedReason || '',
    ...(takenToday !== undefined ? { takenToday } : {}),
    today: tz ? localDateStr(new Date(), tz) : undefined,
    createdAt: iso(m.createdAt),
  };
}

export function serializeAppointment(a) {
  return {
    id: String(a._id),
    title: a.title,
    provider: a.provider || a.doctor || a.facility || '',
    date: a.date,
    time: a.time,
    memberId: a.memberId,
    doctor: a.doctor || '',
    facility: a.facility || '',
    specialty: a.specialty || '',
    location: a.location || {},
    startAt: iso(a.startAt),
    durationMin: a.durationMin,
    notes: a.notes || '',
    status: a.status,
    statusHistory: a.statusHistory || [],
    attachedRecordIds: (a.attachedRecordIds || []).map(String),
    reminderOffsetsMin: a.reminderOffsetsMin || [],
    rescheduledFromId: a.rescheduledFromId ? String(a.rescheduledFromId) : null,
    booking: a.booking || { source: 'manual', externalId: '' },
  };
}

export function policyStatus(p, today) {
  if (!p.expiryDate) return 'active';
  if (p.expiryDate < today) return 'expired';
  const soon = new Date(`${today}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + 30);
  return p.expiryDate <= soon.toISOString().slice(0, 10) ? 'expiring_soon' : 'active';
}

export function serializePolicy(p, today) {
  return {
    id: String(p._id),
    name: p.name,
    provider: p.provider,
    policyNumber: p.policyNumber,
    coverAmount: inr(p.sumInsured),
    expiryDate: p.expiryDate || '',
    status: policyStatus(p, today),
    sumInsured: p.sumInsured,
    premiumInr: p.premiumInr,
    policyType: p.policyType,
    policyHolder: p.policyHolder || '',
    coveredMemberIds: p.coveredMemberIds || [],
    startDate: p.startDate || '',
    renewalDate: p.renewalDate || p.expiryDate || '',
    tpa: p.tpa || {},
    cashless: !!p.cashless,
    networkHospitalsUrl: p.networkHospitalsUrl || '',
    documents: (p.documentFileIds || []).map((fid) => ({ fileId: String(fid), url: api(`/insurance/${p._id}/documents/${fid}`) })),
    showInEmergency: !!p.showInEmergency,
    renewalRemindersEnabled: !!p.renewalRemindersEnabled,
    notes: p.notes || '',
  };
}

export function serializeClaim(c) {
  return {
    id: String(c._id),
    policyId: String(c.policyId),
    memberId: c.memberId,
    claimNumber: c.claimNumber,
    claimType: c.claimType,
    hospital: c.hospital,
    diagnosis: c.diagnosis,
    admissionDate: c.admissionDate,
    dischargeDate: c.dischargeDate,
    amountClaimed: c.amountClaimed,
    amountApproved: c.amountApproved,
    status: c.status,
    documents: (c.documentFileIds || []).map((fid) => ({
      fileId: String(fid),
      url: api(`/insurance/${c.policyId}/claims/${c._id}/documents/${fid}`),
    })),
    linkedRecordIds: (c.linkedRecordIds || []).map(String),
    notes: c.notes || '',
    createdAt: iso(c.createdAt),
  };
}

export function emergencyUrl(token) {
  return `${config.publicBaseUrl}/e/${token}`;
}

/** App shape (flat strings, same defaults as AppState.getEmergencyProfile) plus structured fields. */
export function serializeEmergency(e, member) {
  const contacts = e?.contacts || [];
  const enabled = !!e?.publicAccess?.enabled && !!e?.publicAccess?.token;
  return {
    memberId: member.memberId,
    memberName: member.name,
    bloodGroup: member.bloodGroup || 'Unknown',
    age: memberAge(member),
    allergy: e?.allergies?.length ? e.allergies.join(', ') : 'None known',
    conditions: e?.conditions?.length ? e.conditions.join(', ') : 'None reported',
    medicines: e?.criticalMedicines?.length ? e.criticalMedicines.join(', ') : 'None',
    emergencyContact: contacts[0]?.name || 'Not added',
    contactPhone: contacts[0]?.phone || 'Not added',
    allergies: e?.allergies || [],
    conditionList: e?.conditions || [],
    criticalMedicines: e?.criticalMedicines || [],
    contacts,
    doctorContacts: e?.doctorContacts || [],
    insurancePolicyIds: (e?.insurancePolicyIds || []).map(String),
    organDonor: e?.organDonor ?? null,
    notes: e?.notes || '',
    visibility: e?.visibility || {},
    publicAccess: {
      enabled,
      url: enabled ? emergencyUrl(e.publicAccess.token) : '',
      qrPayload: enabled ? emergencyUrl(e.publicAccess.token) : '',
      accessCount: e?.publicAccess?.accessCount || 0,
      lastAccessedAt: iso(e?.publicAccess?.lastAccessedAt),
    },
    updatedAt: iso(e?.updatedAt),
  };
}

export function serializeVaccination(v, today) {
  const status = v.dateGiven ? 'completed' : v.dueDate && v.dueDate < today ? 'overdue' : 'pending';
  return {
    id: String(v._id),
    memberId: v.memberId,
    vaccineName: v.vaccineName,
    doseNumber: v.doseNumber,
    totalDoses: v.totalDoses,
    dateGiven: v.dateGiven || '',
    dueDate: v.dueDate || '',
    status,
    provider: v.provider || '',
    batchNumber: v.batchNumber || '',
    category: v.category,
    recordId: v.recordId ? String(v.recordId) : null,
    reminderEnabled: v.reminderEnabled,
    notes: v.notes || '',
  };
}

export function serializeShare(s, now = new Date()) {
  const status = s.revokedAt ? 'revoked' : s.expiresAt <= now ? 'expired' : 'active';
  return {
    id: String(s._id),
    memberId: s.memberId,
    recordIds: (s.recordIds || []).map(String),
    recordCount: (s.recordIds || []).length,
    categories: s.categories || [],
    includeSummary: !!s.includeSummary,
    recipient: s.recipient,
    purpose: s.purpose || '',
    allowDownload: !!s.allowDownload,
    pinProtected: !!s.pinHash,
    linkHint: s.tokenHint ? `…${s.tokenHint}` : '',
    expiresAt: iso(s.expiresAt),
    revokedAt: iso(s.revokedAt),
    status,
    accessCount: s.accessCount || 0,
    lastAccessedAt: iso(s.lastAccessedAt),
    createdAt: iso(s.createdAt),
  };
}

export function serializeNotification(n) {
  return {
    id: String(n._id),
    type: n.type,
    priority: n.priority,
    title: n.title,
    body: n.body,
    memberId: n.memberId || '',
    data: n.data || {},
    read: !!n.readAt,
    readAt: iso(n.readAt),
    createdAt: iso(n.createdAt),
  };
}

export function serializeReminder(r) {
  return {
    id: String(r._id),
    type: r.type,
    source: r.source,
    memberId: r.memberId || '',
    title: r.title,
    body: r.body,
    priority: r.priority,
    schedule: r.schedule,
    status: r.status,
    nextFireAt: iso(r.nextFireAt),
    lastFiredAt: iso(r.lastFiredAt),
    refModel: r.refModel || '',
    refId: r.refId ? String(r.refId) : null,
  };
}
