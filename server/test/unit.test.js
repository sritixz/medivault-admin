// Unit tests that need no database: run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zonedToUtc, nextOccurrence, inQuietHours, addDays, localDateStr, ageFromDob } from '../src/lib/time.js';
import { escapeRegex, initialsOf } from '../src/lib/http.js';
import {
  classify,
  extractDate,
  extractDoctor,
  extractMedicines,
  extractLabResults,
  extractPatientName,
  suggestTitle,
} from '../src/services/extraction.js';
import { normalizePhone, normalizeEmail, makeMemberId } from '../src/mobile/sessions.js';
import { medicineTimes } from '../src/services/reminders.js';

test('zonedToUtc converts IST and DST zones', () => {
  assert.equal(zonedToUtc('2026-12-20', '10:30', 'Asia/Kolkata').toISOString(), '2026-12-20T05:00:00.000Z');
  assert.equal(zonedToUtc('2026-07-01', '09:00', 'America/New_York').toISOString(), '2026-07-01T13:00:00.000Z');
  assert.equal(zonedToUtc('2026-01-15', '09:00', 'America/New_York').toISOString(), '2026-01-15T14:00:00.000Z');
});

test('localDateStr / addDays / ageFromDob', () => {
  assert.equal(localDateStr(new Date('2026-12-04T20:00:00Z'), 'Asia/Kolkata'), '2026-12-05');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.equal(ageFromDob('1990-12-05', new Date('2026-12-04T00:00:00Z')), 35);
  assert.equal(ageFromDob('1990-12-04', new Date('2026-12-04T00:00:00Z')), 36);
});

test('nextOccurrence handles daily, weekly, once and end dates', () => {
  const after = new Date('2026-12-04T04:00:00Z'); // Fri 09:30 IST
  assert.equal(nextOccurrence({ kind: 'daily', times: ['21:00', '09:00'] }, after).toISOString(), '2026-12-04T15:30:00.000Z');
  assert.equal(nextOccurrence({ kind: 'weekly', daysOfWeek: [1], times: ['09:00'] }, after).toISOString(), '2026-12-07T03:30:00.000Z');
  assert.equal(nextOccurrence({ kind: 'monthly', dayOfMonth: 1, times: ['10:00'] }, after).toISOString(), '2027-01-01T04:30:00.000Z');
  assert.equal(nextOccurrence({ kind: 'daily', times: ['09:00'], endDate: '2026-12-04' }, after), null);
  assert.equal(nextOccurrence({ kind: 'daily', times: ['08:00'], startDate: '2026-12-10' }, after).toISOString(), '2026-12-10T02:30:00.000Z');
  assert.equal(nextOccurrence({ kind: 'once', at: new Date('2026-12-01T00:00:00Z') }, after), null);
});

test('inQuietHours wraps past midnight', () => {
  assert.equal(inQuietHours('23:00', '22:00', '07:00'), true);
  assert.equal(inQuietHours('06:59', '22:00', '07:00'), true);
  assert.equal(inQuietHours('07:00', '22:00', '07:00'), false);
  assert.equal(inQuietHours('13:00', '12:00', '14:00'), true);
  assert.equal(inQuietHours('13:00', '', ''), false);
});

test('medicineTimes uses explicit times, defaults and intervals', () => {
  assert.deepEqual(medicineTimes({ frequency: 'twice_daily' }), ['09:00', '21:00']);
  assert.deepEqual(medicineTimes({ frequency: 'once_daily', times: ['14:00'] }), ['14:00']);
  assert.deepEqual(medicineTimes({ frequency: 'every_x_hours', intervalHours: 8, times: ['06:00'] }), ['06:00', '14:00', '22:00']);
  assert.deepEqual(medicineTimes({ frequency: 'as_needed', times: ['09:00'] }), []);
});

test('normalizePhone / normalizeEmail / makeMemberId', () => {
  assert.equal(normalizePhone('98765 43210'), '+919876543210');
  assert.equal(normalizePhone('09876543210'), '+919876543210');
  assert.equal(normalizePhone('+91-98765-43210'), '+919876543210');
  assert.equal(normalizePhone('+1 415 555 0100'), '+14155550100');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizeEmail('  Vikram@Example.COM '), 'vikram@example.com');
  assert.equal(normalizeEmail('not-an-email'), null);
  assert.equal(makeMemberId('Vikram Sharma', []), 'vikram');
  assert.equal(makeMemberId('Vikram Rao', [{ memberId: 'vikram' }]), 'vikram-2');
  assert.equal(makeMemberId('All', []), 'all-2');
});

test('escapeRegex and initialsOf', () => {
  assert.equal(escapeRegex('a.b*(c)'), 'a\\.b\\*\\(c\\)');
  assert.ok(new RegExp(escapeRegex('(((')).test('((('));
  assert.equal(initialsOf('Vikram Sharma'), 'VS');
});

const RX = `City Care Hospital
Dr. Ananya Roy, MBBS MD
Patient Name: Mr. Vikram Sharma   Age: 34
Date: 05/11/2026
Rx
1. Tab Metformin 500mg - 1 Tab BD after food x 30 days
2. Tab Pantoprazole 40mg 1-0-0 before breakfast for 2 weeks
3. Syp Cofsils 10 ml SOS`;

const LAB = `City Diagnostics Pathology Lab
Report Date: 12 Nov 2026
Hemoglobin 11.2 g/dL 13.0 - 17.0
Fasting Blood Sugar 132 mg/dL 70 - 100
TSH 2.1 uIU/mL 0.4 - 4.0`;

test('classify and extract a prescription', () => {
  assert.equal(classify(RX), 'Prescriptions');
  assert.equal(extractDate(RX), '2026-11-05');
  assert.equal(extractDoctor(RX), 'Dr. Ananya Roy');
  assert.equal(extractPatientName(RX), 'Vikram Sharma');
  const meds = extractMedicines(RX);
  assert.equal(meds.length, 3);
  assert.equal(meds[0].name, 'Metformin');
  assert.equal(meds[0].strength, '500mg');
  assert.equal(meds[0].frequency, 'twice_daily');
  assert.equal(meds[0].timing, 'after food');
  assert.equal(meds[0].duration, '30 days');
  assert.equal(meds[1].name, 'Pantoprazole');
  assert.equal(meds[1].frequency, 'once_daily');
  assert.equal(meds[2].form, 'syp');
  assert.equal(meds[2].frequency, 'as_needed');
  assert.equal(suggestTitle({ category: 'Prescriptions', doctor: 'Dr. Ananya Roy' }), 'Prescription - Dr. Ananya Roy');
});

test('classify and extract a lab report', () => {
  assert.equal(classify(LAB), 'Lab reports');
  assert.equal(extractDate(LAB), '2026-11-12');
  const rows = extractLabResults(LAB);
  const hb = rows.find((r) => r.testName === 'Hemoglobin');
  assert.ok(hb, 'hemoglobin row found');
  assert.equal(hb.numericValue, 11.2);
  assert.equal(hb.flag, 'low');
  assert.equal(hb.referenceRange, '13.0-17.0');
  const fbs = rows.find((r) => r.testName === 'Fasting Blood Sugar');
  assert.equal(fbs.flag, 'high');
  assert.equal(rows.find((r) => r.testName === 'TSH').flag, 'normal');
});

test('unknown text falls back to Other medical', () => {
  assert.equal(classify('hello world'), 'Other medical');
  assert.equal(extractDate('no dates here'), '');
});

test('admin two-factor codes match the RFC 6238 reference values', async () => {
  const { base32Encode, totpAt, verifyTotp, matchTotpStep, generateSecret } = await import('../src/lib/totp.js');
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  // RFC 6238 appendix B (SHA-1), last 6 digits.
  assert.equal(totpAt(secret, 59 * 1000), '287082');
  assert.equal(totpAt(secret, 1111111109 * 1000), '081804');
  assert.equal(totpAt(secret, 1234567890 * 1000), '005924');
  const now = 1234567890 * 1000;
  assert.ok(verifyTotp(secret, '005924', now));
  assert.ok(verifyTotp(secret, totpAt(secret, now - 30000), now), 'one step of clock drift is allowed');
  assert.ok(!verifyTotp(secret, totpAt(secret, now - 90000), now));
  assert.ok(!verifyTotp(secret, 'abcdef', now));
  assert.equal(matchTotpStep(secret, '005924', now), Math.floor(1234567890 / 30));
  assert.equal(generateSecret().length, 32);
});
