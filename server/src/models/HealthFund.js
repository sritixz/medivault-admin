import mongoose from 'mongoose';

// A family's own savings pot for medical costs: a goal plus deposits and withdrawals they record.
// MediVault does not hold the money; this tracks what the family has set aside.
const healthFundSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    goalInr: { type: Number, default: 0 },
    monthlyTargetInr: { type: Number, default: 0 },
    entries: [
      {
        kind: { type: String, enum: ['deposit', 'withdrawal'], required: true },
        amountInr: { type: Number, required: true },
        note: { type: String, default: '' },
        memberId: { type: String, default: '' },
        date: { type: String, required: true }, // YYYY-MM-DD
        createdAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

export const HealthFund = mongoose.model('HealthFund', healthFundSchema);
