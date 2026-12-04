// Super Admin manages the console's team: who can sign in and with which role.
import express from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { AdminUser, ADMIN_ROLES } from '../models/AdminUser.js';
import { recordAudit } from '../utils/audit.js';
import { publicAdmin } from './auth.js';

const router = express.Router();

// A one-time password the new admin must change at first sign-in.
const tempPassword = () => `Mv-${crypto.randomBytes(6).toString('base64url')}9a`;

router.get('/', async (req, res) => {
  try {
    const admins = await AdminUser.find().sort({ createdAt: 1 }).lean();
    res.json({ admins: admins.map(publicAdmin), roles: ADMIN_ROLES });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const { name, email, role = 'SUPPORT' } = req.body || {};
    if (!name || !email || !/^\S+@\S+\.\S+$/.test(String(email))) return res.status(400).json({ error: 'Name and a valid email are required.' });
    if (!ADMIN_ROLES.includes(role)) return res.status(400).json({ error: 'Unknown role.' });
    const password = tempPassword();
    const admin = await AdminUser.create({
      name: String(name).trim().slice(0, 80),
      email: String(email).trim().toLowerCase(),
      role,
      passwordHash: await AdminUser.hashPassword(password),
      mustChangePassword: true,
    });
    await recordAudit(req, { action: 'ADMIN_CREATED', targetEntity: `${admin.email} (${role})` });
    res.status(201).json({ admin: publicAdmin(admin), temporaryPassword: password });
  } catch (err) {
    res.status(err.code === 11000 ? 409 : 500).json({ error: err.code === 11000 ? 'An admin with this email already exists.' : err.message });
  }
});

async function loadOther(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ error: 'Admin not found.' });
    return null;
  }
  const admin = await AdminUser.findById(req.params.id);
  if (!admin) {
    res.status(404).json({ error: 'Admin not found.' });
    return null;
  }
  if (String(admin._id) === String(req.admin._id)) {
    res.status(409).json({ error: 'You cannot change your own role or access here.' });
    return null;
  }
  return admin;
}

async function superAdminsLeft(excludingId) {
  return AdminUser.countDocuments({ role: 'SUPER_ADMIN', isActive: true, _id: { $ne: excludingId } });
}

router.patch('/:id', async (req, res) => {
  try {
    const admin = await loadOther(req, res);
    if (!admin) return;
    const { role, isActive, name } = req.body || {};
    if (role !== undefined && !ADMIN_ROLES.includes(role)) return res.status(400).json({ error: 'Unknown role.' });
    const losingSuper = admin.role === 'SUPER_ADMIN' && ((role && role !== 'SUPER_ADMIN') || isActive === false);
    if (losingSuper && (await superAdminsLeft(admin._id)) === 0) return res.status(409).json({ error: 'Keep at least one active Super Admin.' });
    if (role) admin.role = role;
    if (typeof isActive === 'boolean') admin.isActive = isActive;
    if (name) admin.name = String(name).trim().slice(0, 80);
    admin.tokenVersion = (admin.tokenVersion || 0) + 1;
    await admin.save();
    await recordAudit(req, { action: 'ADMIN_UPDATED', targetEntity: `${admin.email} -> ${admin.role}${admin.isActive ? '' : ' (off)'}` });
    res.json({ admin: publicAdmin(admin) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** New temporary password; also turns off their two-factor so they can set it up again. */
router.post('/:id/reset', async (req, res) => {
  try {
    const admin = await loadOther(req, res);
    if (!admin) return;
    const password = tempPassword();
    admin.passwordHash = await AdminUser.hashPassword(password);
    admin.mustChangePassword = true;
    admin.totpEnabled = false;
    admin.totpSecret = '';
    admin.failedLogins = 0;
    admin.lockedUntil = null;
    admin.tokenVersion = (admin.tokenVersion || 0) + 1;
    await admin.save();
    await recordAudit(req, { action: 'ADMIN_ACCESS_RESET', targetEntity: admin.email });
    res.json({ admin: publicAdmin(admin), temporaryPassword: password });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
