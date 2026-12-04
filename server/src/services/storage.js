// Encrypted file storage. Files are encrypted with AES-256-GCM before they leave the process,
// so both the local disk and S3 only ever hold ciphertext.
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { config } from '../config/env.js';
import { StoredFile } from '../models/StoredFile.js';
import { User } from '../models/User.js';
import { HttpError } from '../lib/http.js';

const MIME_BY_MAGIC = [
  { mime: 'application/pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
];

/** Detects the real type from the file's first bytes (the client-sent mimetype is not trusted). */
export function sniffMime(buffer) {
  const hit = MIME_BY_MAGIC.find((m) => m.test(buffer));
  return hit ? hit.mime : null;
}

export function isPasswordProtectedPdf(buffer) {
  // An encrypted PDF carries an /Encrypt entry in its trailer dictionary.
  return sniffMime(buffer) === 'application/pdf' && buffer.includes('/Encrypt');
}

function encrypt(buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.storage.encryptionKey, iv);
  const data = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return { data, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

function decrypt(data, { iv, tag }) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.storage.encryptionKey, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

// ---- drivers ----------------------------------------------------------------

const localDriver = {
  name: 'local',
  root() {
    return path.resolve(config.storage.localDir);
  },
  async put(key, data) {
    const full = path.join(this.root(), key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
  },
  async get(key) {
    return fs.readFile(path.join(this.root(), key));
  },
  async remove(key) {
    await fs.rm(path.join(this.root(), key), { force: true });
  },
};

let s3Client = null;
async function s3() {
  if (!s3Client) {
    let mod;
    try {
      mod = await import('@aws-sdk/client-s3');
    } catch {
      throw new Error('STORAGE_DRIVER=s3 needs the AWS SDK: run "npm install @aws-sdk/client-s3" in server/.');
    }
    const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = mod;
    const client = new S3Client({
      region: config.storage.s3.region,
      ...(config.storage.s3.endpoint ? { endpoint: config.storage.s3.endpoint, forcePathStyle: true } : {}),
    });
    s3Client = { client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
  }
  return s3Client;
}

const s3Driver = {
  name: 's3',
  key(key) {
    return `${config.storage.s3.prefix}${key}`;
  },
  async put(key, data) {
    const { client, PutObjectCommand } = await s3();
    await client.send(
      new PutObjectCommand({
        Bucket: config.storage.s3.bucket,
        Key: this.key(key),
        Body: data,
        ContentType: 'application/octet-stream',
        ServerSideEncryption: 'AES256',
      })
    );
  },
  async get(key) {
    const { client, GetObjectCommand } = await s3();
    const out = await client.send(new GetObjectCommand({ Bucket: config.storage.s3.bucket, Key: this.key(key) }));
    return Buffer.from(await out.Body.transformToByteArray());
  },
  async remove(key) {
    const { client, DeleteObjectCommand } = await s3();
    await client.send(new DeleteObjectCommand({ Bucket: config.storage.s3.bucket, Key: this.key(key) }));
  },
};

const drivers = { local: localDriver, s3: s3Driver };
function driverFor(name) {
  const d = drivers[name];
  if (!d) throw new Error(`Unknown storage driver "${name}"`);
  return d;
}

// ---- public API ---------------------------------------------------------------

const MB = 1024 * 1024;

/** Throws 413 if adding `bytes` would exceed the owner's storage quota. */
export async function assertQuota(ownerId, bytes) {
  const user = await User.findById(ownerId).select('storageUsedMb storageQuotaMb').lean();
  if (!user) throw new HttpError(404, 'Account not found.');
  if (user.storageUsedMb + bytes / MB > user.storageQuotaMb) {
    throw new HttpError(413, 'Storage quota exceeded. Upgrade your plan or remove old files.', {
      storageUsedMb: user.storageUsedMb,
      storageQuotaMb: user.storageQuotaMb,
    });
  }
}

/**
 * Validates, encrypts and stores one uploaded file (multer memory file).
 * allowed: list of accepted mime types.
 */
export async function saveUpload(file, { ownerId, purpose, recordId = null, allowed = ['application/pdf', 'image/jpeg', 'image/png'] }) {
  const mime = sniffMime(file.buffer);
  if (!mime || !allowed.includes(mime)) {
    throw new HttpError(415, `Unsupported file "${file.originalname}". Allowed: PDF, JPG, PNG.`);
  }
  const sha = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const { data, iv, tag } = encrypt(file.buffer);
  const driver = driverFor(config.storage.driver);
  const key = `${ownerId}/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.bin`;
  await driver.put(key, data);

  const stored = await StoredFile.create({
    ownerId,
    purpose,
    recordId,
    originalName: (file.originalname || 'file').slice(0, 200),
    mimeType: mime,
    sizeBytes: file.buffer.length,
    sha256: sha,
    driver: driver.name,
    storageKey: key,
    encryption: { alg: 'aes-256-gcm', iv, tag },
  });
  await User.updateOne({ _id: ownerId }, { $inc: { storageUsedMb: +(file.buffer.length / MB).toFixed(4) } });
  return stored;
}

/** Returns the decrypted bytes of a StoredFile document. */
export async function readFile(stored) {
  const raw = await driverFor(stored.driver).get(stored.storageKey);
  return decrypt(raw, stored.encryption);
}

/** Deletes the bytes and the metadata and gives the space back to the owner. */
export async function deleteFile(fileId) {
  const stored = await StoredFile.findById(fileId);
  if (!stored) return;
  await driverFor(stored.driver).remove(stored.storageKey).catch(() => {});
  await stored.deleteOne();
  await User.updateOne({ _id: stored.ownerId }, { $inc: { storageUsedMb: -+(stored.sizeBytes / MB).toFixed(4) } });
}

/** Streams a stored file in an HTTP response. */
export async function sendFile(res, stored, { download = false } = {}) {
  const bytes = await readFile(stored);
  const safeName = stored.originalName.replace(/[^\w.\- ]+/g, '_');
  res.setHeader('Content-Type', stored.mimeType);
  res.setHeader('Content-Length', bytes.length);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${safeName}"`);
  res.end(bytes);
}
