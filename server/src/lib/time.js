// Time-zone helpers without external libraries (uses Intl).
// Dates in the app are local calendar dates ("YYYY-MM-DD") and times ("HH:mm")
// in the user's time zone (default Asia/Kolkata).

export const DEFAULT_TZ = 'Asia/Kolkata';

const fmtCache = new Map();
function formatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        weekday: 'short',
      })
    );
  }
  return fmtCache.get(tz);
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Local calendar parts of an instant in a time zone. */
export function localParts(date, tz = DEFAULT_TZ) {
  const parts = Object.fromEntries(formatter(tz).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    year: +parts.year,
    month: +parts.month,
    day: +parts.day,
    hour: +parts.hour,
    minute: +parts.minute,
    second: +parts.second,
    weekday: WEEKDAYS[parts.weekday],
  };
}

function tzOffsetMs(date, tz) {
  const p = localParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (date.getTime() - date.getMilliseconds());
}

/** Converts a local date ("YYYY-MM-DD") + time ("HH:mm") in tz into a UTC Date. */
export function zonedToUtc(dateStr, timeStr = '00:00', tz = DEFAULT_TZ) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm, 0));
  let result = new Date(guess.getTime() - tzOffsetMs(guess, tz));
  // Re-check once for DST boundaries.
  const second = new Date(guess.getTime() - tzOffsetMs(result, tz));
  if (second.getTime() !== result.getTime()) result = second;
  return result;
}

export function localDateStr(date = new Date(), tz = DEFAULT_TZ) {
  const p = localParts(date, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function localTimeStr(date, tz = DEFAULT_TZ) {
  const p = localParts(date, tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** Adds whole days to a "YYYY-MM-DD" string. */
export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function ageFromDob(dob, now = new Date()) {
  if (!dob) return null;
  const [y, m, d] = String(dob).slice(0, 10).split('-').map(Number);
  let age = now.getUTCFullYear() - y;
  const before = now.getUTCMonth() + 1 < m || (now.getUTCMonth() + 1 === m && now.getUTCDate() < d);
  if (before) age -= 1;
  return age;
}

/** True if local "HH:mm" lies inside a quiet-hours window (window may wrap past midnight). */
export function inQuietHours(timeStr, start, end) {
  if (!start || !end || start === end) return false;
  if (start < end) return timeStr >= start && timeStr < end;
  return timeStr >= start || timeStr < end;
}

/**
 * Next fire time strictly after `after` for a reminder schedule.
 * schedule = {
 *   kind: 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly',
 *   at: Date (once),
 *   times: ['HH:mm'], daysOfWeek: [0-6] (weekly), dayOfMonth (monthly), monthDay 'MM-DD' (yearly),
 *   startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD'
 * }
 */
export function nextOccurrence(schedule, after = new Date(), tz = DEFAULT_TZ) {
  if (!schedule) return null;
  if (schedule.kind === 'once') {
    const at = schedule.at ? new Date(schedule.at) : null;
    return at && at > after ? at : null;
  }
  const times = [...(schedule.times?.length ? schedule.times : ['09:00'])].sort();
  let day = localDateStr(after, tz);
  if (schedule.startDate && schedule.startDate > day) day = schedule.startDate;
  for (let i = 0; i < 400; i++) {
    const current = addDays(day, i);
    if (schedule.endDate && current > schedule.endDate) return null;
    if (!dayMatches(schedule, current)) continue;
    for (const t of times) {
      const at = zonedToUtc(current, t, tz);
      if (at > after) return at;
    }
  }
  return null;
}

function dayMatches(schedule, dateStr) {
  switch (schedule.kind) {
    case 'daily':
      return true;
    case 'weekly':
      return (schedule.daysOfWeek || []).includes(weekdayOf(dateStr));
    case 'monthly':
      return Number(dateStr.slice(8, 10)) === Number(schedule.dayOfMonth);
    case 'yearly':
      return dateStr.slice(5) === schedule.monthDay;
    default:
      return false;
  }
}
