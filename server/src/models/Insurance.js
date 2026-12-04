import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const insurancePolicySchema = new mongoose.Schema(
  {
    ownerId: { type: ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true }, // plan name ("Family health policy")
    provider: { type: String, required: true, trim: true }, // insurer
    policyNumber: { type: String, required: true, trim: true },
    policyType: { type: String, enum: ['individual', 'family_floater', 'group', 'top_up', 'other'], default: 'family_floater' },
    policyHolder: { type: String, default: '' },
    coveredMemberIds: { type: [String], default: [] },
    sumInsured: { type: Number, default: null }, // INR
    premiumInr: { type: Number, default: null },
    startDate: { type: String, default: '' },
    expiryDate: { type: String, default: '' }, // policy end date
    renewalDate: { type: String, default: '' },
    tpa: {
      name: { type: String, default: '' },
      phone: { type: String, default: '' },
      email: { type: String, default: '' },
    },
    cashless: { type: Boolean, default: true },
    networkHospitalsUrl: { type: String, default: '' },
    documentFileIds: [{ type: ObjectId, ref: 'StoredFile' }],
    showInEmergency: { type: Boolean, default: true },
    renewalRemindersEnabled: { type: Boolean, default: true },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);

const insuranceClaimSchema = new mongoose.Schema(
  {
    ownerId: { type: ObjectId, ref: 'User', required: true, index: true },
    policyId: { type: ObjectId, ref: 'InsurancePolicy', required: true, index: true },
    memberId: { type: String, required: true },
    claimNumber: { type: String, default: '' },
    claimType: { type: String, enum: ['cashless', 'reimbursement'], default: 'reimbursement' },
    hospital: { type: String, default: '' },
    diagnosis: { type: String, default: '' },
    admissionDate: { type: String, default: '' },
    dischargeDate: { type: String, default: '' },
    amountClaimed: { type: Number, default: null },
    amountApproved: { type: Number, default: null },
    status: {
      type: String,
      enum: ['draft', 'submitted', 'in_review', 'approved', 'partially_approved', 'rejected', 'settled'],
      default: 'submitted',
    },
    documentFileIds: [{ type: ObjectId, ref: 'StoredFile' }],
    linkedRecordIds: [{ type: ObjectId, ref: 'MedicalRecord' }],
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);

export const InsurancePolicy = mongoose.model('InsurancePolicy', insurancePolicySchema);
export const InsuranceClaim = mongoose.model('InsuranceClaim', insuranceClaimSchema);
