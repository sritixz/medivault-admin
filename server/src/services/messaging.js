// Delivery of one-time codes by email (SMTP) or SMS (Plivo).
import { config } from '../config/env.js';

let transporter = null;
async function smtp() {
  if (!transporter) {
    const nodemailer = (await import('nodemailer')).default;
    const c = config.email.smtp;
    if (!c.host) throw new Error('EMAIL_DRIVER=smtp needs SMTP_HOST, SMTP_USER and SMTP_PASS.');
    transporter = nodemailer.createTransport({
      host: c.host,
      port: c.port,
      secure: c.secure,
      auth: c.user ? { user: c.user, pass: c.pass } : undefined,
    });
  }
  return transporter;
}

export async function sendEmail({ to, subject, text, html }) {
  if (config.email.driver === 'smtp') {
    const t = await smtp();
    await t.sendMail({ from: config.email.from, to, subject, text, html });
    return { delivered: true, driver: 'smtp' };
  }
  if (!config.isTest) console.log(`[email:console] to=${to} subject="${subject}"\n${text}`);
  return { delivered: true, driver: 'console' };
}

export async function sendSms({ to, text }) {
  if (config.sms.driver === 'plivo') {
    const p = config.sms.plivo;
    if (!p.authId || !p.authToken || !p.src) {
      throw new Error('SMS_DRIVER=plivo needs PLIVO_AUTH_ID, PLIVO_AUTH_TOKEN and PLIVO_SENDER_ID (or PLIVO_SRC_NUMBER).');
    }
    const body = { src: p.src, dst: to.replace(/^\+/, ''), text };
    if (p.dltEntityId) body.dlt_entity_id = p.dltEntityId;
    if (p.dltTemplateId) body.dlt_template_id = p.dltTemplateId;
    if (p.dltTemplateId) body.dlt_template_category = p.dltTemplateCategory;
    const res = await fetch(`https://api.plivo.com/v1/Account/${encodeURIComponent(p.authId)}/Message/`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${p.authId}:${p.authToken}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Plivo SMS failed (${res.status}): ${detail.slice(0, 300)}`);
    }
    return { delivered: true, driver: 'plivo' };
  }
  if (!config.isTest) console.log(`[sms:console] to=${to} text="${text}"`);
  return { delivered: true, driver: 'console' };
}

export async function deliverOtp({ channel, target, code }) {
  const minutes = Math.round(config.otp.ttlSec / 60);
  if (channel === 'email') {
    return sendEmail({
      to: target,
      subject: `${code} is your MediVault verification code`,
      text: `Your MediVault verification code is ${code}. It expires in ${minutes} minutes. If you did not request it, ignore this email.`,
      html: `<p>Your MediVault verification code is</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p><p>It expires in ${minutes} minutes. If you did not request it, ignore this email.</p>`,
    });
  }
  return sendSms({
    to: target,
    text: `${code} is your MediVault verification code. It expires in ${minutes} minutes. Do not share it with anyone.`,
  });
}
