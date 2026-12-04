import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const MEDICINE_FREQUENCIES = [
  'once_daily',
  'twice_daily',
  'thrice_daily',
  'four_times_daily',
  'every_x_hours',
  'weekly',
  'as_needed',
  'custom',
];

// Kept separate from the prescription record it may come from (doc M08).
const medicineSchema = new mongoose.Schema(
  {
    ownerId: { type: ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, required: true },
    name: { type: String, required: true, trim: true }, // e.g. "Metformin 500 mg"
    strength: { type: String, default: '' },
    form: { type: String, default: '' }, // tablet, capsule, syrup, injection...
    dose: { type: String, default: '' }, // free-text instructions shown in the app ("1 tablet · After lunch")
    dosageAmount: { type: Number, default: 1 }, // units consumed per intake (for stock tracking)
    frequency: { type: String, enum: MEDICINE_FREQUENCIES, default: 'once_daily' },
    intervalHours: { type: Number, default: null },
    times: { type: [String], default: [] }, // HH:mm local
    daysOfWeek: { type: [Number], default: [] }, // 0=Sun, for weekly
    foodTiming: { type: String, enum: ['before_food', 'after_food', 'with_food', 'empty_stomach', 'any', ''], default: '' },
    startDate: { type: String, required: true },
    endDate: { type: String, default: '' },
    status: { type: String, enum: ['active', 'completed', 'stopped'], default: 'active' },
    stoppedReason: { type: String, default: '' },
    remindersEnabled: { type: Boolean, default: true },
    stock: {
      quantity: { type: Number, default: null },
      refillThreshold: { type: Number, default: 5 },
      refillAlertSentAt: { type: Date, default: null },
    },
    prescriptionRecordId: { type: ObjectId, ref: 'MedicalRecord', default: null },
    prescribedBy: { type: String, default: '' },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);
medicineSchema.index({ ownerId: 1, memberId: 1, status: 1 });

const doseLogSchema = new mongoose.Schema(
  {
    ownerId: { type: ObjectId, ref: 'User', required: true, index: true },
    medicineId: { type: ObjectId, ref: 'Medicine', required: true },
    memberId: { type: String, required: true },
    scheduledDate: { type: String, required: true }, // local YYYY-MM-DD
    scheduledTime: { type: String, required: true }, // local HH:mm
    scheduledAt: { type: Date, required: true },
    status: { type: String, enum: ['taken', 'skipped', 'missed'], required: true },
    loggedAt: { type: Date, default: Date.now },
    note: { type: String, default: '' },
  },
  { timestamps: true }
);
doseLogSchema.index({ medicineId: 1, scheduledDate: 1, scheduledTime: 1 }, { unique: true });

export const Medicine = mongoose.model('Medicine', medicineSchema);
export const DoseLog = mongoose.model('DoseLog', doseLogSchema);
