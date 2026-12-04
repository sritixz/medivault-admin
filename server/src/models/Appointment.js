import mongoose from 'mongoose';

const appointmentSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, required: true },
    title: { type: String, required: true, trim: true },
    provider: { type: String, default: '' }, // "Doctor / Provider" as typed in the app
    doctor: { type: String, default: '' },
    facility: { type: String, default: '' },
    specialty: { type: String, default: '' },
    location: {
      address: { type: String, default: '' },
      placeId: { type: String, default: '' },
      lat: { type: Number, default: null },
      lng: { type: Number, default: null },
      phone: { type: String, default: '' },
    },
    date: { type: String, required: true }, // local YYYY-MM-DD
    time: { type: String, required: true }, // local HH:mm
    startAt: { type: Date, required: true }, // UTC instant of date+time in the owner's time zone
    durationMin: { type: Number, default: 30 },
    notes: { type: String, default: '' },
    status: { type: String, enum: ['scheduled', 'completed', 'cancelled', 'rescheduled'], default: 'scheduled' },
    statusHistory: [
      { status: String, at: { type: Date, default: Date.now }, note: String, _id: false },
    ],
    rescheduledFromId: { type: mongoose.Schema.Types.ObjectId, ref: 'Appointment', default: null },
    attachedRecordIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'MedicalRecord' }],
    reminderOffsetsMin: { type: [Number], default: [1440, 120] }, // 24 h and 2 h before (app copy)
    // Integration point for future online booking partners.
    booking: {
      source: { type: String, default: 'manual' },
      externalId: { type: String, default: '' },
    },
  },
  { timestamps: true }
);
appointmentSchema.index({ ownerId: 1, startAt: 1 });

export const Appointment = mongoose.model('Appointment', appointmentSchema);
