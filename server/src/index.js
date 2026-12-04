import 'dotenv/config';
import { assertProductionConfig } from './config/env.js';
import { connectDB } from './config/db.js';
import { createApp } from './app.js';
import { startScheduler } from './services/reminders.js';

assertProductionConfig();

const PORT = process.env.PORT || 5000;
const app = createApp();

connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`MediVault server running on http://localhost:${PORT} (admin: /api, mobile app: /api/app)`);
    startScheduler();
  });
});
