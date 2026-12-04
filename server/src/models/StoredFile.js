import mongoose from 'mongoose';

// Metadata for an uploaded file. Bytes live in the storage driver (local disk or S3),
// encrypted with AES-256-GCM; the original upload is never modified.
const storedFileSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    purpose: {
      type: String,
      enum: ['record_page', 'profile_photo', 'member_photo', 'insurance_document', 'claim_document'],
      required: true,
    },
    recordId: { type: mongoose.Schema.Types.ObjectId, ref: 'MedicalRecord', default: null, index: true },
    originalName: { type: String, default: 'file' },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    sha256: { type: String, required: true },
    driver: { type: String, enum: ['local', 's3'], required: true },
    storageKey: { type: String, required: true },
    encryption: {
      alg: { type: String, default: 'aes-256-gcm' },
      iv: { type: String, default: '' },
      tag: { type: String, default: '' },
    },
  },
  { timestamps: true }
);

export const StoredFile = mongoose.model('StoredFile', storedFileSchema);
