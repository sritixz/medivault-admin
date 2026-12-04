// Reminder engine (doc M20): derives reminder rows from medicines, appointments, vaccinations and
// insurance policies, and a scheduler that fires due reminders as notifications + push.
import { Reminder } from '../models/Reminder.js';
import { User } from '../models/User.js';
import { DoseLog } from '../models/Medicine.js';
import { Share } from '../models/Share.js';
import { notify } from './notifications.js';
import { config } from '../config/env.js';
import {
  DEFAULT_TZ,
  addDays,
  inQuietHours,
  localDateStr,
  localTimeStr,
  nextOccurrence,
  zonedToUtc,
} from '../lib/time.js';

const DEFAULT_TIMES = {
  once_daily: ['09:00'],
  twice_daily: ['09:00', '21:00'],
  thrice_daily: ['08:00', '14:00', '20:00'],
  four_times_daily: ['08:00', '12:00', '16:00', '20:00'],
  weekly: ['09:00'],
  custom: ['09:00'],
};

/** Effective local dose times ("HH:mm", sorted) for a medicine. */
export function medicineTimes(med) {
  if (med.frequency === 'as_needed') return [];
  if (med.frequency === 'every_x_hours' && med.intervalHours > 0) {
    const [h, m] = (med.times?.[0] || '06:00').split(':').map(Number);
    const out = [];
    for (let mins = h * 60 + m; mins < 24 * 60 + h * 60 + m; mins += med.intervalHours * 60) {
      const t = mins % (24 * 60);
      out.push(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
      if (out.length >= 24) break;
    }
    return [...new Set(out)].sort();
  }
  return [...new Set(med.times?.length ? med.times : DEFAULT_TIMES[med.frequency] || ['09:00'])].sort();
}

async function tzOf(ownerId) {
  const u = await User.findById(ownerId).select('settings.timezone').lean();
  return u?.settings?.timezone || DEFAULT_TZ;
}

export async function removeRemindersFor(refModel, refId) {
  await Reminder.deleteMany({ refModel, refId, source: 'system' });
}

async function replace(refModel, refId, rows, tz) {
  await removeRemindersFor(refModel, refId);
  const now = new Date();
  const docs = rows
    .map((r) => ({ ...r, refModel, refId, source: 'system', nextFireAt: nextOccurrence(r.schedule, now, tz) }))
    .filter((r) => r.nextFireAt);
  if (docs.length) await Reminder.insertMany(docs);
  return docs.length;
}

export async function syncMedicineReminders(med) {
  const tz = await tzOf(med.ownerId);
  const times = medicineTimes(med);
  if (med.status !== 'active' || !med.remindersEnabled || !times.length) {
    return removeRemindersFor('Medicine', med._id);
  }
  return replace(
    'Medicine',
    med._id,
    [
      {
        ownerId: med.ownerId,
        memberId: med.memberId,
        type: 'medicine',
        title: `Time for ${med.name}`,
        body: med.dose || 'Take your scheduled dose and log it in MediVault.',
        priority: 'critical',
        schedule: {
          kind: med.frequency === 'weekly' ? 'weekly' : 'daily',
          times,
          daysOfWeek: med.frequency === 'weekly' ? med.daysOfWeek : [],
          startDate: med.startDate,
          endDate: med.endDate || '',
        },
      },
    ],
    tz
  );
}

export async function syncAppointmentReminders(appt) {
  const tz = await tzOf(appt.ownerId);
  if (appt.status !== 'scheduled') return removeRemindersFor('Appointment', appt._id);
  const rows = (appt.reminderOffsetsMin || []).map((offset) => ({
    ownerId: appt.ownerId,
    memberId: appt.memberId,
    type: 'appointment',
    refKey: `-${offset}m`,
    title: `Appointment: ${appt.title}`,
    body: `${appt.provider || appt.doctor || appt.facility || 'Your appointment'} on ${appt.date} at ${appt.time}.`,
    priority: 'normal',
    schedule: { kind: 'once', at: new Date(appt.startAt.getTime() - offset * 60000) },
  }));
  return replace('Appointment', appt._id, rows, tz);
}

export async function syncVaccinationReminders(v) {
  const tz = await tzOf(v.ownerId);
  if (v.dateGiven || !v.dueDate || !v.reminderEnabled) return removeRemindersFor('Vaccination', v._id);
  const rows = [7, 1, 0].map((daysBefore) => ({
    ownerId: v.ownerId,
    memberId: v.memberId,
    type: 'vaccination',
    refKey: `-${daysBefore}d`,
    title: daysBefore ? `${v.vaccineName} due in ${daysBefore} day${daysBefore > 1 ? 's' : ''}` : `${v.vaccineName} is due today`,
    body: `Dose ${v.doseNumber}${v.totalDoses ? ` of ${v.totalDoses}` : ''} due on ${v.dueDate}.`,
    priority: 'normal',
    schedule: { kind: 'once', at: zonedToUtc(addDays(v.dueDate, -daysBefore), '09:00', tz) },
  }));
  return replace('Vaccination', v._id, rows, tz);
}

export async function syncInsuranceReminders(p) {
  const tz = await tzOf(p.ownerId);
  const renewal = p.renewalDate || p.expiryDate;
  if (!renewal || !p.renewalRemindersEnabled) return removeRemindersFor('InsurancePolicy', p._id);
  const rows = [30, 7, 1].map((daysBefore) => ({
    ownerId: p.ownerId,
    type: 'insurance_renewal',
    refKey: `-${daysBefore}d`,
    title: `${p.name} renews in ${daysBefore} day${daysBefore > 1 ? 's' : ''}`,
    body: `${p.provider} policy ${p.policyNumber} is due for renewal on ${renewal}.`,
    priority: 'normal',
    schedule: { kind: 'once', at: zonedToUtc(addDays(renewal, -daysBefore), '10:00', tz) },
  }));
  return replace('InsurancePolicy', p._id, rows, tz);
}

/** Next fire time for a user-created reminder. */
export async function scheduleUserReminder(reminder) {
  const tz = await tzOf(reminder.ownerId);
  reminder.nextFireAt = nextOccurrence(reminder.schedule, new Date(), tz);
  if (!reminder.nextFireAt) reminder.status = 'completed';
  return reminder;
}

// ---- scheduler -------------------------------------------------------------------

const PREF_FOR_TYPE = {
  medicine: 'medicineReminders',
  refill: 'refillReminders',
  appointment: 'appointmentReminders',
  vaccination: 'vaccinationAlerts',
  insurance_renewal: 'insuranceRenewals',
  share_expiry: 'shareExpiryNotices',
};

const SAFE_PUSH = {
  medicine: ['Medicine reminder', 'It is time for a scheduled dose. Open MediVault to log it.'],
  appointment: ['Upcoming appointment', 'You have an appointment coming up.'],
  vaccination: ['Vaccination reminder', 'A vaccination is due soon for your family.'],
  insurance_renewal: ['Policy renewal', 'An insurance policy is due for renewal soon.'],
  refill: ['Refill reminder', 'A medicine is running low.'],
  custom: ['MediVault reminder', 'You have a reminder.'],
};

const STALE_MS = 6 * 60 * 60 * 1000;

async function fire(reminder, now) {
  const user = await User.findById(reminder.ownerId).select('settings status').lean();
  const tz = user?.settings?.timezone || DEFAULT_TZ;
  const advance = async (extra = {}) => {
    const after = new Date(Math.max(now.getTime(), reminder.nextFireAt.getTime()));
    const next = nextOccurrence(reminder.schedule, after, tz);
    await Reminder.updateOne(
      { _id: reminder._id },
      { nextFireAt: next, status: next ? 'active' : 'completed', lockedUntil: null, ...extra }
    );
  };

  if (!user || user.status !== 'active') {
    await Reminder.updateOne({ _id: reminder._id }, { status: 'paused', lockedUntil: null });
    return;
  }
  const s = user.settings || {};
  const pref = PREF_FOR_TYPE[reminder.type];
  const muted = s.remindersEnabled === false || (pref && s.notifications?.[pref] === false);
  const stale = now - reminder.nextFireAt > STALE_MS && reminder.schedule.kind !== 'once';
  if (muted || stale) return advance();

  // Quiet hours delay non-critical reminders until the window ends.
  const qh = s.quietHours || {};
  if (reminder.priority !== 'critical' && qh.enabled && inQuietHours(localTimeStr(now, tz), qh.start, qh.end)) {
    let day = localDateStr(now, tz);
    let resume = zonedToUtc(day, qh.end, tz);
    if (resume <= now) resume = zonedToUtc(addDays(day, 1), qh.end, tz);
    await Reminder.updateOne({ _id: reminder._id }, { nextFireAt: resume, lockedUntil: null });
    return;
  }

  // Skip a medicine reminder whose dose was already logged (e.g. taken early).
  if (reminder.type === 'medicine' && reminder.refId) {
    const logged = await DoseLog.exists({
      medicineId: reminder.refId,
      scheduledDate: localDateStr(reminder.nextFireAt, tz),
      scheduledTime: localTimeStr(reminder.nextFireAt, tz),
    });
    if (logged) return advance();
  }

  const [pushTitle, pushBody] = SAFE_PUSH[reminder.type] || SAFE_PUSH.custom;
  await notify(reminder.ownerId, {
    type: reminder.type,
    memberId: reminder.memberId,
    priority: reminder.priority,
    title: reminder.title,
    body: reminder.body,
    pushTitle,
    pushBody,
    reminderId: reminder._id,
    data: {
      reminderId: String(reminder._id),
      refModel: reminder.refModel,
      refId: reminder.refId ? String(reminder.refId) : '',
      scheduledAt: reminder.nextFireAt.toISOString(),
    },
  });
  await advance({ lastFiredAt: now });
}

async function shareExpiryNotices(now) {
  const soon = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const shares = await Share.find({ revokedAt: null, expiryNoticeSentAt: null, expiresAt: { $gt: now, $lte: soon } }).limit(100);
  for (const share of shares) {
    share.expiryNoticeSentAt = now;
    await share.save();
    const user = await User.findById(share.ownerId).select('settings').lean();
    if (user?.settings?.notifications?.shareExpiryNotices === false) continue;
    await notify(share.ownerId, {
      type: 'share',
      title: `Share link for ${share.recipient.name || 'a recipient'} expires soon`,
      body: `Access to ${share.recordIds.length} record(s) ends ${share.expiresAt.toISOString().slice(0, 16).replace('T', ' ')} UTC. Extend or let it lapse.`,
      pushTitle: 'Share link expiring',
      pushBody: 'A record share link expires within 24 hours.',
      data: { shareId: String(share._id) },
    });
  }
}

export async function runSchedulerTick(now = new Date()) {
  let fired = 0;
  for (; fired < 200; fired++) {
    const reminder = await Reminder.findOneAndUpdate(
      { status: 'active', nextFireAt: { $lte: now }, $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
      { lockedUntil: new Date(now.getTime() + 2 * 60000) },
      { new: true, sort: { nextFireAt: 1 } }
    );
    if (!reminder) break;
    try {
      await fire(reminder, now);
    } catch (err) {
      // Leave the 2-minute lock in place so this row is retried on a later tick, not in a loop now.
      console.error('Reminder fire failed:', err.message);
    }
  }
  await shareExpiryNotices(now);
  return fired;
}

let timer = null;
export function startScheduler() {
  if (!config.scheduler.enabled || timer) return;
  const run = () => runSchedulerTick().catch((err) => console.error('Scheduler tick failed:', err.message));
  timer = setInterval(run, config.scheduler.intervalMs);
  timer.unref?.();
  run();
  console.log(`Reminder scheduler started (every ${config.scheduler.intervalMs / 1000}s).`);
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
