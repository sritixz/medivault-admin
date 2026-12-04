// Central configuration for the mobile API and its integrations.
// Every integration has a safe development driver ("console"/"mock"/"local") so the API runs
// without third-party keys; production refuses to start with insecure defaults.
import crypto from 'crypto';

const env = process.env;
const isProd = env.NODE_ENV === 'production';
const isTest = env.NODE_ENV === 'test';

function list(v, fallback = []) {
  return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : fallback;
}

function fileKey() {
  if (env.FILE_ENCRYPTION_KEY) {
    const raw = env.FILE_ENCRYPTION_KEY.trim();
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('FILE_ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64).');
    return key;
  }
  // Development fallback: derived from JWT secret so files stay readable across restarts.
  return crypto.createHash('sha256').update(`files:${env.JWT_SECRET || 'medivault_dev'}`).digest();
}

export const config = {
  isProd,
  isTest,
  publicBaseUrl: (env.PUBLIC_BASE_URL || `http://localhost:${env.PORT || 5000}`).replace(/\/$/, ''),
  jwt: {
    appSecret: env.APP_JWT_SECRET || env.JWT_SECRET || 'medivault_app_dev_secret_change_in_prod',
    accessTtl: env.APP_ACCESS_TOKEN_TTL || '15m',
    refreshTtlDays: Number(env.APP_REFRESH_TOKEN_TTL_DAYS || 60),
  },
  otp: {
    length: 6,
    ttlSec: Number(env.OTP_TTL_SECONDS || 600),
    maxAttempts: 5,
    resendCooldownSec: Number(env.OTP_RESEND_COOLDOWN_SECONDS || 30),
    maxPerHour: Number(env.OTP_MAX_PER_HOUR || 8),
    // Dev only: return the code in the API response so the app can be tested without email/SMS.
    devEcho: !isProd && env.OTP_DEV_ECHO !== 'false',
    // Fixed demo account code (matches the Flutter demo "123456"); never active in production.
    demoCode: !isProd ? env.OTP_DEMO_CODE || '' : '',
  },
  email: {
    driver: env.EMAIL_DRIVER || 'console', // console | smtp
    from: env.EMAIL_FROM || 'MediVault <no-reply@medivault.in>',
    smtp: {
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      secure: env.SMTP_SECURE === 'true',
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  },
  sms: {
    driver: env.SMS_DRIVER || 'console', // console | plivo
    plivo: {
      authId: env.PLIVO_AUTH_ID,
      authToken: env.PLIVO_AUTH_TOKEN,
      src: env.PLIVO_SENDER_ID || env.PLIVO_SRC_NUMBER,
      // India DLT registration (required for SMS to Indian numbers).
      dltEntityId: env.PLIVO_DLT_ENTITY_ID,
      dltTemplateId: env.PLIVO_DLT_TEMPLATE_ID,
      dltTemplateCategory: env.PLIVO_DLT_TEMPLATE_CATEGORY || 'service_implicit',
    },
  },
  storage: {
    driver: env.STORAGE_DRIVER || 'local', // local | s3
    localDir: env.UPLOAD_DIR || 'uploads',
    encryptionKey: fileKey(),
    s3: {
      bucket: env.S3_BUCKET,
      region: env.S3_REGION || env.AWS_REGION || 'ap-south-1',
      prefix: env.S3_PREFIX || 'medivault/',
      endpoint: env.S3_ENDPOINT, // optional, for S3-compatible stores
    },
    maxFileMb: Number(env.MAX_UPLOAD_MB || 20),
    maxPages: Number(env.MAX_UPLOAD_PAGES || 20),
  },
  ocr: {
    driver: env.OCR_DRIVER || 'mock', // mock | google_vision | none
    googleApiKey: env.GOOGLE_VISION_API_KEY || env.GOOGLE_API_KEY,
    languageHints: list(env.OCR_LANGUAGE_HINTS, ['en', 'hi']),
  },
  places: {
    driver: env.PLACES_DRIVER || (env.GOOGLE_MAPS_API_KEY ? 'google' : 'mock'), // google | mock
    apiKey: env.GOOGLE_MAPS_API_KEY,
    defaultRadiusM: Number(env.PLACES_DEFAULT_RADIUS_M || 5000),
    region: env.PLACES_REGION || 'in',
  },
  push: {
    driver: env.PUSH_DRIVER || 'console', // console | fcm
    fcmServiceAccountJson: env.FCM_SERVICE_ACCOUNT_JSON, // JSON string, or use FCM_SERVICE_ACCOUNT_FILE
    fcmServiceAccountFile: env.FCM_SERVICE_ACCOUNT_FILE,
  },
  payments: {
    driver: env.PAYMENTS_DRIVER || (isProd ? 'razorpay' : 'preview'), // razorpay | preview
    razorpayKeyId: env.RAZORPAY_KEY_ID,
    razorpayKeySecret: env.RAZORPAY_KEY_SECRET,
    razorpayWebhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
    memberPlanPriceInr: Number(env.MEMBER_PLAN_PRICE_INR || 499),
  },
  // Seller details printed on GST tax invoices for membership payments.
  company: {
    legalName: env.COMPANY_LEGAL_NAME || 'MediVault Health Technologies Pvt. Ltd.',
    address: env.COMPANY_ADDRESS || 'Address not configured (set COMPANY_ADDRESS)',
    gstin: env.COMPANY_GSTIN || '',
    state: env.COMPANY_STATE || 'Delhi',
    stateCode: env.COMPANY_STATE_CODE || '07',
    sac: env.GST_SAC_CODE || '998431',
    gstRatePct: Number(env.GST_RATE_PCT || 18),
    invoicePrefix: env.INVOICE_PREFIX || 'MV',
  },
  plans: {
    freeStorageMb: Number(env.FREE_STORAGE_MB || 1024),
    premiumStorageMbPerMember: Number(env.PREMIUM_STORAGE_MB_PER_MEMBER || 12800),
  },
  scheduler: {
    enabled: env.SCHEDULER_ENABLED !== 'false' && !isTest,
    intervalMs: Number(env.SCHEDULER_INTERVAL_MS || 60000),
  },
};

export function assertProductionConfig() {
  if (!isProd) return;
  const problems = [];
  if (!env.APP_JWT_SECRET && !env.JWT_SECRET) problems.push('APP_JWT_SECRET (or JWT_SECRET) is required');
  if ((env.JWT_SECRET || '').includes('change_in_prod')) problems.push('JWT_SECRET still has the development value');
  if (!env.FILE_ENCRYPTION_KEY) problems.push('FILE_ENCRYPTION_KEY is required');
  if (!env.PUBLIC_BASE_URL) problems.push('PUBLIC_BASE_URL is required (used in share and emergency links)');
  if (config.payments.driver === 'preview') problems.push('PAYMENTS_DRIVER=preview is not allowed in production');
  if (problems.length) {
    throw new Error(`Invalid production configuration:\n - ${problems.join('\n - ')}`);
  }
}
