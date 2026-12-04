// Push delivery through Firebase Cloud Messaging HTTP v1 (no SDK: the OAuth token is minted
// from the service-account key with jsonwebtoken), or a console driver for development.
import fs from 'fs';
import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import { AppSession } from '../models/AppSession.js';

let serviceAccount = null;
let cachedToken = { value: '', exp: 0 };

function account() {
  if (!serviceAccount) {
    const raw = config.push.fcmServiceAccountJson || (config.push.fcmServiceAccountFile && fs.readFileSync(config.push.fcmServiceAccountFile, 'utf8'));
    if (!raw) throw new Error('PUSH_DRIVER=fcm needs FCM_SERVICE_ACCOUNT_JSON or FCM_SERVICE_ACCOUNT_FILE.');
    serviceAccount = JSON.parse(raw);
  }
  return serviceAccount;
}

async function accessToken() {
  if (cachedToken.value && cachedToken.exp > Date.now() + 60000) return cachedToken.value;
  const sa = account();
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    {
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    },
    sa.private_key,
    { algorithm: 'RS256' }
  );
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`FCM auth failed: ${json.error_description || json.error || res.status}`);
  cachedToken = { value: json.access_token, exp: Date.now() + json.expires_in * 1000 };
  return cachedToken.value;
}

async function sendFcm(token, { title, body, data }) {
  const sa = account();
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        token,
        notification: { title, body },
        data: Object.fromEntries(Object.entries(data || {}).map(([k, v]) => [k, String(v)])),
        android: { priority: 'high', notification: { channel_id: 'medivault_reminders' } },
        apns: { payload: { aps: { sound: 'default' } } },
      },
    }),
  });
  if (res.ok) return 'sent';
  const json = await res.json().catch(() => ({}));
  const code = json.error?.details?.find((d) => d.errorCode)?.errorCode || json.error?.status;
  if (code === 'UNREGISTERED' || res.status === 404) return 'unregistered';
  throw new Error(`FCM ${res.status}: ${json.error?.message || 'send failed'}`);
}

/** Sends to every signed-in device of the user that registered a push token. */
export async function pushToUser(userId, message) {
  const sessions = await AppSession.find({ userId, revokedAt: null, expiresAt: { $gt: new Date() }, pushToken: { $ne: '' } })
    .select('pushToken')
    .lean();
  if (!sessions.length) return 'no_devices';
  if (config.push.driver !== 'fcm') {
    if (!config.isTest) console.log(`[push:console] user=${userId} devices=${sessions.length} "${message.title}" - ${message.body}`);
    return `console:${sessions.length}`;
  }
  let sent = 0;
  for (const s of sessions) {
    try {
      const r = await sendFcm(s.pushToken, message);
      if (r === 'sent') sent += 1;
      else await AppSession.updateOne({ _id: s._id }, { pushToken: '' });
    } catch (err) {
      console.error('Push failed:', err.message);
    }
  }
  return `fcm:${sent}/${sessions.length}`;
}
