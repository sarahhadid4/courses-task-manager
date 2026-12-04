const crypto = require('crypto');
const express = require('express');
const argon2 = require('argon2');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const pool = require('../db/pool');
const env = require('../config/env');
const { validateBody } = require('../middleware/validate');
const { audit } = require('../services/audit.service');
const { safeText } = require('../middleware/sanitize');

const router = express.Router();

const registerSchema = z.object({
  fullName: safeText(2, 120),
  email: z.string().trim().email().max(255),
  password: z.string().min(6).max(128),
  // What the person signs up as. 'ADMIN' is NOT granted automatically:
  // it creates a pending request that an existing admin must approve.
  role: z.enum(['STUDENT', 'INSTRUCTOR', 'ADMIN']).default('STUDENT'),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
});

const hashToken = (raw) => crypto.createHash('sha256').update(raw).digest('hex');

async function issueTokens(user) {
  const accessToken = jwt.sign(
    { email: user.email, role: user.role },
    env.jwtAccessSecret,
    { subject: String(user.id), expiresIn: env.accessTokenTtl, algorithm: 'HS256' }
  );

  const rawRefresh = crypto.randomBytes(48).toString('hex');
  const expiresAt = new Date(Date.now() + env.refreshTokenDays * 864e5);

  await pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)`,
    [user.id, hashToken(rawRefresh), expiresAt]
  );

  return { accessToken, refreshToken: rawRefresh, expiresAt };
}

router.post('/register', validateBody(registerSchema), async (req, res, next) => {
  try {
    const email = req.body.email.toLowerCase();
    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rowCount > 0) {
      return res.status(409).json({ error: 'Email is already registered' });
    }

    const wantsAdmin = req.body.role === 'ADMIN';
    const roleName = wantsAdmin ? 'SUPER_ADMIN' : req.body.role;
    const accountStatus = wantsAdmin ? 'pending' : 'active';

    const passwordHash = await argon2.hash(req.body.password, { type: argon2.argon2id });
    const { rows } = await pool.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, account_status)
       SELECT id, $1, $2, $3, $5 FROM roles WHERE name = $4
       RETURNING id, full_name, email, account_status,
         (SELECT name FROM roles WHERE id = users.role_id) AS role`,
      [req.body.fullName, email, passwordHash, roleName, accountStatus]
    );
    const user = rows[0];

    if (wantsAdmin) {
      // No tokens: the account cannot be used until an existing admin approves it.
      await pool.query('INSERT INTO admin_requests (user_id) VALUES ($1)', [user.id]);
      await audit(user.id, 'ADMIN_ACCESS_REQUESTED', 'user', user.id, { email });
      return res.status(202).json({
        pendingApproval: true,
        message: 'Your admin request was sent. An existing admin must approve it before you can log in.',
      });
    }

    const tokens = await issueTokens(user);
    await audit(user.id, 'USER_REGISTERED', 'user', user.id, { role: user.role });
    return res.status(201).json({
      user: { id: user.id, full_name: user.full_name, email: user.email, role: user.role },
      ...tokens,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', validateBody(loginSchema), async (req, res, next) => {
  try {
    const email = req.body.email.toLowerCase();
    const { rows } = await pool.query(
      `SELECT u.id, u.full_name, u.email, u.password_hash, u.is_active, u.account_status, r.name AS role
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.email = $1`,
      [email]
    );
    const user = rows[0];
    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const valid = await argon2.verify(user.password_hash, req.body.password);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Password is correct here, so it is safe to explain why access is blocked.
    if (user.account_status === 'pending') {
      return res.status(403).json({
        error: 'Your admin account request is still waiting for approval by an existing admin.',
      });
    }
    if (user.account_status === 'denied') {
      return res.status(403).json({ error: 'Your admin account request was denied.' });
    }

    const fullUser = { id: user.id, full_name: user.full_name, email: user.email, role: user.role };
    const tokens = await issueTokens(fullUser);
    await audit(user.id, 'USER_LOGIN', 'user', user.id, { role: user.role });

    return res.json({ user: fullUser, ...tokens });
  } catch (err) {
    return next(err);
  }
});

router.post('/refresh', validateBody(refreshSchema), async (req, res, next) => {
  try {
    const tokenHash = hashToken(req.body.refreshToken);
    const { rows } = await pool.query(
      `SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked_at, u.email, u.is_active, u.account_status, r.name AS role
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       JOIN roles r ON r.id = u.role_id
       WHERE rt.token_hash = $1`,
      [tokenHash]
    );
    const record = rows[0];
    if (
      !record ||
      record.revoked_at ||
      new Date(record.expires_at) <= new Date() ||
      !record.is_active ||
      record.account_status !== 'active'
    ) {
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }

    await pool.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1', [record.id]);
    const tokens = await issueTokens({ id: record.user_id, email: record.email, role: record.role });
    return res.json(tokens);
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', validateBody(refreshSchema), async (req, res, next) => {
  try {
    const out = await pool.query(
      `UPDATE refresh_tokens SET revoked_at = NOW()
       WHERE token_hash = $1 AND revoked_at IS NULL RETURNING user_id`,
      [hashToken(req.body.refreshToken)]
    );
    if (out.rowCount > 0) await audit(out.rows[0].user_id, 'USER_LOGOUT', 'user', out.rows[0].user_id);
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;