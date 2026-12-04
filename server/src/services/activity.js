import { ActivityLog } from '../models/ActivityLog.js';

/** Writes a user-facing activity entry. Never throws: logging must not break the request. */
export async function logActivity(req, { ownerId, action, entityType = '', entityId = '', summary = '', actor }) {
  try {
    const a = actor || {
      type: req?.vault && !req.vault.isOwner ? 'caregiver' : 'user',
      userId: req?.user?._id || null,
      label: req?.user?.name || '',
    };
    await ActivityLog.create({
      ownerId: ownerId || req?.vault?.ownerId,
      actor: a,
      action,
      entityType,
      entityId: entityId ? String(entityId) : '',
      summary: String(summary).slice(0, 300),
      ip: req?.ip || '',
      userAgent: String(req?.headers?.['user-agent'] || '').slice(0, 200),
    });
  } catch (err) {
    console.error('Activity log write failed:', err.message);
  }
}
