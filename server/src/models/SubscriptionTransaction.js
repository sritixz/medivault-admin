import mongoose from 'mongoose';

const subscriptionTransactionSchema = new mongoose.Schema(
  {
    transactionId: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    orderId: { type: String, default: '' },
    customerName: { type: String, required: true },
    amountInr: { type: Number, required: true },
    memberCount: { type: Number, default: 1 },
    plan: { type: String, default: 'Family Care Premium' },
    status: {
      type: String,
      enum: ['Success', 'Failed', 'Refunded', 'Partially Refunded'],
      default: 'Success',
    },
    dateLabel: { type: String, required: true },
    // GST invoice number, given on the first invoice download (sequential per financial year).
    invoiceNumber: { type: String, default: '' },
    refundedAmountInr: { type: Number, default: 0 },
    refunds: [
      {
        refundId: String,
        amountInr: Number,
        reason: String,
        by: String,
        createdAt: { type: Date, default: Date.now },
        _id: false,
      },
    ],
  },
  { timestamps: true }
);

export const SubscriptionTransaction = mongoose.model('SubscriptionTransaction', subscriptionTransactionSchema);

const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });
export const Counter = mongoose.models.Counter || mongoose.model('Counter', counterSchema);

/** Next number in a named sequence (atomic). */
export async function nextSequence(name) {
  const c = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { new: true, upsert: true });
  return c.seq;
}
