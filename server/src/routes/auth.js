import express from 'express';
import { AdminUser } from '../models/AdminUser.js';
import { requireAdmin, signSuperAdminToken } from '../middleware/auth.js';
import { recordAudit } from '../utils/audit.js';
import { generateSecret, matchTotpStep, otpauthUri } from '../lib/totp.js';

const router = express.Router();
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

export function passwordProblem(pw) {
  const p = String(pw || '');
  if (p.length < 10) return 'Use at least 10 characters.';
  if (!/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/\d/.test(p)) return 'Use upper- and lower-case letters and a number.';
  return null;
}

export const publicAdmin = (a) => ({
  id: a._id,
  name: a.name,
  email: a.email,
  role: a.role,
  isActive: a.isActive,
  totpEnabled: !!a.totpEnabled,
  mustChangePassword: !!a.mustChangePassword,
  lastLoginAt: a.lastLoginAt,
  createdAt: a.createdAt,
});

async function checkTotp(admin, code) {
  const step = matchTotpStep(admin.totpSecret, code);
  if (step === null || step <= (admin.totpLastUsedStep || 0)) return false;
  admin.totpLastUsedStep = step;
  return true;
}

router.post('/login', async (req, res) => {
  try {
    const { email, password, totpCode } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });

    const admin = await AdminUser.findOne({ email: String(email).toLowerCase().trim() }).select('+totpSecret +totpLastUsedStep');
    if (admin?.lockedUntil && admin.lockedUntil > new Date()) {
      const mins = Math.ceil((admin.lockedUntil - Date.now()) / 60000);
      return res.status(429).json({ error: `Too many failed sign-ins. Try again in ${mins} minute(s).` });
    }
    const fail = async (status, error, extra = {}) => {
      if (admin) {
        admin.failedLogins = (admin.failedLogins || 0) + 1;
        if (admin.failedLogins >= MAX_FAILURES) {
          admin.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60000);
          admin.failedLogins = 0;
        }
        await admin.save();
        req.admin = admin;
        await recordAudit(req, { action: 'ADMIN_LOGIN_FAILED', targetEntity: admin.email, result: 'DENIED', details: error });
      }
      return res.status(status).json({ error, ...extra });
    };

    if (!admin || !(await admin.comparePassword(String(password)))) return fail(401, 'Invalid credentials.');
    if (!admin.isActive) return res.status(403).json({ error: 'This admin account is turned off.' });

    if (admin.totpEnabled) {
      if (!totpCode) return res.status(401).json({ error: 'Enter the 6-digit code from your authenticator app.', totpRequired: true });
      if (!(await checkTotp(admin, totpCode))) return fail(401, 'That authenticator code is not valid.', { totpRequired: true });
    }

    admin.failedLogins = 0;
    admin.lockedUntil = null;
    admin.lastLoginAt = new Date();
    await admin.save();

    const token = signSuperAdminToken(admin);
    req.admin = admin;
    await recordAudit(req, { action: 'ADMIN_LOGIN', targetEntity: admin.email, result: 'AUTHORIZED' });
    res.json({ token, admin: publicAdmin(admin) });
  } catch (err) {
    res.status(500).json({ error: 'Login failed: ' + err.message });
  }
});

router.get('/me', requireAdmin, (req, res) => {
  res.json({ admin: publicAdmin(req.admin) });
});

/** Change your own password. Signs out your other sessions. */
router.post('/password', requireAdmin, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const admin = await AdminUser.findById(req.admin._id);
    if (!(await admin.comparePassword(String(currentPassword || '')))) return res.status(403).json({ error: 'Current password is incorrect.' });
    const problem = passwordProblem(newPassword);
    if (problem) return res.status(400).json({ error: problem });
    admin.passwordHash = await AdminUser.hashPassword(String(newPassword));
    admin.mustChangePassword = false;
    admin.tokenVersion = (admin.tokenVersion || 0) + 1;
    await admin.save();
    await recordAudit(req, { action: 'ADMIN_PASSWORD_CHANGED', targetEntity: admin.email });
    res.json({ token: signSuperAdminToken(admin), admin: publicAdmin(admin) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Step 1 of two-factor setup: a new secret to add to an authenticator app. */
router.post('/2fa/setup', requireAdmin, async (req, res) => {
  try {
    const admin = await AdminUser.findById(req.admin._id);
    if (admin.totpEnabled) return res.status(409).json({ error: 'Two-factor sign-in is already on.' });
    const secret = generateSecret();
    admin.totpPendingSecret = secret;
    await admin.save();
    res.json({ secret, otpauthUri: otpauthUri({ secret, account: admin.email }) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Step 2: confirm with a code from the app. */
router.post('/2fa/enable', requireAdmin, async (req, res) => {
  try {
    const admin = await AdminUser.findById(req.admin._id).select('+totpPendingSecret +totpSecret +totpLastUsedStep');
    if (!admin.totpPendingSecret) return res.status(400).json({ error: 'Start the setup first.' });
    const step = matchTotpStep(admin.totpPendingSecret, req.body?.code);
    if (step === null) return res.status(400).json({ error: 'That code does not match. Check the time on your phone and try again.' });
    admin.totpSecret = admin.totpPendingSecret;
    admin.totpPendingSecret = '';
    admin.totpEnabled = true;
    admin.totpLastUsedStep = step;
    admin.tokenVersion = (admin.tokenVersion || 0) + 1;
    await admin.save();
    await recordAudit(req, { action: 'ADMIN_2FA_ENABLED', targetEntity: admin.email });
    res.json({ token: signSuperAdminToken(admin), admin: publicAdmin(admin) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/2fa/disable', requireAdmin, async (req, res) => {
  try {
    const admin = await AdminUser.findById(req.admin._id).select('+totpSecret +totpLastUsedStep');
    if (!admin.totpEnabled) return res.status(409).json({ error: 'Two-factor sign-in is not on.' });
    if (!(await admin.comparePassword(String(req.body?.password || '')))) return res.status(403).json({ error: 'Password is incorrect.' });
    if (!(await checkTotp(admin, req.body?.code))) return res.status(403).json({ error: 'That authenticator code is not valid.' });
    admin.totpEnabled = false;
    admin.totpSecret = '';
    await admin.save();
    await recordAudit(req, { action: 'ADMIN_2FA_DISABLED', targetEntity: admin.email });
    res.json({ admin: publicAdmin(admin) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
