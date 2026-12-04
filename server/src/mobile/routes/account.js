// M01 account & profile, M21 privacy controls (sessions, activity, export, deletion), settings.
import express from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { config } from '../../config/env.js';
import { User, BLOOD_GROUPS } from '../../models/User.js';
import { AppSession } from '../../models/AppSession.js';
import { OtpCode } from '../../models/OtpCode.js';
import { ActivityLog } from '../../models/ActivityLog.js';
import { CaregiverGrant } from '../../models/CaregiverGrant.js';
import { MedicalRecord } from '../../models/MedicalRecord.js';
import { Medicine, DoseLog } from '../../models/Medicine.js';
import { Appointment } from '../../models/Appointment.js';
import { Vaccination } from '../../models/Vaccination.js';
import { InsurancePolicy, InsuranceClaim } from '../../models/Insurance.js';
import { EmergencyProfile } from '../../models/EmergencyProfile.js';
import { Share } from '../../models/Share.js';
import { Reminder } from '../../models/Reminder.js';
import { Vital } from '../../models/Vital.js';
import { StoredFile } from '../../models/StoredFile.js';
import { ah, parse, HttpError, badRequest, conflict, notFound, initialsOf, zDate, zTime, pageParams } from '../../lib/http.js';
import { saveUpload, sendFile, deleteFile } from '../../services/storage.js';
import { deliverOtp } from '../../services/messaging.js';
import { logActivity } from '../../services/activity.js';
import { recordAudit } from '../../utils/audit.js';
import { upload, uploadErrors } from '../middleware.js';
import { serializeUser, serializeMember } from '../serializers.js';
import { assertContact, otpHash, revokeSessions } from '../sessions.js';

const router = express.Router();

/** GET /me — profile, family members and caregiver vaults the user can switch into. */
router.get(
  '/',
  ah(async (req, res) => {
    const grants = await CaregiverGrant.find({ granteeId: req.user._id, status: 'active' }).populate('ownerId', 'name userCode').lean();
    res.json({
      user: serializeUser(req.user),
      members: req.user.familyMembers.filter((m) => !m.archived).map(serializeMember),
      settings: req.user.settings,
      sharedVaults: grants
        .filter((g) => g.ownerId)
        .map((g) => ({ ownerId: String(g.ownerId._id), ownerName: g.ownerId.name, permission: g.permission, memberIds: g.memberIds })),
    });
  })
);

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  dob: zDate.or(z.literal('')).optional(),
  gender: z.enum(['male', 'female', 'other', '']).optional(),
  bloodGroup: z.enum(BLOOD_GROUPS).optional(),
});

/** PATCH /me — basic profile. The "Self" family member is kept in step. */
router.patch(
  '/',
  ah(async (req, res) => {
    const body = parse(profileSchema, req.body);
    const u = req.user;
    Object.assign(u, body);
    if (body.name) {
      u.initials = initialsOf(body.name);
      u.profileCompleted = true;
    }
    const self = u.familyMembers.find((m) => m.isSelf);
    if (self) {
      if (body.name) {
        self.name = body.name;
        self.shortName = body.name.split(' ')[0];
        self.initials = initialsOf(body.name);
      }
      if (body.dob !== undefined) self.dob = body.dob;
      if (body.gender !== undefined) self.gender = body.gender;
      if (body.bloodGroup) self.bloodGroup = body.bloodGroup;
    }
    await u.save();
    res.json({ user: serializeUser(u), members: u.familyMembers.filter((m) => !m.archived).map(serializeMember) });
  })
);

/** POST /me/contact — start changing/adding email or mobile: sends a code to the new contact. */
router.post(
  '/contact',
  ah(async (req, res) => {
    const contact = assertContact(parse(z.object({ email: z.string().optional(), phone: z.string().optional() }), req.body));
    const taken = await User.exists(contact.channel === 'email' ? { email: contact.target } : { phoneE164: contact.target });
    if (taken) throw conflict('This contact is already used by another account.');
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    await OtpCode.create({
      channel: contact.channel,
      target: contact.target,
      purpose: 'verify_contact',
      codeHash: otpHash(code, contact.target),
      expiresAt: new Date(Date.now() + config.otp.ttlSec * 1000),
    });
    await deliverOtp({ channel: contact.channel, target: contact.target, code });
    res.json({ sent: true, channel: contact.channel, ...(config.otp.devEcho ? { devCode: code } : {}) });
  })
);

/** POST /me/contact/confirm — confirm the code and save the new email/mobile. */
router.post(
  '/contact/confirm',
  ah(async (req, res) => {
    const body = parse(z.object({ email: z.string().optional(), phone: z.string().optional(), code: z.string().regex(/^\d{6}$/) }), req.body);
    const contact = assertContact(body);
    const otp = await OtpCode.findOne({ target: contact.target, purpose: 'verify_contact', consumedAt: null, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 });
    if (!otp) throw badRequest('Code expired or not requested.');
    otp.attempts += 1;
    if (otp.codeHash !== otpHash(body.code, contact.target)) {
      if (otp.attempts >= config.otp.maxAttempts) otp.consumedAt = new Date();
      await otp.save();
      throw badRequest('Incorrect code.');
    }
    otp.consumedAt = new Date();
    await otp.save();
    if (contact.channel === 'email') {
      req.user.email = contact.target;
      req.user.emailVerified = true;
    } else {
      req.user.phoneE164 = contact.target;
      req.user.phone = contact.target;
      req.user.phoneVerified = true;
    }
    try {
      await req.user.save();
    } catch (err) {
      if (err.code === 11000) throw conflict('This contact is already used by another account.');
      throw err;
    }
    await logActivity(req, { ownerId: req.user._id, action: 'CONTACT_CHANGED', summary: `${contact.channel === 'email' ? 'Email' : 'Mobile'} updated` });
    res.json({ user: serializeUser(req.user) });
  })
);

// ---- profile photo ----------------------------------------------------------------

router.put(
  '/photo',
  upload.single('photo'),
  uploadErrors,
  ah(async (req, res) => {
    if (!req.file) throw badRequest('Attach an image in the "photo" field.');
    const stored = await saveUpload(req.file, { ownerId: req.user._id, purpose: 'profile_photo', allowed: ['image/jpeg', 'image/png'] });
    const old = req.user.photoFileId;
    req.user.photoFileId = stored._id;
    await req.user.save();
    if (old) await deleteFile(old);
    res.json({ user: serializeUser(req.user) });
  })
);

router.get(
  '/photo',
  ah(async (req, res) => {
    if (!req.user.photoFileId) throw notFound('Photo');
    const f = await StoredFile.findById(req.user.photoFileId);
    if (!f) throw notFound('Photo');
    await sendFile(res, f);
  })
);

router.delete(
  '/photo',
  ah(async (req, res) => {
    if (req.user.photoFileId) await deleteFile(req.user.photoFileId);
    req.user.photoFileId = null;
    await req.user.save();
    res.json({ user: serializeUser(req.user) });
  })
);

// ---- emergency contacts (account level) --------------------------------------------

router.put(
  '/emergency-contacts',
  ah(async (req, res) => {
    const { contacts } = parse(
      z.object({
        contacts: z
          .array(z.object({ name: z.string().trim().min(1).max(80), relation: z.string().max(40).optional().default(''), phone: z.string().trim().min(5).max(20) }))
          .max(10),
      }),
      req.body
    );
    req.user.emergencyContacts = contacts;
    await req.user.save();
    res.json({ user: serializeUser(req.user) });
  })
);

// ---- settings & notification preferences --------------------------------------------

export const settingsSchema = z.object({
  timezone: z
    .string()
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'Unknown time zone')
    .optional(),
  language: z.string().max(10).optional(),
  remindersEnabled: z.boolean().optional(),
  hideSensitiveInNotifications: z.boolean().optional(),
  notifications: z
    .object({
      medicineReminders: z.boolean(),
      refillReminders: z.boolean(),
      appointmentReminders: z.boolean(),
      vaccinationAlerts: z.boolean(),
      insuranceRenewals: z.boolean(),
      shareExpiryNotices: z.boolean(),
      healthAdvisories: z.boolean(),
      promotions: z.boolean(),
    })
    .partial()
    .optional(),
  quietHours: z.object({ enabled: z.boolean(), start: zTime, end: zTime }).partial().optional(),
});

router.get('/settings', (req, res) => res.json({ settings: req.user.settings }));

router.patch(
  '/settings',
  ah(async (req, res) => {
    const body = parse(settingsSchema, req.body);
    const s = req.user.settings;
    for (const k of ['timezone', 'language', 'remindersEnabled', 'hideSensitiveInNotifications']) if (body[k] !== undefined) s[k] = body[k];
    if (body.notifications) Object.assign(s.notifications, body.notifications);
    if (body.quietHours) Object.assign(s.quietHours, body.quietHours);
    req.user.markModified('settings');
    await req.user.save();
    res.json({ settings: req.user.settings });
  })
);

// ---- sessions / devices --------------------------------------------------------------

router.get(
  '/sessions',
  ah(async (req, res) => {
    const sessions = await AppSession.find({ userId: req.user._id, revokedAt: null, expiresAt: { $gt: new Date() } })
      .sort({ lastActiveAt: -1 })
      .lean();
    res.json({
      sessions: sessions.map((s) => ({
        sessionId: s.sessionId,
        device: s.device,
        ip: s.ip,
        lastActiveAt: s.lastActiveAt,
        createdAt: s.createdAt,
        current: s.sessionId === req.session.sessionId,
        pushEnabled: !!s.pushToken,
      })),
    });
  })
);

router.delete(
  '/sessions/:sessionId',
  ah(async (req, res) => {
    const n = await revokeSessions({ userId: req.user._id, sessionId: req.params.sessionId }, 'user_revoked');
    if (!n) throw notFound('Session');
    await logActivity(req, { ownerId: req.user._id, action: 'SESSION_REVOKED', entityType: 'session', entityId: req.params.sessionId, summary: 'Signed out a device' });
    res.json({ ok: true });
  })
);

router.post(
  '/sessions/revoke-others',
  ah(async (req, res) => {
    const n = await revokeSessions({ userId: req.user._id, sessionId: { $ne: req.session.sessionId } }, 'user_revoked_all');
    await logActivity(req, { ownerId: req.user._id, action: 'SESSIONS_REVOKED', summary: `Signed out ${n} other device(s)` });
    res.json({ revoked: n });
  })
);

// ---- activity log ------------------------------------------------------------------

router.get(
  '/activity',
  ah(async (req, res) => {
    const { limit, skip } = pageParams(req.query);
    const filter = { ownerId: req.user._id };
    if (req.query.action) filter.action = String(req.query.action);
    if (req.query.type === 'sharing') filter.action = { $regex: /^(SHARE|EMERGENCY)/ };
    if (req.query.type === 'access') filter['actor.type'] = { $in: ['share_link', 'emergency_link', 'caregiver'] };
    const [items, total] = await Promise.all([
      ActivityLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      ActivityLog.countDocuments(filter),
    ]);
    res.json({
      total,
      items: items.map((a) => ({
        id: String(a._id),
        action: a.action,
        summary: a.summary,
        entityType: a.entityType,
        entityId: a.entityId,
        actor: { type: a.actor?.type, label: a.actor?.label },
        createdAt: a.createdAt,
      })),
    });
  })
);

// ---- data export (DPDP) ---------------------------------------------------------------

router.get(
  '/export',
  ah(async (req, res) => {
    const ownerId = req.user._id;
    const [records, medicines, doseLogs, appointments, vaccinations, policies, claims, emergencies, shares, reminders, vitals, files] =
      await Promise.all([
        MedicalRecord.find({ userId: ownerId }).select('-ocr.text').lean(),
        Medicine.find({ ownerId }).lean(),
        DoseLog.find({ ownerId }).lean(),
        Appointment.find({ ownerId }).lean(),
        Vaccination.find({ ownerId }).lean(),
        InsurancePolicy.find({ ownerId }).lean(),
        InsuranceClaim.find({ ownerId }).lean(),
        EmergencyProfile.find({ ownerId }).select('-publicAccess.token').lean(),
        Share.find({ ownerId }).select('-tokenHash -pinHash').lean(),
        Reminder.find({ ownerId }).lean(),
        Vital.find({ ownerId }).lean(),
        StoredFile.find({ ownerId }).select('originalName mimeType sizeBytes purpose recordId createdAt').lean(),
      ]);
    const u = req.user.toObject();
    delete u.sessions;
    const payload = {
      exportedAt: new Date().toISOString(),
      format: 'medivault-export-v1',
      note: 'Documents are listed in "files"; download each from the app (Record > Download). OCR text is excluded to keep the file small.',
      account: u,
      records,
      medicines,
      doseLogs,
      appointments,
      vaccinations,
      insurancePolicies: policies,
      insuranceClaims: claims,
      emergencyProfiles: emergencies,
      shares,
      reminders,
      vitals,
      files,
    };
    await logActivity(req, { ownerId, action: 'DATA_EXPORTED', summary: 'Downloaded a copy of account data' });
    res.setHeader('Content-Disposition', `attachment; filename="medivault-export-${new Date().toISOString().slice(0, 10)}.json"`);
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  })
);

// ---- account deletion -------------------------------------------------------------------

router.post(
  '/deletion-request',
  ah(async (req, res) => {
    const body = parse(z.object({ confirm: z.literal('DELETE'), reason: z.string().max(500).optional().default('') }), req.body);
    req.user.status = 'pending_deletion';
    req.user.deletionRequestedAt = new Date();
    req.user.deletionReason = body.reason;
    await req.user.save();
    req.admin = null;
    await recordAudit(req, {
      action: 'USER_DELETION_REQUESTED',
      targetEntity: `${req.user.userCode} (${req.user.email || req.user.phoneE164})`,
      details: body.reason,
    });
    await logActivity(req, { ownerId: req.user._id, action: 'DELETION_REQUESTED', summary: 'Requested account deletion' });
    res.json({ status: req.user.status, deletionRequestedAt: req.user.deletionRequestedAt, message: 'Deletion requested. You can cancel it while it is pending.' });
  })
);

router.delete(
  '/deletion-request',
  ah(async (req, res) => {
    if (req.user.status !== 'pending_deletion') throw new HttpError(400, 'There is no pending deletion request.');
    req.user.status = 'active';
    req.user.deletionRequestedAt = null;
    req.user.deletionReason = '';
    await req.user.save();
    await logActivity(req, { ownerId: req.user._id, action: 'DELETION_CANCELLED', summary: 'Cancelled account deletion' });
    res.json({ status: req.user.status });
  })
);

// ---- early-access waitlist (Health Fund, Emergency Health Loan) ----------------------------

const WAITLIST_FEATURES = ['health_fund', 'emergency_health_loan', 'online_consultation', 'medicine_delivery'];

router.post(
  '/waitlist',
  ah(async (req, res) => {
    const { feature } = parse(z.object({ feature: z.enum(WAITLIST_FEATURES) }), req.body);
    if (!req.user.waitlist.some((w) => w.feature === feature)) {
      req.user.waitlist.push({ feature });
      await req.user.save();
    }
    res.json({ joined: true, feature, waitlist: req.user.waitlist.map((w) => w.feature) });
  })
);

export default router;
