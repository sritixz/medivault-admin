// M13 Emergency health profile and its QR / link access.
import express from 'express';
import { z } from 'zod';
import { EmergencyProfile } from '../../models/EmergencyProfile.js';
import { InsurancePolicy } from '../../models/Insurance.js';
import { ah, parse, badRequest, randomToken, zStringList, zObjectId } from '../../lib/http.js';
import { logActivity } from '../../services/activity.js';
import { assertOwner, assertWrite, getMember, visibleMembers } from '../middleware.js';
import { serializeEmergency } from '../serializers.js';

const router = express.Router();

// The app's placeholders mean "nothing entered".
const PLACEHOLDERS = new Set(['none', 'none known', 'none reported', 'not added', 'nil', 'na', 'n/a', '-']);
const cleanList = (arr) => arr.filter((s) => !PLACEHOLDERS.has(s.trim().toLowerCase()));
const cleanText = (s) => (PLACEHOLDERS.has(String(s || '').trim().toLowerCase()) ? '' : String(s || '').trim());

const contact = z.object({ name: z.string().trim().min(1).max(80), relation: z.string().max(40).optional().default(''), phone: z.string().trim().min(5).max(20) });

export const schema = z.object({
  // Flat fields exactly as the app's EmergencyProfile model sends them.
  allergy: z.string().max(500).optional(),
  conditions: z.string().max(500).optional(),
  medicines: z.string().max(500).optional(),
  emergencyContact: z.string().max(80).optional(),
  contactPhone: z.string().max(20).optional(),
  // Structured fields (take precedence when sent).
  allergies: zStringList.optional(),
  conditionList: zStringList.optional(),
  criticalMedicines: zStringList.optional(),
  contacts: z.array(contact).max(5).optional(),
  doctorContacts: z.array(contact).max(5).optional(),
  insurancePolicyIds: z.array(zObjectId).max(5).optional(),
  bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-', 'Unknown']).optional(),
  organDonor: z.boolean().nullable().optional(),
  notes: z.string().max(1000).optional(),
  visibility: z
    .object({
      age: z.boolean(),
      allergies: z.boolean(),
      conditions: z.boolean(),
      criticalMedicines: z.boolean(),
      contacts: z.boolean(),
      doctorContacts: z.boolean(),
      insurance: z.boolean(),
      notes: z.boolean(),
    })
    .partial()
    .optional(),
});

const split = (s) => cleanList(String(s).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean));

router.get(
  '/',
  ah(async (req, res) => {
    const members = visibleMembers(req);
    const profiles = await EmergencyProfile.find({ ownerId: req.vault.ownerId, memberId: { $in: members.map((m) => m.memberId) } }).lean();
    const byMember = Object.fromEntries(profiles.map((p) => [p.memberId, p]));
    // Keyed by memberId like AppState.emergencies.
    res.json({ emergencies: Object.fromEntries(members.map((m) => [m.memberId, serializeEmergency(byMember[m.memberId], m)])) });
  })
);

router.get(
  '/:memberId',
  ah(async (req, res) => {
    const m = getMember(req, req.params.memberId);
    const e = await EmergencyProfile.findOne({ ownerId: req.vault.ownerId, memberId: m.memberId }).lean();
    res.json({ emergency: serializeEmergency(e, m) });
  })
);

router.put(
  '/:memberId',
  ah(async (req, res) => {
    assertWrite(req);
    const m = getMember(req, req.params.memberId);
    const body = parse(schema, req.body);
    const e = (await EmergencyProfile.findOne({ ownerId: req.vault.ownerId, memberId: m.memberId })) || new EmergencyProfile({ ownerId: req.vault.ownerId, memberId: m.memberId });

    if (body.allergies) e.allergies = cleanList(body.allergies);
    else if (body.allergy !== undefined) e.allergies = split(body.allergy);
    if (body.conditionList) e.conditions = cleanList(body.conditionList);
    else if (body.conditions !== undefined) e.conditions = split(body.conditions);
    if (body.criticalMedicines) e.criticalMedicines = cleanList(body.criticalMedicines);
    else if (body.medicines !== undefined) e.criticalMedicines = split(body.medicines);

    if (body.contacts) e.contacts = body.contacts;
    else if (body.emergencyContact !== undefined || body.contactPhone !== undefined) {
      const name = cleanText(body.emergencyContact ?? e.contacts[0]?.name);
      const phone = cleanText(body.contactPhone ?? e.contacts[0]?.phone);
      if (name && !phone) throw badRequest('Add a phone number for the emergency contact.');
      const rest = e.contacts.slice(1);
      e.contacts = name ? [{ name, relation: e.contacts[0]?.relation || '', phone }, ...rest] : rest;
    }
    if (body.doctorContacts) e.doctorContacts = body.doctorContacts;
    if (body.insurancePolicyIds) {
      const n = await InsurancePolicy.countDocuments({ _id: { $in: body.insurancePolicyIds }, ownerId: req.vault.ownerId });
      if (n !== new Set(body.insurancePolicyIds).size) throw badRequest('Some policies were not found.');
      e.insurancePolicyIds = body.insurancePolicyIds;
    }
    if (body.organDonor !== undefined) e.organDonor = body.organDonor;
    if (body.notes !== undefined) e.notes = body.notes;
    if (body.visibility) Object.assign(e.visibility, body.visibility);
    await e.save();

    // Keep the family profile's allergy/condition lists and blood group in step.
    m.allergies = e.allergies;
    m.conditions = e.conditions;
    if (body.bloodGroup) m.bloodGroup = body.bloodGroup;
    req.vault.owner.markModified('familyMembers');
    await req.vault.owner.save();
    res.json({ emergency: serializeEmergency(e.toObject(), m) });
  })
);

/** POST /emergency/:memberId/link — turns on the QR/link (reuses the existing token). */
router.post(
  '/:memberId/link',
  ah(async (req, res) => {
    assertOwner(req);
    const m = getMember(req, req.params.memberId);
    const e = (await EmergencyProfile.findOne({ ownerId: req.vault.ownerId, memberId: m.memberId })) || new EmergencyProfile({ ownerId: req.vault.ownerId, memberId: m.memberId });
    if (!e.publicAccess.token || req.query.rotate === 'true') {
      e.publicAccess.token = randomToken(24);
      e.publicAccess.createdAt = new Date();
      e.publicAccess.accessCount = 0;
    }
    e.publicAccess.enabled = true;
    await e.save();
    m.emergencyQrActive = true;
    req.vault.owner.markModified('familyMembers');
    await req.vault.owner.save();
    await logActivity(req, { action: req.query.rotate === 'true' ? 'EMERGENCY_LINK_ROTATED' : 'EMERGENCY_LINK_ENABLED', entityType: 'emergency', entityId: m.memberId, summary: `Emergency QR on for ${m.name}` });
    res.json({ emergency: serializeEmergency(e.toObject(), m) });
  })
);

/** DELETE /emergency/:memberId/link — turns the QR/link off immediately. */
router.delete(
  '/:memberId/link',
  ah(async (req, res) => {
    assertOwner(req);
    const m = getMember(req, req.params.memberId);
    const e = await EmergencyProfile.findOne({ ownerId: req.vault.ownerId, memberId: m.memberId });
    if (e) {
      e.publicAccess.enabled = false;
      await e.save();
    }
    m.emergencyQrActive = false;
    req.vault.owner.markModified('familyMembers');
    await req.vault.owner.save();
    await logActivity(req, { action: 'EMERGENCY_LINK_DISABLED', entityType: 'emergency', entityId: m.memberId, summary: `Emergency QR off for ${m.name}` });
    res.json({ emergency: serializeEmergency(e?.toObject(), m) });
  })
);

export default router;
