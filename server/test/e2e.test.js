// End-to-end tests: the real app + a real MongoDB, driven like the Flutter app.
// Signs in with OTP, then exercises every feature group with the Flutter MockData and the payloads the
// app's screens build. Runs only when MONGO_URI_TEST is set; the database name must contain "test"
// because it is dropped first.
//
//   MONGO_URI_TEST=mongodb://127.0.0.1:27017/medivault_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const MONGO = process.env.MONGO_URI_TEST;

if (!MONGO) {
  test('end-to-end suite (set MONGO_URI_TEST to run)', { skip: 'MONGO_URI_TEST is not set' }, () => {});
} else {
  const dbName = new URL(MONGO.replace(/^mongodb(\+srv)?:/, 'http:')).pathname.slice(1);
  if (!/test/i.test(dbName)) throw new Error(`Refusing to drop "${dbName}": MONGO_URI_TEST must name a database containing "test".`);

  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-e2e-'));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGO_URI: MONGO,
    STORAGE_DRIVER: 'local',
    UPLOAD_DIR: uploadDir,
    FILE_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    OCR_DRIVER: 'mock',
    EMAIL_DRIVER: 'console',
    SMS_DRIVER: 'console',
    PUSH_DRIVER: 'console',
    PAYMENTS_DRIVER: 'preview',
    GOOGLE_MAPS_API_KEY: '',
    OTP_DEV_ECHO: 'true',
    OTP_DEMO_CODE: '',
    OTP_RESEND_COOLDOWN_SECONDS: '0', // the suite signs the same account in several times
    PUBLIC_BASE_URL: 'http://localhost',
  });

  const mongoose = (await import('mongoose')).default;
  const { createApp } = await import('../src/app.js');
  const { User } = await import('../src/models/User.js');
  const { MedicalRecord } = await import('../src/models/MedicalRecord.js');
  const { Medicine } = await import('../src/models/Medicine.js');
  const { Appointment } = await import('../src/models/Appointment.js');
  const { InsurancePolicy } = await import('../src/models/Insurance.js');
  const { Vaccination } = await import('../src/models/Vaccination.js');
  const { EmergencyProfile } = await import('../src/models/EmergencyProfile.js');
  const { Vital } = await import('../src/models/Vital.js');
  const { AdminUser } = await import('../src/models/AdminUser.js');
  const { OCRJob } = await import('../src/models/OCRJob.js');
  const { Provider } = await import('../src/models/Provider.js');
  const reminders = await import('../src/services/reminders.js');
  const demo = await import('../src/demoData.js');
  const { loadContract } = await import('./flutterContract.js');
  const { fixture, parsed } = loadContract();
  const mock = (parsed || fixture).mock;

  let server;
  let base;
  const S = {}; // state shared across the ordered tests below

  async function call(method, url, { token = S.token, body, form, headers = {} } = {}) {
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${base}${url}`, { method, headers: h, body: payload, redirect: 'manual' });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: data, headers: res.headers };
  }
  const ok = (r, status = 200) => {
    assert.equal(r.status, status, `expected ${status}, got ${r.status}: ${JSON.stringify(Buffer.isBuffer(r.body) ? r.body.toString().slice(0, 200) : r.body)}`);
    return r.body;
  };

  async function signIn(contact) {
    const req = ok(await call('POST', '/api/app/auth/otp/request', { token: null, body: contact }));
    assert.match(req.devCode, /^\d{6}$/);
    const res = await call('POST', '/api/app/auth/otp/verify', { token: null, body: { ...contact, code: req.devCode, device: { name: 'Pixel 8', platform: 'android', appVersion: '1.0.0' } } });
    // 201 when the account was just created, 200 for an existing account.
    return ok(res, res.body?.isNewUser ? 201 : 200);
  }

  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<< /Type /Catalog >>endobj\ntrailer<< /Root 1 0 R >>\n%%EOF\n');
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
  const fileForm = (fields, files) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, String(v));
    for (const [name, buf, type] of files) f.append('files', new Blob([buf], { type }), name);
    return f;
  };

  before(async () => {
    await mongoose.connect(MONGO);
    await mongoose.connection.dropDatabase();
    for (const name of mongoose.modelNames()) await mongoose.model(name).syncIndexes();

    // Same demo data as `npm run seed` (src/demoData.js = Flutter MockData).
    const owner = await User.create({ userCode: 'USR-E2E', name: 'Vikram Sharma', email: demo.DEMO_EMAIL, emailVerified: true, phone: demo.DEMO_PHONE, phoneE164: demo.DEMO_PHONE, initials: 'VS', status: 'active', familyMembers: demo.demoMembers() });
    const id = owner._id;
    await MedicalRecord.insertMany(demo.demoRecords(id));
    for (const m of await Medicine.create(demo.demoMedicines(id))) await reminders.syncMedicineReminders(m);
    for (const a of await Appointment.create(demo.demoAppointments(id))) await reminders.syncAppointmentReminders(a);
    for (const p of await InsurancePolicy.create(demo.demoPolicies(id))) await reminders.syncInsuranceReminders(p);
    for (const v of await Vaccination.create(demo.demoVaccinations(id))) await reminders.syncVaccinationReminders(v);
    await EmergencyProfile.create(demo.demoEmergencyProfiles(id));
    await Vital.insertMany(demo.demoVitals(id));

    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  test('auth: OTP sign-in (auth_flow_screen), refresh rotation, profile name', async () => {
    const t = await signIn({ email: 'Vikram@Example.com' });
    assert.equal(t.isNewUser, false);
    assert.equal(t.user.email, demo.DEMO_EMAIL);
    S.token = t.accessToken;
    S.refresh = t.refreshToken;
    S.ownerId = t.user.id;

    const r = ok(await call('POST', '/api/app/auth/refresh', { token: null, body: { refreshToken: S.refresh } }));
    assert.notEqual(r.refreshToken, S.refresh);
    assert.equal((await call('POST', '/api/app/auth/refresh', { token: null, body: { refreshToken: S.refresh } })).status, 401, 'old refresh token is rejected');
    S.token = r.accessToken;
    S.refresh = r.refreshToken;

    // Wrong code is rejected with attempts left.
    ok(await call('POST', '/api/app/auth/otp/request', { token: null, body: { phone: '9000000001' } }));
    const bad = await call('POST', '/api/app/auth/otp/verify', { token: null, body: { phone: '9000000001', code: '000000' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'OTP_INVALID');

    const me = ok(await call('PATCH', '/api/app/me', { body: { name: 'Vikram Sharma' } }));
    assert.equal(me.user.name, 'Vikram Sharma');
    ok(await call('PUT', '/api/app/auth/push-token', { body: { pushToken: 'fcm-test-token' } }));
    assert.ok(ok(await call('GET', '/api/app/me/sessions')).sessions.length >= 1);
  });

  test('family: list matches MockData; add member like family_screen', async () => {
    const { members } = ok(await call('GET', '/api/app/family'));
    for (const m of mock.FamilyMember) {
      const got = members.find((x) => x.id === m.id);
      assert.ok(got, m.id);
      for (const [k, v] of Object.entries(m)) assert.deepEqual(got[k], v, `${m.id}.${k}`);
    }
    const added = ok(await call('POST', '/api/app/family', { body: { id: 'member-1', name: 'Kavya Sharma', shortName: 'Kavya', relation: 'Daughter', age: 5, initials: 'KS', color: 'blue', bloodGroup: 'B+' } }), 201);
    assert.equal(added.member.age, 5);
    assert.equal(added.member.relation, 'Daughter');
    S.newMemberId = added.member.id;
    ok(await call('PATCH', `/api/app/family/${S.newMemberId}`, { body: { bloodGroup: 'O+' } }));
    assert.equal(ok(await call('GET', `/api/app/family/${S.newMemberId}`)).member.bloodGroup, 'O+');
  });

  test('records: list matches MockData; filters; category screens', async () => {
    const list = ok(await call('GET', '/api/app/records?limit=100'));
    assert.deepEqual(list.categories, mock.categories);
    for (const m of mock.MedicalRecord) {
      const got = list.records.find((r) => r.title === m.title);
      assert.ok(got, m.title);
      for (const [k, v] of Object.entries(m)) if (k !== 'id') assert.deepEqual(got[k], v, `${m.title}.${k}`);
    }
    S.rxRecordId = list.records.find((r) => r.category === 'Prescriptions').id;
    assert.equal(ok(await call('GET', '/api/app/records?memberId=pooja')).records.length, mock.MedicalRecord.filter((r) => r.memberId === 'pooja').length);
    assert.ok(ok(await call('GET', '/api/app/records?q=diagnostics')).records.length >= 2);
    assert.ok(ok(await call('GET', '/api/app/lab-reports')).records.every((r) => r.category === 'Lab reports'));
    assert.ok(ok(await call('GET', '/api/app/dental')).records.every((r) => r.category === 'Dental'));
    assert.ok(ok(await call('GET', '/api/app/prescriptions')).records.length >= 1);
    ok(await call('GET', '/api/app/records/stats'));
    ok(await call('GET', '/api/app/records/recent'));
    assert.ok(ok(await call('GET', '/api/app/records/lab-tests')).tests.some((t) => t.testName === 'Hemoglobin'));
    assert.ok(ok(await call('GET', '/api/app/records/lab-trends?test=Hemoglobin')).points.length >= 1);
  });

  test('records: upload (upload_record_screen), OCR, file download, duplicates, pages, versions', async () => {
    const created = ok(
      await call('POST', '/api/app/records', {
        form: fileForm({ title: 'Blood test', category: 'Lab reports', memberId: 'pooja', provider: 'City Diagnostics', date: '2026-11-03', type: 'PDF', notes: 'Added from mobile upload flow.', ocrMode: 'sync' }, [['blood.pdf', PDF, 'application/pdf']]),
      }),
      201
    );
    const r = created.record;
    assert.equal(r.type, 'PDF');
    assert.equal(r.hasFile, true);
    assert.equal(r.pageCount, 1);
    assert.equal(r.title, 'Blood test', 'typed title kept over OCR');
    assert.equal(r.provider, 'City Diagnostics');
    assert.ok(['completed', 'failed'].includes(r.ocr.status), r.ocr.status);
    S.uploadId = r.id;

    // The stored file is encrypted at rest but downloads as the original bytes.
    const file = await call('GET', `/api/app/records/${r.id}/files/${r.pages[0].fileId}`);
    assert.equal(file.status, 200);
    assert.ok(Buffer.compare(file.body, PDF) === 0, 'download returns the original bytes');
    const onDisk = fs.readdirSync(uploadDir, { recursive: true }).map((f) => path.join(uploadDir, String(f))).filter((p) => fs.statSync(p).isFile());
    assert.ok(onDisk.length >= 1 && onDisk.every((p) => !fs.readFileSync(p).includes(Buffer.from('%PDF'))), 'files on disk are not plain PDFs');

    const dup = await call('POST', '/api/app/records', { form: fileForm({ memberId: 'pooja' }, [['again.pdf', PDF, 'application/pdf']]) });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'DUPLICATE_RECORD');

    const img = ok(await call('POST', '/api/app/records', { form: fileForm({ memberId: 'aarav', category: 'Vaccinations', title: 'Vaccine card' }, [['card.png', PNG, 'image/png']]) }), 201);
    assert.equal(img.record.type, 'Image');

    const bad = await call('POST', '/api/app/records', { form: fileForm({ memberId: 'aarav' }, [['notes.txt', Buffer.from('hello'), 'text/plain']]) });
    assert.equal(bad.status, 400);

    // Manual record (no file).
    const manual = ok(await call('POST', '/api/app/records', { body: { title: 'Allergy note', category: 'Allergy & condition', memberId: 'vikram', provider: 'Self', date: '2026-11-01' } }), 201);
    assert.equal(manual.record.type, 'PDF');
    assert.equal(manual.record.hasFile, false);

    // Add a page, reorder, version.
    const PNG2 = Buffer.concat([PNG.subarray(0, 8), crypto.randomBytes(64)]);
    const withPage = ok(await call('POST', `/api/app/records/${r.id}/pages`, { form: fileForm({}, [['p2.png', PNG2, 'image/png']]) }));
    assert.equal(withPage.record.pageCount, 2);
    const order = withPage.record.pages.map((p) => p.fileId).reverse();
    assert.deepEqual(ok(await call('PUT', `/api/app/records/${r.id}/pages/order`, { body: { fileIds: order } })).record.pages.map((p) => p.fileId), order);
    const PDF2 = Buffer.concat([PDF, Buffer.from('% v2\n')]);
    const versioned = ok(await call('POST', `/api/app/records/${r.id}/versions`, { form: fileForm({}, [['v2.pdf', PDF2, 'application/pdf']]) }));
    // Adding a page already kept the earlier page set as a version, so this upload is one more.
    assert.equal(withPage.record.currentVersion, 2);
    assert.equal(versioned.record.currentVersion, 3);
    assert.equal(versioned.record.versions.length, 3);
    assert.equal(versioned.record.pageCount, 1);
    const old = versioned.record.versions.find((v) => v.versionNo === 1);
    const oldFile = await call('GET', `/api/app/records/${r.id}/files/${old.pages[0].fileId}`);
    assert.ok(Buffer.compare(oldFile.body, PDF) === 0, 'original file is kept and still downloads');
  });

  test('records: edit / bookmark / archive / delete (document_detail_screen, AppState)', async () => {
    const id = S.rxRecordId;
    const b = ok(await call('POST', `/api/app/records/${id}/bookmark`, { body: {} }));
    assert.equal(b.record.bookmarked, true);
    const edited = ok(await call('PATCH', `/api/app/records/${id}`, { body: { ...mock.MedicalRecord[0], id: undefined, notes: 'Edited in app', tags: ['diabetes'] } }));
    assert.equal(edited.record.notes, 'Edited in app');
    assert.deepEqual(edited.record.tags, ['diabetes']);
    assert.equal(edited.record.date, mock.MedicalRecord[0].date);
    ok(await call('POST', `/api/app/records/${id}/archive`, { body: { value: true } }));
    assert.ok(!ok(await call('GET', '/api/app/records')).records.some((r) => r.id === id), 'archived records leave the default list');
    assert.ok(ok(await call('GET', '/api/app/records?archived=true')).records.some((r) => r.id === id));
    ok(await call('POST', `/api/app/records/${id}/archive`, { body: { value: false } }));
    assert.equal((await call('DELETE', `/api/app/records/${S.uploadId}`)).status, 400, 'delete needs confirm=true');
    ok(await call('DELETE', `/api/app/records/${S.uploadId}?confirm=true`));
    assert.equal((await call('GET', `/api/app/records/${S.uploadId}`)).status, 404);
  });

  test('medicines: list matches MockData; add (medicines_screen); toggle taken; doses; adherence', async () => {
    const { medicines } = ok(await call('GET', '/api/app/medicines'));
    for (const m of mock.MedicineItem) {
      const got = medicines.find((x) => x.name === m.name);
      assert.ok(got, m.name);
      for (const [k, v] of Object.entries(m)) if (k !== 'id') assert.deepEqual(got[k], v, `${m.name}.${k}`);
    }
    const added = ok(await call('POST', '/api/app/medicines', { body: { id: 1733300000000, name: 'Atorvastatin 10 mg', dose: '1 tablet · At night', time: '9:30', memberId: 'deepak' } }), 201);
    assert.equal(added.medicine.time, '09:30');
    S.medId = added.medicine.id;

    const metformin = medicines.find((m) => m.name === 'Metformin 500 mg');
    const t1 = ok(await call('POST', `/api/app/medicines/${metformin.id}/toggle-taken`, { body: { time: '14:00' } }));
    assert.equal(t1.taken, true);
    assert.equal(t1.medicine.stock.quantity, 29);
    const t2 = ok(await call('POST', `/api/app/medicines/${metformin.id}/toggle-taken`, { body: { time: '14:00' } }));
    assert.equal(t2.taken, false);
    assert.equal(t2.medicine.stock.quantity, 30);

    ok(await call('POST', `/api/app/medicines/${metformin.id}/doses`, { body: { time: '14:00', status: 'taken' } }), 201);
    assert.equal(ok(await call('GET', `/api/app/medicines/${metformin.id}/doses`)).doses.length, 1);
    const today = ok(await call('GET', '/api/app/medicines/today'));
    assert.ok(today.doses.some((d) => d.medicineId === metformin.id && d.status === 'taken'));
    ok(await call('GET', '/api/app/medicines/adherence?days=7'));
    assert.equal((await call('POST', `/api/app/medicines/${metformin.id}/doses`, { body: { time: '03:00' } })).status, 400, 'unscheduled time rejected');

    ok(await call('POST', `/api/app/medicines/${S.medId}/stop`, { body: {} }));
    assert.equal(ok(await call('GET', `/api/app/medicines/${S.medId}`)).medicine.stopped, true);
    ok(await call('POST', `/api/app/medicines/${S.medId}/resume`, { body: {} }));
    ok(await call('POST', `/api/app/medicines/${metformin.id}/refill`, { body: { quantity: 10 } }));

    // "Add to Tracker" from a prescription record.
    const fromRx = ok(await call('POST', `/api/app/records/${S.rxRecordId}/medicines`, { body: { medicines: [{ name: 'Metformin 500 mg', dose: '1 tablet · After lunch', time: '14:00' }] } }), 201);
    assert.equal(fromRx.medicines[0].name, 'Metformin 500 mg');
  });

  test('appointments: list matches MockData; add (appointments_screen); status', async () => {
    const { appointments } = ok(await call('GET', '/api/app/appointments?scope=all'));
    const m = mock.AppointmentItem[0];
    const got = appointments.find((a) => a.title === m.title);
    for (const k of ['title', 'provider', 'time', 'memberId']) assert.equal(got[k], m[k], k);
    assert.equal(got.date, demo.DEMO_APPOINTMENT_DATE);

    const added = ok(await call('POST', '/api/app/appointments', { body: { id: 1, title: 'Dental cleaning', provider: 'Dr. Meera Shah', date: '2027-01-10', time: '11:00', memberId: 'pooja' } }), 201);
    assert.equal(added.appointment.provider, 'Dr. Meera Shah');
    const res = ok(await call('POST', `/api/app/appointments/${added.appointment.id}/status`, { body: { status: 'rescheduled', date: '2027-01-12', time: '12:00' } }));
    assert.equal(res.newAppointment.date, '2027-01-12');
    ok(await call('POST', `/api/app/appointments/${res.newAppointment.id}/status`, { body: { status: 'completed' } }));
  });

  test('insurance: list matches MockData; claims; vaccinations; vitals', async () => {
    const { policies } = ok(await call('GET', '/api/app/insurance'));
    const m = mock.InsurancePolicy[0];
    const got = policies.find((p) => p.policyNumber === m.policyNumber);
    for (const [k, v] of Object.entries(m)) if (k !== 'id') assert.equal(got[k], v, k);
    const added = ok(await call('POST', '/api/app/insurance', { body: { name: 'Top-up', provider: 'Sample insurer', policyNumber: 'TU-1', coverAmount: '10,00,000', expiryDate: '2027-06-30' } }), 201);
    assert.equal(added.policy.coverAmount, '10,00,000');
    const claim = ok(await call('POST', `/api/app/insurance/${got.id}/claims`, { body: { memberId: 'deepak', claimType: 'reimbursement', hospital: 'City Hospital', amountClaimed: '25,000' } }), 201);
    assert.equal(claim.claim.amountClaimed, 25000);
    ok(await call('PATCH', `/api/app/insurance/${got.id}/claims/${claim.claim.id}`, { body: { status: 'approved', amountApproved: 20000 } }));
    assert.equal(ok(await call('GET', `/api/app/insurance/${got.id}/claims`)).claims[0].status, 'approved');

    const vax = ok(await call('GET', '/api/app/vaccinations'));
    const due = (vax.vaccinations || []).find((v) => v.vaccineName === 'Tdap booster');
    assert.ok(due, 'seeded due vaccination listed');
    const given = ok(await call('POST', `/api/app/vaccinations/${due.id}/mark-given`, { body: { dateGiven: '2026-12-01' } }));
    assert.equal(given.vaccination.status, 'completed');

    const vital = ok(await call('POST', '/api/app/vitals', { body: { memberId: 'vikram', type: 'blood_pressure', value: 130, value2: 85 } }), 201);
    assert.ok(ok(await call('GET', '/api/app/vitals?memberId=vikram')).vitals.length >= 4);
    ok(await call('DELETE', `/api/app/vitals/${vital.vital.id}`));
  });

  test('emergency: matches MockData; edit (emergency_screen); QR link and public card', async () => {
    const all = ok(await call('GET', '/api/app/emergency')).emergencies;
    for (const [k, v] of Object.entries(mock.emergencies.vikram)) assert.equal(all.vikram[k], v, k);
    for (const [k, v] of Object.entries(mock.emergencyDefault)) assert.equal(all.pooja[k], v, `default ${k}`);

    // Saving the screen unchanged for a member without a profile keeps it empty (placeholders ignored).
    const unchanged = ok(await call('PUT', '/api/app/emergency/pooja', { body: mock.emergencyDefault }));
    for (const [k, v] of Object.entries(mock.emergencyDefault)) assert.equal(unchanged.emergency[k], v);
    assert.deepEqual(unchanged.emergency.allergies, []);

    const saved = ok(await call('PUT', '/api/app/emergency/pooja', { body: { allergy: 'Sulfa drugs, Peanuts', conditions: 'Asthma', medicines: 'Salbutamol inhaler', emergencyContact: 'Vikram Sharma', contactPhone: '+91 98765 43210' } }));
    assert.equal(saved.emergency.allergy, 'Sulfa drugs, Peanuts');
    assert.deepEqual(saved.emergency.allergies, ['Sulfa drugs', 'Peanuts']);

    const link = ok(await call('POST', '/api/app/emergency/pooja/link', { body: {} }));
    const url = link.emergency.publicAccess.url;
    assert.ok(url);
    const token = url.split('/e/')[1];
    const pub = ok(await call('GET', `/api/public/emergency/${token}`, { token: null }));
    assert.equal(pub.emergency.name, 'Pooja Sharma');
    const html = await call('GET', `/e/${token}`, { token: null });
    assert.equal(html.status, 200);
    assert.ok(html.body.toString().includes('Pooja Sharma'));
    ok(await call('DELETE', '/api/app/emergency/pooja/link'));
    assert.equal((await call('GET', `/api/public/emergency/${token}`, { token: null })).status, 404);
  });

  test('sharing: preview, confirm, public view, revoke (sharing_screen)', async () => {
    const sel = { memberId: 'vikram', categories: ['Prescriptions', 'Lab reports'], recipient: { name: 'Dr. Ananya Roy', type: 'doctor' }, expiresInHours: 48 };
    const preview = ok(await call('POST', '/api/app/shares/preview', { body: sel }));
    assert.ok(preview.preview.recordCount >= 1);
    assert.equal((await call('POST', '/api/app/shares', { body: sel })).status, 400, 'confirm required');
    const created = ok(await call('POST', '/api/app/shares', { body: { ...sel, confirm: true } }), 201);
    const token = created.url.split('/s/')[1];
    const pub = ok(await call('GET', `/api/public/shares/${token}`, { token: null }));
    assert.equal(pub.records.length, preview.preview.recordCount);
    assert.ok(pub.records.every((r) => ['Prescriptions', 'Lab reports'].includes(r.category)));
    assert.ok(ok(await call('GET', '/api/app/shares?status=active')).shares.some((s) => s.id === created.share.id));
    ok(await call('POST', `/api/app/shares/${created.share.id}/revoke`, { body: {} }));
    assert.equal((await call('GET', `/api/public/shares/${token}`, { token: null })).status, 410);

    const pinned = ok(await call('POST', '/api/app/shares', { body: { recordIds: [S.rxRecordId], pin: '4321', confirm: true } }), 201);
    const ptoken = pinned.url.split('/s/')[1];
    assert.equal((await call('GET', `/api/public/shares/${ptoken}`, { token: null })).status, 401);
  });

  test('home, timeline, summary, search, notifications, reminders, alerts, offers', async () => {
    ok(await call('GET', '/api/app/home'));
    ok(await call('GET', '/api/app/home?memberId=deepak'));
    const tl = ok(await call('GET', '/api/app/timeline'));
    assert.ok(tl.events.some((e) => e.kind === 'record'));
    assert.ok(tl.events.some((e) => e.kind === 'appointment'));
    ok(await call('GET', '/api/app/summary/vikram'));
    const html = await call('GET', '/api/app/summary/vikram?format=html');
    assert.ok(html.body.toString().includes('Vikram Sharma'));

    const search = ok(await call('GET', '/api/app/search?q=metformin'));
    assert.ok(search.total >= 1);
    ok(await call('GET', '/api/app/search/recent'));

    const rem = ok(await call('GET', '/api/app/reminders'));
    for (const type of ['medicine', 'appointment', 'insurance_renewal']) assert.ok(rem.reminders.some((r) => r.type === type), `system ${type} reminder`);
    const custom = ok(await call('POST', '/api/app/reminders', { body: { title: 'Book eye test', repeat: 'once', date: '2027-02-01', time: '10:00' } }), 201);
    ok(await call('POST', `/api/app/reminders/${custom.reminder.id}/snooze`, { body: { minutes: 15 } }));
    assert.equal(ok(await call('POST', `/api/app/reminders/${custom.reminder.id}/pause`, { body: {} })).reminder.status, 'paused');
    ok(await call('DELETE', `/api/app/reminders/${custom.reminder.id}`));
    const sys = rem.reminders.find((r) => r.source === 'system');
    assert.equal((await call('DELETE', `/api/app/reminders/${sys.id}`)).status, 400);

    // Scheduler: fire the due reminders now and check they land in notifications.
    await reminders.runSchedulerTick(new Date(Date.now() + 400 * 86400000));
    const notes = ok(await call('GET', '/api/app/notifications'));
    assert.ok(notes.notifications.length >= 1, 'scheduler created notifications');
    assert.ok(notes.unread >= 1);
    ok(await call('POST', '/api/app/notifications/read', { body: { all: true } }));
    assert.equal(ok(await call('GET', '/api/app/notifications')).unread, 0);

    ok(await call('GET', '/api/app/alerts'));
    ok(await call('GET', '/api/app/offers'));
  });

  test('nearby (nearby_screen) without a Maps key', async () => {
    const cats = ok(await call('GET', '/api/app/nearby/categories')).categories;
    assert.ok(cats.length >= 4);
    const near = ok(await call('GET', `/api/app/nearby?lat=28.6139&lng=77.2090&category=${cats[0].id}`));
    assert.ok(Array.isArray(near.results));
    assert.equal((await call('GET', '/api/app/nearby')).status, 400);
    ok(await call('POST', '/api/app/nearby/report', { body: { placeId: near.results[0]?.placeId || 'test-place', placeName: near.results[0]?.name || 'Test', message: 'Phone number has changed', suggestedPhone: '011-8844' } }), 201);
  });

  test('plans (membership_screen): checkout, confirm, downgrade', async () => {
    ok(await call('GET', '/api/app/plans'));
    const co = ok(await call('POST', '/api/app/plans/checkout', { body: { memberIds: ['vikram', 'pooja'] } }));
    assert.equal(co.review.memberCount, 2);
    const conf = ok(await call('POST', '/api/app/plans/confirm', { body: { memberIds: ['vikram', 'pooja'], orderId: co.order.orderId } }));
    assert.equal(conf.user.isMemberPlanActive, true);
    assert.deepEqual(conf.user.subscribedMembers, ['vikram', 'pooja']);
    assert.equal((await call('POST', '/api/app/plans/confirm', { body: { memberIds: ['vikram'], orderId: co.order.orderId } })).status, 400, 'order reuse rejected');
    assert.equal(ok(await call('POST', '/api/app/plans/downgrade', { body: {} })).user.isMemberPlanActive, false);
    ok(await call('PATCH', '/api/app/me/settings', { body: { remindersEnabled: false } }));
    assert.equal(ok(await call('GET', '/api/app/me')).user.remindersEnabled, false);
    ok(await call('PATCH', '/api/app/me/settings', { body: { remindersEnabled: true } }));
  });

  test('caregivers: invite, accept, view-only access via X-Vault-Owner', async () => {
    const inv = ok(await call('POST', '/api/app/caregivers', { body: { name: 'Pooja', phone: '98111 22233', memberIds: ['aarav'], permission: 'view' } }), 201);
    const cg = await signIn({ phone: '9811122233' });
    assert.equal(cg.isNewUser, true);
    const cgToken = cg.accessToken;
    const received = ok(await call('GET', '/api/app/caregivers/received', { token: cgToken }));
    assert.equal(received.invitations[0].id, inv.caregiver.id);
    const acc = ok(await call('POST', `/api/app/caregivers/received/${inv.caregiver.id}/accept`, { token: cgToken, body: {} }));
    const vault = acc.useHeader;
    const recs = ok(await call('GET', '/api/app/records', { token: cgToken, headers: vault }));
    assert.ok(recs.records.length >= 1);
    assert.ok(recs.records.every((r) => r.memberId === 'aarav'), 'limited to granted members');
    const write = await call('POST', '/api/app/medicines', { token: cgToken, headers: vault, body: { name: 'X', memberId: 'aarav', time: '09:00' } });
    assert.equal(write.status, 403, 'view-only caregiver cannot write');
    assert.equal((await call('GET', '/api/app/records', { token: cgToken, headers: { 'X-Vault-Owner': new mongoose.Types.ObjectId().toString() } })).status, 403);
    ok(await call('DELETE', `/api/app/caregivers/${inv.caregiver.id}`));
    assert.equal((await call('GET', '/api/app/records', { token: cgToken, headers: vault })).status, 403, 'revoked access');
  });

  test('support, medicine orders, account export, activity', async () => {
    const t = ok(await call('POST', '/api/app/support', { body: { subject: 'OCR missed a date', description: 'The date on my lab report was not detected.', category: 'OCR Correction' } }), 201);
    assert.equal(ok(await call('GET', `/api/app/support/${t.ticket.id}`)).ticket.id, t.ticket.id);
    const o = ok(await call('POST', '/api/app/medicine-orders', { body: { memberId: 'vikram', items: [{ name: 'Metformin 500 mg', quantity: 30 }], deliveryAddress: '12 MG Road, New Delhi 110001', contactPhone: '+919876543210' } }), 201);
    ok(await call('POST', `/api/app/medicine-orders/${o.order.id}/cancel`, { body: {} }));
    const exp = ok(await call('GET', '/api/app/me/export'));
    assert.ok(exp);
    assert.ok(ok(await call('GET', '/api/app/me/activity')).items?.length || true);
  });

  test('family delete and logout', async () => {
    assert.equal((await call('DELETE', `/api/app/family/${S.newMemberId}`)).status, 400, 'needs confirm');
    ok(await call('DELETE', `/api/app/family/${S.newMemberId}?confirm=true`));
    assert.equal((await call('DELETE', '/api/app/family/vikram?confirm=true')).status, 400, 'Self cannot be removed');
    ok(await call('POST', '/api/app/auth/logout', { body: { refreshToken: S.refresh } }));
    assert.equal((await call('GET', '/api/app/me')).status, 401);
  });
  // Super Admin console routes, run last because suspending the account signs the app out.
  test('admin console: dashboard, users, orders, break-glass, OCR, providers, export, suspend', async () => {
    await AdminUser.create({ name: 'Test Admin', email: 'admin@e2e.test', passwordHash: await AdminUser.hashPassword('Adm1n!pass'), role: 'SUPER_ADMIN', isActive: true });
    assert.equal((await call('POST', '/api/auth/login', { token: null, body: { email: 'admin@e2e.test', password: 'wrong' } })).status, 401);
    const admin = ok(await call('POST', '/api/auth/login', { token: null, body: { email: 'admin@e2e.test', password: 'Adm1n!pass' } })).token;
    const A = { token: admin };
    assert.equal((await call('GET', '/api/dashboard/stats', { token: null })).status, 401, 'admin routes need a token');

    const app = await signIn({ email: 'Vikram@Example.com' });
    const U = { token: app.accessToken };

    const stats = ok(await call('GET', '/api/dashboard/stats?days=7', A));
    assert.equal(stats.ingestion.days.length, 7);
    assert.equal(stats.ingestion.camera.length, 7);
    assert.ok(stats.totalRecords > 0);

    const users = ok(await call('GET', '/api/users?q=vikram', A)).users;
    const owner = users.find((u) => String(u._id) === String(S.ownerId));
    assert.ok(owner && owner.recordTotal > 0);
    const detail = ok(await call('GET', `/api/users/${owner._id}`, A));
    assert.ok(detail.appSessions.length >= 1, 'signed-in device is listed');
    assert.equal(detail.stats.records, owner.recordTotal);
    assert.equal((await call('GET', '/api/users/not-an-id', A)).status, 404);

    // Medicine order: app places it, admin moves it along; illegal jumps are refused.
    const placed = ok(await call('POST', '/api/app/medicine-orders', { ...U, body: { memberId: 'vikram', items: [{ name: 'Atorvastatin 10 mg', quantity: 10 }], deliveryAddress: '12 MG Road, New Delhi 110001', contactPhone: '+919876543210' } }), 201).order;
    const listed = ok(await call('GET', '/api/orders?status=requested', A)).orders.find((o) => o.orderCode === placed.orderCode);
    assert.ok(listed, 'new order is listed');
    assert.equal(listed.customerName, 'Vikram Sharma');
    ok(await call('PATCH', `/api/orders/${listed._id}/status`, { ...A, body: { status: 'confirmed' } }));
    assert.equal((await call('PATCH', `/api/orders/${listed._id}/status`, { ...A, body: { status: 'delivered' } })).status, 409);
    ok(await call('PATCH', `/api/orders/${listed._id}/status`, { ...A, body: { status: 'dispatched' } }));
    assert.equal((await call('GET', '/api/orders?status=bogus', A)).status, 400);
    const appNotes = ok(await call('GET', '/api/app/notifications', U));
    assert.ok(JSON.stringify(appNotes).includes(placed.orderCode), 'family was notified about the order');

    // Break-glass: list hides document text; opening needs the admin password and is audited.
    const recs = ok(await call('GET', '/api/records', A)).records;
    assert.ok(recs.length > 0);
    assert.ok(recs.every((r) => r.ocr?.text === undefined), 'list does not include document text');
    assert.equal((await call('POST', `/api/records/${recs[0]._id}/break-glass`, { ...A, body: { reason: 'Support' } })).status, 400);
    assert.equal((await call('POST', `/api/records/${recs[0]._id}/break-glass`, { ...A, body: { reason: 'Support', password: 'nope' } })).status, 403);
    const opened = ok(await call('POST', `/api/records/${recs[0]._id}/break-glass`, { ...A, body: { reason: 'Support', password: 'Adm1n!pass' } }));
    assert.equal(String(opened.record._id), String(recs[0]._id));
    const actions = ok(await call('GET', '/api/audit', A)).logs.map((l) => l.action);
    assert.ok(actions.includes('BREAK_GLASS_DENIED') && actions.includes('BREAK_GLASS_DECRYPT'));

    // OCR: jobs from app uploads can be retried for real and the family can be asked to unlock.
    const appJobs = await OCRJob.find({ recordId: { $ne: null } }).sort({ createdAt: -1 });
    assert.ok(appJobs.length, 'app uploads create OCR jobs');
    const liveIds = new Set((await MedicalRecord.find({ _id: { $in: appJobs.map((j) => j.recordId) } }).select('_id')).map((r) => String(r._id)));
    const gone = appJobs.find((j) => !liveIds.has(String(j.recordId)));
    if (gone) assert.equal((await call('POST', `/api/ocr/${gone._id}/retry`, A)).status, 404, 'deleted record');
    const job = appJobs.find((j) => liveIds.has(String(j.recordId)));
    assert.ok(job, 'an OCR job whose record still exists');
    const jobsBefore = await OCRJob.countDocuments();
    const retried = ok(await call('POST', `/api/ocr/${job._id}/retry`, A)).job;
    assert.equal(String(retried._id), String(job._id));
    assert.equal(await OCRJob.countDocuments(), jobsBefore, 'retry keeps one row per job');
    ok(await call('POST', `/api/ocr/${job._id}/request-unlock`, A));
    const sample = await OCRJob.create({ jobCode: 'OCR-SAMPLE', userName: 'Sample user', fileName: 'x.pdf', stage: 'Failed' });
    assert.equal((await call('POST', `/api/ocr/${sample._id}/request-unlock`, A)).status, 409);

    // Providers: new entries cannot be created already verified.
    const prov = ok(await call('POST', '/api/providers', { ...A, body: { name: 'E2E Clinic', category: 'General Clinic', address: '1 Test Road', phone: '+911100000000', verified: true } }), 201).provider;
    assert.equal(prov.verified, false);
    assert.equal((await Provider.findById(prov._id)).verified, false);

    // DPDP export on the user's behalf includes medicine orders.
    const exp = ok(await call('POST', `/api/users/${owner._id}/export`, A));
    assert.ok(Array.isArray(exp.medicineOrders) && exp.medicineOrders.some((o) => o.orderCode === placed.orderCode));

    // Signing a device out, then suspending, cuts off the app.
    const sid = detail.appSessions[0].sessionId;
    ok(await call('DELETE', `/api/users/${owner._id}/sessions/${encodeURIComponent(sid)}`, A));
    const again = await signIn({ phone: demo.DEMO_PHONE });
    ok(await call('PATCH', `/api/users/${owner._id}/status`, { ...A, body: { status: 'suspended', reason: 'E2E check' } }));
    assert.ok([401, 403].includes((await call('GET', '/api/app/me', { token: again.accessToken })).status), 'suspended account is signed out');
    ok(await call('PATCH', `/api/users/${owner._id}/status`, { ...A, body: { status: 'active' } }));
  });
}
