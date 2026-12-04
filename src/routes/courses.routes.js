const express = require('express');
const { z } = require('zod');
const pool = require('../db/pool');
const { authenticate, authorize } = require('../middleware/auth');
const { validateBody } = require('../middleware/validate');
const { safeText } = require('../middleware/sanitize');
const { audit } = require('../services/audit.service');
const { removeAttachmentFiles } = require('../services/storage.service');

const router = express.Router();
router.use(authenticate);
// Admins do not manage courses/tasks: they have their own admin console.
router.use(authorize('STUDENT', 'INSTRUCTOR'));

const courseSchema = z.object({
  title: safeText(1, 140),
  code: safeText(2, 24).optional(),
  hue: z.number().int().min(0).max(360).optional(),
});

// A user only ever sees the courses THEY added (or are enrolled in).
// A brand-new account therefore gets an empty list.
router.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT c.id, c.code, c.title, c.hue, c.is_shared,
              COUNT(t.id) FILTER (WHERE NOT t.done)::int AS pending_count
       FROM courses c
       LEFT JOIN course_enrollments ce ON ce.course_id = c.id AND ce.user_id = $1
       LEFT JOIN tasks t ON t.course_id = c.id AND t.user_id = $1
       WHERE c.owner_id = $1 OR ce.user_id = $1
       GROUP BY c.id, c.code, c.title, c.hue, c.is_shared, c.created_at
       ORDER BY c.created_at ASC, c.title ASC`,
      [req.user.id]
    );
    return res.json({ courses: rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/', validateBody(courseSchema), async (req, res, next) => {
  try {
    const assignedHue =
      req.body.hue ?? Math.abs(Array.from(req.body.title).reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7)) % 360;
    const generatedCode =
      req.body.code ||
      req.body.title.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase() ||
      'CRS101';

    const { rows } = await pool.query(
      `INSERT INTO courses (owner_id, code, title, hue, is_shared)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, code, title, hue, is_shared, 0::int AS pending_count`,
      [req.user.id, generatedCode, req.body.title, assignedHue, req.user.role === 'INSTRUCTOR']
    );

    await pool.query(
      `INSERT INTO course_enrollments (user_id, course_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [req.user.id, rows[0].id]
    );
    await audit(req.user.id, 'COURSE_CREATED', 'course', rows[0].id, {
      title: rows[0].title,
      code: rows[0].code,
    });

    return res.status(201).json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const courseId = Number(req.params.id);
    if (!Number.isInteger(courseId) || courseId <= 0) {
      return res.status(400).json({ error: 'Invalid course ID' });
    }

    // Collect attachment files first so they can be removed from disk too.
    const files = await pool.query(
      `SELECT a.storage_key FROM task_attachments a
       JOIN tasks t ON t.id = a.task_id
       JOIN courses c ON c.id = t.course_id
       WHERE c.id = $1 AND c.owner_id = $2`,
      [courseId, req.user.id]
    );
    const delRes = await pool.query(
      'DELETE FROM courses WHERE id = $1 AND owner_id = $2 RETURNING id, title',
      [courseId, req.user.id]
    );
    if (delRes.rowCount === 0) {
      return res.status(404).json({ error: 'Course not found' });
    }
    await removeAttachmentFiles(files.rows.map((f) => f.storage_key));
    await audit(req.user.id, 'COURSE_DELETED', 'course', courseId, { title: delRes.rows[0].title });
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
