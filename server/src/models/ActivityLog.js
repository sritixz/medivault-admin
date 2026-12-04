import mongoose from 'mongoose';

// User-facing access and sharing log (doc M21). Admin actions stay in AuditLog.
const activityLogSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    actor: {
      type: { type: String, enum: ['user', 'caregiver', 'share_link', 'emergency_link', 'system'], default: 'user' },
      userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      label: { type: String, default: '' },
    },
    action: { type: String, required: true },
    entityType: { type: String, default: '' },
    entityId: { type: String, default: '' },
    summary: { type: String, default: '' },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
activityLogSchema.index({ ownerId: 1, createdAt: -1 });

export const ActivityLog = mongoose.model('ActivityLog', activityLogSchema);
