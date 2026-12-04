import mongoose from 'mongoose';

// "Order prescribed medicines" request from the app. Fulfilment happens outside this API
// (pharmacy partner or support team); the status is updated from the admin side.
const medicineOrderSchema = new mongoose.Schema(
  {
    orderCode: { type: String, required: true, unique: true },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    memberId: { type: String, required: true },
    prescriptionRecordId: { type: mongoose.Schema.Types.ObjectId, ref: 'MedicalRecord', default: null },
    items: [{ name: { type: String, required: true }, quantity: { type: Number, default: 1 }, _id: false }],
    deliveryAddress: { type: String, required: true },
    contactPhone: { type: String, required: true },
    paymentMode: { type: String, enum: ['cod', 'upi'], default: 'cod' },
    status: { type: String, enum: ['requested', 'confirmed', 'dispatched', 'delivered', 'cancelled'], default: 'requested' },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);

export const MedicineOrder = mongoose.model('MedicineOrder', medicineOrderSchema);
