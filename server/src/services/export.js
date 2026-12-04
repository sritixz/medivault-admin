// Builds the DPDP "copy of my data" export for one account. Used by the app (GET /api/app/me/export)
// and by the admin panel (POST /api/users/:id/export).
import { MedicalRecord } from '../models/MedicalRecord.js';
import { Medicine, DoseLog } from '../models/Medicine.js';
import { Appointment } from '../models/Appointment.js';
import { Vaccination } from '../models/Vaccination.js';
import { InsurancePolicy, InsuranceClaim } from '../models/Insurance.js';
import { EmergencyProfile } from '../models/EmergencyProfile.js';
import { Share } from '../models/Share.js';
import { Reminder } from '../models/Reminder.js';
import { Vital } from '../models/Vital.js';
import { StoredFile } from '../models/StoredFile.js';
import { MedicineOrder } from '../models/MedicineOrder.js';

/** @param user a User document or lean object */
export async function buildUserExport(user) {
  const ownerId = user._id;
  const [records, medicines, doseLogs, appointments, vaccinations, policies, claims, emergencies, shares, reminders, vitals, files, medicineOrders] =
    await Promise.all([
      MedicalRecord.find({ userId: ownerId }).select('-ocr.text').lean(),
      Medicine.find({ ownerId }).lean(),
      DoseLog.find({ ownerId }).lean(),
      Appointment.find({ ownerId }).lean(),
      Vaccination.find({ ownerId }).lean(),
      InsurancePolicy.find({ ownerId }).lean(),
      InsuranceClaim.find({ ownerId }).lean(),
      EmergencyProfile.find({ ownerId }).select('-publicAccess.token').lean(),
      Share.find({ ownerId }).select('-tokenHash -pinHash').lean(),
      Reminder.find({ ownerId }).lean(),
      Vital.find({ ownerId }).lean(),
      StoredFile.find({ ownerId }).select('originalName mimeType sizeBytes purpose recordId createdAt').lean(),
      MedicineOrder.find({ ownerId }).lean(),
    ]);
  const account = typeof user.toObject === 'function' ? user.toObject() : { ...user };
  delete account.sessions;
  return {
    exportedAt: new Date().toISOString(),
    format: 'medivault-export-v1',
    note: 'Documents are listed in "files"; download each from the app (Record > Download). OCR text is excluded to keep the file small.',
    account,
    records,
    medicines,
    doseLogs,
    appointments,
    vaccinations,
    insurancePolicies: policies,
    insuranceClaims: claims,
    emergencyProfiles: emergencies,
    shares,
    reminders,
    vitals,
    medicineOrders,
    files,
  };
}
