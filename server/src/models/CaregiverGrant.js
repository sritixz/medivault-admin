import mongoose from 'mongoose';

// Lets a vault owner give another MediVault account view or manage access to chosen family members.
const caregiverGrantSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    invite: {
      name: { type: String, default: '' },
      email: { type: String, lowercase: true, trim: true, default: '' },
      phoneE164: { type: String, default: '' },
    },
    granteeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    memberIds: { type: [String], default: [] }, // empty = all members
    permission: { type: String, enum: ['view', 'manage'], default: 'view' },
    status: { type: String, enum: ['pending', 'active', 'declined', 'revoked'], default: 'pending' },
    acceptedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export const CaregiverGrant = mongoose.model('CaregiverGrant', caregiverGrantSchema);
