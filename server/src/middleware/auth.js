import jwt from 'jsonwebtoken';
import { AdminUser } from '../models/AdminUser.js';

const JWT_SECRET = process.env.JWT_SECRET || 'medivault_super_admin_dev_secret_change_in_prod';

export function signSuperAdminToken(admin) {
  return jwt.sign(
    {
      sub: admin._id.toString(),
      email: admin.email,
      name: admin.name,
      role: admin.role,
      tv: admin.tokenVersion || 0,
    },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '12h' }
  );
}

/** Any active admin. The role always comes from the database, not from the token. */
export async function requireAdmin(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    const decoded = jwt.verify(token, JWT_SECRET);
    const admin = await AdminUser.findById(decoded.sub).select('-passwordHash');
    if (!admin || !admin.isActive || (decoded.tv || 0) !== (admin.tokenVersion || 0)) {
      return res.status(401).json({ error: 'Your admin session has ended. Please sign in again.' });
    }
    req.admin = admin;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session token.' });
  }
}

/**
 * Route permissions by role. `read` roles may use GET; `write` roles may use every method.
 * SUPER_ADMIN is always allowed. Use after requireAdmin.
 */
export function permit({ read = [], write = [] } = {}) {
  return (req, res, next) => {
    const role = req.admin?.role;
    if (role === 'SUPER_ADMIN' || write.includes(role)) return next();
    if ((req.method === 'GET' || req.method === 'HEAD') && read.includes(role)) return next();
    return res.status(403).json({ error: 'Your admin role does not allow this action.' });
  };
}

export const superAdminOnly = permit();

/** Kept for existing imports: an active SUPER_ADMIN. */
export function requireSuperAdmin(req, res, next) {
  requireAdmin(req, res, () => superAdminOnly(req, res, next));
}
