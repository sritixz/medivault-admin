// App bootstrap data (no auth): categories, relations, enums and limits the app's forms use.
import express from 'express';
import { config } from '../../config/env.js';
import { RELATIONS, BLOOD_GROUPS, MEMBER_COLORS } from '../../models/User.js';
import { MEDICINE_FREQUENCIES } from '../../models/Medicine.js';
import { VITAL_TYPES } from '../../models/Vital.js';
import { visibleRecordCategories, visibleNearbyCategories } from '../../services/platformConfig.js';

const router = express.Router();

router.get('/', async (req, res, next) => {
  let recordCategories, nearbyCategories;
  try {
    [recordCategories, nearbyCategories] = await Promise.all([visibleRecordCategories(), visibleNearbyCategories()]);
  } catch (err) {
    return next(err);
  }
  res.json({
    apiVersion: '1',
    recordCategories: ['All records', ...recordCategories],
    recordSources: ['camera', 'pdf_upload', 'gallery', 'manual'],
    relations: RELATIONS,
    bloodGroups: BLOOD_GROUPS,
    memberColors: MEMBER_COLORS,
    medicineFrequencies: MEDICINE_FREQUENCIES,
    foodTimings: ['before_food', 'after_food', 'with_food', 'empty_stomach', 'any'],
    nearbyCategories: nearbyCategories.map(({ id, label }) => ({ id, label })),
    vitalTypes: Object.entries(VITAL_TYPES).map(([id, t]) => ({ id, ...t })),
    uploads: { maxFileMb: config.storage.maxFileMb, maxPages: config.storage.maxPages, accepted: ['application/pdf', 'image/jpeg', 'image/png'] },
    auth: { otpLength: config.otp.length, otpTtlSec: config.otp.ttlSec, resendAfterSec: config.otp.resendCooldownSec, channels: ['email', 'sms'] },
    plans: { memberPlanPriceInr: config.payments.memberPlanPriceInr, paymentsDriver: config.payments.driver },
    integrations: { ocr: config.ocr.driver, places: config.places.driver, push: config.push.driver, sms: config.sms.driver, email: config.email.driver, storage: config.storage.driver },
    emergencyNumbers: { ambulance: '108', emergency: '112' },
  });
});

export default router;
