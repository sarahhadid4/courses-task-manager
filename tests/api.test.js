
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const { describe, it, before } = require('node:test');

const assert = require('node:assert/strict');

const request = require('supertest');

process.env.DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/student_task_manager';
process.env.JWT_ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET || 'test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-1234567890';

// The suite makes many login calls; the strict limiter is covered by its own unit test.
process.env.AUTH_RATE_LIMIT_MAX = '10000';
process.env.API_RATE_LIMIT_MAX = '100000';

const app = require('../src/app');

describe('Courses Task Manager API & Workflows', () => {
  let studentAccess = '';
  let studentRefresh = '';
  let createdTaskId = null;

  before(async () => {
    const res = await request(app).post('/api/v1/auth/login').send({
      email: 'student@campusflow.edu',
      password: 'Student#2026',
    });
    studentAccess = res.body.accessToken;
    studentRefresh = res.body.refreshToken;
  });

  it('1. GET /api/health returns 200', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
  });

  it('2. Rejects unauthenticated /api/v1/tasks with 401', async () => {
    const res = await request(app).get('/api/v1/tasks');
    assert.equal(res.status, 401);
  });

  it('3. Logs in valid student user and issues access + refresh tokens', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({
      email: 'student@campusflow.edu',
      password: 'Student#2026',
    });
    assert.equal(res.status, 200);
    assert.ok(res.body.accessToken);
    assert.ok(res.body.refreshToken);
  });

  it('4. Rejects wrong password with 401', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({
      email: 'student@campusflow.edu',
      password: 'WrongPassword!',
    });
    assert.equal(res.status, 401);
  });

  it('5. Validates registration input and returns 400 on bad payload', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      fullName: 'A',
      email: 'not-an-email',
      password: '123',
    });
    assert.equal(res.status, 400);
  });

  it('6. Rotates refresh token and invalidates old refresh token', async () => {
    const res = await request(app).post('/api/v1/auth/refresh').send({
      refreshToken: studentRefresh,
    });
    assert.equal(res.status, 200);
    assert.ok(res.body.accessToken);
    assert.notEqual(res.body.refreshToken, studentRefresh);

    const replay = await request(app).post('/api/v1/auth/refresh').send({
      refreshToken: studentRefresh,
    });
    assert.equal(replay.status, 401);
    studentRefresh = res.body.refreshToken;
    studentAccess = res.body.accessToken;
  });

  it('7. Blocks STUDENT from admin audit logs with 403', async () => {
    const res = await request(app)
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${studentAccess}`);
    assert.equal(res.status, 403);
  });

  it('8. Blocks INSTRUCTOR from admin audit logs with 403', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({
      email: 'instructor@campusflow.edu',
      password: 'Instructor#2026',
    });
    const res = await request(app)
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    assert.equal(res.status, 403);
  });

  it('9. Allows SUPER_ADMIN to access audit logs with 200', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({
      email: 'admin@campusflow.edu',
      password: 'Admin#2026',
    });
    const res = await request(app)
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.logs));
  });

  it('10. Lists paginated tasks with metadata', async () => {
    const res = await request(app)
      .get('/api/v1/tasks?page=1&limit=2')
      .set('Authorization', `Bearer ${studentAccess}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.items));
    assert.equal(res.body.pagination.page, 1);
    assert.equal(res.body.pagination.limit, 2);
  });

  it('11. Rejects a task for a course that was not added, then creates it after adding the course', async () => {
    const course = await request(app)
      .post('/api/v1/courses')
      .set('Authorization', `Bearer ${studentAccess}`)
      .send({ title: 'Web and Network Programming' });
    assert.ok([201, 409].includes(course.status));

    const missing = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${studentAccess}`)
      .send({ title: 'x', subject: 'Course Nobody Added', type: 'Assignment', due: '2026-12-20' });
    assert.equal(missing.status, 400);

    const res = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${studentAccess}`)
      .send({
        title: 'Integration Test Lab',
        subject: 'Web and Network Programming',
        type: 'Assignment',
        due: '2026-12-20',
        priority: 'high',
        notes: 'Automated test item',
      });
    assert.equal(res.status, 201);
    assert.equal(res.body.title, 'Integration Test Lab');
    assert.equal(res.body.due, '2026-12-20');
    createdTaskId = res.body.id;
  });

  it('12. Updates task completion status with 200', async () => {
    const res = await request(app)
      .patch(`/api/v1/tasks/${createdTaskId}`)
      .set('Authorization', `Bearer ${studentAccess}`)
      .send({ done: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.done, true);
  });

  it('13. Returns course analytics summary', async () => {
    const res = await request(app)
      .get('/api/v1/tasks/analytics')
      .set('Authorization', `Bearer ${studentAccess}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.byCourse));
  });

  it('14. Runs deadline reminder workflow and returns 202', async () => {
    const res = await request(app)
      .post('/api/v1/workflows/reminders/run')
      .set('Authorization', `Bearer ${studentAccess}`);
    assert.equal(res.status, 202);
    assert.equal(res.body.status, 'completed');
  });

  it('15. Uploads a task attachment and returns 201', async () => {
    const res = await request(app)
      .post(`/api/v1/workflows/tasks/${createdTaskId}/attachments`)
      .set('Authorization', `Bearer ${studentAccess}`)
      .attach('file', Buffer.from('Sample assignment submission'), {
        filename: 'submission.txt',
        contentType: 'text/plain',
      });
    assert.equal(res.status, 201);
    assert.equal(res.body.file_name, 'submission.txt');
    assert.equal(Number(res.body.task_id), Number(createdTaskId));

    // The file is attached to the task: it shows up on the task and can be downloaded again.
    const list = await request(app)
      .get('/api/v1/tasks?limit=100')
      .set('Authorization', `Bearer ${studentAccess}`);
    const task = list.body.items.find((t) => Number(t.id) === Number(createdTaskId));
    assert.equal(task.attachments.length, 1);

    const file = await request(app)
      .get(`/api/v1/workflows/attachments/${res.body.id}/file?download=1`)
      .set('Authorization', `Bearer ${studentAccess}`);
    assert.equal(file.status, 200);
    assert.equal(file.text, 'Sample assignment submission');
  });

  it('15b. New instructor account starts with no courses and can use instructor task types', async () => {
    const email = `inst-${Date.now()}@example.edu`;
    const reg = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Test Instructor',
      email,
      password: 'secret12',
      role: 'INSTRUCTOR',
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.body.user.role, 'INSTRUCTOR');
    const auth = { Authorization: `Bearer ${reg.body.accessToken}` };

    const courses = await request(app).get('/api/v1/courses').set(auth);
    assert.deepEqual(courses.body.courses, []);

    await request(app).post('/api/v1/courses').set(auth).send({ title: 'Networks 101' });
    const lecture = await request(app).post('/api/v1/tasks').set(auth).send({
      title: 'Week 1 lecture', subject: 'Networks 101', type: 'Lecture', due: '2026-12-21',
    });
    assert.equal(lecture.status, 201);
  });

  it('15c. Students cannot create instructor-only task types', async () => {
    const res = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${studentAccess}`)
      .send({ title: 'x', subject: 'Web and Network Programming', type: 'Lecture', due: '2026-12-20' });
    assert.equal(res.status, 400);
  });

  it('15d. Admin sign-up creates a pending request that cannot log in until approved', async () => {
    const email = `adm-${Date.now()}@example.edu`;
    const reg = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Wannabe Admin', email, password: 'secret12', role: 'ADMIN',
    });
    assert.equal(reg.status, 202);
    assert.equal(reg.body.accessToken, undefined);

    const blocked = await request(app).post('/api/v1/auth/login').send({ email, password: 'secret12' });
    assert.equal(blocked.status, 403);

    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'admin@campusflow.edu', password: 'Admin#2026',
    });
    const auth = { Authorization: `Bearer ${adminLogin.body.accessToken}` };
    const pending = await request(app).get('/api/v1/admin/admin-requests').set(auth);
    const mine = pending.body.requests.find((r) => r.email === email);
    assert.ok(mine);

    const approve = await request(app).post(`/api/v1/admin/admin-requests/${mine.id}/approve`).set(auth);
    assert.equal(approve.status, 200);

    const ok = await request(app).post('/api/v1/auth/login').send({ email, password: 'secret12' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.role, 'SUPER_ADMIN');
  });

  it('16. Deletes the test task with 204 and returns 404 on second delete', async () => {
    const del = await request(app)
      .delete(`/api/v1/tasks/${createdTaskId}`)
      .set('Authorization', `Bearer ${studentAccess}`);
    assert.equal(del.status, 204);

    const again = await request(app)
      .delete(`/api/v1/tasks/${createdTaskId}`)
      .set('Authorization', `Bearer ${studentAccess}`);
    assert.equal(again.status, 404);
  });

  describe('security & ownership (integration)', () => {
    const uniq = Date.now();
    let alice;
    let bob;
    let aliceTask;
    let aliceFile;

    before(async () => {
      const mk = async (n) => {
        const r = await request(app).post('/api/v1/auth/register').send({
          fullName: `${n} Tester`, email: `${n}-${uniq}@example.edu`, password: 'secret12', role: 'STUDENT',
        });
        return { Authorization: `Bearer ${r.body.accessToken}` };
      };
      alice = await mk('alice');
      bob = await mk('bob');
      await request(app).post('/api/v1/courses').set(alice).send({ title: 'Secure Coding' });
      const t = await request(app).post('/api/v1/tasks').set(alice).send({
        title: 'Alice private task', subject: 'Secure Coding', type: 'Exam', due: '2026-12-31',
      });
      aliceTask = t.body.id;
    });

    it('S1. HTML in titles/notes is stripped before it is stored (stored-XSS defence)', async () => {
      const res = await request(app).post('/api/v1/tasks').set(alice).send({
        title: 'Report <script>alert(1)</script>', subject: 'Secure Coding', type: 'Quiz',
        due: '2026-12-30', notes: '<img src=x onerror=alert(1)>remember',
      });
      assert.equal(res.status, 201);
      assert.ok(!/[<>]/.test(res.body.title));
      assert.equal(res.body.notes, 'remember');
    });

    it('S2. SQL-injection strings are treated as plain data (parameterised queries)', async () => {
      const evil = "x'; DROP TABLE tasks; --";
      const res = await request(app).get('/api/v1/tasks').query({ q: evil, subject: evil }).set(alice);
      assert.equal(res.status, 200);
      const still = await request(app).get('/api/v1/tasks').set(alice);
      assert.equal(still.status, 200);
      assert.ok(still.body.items.length >= 1);
    });

    it('S3. A new user sees no courses or tasks from anyone else (no built-in data)', async () => {
      const courses = await request(app).get('/api/v1/courses').set(bob);
      const tasks = await request(app).get('/api/v1/tasks').set(bob);
      assert.deepEqual(courses.body.courses, []);
      assert.equal(tasks.body.items.length, 0);
    });

    it('S4. Users cannot edit, delete or attach files to another user\'s task (IDOR)', async () => {
      assert.equal((await request(app).patch(`/api/v1/tasks/${aliceTask}`).set(bob).send({ done: true })).status, 403);
      assert.equal((await request(app).delete(`/api/v1/tasks/${aliceTask}`).set(bob)).status, 403);
      const up = await request(app).post(`/api/v1/workflows/tasks/${aliceTask}/attachments`).set(bob)
        .attach('file', Buffer.from('hi'), { filename: 'a.txt', contentType: 'text/plain' });
      assert.equal(up.status, 403);
    });

    it('S5. Upload whose bytes do not match its type is rejected (400); a disallowed extension is rejected', async () => {
      const fake = await request(app).post(`/api/v1/workflows/tasks/${aliceTask}/attachments`).set(alice)
        .attach('file', Buffer.from('MZ\x90\x00 not a pdf'), { filename: 'fake.pdf', contentType: 'application/pdf' });
      assert.equal(fake.status, 400);
      const html = await request(app).post(`/api/v1/workflows/tasks/${aliceTask}/attachments`).set(alice)
        .attach('file', Buffer.from('<html></html>'), { filename: 'page.html', contentType: 'text/plain' });
      assert.equal(html.status, 400);
    });

    it('S6. An attached file is stored with the task; only its owner (and admins) can download it', async () => {
      const up = await request(app).post(`/api/v1/workflows/tasks/${aliceTask}/attachments`).set(alice)
        .attach('file', Buffer.from('%PDF-1.4 test'), { filename: 'notes.pdf', contentType: 'application/pdf' });
      assert.equal(up.status, 201);
      aliceFile = up.body.id;
      const own = await request(app).get(`/api/v1/workflows/attachments/${aliceFile}/file`).set(alice);
      assert.equal(own.status, 200);
      assert.equal(own.headers['x-content-type-options'], 'nosniff');
      assert.equal((await request(app).get(`/api/v1/workflows/attachments/${aliceFile}/file`).set(bob)).status, 403);
      assert.equal((await request(app).get(`/api/v1/workflows/attachments/${aliceFile}/file`)).status, 401);
    });

    it('S7. Deleting a course removes it and its tasks; others cannot delete it', async () => {
      const mine = await request(app).get('/api/v1/courses').set(alice);
      const id = mine.body.courses[0].id;
      assert.equal((await request(app).delete(`/api/v1/courses/${id}`).set(bob)).status, 404);
      assert.equal((await request(app).delete(`/api/v1/courses/${id}`).set(alice)).status, 204);
      const after = await request(app).get('/api/v1/courses').set(alice);
      assert.deepEqual(after.body.courses, []);
      const tasks = await request(app).get('/api/v1/tasks').set(alice);
      assert.equal(tasks.body.items.length, 0);
    });

    it('S8. CORS rejects an unlisted browser origin', async () => {
      const res = await request(app).get('/api/health').set('Origin', 'https://evil.example.com');
      assert.equal(res.status, 403);
    });

    it('S9. Security headers are present and the server does not advertise Express', async () => {
      const res = await request(app).get('/api/health');
      assert.equal(res.headers['x-powered-by'], undefined);
      assert.ok(res.headers['content-security-policy']);
      assert.ok(res.headers['x-content-type-options']);
    });
  });
});
