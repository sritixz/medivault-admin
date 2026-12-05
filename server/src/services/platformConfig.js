import mongoose from 'mongoose';
import { PlatformConfig } from '../models/PlatformConfig.js';
import { RECORD_CATEGORIES } from '../models/MedicalRecord.js';
import { NEARBY_CATEGORIES } from './places.js';

// Notification types the server sends, with friendly names for the console.
export const NOTIFICATION_TYPES = {
  medicine: 'Medicine dose reminders',
  refill: 'Medicine refill alerts',
  appointment: 'Appointment reminders',
  vaccination: 'Vaccination due dates',
  insurance_renewal: 'Insurance renewals',
  record: 'Record read / ready',
  share: 'Share link updates',
  share_link: 'Someone opened a share link',
  emergency_link: 'Emergency QR opened',
  order: 'Medicine order updates',
  advisory: 'Health alerts',
  offer: 'Partner offers',
  system: 'Account & support messages',
};

// Types that always go out (security / account / support): they cannot be switched off.
export const LOCKED_TYPES = new Set(['system', 'emergency_link']);

const TTL_MS = 30 * 1000;
let cache = null;
let cachedAt = 0;

export function invalidatePlatformConfig() {
  cache = null;
}

/** The stored config merged with defaults, cached briefly. */
export async function getPlatformConfig() {
  if (cache && Date.now() - cachedAt < TTL_MS) return cache;
  // Without a database (start-up, unit tests) the defaults apply and nothing is cached.
  const connected = mongoose.connection.readyState === 1;
  const doc = (connected && (await PlatformConfig.findOne({ key: 'platform' }).lean())) || {};
  const byType = new Map((doc.notificationTemplates || []).map((t) => [t.type, t]));
  const byCat = new Map((doc.recordCategories || []).map((c) => [c.name, c]));
  cache = {
    notificationTemplates: Object.entries(NOTIFICATION_TYPES).map(([type, label]) => ({
      type,
      label,
      locked: LOCKED_TYPES.has(type),
      enabled: true,
      pushEnabled: true,
      pushTitle: '',
      pushBody: '',
      ...(byType.get(type) || {}),
      ...(LOCKED_TYPES.has(type) ? { enabled: true } : {}),
    })),
    recordCategories: RECORD_CATEGORIES.map((name, i) => ({ name, enabled: true, order: i, description: '', ...(byCat.get(name) || {}) })).sort(
      (a, b) => a.order - b.order
    ),
    nearby: {
      defaultRadiusKm: 5,
      enabledCategories: [],
      showCurated: true,
      curatedLimit: 10,
      ...(doc.nearby || {}),
    },
    updatedAt: doc.updatedAt || null,
    updatedBy: doc.updatedBy || '',
  };
  cachedAt = connected ? Date.now() : 0;
  return cache;
}

/** Record categories the app should offer, in the admin's order. */
export async function visibleRecordCategories() {
  const c = await getPlatformConfig();
  return c.recordCategories.filter((x) => x.enabled).map((x) => x.name);
}

/** Nearby categories the app should offer. */
export async function visibleNearbyCategories() {
  const c = await getPlatformConfig();
  const on = c.nearby.enabledCategories || [];
  return Object.entries(NEARBY_CATEGORIES)
    .filter(([id]) => !on.length || on.includes(id))
    .map(([id, cat]) => ({ id, label: cat.label, tone: cat.tone }));
}

/** Template for a notification type (null when the type has no stored settings). */
export async function templateFor(type) {
  const c = await getPlatformConfig();
  return c.notificationTemplates.find((t) => t.type === type) || null;
}
