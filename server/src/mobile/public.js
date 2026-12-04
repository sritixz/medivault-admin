// Public, unauthenticated views opened from a QR code or a shared link:
//   /e/:token  emergency card (only the fields the user marked visible)
//   /s/:token  records shared with a doctor/caregiver (optionally PIN-protected)
// JSON twins live under /api/public/... for clients that want data instead of HTML.
import express from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import { config } from '../config/env.js';
import { EmergencyProfile } from '../models/EmergencyProfile.js';
import { InsurancePolicy } from '../models/Insurance.js';
import { Share } from '../models/Share.js';
import { MedicalRecord } from '../models/MedicalRecord.js';
import { StoredFile } from '../models/StoredFile.js';
import { User } from '../models/User.js';
import { ah, sha256, HttpError } from '../lib/http.js';
import { ageFromDob, localDateStr } from '../lib/time.js';
import { sendFile } from '../services/storage.js';
import { logActivity } from '../services/activity.js';
import { buildSummary } from '../services/summary.js';

const router = express.Router();

const limiter = rateLimit({ windowMs: 60 * 1000, limit: config.isTest ? 1000 : 60, standardHeaders: 'draft-7', legacyHeaders: false });
const PUBLIC_PATHS = ['/e/', '/s/', '/api/public/'];
router.use(PUBLIC_PATHS, limiter);

router.use(PUBLIC_PATHS, (req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'");
  next();
});

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
:root{--bg:#f6f8f7;--card:#fff;--ink:#1d2b2a;--muted:#5d6b6a;--accent:#0f766e;--warn:#b42318;--line:#e3e8e7}
@media (prefers-color-scheme:dark){:root{--bg:#101615;--card:#18201f;--ink:#e8efee;--muted:#9fb0ae;--accent:#5eead4;--warn:#fda29b;--line:#2a3533}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:720px;margin:0 auto;padding:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin:12px 0}
h1{font-size:22px;margin:8px 0}h2{font-size:16px;margin:0 0 8px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.big{font-size:28px;font-weight:700}.muted{color:var(--muted);font-size:14px}.warn{color:var(--warn);font-weight:600}
ul{margin:0;padding-left:20px}a{color:var(--accent)}table{width:100%;border-collapse:collapse}td{padding:6px 0;border-bottom:1px solid var(--line);vertical-align:top}
.btn{display:inline-block;padding:8px 14px;border-radius:10px;background:var(--accent);color:var(--bg);text-decoration:none;font-weight:600;border:0;font-size:15px}
input{font-size:18px;padding:8px;border-radius:8px;border:1px solid var(--line);width:120px;background:var(--card);color:var(--ink)}
</style></head><body><main>${body}<p class="muted">Provided through MediVault. Information is maintained by the patient or their family and is not a medical diagnosis.</p></main></body></html>`;
}

function notAvailable(res, status, message) {
  res.status(status).type('html').send(page('Not available', `<div class="card"><h1>Not available</h1><p>${esc(message)}</p></div>`));
}

// ---- emergency ------------------------------------------------------------------------------

async function loadEmergency(token) {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const e = await EmergencyProfile.findOne({ 'publicAccess.token': token, 'publicAccess.enabled': true });
  if (!e) return null;
  const owner = await User.findById(e.ownerId).select('familyMembers status').lean();
  const member = owner?.status !== 'suspended' && owner?.familyMembers?.find((m) => m.memberId === e.memberId && !m.archived);
  return member ? { e, member } : null;
}

async function emergencyView(e, member) {
  const v = e.visibility || {};
  const out = {
    name: member.name,
    bloodGroup: member.bloodGroup || 'Unknown',
    age: v.age ? (member.dob ? ageFromDob(member.dob) : member.age ?? null) : undefined,
    allergies: v.allergies ? e.allergies : undefined,
    conditions: v.conditions ? e.conditions : undefined,
    criticalMedicines: v.criticalMedicines ? e.criticalMedicines : undefined,
    contacts: v.contacts ? e.contacts.map((c) => ({ name: c.name, relation: c.relation, phone: c.phone })) : undefined,
    doctorContacts: v.doctorContacts ? e.doctorContacts.map((c) => ({ name: c.name, relation: c.relation, phone: c.phone })) : undefined,
    organDonor: e.organDonor ?? undefined,
    notes: v.notes ? e.notes : undefined,
  };
  if (v.insurance && e.insurancePolicyIds?.length) {
    const policies = await InsurancePolicy.find({ _id: { $in: e.insurancePolicyIds } }).lean();
    out.insurance = policies.map((p) => ({ insurer: p.provider, plan: p.name, policyNumber: p.policyNumber, validTill: p.expiryDate, tpaPhone: p.tpa?.phone || '' }));
  }
  return out;
}

async function recordEmergencyAccess(req, e, member) {
  await EmergencyProfile.updateOne({ _id: e._id }, { $inc: { 'publicAccess.accessCount': 1 }, 'publicAccess.lastAccessedAt': new Date() });
  await logActivity(req, {
    ownerId: e.ownerId,
    action: 'EMERGENCY_PROFILE_VIEWED',
    entityType: 'emergency',
    entityId: member.memberId,
    summary: `Emergency card for ${member.name} was opened`,
    actor: { type: 'emergency_link', label: 'QR / link viewer' },
  });
}

router.get(
  '/api/public/emergency/:token',
  ah(async (req, res) => {
    const found = await loadEmergency(req.params.token);
    if (!found) throw new HttpError(404, 'This emergency card is not available.');
    await recordEmergencyAccess(req, found.e, found.member);
    res.json({ emergency: await emergencyView(found.e, found.member) });
  })
);

const list = (arr, empty) => (arr?.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p class="muted">${esc(empty)}</p>`);
const tel = (p) => `<a href="tel:${esc(String(p).replace(/[^\d+]/g, ''))}">${esc(p)}</a>`;

router.get(
  '/e/:token',
  ah(async (req, res) => {
    const found = await loadEmergency(req.params.token);
    if (!found) return notAvailable(res, 404, 'This emergency card is turned off or the link is not valid.');
    await recordEmergencyAccess(req, found.e, found.member);
    const d = await emergencyView(found.e, found.member);
    const sections = [
      `<div class="card"><h2>Emergency health card</h2><h1>${esc(d.name)}</h1><div class="big">Blood group: ${esc(d.bloodGroup)}</div>${d.age != null ? `<p class="muted">Age ${esc(d.age)}</p>` : ''}</div>`,
      `<div class="card"><h2>In an emergency call</h2><p class="big">${tel('108')} (ambulance) · ${tel('112')}</p></div>`,
    ];
    if (d.contacts) sections.push(`<div class="card"><h2>Emergency contacts</h2>${d.contacts.length ? `<table>${d.contacts.map((c) => `<tr><td>${esc(c.name)}${c.relation ? ` <span class="muted">(${esc(c.relation)})</span>` : ''}</td><td>${tel(c.phone)}</td></tr>`).join('')}</table>` : '<p class="muted">None added</p>'}</div>`);
    if (d.allergies) sections.push(`<div class="card"><h2>Allergies</h2>${d.allergies.length ? `<div class="warn">${list(d.allergies)}</div>` : '<p class="muted">None known</p>'}</div>`);
    if (d.conditions) sections.push(`<div class="card"><h2>Conditions</h2>${list(d.conditions, 'None reported')}</div>`);
    if (d.criticalMedicines) sections.push(`<div class="card"><h2>Critical medicines</h2>${list(d.criticalMedicines, 'None')}</div>`);
    if (d.doctorContacts?.length) sections.push(`<div class="card"><h2>Doctors</h2><table>${d.doctorContacts.map((c) => `<tr><td>${esc(c.name)}</td><td>${tel(c.phone)}</td></tr>`).join('')}</table></div>`);
    if (d.insurance?.length) sections.push(`<div class="card"><h2>Insurance</h2><table>${d.insurance.map((p) => `<tr><td>${esc(p.insurer)} · ${esc(p.plan)}<br><span class="muted">Policy ${esc(p.policyNumber)} · valid till ${esc(p.validTill)}</span></td><td>${p.tpaPhone ? `TPA ${tel(p.tpaPhone)}` : ''}</td></tr>`).join('')}</table></div>`);
    if (d.notes) sections.push(`<div class="card"><h2>Notes</h2><p>${esc(d.notes)}</p></div>`);
    res.type('html').send(page(`Emergency card – ${d.name}`, sections.join('')));
  })
);

// ---- shares ---------------------------------------------------------------------------------

async function loadShare(token) {
  if (!/^[\w-]{30,64}$/.test(token)) return { error: 'This link is not valid.' };
  const share = await Share.findOne({ tokenHash: sha256(token) });
  if (!share) return { error: 'This link is not valid.' };
  if (share.revokedAt) return { error: 'The owner has turned off this link.' };
  if (share.expiresAt <= new Date()) return { error: 'This link has expired. Ask the owner to share again.' };
  const owner = await User.findById(share.ownerId).select('status familyMembers settings').lean();
  if (!owner || owner.status === 'suspended') return { error: 'This link is not available.' };
  return { share, owner };
}

const cookieName = (share) => `mvs_${share._id}`;
const unlockValue = (share) => crypto.createHmac('sha256', config.jwt.appSecret).update(`${share._id}:${share.pinHash}`).digest('base64url');

function isUnlocked(req, share) {
  if (!share.pinHash) return true;
  const raw = req.headers.cookie || '';
  const v = raw
    .split(';')
    .map((c) => c.trim().split('='))
    .find(([k]) => k === cookieName(share))?.[1];
  const expected = unlockValue(share);
  return !!v && v.length === expected.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(expected));
}

async function shareRecords(share) {
  return MedicalRecord.find({ _id: { $in: share.recordIds }, userId: share.ownerId })
    .select('title category recordDate memberName provider doctor facility lab notes pages labResults')
    .sort({ recordDate: -1 })
    .lean();
}

router.post(
  '/s/:token/unlock',
  express.urlencoded({ extended: false, limit: '2kb' }),
  ah(async (req, res) => {
    const { share, error } = await loadShare(req.params.token);
    if (error) return notAvailable(res, 410, error);
    const ok = share.pinHash && (await bcrypt.compare(String(req.body?.pin || ''), share.pinHash));
    if (!ok) {
      await logActivity(req, { ownerId: share.ownerId, action: 'SHARE_PIN_FAILED', entityType: 'share', entityId: share._id, summary: 'Wrong PIN entered on a shared link', actor: { type: 'share_link', label: share.recipient?.name || 'Link viewer' } });
      return res.status(401).type('html').send(pinPage(req.params.token, 'That PIN is not correct.'));
    }
    const maxAge = Math.max(0, Math.floor((share.expiresAt - Date.now()) / 1000));
    res.setHeader(
      'Set-Cookie',
      `${cookieName(share)}=${unlockValue(share)}; Path=/s/${req.params.token}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${config.isProd ? '; Secure' : ''}`
    );
    res.redirect(303, `/s/${req.params.token}`);
  })
);

function pinPage(token, message = '') {
  return page(
    'Enter PIN',
    `<div class="card"><h1>Protected records</h1><p>Enter the PIN the patient gave you.</p>${message ? `<p class="warn">${esc(message)}</p>` : ''}
<form method="post" action="/s/${esc(token)}/unlock"><input name="pin" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" autocomplete="one-time-code" required> <button class="btn" type="submit">Open</button></form></div>`
  );
}

router.get(
  '/s/:token',
  ah(async (req, res) => {
    const { share, owner, error } = await loadShare(req.params.token);
    if (error) return notAvailable(res, 410, error);
    if (!isUnlocked(req, share)) return res.type('html').send(pinPage(req.params.token));

    await Share.updateOne({ _id: share._id }, { $inc: { accessCount: 1 }, lastAccessedAt: new Date() });
    await logActivity(req, { ownerId: share.ownerId, action: 'SHARE_ACCESSED', entityType: 'share', entityId: share._id, summary: `${share.recipient?.name || 'Link viewer'} opened the shared records`, actor: { type: 'share_link', label: share.recipient?.name || 'Link viewer' } });

    const records = await shareRecords(share);
    const parts = [
      `<div class="card"><h2>Shared health records</h2><h1>${esc(records[0]?.memberName || 'Patient records')}</h1><p class="muted">Shared${share.recipient?.name ? ` with ${esc(share.recipient.name)}` : ''}${share.purpose ? ` for ${esc(share.purpose)}` : ''}. Access ends ${esc(share.expiresAt.toISOString().slice(0, 16).replace('T', ' '))} UTC.</p></div>`,
    ];
    if (share.includeSummary && share.memberId) {
      const member = owner.familyMembers.find((m) => m.memberId === share.memberId);
      if (member) {
        const s = await buildSummary(share.ownerId, member, { today: localDateStr(new Date(), owner.settings?.timezone) });
        parts.push(`<div class="card"><h2>Health summary</h2><table>
<tr><td>Name</td><td>${esc(s.member.name)}${s.member.age != null ? `, ${esc(s.member.age)} yrs` : ''}</td></tr>
<tr><td>Blood group</td><td>${esc(s.member.bloodGroup)}</td></tr>
<tr><td>Allergies</td><td class="warn">${esc(s.allergies.join(', ') || 'None known')}</td></tr>
<tr><td>Conditions</td><td>${esc(s.conditions.join(', ') || 'None reported')}</td></tr>
<tr><td>Current medicines</td><td>${s.activeMedicines.length ? s.activeMedicines.map((m) => `${esc(m.name)}${m.dose ? ` <span class="muted">(${esc(m.dose)})</span>` : ''}`).join('<br>') : 'None'}</td></tr>
</table></div>`);
      }
    }
    if (records.length) {
      parts.push(
        `<div class="card"><h2>Documents (${records.length})</h2><table>${records
          .map((r) => {
            const pages = (r.pages || []).slice().sort((a, b) => a.order - b.order);
            const links = pages
              .map((p, i) => {
                const base = `/s/${esc(req.params.token)}/files/${r._id}/${p.fileId}`;
                return `<a href="${base}" target="_blank" rel="noopener">Page ${i + 1}</a>${share.allowDownload ? ` · <a href="${base}?download=1">Download</a>` : ''}`;
              })
              .join('<br>');
            return `<tr><td><strong>${esc(r.title)}</strong><br><span class="muted">${esc(r.category)} · ${esc(r.recordDate)}${r.provider ? ` · ${esc(r.provider)}` : ''}</span>${r.notes ? `<br><span class="muted">${esc(r.notes)}</span>` : ''}</td><td>${links || '<span class="muted">No file</span>'}</td></tr>`;
          })
          .join('')}</table></div>`
      );
    }
    res.type('html').send(page('Shared health records', parts.join('')));
  })
);

router.get(
  '/s/:token/files/:recordId/:fileId',
  ah(async (req, res) => {
    const { share, error } = await loadShare(req.params.token);
    if (error) return notAvailable(res, 410, error);
    if (!isUnlocked(req, share)) return res.redirect(303, `/s/${req.params.token}`);
    if (!share.recordIds.map(String).includes(req.params.recordId)) return notAvailable(res, 404, 'File not found.');
    const record = await MedicalRecord.findOne({ _id: req.params.recordId, userId: share.ownerId }).select('title pages').lean();
    if (!record?.pages?.some((p) => String(p.fileId) === req.params.fileId)) return notAvailable(res, 404, 'File not found.');
    const file = await StoredFile.findById(req.params.fileId);
    if (!file) return notAvailable(res, 404, 'File not found.');
    const download = share.allowDownload && req.query.download === '1';
    await logActivity(req, {
      ownerId: share.ownerId,
      action: download ? 'SHARE_FILE_DOWNLOADED' : 'SHARE_FILE_VIEWED',
      entityType: 'share',
      entityId: share._id,
      summary: `${share.recipient?.name || 'Link viewer'} ${download ? 'downloaded' : 'viewed'} "${record.title}"`,
      actor: { type: 'share_link', label: share.recipient?.name || 'Link viewer' },
    });
    res.removeHeader('Content-Security-Policy');
    await sendFile(res, file, { download });
  })
);

/** JSON twin of the share page (no file bytes). */
router.get(
  '/api/public/shares/:token',
  ah(async (req, res) => {
    const { share, owner, error } = await loadShare(req.params.token);
    if (error) throw new HttpError(410, error);
    if (share.pinHash) throw new HttpError(401, 'This share is PIN-protected. Open it in a browser.');
    await Share.updateOne({ _id: share._id }, { $inc: { accessCount: 1 }, lastAccessedAt: new Date() });
    await logActivity(req, { ownerId: share.ownerId, action: 'SHARE_ACCESSED', entityType: 'share', entityId: share._id, summary: 'Shared records opened (API)', actor: { type: 'share_link', label: share.recipient?.name || 'Link viewer' } });
    const records = await shareRecords(share);
    const member = share.includeSummary && owner.familyMembers.find((m) => m.memberId === share.memberId);
    res.json({
      expiresAt: share.expiresAt,
      allowDownload: share.allowDownload,
      summary: member ? await buildSummary(share.ownerId, member) : null,
      records: records.map((r) => ({
        id: String(r._id),
        title: r.title,
        category: r.category,
        date: r.recordDate,
        provider: r.provider,
        files: (r.pages || []).map((p) => `${config.publicBaseUrl}/s/${req.params.token}/files/${r._id}/${p.fileId}`),
      })),
    });
  })
);

export default router;
