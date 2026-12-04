// OCR pipeline for uploaded records: Google Cloud Vision (images and up to 5 PDF pages inline)
// or a mock engine for development. Original files are never modified.
import { config } from '../config/env.js';
import { MedicalRecord } from '../models/MedicalRecord.js';
import { OCRJob } from '../models/OCRJob.js';
import { StoredFile } from '../models/StoredFile.js';
import { User } from '../models/User.js';
import { readFile, isPasswordProtectedPdf } from './storage.js';
import { extractAll, suggestTitle } from './extraction.js';
import { shortCode } from '../lib/http.js';
import { notify } from './notifications.js';

const VISION = 'https://vision.googleapis.com/v1';

async function visionCall(path, body) {
  const res = await fetch(`${VISION}/${path}?key=${encodeURIComponent(config.ocr.googleApiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Vision API ${res.status}: ${json.error?.message || 'request failed'}`);
  return json;
}

function confidenceOf(fullTextAnnotation) {
  const pages = fullTextAnnotation?.pages || [];
  const vals = pages.map((p) => p.confidence).filter((c) => typeof c === 'number');
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
}

async function googleVision(buffer, mimeType) {
  if (!config.ocr.googleApiKey) throw new Error('OCR_DRIVER=google_vision needs GOOGLE_VISION_API_KEY.');
  const imageContext = { languageHints: config.ocr.languageHints };
  if (mimeType === 'application/pdf') {
    const json = await visionCall('files:annotate', {
      requests: [
        {
          inputConfig: { content: buffer.toString('base64'), mimeType: 'application/pdf' },
          features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
          imageContext,
          pages: [1, 2, 3, 4, 5],
        },
      ],
    });
    const responses = json.responses?.[0]?.responses || [];
    const err = responses.find((r) => r.error)?.error;
    if (err && !responses.some((r) => r.fullTextAnnotation)) throw new Error(err.message);
    return {
      text: responses.map((r) => r.fullTextAnnotation?.text || '').join('\n'),
      confidence: responses.length
        ? responses.reduce((s, r) => s + confidenceOf(r.fullTextAnnotation), 0) / responses.length
        : 0,
    };
  }
  const json = await visionCall('images:annotate', {
    requests: [{ image: { content: buffer.toString('base64') }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }], imageContext }],
  });
  const r = json.responses?.[0] || {};
  if (r.error) throw new Error(r.error.message);
  return { text: r.fullTextAnnotation?.text || '', confidence: confidenceOf(r.fullTextAnnotation) };
}

// Development engine: returns sample text shaped like the record's category so the whole
// upload -> OCR -> confirm flow can be exercised without a Vision key.
function mockEngine(record) {
  const samples = {
    'Lab reports': `CITY DIAGNOSTICS LABORATORY\nPatient Name: ${record.memberName}   Age: 40\nReport Date: ${record.recordDate}\nComplete Blood Count\nHemoglobin 13.5 g/dL 13.0 - 17.0\nWBC Count 11200 /cumm 4000 - 10000\nPlatelet Count 250000 /cumm 150000 - 410000\nPathologist: Dr. Kavita Rao`,
    default: `Family Health Clinic\nDr. Ananya Roy (MBBS, MD)\nPatient Name: ${record.memberName}\nDate: ${record.recordDate}\nRx\n1. Tab Metformin 500mg - 1 Tab OD after food x 30 days\n2. Tab Multivitamin - 1-0-0 after breakfast x 30 days\nFollow up after 4 weeks`,
  };
  return { text: samples[record.category] || samples.default, confidence: 0.95 };
}

async function recognise(record) {
  const files = await StoredFile.find({ _id: { $in: record.pages.map((p) => p.fileId) } }).lean();
  const ordered = record.pages
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((p) => files.find((f) => String(f._id) === String(p.fileId)))
    .filter(Boolean);

  for (const f of ordered) {
    if (f.mimeType === 'application/pdf' && isPasswordProtectedPdf(await readFile(f))) {
      const err = new Error('PDF requires user password');
      err.code = 'PASSWORD_LOCKED';
      throw err;
    }
  }
  if (config.ocr.driver === 'mock') return { ...mockEngine(record), engine: 'mock' };

  const parts = [];
  let confSum = 0;
  for (const f of ordered) {
    const out = await googleVision(await readFile(f), f.mimeType);
    parts.push(out.text);
    confSum += out.confidence;
  }
  return { text: parts.join('\n\n'), confidence: ordered.length ? confSum / ordered.length : 0, engine: 'google_vision' };
}

/**
 * Runs OCR + extraction for a record and stores the result. Fields the user typed
 * (record.userEnteredFields) are kept; the others are filled from the extraction.
 */
export async function processRecordOcr(recordId) {
  const record = await MedicalRecord.findById(recordId);
  if (!record || !record.pages.length || config.ocr.driver === 'none') return record;
  const owner = await User.findById(record.userId).select('name').lean();
  const started = Date.now();
  const job = await OCRJob.create({
    jobCode: shortCode('OCR'),
    userName: owner?.name || record.memberName,
    fileName: record.title,
    stage: 'Extracting Lines',
    userId: record.userId,
    recordId: record._id,
    engine: config.ocr.driver,
  });

  record.ocr.status = 'processing';
  await record.save();

  try {
    const { text, confidence, engine } = await recognise(record);
    const ex = extractAll(text);
    const typed = new Set(record.userEnteredFields || []);
    record.ocr.status = 'completed';
    record.ocr.engine = engine;
    record.ocr.text = text.slice(0, 200000);
    record.ocr.confidence = Math.round(confidence * 1000) / 10; // percent, 1 decimal
    record.ocr.error = '';
    record.ocr.processedAt = new Date();
    record.ocr.extracted = {
      category: ex.category,
      recordDate: ex.recordDate,
      doctor: ex.doctor,
      facility: ex.facility,
      lab: ex.lab,
      patientName: ex.patientName,
      medicines: ex.medicines,
    };
    if (!typed.has('category') && ex.category) record.category = ex.category;
    if (!typed.has('date') && ex.recordDate) record.recordDate = ex.recordDate;
    if (!typed.has('doctor') && ex.doctor) record.doctor = ex.doctor;
    if (!typed.has('facility') && (ex.facility || ex.lab)) record.facility = ex.facility || ex.lab;
    if (!record.lab && ex.lab) record.lab = ex.lab;
    if (!typed.has('provider')) record.provider = record.doctor || record.facility || record.lab || record.provider;
    if (!typed.has('title') && record.titleAuto) record.title = suggestTitle(ex);
    if (!record.labResults.length && ex.labResults.length) record.labResults = ex.labResults;
    await record.save();

    job.stage = 'Completed';
    job.detectedCategory = ex.category;
    job.confidence = record.ocr.confidence;
    job.durationSec = Math.round((Date.now() - started) / 100) / 10;
    await job.save();

    await notify(record.userId, {
      type: 'record',
      memberId: record.memberId,
      title: `"${record.title}" is ready to review`,
      body: 'We read the document and suggested its details. Check and confirm them.',
      pushTitle: 'MediVault',
      pushBody: 'A record you uploaded is ready to review.',
      data: { recordId: String(record._id) },
      push: false,
    });
  } catch (err) {
    const locked = err.code === 'PASSWORD_LOCKED';
    record.ocr.status = locked ? 'password_locked' : 'failed';
    record.ocr.error = err.message.slice(0, 500);
    record.passwordProtected = locked || record.passwordProtected;
    await record.save();
    job.stage = locked ? 'Password Locked' : 'Failed';
    job.errorReason = err.message.slice(0, 300);
    job.durationSec = Math.round((Date.now() - started) / 100) / 10;
    await job.save();
  }
  return record;
}

/** Fire-and-forget wrapper used after uploads. */
export function queueRecordOcr(recordId) {
  setImmediate(() => {
    processRecordOcr(recordId).catch((err) => console.error('OCR job failed:', err.message));
  });
}
