// DB-free unit tests for the security building blocks.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://u:p@localhost:5432/x';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'unit-test-access-secret-0123456789';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'unit-test-refresh-secret-0123456789';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { z } = require('zod');
const jwt = require('jsonwebtoken');
const cors = require('cors');

const { stripTags, safeText } = require('../../src/middleware/sanitize');
const { createLimiters } = require('../../src/middleware/rateLimits');
const { hasValidSignature, extensionAllowed, cleanFileName } = require('../../src/services/storage.service');
const { authenticate, authorize } = require('../../src/middleware/auth');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { TASK_TYPES } = require('../../src/config/taskTypes');

describe('XSS sanitisation', () => {
  it('U1. strips HTML tags and keeps the text', () => {
    assert.equal(stripTags('Lab <script>alert(1)</script>report'), 'Lab alert(1)report');
    assert.equal(stripTags('<img src=x onerror=alert(1)>Hello'), 'Hello');
  });
  it('U2. removes control characters but keeps normal punctuation like "a < b"', () => {
    assert.equal(stripTags('a\u0000b'), 'ab');
    assert.equal(stripTags('if a < b then'), 'if a < b then');
  });
  it('U3. safeText rejects a value that is empty once tags are removed', () => {
    assert.equal(safeText(1, 50).safeParse('<b></b>').success, false);
    assert.equal(safeText(1, 50).safeParse('<b>Algebra</b>').data, 'Algebra');
    assert.equal(safeText(1, 5).safeParse('toolongvalue').success, false);
  });
});

describe('Rate limiting', () => {
  it('U4. strict auth limiter returns 429 after the allowed number of attempts', async () => {
    const limiters = createLimiters({ windowMs: 60000, apiMax: 100, authMax: 3 });
    const app = express();
    app.post('/login', limiters.auth, (req, res) => res.json({ ok: true }));
    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push((await request(app).post('/login')).status);
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  });
  it('U5. 429 response is JSON with an error message and rate-limit headers', async () => {
    const limiters = createLimiters({ windowMs: 60000, apiMax: 1, authMax: 1 });
    const app = express();
    app.get('/x', limiters.api, (req, res) => res.json({ ok: true }));
    await request(app).get('/x');
    const res = await request(app).get('/x');
    assert.equal(res.status, 429);
    assert.ok(res.body.error);
    assert.ok(res.headers['ratelimit-limit'] || res.headers['ratelimit-policy']);
  });
});

describe('File upload validation', () => {
  it('U6. accepts real PDF / PNG / JPEG / ZIP / text signatures', () => {
    assert.ok(hasValidSignature(Buffer.from('%PDF-1.7 ...'), 'application/pdf'));
    assert.ok(hasValidSignature(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]), 'image/png'));
    assert.ok(hasValidSignature(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'));
    assert.ok(hasValidSignature(Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'application/x-zip-compressed'));
    assert.ok(hasValidSignature(Buffer.from('plain text'), 'text/plain'));
  });
  it('U7. rejects files whose bytes do not match the claimed type (e.g. an .exe renamed to .pdf)', () => {
    assert.equal(hasValidSignature(Buffer.from('MZ\x90\x00 binary'), 'application/pdf'), false);
    assert.equal(hasValidSignature(Buffer.from([0x4d, 0x5a, 0x00, 0x01]), 'text/plain'), false);
    assert.equal(hasValidSignature(Buffer.alloc(0), 'text/plain'), false);
    assert.equal(hasValidSignature(Buffer.from('<html>'), 'text/html'), false);
  });
  it('U8. only allows the whitelisted extensions', () => {
    assert.ok(extensionAllowed('report.PDF'));
    assert.equal(extensionAllowed('shell.php'), false);
    assert.equal(extensionAllowed('page.html'), false);
    assert.equal(extensionAllowed('noextension'), false);
  });
  it('U9. strips paths and markup from uploaded file names', () => {
    assert.equal(cleanFileName('../../etc/passwd.txt'), 'passwd.txt');
    assert.equal(cleanFileName('C:\\Users\\me\\<b>notes</b>.txt'), 'notes.txt');
  });
});

describe('Authentication & authorisation middleware', () => {
  const app = express();
  app.get('/me', authenticate, (req, res) => res.json(req.user));
  app.get('/admin', authenticate, authorize('SUPER_ADMIN'), (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  const sign = (role, opts = {}, secret = process.env.JWT_ACCESS_SECRET) =>
    jwt.sign({ email: 'a@b.c', role }, secret, { subject: '7', expiresIn: '5m', algorithm: 'HS256', ...opts });

  it('U10. rejects requests without a token (401)', async () => {
    assert.equal((await request(app).get('/me')).status, 401);
  });
  it('U11. rejects a token signed with the wrong secret, an expired token, and an unsigned "none" token', async () => {
    const wrong = sign('STUDENT', {}, 'another-secret-another-secret-123456');
    assert.equal((await request(app).get('/me').set('Authorization', `Bearer ${wrong}`)).status, 401);
    const expired = sign('STUDENT', { expiresIn: -10 });
    assert.equal((await request(app).get('/me').set('Authorization', `Bearer ${expired}`)).status, 401);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":"7","role":"SUPER_ADMIN"}').toString('base64url')}.`;
    assert.equal((await request(app).get('/me').set('Authorization', `Bearer ${none}`)).status, 401);
  });
  it('U12. accepts a valid token and enforces roles (403 for a student on admin routes)', async () => {
    const ok = await request(app).get('/me').set('Authorization', `Bearer ${sign('STUDENT')}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.id, 7);
    assert.equal((await request(app).get('/admin').set('Authorization', `Bearer ${sign('STUDENT')}`)).status, 403);
    assert.equal((await request(app).get('/admin').set('Authorization', `Bearer ${sign('SUPER_ADMIN')}`)).status, 200);
  });
});

describe('CORS, validation and error handling', () => {
  it('U13. CORS allow-list blocks unknown origins and allows listed ones', async () => {
    const allowed = ['https://app.example.com'];
    const app = express();
    app.use(cors({ origin: (o, cb) => (!o || allowed.includes(o) ? cb(null, true) : cb(Object.assign(new Error('CORS origin not allowed'), { status: 403 }))) }));
    app.get('/x', (req, res) => res.json({ ok: 1 }));
    app.use(errorHandler);
    const bad = await request(app).get('/x').set('Origin', 'https://evil.example.com');
    assert.equal(bad.status, 403);
    assert.equal(bad.headers['access-control-allow-origin'], undefined);
    const good = await request(app).get('/x').set('Origin', 'https://app.example.com');
    assert.equal(good.status, 200);
    assert.equal(good.headers['access-control-allow-origin'], 'https://app.example.com');
  });
  it('U14. error handler never leaks stack traces / internals on a 500', async () => {
    const app = express();
    app.get('/boom', () => { throw new Error('secret db password is hunter2'); });
    app.use((err, req, res, next) => { const o = console.error; console.error = () => {}; errorHandler(err, req, res, next); console.error = o; });
    const res = await request(app).get('/boom');
    assert.equal(res.status, 500);
    assert.equal(res.body.error, 'Internal server error');
    assert.ok(!JSON.stringify(res.body).includes('hunter2'));
  });
  it('U15. role-specific task types: instructors get lecture/attendance, students do not', () => {
    assert.ok(TASK_TYPES.INSTRUCTOR.includes('Lecture') && TASK_TYPES.INSTRUCTOR.includes('Attendance'));
    assert.ok(!TASK_TYPES.STUDENT.includes('Lecture') && !TASK_TYPES.STUDENT.includes('Online Session'));
  });
  it('U16. zod schema strips unknown fields (no mass-assignment of role / ids)', () => {
    const schema = z.object({ title: safeText(1, 10) });
    assert.deepEqual(schema.parse({ title: 'ok', role: 'SUPER_ADMIN', user_id: 1 }), { title: 'ok' });
  });
});
