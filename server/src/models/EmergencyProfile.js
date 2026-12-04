import mongoose from 'mongoose';

// Emergency profile per family member, kept apart from the full vault (doc M13).
const contactSchema = new mongoose.Schema(
  { name: { type: String, required: true }, relation: { type: String, default: '' }, phone: { type: String, required: true } },
  { _id: false }
);

const emergencyProfileSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    memberId: { type: String, required: true },
    allergies: { type: [String], default: [] },
    conditions: { type: [String], default: [] },
    criticalMedicines: { type: [String], default: [] },
    contacts: { type: [contactSchema], default: [] },
    doctorContacts: { type: [contactSchema], default: [] },
    insurancePolicyIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'InsurancePolicy' }],
    organDonor: { type: Boolean, default: null },
    notes: { type: String, default: '' },
    // What the public QR/link view may show. Name and blood group are always shown when the link is on.
    visibility: {
      age: { type: Boolean, default: true },
      allergies: { type: Boolean, default: true },
      conditions: { type: Boolean, default: true },
      criticalMedicines: { type: Boolean, default: true },
      contacts: { type: Boolean, default: true },
      doctorContacts: { type: Boolean, default: false },
      insurance: { type: Boolean, default: false },
      notes: { type: Boolean, default: false },
    },
    publicAccess: {
      enabled: { type: Boolean, default: false },
      // Stored in clear on purpose: the app must be able to show the QR again, and the link only
      // exposes the fields the user marked visible above. Rotate to invalidate.
      token: { type: String, default: '' },
      createdAt: { type: Date, default: null },
      lastAccessedAt: { type: Date, default: null },
      accessCount: { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);
emergencyProfileSchema.index({ ownerId: 1, memberId: 1 }, { unique: true });
emergencyProfileSchema.index({ 'publicAccess.token': 1 }, { sparse: true });

export const EmergencyProfile = mongoose.model('EmergencyProfile', emergencyProfileSchema);
