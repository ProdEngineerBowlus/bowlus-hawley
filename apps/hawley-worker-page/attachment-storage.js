import crypto from 'node:crypto';
import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// Airtable files copied at cutover, and files uploaded in Hawley's template editor.
export const ATTACHMENT_PREFIXES = Object.freeze(['airtable/attachments/', 'hawley/attachments/']);
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function spacesClient(env, accessKeyId, secretAccessKey) {
  return new S3Client({
    region: env.HAWLEY_SPACES_REGION,
    endpoint: `https://${env.HAWLEY_SPACES_REGION}.digitaloceanspaces.com`,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
  });
}

// Uploads use their own write key; HAWLEY_SPACES_ACCESS_KEY stays read-only for downloads.
export function uploadsConfigured(env = process.env) {
  return Boolean(env.HAWLEY_SPACES_WRITE_ACCESS_KEY && env.HAWLEY_SPACES_WRITE_SECRET_KEY && env.HAWLEY_SPACES_BUCKET && env.HAWLEY_SPACES_REGION);
}

export function safeFilename(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '').trim().slice(0, 180);
  return base && !/^\.+$/.test(base) ? base : 'file';
}

// Stores one uploaded file under hawley/attachments/<sha256>/<filename> and returns the same verified record shape
// the Airtable import produced, ready for a template's attachment list. The object is checked after the upload.
export async function storeUploadedAttachment({ body, filename, contentType }, env = process.env, client = null) {
  if (!uploadsConfigured(env)) throw new Error('File uploads are not set up: the app needs a storage write key.');
  const data = Buffer.isBuffer(body) ? body : Buffer.from(body || []);
  if (!data.length) throw new Error('The file is empty.');
  if (data.length > MAX_UPLOAD_BYTES) throw new Error(`Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  const name = safeFilename(filename);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  const key = `hawley/attachments/${sha256}/${name}`;
  const type = String(contentType || '').split(';')[0].trim() || 'application/octet-stream';
  const s3 = client || spacesClient(env, env.HAWLEY_SPACES_WRITE_ACCESS_KEY, env.HAWLEY_SPACES_WRITE_SECRET_KEY);
  await s3.send(new PutObjectCommand({
    Bucket: env.HAWLEY_SPACES_BUCKET,
    Key: key,
    Body: data,
    ContentType: type,
    ContentMD5: crypto.createHash('md5').update(data).digest('base64'),
    Metadata: { sha256 }
  }));
  const head = await s3.send(new HeadObjectCommand({ Bucket: env.HAWLEY_SPACES_BUCKET, Key: key }));
  if (Number(head.ContentLength) !== data.length) throw new Error('The stored file did not match the upload. Try again.');
  return { id: `hawley-${sha256.slice(0, 16)}`, key, size: data.length, type, bucket: env.HAWLEY_SPACES_BUCKET, sha256, filename: name, verified: true };
}

export async function taskAttachmentsFromStorage(db, tasks) {
  const ids = [...new Set(tasks.map(t => t.task_record_id).filter(Boolean))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(`
    select task_record_id, attachment_files
    from core.task_attachment_catalog where task_record_id = any($1::text[])
  `, [ids]);
  const result = new Map(rows.map(row => [row.task_record_id, row.attachment_files]));
  // Explicit empty catalog entries distinguish no attachments from an incomplete import.
  for (const id of ids) {
    if (!result.has(id)) throw new Error(`Attachment catalog is incomplete for task ${id}. Project creation has not started.`);
    for (const file of result.get(id)) {
      if (!file.bucket || !file.key || !file.sha256 || !file.verified) {
        throw new Error(`Unverified stored attachment for task ${id}. Project creation has not started.`);
      }
    }
  }
  return result;
}

export function createAttachmentUrlProvider(env = process.env) {
  let client;
  return async attachment => {
    if (!env.HAWLEY_SPACES_ACCESS_KEY || !env.HAWLEY_SPACES_SECRET_KEY || !env.HAWLEY_SPACES_BUCKET || !env.HAWLEY_SPACES_REGION) {
      throw new Error('Hawley attachment storage is not configured.');
    }
    if (attachment.bucket !== env.HAWLEY_SPACES_BUCKET || !ATTACHMENT_PREFIXES.some(prefix => attachment.key?.startsWith(prefix))) {
      throw new Error('Attachment is outside the configured private storage.');
    }
    client ||= spacesClient(env, env.HAWLEY_SPACES_ACCESS_KEY, env.HAWLEY_SPACES_SECRET_KEY);
    // Generate immediately before download; large project runs can outlive a URL.
    return getSignedUrl(client, new GetObjectCommand({ Bucket: attachment.bucket, Key: attachment.key }), { expiresIn: 900 });
  };
}
