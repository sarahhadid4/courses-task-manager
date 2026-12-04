const express = require('express');
const { z } = require('zod');
const pool = require('../db/pool');
const { authenticate, authorize } = require('../middleware/auth');
const { validateBody } = require('../middleware/validate');
const { safeText } = require('../middleware/sanitize');
const { TASK_TYPES, ALL_TASK_TYPES } = require('../config/taskTypes');
const { audit } = require('../services/audit.service');
const { removeAttachmentFiles } = require('../services/storage.service');

const router = express.Router();
router.use(authenticate);
// Admins have their own console (/api/v1/admin) and do not own tasks.
router.use(authorize('STUDENT', 'INSTRUCTOR'));

const isRealDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const taskSchema = z.object({
  title: safeText(1, 120),
  subject: safeText(1, 140),
  type: z.enum(ALL_TASK_TYPES).default('Assignment'),
  // The API always speaks ISO (YYYY-MM-DD). The front end shows/accepts dd/mm/yyyy.
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDate, 'Invalid calendar date'),
  priority: z.enum(['high', 'medium', 'low']).default('medium'),
  notes: safeText(0, 300).optional().default(''),
  done: z.boolean().optional().default(false),
});

// Students and instructors manage different kinds of tasks.
function typeAllowed(role, type) {
  return !type || (TASK_TYPES[role] || []).includes(type);
}

const TASK_SELECT = `
  t.id, t.title, c.id AS course_id, c.title AS subject, c.hue, t.task_type AS type,
  TO_CHAR(t.due_date, 'YYYY-MM-DD') AS due, t.priority, t.notes, t.done,
  (SELECT COALESCE(json_agg(json_build_object(
            'id', a.id, 'file_name', a.file_name, 'mime_type', a.mime_type,
            'size_bytes', a.size_bytes, 'created_at', a.created_at) ORDER BY a.created_at), '[]'::json)
     FROM task_attachments a WHERE a.task_id = t.id) AS attachments`;

async function findTask(taskId) {
  const { rows } = await pool.query(
    `SELECT ${TASK_SELECT} FROM tasks t JOIN courses c ON c.id = t.course_id WHERE t.id = $1`,
    [taskId]
  );
  return rows[0];
}

// Course lookup: only courses the user added (or is enrolled in).
async function findUserCourse(userId, title) {
  const { rows } = await pool.query(
    `SELECT c.id, c.hue
     FROM courses c
     LEFT JOIN course_enrollments ce ON ce.course_id = c.id AND ce.user_id = $2
     WHERE c.title = $1 AND (c.owner_id = $2 OR ce.user_id = $2)
     ORDER BY (c.owner_id = $2) DESC
     LIMIT 1`,
    [title, userId]
  );
  return rows[0] || null;
}

router.get('/', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
    const offset = (page - 1) * limit;

    const where = ['t.user_id = $1'];
    const params = [req.user.id];

    if (req.query.subject && req.query.subject !== 'all') {
      params.push(req.query.subject);
      where.push(`c.title = $${params.length}`);
    }

    if (req.query.status === 'pending') {
      where.push('t.done = FALSE');
    } else if (req.query.status === 'done') {
      where.push('t.done = TRUE');
    }

    if (req.query.deadline === 'overdue') {
      where.push('t.done = FALSE AND t.due_date < CURRENT_DATE');
    } else if (req.query.deadline === 'today') {
      where.push('t.due_date = CURRENT_DATE');
    } else if (req.query.deadline === 'week') {
      where.push("t.due_date BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '7 days'");
    } else if (req.query.deadline === 'later') {
      where.push("t.due_date > CURRENT_DATE + INTERVAL '7 days'");
    }

    if (req.query.q) {
      params.push(`%${String(req.query.q).trim()}%`);
      where.push(
        `(t.title ILIKE $${params.length} OR t.notes ILIKE $${params.length} OR c.title ILIKE $${params.length})`
      );
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM tasks t JOIN courses c ON c.id = t.course_id
       ${whereSql}`,
      params
    );

    const dataRes = await pool.query(
      `SELECT ${TASK_SELECT}
       FROM tasks t JOIN courses c ON c.id = t.course_id
       ${whereSql}
       ORDER BY t.done ASC, t.due_date ASC,
         CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );

    return res.json({
      items: dataRes.rows,
      pagination: {
        page,
        limit,
        total: countRes.rows[0].total,
        totalPages: Math.max(1, Math.ceil(countRes.rows[0].total / limit)),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// Per-course completion. Only courses the user added => empty until they add one.
router.get('/analytics', async (req, res, next) => {
  try {
    const byCourse = await pool.query(
      `SELECT c.id, c.title AS subject, c.hue,
              COUNT(t.id)::int AS total,
              COUNT(t.id) FILTER (WHERE t.done)::int AS completed,
              COUNT(t.id) FILTER (WHERE NOT t.done AND t.due_date < CURRENT_DATE)::int AS overdue
       FROM courses c
       LEFT JOIN course_enrollments ce ON ce.course_id = c.id AND ce.user_id = $1
       LEFT JOIN tasks t ON t.course_id = c.id AND t.user_id = $1
       WHERE c.owner_id = $1 OR ce.user_id = $1
       GROUP BY c.id, c.title, c.hue, c.created_at
       ORDER BY c.created_at ASC, c.title ASC`,
      [req.user.id]
    );

    return res.json({ byCourse: byCourse.rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/', validateBody(taskSchema), async (req, res, next) => {
  try {
    if (!typeAllowed(req.user.role, req.body.type)) {
      return res.status(400).json({ error: `"${req.body.type}" is not a valid task type for your role` });
    }

    // Tasks can only be added to a course the user has already added.
    const course = await findUserCourse(req.user.id, req.body.subject);
    if (!course) {
      return res.status(400).json({ error: 'Add this course first, then add tasks to it.' });
    }

    const ins = await pool.query(
      `INSERT INTO tasks (user_id, course_id, title, task_type, due_date, priority, notes, done)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        req.user.id,
        course.id,
        req.body.title,
        req.body.type,
        req.body.due,
        req.body.priority,
        req.body.notes,
        req.body.done,
      ]
    );

    await audit(req.user.id, 'TASK_CREATED', 'task', ins.rows[0].id, {
      title: req.body.title,
      type: req.body.type,
      course: req.body.subject,
      due: req.body.due,
    });
    return res.status(201).json(await findTask(ins.rows[0].id));
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id', validateBody(taskSchema.partial()), async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return res.status(400).json({ error: 'Invalid task ID' });
    }
    const existingRes = await pool.query('SELECT * FROM tasks WHERE id = $1', [taskId]);
    if (existingRes.rowCount === 0) {
      return res.status(404).json({ error: 'Task not found' });
    }
    const task = existingRes.rows[0];
    if (Number(task.user_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'Cannot modify another user task' });
    }
    if (!typeAllowed(req.user.role, req.body.type)) {
      return res.status(400).json({ error: `"${req.body.type}" is not a valid task type for your role` });
    }

    let courseId = task.course_id;
    if (req.body.subject) {
      const course = await findUserCourse(req.user.id, req.body.subject);
      if (!course) return res.status(400).json({ error: 'Course not found' });
      courseId = course.id;
    }

    await pool.query(
      `UPDATE tasks
       SET course_id = $1,
           title = COALESCE($2, title),
           task_type = COALESCE($3, task_type),
           due_date = COALESCE($4, due_date),
           priority = COALESCE($5, priority),
           notes = COALESCE($6, notes),
           done = COALESCE($7, done),
           updated_at = NOW()
       WHERE id = $8`,
      [
        courseId,
        req.body.title ?? null,
        req.body.type ?? null,
        req.body.due ?? null,
        req.body.priority ?? null,
        req.body.notes ?? null,
        req.body.done ?? null,
        taskId,
      ]
    );

    const onlyToggled = Object.keys(req.body).length === 1 && 'done' in req.body;
    await audit(req.user.id, onlyToggled ? (req.body.done ? 'TASK_COMPLETED' : 'TASK_REOPENED') : 'TASK_UPDATED', 'task', taskId, {
      title: task.title,
    });
    return res.json(await findTask(taskId));
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return res.status(400).json({ error: 'Invalid task ID' });
    }
    const existingRes = await pool.query('SELECT id, user_id, title FROM tasks WHERE id = $1', [taskId]);
    if (existingRes.rowCount === 0) {
      return res.status(404).json({ error: 'Task not found' });
    }
    if (Number(existingRes.rows[0].user_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'Cannot delete another user task' });
    }

    const files = await pool.query('SELECT storage_key FROM task_attachments WHERE task_id = $1', [taskId]);
    await pool.query('DELETE FROM tasks WHERE id = $1', [taskId]);
    await removeAttachmentFiles(files.rows.map((f) => f.storage_key));
    await audit(req.user.id, 'TASK_DELETED', 'task', taskId, { title: existingRes.rows[0].title });
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
