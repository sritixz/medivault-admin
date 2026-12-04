// Mobile app API, mounted at /api/app.
import express from 'express';
import { ah, HttpError } from '../lib/http.js';
import { requireUser, resolveVault } from './middleware.js';
import authRoutes from './routes/auth.js';
import accountRoutes from './routes/account.js';
import familyRoutes from './routes/family.js';
import recordRoutes, { listRecords } from './routes/records.js';
import medicineRoutes from './routes/medicines.js';
import appointmentRoutes from './routes/appointments.js';
import vaccinationRoutes from './routes/vaccinations.js';
import insuranceRoutes from './routes/insurance.js';
import emergencyRoutes from './routes/emergency.js';
import shareRoutes from './routes/shares.js';
import nearbyRoutes from './routes/nearby.js';
import homeRoutes from './routes/home.js';
import searchRoutes from './routes/search.js';
import caregiverRoutes from './routes/caregivers.js';
import supportRoutes from './routes/support.js';
import vitalRoutes from './routes/vitals.js';
import orderRoutes from './routes/orders.js';
import metaRoutes from './routes/meta.js';
import { notificationsRouter, remindersRouter } from './routes/notifications.js';
import { timelineRouter, summaryRouter } from './routes/timeline.js';
import { offersRouter, alertsRouter } from './routes/offers.js';
import { plansRouter } from './routes/plans.js';

import { healthFundRouter, loanRouter } from './routes/healthFund.js';
const router = express.Router();

// Public
router.use('/meta', metaRoutes);
router.use('/auth', authRoutes);

// Signed in; every route below acts on req.vault (own vault, or a family vault via X-Vault-Owner).
router.use(requireUser, resolveVault);

router.use('/me', accountRoutes);
router.use('/home', homeRoutes);
router.use('/family', familyRoutes);
router.use('/records', recordRoutes);
// Category views used by the Prescriptions, Lab reports and Dental screens.
for (const [path, category] of [
  ['/prescriptions', 'Prescriptions'],
  ['/lab-reports', 'Lab reports'],
  ['/dental', 'Dental'],
]) {
  router.get(
    path,
    ah((req, res) => {
      req.query.category = category;
      return listRecords(req, res);
    })
  );
}
router.use('/medicines', medicineRoutes);
router.use('/appointments', appointmentRoutes);
router.use('/vaccinations', vaccinationRoutes);
router.use('/insurance', insuranceRoutes);
router.use('/emergency', emergencyRoutes);
router.use('/shares', shareRoutes);
router.use('/nearby', nearbyRoutes);
router.use('/timeline', timelineRouter);
router.use('/summary', summaryRouter);
router.use('/search', searchRoutes);
router.use('/notifications', notificationsRouter);
router.use('/reminders', remindersRouter);
router.use('/offers', offersRouter);
router.use('/alerts', alertsRouter);
router.use('/plans', plansRouter);
router.use('/caregivers', caregiverRoutes);
router.use('/support', supportRoutes);
router.use('/vitals', vitalRoutes);
router.use('/medicine-orders', orderRoutes);
router.use('/health-fund', healthFundRouter);
router.use('/loan-requests', loanRouter);

router.use((req, res, next) => next(new HttpError(404, `No route for ${req.method} ${req.baseUrl}${req.path}`)));

export default router;
