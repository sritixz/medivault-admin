import { AuditLog } from '../models/AuditLog.js';

export async function recordAudit(req, { action, targetEntity, result = 'AUTHORIZED', details = '' }) {
  try {
    const ROLE_LABEL = { SUPER_ADMIN: 'Super Admin', SUPPORT: 'Support', VIEWER: 'Viewer' };
    const operator = req.admin ? `${req.admin.email} (${ROLE_LABEL[req.admin.role] || req.admin.role})` : 'system';
    const ipAddress = req.ip || req.headers['x-forwarded-for'] || '127.0.0.1';
    await AuditLog.create({
      operator,
      role: req.admin?.role || 'SYSTEM',
      action,
      targetEntity,
      ipAddress,
      result,
      details,
    });
  } catch (err) {
    console.error('Audit log write failed:', err.message);
  }
}
