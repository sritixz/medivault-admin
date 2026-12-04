import express from 'express';
import mongoose from 'mongoose';
import { config } from '../config/env.js';
import { OCRJob } from '../models/OCRJob.js';
import { processRecordOcr } from '../services/ocr.js';
import { recordAudit } from '../utils/audit.js';

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    const jobs = await OCRJob.find().sort({ createdAt: -1 }).lean();
    res.json({ jobs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/simulate', async (req, res) => {
  try {
    const count = await OCRJob.countDocuments();
    const job = await OCRJob.create({
      jobCode: `OCR-${8825 + count}`,
      userName: 'Vikram Sharma',
      fileName: `Lab_Report_${Date.now().toString().slice(-4)}.pdf`,
      detectedCategory: 'Lab reports',
      confidence: 99.1,
      stage: 'Completed',
      durationSec: 1.3,
    });
    res.status(201).json({ job });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/retry', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'OCR job not found.' });
    const original = await OCRJob.findById(req.params.id);
    if (!original) return res.status(404).json({ error: 'OCR job not found.' });

    // Jobs from app uploads point at a stored record: read the document again for real.
    if (original.recordId) {
      if (config.ocr.driver === 'none') {
        return res.status(409).json({ error: 'OCR is turned off on this server (OCR_DRIVER=none).' });
      }
      const record = await processRecordOcr(original.recordId);
      if (!record) return res.status(404).json({ error: 'The record for this job was deleted.' });
      if (!record.pages?.length) return res.status(409).json({ error: 'The record has no stored pages to read.' });
      const latest = await OCRJob.findOne({ recordId: original.recordId }).sort({ createdAt: -1 });
      original.stage = latest?.stage || original.stage;
      original.confidence = latest?.confidence ?? original.confidence;
      original.durationSec = latest?.durationSec ?? original.durationSec;
      original.errorReason = latest?.errorReason || '';
      original.detectedCategory = latest?.detectedCategory || original.detectedCategory;
      await original.save();
      // The re-run created its own job row; keep one row per attempt list tidy by removing it.
      if (latest && String(latest._id) !== String(original._id)) await OCRJob.deleteOne({ _id: latest._id });

      await recordAudit(req, {
        action: 'OCR_JOB_RETRIED',
        targetEntity: original.jobCode,
        result: original.stage === 'Completed' ? 'AUTHORIZED' : 'FAILED',
        details: original.errorReason,
      });
      return res.json({ job: original });
    }

    // Sample jobs (seed data) have no stored document; mark them re-run.
    const job = await OCRJob.findByIdAndUpdate(
      req.params.id,
      {
        stage: 'Completed',
        confidence: 97.4,
        durationSec: 1.6,
        errorReason: '',
      },
      { new: true }
    );
    if (!job) return res.status(404).json({ error: 'OCR job not found.' });

    await recordAudit(req, {
      action: 'OCR_JOB_RETRIED',
      targetEntity: job.jobCode,
    });

    res.json({ job });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
