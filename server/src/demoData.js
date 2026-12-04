// Demo family for the mobile app: the same data as the Flutter app's lib/core/data/mock_data.dart.
// Used by the seeder (npm run seed) and by test/contract.test.js, which serializes it and compares
// the result with mock_data.dart field by field.
import { zonedToUtc } from './lib/time.js';

export const DEMO_EMAIL = 'vikram@example.com';
export const DEMO_PHONE = '+919876543210';

export const demoMembers = () => [
  { memberId: 'vikram', name: 'Vikram Sharma', shortName: 'Vikram', relation: 'Self', isSelf: true, age: 40, bloodGroup: 'B+', initials: 'VS', color: 'mint', allergies: ['Penicillin'], conditions: ['Type 2 diabetes'], emergencyQrActive: false },
  { memberId: 'pooja', name: 'Pooja Sharma', shortName: 'Pooja', relation: 'Wife', age: 37, bloodGroup: 'O+', initials: 'PS', color: 'peach' },
  { memberId: 'aarav', name: 'Aarav Sharma', shortName: 'Aarav', relation: 'Son', age: 8, bloodGroup: 'B+', initials: 'AS', color: 'blue' },
  { memberId: 'deepak', name: 'Deepak Sharma', shortName: 'Deepak', relation: 'Father', age: 68, bloodGroup: 'B+', initials: 'DS', color: 'lilac' },
];

const MEMBER_NAMES = { vikram: ['Vikram Sharma', 'Self'], pooja: ['Pooja Sharma', 'Wife'], aarav: ['Aarav Sharma', 'Son'], deepak: ['Deepak Sharma', 'Father'] };

const rec = (userId, code, memberId, fields) => ({
  recordCode: code,
  userId,
  memberId,
  memberName: MEMBER_NAMES[memberId][0],
  memberRelation: MEMBER_NAMES[memberId][1],
  // Metadata-only demo records: there are no seeded files to download.
  fileType: 'NONE',
  uploadSource: 'manual',
  ...fields,
});

export const demoRecords = (userId) => [
  rec(userId, 'REC-1001', 'vikram', { title: 'General physician prescription', category: 'Prescriptions', provider: 'Dr. Ananya Roy', doctor: 'Dr. Ananya Roy', recordDate: '2026-11-02', notes: 'Follow-up prescription. Review medicines with your doctor.' }),
  rec(userId, 'REC-1002', 'vikram', {
    title: 'Complete blood count',
    category: 'Lab reports',
    provider: 'City Diagnostics',
    lab: 'City Diagnostics',
    recordDate: '2026-10-28',
    notes: 'Sample report. Results belong in the attached document.',
    labResults: [
      { testName: 'Hemoglobin', value: '13.5', numericValue: 13.5, unit: 'g/dL', referenceRange: '13.0-17.0', flag: 'normal' },
      { testName: 'Fasting Blood Sugar', value: '118', numericValue: 118, unit: 'mg/dL', referenceRange: '70-100', flag: 'high' },
    ],
  }),
  rec(userId, 'REC-1003', 'pooja', { title: 'Dental consultation notes', category: 'Dental', provider: 'Dr. Meera Shah', doctor: 'Dr. Meera Shah', recordDate: '2026-10-25', notes: 'Routine dental consultation and follow-up notes.' }),
  rec(userId, 'REC-1004', 'aarav', { title: 'Influenza vaccination record', category: 'Vaccinations', provider: 'Family Health Clinic', facility: 'Family Health Clinic', recordDate: '2026-10-20', notes: 'Sample vaccination entry. Confirm dates against original record.' }),
  rec(userId, 'REC-1005', 'deepak', { title: 'Knee X-ray report', category: 'Radiology & imaging', provider: 'City Imaging Centre', facility: 'City Imaging Centre', recordDate: '2026-10-18', notes: 'Radiology report and consultation notes.' }),
  rec(userId, 'REC-1006', 'pooja', { title: 'Annual health checkup', category: 'Lab reports', provider: 'City Diagnostics', lab: 'City Diagnostics', recordDate: '2026-10-15', notes: 'Annual health test record.' }),
];

export const demoMedicines = (ownerId) => [
  { ownerId, memberId: 'vikram', name: 'Metformin 500 mg', dose: '1 tablet · After lunch', times: ['14:00'], frequency: 'once_daily', foodTiming: 'after_food', startDate: '2026-11-02', stock: { quantity: 30, refillThreshold: 5 }, prescribedBy: 'Dr. Ananya Roy' },
  { ownerId, memberId: 'deepak', name: 'Vitamin D supplement', dose: 'As prescribed · After breakfast', times: ['09:00'], frequency: 'once_daily', foodTiming: 'after_food', startDate: '2026-10-18' },
];

// The Flutter mock dates this appointment 2026-11-10; the seed moves it into the future so it shows
// as upcoming on the home screen. Every other field matches.
export const DEMO_APPOINTMENT_DATE = '2026-12-20';
export const demoAppointments = (ownerId) => [
  { ownerId, memberId: 'vikram', title: 'Annual health review', provider: 'Dr. Ananya Roy', doctor: 'Dr. Ananya Roy', date: DEMO_APPOINTMENT_DATE, time: '10:30', startAt: zonedToUtc(DEMO_APPOINTMENT_DATE, '10:30', 'Asia/Kolkata'), statusHistory: [{ status: 'scheduled', note: 'Seeded' }] },
];

export const demoPolicies = (ownerId) => [
  { ownerId, name: 'Family health policy', provider: 'Sample insurer', policyNumber: 'MV-DEMO-2026', sumInsured: 500000, startDate: '2026-04-01', expiryDate: '2027-03-31', renewalDate: '2027-03-31', coveredMemberIds: ['vikram', 'pooja', 'aarav', 'deepak'], policyHolder: 'Vikram Sharma', tpa: { name: 'Sample TPA', phone: '1800-000-000' } },
];

export const demoEmergencyProfiles = (ownerId) => [
  { ownerId, memberId: 'vikram', allergies: ['Penicillin'], conditions: ['Type 2 diabetes'], criticalMedicines: ['Metformin 500 mg'], contacts: [{ name: 'Pooja Sharma', relation: 'Wife', phone: '+91 98765 43210' }] },
];

export const demoVaccinations = (ownerId) => [
  { ownerId, memberId: 'aarav', vaccineName: 'Influenza', doseNumber: 1, dateGiven: '2026-10-20', provider: 'Family Health Clinic' },
  { ownerId, memberId: 'aarav', vaccineName: 'Tdap booster', doseNumber: 1, dueDate: '2027-01-15' },
];

export const demoVitals = (ownerId) => [
  { ownerId, memberId: 'vikram', type: 'blood_pressure', value: 124, value2: 82, unit: 'mmHg' },
  { ownerId, memberId: 'vikram', type: 'blood_sugar_fasting', value: 118, unit: 'mg/dL' },
  { ownerId, memberId: 'vikram', type: 'pulse', value: 72, unit: 'bpm' },
];
