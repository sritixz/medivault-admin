// M06 Family health profiles.
import express from 'express';
import { z } from 'zod';
import { RELATIONS, BLOOD_GROUPS, MEMBER_COLORS } from '../../models/User.js';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { Medicine } from '../../models/Medicine.js';
import { Appointment } from '../../models/Appointment.js';
import { Vaccination } from '../../models/Vaccination.js';
import { StoredFile } from '../../models/StoredFile.js';
import { ah, parse, badRequest, notFound, initialsOf, zDate, zStringList } from '../../lib/http.js';
import { saveUpload, sendFile, deleteFile } from '../../services/storage.js';
import { logActivity } from '../../services/activity.js';
import { localDateStr } from '../../lib/time.js';
import { assertWrite, getMember, visibleMembers, upload, uploadErrors } from '../middleware.js';
import { serializeMember } from '../serializers.js';
import { makeMemberId, nextMemberColor } from '../sessions.js';
import { removeRemindersFor } from '../../services/reminders.js';

const router = express.Router();
const MAX_MEMBERS = 20;

export const memberSchema = z.object({
  name: z.string().trim().min(1).max(80),
  relation: z.enum(RELATIONS),
  age: z.coerce.number().int().min(0).max(130).optional(),
  dob: zDate.or(z.literal('')).optional(),
  gender: z.enum(['male', 'female', 'other', '']).optional(),
  bloodGroup: z.enum(BLOOD_GROUPS).optional(),
  color: z.enum(MEMBER_COLORS).optional(),
  allergies: zStringList.optional(),
  conditions: zStringList.optional(),
  notes: z.string().max(1000).optional(),
});

router.get(
  '/',
  ah(async (req, res) => {
    const members = visibleMembers(req);
    const counts = await MedicalRecord.aggregate([
      { $match: { userId: req.vault.ownerId, isArchived: false } },
      { $group: { _id: '$memberId', n: { $sum: 1 } } },
    ]);
    const byId = Object.fromEntries(counts.map((c) => [c._id, c.n]));
    res.json({ members: members.map((m) => ({ ...serializeMember(m), recordCount: byId[m.memberId] || 0 })) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    assertWrite(req);
    const body = parse(memberSchema, req.body);
    if (body.relation === 'Self') throw badRequest('Your own profile already exists; choose another relationship.');
    const owner = req.vault.owner;
    const active = owner.familyMembers.filter((m) => !m.archived);
    if (active.length >= MAX_MEMBERS) throw badRequest(`A family can have up to ${MAX_MEMBERS} profiles.`);
    const member = {
      memberId: makeMemberId(body.name, owner.familyMembers),
      name: body.name,
      shortName: body.name.split(' ')[0],
      relation: body.relation,
      age: body.age ?? null,
      dob: body.dob || '',
      gender: body.gender || '',
      bloodGroup: body.bloodGroup || 'Unknown',
      initials: initialsOf(body.name),
      color: body.color || nextMemberColor(active),
      allergies: body.allergies || [],
      conditions: body.conditions || [],
      notes: body.notes || '',
    };
    owner.familyMembers.push(member);
    await owner.save();
    await logActivity(req, { action: 'MEMBER_ADDED', entityType: 'member', entityId: member.memberId, summary: `Added ${member.name} (${member.relation})` });
    res.status(201).json({ member: serializeMember(owner.familyMembers.find((m) => m.memberId === member.memberId)) });
  })
);

router.get(
  '/:memberId',
  ah(async (req, res) => {
    const m = getMember(req, req.params.memberId);
    const ownerId = req.vault.ownerId;
    const today = localDateStr(new Date(), req.vault.owner.settings?.timezone);
    const [records, activeMedicines, upcomingAppointments, dueVaccinations] = await Promise.all([
      MedicalRecord.countDocuments({ userId: ownerId, memberId: m.memberId, isArchived: false }),
      Medicine.countDocuments({ ownerId, memberId: m.memberId, status: 'active' }),
      Appointment.countDocuments({ ownerId, memberId: m.memberId, status: 'scheduled', startAt: { $gte: new Date() } }),
      Vaccination.countDocuments({ ownerId, memberId: m.memberId, dateGiven: '', dueDate: { $ne: '' } }),
    ]);
    res.json({
      member: { ...serializeMember(m), recordCount: records },
      summary: { records, activeMedicines, upcomingAppointments, dueVaccinations, today },
    });
  })
);

router.patch(
  '/:memberId',
  ah(async (req, res) => {
    assertWrite(req);
    const m = getMember(req, req.params.memberId);
    const body = parse(memberSchema.partial(), req.body);
    if (body.relation === 'Self' && !m.isSelf) throw badRequest('Only your own profile can have the "Self" relationship.');
    if (m.isSelf && body.relation && body.relation !== 'Self') throw badRequest('Your own profile must stay "Self".');
    for (const k of ['name', 'relation', 'age', 'dob', 'gender', 'bloodGroup', 'color', 'allergies', 'conditions', 'notes']) {
      if (body[k] !== undefined) m[k] = body[k];
    }
    if (body.name) {
      m.shortName = body.name.split(' ')[0];
      m.initials = initialsOf(body.name);
      await MedicalRecord.updateMany({ userId: req.vault.ownerId, memberId: m.memberId }, { memberName: body.name });
    }
    const owner = req.vault.owner;
    if (m.isSelf && body.name) {
      owner.name = body.name;
      owner.initials = initialsOf(body.name);
    }
    owner.markModified('familyMembers');
    await owner.save();
    res.json({ member: serializeMember(m) });
  })
);

/** DELETE /family/:memberId?confirm=true — archives the profile; its records stay in the vault. */
router.delete(
  '/:memberId',
  ah(async (req, res) => {
    assertWrite(req);
    const m = getMember(req, req.params.memberId);
    if (m.isSelf) throw badRequest('You cannot remove your own profile.');
    if (req.query.confirm !== 'true') throw badRequest('Add ?confirm=true to remove this profile.');
    m.archived = true;
    req.vault.owner.markModified('familyMembers');
    await req.vault.owner.save();
    const meds = await Medicine.find({ ownerId: req.vault.ownerId, memberId: m.memberId, status: 'active' }).select('_id');
    for (const med of meds) await removeRemindersFor('Medicine', med._id);
    await Medicine.updateMany({ ownerId: req.vault.ownerId, memberId: m.memberId, status: 'active' }, { status: 'stopped', stoppedReason: 'Profile removed' });
    await logActivity(req, { action: 'MEMBER_REMOVED', entityType: 'member', entityId: m.memberId, summary: `Removed ${m.name}` });
    res.json({ ok: true, archived: true });
  })
);

router.put(
  '/:memberId/photo',
  upload.single('photo'),
  uploadErrors,
  ah(async (req, res) => {
    assertWrite(req);
    const m = getMember(req, req.params.memberId);
    if (!req.file) throw badRequest('Attach an image in the "photo" field.');
    const stored = await saveUpload(req.file, { ownerId: req.vault.ownerId, purpose: 'member_photo', allowed: ['image/jpeg', 'image/png'] });
    const old = m.photoFileId;
    m.photoFileId = stored._id;
    req.vault.owner.markModified('familyMembers');
    await req.vault.owner.save();
    if (old) await deleteFile(old);
    res.json({ member: serializeMember(m) });
  })
);

router.get(
  '/:memberId/photo',
  ah(async (req, res) => {
    const m = getMember(req, req.params.memberId);
    const f = m.photoFileId && (await StoredFile.findOne({ _id: m.photoFileId, ownerId: req.vault.ownerId }));
    if (!f) throw notFound('Photo');
    await sendFile(res, f);
  })
);

export default router;
