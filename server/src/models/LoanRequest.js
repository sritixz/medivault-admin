import mongoose from 'mongoose';

// Emergency health loan requests. MediVault support reviews each one and connects the family with a
// lending partner; the loan itself is offered and approved by the partner.
export const LOAN_STATUSES = ['submitted', 'in_review', 'referred', 'approved', 'declined', 'withdrawn'];

const loanRequestSchema = new mongoose.Schema(
  {
    requestCode: { type: String, required: true, unique: true },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, required: true },
    amountInr: { type: Number, required: true },
    purpose: { type: String, required: true },
    hospital: { type: String, default: '' },
    treatmentDate: { type: String, default: '' },
    monthlyIncomeInr: { type: Number, default: null },
    contactPhone: { type: String, required: true },
    consentToShare: { type: Boolean, required: true },
    status: { type: String, enum: LOAN_STATUSES, default: 'submitted' },
    partnerName: { type: String, default: '' },
    noteToFamily: { type: String, default: '' },
    history: [{ status: String, note: String, by: String, at: { type: Date, default: Date.now }, _id: false }],
  },
  { timestamps: true }
);

export const LoanRequest = mongoose.model('LoanRequest', loanRequestSchema);
