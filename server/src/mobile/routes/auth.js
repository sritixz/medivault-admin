// M01 Authentication: email or mobile OTP sign-up/login, token refresh, logout.
import express from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { config } from '../../config/env.js';
import { OtpCode } from '../../models/OtpCode.js';
import { User } from '../../models/User.js';
import { AppSession } from '../../models/AppSession.js';
import { ah, parse, HttpError, sha256, randomToken } from '../../lib/http.js';
import { deliverOtp } from '../../services/messaging.js';
import { logActivity } from '../../services/activity.js';
import { requireUser } from '../middleware.js';
import { serializeUser, serializeMember } from '../serializers.js';
import {
  assertContact,
  createUserFromContact,
  issueSession,
  otpHash,
  revokeSessions,
  syncSessionSummary,
  tokensFor,
} from '../sessions.js';

const router = express.Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.isTest ? 1000 : 40,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});
router.use(authLimiter);

const contactSchema = z.object({
  email: z.string().max(254).optional(),
  phone: z.string().max(20).optional(),
});

const deviceSchema = z
  .object({
    name: z.string().max(80).optional(),
    platform: z.enum(['android', 'ios', 'web', 'other']).optional(),
    appVersion: z.string().max(20).optional(),
    deviceId: z.string().max(100).optional(),
  })
  .optional();

/** POST /auth/otp/request — sends a 6-digit code by email or SMS. */
router.post(
  '/otp/request',
  ah(async (req, res) => {
    const body = parse(contactSchema, req.body);
    const { channel, target } = assertContact(body);
    const now = Date.now();

    const recent = await OtpCode.find({ target }).sort({ createdAt: -1 }).limit(config.otp.maxPerHour).lean();
    if (recent[0] && now - new Date(recent[0].createdAt).getTime() < config.otp.resendCooldownSec * 1000) {
      const wait = Math.ceil((config.otp.resendCooldownSec * 1000 - (now - new Date(recent[0].createdAt).getTime())) / 1000);
      throw new HttpError(429, `Please wait ${wait}s before requesting another code.`, { retryAfterSec: wait });
    }
    if (recent.length >= config.otp.maxPerHour && now - new Date(recent[recent.length - 1].createdAt).getTime() < 3600000) {
      throw new HttpError(429, 'Too many codes requested. Try again in an hour.');
    }

    const code = String(crypto.randomInt(0, 10 ** config.otp.length)).padStart(config.otp.length, '0');
    await OtpCode.updateMany({ target, consumedAt: null }, { consumedAt: new Date() }); // older codes stop working
    await OtpCode.create({
      channel,
      target,
      codeHash: otpHash(code, target),
      expiresAt: new Date(now + config.otp.ttlSec * 1000),
    });
    await deliverOtp({ channel, target, code });

    const exists = await User.exists(channel === 'email' ? { email: target } : { phoneE164: target });
    res.json({
      sent: true,
      channel,
      destination: channel === 'email' ? target.replace(/^(.).*(@.*)$/, '$1***$2') : `${target.slice(0, 3)}******${target.slice(-2)}`,
      expiresInSec: config.otp.ttlSec,
      resendAfterSec: config.otp.resendCooldownSec,
      isNewUser: !exists,
      ...(config.otp.devEcho ? { devCode: code } : {}),
    });
  })
);

/** POST /auth/otp/verify — checks the code, creates the account on first login, returns tokens. */
router.post(
  '/otp/verify',
  ah(async (req, res) => {
    const body = parse(
      contactSchema.extend({
        code: z.string().regex(/^\d{4,8}$/, 'Enter the code you received.'),
        name: z.string().trim().max(80).optional(),
        device: deviceSchema,
        pushToken: z.string().max(4096).optional(),
      }),
      req.body
    );
    const contact = assertContact(body);
    const { target } = contact;

    const demoOk = config.otp.demoCode && body.code === config.otp.demoCode;
    if (!demoOk) {
      const otp = await OtpCode.findOne({ target, consumedAt: null, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 });
      if (!otp) throw new HttpError(400, 'Code expired or not requested. Request a new code.', { code: 'OTP_EXPIRED' });
      otp.attempts += 1;
      const expected = Buffer.from(otp.codeHash);
      const given = Buffer.from(otpHash(body.code, target));
      const ok = expected.length === given.length && crypto.timingSafeEqual(expected, given);
      if (!ok) {
        if (otp.attempts >= config.otp.maxAttempts) otp.consumedAt = new Date();
        await otp.save();
        const left = Math.max(config.otp.maxAttempts - otp.attempts, 0);
        throw new HttpError(400, left ? `Incorrect code. ${left} attempt(s) left.` : 'Too many incorrect attempts. Request a new code.', {
          code: 'OTP_INVALID',
          attemptsLeft: left,
        });
      }
      otp.consumedAt = new Date();
      await otp.save();
    }

    let user = await User.findOne(contact.channel === 'email' ? { email: target } : { phoneE164: target });
    const isNewUser = !user;
    if (!user) {
      user = await createUserFromContact({ email: contact.email, phoneE164: contact.phoneE164, name: body.name });
    } else {
      if (user.status === 'suspended') throw new HttpError(403, 'This account is suspended. Contact support.', { code: 'ACCOUNT_SUSPENDED' });
      if (contact.channel === 'email' && !user.emailVerified) user.emailVerified = true;
      if (contact.channel === 'sms' && !user.phoneVerified) user.phoneVerified = true;
    }
    user.lastLoginAt = new Date();
    await user.save();

    const tokens = await issueSession(user, req, { device: body.device, pushToken: body.pushToken });
    await logActivity(req, {
      ownerId: user._id,
      action: isNewUser ? 'ACCOUNT_CREATED' : 'LOGIN',
      entityType: 'session',
      entityId: tokens.sessionId,
      summary: `${isNewUser ? 'Account created' : 'Signed in'} on ${body.device?.name || 'a device'}`,
      actor: { type: 'user', userId: user._id, label: user.name },
    });

    res.status(isNewUser ? 201 : 200).json({
      ...tokens,
      isNewUser,
      needsProfile: !user.profileCompleted,
      user: serializeUser(user),
      members: user.familyMembers.filter((m) => !m.archived).map(serializeMember),
    });
  })
);

/** POST /auth/refresh — rotates the refresh token and returns a new access token. */
router.post(
  '/refresh',
  ah(async (req, res) => {
    const { refreshToken } = parse(z.object({ refreshToken: z.string().min(20) }), req.body);
    const session = await AppSession.findOne({ refreshTokenHash: sha256(refreshToken) });
    if (!session || session.revokedAt || session.expiresAt <= new Date()) {
      throw new HttpError(401, 'Session ended. Please sign in again.', { code: 'REFRESH_INVALID' });
    }
    const user = await User.findById(session.userId);
    if (!user || user.status === 'suspended') throw new HttpError(401, 'Account unavailable.', { code: 'REFRESH_INVALID' });

    const next = randomToken(48);
    session.refreshTokenHash = sha256(next);
    session.lastActiveAt = new Date();
    session.expiresAt = new Date(Date.now() + config.jwt.refreshTtlDays * 86400000);
    await session.save();
    res.json(tokensFor(user, session, next));
  })
);

/** POST /auth/logout — signs this device out. */
router.post(
  '/logout',
  requireUser,
  ah(async (req, res) => {
    await revokeSessions({ _id: req.session._id }, 'logout');
    await logActivity(req, { ownerId: req.user._id, action: 'LOGOUT', entityType: 'session', entityId: req.session.sessionId, summary: 'Signed out' });
    res.json({ ok: true });
  })
);

/** PUT /auth/push-token — registers/clears the FCM token of this device. */
router.put(
  '/push-token',
  requireUser,
  ah(async (req, res) => {
    const { pushToken } = parse(z.object({ pushToken: z.string().max(4096) }), req.body);
    req.session.pushToken = pushToken;
    await req.session.save();
    await syncSessionSummary(req.user._id);
    res.json({ ok: true });
  })
);

export default router;
