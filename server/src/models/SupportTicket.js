import mongoose from 'mongoose';

const supportTicketSchema = new mongoose.Schema(
  {
    caseCode: { type: String, required: true, unique: true },
    // Set when the ticket was raised from the mobile app.
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    source: { type: String, enum: ['admin', 'app'], default: 'admin' },
    customerName: { type: String, required: true },
    subject: { type: String, required: true },
    description: { type: String, required: true },
    category: {
      type: String,
      enum: ['Upload Issue', 'OCR Correction', 'Login Help', 'Billing', 'App Bug', 'Provider Info', 'Sharing', 'Privacy', 'Other'],
      default: 'Upload Issue',
    },
    priority: {
      type: String,
      enum: ['Low', 'Medium', 'High', 'Urgent'],
      default: 'Medium',
    },
    status: {
      type: String,
      enum: ['Open', 'In Progress', 'Resolved', 'Closed'],
      default: 'Open',
    },
    // Conversation with the family (shown in the app). Internal notes below are never shown to them.
    messages: [
      {
        from: { type: String, enum: ['user', 'support'], required: true },
        authorName: { type: String, default: '' },
        body: { type: String, required: true },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    internalNotes: [
      {
        note: String,
        author: { type: String, default: 'Super Admin' },
        createdAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

export const SupportTicket = mongoose.model('SupportTicket', supportTicketSchema);
