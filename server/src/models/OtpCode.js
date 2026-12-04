import mongoose from 'mongoose';

// Each issued one-time code. Documents are removed by a TTL index one hour after creation,
// which also bounds the "codes sent in the last hour" rate-limit window.
const otpCodeSchema = new mongoose.Schema(
  {
    channel: { type: String, enum: ['email', 'sms'], required: true },
    target: { type: String, required: true, index: true }, // normalised email or E.164 phone
    purpose: { type: String, enum: ['login', 'verify_contact'], default: 'login' },
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    consumedAt: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now, expires: 3600 },
  },
  { versionKey: false }
);

export const OtpCode = mongoose.model('OtpCode', otpCodeSchema);
