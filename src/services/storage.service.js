const path = require('path');
const crypto = require('crypto');
const fs = require('fs/promises');
const env = require('../config/env');
const { stripTags } = require('../middleware/sanitize');

const ALLOWED_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.txt', '.zip']);

// Magic-number check: the bytes must match the type the client claims (OWASP: unrestricted file upload).
const SIGNATURES = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'application/zip': (b) => b[0] === 0x50 && b[1] === 0x4b,
  'application/x-zip-compressed': (b) => b[0] === 0x50 && b[1] === 0x4b,
  'text/plain': (b) => !b.includes(0),
};

function hasValidSignature(buffer, mimeType) {
  const check = SIGNATURES[mimeType];
  return Boolean(check && buffer && buffer.length > 0 && check(buffer));
}

function extensionAllowed(fileName) {
  return ALLOWED_EXT.has(path.extname(String(fileName)).toLowerCase());
}

// multer decodes file names as latin1; restore UTF-8, drop any path and markup.
function cleanFileName(original) {
  const utf8 = Buffer.from(String(original), 'latin1').toString('utf8');
  const name = path.basename(stripTags(utf8).replace(/\\/g, '/')).trim().slice(0, 200);
  return name || 'file';
}

// Files are stored in PostgreSQL (BYTEA) so they survive redeploys on cloud hosts with ephemeral disks.
function prepareAttachment(file) {
  return {
    storageKey: `db-${crypto.randomUUID()}`,
    content: file.buffer,
    fileName: cleanFileName(file.originalname),
  };
}

// Legacy support: files saved on disk by earlier versions.
function attachmentPath(storageKey) {
  return path.resolve(env.uploadDir, path.basename(String(storageKey)));
}

async function removeAttachmentFiles(storageKeys) {
  await Promise.all(
    storageKeys
      .filter((k) => k && !String(k).startsWith('db-'))
      .map((k) => fs.unlink(attachmentPath(k)).catch(() => {}))
  );
}

module.exports = {
  hasValidSignature,
  extensionAllowed,
  cleanFileName,
  prepareAttachment,
  attachmentPath,
  removeAttachmentFiles,
};
