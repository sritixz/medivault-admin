// Contract tests against the Flutter app (medivault-flutter), read from its Dart source:
//  1. every field of the app's models is present in API responses with the right type;
//  2. the seeded demo data serializes to exactly the app's MockData values;
//  3. the payloads the app's screens build are accepted by the API's request validation;
//  4. the demo documents pass the Mongoose schemas (so `npm run seed` can insert them).
// No database is needed: documents are built with the real Mongoose models and never saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { loadContract } from './flutterContract.js';
import { RECORD_CATEGORIES, MedicalRecord } from '../src/models/MedicalRecord.js';
import { User, RELATIONS, BLOOD_GROUPS, MEMBER_COLORS } from '../src/models/User.js';
import { Medicine } from '../src/models/Medicine.js';
import { Appointment } from '../src/models/Appointment.js';
import { InsurancePolicy } from '../src/models/Insurance.js';
import { EmergencyProfile } from '../src/models/EmergencyProfile.js';
import { Vaccination } from '../src/models/Vaccination.js';
import { Vital } from '../src/models/Vital.js';
import {
  serializeMember,
  serializeRecord,
  serializeMedicine,
  serializeAppointment,
  serializePolicy,
  serializeEmergency,
} from '../src/mobile/serializers.js';
import {
  DEMO_APPOINTMENT_DATE,
  demoMembers,
  demoRecords,
  demoMedicines,
  demoAppointments,
  demoPolicies,
  demoEmergencyProfiles,
  demoVaccinations,
  demoVitals,
} from '../src/demoData.js';
import { memberSchema } from '../src/mobile/routes/family.js';
import { baseSchema as medicineSchema } from '../src/mobile/routes/medicines.js';
import { schema as appointmentSchema } from '../src/mobile/routes/appointments.js';
import { createSchema as recordCreateSchema, patchSchema as recordPatchSchema } from '../src/mobile/routes/records.js';
import { schema as emergencySchema } from '../src/mobile/routes/emergency.js';
import { checkoutSchema } from '../src/mobile/routes/plans.js';
import { profileSchema, settingsSchema } from '../src/mobile/routes/account.js';

const { fixture, parsed, repo } = loadContract();
const contract = parsed || fixture;
const TODAY = '2026-12-04';
const ownerId = new mongoose.Types.ObjectId();

// Deliberate differences from the Flutter models, documented in docs/MOBILE_API.md.
const STRING_IDS = new Set(['MedicalRecord', 'MedicineItem', 'AppointmentItem', 'InsurancePolicy']); // int id in Dart -> string (ObjectId)

// ---- serialized demo data, keyed like the Flutter mock --------------------------------------------
const user = new User({ userCode: 'USR-TEST', name: 'Vikram Sharma', initials: 'VS', email: 'vikram@example.com', familyMembers: demoMembers() });
const members = user.toObject().familyMembers;
const api = {
  FamilyMember: members.map(serializeMember),
  MedicalRecord: demoRecords(ownerId).map((r) => serializeRecord(new MedicalRecord(r).toObject())),
  MedicineItem: demoMedicines(ownerId).map((m) => serializeMedicine(new Medicine(m).toObject())),
  AppointmentItem: demoAppointments(ownerId).map((a) => serializeAppointment(new Appointment(a).toObject())),
  InsurancePolicy: demoPolicies(ownerId).map((p) => serializePolicy(new InsurancePolicy(p).toObject(), TODAY)),
};
const emergencyDocs = Object.fromEntries(demoEmergencyProfiles(ownerId).map((e) => [e.memberId, new EmergencyProfile(e).toObject()]));
const emergencyFor = (memberId) => serializeEmergency(emergencyDocs[memberId], members.find((m) => m.memberId === memberId));

const MATCH_KEY = { FamilyMember: 'id', MedicalRecord: 'title', MedicineItem: 'name', AppointmentItem: 'title', InsurancePolicy: 'policyNumber' };

function checkType(model, field, dartType, value) {
  const where = `${model}.${field} (${dartType}) = ${JSON.stringify(value)}`;
  if (field === 'id' && STRING_IDS.has(model)) return assert.equal(typeof value, 'string', where);
  switch (dartType) {
    case 'String':
      return assert.equal(typeof value, 'string', where);
    case 'int':
      return assert.ok(Number.isInteger(value), where);
    case 'bool':
      return assert.equal(typeof value, 'boolean', where);
    case 'List<String>':
      return assert.ok(Array.isArray(value) && value.every((v) => typeof v === 'string'), where);
    default:
      throw new Error(`No type check for Dart type ${dartType} (${model}.${field})`);
  }
}

test('Flutter source was read (or the committed fixture is used)', (t) => {
  if (!parsed) {
    t.diagnostic(`Flutter repo not found at ${repo}; using test/fixtures/flutter-contract.json`);
    return;
  }
  assert.deepEqual(parsed, fixture, 'Fixture is out of date with the Flutter source: run `node test/flutterContract.js`');
});

test('every model field of the app is in the API response with the right type', () => {
  for (const [model, fields] of Object.entries(contract.models)) {
    const samples = model === 'EmergencyProfile' ? [emergencyFor('vikram'), emergencyFor('pooja')] : api[model];
    assert.ok(samples?.length, `no serialized samples for ${model}`);
    for (const sample of samples) {
      for (const [field, dartType] of Object.entries(fields)) {
        assert.ok(field in sample, `${model} response is missing "${field}"`);
        checkType(model, field, dartType, sample[field]);
      }
    }
  }
});

test('record categories match the app (same names, same order)', () => {
  assert.deepEqual(['All records', ...RECORD_CATEGORIES], contract.mock.categories);
});

test('seeded demo data serializes to the app MockData values', () => {
  for (const [model, key] of Object.entries(MATCH_KEY)) {
    const mocks = contract.mock[model];
    assert.equal(api[model].length, mocks.length, `${model}: ${api[model].length} seeded vs ${mocks.length} in MockData`);
    for (const mock of mocks) {
      const got = api[model].find((x) => x[key] === mock[key]);
      assert.ok(got, `${model} "${mock[key]}" is not in the seed data`);
      for (const [field, expected] of Object.entries(mock)) {
        if (field === 'id' && STRING_IDS.has(model)) continue;
        if (model === 'AppointmentItem' && field === 'date') {
          assert.equal(got.date, DEMO_APPOINTMENT_DATE); // moved into the future on purpose
          continue;
        }
        assert.deepEqual(got[field], expected, `${model} "${mock[key]}".${field}`);
      }
      // Optional Dart fields that the mock leaves at their defaults.
      if (model === 'MedicalRecord') {
        assert.equal(got.bookmarked, mock.bookmarked ?? false);
        assert.equal(got.archived, mock.archived ?? false);
        assert.deepEqual(got.tags, mock.tags ?? []);
      }
      if (model === 'MedicineItem') {
        assert.equal(got.stopped, mock.stopped ?? false);
        assert.equal(got.completed, mock.completed ?? false);
      }
    }
  }
});

test('emergency profiles match the app, including its fallback text', () => {
  for (const [memberId, mock] of Object.entries(contract.mock.emergencies)) {
    const got = emergencyFor(memberId);
    for (const [field, expected] of Object.entries(mock)) assert.equal(got[field], expected, `emergency ${memberId}.${field}`);
  }
  // Members without a profile get exactly AppState.getEmergencyProfile's defaults.
  const none = emergencyFor('aarav');
  for (const [field, expected] of Object.entries(contract.mock.emergencyDefault)) assert.equal(none[field], expected, `default.${field}`);
});

test('member age is always an int, even when unknown', () => {
  assert.equal(serializeMember({ memberId: 'x', name: 'New Person', relation: 'Other', initials: 'NP', color: 'teal', age: null }).age, 0);
  assert.equal(serializeMember({ memberId: 'x', name: 'Dob Person', relation: 'Other', initials: 'DP', color: 'teal', dob: '2000-01-01' }).age > 20, true);
});

test('record type stays within the app values PDF | Image', () => {
  for (const [fileType, expected] of [['PDF', 'PDF'], ['JPG', 'Image'], ['PNG', 'Image'], ['NONE', 'PDF']]) {
    const r = serializeRecord(new MedicalRecord({ ...demoRecords(ownerId)[0], fileType }).toObject());
    assert.equal(r.type, expected, fileType);
  }
});

// ---- requests built exactly as the app's screens build them ----------------------------------------

test('add family member (family_screen.dart) is accepted for every dropdown value', () => {
  for (const relation of ['Spouse', 'Son', 'Daughter', 'Father', 'Mother', 'Other']) {
    for (const blood of ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-']) {
      const r = memberSchema.safeParse({ id: 'member-1733300000000', name: 'Ravi Kumar', shortName: 'Ravi', relation, age: 30, initials: 'RK', color: 'blue', bloodGroup: blood });
      assert.ok(r.success, `${relation}/${blood}: ${JSON.stringify(r.error?.issues)}`);
      assert.equal(r.data.age, 30);
    }
  }
  // Values used by the mock data must also be valid.
  for (const m of contract.mock.FamilyMember) {
    assert.ok(RELATIONS.includes(m.relation), m.relation);
    assert.ok(BLOOD_GROUPS.includes(m.bloodGroup), m.bloodGroup);
    assert.ok(MEMBER_COLORS.includes(m.color), m.color);
  }
});

test('add medicine (medicines_screen.dart / Add to Tracker) is accepted', () => {
  const fromScreen = { id: 1733300000000, name: 'Metformin 500 mg', dose: '1 tablet · After lunch', time: '14:00', memberId: 'vikram' };
  const r = medicineSchema.safeParse(fromScreen);
  assert.ok(r.success, JSON.stringify(r.error?.issues));
  assert.equal(r.data.time, '14:00');
  // The reminder-time field is free text "HH:MM": a single-digit hour is accepted and stored padded.
  assert.equal(medicineSchema.parse({ ...fromScreen, time: '9:00' }).time, '09:00');
  assert.equal(medicineSchema.parse({ ...fromScreen, time: ' 21:30 ' }).time, '21:30');
  assert.equal(medicineSchema.safeParse({ ...fromScreen, time: '25:00' }).success, false);
  // Saved medicine reads back as the same MedicineItem.
  const saved = serializeMedicine(new Medicine({ ownerId, memberId: r.data.memberId, name: r.data.name, dose: r.data.dose, times: [r.data.time], startDate: TODAY }).toObject());
  assert.deepEqual(
    { name: saved.name, dose: saved.dose, time: saved.time, memberId: saved.memberId, stopped: saved.stopped, completed: saved.completed },
    { name: fromScreen.name, dose: fromScreen.dose, time: fromScreen.time, memberId: fromScreen.memberId, stopped: false, completed: false }
  );
});

test('add appointment (appointments_screen.dart) is accepted', () => {
  const fromScreen = { id: 1733300000000, title: 'Annual health review', provider: 'Dr. Ananya Roy', date: '2026-11-10', time: '10:30', memberId: 'vikram' };
  const r = appointmentSchema.safeParse(fromScreen);
  assert.ok(r.success, JSON.stringify(r.error?.issues));
  assert.deepEqual({ title: r.data.title, provider: r.data.provider, date: r.data.date, time: r.data.time, memberId: r.data.memberId }, {
    title: fromScreen.title,
    provider: fromScreen.provider,
    date: fromScreen.date,
    time: fromScreen.time,
    memberId: fromScreen.memberId,
  });
});

test('save record (upload_record_screen.dart) is accepted for every app category', () => {
  for (const category of contract.mock.categories.filter((c) => c !== 'All records')) {
    // Multipart form fields arrive as strings.
    const r = recordCreateSchema.safeParse({ title: 'Blood test', category, memberId: 'pooja', provider: 'City Diagnostics', date: '2026-11-03', type: 'PDF', notes: 'Added from mobile upload flow.' });
    assert.ok(r.success, `${category}: ${JSON.stringify(r.error?.issues)}`);
  }
});

test('update record (AppState.updateRecord / bookmark / archive) is accepted', () => {
  const mock = contract.mock.MedicalRecord[0];
  const r = recordPatchSchema.safeParse({ ...mock, bookmarked: true, archived: true, tags: ['diabetes'] });
  assert.ok(r.success, JSON.stringify(r.error?.issues));
  assert.equal(r.data.date, mock.date);
  assert.equal(r.data.archived, true);
});

test('update emergency profile (emergency_screen.dart) is accepted, placeholders included', () => {
  const edited = contract.mock.emergencies.vikram;
  assert.ok(emergencySchema.safeParse(edited).success);
  // Saving the screen unchanged for a member without a profile sends the fallback text back.
  assert.ok(emergencySchema.safeParse(contract.mock.emergencyDefault).success);
});

test('plan, reminders toggle and profile name (membership / account / auth screens) are accepted', () => {
  assert.ok(checkoutSchema.safeParse({ memberIds: ['vikram', 'pooja'] }).success);
  assert.ok(settingsSchema.safeParse({ remindersEnabled: false }).success);
  assert.ok(profileSchema.safeParse({ name: 'Vikram Sharma' }).success);
});

// ---- seed data is valid against the Mongoose schemas --------------------------------------------

test('demo documents pass Mongoose validation', () => {
  const docs = [
    user,
    ...demoRecords(ownerId).map((d) => new MedicalRecord(d)),
    ...demoMedicines(ownerId).map((d) => new Medicine(d)),
    ...demoAppointments(ownerId).map((d) => new Appointment(d)),
    ...demoPolicies(ownerId).map((d) => new InsurancePolicy(d)),
    ...demoEmergencyProfiles(ownerId).map((d) => new EmergencyProfile(d)),
    ...demoVaccinations(ownerId).map((d) => new Vaccination(d)),
    ...demoVitals(ownerId).map((d) => new Vital(d)),
  ];
  for (const d of docs) {
    const err = d.validateSync();
    assert.equal(err, undefined, `${d.constructor.modelName}: ${err?.message}`);
  }
});
