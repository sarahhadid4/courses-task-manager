const express = require('express');
const multer = require('multer');
const pool = require('../db/pool');
const { authenticate } = require('../middleware/auth');
const { runDeadlineReminderJob } = require('../services/queue.service');
const { pushNotification } = require('../services/realtime.service');
const {
  attachmentPath,
  removeAttachmentFiles,
  prepareAttachment,
  hasValidSignature,
  extensionAllowed,
} = require('../services/storage.service');
const { audit } = require('../services/audit.service');

const router = express.Router();
router.use(authenticate);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    // Windows/Chrome often send zip files as application/x-zip-compressed
    const allowed = [
      'application/pdf',
      'image/png',
      'image/jpeg',
      'text/plain',
      'application/zip',
      'application/x-zip-compressed',
    ];
    if (!allowed.includes(file.mimetype)) {
      return cb(Object.assign(new Error('Unsupported file type'), { status: 400 }));
    }
    if (!extensionAllowed(file.originalname)) {
      return cb(Object.assign(new Error('Unsupported file extension'), { status: 400 }));
    }
    return cb(null, true);
  },
});

router.post('/reminders/run', async (req, res, next) => {
  try {
    const summary = await runDeadlineReminderJob(req.user.id);
    return res.status(202).json({ status: 'completed', ...summary });
  } catch (err) {
    return next(err);
  }
});

router.get('/notifications', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, channel, message, is_read, created_at
       FROM notifications WHERE user_id = $1
       ORDER BY created_at DESC LIMIT 30`,
      [req.user.id]
    );
    return res.json({ notifications: rows });
  } catch (err) {
    return next(err);
  }
});

// Task owner or an admin (read-only oversight) may see/download a task's files.
async function loadTaskForAccess(taskId, user) {
  const { rows } = await pool.query('SELECT id, user_id, title FROM tasks WHERE id = $1', [taskId]);
  const task = rows[0];
  if (!task) return { status: 404, error: 'Task not found' };
  const isOwner = Number(task.user_id) === Number(user.id);
  if (!isOwner && user.role !== 'SUPER_ADMIN') return { status: 403, error: 'Forbidden' };
  return { task, isOwner };
}

const asciiName = (n) => n.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');

// Upload a file and attach it to THIS task (stored on disk, linked by task_id in the database).
router.post('/tasks/:taskId/attachments', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'File is required' });
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) return res.status(400).json({ error: 'Invalid task ID' });

    const access = await loadTaskForAccess(taskId, req.user);
    if (access.error) return res.status(access.status).json({ error: access.error });
    if (!access.isOwner) return res.status(403).json({ error: 'Only the task owner can upload files' });

    if (!hasValidSignature(req.file.buffer, req.file.mimetype)) {
      return res.status(400).json({ error: 'The file content does not match its type' });
    }

    const { storageKey, content, fileName } = prepareAttachment(req.file);
    const { rows } = await pool.query(
      `INSERT INTO task_attachments (task_id, uploaded_by, file_name, storage_key, mime_type, size_bytes, content)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, task_id, file_name, mime_type, size_bytes, created_at`,
      [taskId, req.user.id, fileName, storageKey, req.file.mimetype, req.file.size, content]
    );

    await audit(req.user.id, 'FILE_UPLOADED', 'attachment', rows[0].id, {
      file: fileName,
      sizeBytes: req.file.size,
      taskId,
      task: access.task.title,
    });
    pushNotification(req.user.id, {
      type: 'ATTACHMENT_ADDED',
      taskId,
      attachment: rows[0],
    });

    return res.status(201).json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

router.get('/tasks/:taskId/attachments', async (req, res, next) => {
  try {
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) return res.status(400).json({ error: 'Invalid task ID' });
    const access = await loadTaskForAccess(taskId, req.user);
    if (access.error) return res.status(access.status).json({ error: access.error });

    const { rows } = await pool.query(
      `SELECT id, task_id, file_name, mime_type, size_bytes, created_at
       FROM task_attachments WHERE task_id = $1 ORDER BY created_at ASC`,
      [taskId]
    );
    return res.json({ attachments: rows });
  } catch (err) {
    return next(err);
  }
});

// Stream the stored file back. ?download=1 forces a download; otherwise PDFs/images/text open inline.
router.get('/attachments/:id/file', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid attachment ID' });
    const { rows } = await pool.query(
      `SELECT a.id, a.task_id, a.file_name, a.storage_key, a.mime_type, a.content, t.user_id
       FROM task_attachments a JOIN tasks t ON t.id = a.task_id WHERE a.id = $1`,
      [id]
    );
    const att = rows[0];
    if (!att) return res.status(404).json({ error: 'Attachment not found' });
    if (Number(att.user_id) !== Number(req.user.id) && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', att.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${disposition}; filename="${asciiName(att.file_name)}"; filename*=UTF-8''${encodeURIComponent(att.file_name)}`);
    if (att.content) return res.send(att.content);
    // Legacy: file saved on disk by an earlier version.
    return res.sendFile(attachmentPath(att.storage_key), (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ error: 'The stored file is missing on the server' });
      }
    });
  } catch (err) {
    return next(err);
  }
});

router.delete('/attachments/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid attachment ID' });
    const { rows } = await pool.query(
      `SELECT a.id, a.file_name, a.storage_key, a.task_id, t.user_id
       FROM task_attachments a JOIN tasks t ON t.id = a.task_id WHERE a.id = $1`,
      [id]
    );
    const att = rows[0];
    if (!att) return res.status(404).json({ error: 'Attachment not found' });
    if (Number(att.user_id) !== Number(req.user.id)) return res.status(403).json({ error: 'Forbidden' });

    await pool.query('DELETE FROM task_attachments WHERE id = $1', [id]);
    await removeAttachmentFiles([att.storage_key]);
    await audit(req.user.id, 'FILE_DELETED', 'attachment', id, { file: att.file_name, taskId: att.task_id });
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
