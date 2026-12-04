import crypto from 'crypto';
import { config } from '../config/env.js';
import { AppSession } from '../models/AppSession.js';
import { User, MEMBER_COLORS } from '../models/User.js';
import { randomToken, sha256, shortCode, initialsOf, badRequest } from '../lib/http.js';
import { signAccessToken } from './middleware.js';

/** Normalises an Indian or international phone number to E.164, or returns null. */
export function normalizePhone(raw) {
  if (!raw) return null;
  const digits = String(raw).replace(/[^\d+]/g, '');
  let e164;
  if (digits.startsWith('+')) e164 = `+${digits.slice(1).replace(/\D/g, '')}`;
  else if (/^\d{10}$/.test(digits)) e164 = `+91${digits}`;
  else if (/^91\d{10}$/.test(digits)) e164 = `+${digits}`;
  else if (/^0\d{10}$/.test(digits)) e164 = `+91${digits.slice(1)}`;
  else return null;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

export function normalizeEmail(raw) {
  const e = String(raw || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export function otpHash(code, target) {
  return crypto.createHmac('sha256', config.jwt.appSecret).update(`${target}:${code}`).digest('hex');
}

/** Unique app member id derived from the first name ("vikram", "vikram-2", ...). */
export function makeMemberId(name, existing = []) {
  const base =
    String(name || 'member')
      .split(/\s+/)[0]
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 20) || 'member';
  const taken = new Set(existing.map((m) => m.memberId));
  if (!taken.has(base) && base !== 'all') return base;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
}

export function nextMemberColor(existing = []) {
  return MEMBER_COLORS[existing.length % MEMBER_COLORS.length];
}

export async function createUserFromContact({ email, phoneE164, name }) {
  const displayName = (name || '').trim();
  const finalName = displayName || 'MediVault User';
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const memberId = makeMemberId(finalName);
      return await User.create({
        userCode: shortCode('USR'),
        name: finalName,
        email: email || undefined,
        emailVerified: !!email,
        phone: phoneE164 || '',
        phoneE164: phoneE164 || undefined,
        phoneVerified: !!phoneE164,
        initials: initialsOf(finalName),
        profileCompleted: !!displayName,
        storageQuotaMb: config.plans.freeStorageMb,
        familyMembers: [
          {
            memberId,
            name: finalName,
            shortName: finalName.split(' ')[0],
            relation: 'Self',
            initials: initialsOf(finalName),
            color: 'mint',
            isSelf: true,
          },
        ],
      });
    } catch (err) {
      // Retry only on a userCode collision; a duplicate email/phone is a real conflict.
      if (err.code !== 11000 || !String(err.message).includes('userCode')) throw err;
    }
  }
  throw new Error('Could not allocate a user code.');
}

function humanAgo(date) {
  const mins = Math.round((Date.now() - new Date(date).getTime()) / 60000);
  if (mins < 2) return 'Just now';
  if (mins < 60) return `${mins} minutes ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} hour${h > 1 ? 's' : ''} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d > 1 ? 's' : ''} ago`;
}

/** Mirrors active sessions into user.sessions, which the admin console displays. */
export async function syncSessionSummary(userId) {
  const sessions = await AppSession.find({ userId, revokedAt: null, expiresAt: { $gt: new Date() } })
    .sort({ lastActiveAt: -1 })
    .limit(10)
    .lean();
  await User.updateOne(
    { _id: userId },
    {
      sessions: sessions.map((s, i) => ({
        sessionId: s.sessionId,
        device: `${s.device?.name || 'Unknown device'} (MediVault ${s.device?.platform || 'app'}${s.device?.appVersion ? ` ${s.device.appVersion}` : ''})`,
        location: s.ip || 'Unknown',
        lastActive: humanAgo(s.lastActiveAt),
        isCurrent: i === 0,
      })),
    }
  );
}

export async function issueSession(user, req, { device = {}, pushToken = '' } = {}) {
  const refreshToken = randomToken(48);
  const session = await AppSession.create({
    sessionId: shortCode('SES', 8),
    userId: user._id,
    refreshTokenHash: sha256(refreshToken),
    device: {
      name: String(device.name || 'Unknown device').slice(0, 80),
      platform: ['android', 'ios', 'web'].includes(device.platform) ? device.platform : 'other',
      appVersion: String(device.appVersion || '').slice(0, 20),
      deviceId: String(device.deviceId || '').slice(0, 100),
    },
    pushToken: String(pushToken || '').slice(0, 4096),
    ip: req.ip || '',
    userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
    expiresAt: new Date(Date.now() + config.jwt.refreshTtlDays * 86400000),
  });
  await syncSessionSummary(user._id);
  return tokensFor(user, session, refreshToken);
}

export function tokensFor(user, session, refreshToken) {
  return {
    accessToken: signAccessToken(user, session),
    refreshToken,
    tokenType: 'Bearer',
    expiresIn: config.jwt.accessTtl,
    sessionId: session.sessionId,
    refreshExpiresAt: session.expiresAt.toISOString(),
  };
}

export async function revokeSessions(filter, reason) {
  const sessions = await AppSession.find({ ...filter, revokedAt: null }).select('userId').lean();
  if (!sessions.length) return 0;
  await AppSession.updateMany({ _id: { $in: sessions.map((s) => s._id) } }, { revokedAt: new Date(), revokeReason: reason, pushToken: '' });
  for (const uid of new Set(sessions.map((s) => String(s.userId)))) await syncSessionSummary(uid);
  return sessions.length;
}

export function assertContact({ email, phone }) {
  const e = email ? normalizeEmail(email) : null;
  const p = phone ? normalizePhone(phone) : null;
  if (email && !e) throw badRequest('Enter a valid email address.');
  if (phone && !p) throw badRequest('Enter a valid mobile number.');
  if (!e && !p) throw badRequest('Email or mobile number is required.');
  return e ? { channel: 'email', target: e, email: e } : { channel: 'sms', target: p, phoneE164: p };
}
