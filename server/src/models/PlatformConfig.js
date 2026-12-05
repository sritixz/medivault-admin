import mongoose from 'mongoose';

// One document (key "platform") holding settings the admin console can change without a release
// (doc M22): notification templates, record categories shown in the app, and nearby discovery.
const templateSchema = new mongoose.Schema(
  {
    type: { type: String, required: true }, // notification type, e.g. medicine, appointment, share_link
    label: { type: String, default: '' },
    enabled: { type: Boolean, default: true }, // off = no in-app notification or push of this type
    pushEnabled: { type: Boolean, default: true },
    pushTitle: { type: String, default: '' }, // lock-screen text when details are hidden ('' = default)
    pushBody: { type: String, default: '' },
  },
  { _id: false }
);

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true }, // one of RECORD_CATEGORIES
    enabled: { type: Boolean, default: true },
    order: { type: Number, default: 0 },
    description: { type: String, default: '' },
  },
  { _id: false }
);

const platformConfigSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'platform', unique: true },
    notificationTemplates: { type: [templateSchema], default: [] },
    recordCategories: { type: [categorySchema], default: [] },
    nearby: {
      defaultRadiusKm: { type: Number, default: 5, min: 1, max: 50 },
      enabledCategories: { type: [String], default: [] }, // empty = all
      showCurated: { type: Boolean, default: true },
      curatedLimit: { type: Number, default: 10, min: 0, max: 50 },
    },
    updatedBy: { type: String, default: '' },
  },
  { timestamps: true }
);

export const PlatformConfig = mongoose.model('PlatformConfig', platformConfigSchema);
