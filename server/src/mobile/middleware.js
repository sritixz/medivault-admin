import jwt from 'jsonwebtoken';
import multer from 'multer';
import { config } from '../config/env.js';
import { User } from '../models/User.js';
import { AppSession } from '../models/AppSession.js';
import { CaregiverGrant } from '../models/CaregiverGrant.js';
import { HttpError, forbidden, notFound } from '../lib/http.js';

export function signAccessToken(user, session) {
  return jwt.sign({ sub: String(user._id), sid: session.sessionId, typ: 'app' }, config.jwt.appSecret, {
    expiresIn: config.jwt.accessTtl,
  });
}

/** Authenticates an app user from "Authorization: Bearer <access token>". */
export async function requireUser(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new HttpError(401, 'Sign in required.');
    let claims;
    try {
      claims = jwt.verify(token, config.jwt.appSecret);
    } catch (err) {
      throw new HttpError(401, err.name === 'TokenExpiredError' ? 'Session expired. Refresh your token.' : 'Invalid token.', {
        code: err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID',
      });
    }
    if (claims.typ !== 'app') throw new HttpError(401, 'Invalid token.');

    const [user, session] = await Promise.all([
      User.findById(claims.sub),
      AppSession.findOne({ sessionId: claims.sid }),
    ]);
    if (!user) throw new HttpError(401, 'Account not found.');
    if (!session || session.revokedAt || String(session.userId) !== String(user._id)) {
      throw new HttpError(401, 'This session was signed out.', { code: 'SESSION_REVOKED' });
    }
    if (user.status === 'suspended') throw new HttpError(403, 'This account is suspended. Contact support.', { code: 'ACCOUNT_SUSPENDED' });

    if (Date.now() - new Date(session.lastActiveAt).getTime() > 5 * 60000) {
      session.lastActiveAt = new Date();
      session.save().catch(() => {});
    }
    req.user = user;
    req.session = session;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Resolves whose vault this request acts on. Without "X-Vault-Owner" it is the user's own vault.
 * With it, an active caregiver grant from that owner is required, optionally limited to some members.
 */
export async function resolveVault(req, res, next) {
  try {
    const requested = req.headers['x-vault-owner'];
    if (!requested || requested === String(req.user._id)) {
      req.vault = { ownerId: req.user._id, owner: req.user, isOwner: true, permission: 'owner', memberIds: null };
      return next();
    }
    if (!/^[a-f\d]{24}$/i.test(requested)) throw new HttpError(400, 'Invalid X-Vault-Owner header.');
    const grant = await CaregiverGrant.findOne({ ownerId: requested, granteeId: req.user._id, status: 'active' }).lean();
    if (!grant) throw forbidden('You do not have caregiver access to this family vault.');
    const owner = await User.findById(requested);
    if (!owner || owner.status !== 'active') throw forbidden('This family vault is not available.');
    req.vault = {
      ownerId: owner._id,
      owner,
      isOwner: false,
      permission: grant.permission,
      memberIds: grant.memberIds?.length ? grant.memberIds : null,
      grantId: grant._id,
    };
    next();
  } catch (err) {
    next(err);
  }
}

/** Write access: the owner, or a caregiver with "manage". */
export function assertWrite(req) {
  if (req.vault.permission === 'view') throw forbidden('Your caregiver access is view-only.');
}

/** Account-level actions (sharing, emergency links, caregivers, export, deletion) are owner-only. */
export function assertOwner(req) {
  if (!req.vault.isOwner) throw forbidden('Only the account owner can do this.');
}

export function canSeeMember(req, memberId) {
  return !req.vault.memberIds || req.vault.memberIds.includes(memberId);
}

/** Visible, non-archived family members of the current vault. */
export function visibleMembers(req, { includeArchived = false } = {}) {
  return (req.vault.owner.familyMembers || []).filter(
    (m) => (includeArchived || !m.archived) && canSeeMember(req, m.memberId)
  );
}

/** Returns the member or throws 404/403. memberId "all" is not a member. */
export function getMember(req, memberId) {
  const m = (req.vault.owner.familyMembers || []).find((x) => x.memberId === memberId && !x.archived);
  if (!m) throw notFound('Family member');
  if (!canSeeMember(req, memberId)) throw forbidden('You do not have access to this family member.');
  return m;
}

/**
 * Mongo filter for documents of the current vault.
 * ownerField: "ownerId" for most models, "userId" for MedicalRecord.
 * memberId: optional filter from the query ("all" or empty = every visible member).
 */
export function vaultFilter(req, { ownerField = 'ownerId', memberId } = {}) {
  const f = { [ownerField]: req.vault.ownerId };
  if (memberId && memberId !== 'all') {
    getMember(req, memberId);
    f.memberId = memberId;
  } else if (req.vault.memberIds) {
    f.memberId = { $in: req.vault.memberIds };
  }
  return f;
}

// ---- uploads ----------------------------------------------------------------------

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.storage.maxFileMb * 1024 * 1024, files: config.storage.maxPages },
});

/** Converts multer errors into friendly 4xx responses. */
export function uploadErrors(err, req, res, next) {
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `Each file must be ${config.storage.maxFileMb} MB or smaller.`
        : err.code === 'LIMIT_FILE_COUNT'
          ? `At most ${config.storage.maxPages} pages per upload.`
          : err.message;
    return next(new HttpError(status, message));
  }
  next(err);
}
