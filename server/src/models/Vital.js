import mongoose from 'mongoose';

export const VITAL_TYPES = {
  blood_pressure: { unit: 'mmHg', label: 'Blood pressure' },
  blood_sugar_fasting: { unit: 'mg/dL', label: 'Fasting sugar' },
  blood_sugar_pp: { unit: 'mg/dL', label: 'Post-meal sugar' },
  blood_sugar_random: { unit: 'mg/dL', label: 'Random sugar' },
  pulse: { unit: 'bpm', label: 'Resting pulse' },
  weight: { unit: 'kg', label: 'Weight' },
  temperature: { unit: '°F', label: 'Temperature' },
  spo2: { unit: '%', label: 'SpO2' },
  hba1c: { unit: '%', label: 'HbA1c' },
};

// Self-recorded readings shown on the home "Health history" cards.
const vitalSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, required: true },
    type: { type: String, enum: Object.keys(VITAL_TYPES), required: true },
    value: { type: Number, required: true }, // systolic for blood pressure
    value2: { type: Number, default: null }, // diastolic for blood pressure
    unit: { type: String, default: '' },
    measuredAt: { type: Date, default: Date.now },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);
vitalSchema.index({ ownerId: 1, memberId: 1, type: 1, measuredAt: -1 });

export const Vital = mongoose.model('Vital', vitalSchema);
