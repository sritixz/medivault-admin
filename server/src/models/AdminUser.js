import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

// SUPER_ADMIN: everything. SUPPORT: day-to-day operations (tickets, orders, OCR, providers, loan
// requests) and read access. VIEWER: read-only (for example an auditor).
export const ADMIN_ROLES = ['SUPER_ADMIN', 'SUPPORT', 'VIEWER'];

const adminUserSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ADMIN_ROLES, default: 'SUPER_ADMIN' },
    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date },
    // Set when another admin created or reset the password; the console asks for a new one.
    mustChangePassword: { type: Boolean, default: false },
    // Bumped on password change, deactivation or role change: older sign-in tokens stop working.
    tokenVersion: { type: Number, default: 0 },
    // Two-factor sign-in with an authenticator app.
    totpEnabled: { type: Boolean, default: false },
    totpSecret: { type: String, default: '', select: false },
    totpPendingSecret: { type: String, default: '', select: false },
    totpLastUsedStep: { type: Number, default: 0, select: false },
    failedLogins: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

adminUserSchema.methods.comparePassword = function (plainPassword) {
  return bcrypt.compare(plainPassword, this.passwordHash);
};

adminUserSchema.statics.hashPassword = function (plainPassword) {
  return bcrypt.hash(plainPassword, 10);
};

export const AdminUser = mongoose.model('AdminUser', adminUserSchema);
