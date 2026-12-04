import mongoose from 'mongoose';

const notificationSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, default: '' },
    type: { type: String, required: true }, // medicine, appointment, vaccination, insurance_renewal, refill, share, record, advisory, offer, system
    priority: { type: String, enum: ['critical', 'normal', 'promotional'], default: 'normal' },
    // Full text, shown inside the app after sign-in.
    title: { type: String, required: true },
    body: { type: String, default: '' },
    // Lock-screen-safe text actually sent through push.
    pushTitle: { type: String, default: '' },
    pushBody: { type: String, default: '' },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    reminderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Reminder', default: null },
    pushedAt: { type: Date, default: null },
    pushResult: { type: String, default: '' },
    readAt: { type: Date, default: null },
  },
  { timestamps: true }
);
notificationSchema.index({ ownerId: 1, createdAt: -1 });

export const Notification = mongoose.model('Notification', notificationSchema);
