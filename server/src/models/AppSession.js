import mongoose from 'mongoose';

// One row per signed-in device. The refresh token is stored only as a SHA-256 hash.
const appSessionSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    refreshTokenHash: { type: String, required: true, index: true },
    device: {
      name: { type: String, default: 'Unknown device' },
      platform: { type: String, enum: ['android', 'ios', 'web', 'other'], default: 'other' },
      appVersion: { type: String, default: '' },
      deviceId: { type: String, default: '' },
    },
    pushToken: { type: String, default: '' },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
    lastActiveAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokeReason: { type: String, default: '' },
  },
  { timestamps: true }
);

export const AppSession = mongoose.model('AppSession', appSessionSchema);
