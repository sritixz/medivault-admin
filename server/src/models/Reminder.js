import mongoose from 'mongoose';

export const REMINDER_TYPES = ['medicine', 'refill', 'appointment', 'vaccination', 'insurance_renewal', 'share_expiry', 'custom'];

// Central reminder engine row (doc M20). System rows are derived from medicines, appointments, etc.
const reminderSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, default: '' },
    type: { type: String, enum: REMINDER_TYPES, required: true },
    source: { type: String, enum: ['system', 'user'], default: 'system' },
    refModel: { type: String, default: '' },
    refId: { type: mongoose.Schema.Types.ObjectId, default: null },
    refKey: { type: String, default: '' }, // distinguishes several reminders for one entity (e.g. "-24h")
    title: { type: String, required: true },
    body: { type: String, default: '' },
    priority: { type: String, enum: ['critical', 'normal', 'promotional'], default: 'normal' },
    schedule: {
      kind: { type: String, enum: ['once', 'daily', 'weekly', 'monthly', 'yearly'], required: true },
      at: { type: Date, default: null },
      times: { type: [String], default: [] },
      daysOfWeek: { type: [Number], default: [] },
      dayOfMonth: { type: Number, default: null },
      monthDay: { type: String, default: '' },
      startDate: { type: String, default: '' },
      endDate: { type: String, default: '' },
    },
    status: { type: String, enum: ['active', 'paused', 'completed'], default: 'active' },
    nextFireAt: { type: Date, default: null, index: true },
    lastFiredAt: { type: Date, default: null },
    lockedUntil: { type: Date, default: null },
  },
  { timestamps: true }
);
reminderSchema.index({ status: 1, nextFireAt: 1 });
reminderSchema.index({ refModel: 1, refId: 1 });

export const Reminder = mongoose.model('Reminder', reminderSchema);
