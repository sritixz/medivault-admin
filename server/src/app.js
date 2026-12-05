import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'url';

import { config } from './config/env.js';
import { requireAdmin, permit } from './middleware/auth.js';

import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import usersRoutes from './routes/users.js';
import recordsRoutes from './routes/records.js';
import ocrRoutes from './routes/ocr.js';
import providersRoutes from './routes/providers.js';
import communicationsRoutes from './routes/communications.js';
import supportRoutes from './routes/support.js';
import billingRoutes from './routes/billing.js';
import auditRoutes from './routes/audit.js';
import ordersRoutes from './routes/orders.js';
import adminsRoutes from './routes/admins.js';
import platformRoutes from './routes/platform.js';
import loansRoutes from './routes/loans.js';

import mobileApi from './mobile/index.js';
import publicPages from './mobile/public.js';
import { paymentsWebhookRouter } from './mobile/routes/plans.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..', '..', 'client');

export function createApp() {
  const app = express();
  if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? true : process.env.TRUST_PROXY);
  app.disable('x-powered-by');

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(
    cors({
      origin: process.env.CLIENT_ORIGIN ? [process.env.CLIENT_ORIGIN, 'http://localhost:5000'] : '*',
    })
  );

  // Needs the raw body for signature checks, so it is mounted before the JSON parser.
  app.use('/api/app/payments', paymentsWebhookRouter);

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', service: 'medivault-server', apis: ['admin:/api', 'mobile:/api/app'] });
  });

  // ---- Mobile app API + public share / emergency pages ----
  app.use('/api/app', mobileApi);
  app.use(publicPages);

  // ---- Super Admin console API ----
  app.use('/api/auth', authRoutes);
  // Roles: SUPER_ADMIN can do everything; SUPPORT runs day-to-day operations; VIEWER only reads.
  // Break-glass, exports, account status, plans, refunds, content and the admin team stay Super Admin.
  const ALL = ['SUPPORT', 'VIEWER'];
  app.use('/api/dashboard', requireAdmin, permit({ read: ALL }), dashboardRoutes);
  app.use('/api/users', requireAdmin, permit({ read: ALL }), usersRoutes);
  app.use('/api/records', requireAdmin, permit({ read: ALL }), recordsRoutes);
  app.use('/api/ocr', requireAdmin, permit({ read: ALL, write: ['SUPPORT'] }), ocrRoutes);
  app.use('/api/providers', requireAdmin, permit({ read: ALL, write: ['SUPPORT'] }), providersRoutes);
  app.use('/api/communications', requireAdmin, permit({ read: ALL }), communicationsRoutes);
  app.use('/api/tickets', requireAdmin, permit({ read: ALL, write: ['SUPPORT'] }), supportRoutes);
  app.use('/api/billing', requireAdmin, permit({ read: ALL }), billingRoutes);
  app.use('/api/audit', requireAdmin, permit({ read: ['VIEWER'] }), auditRoutes);
  app.use('/api/orders', requireAdmin, permit({ read: ALL, write: ['SUPPORT'] }), ordersRoutes);
  app.use('/api/loans', requireAdmin, permit({ read: ALL, write: ['SUPPORT'] }), loansRoutes);
  app.use('/api/admins', requireAdmin, permit(), adminsRoutes);
  app.use('/api/platform', requireAdmin, permit({ read: ALL }), platformRoutes);

  // Admin console frontend
  app.use(express.static(clientDir));
  app.get('/', (req, res) => res.sendFile(path.join(clientDir, 'index.html')));

  // Global error handler (JSON)
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    let message = err.message || 'Internal server error';
    if (err.type === 'entity.parse.failed') {
      status = 400;
      message = 'Malformed JSON body.';
    } else if (err.name === 'ValidationError') {
      status = 400;
    } else if (err.name === 'CastError') {
      status = 400;
      message = `Invalid value for ${err.path}.`;
    } else if (err.code === 11000) {
      status = 409;
      message = 'That value is already in use.';
    }
    if (status >= 500) {
      console.error('Unhandled API error:', err);
      if (config.isProd) message = 'Internal server error';
    }
    res.status(status).json({ error: message, ...(err.extra || {}) });
  });

  return app;
}
