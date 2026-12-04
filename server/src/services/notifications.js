import { Notification } from '../models/Notification.js';
import { User } from '../models/User.js';
import { pushToUser } from './push.js';

/**
 * Stores an in-app notification and (optionally) pushes it.
 * Push text: when the user hides sensitive details (default), only pushTitle/pushBody are sent,
 * which must not contain medicine names, record titles or results.
 */
export async function notify(ownerId, n) {
  const doc = await Notification.create({
    ownerId,
    memberId: n.memberId || '',
    type: n.type,
    priority: n.priority || 'normal',
    title: n.title,
    body: n.body || '',
    pushTitle: n.pushTitle || 'MediVault',
    pushBody: n.pushBody || 'You have a new update in MediVault.',
    data: n.data || {},
    reminderId: n.reminderId || null,
  });
  if (n.push === false) return doc;

  const user = await User.findById(ownerId).select('settings status').lean();
  if (!user || user.status === 'suspended') return doc;
  const hide = user.settings?.hideSensitiveInNotifications !== false;
  const result = await pushToUser(ownerId, {
    title: hide ? doc.pushTitle : doc.title,
    body: hide ? doc.pushBody : doc.body,
    data: { notificationId: String(doc._id), type: doc.type, ...(doc.data || {}) },
  }).catch((err) => `error:${err.message}`);
  doc.pushedAt = new Date();
  doc.pushResult = String(result).slice(0, 120);
  await doc.save();
  return doc;
}
