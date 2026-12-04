import mongoose from 'mongoose';

// Same list (and spelling) the Flutter app uses in MockData.categories.
export const RECORD_CATEGORIES = [
  'Prescriptions',
  'Lab reports',
  'Specialist records',
  'Vaccinations',
  'Dental',
  'Radiology & imaging',
  'Consultation notes',
  'Discharge summaries',
  'Bills & payments',
  'Surgery & procedures',
  'Insurance documents',
  'Allergy & condition',
  'Other medical',
];

const { ObjectId } = mongoose.Schema.Types;

const pageSchema = new mongoose.Schema(
  {
    fileId: { type: ObjectId, ref: 'StoredFile', required: true },
    order: { type: Number, default: 0 },
  },
  { _id: false }
);

const versionSchema = new mongoose.Schema(
  {
    versionNo: { type: Number, required: true },
    pages: [pageSchema],
    note: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const extractedMedicineSchema = new mongoose.Schema(
  {
    name: String,
    strength: String,
    form: String,
    dosage: String,
    frequency: String,
    timing: String,
    duration: String,
    raw: String,
  },
  { _id: false }
);

const labResultSchema = new mongoose.Schema(
  {
    testName: { type: String, required: true },
    value: { type: String, default: '' },
    numericValue: { type: Number, default: null },
    unit: { type: String, default: '' },
    referenceRange: { type: String, default: '' },
    flag: { type: String, enum: ['normal', 'low', 'high', 'abnormal', ''], default: '' },
  },
  { _id: false }
);

const medicalRecordSchema = new mongoose.Schema(
  {
    recordCode: { type: String, required: true, unique: true },
    title: { type: String, required: true, trim: true },
    category: { type: String, enum: RECORD_CATEGORIES, required: true },
    subCategory: { type: String, default: '' }, // e.g. dental: "x-ray", "treatment"; extensible without schema changes
    userId: { type: ObjectId, ref: 'User', index: true },
    memberId: { type: String, default: '' },
    memberName: { type: String, required: true },
    memberRelation: { type: String, default: 'Self' },
    // "provider" is what the app shows ("Doctor / Hospital"); doctor/facility/lab are the structured parts.
    provider: { type: String, default: '' },
    doctor: { type: String, default: '' },
    facility: { type: String, default: '' },
    lab: { type: String, default: '' },
    recordDate: { type: String, required: true }, // YYYY-MM-DD
    fileType: { type: String, enum: ['PDF', 'JPG', 'PNG', 'NONE'], default: 'PDF' },
    uploadSource: { type: String, enum: ['camera', 'pdf_upload', 'gallery', 'manual'], default: 'pdf_upload' },
    notes: { type: String, default: '' },
    tags: { type: [String], default: [] },
    bookmarked: { type: Boolean, default: false },
    important: { type: Boolean, default: false },
    isArchived: { type: Boolean, default: false },
    pages: { type: [pageSchema], default: [] },
    versions: { type: [versionSchema], default: [] },
    currentVersion: { type: Number, default: 1 },
    reviewStatus: { type: String, enum: ['pending_review', 'confirmed'], default: 'confirmed' },
    // Fields the user typed at upload; OCR never overwrites them. titleAuto = title may be replaced by a suggestion.
    userEnteredFields: { type: [String], default: [] },
    titleAuto: { type: Boolean, default: false },
    passwordProtected: { type: Boolean, default: false },
    ocr: {
      status: {
        type: String,
        enum: ['not_requested', 'pending', 'processing', 'completed', 'failed', 'password_locked'],
        default: 'not_requested',
      },
      engine: { type: String, default: '' },
      text: { type: String, default: '' },
      confidence: { type: Number, default: 0 },
      error: { type: String, default: '' },
      processedAt: { type: Date, default: null },
      userCorrected: { type: Boolean, default: false },
      extracted: {
        category: { type: String, default: '' },
        recordDate: { type: String, default: '' },
        doctor: { type: String, default: '' },
        facility: { type: String, default: '' },
        lab: { type: String, default: '' },
        patientName: { type: String, default: '' },
        medicines: { type: [extractedMedicineSchema], default: [] },
      },
    },
    labResults: { type: [labResultSchema], default: [] },
    linkedMedicineIds: [{ type: ObjectId, ref: 'Medicine' }],
    contentHashes: { type: [String], default: [] },
    sizeBytes: { type: Number, default: 0 },
    lastViewedAt: { type: Date, default: null },
    viewCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

medicalRecordSchema.index({ userId: 1, memberId: 1, recordDate: -1 });
medicalRecordSchema.index({ userId: 1, category: 1 });
medicalRecordSchema.index({ userId: 1, contentHashes: 1 });

export const MedicalRecord = mongoose.model('MedicalRecord', medicalRecordSchema);
