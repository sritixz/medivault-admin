import express from 'express';
import { User } from '../models/User.js';
import { MedicalRecord } from '../models/MedicalRecord.js';
import { OCRJob } from '../models/OCRJob.js';
import { SupportTicket } from '../models/SupportTicket.js';
import { SubscriptionTransaction } from '../models/SubscriptionTransaction.js';
import { AuditLog } from '../models/AuditLog.js';
import { MedicineOrder } from '../models/MedicineOrder.js';

const router = express.Router();
const DEFAULT_DAYS = 14;

router.get('/stats', async (req, res) => {
  try {
    // Upload chart window: ?days=1..90 (default 14).
    const DAYS = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || DEFAULT_DAYS));
    const [
      users,
      totalRecords,
      ocrJobs,
      openTickets,
      transactions,
      recentAudit,
      categoryAgg,
      openOrders,
      ingestionAgg,
    ] = await Promise.all([
      User.find().lean(),
      MedicalRecord.countDocuments(),
      OCRJob.find().lean(),
      SupportTicket.countDocuments({ status: { $in: ['Open', 'In Progress'] } }),
      SubscriptionTransaction.find({ status: 'Success' }).lean(),
      AuditLog.find().sort({ createdAt: -1 }).limit(6).lean(),
      MedicalRecord.aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }]),
      MedicineOrder.countDocuments({ status: { $in: ['requested', 'confirmed', 'dispatched'] } }),
      // Uploads per day for the last 14 days, split by how the document arrived.
      MedicalRecord.aggregate([
        { $match: { createdAt: { $gte: new Date(Date.now() - DAYS * 86400000) } } },
        {
          $group: {
            _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, source: '$uploadSource' },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const days = [];
    for (let i = DAYS - 1; i >= 0; i--) days.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
    const series = (sources) =>
      days.map((d) => ingestionAgg.filter((a) => a._id.day === d && sources.includes(a._id.source)).reduce((s, a) => s + a.count, 0));

    const totalUsers = users.length;
    const totalFamilyMembers = users.reduce(
      (sum, u) => sum + (u.familyMembers ? u.familyMembers.length : 0),
      0
    );
    const totalStorageMb = users.reduce((sum, u) => sum + (u.storageUsedMb || 0), 0);
    const premiumSubscribers = users.filter((u) => u.plan === 'family_premium').length;
    const mrrInr = transactions.reduce((sum, t) => sum + (t.amountInr || 0), 0);

    const pendingOcr = ocrJobs.filter(
      (j) => j.stage === 'Pending' || j.stage === 'Extracting Lines'
    ).length;
    const failedOcr = ocrJobs.filter(
      (j) => j.stage === 'Password Locked' || j.stage === 'Failed'
    ).length;

    res.json({
      totalUsers,
      totalFamilyMembers,
      totalRecords,
      totalStorageMb,
      premiumSubscribers,
      mrrInr,
      openTickets,
      ocr: {
        total: ocrJobs.length,
        pending: pendingOcr,
        failed: failedOcr,
      },
      openOrders,
      categories: categoryAgg,
      recentActivity: recentAudit,
      ingestion: {
        days,
        camera: series(['camera', 'gallery']),
        pdf: series(['pdf_upload']),
        manual: series(['manual']),
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
