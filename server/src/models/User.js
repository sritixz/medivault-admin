import mongoose from 'mongoose';

export const RELATIONS = [
  'Self',
  'Spouse',
  'Wife',
  'Husband',
  'Son',
  'Daughter',
  'Child',
  'Father',
  'Mother',
  'Parent',
  'Brother',
  'Sister',
  'Grandparent',
  'Grandchild',
  'Dependent',
  'Other',
];

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-', 'Unknown'];
export const MEMBER_COLORS = ['mint', 'peach', 'blue', 'lilac', 'cream', 'teal', 'pink'];

const familyMemberSchema = new mongoose.Schema(
  {
    // App-facing id (e.g. "vikram", "pooja-2"); records, medicines etc. reference it.
    memberId: { type: String, required: true },
    name: { type: String, required: true },
    shortName: { type: String, default: '' },
    relation: { type: String, required: true },
    age: { type: Number, default: null },
    dob: { type: String, default: '' }, // YYYY-MM-DD
    gender: { type: String, enum: ['male', 'female', 'other', ''], default: '' },
    bloodGroup: { type: String, default: 'Unknown' },
    initials: { type: String, required: true },
    color: { type: String, default: 'teal' },
    photoFileId: { type: mongoose.Schema.Types.ObjectId, ref: 'StoredFile', default: null },
    allergies: { type: [String], default: [] },
    conditions: { type: [String], default: [] },
    emergencyQrActive: { type: Boolean, default: false },
    recordCount: { type: Number, default: 0 },
    notes: { type: String, default: '' },
    isSelf: { type: Boolean, default: false },
    archived: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

// Summary of app sessions kept on the user for the admin console (source of truth: AppSession).
const sessionSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true },
    device: { type: String, required: true },
    location: { type: String, default: 'Unknown' },
    lastActive: { type: String, default: 'Just now' },
    isCurrent: { type: Boolean, default: false },
  },
  { _id: false }
);

const emergencyContactSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    relation: { type: String, default: '' },
    phone: { type: String, required: true },
  },
  { _id: true }
);

const userSchema = new mongoose.Schema(
  {
    userCode: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, lowercase: true, trim: true },
    phone: { type: String, trim: true, default: '' },
    phoneE164: { type: String, trim: true },
    emailVerified: { type: Boolean, default: false },
    phoneVerified: { type: Boolean, default: false },
    initials: { type: String, required: true },
    dob: { type: String, default: '' },
    gender: { type: String, enum: ['male', 'female', 'other', ''], default: '' },
    bloodGroup: { type: String, default: 'Unknown' },
    photoFileId: { type: mongoose.Schema.Types.ObjectId, ref: 'StoredFile', default: null },
    emergencyContacts: { type: [emergencyContactSchema], default: [] },
    profileCompleted: { type: Boolean, default: true },
    plan: {
      type: String,
      enum: ['free', 'family_premium'],
      default: 'free',
    },
    subscription: {
      status: { type: String, enum: ['none', 'active', 'cancelled', 'past_due'], default: 'none' },
      memberIds: { type: [String], default: [] },
      priceInrPerMember: { type: Number, default: 499 },
      billingCycle: { type: String, default: 'monthly' },
      startedAt: { type: Date, default: null },
      renewsAt: { type: Date, default: null },
      lastTransactionId: { type: String, default: '' },
    },
    storageUsedMb: { type: Number, default: 0 },
    storageQuotaMb: { type: Number, default: 1024 },
    status: {
      type: String,
      enum: ['active', 'suspended', 'pending_deletion'],
      default: 'active',
    },
    suspensionReason: { type: String, default: '' },
    deletionRequestedAt: { type: Date, default: null },
    deletionReason: { type: String, default: '' },
    settings: {
      timezone: { type: String, default: 'Asia/Kolkata' },
      language: { type: String, default: 'en' },
      remindersEnabled: { type: Boolean, default: true },
      notifications: {
        medicineReminders: { type: Boolean, default: true },
        refillReminders: { type: Boolean, default: true },
        appointmentReminders: { type: Boolean, default: true },
        vaccinationAlerts: { type: Boolean, default: true },
        insuranceRenewals: { type: Boolean, default: true },
        shareExpiryNotices: { type: Boolean, default: true },
        healthAdvisories: { type: Boolean, default: true },
        promotions: { type: Boolean, default: false },
      },
      quietHours: {
        enabled: { type: Boolean, default: true },
        start: { type: String, default: '22:00' },
        end: { type: String, default: '07:00' },
      },
      // Keep medicine names / record titles off the lock screen.
      hideSensitiveInNotifications: { type: Boolean, default: true },
    },
    recentSearches: {
      type: [{ q: String, at: { type: Date, default: Date.now }, _id: false }],
      default: [],
    },
    waitlist: { type: [{ feature: String, joinedAt: { type: Date, default: Date.now }, _id: false }], default: [] },
    lastLoginAt: { type: Date, default: null },
    familyMembers: [familyMemberSchema],
    sessions: [sessionSchema],
  },
  { timestamps: true }
);

userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
userSchema.index({ phoneE164: 1 }, { unique: true, partialFilterExpression: { phoneE164: { $type: 'string' } } });

export const User = mongoose.model('User', userSchema);
