import mongoose from 'mongoose';

const vaccinationSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, required: true },
    vaccineName: { type: String, required: true, trim: true },
    doseNumber: { type: Number, default: 1 },
    totalDoses: { type: Number, default: null },
    dateGiven: { type: String, default: '' }, // YYYY-MM-DD; empty = not yet given
    dueDate: { type: String, default: '' },
    provider: { type: String, default: '' },
    batchNumber: { type: String, default: '' },
    recordId: { type: mongoose.Schema.Types.ObjectId, ref: 'MedicalRecord', default: null },
    category: { type: String, enum: ['vaccination', 'preventive_check'], default: 'vaccination' },
    reminderEnabled: { type: Boolean, default: true },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);
vaccinationSchema.index({ ownerId: 1, memberId: 1, dueDate: 1 });

export const Vaccination = mongoose.model('Vaccination', vaccinationSchema);
