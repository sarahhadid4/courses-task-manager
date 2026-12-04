const express = require('express');
const { z } = require('zod');
const pool = require('../db/pool');
const { authenticate, authorize } = require('../middleware/auth');
const { validateBody } = require('../middleware/validate');
const { audit } = require('../services/audit.service');
const { isOnline } = require('../services/realtime.service');

const router = express.Router();
router.use(authenticate, authorize('SUPER_ADMIN'));

router.get('/overview', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'STUDENT') AS students,
        (SELECT COUNT(*)::int FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'INSTRUCTOR') AS instructors,
        (SELECT COUNT(*)::int FROM users u JOIN roles r ON r.id = u.role_id
           WHERE r.name = 'SUPER_ADMIN' AND u.account_status = 'active') AS admins,
        (SELECT COUNT(*)::int FROM admin_requests WHERE status = 'pending') AS pending_requests,
        (SELECT COUNT(*)::int FROM courses) AS courses,
        (SELECT COUNT(*)::int FROM tasks) AS tasks,
        (SELECT COUNT(*)::int FROM task_attachments) AS uploads
    `);
    return res.json({ overview: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// Every user, their title (role), whether they are logged in, and what they have been doing.
router.get('/users', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.full_name, u.email, r.name AS role, u.is_active, u.account_status, u.created_at,
              (SELECT MAX(created_at) FROM audit_logs WHERE actor_user_id = u.id AND action = 'USER_LOGIN') AS last_login_at,
              (SELECT COUNT(*)::int FROM refresh_tokens rt
                 WHERE rt.user_id = u.id AND rt.revoked_at IS NULL AND rt.expires_at > NOW()) AS active_sessions,
              (SELECT COUNT(*)::int FROM courses WHERE owner_id = u.id) AS course_count,
              (SELECT COUNT(*)::int FROM tasks WHERE user_id = u.id) AS task_count,
              (SELECT COUNT(*)::int FROM task_attachments WHERE uploaded_by = u.id) AS upload_count
       FROM users u JOIN roles r ON r.id = u.role_id
       ORDER BY u.id ASC`
    );
    const users = rows.map((u) => ({ ...u, online: isOnline(u.id) }));
    return res.json({ users });
  } catch (err) {
    return next(err);
  }
});

router.patch(
  '/users/:id',
  validateBody(z.object({ isActive: z.boolean() })),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid user ID' });
      if (id === req.user.id) return res.status(400).json({ error: 'You cannot deactivate your own account' });

      const { rows } = await pool.query(
        'UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING id, email, is_active',
        [req.body.isActive, id]
      );
      if (rows.length === 0) return res.status(404).json({ error: 'User not found' });
      if (!req.body.isActive) {
        await pool.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
      }
      await audit(req.user.id, req.body.isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED', 'user', id, {
        email: rows[0].email,
      });
      return res.json(rows[0]);
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/admin-requests', async (req, res, next) => {
  try {
    const onlyPending = req.query.status !== 'all';
    const { rows } = await pool.query(
      `SELECT ar.id, ar.status, ar.created_at, ar.reviewed_at,
              u.id AS user_id, u.full_name, u.email,
              rv.full_name AS reviewed_by_name
       FROM admin_requests ar
       JOIN users u ON u.id = ar.user_id
       LEFT JOIN users rv ON rv.id = ar.reviewed_by
       ${onlyPending ? "WHERE ar.status = 'pending'" : ''}
       ORDER BY (ar.status = 'pending') DESC, ar.created_at DESC
       LIMIT 100`
    );
    return res.json({ requests: rows });
  } catch (err) {
    return next(err);
  }
});

async function review(req, res, next, decision) {
  const client = await pool.connect();
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid request ID' });
    }
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT id, user_id, status FROM admin_requests WHERE id = $1 FOR UPDATE`,
      [id]
    );
    const reqRow = found.rows[0];
    if (!reqRow) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Request not found' });
    }
    if (reqRow.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `This request was already ${reqRow.status}` });
    }
    if (Number(reqRow.user_id) === req.user.id) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'You cannot review your own request' });
    }

    const newStatus = decision === 'approve' ? 'approved' : 'denied';
    await client.query(
      `UPDATE admin_requests SET status = $1, reviewed_by = $2, reviewed_at = NOW() WHERE id = $3`,
      [newStatus, req.user.id, id]
    );
    await client.query(`UPDATE users SET account_status = $1, updated_at = NOW() WHERE id = $2`, [
      decision === 'approve' ? 'active' : 'denied',
      reqRow.user_id,
    ]);
    await client.query('COMMIT');

    await audit(
      req.user.id,
      decision === 'approve' ? 'ADMIN_REQUEST_APPROVED' : 'ADMIN_REQUEST_DENIED',
      'user',
      reqRow.user_id,
      { requestId: id }
    );
    return res.json({ id, status: newStatus });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    client.release();
  }
}

router.post('/admin-requests/:id/approve', (req, res, next) => review(req, res, next, 'approve'));
router.post('/admin-requests/:id/deny', (req, res, next) => review(req, res, next, 'deny'));

router.get('/audit-logs', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
    const where = [];
    const params = [];

    if (req.query.action && req.query.action !== 'all') {
      params.push(String(req.query.action));
      where.push(`a.action = $${params.length}`);
    }
    if (req.query.q) {
      params.push(`%${String(req.query.q).trim()}%`);
      where.push(
        `(u.email ILIKE $${params.length} OR u.full_name ILIKE $${params.length} OR a.action ILIKE $${params.length} OR a.metadata::text ILIKE $${params.length})`
      );
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const count = await pool.query(
      `SELECT COUNT(*)::int AS total FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id ${whereSql}`,
      params
    );
    const { rows } = await pool.query(
      `SELECT a.id, a.action, a.entity_type, a.entity_id, a.metadata, a.created_at,
              u.full_name AS actor_name, u.email AS actor_email, r.name AS actor_role
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       LEFT JOIN roles r ON r.id = u.role_id
       ${whereSql}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit]
    );
    return res.json({
      logs: rows,
      pagination: { page, limit, total: count.rows[0].total, totalPages: Math.max(1, Math.ceil(count.rows[0].total / limit)) },
    });
  } catch (err) {
    return next(err);
  }
});

// Everything users have uploaded to tasks.
router.get('/uploads', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT a.id, a.file_name, a.mime_type, a.size_bytes, a.created_at,
              t.id AS task_id, t.title AS task_title, c.title AS course_title,
              u.full_name AS uploader_name, u.email AS uploader_email, r.name AS uploader_role
       FROM task_attachments a
       JOIN tasks t ON t.id = a.task_id
       JOIN courses c ON c.id = t.course_id
       JOIN users u ON u.id = a.uploaded_by
       JOIN roles r ON r.id = u.role_id
       ORDER BY a.created_at DESC
       LIMIT 200`
    );
    return res.json({ uploads: rows });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
