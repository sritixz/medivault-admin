// M06/M21 Caregiver access: an owner lets another MediVault account view or manage chosen members.
import express from 'express';
import { z } from 'zod';
import { CaregiverGrant } from '../../models/CaregiverGrant.js';
import { User } from '../../models/User.js';
import { ah, parse, badRequest, conflict, notFound } from '../../lib/http.js';
import { notify } from '../../services/notifications.js';
import { logActivity } from '../../services/activity.js';
import { assertOwner, getMember } from '../middleware.js';
import { normalizeEmail, normalizePhone } from '../sessions.js';

const router = express.Router();

function serialize(g, { owner } = {}) {
  return {
    id: String(g._id),
    ownerId: String(g.ownerId?._id || g.ownerId),
    ownerName: owner?.name || g.ownerId?.name || '',
    invite: { name: g.invite?.name || '', email: g.invite?.email || '', phone: g.invite?.phoneE164 || '' },
    granteeId: g.granteeId ? String(g.granteeId._id || g.granteeId) : null,
    granteeName: g.granteeId?.name || '',
    memberIds: g.memberIds,
    allMembers: !g.memberIds?.length,
    permission: g.permission,
    status: g.status,
    acceptedAt: g.acceptedAt,
    createdAt: g.createdAt,
  };
}

const inviteSchema = z.object({
  name: z.string().trim().max(80).optional().default(''),
  email: z.string().optional(),
  phone: z.string().optional(),
  memberIds: z.array(z.string()).max(20).optional().default([]),
  permission: z.enum(['view', 'manage']).optional().default('view'),
});

/** Grants the owner has given. */
router.get(
  '/',
  ah(async (req, res) => {
    assertOwner(req);
    const grants = await CaregiverGrant.find({ ownerId: req.user._id, status: { $in: ['pending', 'active'] } }).populate('granteeId', 'name').sort({ createdAt: -1 }).lean();
    res.json({ caregivers: grants.map((g) => serialize(g)) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    assertOwner(req);
    const body = parse(inviteSchema, req.body);
    const email = body.email ? normalizeEmail(body.email) : '';
    const phone = body.phone ? normalizePhone(body.phone) : '';
    if (body.email && !email) throw badRequest('Enter a valid email address.');
    if (body.phone && !phone) throw badRequest('Enter a valid mobile number.');
    if (!email && !phone) throw badRequest('Invite by email or mobile number.');
    if ((email && email === req.user.email) || (phone && phone === req.user.phoneE164)) throw badRequest('You cannot invite yourself.');
    body.memberIds.forEach((id) => getMember(req, id));
    const dup = await CaregiverGrant.findOne({
      ownerId: req.user._id,
      status: { $in: ['pending', 'active'] },
      $or: [...(email ? [{ 'invite.email': email }] : []), ...(phone ? [{ 'invite.phoneE164': phone }] : [])],
    });
    if (dup) throw conflict('This person already has an invite or access. Edit it instead.');
    const grant = await CaregiverGrant.create({
      ownerId: req.user._id,
      invite: { name: body.name, email: email || '', phoneE164: phone || '' },
      memberIds: body.memberIds,
      permission: body.permission,
    });
    const grantee = await User.findOne(email ? { email } : { phoneE164: phone }).select('_id').lean();
    if (grantee) {
      await notify(grantee._id, {
        type: 'system',
        title: `${req.user.name} invited you as a caregiver`,
        body: `Accept to ${body.permission === 'manage' ? 'view and manage' : 'view'} their family health records in MediVault.`,
        pushTitle: 'Caregiver invitation',
        pushBody: 'You have a new caregiver invitation in MediVault.',
        data: { grantId: String(grant._id) },
      });
    }
    await logActivity(req, { action: 'CAREGIVER_INVITED', entityType: 'caregiver', entityId: grant._id, summary: `Invited ${body.name || email || phone} (${body.permission})` });
    res.status(201).json({ caregiver: serialize(grant.toObject()), inviteeHasAccount: !!grantee });
  })
);

router.patch(
  '/:id',
  ah(async (req, res) => {
    assertOwner(req);
    const body = parse(z.object({ memberIds: z.array(z.string()).max(20).optional(), permission: z.enum(['view', 'manage']).optional() }), req.body);
    const g = await CaregiverGrant.findOne({ _id: req.params.id, ownerId: req.user._id, status: { $in: ['pending', 'active'] } });
    if (!g) throw notFound('Caregiver access');
    if (body.memberIds) {
      body.memberIds.forEach((id) => getMember(req, id));
      g.memberIds = body.memberIds;
    }
    if (body.permission) g.permission = body.permission;
    await g.save();
    res.json({ caregiver: serialize(g.toObject()) });
  })
);

router.delete(
  '/:id',
  ah(async (req, res) => {
    assertOwner(req);
    const g = await CaregiverGrant.findOne({ _id: req.params.id, ownerId: req.user._id, status: { $in: ['pending', 'active'] } });
    if (!g) throw notFound('Caregiver access');
    g.status = 'revoked';
    g.revokedAt = new Date();
    await g.save();
    await logActivity(req, { action: 'CAREGIVER_REVOKED', entityType: 'caregiver', entityId: g._id, summary: `Removed caregiver access for ${g.invite.name || g.invite.email || g.invite.phoneE164}` });
    res.json({ ok: true });
  })
);

// ---- the invitee's side --------------------------------------------------------------------

function mine(req) {
  const or = [];
  if (req.user.email) or.push({ 'invite.email': req.user.email });
  if (req.user.phoneE164) or.push({ 'invite.phoneE164': req.user.phoneE164 });
  or.push({ granteeId: req.user._id });
  return { $or: or };
}

router.get(
  '/received',
  ah(async (req, res) => {
    const grants = await CaregiverGrant.find({ ...mine(req), status: { $in: ['pending', 'active'] } }).populate('ownerId', 'name').sort({ createdAt: -1 }).lean();
    res.json({ invitations: grants.map((g) => serialize(g)) });
  })
);

for (const action of ['accept', 'decline']) {
  router.post(
    `/received/:id/${action}`,
    ah(async (req, res) => {
      const g = await CaregiverGrant.findOne({ _id: req.params.id, ...mine(req), status: action === 'accept' ? 'pending' : { $in: ['pending', 'active'] } });
      if (!g) throw notFound('Invitation');
      if (String(g.ownerId) === String(req.user._id)) throw badRequest('You cannot accept your own invitation.');
      g.status = action === 'accept' ? 'active' : 'declined';
      g.granteeId = req.user._id;
      if (action === 'accept') g.acceptedAt = new Date();
      await g.save();
      await logActivity(req, {
        ownerId: g.ownerId,
        action: action === 'accept' ? 'CAREGIVER_ACCEPTED' : 'CAREGIVER_DECLINED',
        entityType: 'caregiver',
        entityId: g._id,
        summary: `${req.user.name} ${action === 'accept' ? 'accepted' : 'declined'} caregiver access`,
      });
      res.json({ caregiver: serialize(g.toObject()), useHeader: action === 'accept' ? { 'X-Vault-Owner': String(g.ownerId) } : undefined });
    })
  );
}

export default router;
