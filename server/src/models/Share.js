import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// A user-created, time-limited share of selected records (doc M14). Only a hash of the link token is stored.
const shareSchema = new mongoose.Schema(
  {
    ownerId: { type: ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, default: '' },
    recordIds: [{ type: ObjectId, ref: 'MedicalRecord' }],
    categories: { type: [String], default: [] },
    includeSummary: { type: Boolean, default: false },
    recipient: {
      name: { type: String, default: '' },
      type: { type: String, enum: ['doctor', 'hospital', 'caregiver', 'family', 'other'], default: 'doctor' },
      contact: { type: String, default: '' },
    },
    purpose: { type: String, default: '' },
    tokenHash: { type: String, required: true, unique: true },
    tokenHint: { type: String, default: '' },
    pinHash: { type: String, default: '' },
    allowDownload: { type: Boolean, default: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    accessCount: { type: Number, default: 0 },
    lastAccessedAt: { type: Date, default: null },
    expiryNoticeSentAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export const Share = mongoose.model('Share', shareSchema);
